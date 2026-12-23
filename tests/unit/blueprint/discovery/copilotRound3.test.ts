import { contentDigest, sha256Hex } from '../../../../src/blueprint/discovery/canonical';
import { parseDiscoveryPacket, type Extraction, type PacketSource } from '../../../../src/blueprint/discovery/contracts';
import { DiscoveryRunOwner, type DiscoveryClock } from '../../../../src/blueprint/discovery/runState';
import { createToolCapability, DiscoveryToolHost, type ScreenAdapter, type ToolOutcome } from '../../../../src/blueprint/discovery/tools';

// Generated packet and inert adapters only; no fixture or operational imports.
const clock: DiscoveryClock = { now: () => 0, schedule: () => () => undefined };
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
const drain = () => new Promise<void>(resolve => setImmediate(resolve));
function textSource(count = 2, text = 'Public'): PacketSource {
  const data: Extraction = {
    schemaVersion: 1, parserId: 'd5-generated', parserVersion: '1', policyVersion: 1,
    passages: Array.from({ length: count }, (_, index) => ({
      passageId: `generated-${index}`, anchor: { kind: 'text' as const, start: index * text.length, end: (index + 1) * text.length },
      text, contextPassageIds: [] as string[], eligibleForScreening: true,
    })),
    cells: [], pdfRuns: [], gaps: [], inventory: { sheets: [], hiddenSheets: [], pages: null },
  };
  return {
    sourceId: 's01', displayName: 'generated.txt', format: 'txt', originalSha256: sha256Hex(Buffer.from('generated')), originalBytes: 9,
    declared: { origin: 'generated', version: '1', date: null, environment: 'test' }, extractionSha256: contentDigest(data), extraction: data,
  };
}
const answer = (pairId: string) => ({ pairId, modelId: 'generated-screen', availability: 'available', label: 'supports_text' });
function adapter(batching = false): ScreenAdapter {
  const pairs = new Map<string, string[]>();
  return {
    modelId: 'generated-screen', screen: async input => ({ kind: 'ok', value: [answer(input.pairId)] }),
    ...(batching ? {
      planBatches: (inputs => ({
        ok: true, batches: inputs.map((input, index) => {
          const batchId = `batch-${String(index + 1).padStart(3, '0')}`;
          pairs.set(batchId, [input.pairId]);
          return { batchId, pairIds: [input.pairId], requestBytes: 100, byteEstimateTokens: 25, requestSha256: 'a'.repeat(64) };
        }), oversizePairIds: [], perBatchReservationMicroUsd: 1,
      })) as NonNullable<ScreenAdapter['planBatches']>,
      affordBatches: async () => ({ ok: true as const }),
      prepareBatch: async (id: string) => ({ ok: true as const, attempt: async () => ({ kind: 'ok' as const, value: pairs.get(id)!.map(answer) }), close: async () => undefined }),
    } : {}),
  };
}
function hostFor(input = textSource(), screener = adapter(), batching = false, requiredTopics: string[] = []) {
  const parsed = parseDiscoveryPacket({ format: 'blueprint-discovery-packet', schemaVersion: 1, fixtureId: 'd5-round3-generated', sources: [input], requiredTopics });
  if (parsed.ok === false) throw new Error(JSON.stringify(parsed.issues));
  const owner = DiscoveryRunOwner.create({ clock, ids: { nextRun: () => ({ runId: 'd5-round3', generation: 1 }) }, packetSha256: parsed.packetSha256 });
  owner.begin();
  return { owner, packet: parsed.packet, host: new DiscoveryToolHost(createToolCapability({ owner, packet: parsed.packet }), screener, 'replay', batching ? 'fixed_pipeline' : 'off') };
}
function page(result: ToolOutcome) {
  if (result.status !== 'ok') throw new Error(JSON.stringify(result));
  return result.page;
}
const retrieve = { tool: 'retrieve_pairs', arguments: { candidates: [{ candidateId: 'c01', text: 'Original claim', sourceRefs: [] as never[] }] } };
const screen = { tool: 'screen_pairs', arguments: { pairIds: ['pair-001', 'pair-002'] } };

describe('D5 Copilot round 3 generated regressions', () => {
  it.each([false, true])('cancellation during delayed close never publishes late screen labels (batching=%s)', async batching => {
    const entered = deferred(); const release = deferred();
    const screener = adapter(batching);
    const close = async () => { entered.resolve(); await release.promise; };
    if (batching) {
      const prepare = screener.prepareBatch!;
      screener.prepareBatch = async (...args) => ({ ...await prepare(...args), close });
    } else {
      screener.prepare = async input => ({ ok: true, attempt: async () => ({ kind: 'ok', value: [answer(input.pairId)] }), close });
    }
    const { host, owner } = hostFor(textSource(), screener, batching);
    try {
      page(await host.dispatch(retrieve));
      const pending = host.dispatch(screen);
      await entered.promise;
      owner.cancel();
      expect(await pending).toEqual({ status: 'fenced', tool: 'screen_pairs' });
      const before = host.stateDigest();
      release.resolve();
      await host.screenBatchesSettled(); await drain();
      expect(host.assembleBundle('tool_loop').screens).toEqual([]);
      expect(host.stateDigest()).toBe(before);
      if (batching) expect(host.screenBatchEvidence().screenBatches).toEqual([
        expect.objectContaining({ batchId: 'batch-001', attempts: 1, outcome: 'failed', reason: 'run_ended' }),
        expect.objectContaining({ batchId: 'batch-002', attempts: 1, outcome: 'failed', reason: 'run_ended' }),
      ]);
    } finally { release.resolve(); owner.cancel(); }
  });

  it.each([true, false])('cancellation during affordability publishes no late rejection observation (affordable=%s)', async affordable => {
    const entered = deferred(); const release = deferred(); const screener = adapter(true);
    screener.affordBatches = async () => { entered.resolve(); await release.promise; return affordable ? { ok: true } : { ok: false, code: 'session_cap' }; };
    const { host, owner } = hostFor(textSource(), screener, true);
    try {
      page(await host.dispatch(retrieve));
      const pending = host.dispatch(screen); await entered.promise;
      owner.cancel(); const before = host.stateDigest(); release.resolve();
      expect(await pending).toEqual({ status: 'fenced', tool: 'screen_pairs' });
      expect(host.stateDigest()).toBe(before);
      expect(host.screenBatchEvidence().batchesPlanned).toBeNull();
      expect(host.assembleBundle('tool_loop').screens).toEqual([]);
    } finally { release.resolve(); owner.cancel(); }
  });

  it('cancellation during batch preparation closes the reservation without preparing later batches', async () => {
    const entered = deferred(); const release = deferred(); const screener = adapter(true);
    const prepare = screener.prepareBatch!; const prepared: string[] = []; const closed: string[] = [];
    screener.prepareBatch = async (id, binding) => {
      prepared.push(id); const result = await prepare(id, binding);
      entered.resolve(); await release.promise;
      return { ...result, close: async () => { closed.push(id); } };
    };
    const { host, owner } = hostFor(textSource(), screener, true);
    try {
      page(await host.dispatch(retrieve)); const pending = host.dispatch(screen); await entered.promise;
      owner.cancel(); expect(await pending).toMatchObject({ status: 'fenced' }); release.resolve();
      await host.screenBatchesSettled();
      expect(prepared).toEqual(['batch-001']); expect(closed).toEqual(['batch-001']);
      expect(host.assembleBundle('tool_loop').screens).toEqual([]);
      expect(host.screenBatchEvidence().screenBatches).toEqual(['batch-001', 'batch-002'].map(batchId => expect.objectContaining({ batchId, attempts: 0, outcome: 'not_dispatched', reason: 'run_ended' })));
    } finally { release.resolve(); owner.cancel(); }
  });

  it('cancellation before a read listing resumes creates neither withholding entries nor continuation cursors', async () => {
    const { host, owner } = hostFor(textSource(3, '\u0001'.repeat(8000)));
    // Observe cache effects directly: a terminal run cannot consume any new cursor.
    const cache = host as unknown as { cursors: Map<string, unknown>; withheldItems: Set<string> };
    try {
      const pending = host.dispatch({ tool: 'read_passage', arguments: { sourceId: 's01', passageId: 'generated-0', adjacentContext: 2 } });
      await Promise.resolve(); owner.cancel();
      expect(await pending).toMatchObject({ status: 'fenced' }); await drain();
      expect(cache.cursors.size).toBe(0); expect(cache.withheldItems.size).toBe(0);
    } finally { owner.cancel(); }
  });

  it('cancellation during refused-batch cleanup keeps settlement records without publishing unavailable screens', async () => {
    const entered = deferred(); const release = deferred(); const screener = adapter(true);
    const prepare = screener.prepareBatch!;
    screener.prepareBatch = async (id, binding) => id === 'batch-002'
      ? { ok: false, code: 'spend_denied' }
      : { ...await prepare(id, binding), close: async () => { entered.resolve(); await release.promise; } };
    const { host, owner } = hostFor(textSource(), screener, true);
    try {
      page(await host.dispatch(retrieve)); const pending = host.dispatch(screen); await entered.promise;
      owner.cancel(); expect(await pending).toMatchObject({ status: 'fenced' }); release.resolve();
      await host.screenBatchesSettled();
      expect(host.assembleBundle('tool_loop').screens).toEqual([]);
      expect(host.screenBatchEvidence().screenBatches).toEqual(['batch-001', 'batch-002'].map(batchId => expect.objectContaining({ batchId, attempts: 0, outcome: 'not_dispatched', reason: 'run_ended' })));
    } finally { release.resolve(); owner.cancel(); }
  });

  it('a smaller accepted scratch reference replaces an oversized reference under the same proposal ID', async () => {
    const { host, owner, packet } = hostFor(textSource(9, 'x'.repeat(8000)));
    const source = packet.sources[0];
    const propose = (end: number) => ({ tool: 'propose', arguments: { proposals: [{
      proposalId: 'p01', kind: 'response', text: 'Generated response', questionProposalId: null as string | null,
      sourceRefs: [{ sourceId: 's01', originalSha256: source.originalSha256, extractionSha256: source.extractionSha256, anchor: { kind: 'text', start: 0, end } }],
    }] } });
    const scratch = { tool: 'validate_scratch', arguments: { proposalIds: ['p01'] } };
    try {
      expect(page(await host.dispatch(propose(72000))).header.accepted).toBe(true);
      expect(page(await host.dispatch(scratch)).withheld).toEqual([{ id: 'p01', reason: 'item_exceeds_tool_budget' }]);
      expect(page(await host.dispatch(propose(8000))).header.accepted).toBe(true);
      const result = page(await host.dispatch(scratch));
      expect(result.withheld).toEqual([]);
      expect(result.items).toEqual([{ proposalId: 'p01', present: true, kind: 'response', references: [{ index: 0, status: 'located', quote: 'x'.repeat(8000), reason: null }] }]);
    } finally { owner.cancel(); }
  });

  it('review bundle coverage becomes readable under the same ID when changed exposure makes it fit', async () => {
    // The initial page is 65,537 bytes. Moving only the first topic to the
    // located array removes one comma and makes the changed page fit exactly.
    const firstTopic = 'm' + '\u0001'.repeat(199);
    const topics = [firstTopic, ...Array<string>(53).fill('\u0001'.repeat(200)), 'z' + '\u0001'.repeat(31)];
    const { host, owner } = hostFor(textSource(1, firstTopic), adapter(), false, topics);
    try {
      expect(page(await host.dispatch({ tool: 'review_bundle', arguments: {} })).withheld).toEqual([{ id: 'coverage', reason: 'item_exceeds_tool_budget' }]);
      page(await host.dispatch({ tool: 'read_passage', arguments: { sourceId: 's01', passageId: 'generated-0', adjacentContext: 0 } }));
      const result = page(await host.dispatch({ tool: 'review_bundle', arguments: {} }));
      expect(result.withheld).toEqual([]);
      expect(result.items).toEqual([expect.objectContaining({ section: 'coverage', id: 'coverage', value: expect.objectContaining({ lexicallyLocatedTopics: [firstTopic], unlocatedTopics: topics.slice(1) }) })]);
      expect(Buffer.byteLength(JSON.stringify(result), 'utf8')).toBe(65536);
    } finally { owner.cancel(); }
  });

  it('scratch continuations preserve old content after a proposal replacement', async () => {
    const { host, owner, packet } = hostFor(textSource(5, 'x'.repeat(8000)));
    const source = packet.sources[0];
    const proposal = (proposalId: string, end: number) => ({
      proposalId, kind: 'response', text: 'Generated response', questionProposalId: null as string | null,
      sourceRefs: [{ sourceId: 's01', originalSha256: source.originalSha256, extractionSha256: source.extractionSha256, anchor: { kind: 'text', start: 0, end } }],
    });
    try {
      expect(page(await host.dispatch({ tool: 'propose', arguments: { proposals: [proposal('p01', 40000), proposal('p02', 40000)] } })).header.accepted).toBe(true);
      const first = page(await host.dispatch({ tool: 'validate_scratch', arguments: { proposalIds: ['p01', 'p02'] } }));
      expect(first.nextCursor).not.toBeNull();
      expect(page(await host.dispatch({ tool: 'propose', arguments: { proposals: [proposal('p02', 8000)] } })).header.accepted).toBe(true);
      const fresh = page(await host.dispatch({ tool: 'validate_scratch', arguments: { proposalIds: ['p02'] } }));
      expect(fresh.items).toEqual([expect.objectContaining({ proposalId: 'p02', references: [expect.objectContaining({ quote: 'x'.repeat(8000) })] })]);
      const old = page(await host.dispatch({ tool: 'validate_scratch', arguments: { cursor: first.nextCursor } }));
      expect(old.items).toEqual([expect.objectContaining({ proposalId: 'p02', references: [expect.objectContaining({ quote: 'x'.repeat(40000) })] })]);
      expect(await host.dispatch({ tool: 'validate_scratch', arguments: { cursor: first.nextCursor } })).toMatchObject({ status: 'rejected', code: 'invalid_cursor' });
    } finally { owner.cancel(); }
  });
});
