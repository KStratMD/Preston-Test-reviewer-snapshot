import { createAnchorResolver, formatA1 } from '../../../../src/blueprint/discovery/anchors';
import { contentDigest, sha256Hex } from '../../../../src/blueprint/discovery/canonical';
import { parseDiscoveryPacket, type Extraction, type PacketSource } from '../../../../src/blueprint/discovery/contracts';
import { DiscoveryRunOwner, type DiscoveryClock } from '../../../../src/blueprint/discovery/runState';
import { createToolCapability, DiscoveryToolHost, type ScreenAdapter } from '../../../../src/blueprint/discovery/tools';
import * as retrieval from '../../../../src/blueprint/discovery/retrieval';
import { EvaluationKeysSchema, evaluatePacketRun } from '../../../../src/blueprint/discovery/evaluate';
import { UsageLedger } from '../../../../src/blueprint/discovery/budget';
import { TraceLog } from '../../../../src/blueprint/discovery/trace';
import { buildScreenInput, screenPolicy } from '../../../../src/blueprint/discovery/screening';
import * as contracts from '../../../../src/blueprint/discovery/contracts';

// Generated data and inert adapters only. No fixture or operational imports.
const clock: DiscoveryClock = { now: () => 0, schedule: () => () => undefined };
function extraction(): Extraction {
  return {
    schemaVersion: 1, parserId: 'd5-generated', parserVersion: '1', policyVersion: 1,
    passages: [], cells: [], pdfRuns: [], gaps: [], inventory: { sheets: [], hiddenSheets: [], pages: null },
  };
}
function packet(data: Extraction, format: PacketSource['format']) {
  const source: PacketSource = {
    sourceId: 's01', displayName: 'generated', format, originalSha256: sha256Hex(Buffer.from('generated')), originalBytes: 9,
    declared: { origin: 'generated', version: '1', date: null, environment: 'test' }, extractionSha256: contentDigest(data), extraction: data,
  };
  const parsed = parseDiscoveryPacket({ format: 'blueprint-discovery-packet', schemaVersion: 1, fixtureId: 'd5-round6-generated', sources: [source], requiredTopics: [] });
  if (parsed.ok === false) throw new Error(JSON.stringify(parsed.issues));
  return parsed;
}
function hostFor(data = extraction(), format: PacketSource['format'] = 'txt', screener: ScreenAdapter = {
  modelId: 'generated-screen', screen: async () => ({ kind: 'failure', code: 'adapter_error' }),
}) {
  const parsed = packet(data, format);
  const owner = DiscoveryRunOwner.create({ clock, ids: { nextRun: () => ({ runId: 'd5-round6', generation: 1 }) }, packetSha256: parsed.packetSha256 });
  owner.begin();
  return { owner, host: new DiscoveryToolHost(createToolCapability({ owner, packet: parsed.packet }), screener) };
}

describe('D5 Copilot round 6 generated regressions', () => {
  it('maximum-gap wide ranges resolve without a per-cell exclusion scan and remain valid', () => {
    const data = extraction();
    data.inventory.sheets = ['Generated'];
    data.cells = Array.from({ length: 50000 }, (_, index): Extraction['cells'][number] => {
      const row = Math.floor(index / 10) + 1; const column = index % 10 + 1;
      return {
        sheet: 1, row, column, address: formatA1(row, column), rawType: 'string' as const, rawValue: 'x', text: 'x', displayText: 'x',
        styleIndex: null, numberFormat: null, formula: null, formulaKind: 'none' as const, formulaMaster: null, cachedValue: null,
        dateSystem: null, hidden: false, mergedMaster: null, eligibleForScreening: true,
      };
    });
    data.gaps = Array.from({ length: 1000 }, () => ({
      code: 'hidden_content_excluded' as const, anchor: { kind: 'xlsx' as const, sheet: 1, firstCell: 'K1', lastCell: 'DX5000' }, detail: '',
    }));
    data.passages = Array.from({ length: 6 }, (_, index) => ({
      passageId: `generated-${index}`, anchor: { kind: 'xlsx' as const, sheet: 1, firstCell: `A${index + 1}`, lastCell: 'J5000' },
      text: 'x', contextPassageIds: [] as string[], eligibleForScreening: true,
    }));
    // Count actual exclusion work, not elapsed time. Instrument only the local
    // resolver input; canonical packet validation below receives plain data.
    let sheetReads = 0;
    const measured = { ...data, cells: data.cells.map(cell => ({
      ...cell, get sheet() {
        sheetReads++;
        // Fail promptly on the old 299,850,000-comparison scan.
        if (sheetReads > 1000000) expect(sheetReads).toBeLessThanOrEqual(1000000);
        return cell.sheet;
      },
    })) };
    const resolve = createAnchorResolver('xlsx', measured);
    for (const passage of data.passages) expect(resolve(passage.anchor).ok).toBe(true);
    expect(sheetReads).toBeLessThanOrEqual(1000000);
    expect(packet(data, 'xlsx').ok).toBe(true);
  }, 15000);

  it.each([false, true])('prepared cleanup cannot change a traced screen response before publication (batching=%s)', async batching => {
    const data = extraction();
    data.passages = [{ passageId: 'generated', anchor: { kind: 'text', start: 0, end: 1 }, text: 'x', contextPassageIds: [], eligibleForScreening: true }];
    const parsed = packet(data, 'txt');
    const owner = DiscoveryRunOwner.create({ clock, ids: { nextRun: () => ({ runId: 'd5-round6', generation: 1 }) }, packetSha256: parsed.packetSha256 });
    const response = [{ pairId: 'pair-001', modelId: 'generated-screen', availability: 'available', label: 'supports_text' }];
    const expectedDigest = contentDigest(response);
    let closed = false;
    const prepare = async () => ({
      ok: true as const, attempt: async () => ({ kind: 'ok' as const, value: response }),
      close: async () => { response[0].label = 'contradicts_text'; closed = true; },
    });
    const screener: ScreenAdapter = {
      modelId: 'generated-screen', screen: async () => ({ kind: 'failure', code: 'adapter_error' }), prepare,
      ...(batching ? {
        planBatches: () => ({ ok: true as const, batches: [{ batchId: 'batch-001', pairIds: ['pair-001'], requestBytes: 100, byteEstimateTokens: 25, requestSha256: 'a'.repeat(64) }], oversizePairIds: [], perBatchReservationMicroUsd: 1 }),
        affordBatches: async () => ({ ok: true as const }), prepareBatch: prepare,
      } : {}),
    };
    owner.begin();
    const host = new DiscoveryToolHost(createToolCapability({ owner, packet: parsed.packet }), screener, 'replay', batching ? 'fixed_pipeline' : 'off');
    try {
      expect((await host.dispatch({ tool: 'retrieve_pairs', arguments: { candidates: [{ candidateId: 'c01', text: 'Generated claim', sourceRefs: [] }] } })).status).toBe('ok');
      expect((await host.dispatch({ tool: 'screen_pairs', arguments: { pairIds: ['pair-001'] } })).status).toBe('ok');
      expect(closed).toBe(true);
      expect(response[0].label).toBe('contradicts_text'); // cleanup really changed the original
      expect(owner.trace().events.find(event => event.resource === 'screen' && event.event === 'settle')).toMatchObject({ outputSha256: expectedDigest });
      expect(host.assembleBundle('tool_loop').screens).toEqual([expect.objectContaining({ label: 'supports_text' })]);
    } finally { owner.cancel(); }
  });

  it('profiles index maximum gaps instead of testing every gap for every cell', async () => {
    const data = extraction(); data.inventory.sheets = ['Generated'];
    data.cells = Array.from({ length: 50000 }, (_, index): Extraction['cells'][number] => ({
      sheet: 1, row: Math.floor(index / 10) + 1, column: index % 10 + 1, address: formatA1(Math.floor(index / 10) + 1, index % 10 + 1),
      rawType: 'string', rawValue: 'x', text: 'x', displayText: 'x', styleIndex: null, numberFormat: null,
      formula: null, formulaKind: 'none' as const, formulaMaster: null, cachedValue: null, dateSystem: null,
      hidden: false, mergedMaster: null, eligibleForScreening: true,
    }));
    data.gaps = Array.from({ length: 1000 }, () => ({
      code: 'hidden_content_excluded' as const, anchor: { kind: 'xlsx' as const, sheet: 1, firstCell: 'K1', lastCell: 'DX5000' }, detail: '',
    }));
    const { host, owner } = hostFor(data, 'xlsx');
    let comparisons = 0;
    const original = retrieval.cellMatcher;
    const matcher = jest.spyOn(retrieval, 'cellMatcher').mockImplementation(anchor => {
      const covers = original(anchor);
      return cell => { comparisons++; return covers(cell); };
    });
    try {
      expect((await host.dispatch({ tool: 'profile_columns', arguments: { sourceId: 's01', sheet: 1, columns: [1] } })).status).toBe('ok');
      expect(comparisons).toBeLessThanOrEqual(1000000); // pickup: 50,000,000
    } finally { matcher.mockRestore(); owner.cancel(); }
  }, 15000);

  it('cancellation between attempt settlement and dispatch publication fences the detached value', async () => {
    const { owner } = hostFor();
    let deliver!: (result: { kind: 'ok'; value: { text: string } }) => void;
    const response = new Promise<{ kind: 'ok'; value: { text: string } }>(resolve => { deliver = resolve; });
    try {
      const pending = owner.dispatch({ resource: 'model_turn', toolName: null, input: {} }, () => response);
      await Promise.resolve(); // owner has acquired its permit and attached result handlers
      deliver({ kind: 'ok', value: { text: 'Generated' } });
      queueMicrotask(() => queueMicrotask(() => owner.cancel()));
      expect(await pending).toEqual({ status: 'fenced', attempts: 1 });
      expect(owner.snapshot().status).toBe('cancelled');
    } finally { owner.cancel(); }
  });

  it('queued proposal inputs are detached before callers can change the observed request', async () => {
    const { host, owner } = hostFor();
    const proposals = [{ proposalId: 'p01', kind: 'question', text: 'Original', sourceRefs: [] as never[] }];
    try {
      const pending = host.dispatch({ tool: 'propose', arguments: { proposals } });
      proposals[0].text = 'Changed after dispatch';
      expect((await pending).status).toBe('ok');
      expect(host.assembleBundle('tool_loop').proposals[0].text).toBe('Original');
      expect(proposals[0].text).toBe('Changed after dispatch');
    } finally { owner.cancel(); }
  });

  it('oversized batch plans are refused before scanning their entries', async () => {
    let entriesRead = 0;
    const batch = { batchId: 'batch-001', pairIds: ['pair-001'], requestBytes: 100, byteEstimateTokens: 25, requestSha256: 'a'.repeat(64) };
    const batches = Array.from({ length: 121 }, () => batch);
    Object.defineProperty(batches, 0, { enumerable: true, get: () => { entriesRead++; return batch; } });
    const data = extraction();
    data.passages = [{ passageId: 'generated', anchor: { kind: 'text', start: 0, end: 1 }, text: 'x', contextPassageIds: [], eligibleForScreening: true }];
    const parsed = packet(data, 'txt');
    const owner = DiscoveryRunOwner.create({ clock, ids: { nextRun: () => ({ runId: 'd5-round6', generation: 1 }) }, packetSha256: parsed.packetSha256 });
    owner.begin();
    const host = new DiscoveryToolHost(createToolCapability({ owner, packet: parsed.packet }), {
      modelId: 'generated-screen', screen: async () => ({ kind: 'failure', code: 'adapter_error' }),
      planBatches: () => ({ ok: true, batches, oversizePairIds: [], perBatchReservationMicroUsd: 1 }),
      affordBatches: async () => ({ ok: true }), prepareBatch: async () => ({ ok: false, code: 'policy' }),
    }, 'replay', 'fixed_pipeline');
    try {
      await host.dispatch({ tool: 'retrieve_pairs', arguments: { candidates: [{ candidateId: 'c01', text: 'Generated', sourceRefs: [] }] } });
      expect(await host.dispatch({ tool: 'screen_pairs', arguments: { pairIds: ['pair-001'] } })).toMatchObject({ status: 'rejected', code: 'screen_plan_refused' });
      expect(entriesRead).toBe(0); // pickup scans entries before checking the partition
    } finally { owner.cancel(); }
  });

  it('observations refuse a mismatched supplied digest without storing an inconsistent value', () => {
    const { host, owner } = hostFor();
    try {
      const before = host.observations();
      expect(host.observe('model_input', { text: 'Generated' }, '0'.repeat(64))).toBe(false);
      expect(host.observations()).toEqual(before);
      expect(host.observedValue('0'.repeat(64))).toBeUndefined();
      expect(owner.snapshot()).toMatchObject({ status: 'failed', reason: 'invalid_output' });
    } finally { owner.cancel(); }
  });

  it('noncanonical observations fail atomically without leaving an orphan log entry', () => {
    const { host, owner } = hostFor();
    try {
      const before = host.observations();
      expect(host.observe('model_input', { text: undefined }, '0'.repeat(64))).toBe(false);
      expect(host.observations()).toEqual(before);
      expect(owner.snapshot()).toMatchObject({ status: 'failed', reason: 'invalid_output' });
    } finally { owner.cancel(); }
  });

  it('terminal owners refuse new direct observations', () => {
    const { host, owner } = hostFor();
    const before = host.observations(); owner.cancel();
    expect(host.observe('model_input', { text: 'Late' })).toBe(false);
    expect(host.observations()).toEqual(before);
  });

  it('distinct no-progress steps cannot grow beyond the admitted-attempt bound', () => {
    const { owner } = hostFor();
    try {
      for (let index = 0; index < 172; index++) expect(owner.noteStep({ index })).toBe('continue');
      expect(owner.noteStep({ index: 172 })).toBe('not_running');
      expect(owner.snapshot()).toMatchObject({ status: 'failed', reason: 'budget_exhausted' });
    } finally { owner.cancel(); }
  });

  it('usage sums that exceed safe integer capacity become explicitly unknown', () => {
    const usage = new UsageLedger();
    usage.record({ inputTokens: Number.MAX_SAFE_INTEGER, outputTokens: 0 });
    usage.record({ inputTokens: 1, outputTokens: 0 });
    expect(usage.summary()).toEqual({ attempts: 2, reportedAttempts: 1, unknownAttempts: 1, inputTokens: null, outputTokens: null });
  });

  it('trace limit configuration is detached from the caller', () => {
    const limits = { maxEvents: 512, maxBytes: 524288 };
    const log = new TraceLog(limits);
    limits.maxEvents = 1; limits.maxBytes = 1;
    const { owner } = hostFor();
    try {
      const { seq: _seq, pairIds, ...event } = owner.trace().events[0];
      expect(log.append({ ...event, ...(pairIds === undefined ? {} : { pairIds: [...pairIds] }) })).toBe(true);
      expect(log.events).toHaveLength(1);
    } finally { owner.cancel(); }
  });

  it.each(['packets', 'opposingPairs', 'requiredFacts', 'evidence'] as const)('evaluation key %s lists have a pre-element policy bound', field => {
    const ref = { sourceId: 's01', passageId: 'generated' };
    const opposing = { id: 'OP-A1', claimCase: 'S01', opposing: ref, expectedLabel: 'supports_text' };
    const fact = { id: 'F-A1', topic: 'Generated', fact: 'Generated', evidence: [ref] };
    const key = { fixtureId: 'd5-generated', casePassages: { S01: ref }, opposingPairs: [opposing], requiredFacts: [fact] };
    const keys = { format: 'blueprint-discovery-evaluation-keys', schemaVersion: 1, keyStatus: 'provisional_development_keys', note: 'Generated', packets: [key] };
    expect(EvaluationKeysSchema.safeParse(keys).success).toBe(true);
    if (field === 'packets') keys.packets = Array.from({ length: 13 }, () => key);
    if (field === 'opposingPairs') key.opposingPairs = Array.from({ length: 121 }, () => opposing);
    if (field === 'requiredFacts') key.requiredFacts = Array.from({ length: 65 }, () => fact);
    if (field === 'evidence') fact.evidence = Array.from({ length: 5 }, () => ref);
    expect(EvaluationKeysSchema.safeParse(keys).success).toBe(false);
  });

  it('screen input and policy reuse a passage index for all context lookups', () => {
    const data = extraction();
    data.passages = Array.from({ length: 10 }, (_, index) => ({
      passageId: `generated-${index}`, anchor: { kind: 'text' as const, start: index, end: index + 1 }, text: 'x',
      contextPassageIds: index === 9 ? Array.from({ length: 8 }, (__, at) => `generated-${at}`) : [] as string[], eligibleForScreening: true,
    }));
    const parsed = packet(data, 'txt');
    const pair = { pairId: 'pair-001', candidateId: 'c01', sourceId: 's01', passageId: 'generated-9', cited: false };
    const find = jest.spyOn(Array.prototype, 'find');
    try {
      expect(buildScreenInput(parsed.packet, pair, 'Generated').context).toHaveLength(8);
      expect(screenPolicy(parsed.packet, pair)).toEqual({ formulaCacheDependent: false });
      expect(find.mock.contexts.filter(value => value === parsed.packet.sources[0].extraction.passages)).toHaveLength(0);
    } finally { find.mockRestore(); }
  });

  it('repeated generated overflow queries use indexed membership without expanding the tail', async () => {
    const data = extraction();
    data.passages = Array.from({ length: 121 }, (_, index) => ({
      passageId: `generated-${index}`, anchor: { kind: 'text' as const, start: index, end: index + 1 }, text: 'x', contextPassageIds: [] as string[], eligibleForScreening: true,
    }));
    const { host, owner } = hostFor(data);
    const parsed = packet(data, 'txt');
    const expansion = jest.spyOn(retrieval, 'overflowPassages');
    try {
      await host.dispatch({ tool: 'retrieve_pairs', arguments: { candidates: [{ candidateId: 'c01', text: 'Generated', sourceRefs: [] }] } });
      const evidence = { sourceId: 's01', passageId: 'generated-120' };
      const result = evaluatePacketRun({
        bundle: host.assembleBundle('tool_loop'), packet: parsed.packet,
        cases: [{ id: 'S01', claim: 'Generated', expectedLabel: 'supports_text' }, { id: 'S02', claim: 'Generated', expectedLabel: 'supports_text' }],
        key: { fixtureId: 'd5-round6-generated', casePassages: { S01: evidence, S02: evidence }, opposingPairs: [], requiredFacts: [] },
      });
      expect(result.labels.counts.overflow).toBe(2);
      expect(expansion).toHaveBeenCalledTimes(0); // pickup expands the same tail twice
    } finally { expansion.mockRestore(); owner.cancel(); }
  });

  it('semantic facts resolve each proposal reference once rather than once per fact', async () => {
    const data = extraction();
    data.passages = [{ passageId: 'generated', anchor: { kind: 'text', start: 0, end: 1 }, text: 'x', contextPassageIds: [], eligibleForScreening: true }];
    const { host, owner } = hostFor(data); const parsed = packet(data, 'txt');
    const source = parsed.packet.sources[0];
    const ref = { sourceId: 's01', originalSha256: source.originalSha256, extractionSha256: source.extractionSha256, anchor: { kind: 'text', start: 0, end: 1 } };
    try {
      await host.dispatch({ tool: 'propose', arguments: { proposals: [{ proposalId: 'p01', kind: 'question', text: 'Generated', sourceRefs: [ref] }] } });
      const resolve = jest.spyOn(contracts, 'resolveSourceRef');
      try {
        const result = evaluatePacketRun({ bundle: host.assembleBundle('tool_loop'), packet: parsed.packet, cases: [], key: {
          fixtureId: 'd5-round6-generated', casePassages: {}, opposingPairs: [],
          requiredFacts: Array.from({ length: 64 }, () => ({ id: 'F-A1', topic: 'Generated', fact: 'Generated', evidence: [{ sourceId: 's01', passageId: 'generated' }] })),
        } });
        expect(result.semanticOmissions.covered).toHaveLength(64);
        expect(resolve).toHaveBeenCalledTimes(1); // pickup: 64 resolutions
      } finally { resolve.mockRestore(); }
    } finally { owner.cancel(); }
  });

  it('oversized owner batch grants are refused before mapping any grant', async () => {
    const { owner } = hostFor();
    try {
      const grant = owner.reserveScreens(['pair-001']).granted[0];
      const grants = Array.from({ length: 7 }, () => grant);
      let reads = 0;
      Object.defineProperty(grants, 0, { enumerable: true, get: () => { reads++; return grant; } });
      await expect(owner.dispatchScreenBatch(grants, {
        batchId: 'batch-001', pairIds: ['pair-001'], input: {}, bodySha256: 'a'.repeat(64),
      }, async () => ({ kind: 'ok', value: null }))).rejects.toThrow('invalid_grant');
      expect(reads).toBe(0);
    } finally { owner.cancel(); }
  });

  it('retrieval counts maximum candidate overflow without walking the Cartesian tail', () => {
    const data = extraction();
    data.passages = Array.from({ length: 121 }, (_, index) => ({
      passageId: `generated-${index}`, anchor: { kind: 'text' as const, start: index, end: index + 1 }, text: 'x', contextPassageIds: [] as string[], eligibleForScreening: true,
    }));
    const parsed = packet(data, 'txt');
    const candidates = retrieval.validateCandidates(parsed.packet, Array.from({ length: 24 }, (_, index) => ({
      candidateId: `c${String(index + 1).padStart(2, '0')}`, text: 'Generated', sourceRefs: [] as never[],
    })));
    if (candidates.ok === false) throw new Error(JSON.stringify(candidates.issues));
    const original = Array.prototype[Symbol.iterator];
    let visits = 0;
    const iterator = jest.spyOn(Array.prototype, Symbol.iterator).mockImplementation(function* (this: unknown[]) {
      for (const item of original.call(this)) {
        if (item && typeof item === 'object' && 'sourceId' in item && 'passageId' in item && 'anchor' in item) visits++;
        yield item;
      }
    });
    try {
      const result = retrieval.enumeratePairs(parsed.packet, candidates.candidates);
      expect(result.eligiblePairs).toBe(2904);
      expect(result.screenable).toHaveLength(120);
      expect(result.overflow).toHaveLength(24);
      expect(result.overflow.reduce((sum, item) => sum + item.pairs, 0)).toBe(2784);
      expect(visits).toBeLessThanOrEqual(120); // pickup walks all 2,904 pairs
    } finally { iterator.mockRestore(); }
  });

  it('overlapping exclusion rectangles preserve their union at row and sheet boundaries', () => {
    const data = extraction(); data.inventory.sheets = ['One', 'Two'];
    data.cells = Array.from({ length: 24 }, (_, index): Extraction['cells'][number] => ({
      sheet: Math.floor(index / 12) + 1, row: Math.floor(index % 12 / 3) + 1, column: index % 3 + 1,
      address: formatA1(Math.floor(index % 12 / 3) + 1, index % 3 + 1), rawType: 'string', rawValue: 'x', text: 'x', displayText: 'x',
      styleIndex: null, numberFormat: null, formula: null, formulaKind: 'none', formulaMaster: null, cachedValue: null, dateSystem: null,
      hidden: false, mergedMaster: null, eligibleForScreening: true,
    }));
    data.gaps = [
      { code: 'hidden_content_excluded', anchor: { kind: 'xlsx', sheet: 1, firstCell: 'A1', lastCell: 'B2' }, detail: '' },
      { code: 'hidden_content_excluded', anchor: { kind: 'xlsx', sheet: 1, firstCell: 'B2', lastCell: 'C3' }, detail: '' },
    ];
    const resolve = createAnchorResolver('xlsx', data);
    for (const cell of data.cells) {
      const excluded = cell.sheet === 1 && ((cell.row <= 2 && cell.column <= 2) || (cell.row >= 2 && cell.row <= 3 && cell.column >= 2));
      expect(resolve({ kind: 'xlsx', sheet: cell.sheet, firstCell: cell.address, lastCell: cell.address })).toEqual(
        excluded ? { ok: false, reason: 'hidden_content_excluded' } : { ok: true, quote: 'x', headerContext: null },
      );
    }
  });
});
