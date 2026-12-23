import { contentDigest, sha256Hex } from '../../../../src/blueprint/discovery/canonical';
import { parseDiscoveryPacket, type Extraction, type PacketSource } from '../../../../src/blueprint/discovery/contracts';
import { evaluatePacketRun, type PacketKey } from '../../../../src/blueprint/discovery/evaluate';
import { DISCOVERY_LIMITS } from '../../../../src/blueprint/discovery/limits';
import { DiscoveryRunOwner, type AttemptResult, type DiscoveryClock } from '../../../../src/blueprint/discovery/runState';
import { createToolCapability, DiscoveryToolHost } from '../../../../src/blueprint/discovery/tools';
import { TraceLog, type TraceEventInput } from '../../../../src/blueprint/discovery/trace';

// Generated in-memory data and inert adapters only; no fixture or operational imports.
const clock: DiscoveryClock = { now: () => 0, schedule: () => () => undefined };
function ownerFor(packetSha256 = 'a'.repeat(64)) {
  return DiscoveryRunOwner.create({ clock, ids: { nextRun: () => ({ runId: 'd5-round7', generation: 1 }) }, packetSha256 });
}
async function scoringInput() {
  const extraction: Extraction = {
    schemaVersion: 1, parserId: 'd5-generated', parserVersion: '1', policyVersion: 1,
    passages: [{ passageId: 'generated', anchor: { kind: 'text', start: 0, end: 1 }, text: 'x', contextPassageIds: [], eligibleForScreening: true }],
    cells: [], pdfRuns: [], gaps: [], inventory: { sheets: [], hiddenSheets: [], pages: null },
  };
  const source: PacketSource = {
    sourceId: 's01', displayName: 'generated', format: 'txt', originalSha256: sha256Hex(Buffer.from('generated')), originalBytes: 9,
    declared: { origin: 'generated', version: '1', date: null, environment: 'test' }, extractionSha256: contentDigest(extraction), extraction,
  };
  const parsed = parseDiscoveryPacket({ format: 'blueprint-discovery-packet', schemaVersion: 1, fixtureId: 'd5-round7-generated', sources: [source], requiredTopics: [] });
  if (parsed.ok === false) throw new Error(JSON.stringify(parsed.issues));
  const owner = ownerFor(parsed.packetSha256);
  owner.begin();
  const host = new DiscoveryToolHost(createToolCapability({ owner, packet: parsed.packet }), {
    modelId: 'generated-screen', screen: async () => ({ kind: 'ok', value: [
      { pairId: 'pair-001', modelId: 'generated-screen', availability: 'available', label: 'supports_text' },
    ] }),
  });
  try {
    expect((await host.dispatch({ tool: 'retrieve_pairs', arguments: { candidates: [{ candidateId: 'c01', text: 'Generated claim', sourceRefs: [] }] } })).status).toBe('ok');
    expect((await host.dispatch({ tool: 'screen_pairs', arguments: { pairIds: ['pair-001'] } })).status).toBe('ok');
    const evidence = { sourceId: 's01', passageId: 'generated' };
    const key: PacketKey = {
      fixtureId: parsed.packet.fixtureId, casePassages: { S01: evidence },
      opposingPairs: [{ id: 'OP-A1', claimCase: 'S01', opposing: evidence, expectedLabel: 'supports_text' }],
      requiredFacts: [{ id: 'F-A1', topic: 'Generated', fact: 'Generated fact', evidence: [evidence] }],
    };
    return {
      packet: parsed.packet, bundle: host.assembleBundle('tool_loop'), key,
      cases: [{ id: 'S01', claim: 'Generated claim', expectedLabel: 'supports_text' as const }],
    };
  } finally { owner.cancel(); }
}
const expectedScore = {
  qualityEvidence: 'contract_only',
  labels: {
    total: 1, counts: { match: 1, mismatch: 0, unavailable: 0, unscreened: 0, overflow: 0, not_retrieved: 0, no_candidate: 0 }, decisiveErrors: 0,
    cases: [{ caseId: 'S01', expected: 'supports_text', observed: 'supports_text', outcome: 'match', reason: null }],
  },
  opposingPairs: { required: 1, retrieved: 1, screened: 1, pairs: [{ id: 'OP-A1', status: 'screened', observed: 'supports_text', expected: 'supports_text' }] },
  semanticOmissions: { required: 1, covered: [], omitted: ['F-A1'], unavailable: [] },
  lexicalExposure: { located: [], unlocated: [] },
};
function eventInput(event: TraceEventInput['event'] = 'state'): TraceEventInput {
  return {
    runId: 'd5-round7', generation: 1, atMs: 0, event, status: event === 'terminal' ? 'cancelled' : 'running',
    reason: event === 'terminal' ? 'cancelled' : null, resource: null, toolName: null, requestSeq: null, pairId: null,
    attempt: null, inputSha256: null, outputSha256: null, durationMs: null, outcome: null, code: null,
    budget: { modelTurns: 0, toolCalls: 0, screens: 0 },
  };
}

describe('D5 Copilot round 7 generated regressions', () => {
  it('refuses a swapped fixture key before scoring and preserves matching scores', async () => {
    const input = await scoringInput();
    expect(evaluatePacketRun(input)).toEqual(expectedScore);
    let scoringReads = 0;
    const bundle = { ...input.bundle, get candidates() { scoringReads++; return input.bundle.candidates; } };
    expect(() => evaluatePacketRun({ ...input, bundle, key: { ...input.key, fixtureId: 'another-generated-fixture' } })).toThrow(TypeError);
    expect(scoringReads).toBe(0);
  });

  it('refuses a stale packet digest before scoring and preserves matching scores', async () => {
    const input = await scoringInput();
    expect(input.bundle.packetSha256).toBe(contentDigest(input.packet));
    expect(evaluatePacketRun(input)).toEqual(expectedScore);
    let scoringReads = 0;
    const bundle = { ...input.bundle, packetSha256: '0'.repeat(64), get candidates() { scoringReads++; return input.bundle.candidates; } };
    expect(() => evaluatePacketRun({ ...input, bundle })).toThrow(TypeError);
    expect(scoringReads).toBe(0);
  });

  it('a closed full trace refuses late appends without changing events bytes or serialization', () => {
    const log = new TraceLog();
    for (let index = 0; index < DISCOVERY_LIMITS.trace.maxEvents - 1; index++) expect(log.append(eventInput())).toBe(true);
    log.appendTerminal(eventInput('terminal'));
    expect(log.events).toHaveLength(DISCOVERY_LIMITS.trace.maxEvents);
    const before = { events: log.events, bytes: log.bytes, serialized: log.serialize() };
    expect(log.append(eventInput())).toBe(false);
    expect(log.append({ ...eventInput(), atMs: -1 })).toBe(false);
    expect(() => log.append(eventInput('terminal'))).toThrow(new TypeError('terminal events use appendTerminal'));
    expect({ events: log.events, bytes: log.bytes, serialized: log.serialize() }).toEqual(before);
  });

  it('appendTerminal checks closure before validation but keeps the terminal kind error first', () => {
    const log = new TraceLog({ maxEvents: 1, maxBytes: DISCOVERY_LIMITS.trace.maxBytes });
    log.appendTerminal(eventInput('terminal'));
    const before = { events: log.events, bytes: log.bytes, serialized: log.serialize() };
    expect(() => log.appendTerminal({ ...eventInput('terminal'), atMs: -1 })).toThrow('trace already closed');
    expect(() => log.appendTerminal(eventInput())).toThrow(new TypeError('appendTerminal requires a terminal event'));
    expect({ events: log.events, bytes: log.bytes, serialized: log.serialize() }).toEqual(before);
  });

  it('concurrent dispatches fence without rejection when termination fills the trace', async () => {
    const owner = ownerFor();
    owner.begin();
    // The owner exposes no smaller trace-limit option. Fill with legal state
    // transitions, without consuming dispatch budgets or using a private log.
    while (owner.trace().events.length < DISCOVERY_LIMITS.trace.maxEvents - 2) {
      expect(owner.awaitUser()).toBe('awaiting_user');
      expect(owner.resume()).toBe('running');
    }
    let enter!: () => void;
    const entered = new Promise<void>(resolve => { enter = resolve; });
    let finish!: (value: AttemptResult<null>) => void;
    const adapter = new Promise<AttemptResult<null>>(resolve => { finish = resolve; });
    const request = { resource: 'tool_call' as const, toolName: 'inventory' as const, input: {} };
    const pending = owner.dispatch(request, () => { enter(); return adapter; });
    try {
      await entered;
      expect(owner.trace().events).toHaveLength(DISCOVERY_LIMITS.trace.maxEvents - 1);
      // Both acquire a permit before their continuations run. The first fills
      // the reserved terminal slot; the second attempts an append after closure.
      const results = Promise.all([
        pending,
        owner.dispatch(request, async () => ({ kind: 'ok', value: null })),
        owner.dispatch(request, async () => ({ kind: 'ok', value: null })),
      ]);
      await expect(results).resolves.toEqual([
        { status: 'fenced', attempts: 1 }, { status: 'fenced', attempts: 1 }, { status: 'fenced', attempts: 1 },
      ]);
      const before = owner.trace();
      const serialized = before.serialize();
      expect(before.events).toHaveLength(DISCOVERY_LIMITS.trace.maxEvents);
      expect(before.closed).toBe(true);
      expect(before.events.at(-1)).toMatchObject({ event: 'terminal', reason: 'trace_limit' });
      expect(owner.snapshot()).toMatchObject({ status: 'failed', reason: 'trace_limit', inFlight: 0 });
      finish({ kind: 'ok', value: null });
      await adapter;
      // Drain the adapter's normalization and generation-fence continuations.
      await Promise.resolve();
      await Promise.resolve();
      expect(owner.snapshot().lateResultsDiscarded).toBe(1);
      expect(owner.trace().events).toEqual(before.events);
      expect(owner.trace().bytes).toBe(before.bytes);
      expect(owner.trace().serialize()).toBe(serialized);
    } finally { owner.cancel(); finish({ kind: 'ok', value: null }); }
  });
});
