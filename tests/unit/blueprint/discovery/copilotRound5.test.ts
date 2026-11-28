import { contentDigest, sha256Hex } from '../../../../src/blueprint/discovery/canonical';
import { parseDiscoveryPacket, type Extraction, type PacketSource } from '../../../../src/blueprint/discovery/contracts';
import { DiscoveryRunOwner, type DiscoveryClock } from '../../../../src/blueprint/discovery/runState';
import { createToolCapability, DiscoveryToolHost, toolResponse, type ToolOutcome } from '../../../../src/blueprint/discovery/tools';

// Generated inputs and an inert screener only. No fixtures or operational imports.
const clock: DiscoveryClock = { now: () => 0, schedule: () => () => undefined };
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');
const at = { kind: 'xlsx' as const, sheet: 1, firstCell: 'A1', lastCell: 'A1' };
function extraction(): Extraction {
  return {
    schemaVersion: 1, parserId: 'd5-generated', parserVersion: '1', policyVersion: 1,
    passages: [{ passageId: 'generated', anchor: { kind: 'text', start: 0, end: 1 }, text: 'x', contextPassageIds: [], eligibleForScreening: true }],
    cells: [], pdfRuns: [], gaps: [], inventory: { sheets: [], hiddenSheets: [], pages: null },
  };
}
function hostFor(data = extraction(), requiredTopics: string[] = [], format: PacketSource['format'] = 'txt', modelId = 'generated-screen') {
  const source: PacketSource = {
    sourceId: 's01', displayName: 'generated', format, originalSha256: sha256Hex(Buffer.from('generated')), originalBytes: 9,
    declared: { origin: 'generated', version: '1', date: null, environment: 'test' }, extractionSha256: contentDigest(data), extraction: data,
  };
  const parsed = parseDiscoveryPacket({ format: 'blueprint-discovery-packet', schemaVersion: 1, fixtureId: 'd5-round5-generated', sources: [source], requiredTopics });
  if (parsed.ok === false) throw new Error(JSON.stringify(parsed.issues));
  const owner = DiscoveryRunOwner.create({ clock, ids: { nextRun: () => ({ runId: 'd5-round5', generation: 1 }) }, packetSha256: parsed.packetSha256 });
  owner.begin();
  const host = new DiscoveryToolHost(createToolCapability({ owner, packet: parsed.packet }), {
    modelId, screen: async () => ({ kind: 'failure', code: 'adapter_error' }),
  });
  return { host, owner };
}
function page(result: ToolOutcome) {
  if (result.status !== 'ok') throw new Error(JSON.stringify(result));
  return result.page;
}
// 24 candidate positions times four reference positions give 96 distinct
// structural issue lists, all rejected before retrieval takes a tool slot.
function invalidCandidates(index: number) {
  return {
    tool: 'retrieve_pairs', arguments: { candidates: Array.from({ length: Math.floor(index / 4) + 1 }, (_, position) => ({
      candidateId: `c${String(position + 1).padStart(2, '0')}`, text: 'Generated claim',
      sourceRefs: position === Math.floor(index / 4) ? Array.from({ length: index % 4 + 1 }, (): null => null) : [] as null[],
    })) },
  };
}
async function fillObservations(host: DiscoveryToolHost) {
  for (let index = 0; index < 79; index++) {
    expect((await host.dispatch(invalidCandidates(index))).status).toBe('rejected');
  }
  expect(host.observations()).toHaveLength(80); // packet plus 79 distinct rejections
}

describe('D5 Copilot round 5 generated regressions', () => {
  it.each(['candidate', 'malformed', 'unknown'])('observation exhaustion terminates an unlogged %s rejection without charging a tool slot', async kind => {
    const { host, owner } = hostFor();
    try {
      await fillObservations(host);
      const before = host.stateDigest();
      const request = kind === 'candidate' ? invalidCandidates(79) : kind === 'malformed' ? null : { tool: 'unknown', arguments: {} };
      expect(await host.dispatch(request)).toEqual({ status: 'fenced', tool: kind === 'candidate' ? 'retrieve_pairs' : null });
      expect(owner.snapshot()).toMatchObject({ status: 'failed', reason: 'budget_exhausted', budget: { used: { toolCalls: 0 } } });
      expect(owner.trace().events.at(-1)).toMatchObject({ event: 'terminal', reason: 'budget_exhausted' });
      expect(host.observations()).toHaveLength(80);
      expect(host.stateDigest()).toBe(before);
    } finally { owner.cancel(); }
  });

  it('a refused direct model-input observation terminates the owner even if its caller ignores the return', () => {
    const { host, owner } = hostFor();
    try {
      for (let index = 0; index < 79; index++) expect(host.observe('model_input', { index })).toBe(true);
      expect(host.observe('model_input', { index: 78 })).toBe(true); // dedup needs no capacity
      expect(owner.snapshot().status).toBe('running');
      host.observe('model_input', { index: 79 });
      expect(owner.snapshot()).toMatchObject({ status: 'failed', reason: 'budget_exhausted' });
      expect(host.observations()).toHaveLength(80);
    } finally { owner.cancel(); }
  });

  it('tool-budget denial is observed and changes the active state digest', async () => {
    const { host, owner } = hostFor();
    try {
      for (let index = 0; index < 40; index++) {
        expect((await owner.dispatch({ resource: 'tool_call', toolName: 'inventory', input: {} }, async () => ({ kind: 'ok', value: null }))).status).toBe('ok');
      }
      const before = host.stateDigest();
      const result = await host.dispatch({ tool: 'inventory', arguments: {} });
      expect(result).toEqual({ status: 'denied', tool: 'inventory', reason: 'budget_exhausted' });
      const last = host.observations().at(-1)!;
      expect(host.observedValue(last.sha256)).toEqual(toolResponse(result));
      expect(host.stateDigest()).not.toBe(before);
    } finally { owner.cancel(); }
  });

  it('observation exhaustion fences a successful read before exposing an unlogged page', async () => {
    const { host, owner } = hostFor();
    try {
      await fillObservations(host);
      expect(await host.dispatch({ tool: 'inventory', arguments: {} })).toEqual({ status: 'fenced', tool: 'inventory' });
      expect(owner.snapshot()).toMatchObject({ status: 'failed', reason: 'budget_exhausted' });
      expect(host.observations()).toHaveLength(80);
    } finally { owner.cancel(); }
  });

  it('failed tool dispatch is observed and changes the active state digest', async () => {
    // An invalid host adapter identity makes screen validation throw inside
    // the admitted tool operation; the real owner maps it to adapter_error.
    const { host, owner } = hostFor(extraction(), [], 'txt', 'm'.repeat(129));
    try {
      page(await host.dispatch({ tool: 'retrieve_pairs', arguments: { candidates: [{ candidateId: 'c01', text: 'Generated claim', sourceRefs: [] }] } }));
      const before = host.stateDigest();
      const result = await host.dispatch({ tool: 'screen_pairs', arguments: { pairIds: ['pair-001'] } });
      expect(result).toEqual({ status: 'failed', tool: 'screen_pairs', code: 'adapter_error' });
      const last = host.observations().at(-1)!;
      expect(host.observedValue(last.sha256)).toEqual(toolResponse(result));
      expect(host.stateDigest()).not.toBe(before);
    } finally { owner.cancel(); }
  });

  it('maximum overlapping gaps keep a one-cell read available with an explicit omitted count', async () => {
    const data = extraction();
    data.passages = [];
    data.inventory.sheets = ['Generated'];
    data.cells = [{
      sheet: 1, row: 1, column: 1, address: 'A1', rawType: 'string', rawValue: 'visible', text: 'visible', displayText: 'visible',
      styleIndex: null, numberFormat: null, formula: null, formulaKind: 'none', formulaMaster: null, cachedValue: null,
      dateSystem: null, hidden: false, mergedMaster: null, eligibleForScreening: true,
    }];
    data.gaps = Array.from({ length: 1000 }, () => ({ code: 'display_unavailable', anchor: { ...at }, detail: '' }));
    const { host, owner } = hostFor(data, [], 'xlsx');
    try {
      const result = page(await host.dispatch({ tool: 'read_cells', arguments: { sourceId: 's01', anchor: at } }));
      expect(result.items).toEqual([expect.objectContaining({ address: 'A1', status: 'present', cell: expect.objectContaining({ text: 'visible' }) })]);
      const gaps = result.header.gaps as unknown[];
      expect(gaps.length).toBeGreaterThan(0);
      expect(result.header.gapsOmitted).toBe(1000 - gaps.length);
      expect(result.header.gapsOmitted).toBeGreaterThan(0);
      expect(result.withheld).toEqual([]);
      expect(result.nextCursor).toBeNull();
      expect(bytes(result)).toBeLessThanOrEqual(65536);
    } finally { owner.cancel(); }
  });

  it('maximum escaped required topics cannot strand inventory behind an oversized header', async () => {
    const topics = Array.from({ length: 64 }, () => '\u0001'.repeat(200));
    expect(bytes(topics)).toBe(76993);
    const { host, owner } = hostFor(extraction(), topics);
    try {
      const result = page(await host.dispatch({ tool: 'inventory', arguments: {} }));
      expect(result.items).toEqual([expect.objectContaining({ sourceId: 's01' })]);
      const shown = result.header.requiredTopics as string[];
      expect(shown.length).toBeGreaterThan(0);
      expect(shown).toEqual(topics.slice(0, shown.length));
      expect(result.header.requiredTopicsOmitted).toBe(64 - shown.length);
      expect(result.header.requiredTopicsOmitted).toBeGreaterThan(0);
      expect(result.withheld).toEqual([]);
      expect(bytes(result)).toBeLessThanOrEqual(65536);
    } finally { owner.cancel(); }
  });

  it.each(['arguments', 'candidates', 'proposals'])('bounded %s issue reports explicitly count omitted diagnostics', async kind => {
    const { host, owner } = hostFor();
    try {
      const request = kind === 'arguments'
        // Distinct strings fail the ID format without aborting the argument
        // branch. Nulls instead collapse both failed union branches into one issue.
        ? { tool: 'screen_pairs', arguments: { pairIds: Array.from({ length: 120 }, (_, index) => `INVALID-${index}`) } }
        : kind === 'candidates'
          ? { tool: 'retrieve_pairs', arguments: { candidates: Array.from({ length: 24 }, () => ({ candidateId: 1, text: 1, sourceRefs: null as null })) } }
          : { tool: 'propose', arguments: { proposals: Array.from({ length: 24 }, () => ({ kind: 'question' })) } };
      const outcome = await host.dispatch(request);
      const visible = toolResponse(outcome);
      const report = kind === 'proposals' ? page(outcome).header : visible;
      expect(report.issues).toHaveLength(64);
      expect(report.issuesOmitted).toBe((kind === 'arguments' ? 120 : 72) - 64);
      if (kind === 'arguments') {
        expect(report.issues).toEqual(Array.from({ length: 64 }, (_, index) => ({ path: `pairIds.${index}`, code: 'invalid_format' })));
      }
      expect(bytes(visible)).toBeLessThanOrEqual(65536);
    } finally { owner.cancel(); }
  });

  it('non-string pair IDs return a union rejection without inventing omitted diagnostics or charging a tool slot', async () => {
    const { host, owner } = hostFor();
    try {
      const outcome = await host.dispatch({ tool: 'screen_pairs', arguments: { pairIds: Array.from({ length: 120 }, (): null => null) } });
      expect(toolResponse(outcome)).toEqual({
        status: 'rejected', tool: 'screen_pairs', error: 'invalid_arguments', issues: [{ path: '', code: 'invalid_union' }],
      });
      expect(owner.snapshot()).toMatchObject({ status: 'running', budget: { used: { toolCalls: 0 } } });
    } finally { owner.cancel(); }
  });

  it.each(['candidates', 'proposals'])('bounded %s evidence refusals explicitly count omitted references', async kind => {
    const { host, owner } = hostFor();
    try {
      const sourceRefs = Array.from({ length: 4 }, (_, index) => ({
        sourceId: 's02', originalSha256: '0'.repeat(64), extractionSha256: '0'.repeat(64),
        anchor: { kind: 'text', start: 0, end: index + 1 },
      }));
      const drafts = Array.from({ length: 24 }, (_, index) => kind === 'candidates'
        ? { candidateId: `c${String(index + 1).padStart(2, '0')}`, text: 'Generated claim', sourceRefs }
        : { proposalId: `p${String(index + 1).padStart(2, '0')}`, kind: 'question', text: 'Generated question', sourceRefs });
      const outcome = await host.dispatch({ tool: kind === 'candidates' ? 'retrieve_pairs' : 'propose', arguments: { [kind]: drafts } });
      const report = kind === 'proposals' ? page(outcome).header : toolResponse(outcome);
      expect(report.issues).toHaveLength(64);
      expect(report.issuesOmitted).toBe(32); // 24 * 4 references, less the 64 shown
      expect(report.issues).toEqual(Array.from({ length: 64 }, () => expect.objectContaining({ code: 'source_ref_unknown_source' })));
      expect(bytes(toolResponse(outcome))).toBeLessThanOrEqual(65536);
    } finally { owner.cancel(); }
  });
});
