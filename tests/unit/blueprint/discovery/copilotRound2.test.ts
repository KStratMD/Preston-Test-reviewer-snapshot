import { contentDigest, sha256Hex } from '../../../../src/blueprint/discovery/canonical';
import { parseDiscoveryPacket, type Extraction, type PacketSource } from '../../../../src/blueprint/discovery/contracts';
import { DiscoveryRunOwner, type DiscoveryClock } from '../../../../src/blueprint/discovery/runState';
import { createToolCapability, DiscoveryToolHost, type ScreenAdapter, type ToolOutcome } from '../../../../src/blueprint/discovery/tools';

// Generated inputs and inert adapters only; no fixture, transport or evaluator access.
const clock: DiscoveryClock = { now: () => 0, schedule: () => () => undefined };
const extraction = (): Extraction => ({
  schemaVersion: 1, parserId: 'd5-generated', parserVersion: '1', policyVersion: 1,
  passages: [], cells: [], pdfRuns: [], gaps: [], inventory: { sheets: [], hiddenSheets: [], pages: null },
});
function textSource(count = 3, text = 'Public'): PacketSource {
  const data = extraction();
  data.passages = Array.from({ length: count }, (_, index): Extraction['passages'][number] => ({
    passageId: `generated-${index}`, anchor: { kind: 'text', start: index * text.length, end: (index + 1) * text.length },
    text, contextPassageIds: [], eligibleForScreening: true,
  }));
  return source(data, 'txt');
}
function source(data: Extraction, format: PacketSource['format']): PacketSource {
  return {
    sourceId: 's01', displayName: `generated.${format}`, format,
    originalSha256: sha256Hex(Buffer.from('generated')), originalBytes: 9,
    declared: { origin: 'generated', version: '1', date: null, environment: 'test' },
    extractionSha256: contentDigest(data), extraction: data,
  };
}
const answer = (pairId: string) => ({ pairId, modelId: 'generated-screen', availability: 'available', label: 'supports_text' });
function adapter(batching = false): ScreenAdapter {
  let pairIds: string[] = [];
  return {
    modelId: 'generated-screen', screen: async input => ({ kind: 'ok', value: [answer(input.pairId)] }),
    ...(batching ? {
      planBatches: (inputs => {
        pairIds = inputs.map(input => input.pairId);
        return {
          ok: true, batches: [{ batchId: 'batch-001', pairIds, requestBytes: 100, byteEstimateTokens: 25, requestSha256: 'a'.repeat(64) }],
          oversizePairIds: [], perBatchReservationMicroUsd: 1,
        };
      }) as NonNullable<ScreenAdapter['planBatches']>,
      affordBatches: async () => ({ ok: true as const }),
      prepareBatch: async () => ({ ok: true as const, attempt: async () => ({ kind: 'ok' as const, value: pairIds.map(answer) }), close: async () => undefined }),
    } : {}),
  };
}
function hostFor(input = textSource(), screener = adapter(), batching = false) {
  const parsed = parseDiscoveryPacket({
    format: 'blueprint-discovery-packet', schemaVersion: 1, fixtureId: 'd5-round2-generated', sources: [input], requiredTopics: [],
  });
  if (parsed.ok === false) throw new Error(JSON.stringify(parsed.issues));
  const owner = DiscoveryRunOwner.create({ clock, ids: { nextRun: () => ({ runId: 'd5-round2', generation: 1 }) }, packetSha256: parsed.packetSha256 });
  owner.begin();
  const host = new DiscoveryToolHost(createToolCapability({ owner, packet: parsed.packet }), screener, 'replay', batching ? 'fixed_pipeline' : 'off');
  return { host, owner, packet: parsed.packet };
}
function page(result: ToolOutcome) {
  if (result.status !== 'ok') throw new Error(JSON.stringify(result));
  return result.page;
}
const retrieval = { tool: 'retrieve_pairs', arguments: { candidates: [{ candidateId: 'c01', text: 'Original claim', sourceRefs: [] as never[] }] } };
const screen = (pairIds = ['pair-001', 'pair-002', 'pair-003']) => ({ tool: 'screen_pairs', arguments: { pairIds } });
function cellSource(): PacketSource {
  const data = extraction(); data.inventory.sheets = ['Generated'];
  data.cells = Array.from({ length: 10 }, (_, index): Extraction['cells'][number] => ({
    sheet: 1, row: index + 1, column: 1, address: `A${index + 1}`, rawType: 'string',
    rawValue: 'x'.repeat(4000), text: 'x'.repeat(4000), displayText: 'x'.repeat(4000),
    styleIndex: null, numberFormat: null, formula: null, formulaKind: 'none', formulaMaster: null,
    cachedValue: null, dateSystem: null, hidden: false, mergedMaster: null, eligibleForScreening: true,
  }));
  return source(data, 'xlsx');
}
const readCells = { tool: 'read_cells', arguments: { sourceId: 's01', anchor: { kind: 'xlsx', sheet: 1, firstCell: 'A1', lastCell: 'A10' } } };
async function exhaustTools(owner: DiscoveryRunOwner) {
  while (owner.snapshot().budget.remaining.toolCalls > 0) {
    expect((await owner.dispatch({ resource: 'tool_call', toolName: 'inventory', input: {} }, async () => ({ kind: 'ok', value: null }))).status).toBe('ok');
  }
}

describe('D5 Copilot round 2 generated regressions', () => {
  it('refuses overlapping screen requests atomically and leaves the unrelated pair available', async () => {
    const { host, owner } = hostFor();
    try {
      page(await host.dispatch(retrieval));
      const [first, refused] = await Promise.all([
        host.dispatch(screen(['pair-001', 'pair-002'])), host.dispatch(screen(['pair-002', 'pair-003'])),
      ]);
      expect(page(first).header).toEqual({ requested: 2, available: 2, unavailable: 0 });
      expect(refused).toMatchObject({ status: 'rejected', code: 'pair_already_requested' });
      const remaining = page(await host.dispatch(screen(['pair-003'])));
      expect(remaining.items).toEqual([expect.objectContaining({ pairId: 'pair-003', availability: 'available' })]);
      expect(owner.snapshot().budget.used.screens).toBe(3);
    } finally { owner.cancel(); }
  });

  it('rechecks batch pair claims after asynchronous preflight without overwriting accepted screens', async () => {
    const { host, owner } = hostFor(textSource(), adapter(true), true);
    try {
      page(await host.dispatch(retrieval));
      const results = await Promise.all([host.dispatch(screen()), host.dispatch(screen())]);
      expect(results.filter(result => result.status === 'ok')).toHaveLength(1);
      expect(results.filter(result => result.status === 'rejected')).toEqual([expect.objectContaining({ code: 'pair_already_requested' })]);
      expect(host.assembleBundle('tool_loop').screens).toEqual(['pair-001', 'pair-002', 'pair-003'].map(pairId => expect.objectContaining({ pairId, availability: 'available' })));
      expect(host.screenBatchEvidence().screenBatches).toHaveLength(1);
      expect(owner.snapshot().budget.used.screens).toBe(3);
    } finally { owner.cancel(); }
  });

  it.each([false, true])('owner screen-reservation refusal leaves unrelated pair claims available (batching=%s)', async batching => {
    const { host, owner } = hostFor(textSource(), adapter(batching), batching);
    try {
      page(await host.dispatch(retrieval));
      owner.reserveScreens(['pair-002']);
      expect(await host.dispatch(screen())).toMatchObject({ status: 'failed' });
      // Check host claims independently of the owner's intentionally spent pair-002 grant.
      if (batching) {
        expect(await host.dispatch(screen())).toMatchObject({ status: 'failed' });
      } else {
        expect(page(await host.dispatch(screen(['pair-003']))).items).toEqual([expect.objectContaining({ pairId: 'pair-003', availability: 'available' })]);
      }
      expect(host.assembleBundle('tool_loop').screens).not.toContainEqual(expect.objectContaining({ pairId: 'pair-001' }));
    } finally { owner.cancel(); }
  });

  it.each([5, 8])('validates an accepted reference spanning %s adjacent 8000-character passages', async count => {
    const { host, owner, packet } = hostFor(textSource(count, 'x'.repeat(8000)));
    const s = packet.sources[0];
    const sourceRefs = [{ sourceId: 's01', originalSha256: s.originalSha256, extractionSha256: s.extractionSha256, anchor: { kind: 'text', start: 0, end: count * 8000 } }];
    try {
      expect(page(await host.dispatch({ tool: 'propose', arguments: { proposals: [{ proposalId: 'p01', kind: 'response', text: 'Generated response', questionProposalId: null, sourceRefs }] } })).header.accepted).toBe(true);
      const scratch = page(await host.dispatch({ tool: 'validate_scratch', arguments: { proposalIds: ['p01'] } }));
      expect(scratch.withheld).toEqual([]);
      expect(scratch.items).toEqual([{ proposalId: 'p01', present: true, kind: 'response', references: [{ index: 0, status: 'located', quote: 'x'.repeat(count * 8000), reason: null }] }]);
      expect(Buffer.byteLength(JSON.stringify(scratch), 'utf8')).toBeLessThan(65536);
    } finally { owner.cancel(); }
  });

  it.each([[9, 'x'], [5, '\u00e9']] as const)('withholds whole scratch references beyond the page byte budget (%s passages, %s)', async (count, character) => {
    const { host, owner, packet } = hostFor(textSource(count, character.repeat(8000)));
    const s = packet.sources[0];
    try {
      expect(page(await host.dispatch({ tool: 'propose', arguments: { proposals: [{
        proposalId: 'p01', kind: 'response', text: 'Generated response', questionProposalId: null,
        sourceRefs: [{ sourceId: 's01', originalSha256: s.originalSha256, extractionSha256: s.extractionSha256, anchor: { kind: 'text', start: 0, end: count * 8000 } }],
      }] } })).header.accepted).toBe(true);
      const scratch = page(await host.dispatch({ tool: 'validate_scratch', arguments: { proposalIds: ['p01'] } }));
      expect(scratch.items).toEqual([]);
      expect(scratch.withheld).toEqual([{ id: 'p01', reason: 'item_exceeds_tool_budget' }]);
    } finally { owner.cancel(); }
  });

  it('paused retrieval refuses before claiming inventory and succeeds after resume', async () => {
    const { host, owner } = hostFor();
    try {
      owner.awaitUser();
      const before = owner.snapshot();
      expect(await host.dispatch(retrieval)).toMatchObject({ status: 'rejected', code: 'run_not_active' });
      expect(owner.snapshot()).toEqual(before);
      expect(host.screenablePairIds()).toEqual([]);
      owner.resume();
      expect(page(await host.dispatch(retrieval)).items).toHaveLength(3);
      expect(host.assembleBundle('tool_loop').candidates).toEqual(retrieval.arguments.candidates);
    } finally { owner.cancel(); }
  });

  it('paused continuation preserves its single-use cursor until resume', async () => {
    const { host, owner } = hostFor(cellSource());
    try {
      const first = page(await host.dispatch(readCells));
      expect(first.nextCursor).not.toBeNull();
      const continuation = { tool: 'read_cells', arguments: { cursor: first.nextCursor } };
      owner.awaitUser();
      expect(await host.dispatch(continuation)).toMatchObject({ status: 'rejected', code: 'run_not_active' });
      owner.resume();
      const next = page(await host.dispatch(continuation));
      expect(next.items[0]).toMatchObject({ address: first.remainingIds[0], status: 'present' });
      expect(await host.dispatch(continuation)).toMatchObject({ status: 'rejected', code: 'invalid_cursor' });
    } finally { owner.cancel(); }
  });

  it.each([false, true])('paused screening refuses before preflight or pair claims and succeeds after resume (batching=%s)', async batching => {
    const screener = adapter(batching);
    let plans = 0;
    const plan = screener.planBatches;
    if (plan) screener.planBatches = (...args) => { plans++; return plan(...args); };
    const { host, owner } = hostFor(textSource(), screener, batching);
    try {
      page(await host.dispatch(retrieval));
      owner.awaitUser();
      expect(await host.dispatch(screen())).toMatchObject({ status: 'rejected', code: 'run_not_active' });
      expect(plans).toBe(0);
      expect(host.screenBatchEvidence().batchesPlanned).toBeNull();
      owner.resume();
      expect(page(await host.dispatch(screen())).header.available).toBe(3);
    } finally { owner.cancel(); }
  });

  it('a pause during batch affordability refuses before recording preflight or claiming pairs', async () => {
    const screener = adapter(true);
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    screener.affordBatches = async () => { await waiting; return { ok: true }; };
    const { host, owner } = hostFor(textSource(), screener, true);
    try {
      page(await host.dispatch(retrieval));
      const pending = host.dispatch(screen());
      owner.awaitUser();
      release();
      expect(await pending).toMatchObject({ status: 'rejected', code: 'run_not_active' });
      expect(host.screenBatchEvidence().batchesPlanned).toBeNull();
      owner.resume();
      expect(page(await host.dispatch(screen())).header.available).toBe(3);
    } finally { release(); owner.cancel(); }
  });

  it('rechecks screen slots after batch preflight without spending the remaining slots on refusal', async () => {
    const screener = adapter(true);
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    screener.affordBatches = async () => { await waiting; return { ok: true }; };
    const { host, owner } = hostFor(textSource(), screener, true);
    try {
      page(await host.dispatch(retrieval));
      const pending = host.dispatch(screen());
      // Another caller consumes 118 slots while the preflight is suspended.
      owner.reserveScreens(Array.from({ length: 118 }, (_, index) => `pair-${String(index + 3).padStart(3, '0')}`));
      release();
      const before = owner.snapshot().budget;
      expect(await pending).toMatchObject({ status: 'rejected', code: 'screen_schedule_unaffordable', issues: [{ path: 'pairIds', code: 'screen_slots_insufficient' }] });
      expect(owner.snapshot().budget).toEqual(before);
      expect(host.screenBatchEvidence().batchesPlanned).toBeNull();
      expect(host.assembleBundle('tool_loop').screens).toEqual([]);
    } finally { release(); owner.cancel(); }
  });

  it.each(['retrieve', 'cursor', 'screen', 'batch'] as const)('tool-budget denial releases preparation state for %s', async kind => {
    const { host, owner } = hostFor(kind === 'cursor' ? cellSource() : textSource(), adapter(kind === 'batch'), kind === 'batch');
    try {
      let request: unknown = retrieval;
      if (kind === 'cursor') {
        const first = page(await host.dispatch(readCells));
        expect(first.nextCursor).not.toBeNull();
        request = { tool: 'read_cells', arguments: { cursor: first.nextCursor } };
      } else if (kind === 'screen' || kind === 'batch') {
        page(await host.dispatch(retrieval)); request = screen();
      }
      await exhaustTools(owner);
      const before = host.screenBatchEvidence();
      for (let attempt = 0; attempt < 2; attempt++) {
        expect(await host.dispatch(request)).toMatchObject({ status: 'denied', reason: 'budget_exhausted' });
      }
      expect(host.screenBatchEvidence()).toEqual(before);
      expect(host.assembleBundle('tool_loop').screens).toEqual([]);
      if (kind === 'retrieve') expect(host.screenablePairIds()).toEqual([]);
    } finally { owner.cancel(); }
  });
});
