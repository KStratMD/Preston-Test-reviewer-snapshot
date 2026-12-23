import * as anchors from '../../../../src/blueprint/discovery/anchors';
import { contentDigest, sha256Hex } from '../../../../src/blueprint/discovery/canonical';
import {
  parseDiscoveryPacket, resolveSourceRef,
  type Anchor, type DiscoveryPacket, type ExtractedCell, type Extraction, type PacketSource,
} from '../../../../src/blueprint/discovery/contracts';
import { validateCandidates } from '../../../../src/blueprint/discovery/retrieval';
import type { DeepReadonly } from '../../../../src/blueprint/discovery/limits';
import { parseReplayScript, ReplayAdapter } from '../../../../src/blueprint/discovery/replay';
import { DiscoveryRunOwner, type DiscoveryClock } from '../../../../src/blueprint/discovery/runState';
import { type ScreenInput } from '../../../../src/blueprint/discovery/screening';
import { createToolCapability, DiscoveryToolHost, type ToolOutcome } from '../../../../src/blueprint/discovery/tools';

// Generated data only; no fixtures, filesystem, process, transport or evaluator access.
const extraction = (): Extraction => ({
  schemaVersion: 1, parserId: 'd5-generated', parserVersion: '1', policyVersion: 1,
  passages: [], cells: [], pdfRuns: [], gaps: [], inventory: { sheets: [], hiddenSheets: [], pages: null },
});
const cell = (row: number, column: number, text: string, sheet = 1): ExtractedCell => ({
  sheet, row, column, address: anchors.formatA1(row, column), rawType: 'string',
  rawValue: text, text, displayText: text, styleIndex: null, numberFormat: null,
  formula: null, formulaKind: 'none', formulaMaster: null, cachedValue: null,
  dateSystem: null, hidden: false, mergedMaster: null, eligibleForScreening: true,
});
const source = (data: Extraction, sourceId = 's01', format: PacketSource['format'] = 'xlsx'): PacketSource => ({
  sourceId, displayName: `generated-${sourceId}.${format}`, format,
  originalSha256: sha256Hex(Buffer.from(`generated-${sourceId}`)), originalBytes: 13,
  declared: { origin: 'generated', version: '1', date: null, environment: 'test' },
  extractionSha256: contentDigest(data), extraction: data,
});
const packetInput = (sources: PacketSource[]): DiscoveryPacket => ({
  format: 'blueprint-discovery-packet', schemaVersion: 1, fixtureId: 'd5-copilot-generated', sources, requiredTopics: [],
});
function accepted(sources: PacketSource[]) {
  const result = parseDiscoveryPacket(packetInput(sources));
  if (result.ok === false) throw new Error(JSON.stringify(result.issues));
  return result;
}
const clock: DiscoveryClock = { now: () => 0, schedule: () => () => undefined };
function hostFor(sources: PacketSource[], inputs: DeepReadonly<ScreenInput>[] = []) {
  const parsed = accepted(sources);
  const owner = DiscoveryRunOwner.create({ clock, ids: { nextRun: () => ({ runId: 'd5-copilot', generation: 1 }) }, packetSha256: parsed.packetSha256 });
  owner.begin();
  const host = new DiscoveryToolHost(createToolCapability({ owner, packet: parsed.packet }), {
    modelId: 'generated-screen',
    screen: async input => {
      inputs.push(input);
      return { kind: 'ok', value: [{ pairId: input.pairId, modelId: 'generated-screen', availability: 'available', label: 'supports_text' }] };
    },
  });
  return { ...parsed, owner, host };
}
function page(result: ToolOutcome) {
  if (result.status !== 'ok') throw new Error(JSON.stringify(result));
  return result.page;
}
const at = (firstCell: string, lastCell = firstCell, sheet = 1): Anchor => ({ kind: 'xlsx', sheet, firstCell, lastCell });
function wideWorkbook(repeated: boolean): Extraction {
  const data = extraction(); data.inventory.sheets = ['Generated'];
  for (let row = 1; row <= 5000; row++) {
    for (let column = 1; column <= 10; column++) data.cells.push(cell(row, column, 'x'));
  }
  data.passages = Array.from({ length: 100 }, (_, index): Extraction['passages'][number] => ({
    passageId: `wide-${index}`, anchor: at('A1', `J${repeated ? 5000 : 5000 - index}`),
    text: 'x', contextPassageIds: [], eligibleForScreening: true,
  }));
  return data;
}
function excludedWorkbook(): Extraction {
  const data = extraction(); data.inventory.sheets = ['Generated'];
  data.cells = [cell(1, 1, 'excluded-header'), cell(2, 1, 'excluded-value'), cell(1, 2, 'Visible'), cell(2, 2, 'Public')];
  data.gaps = [{ code: 'hidden_content_excluded', anchor: at('A1', 'A2'), detail: 'Generated exclusion' }];
  data.passages = [{ passageId: 'public', anchor: at('B2'), text: 'Public', contextPassageIds: [], eligibleForScreening: true }];
  return data;
}
function replay(entries: unknown[]) {
  return { format: 'blueprint-discovery-replay', schemaVersion: 1, scriptId: 'd5-copilot', provenance: 'scripted_mock', entries };
}
function entry(body: unknown, index = 0) {
  return { channel: 'model', requestKey: `generated-${index}`, attempt: 1, delayMs: 0, ignoreAbort: false, outcome: { kind: 'response', body } };
}

describe('D5 Copilot round 1 generated regressions', () => {
  it('bounds cumulative resolution work for many distinct overlapping wide anchors', () => {
    const result = parseDiscoveryPacket(packetInput([source(wideWorkbook(false))]));
    expect(result.ok).toBe(false);
    if (result.ok === true) throw new Error('wide overlapping anchors must be refused');
    expect(result.issues).toContainEqual(expect.objectContaining({ code: 'anchor_resolution_work_limit_exceeded' }));
    expect(result.issues).toHaveLength(1);
  }, 30_000);

  it('reuses the resolution of repeated wide anchors without refusing an otherwise valid workbook', () => {
    const original = anchors.createAnchorResolver;
    let resolutions = 0;
    const spy = jest.spyOn(anchors, 'createAnchorResolver').mockImplementation((format, data) => {
      const resolve = original(format, data);
      return anchor => { resolutions++; return resolve(anchor); };
    });
    try {
      expect(parseDiscoveryPacket(packetInput([source(wideWorkbook(true))])).ok).toBe(true);
      expect(resolutions).toBe(1);
    } finally { spy.mockRestore(); }
  }, 30_000);

  it('refuses packets whose primary or context passage quotes a gap-excluded visible XLSX cell', () => {
    const data = excludedWorkbook();
    data.passages[0].contextPassageIds = ['excluded'];
    data.passages.push({ passageId: 'excluded', anchor: at('A2'), text: 'excluded-value', contextPassageIds: [], eligibleForScreening: true });
    const result = parseDiscoveryPacket(packetInput([source(data)]));
    expect(result.ok).toBe(false);
    if (result.ok === true) throw new Error('excluded passage must never enter a tool capability');
    expect(result.issues).toContainEqual({ path: 'sources.0.extraction.passages.1.anchor', code: 'passage_anchor_unresolved' });
  });

  it('keeps gap-excluded cells out of references, passages, scratch and screen inputs as well as reads and profiles', async () => {
    const inputs: DeepReadonly<ScreenInput>[] = [];
    const { host, owner, packet } = hostFor([source(excludedWorkbook())], inputs);
    const s = packet.sources[0];
    const ref = { sourceId: s.sourceId, originalSha256: s.originalSha256, extractionSha256: s.extractionSha256, anchor: at('A2') };
    try {
      expect(resolveSourceRef(packet, ref)).toEqual({ status: 'quote_not_located', reason: 'hidden_content_excluded' });
      expect(anchors.resolveAnchor('xlsx', s.extraction, at('A1', 'B2'))).toEqual({ ok: false, reason: 'hidden_content_excluded' });
      expect(validateCandidates(packet, [{ candidateId: 'c01', text: 'Generated claim', sourceRefs: [ref] }]).ok).toBe(false);
      const read = page(await host.dispatch({ tool: 'read_cells', arguments: { sourceId: 's01', anchor: at('A1', 'A2') } }));
      expect(read.items).toEqual([
        { address: 'A1', row: 1, column: 1, status: 'withheld_hidden', header: null, cell: null },
        { address: 'A2', row: 2, column: 1, status: 'withheld_hidden', header: null, cell: null },
      ]);
      const profile = page(await host.dispatch({ tool: 'profile_columns', arguments: { sourceId: 's01', sheet: 1, columns: [1] } }));
      expect(profile.items[0]).toMatchObject({ header: null, nonempty: 0, distinct: 0, withheld: 1 });
      const passage = page(await host.dispatch({ tool: 'read_passage', arguments: { sourceId: 's01', passageId: 'public', adjacentContext: 2 } }));
      expect(passage.items).toHaveLength(1);
      expect(passage.items[0]).toMatchObject({ text: 'Public', contextPassageIds: [] });
      expect(await host.dispatch({ tool: 'read_passage', arguments: { sourceId: 's01', passageId: 'excluded', adjacentContext: 0 } })).toMatchObject({ status: 'rejected', code: 'unknown_passage' });
      const proposed = page(await host.dispatch({ tool: 'propose', arguments: { proposals: [{ proposalId: 'p01', kind: 'response', text: 'Generated', questionProposalId: null, sourceRefs: [ref] }] } }));
      expect(proposed.header).toMatchObject({ accepted: false });
      const scratch = page(await host.dispatch({ tool: 'validate_scratch', arguments: { proposalIds: ['p01'] } }));
      expect(scratch.items).toEqual([{ proposalId: 'p01', present: false, kind: null, references: [] }]);
      page(await host.dispatch({ tool: 'retrieve_pairs', arguments: { candidates: [{ candidateId: 'c01', text: 'Public claim', sourceRefs: [] }] } }));
      page(await host.dispatch({ tool: 'screen_pairs', arguments: { pairIds: ['pair-001'] } }));
      expect(inputs).toHaveLength(1);
      expect(inputs[0]).toMatchObject({ excerpt: { passageId: 'public', text: 'Public' }, context: [] });
      for (const projection of [read, profile, passage, proposed, scratch, inputs]) {
        expect(JSON.stringify(projection)).not.toContain('excluded-value');
        expect(JSON.stringify(projection)).not.toContain('excluded-header');
      }
    } finally { owner.cancel(); }
  });

  it('concurrent retrieval installs only the first inventory and screens its original claim', async () => {
    const data = extraction();
    data.passages = [{ passageId: 'generated', anchor: { kind: 'text', start: 0, end: 6 }, text: 'Public', contextPassageIds: [], eligibleForScreening: true }];
    const inputs: DeepReadonly<ScreenInput>[] = [];
    const { host, owner } = hostFor([source(data, 's01', 'txt')], inputs);
    try {
      const [first, second] = await Promise.all(['First claim', 'Replacement claim'].map(text => host.dispatch({
        tool: 'retrieve_pairs', arguments: { candidates: [{ candidateId: 'c01', text, sourceRefs: [] }] },
      })));
      expect(first.status).toBe('ok');
      expect(second).toMatchObject({ status: 'rejected', code: 'already_retrieved' });
      expect(page(first).items).toEqual([{ pairId: 'pair-001', candidateId: 'c01', sourceId: 's01', passageId: 'generated', cited: false }]);
      expect(host.screenablePairIds()).toEqual(['pair-001']);
      page(await host.dispatch({ tool: 'screen_pairs', arguments: { pairIds: ['pair-001'] } }));
      expect(inputs).toHaveLength(1);
      expect(inputs[0]).toMatchObject({ pairId: 'pair-001', claim: 'First claim' });
      expect(host.assembleBundle('tool_loop').candidates).toEqual([{ candidateId: 'c01', text: 'First claim', sourceRefs: [] }]);
    } finally { owner.cancel(); }
  });

  it('canonical replay snapshot detaches mutable descendants of a shallow-frozen response body', async () => {
    const descendant = { text: 'Original' };
    const body = Object.freeze({ nested: descendant });
    const parsed = parseReplayScript(replay([entry(body)]));
    if (parsed.ok === false) throw new Error(JSON.stringify(parsed.issues));
    const digest = parsed.scriptSha256;
    expect(Object.isFrozen(descendant)).toBe(false);
    descendant.text = 'Changed';
    expect(contentDigest(parsed.script)).toBe(digest);
    const adapter = new ReplayAdapter(parsed, clock);
    expect(await adapter.respond('model', 'generated-0', { attempt: 1, signal: new AbortController().signal })).toEqual({ kind: 'ok', value: { nested: { text: 'Original' } } });
    expect(body.nested.text).toBe('Changed');
  });

  it('refuses aggregate oversized replay scripts instead of throwing during whole-script hashing', () => {
    const body = 'x'.repeat(256 * 1024 - 2); // Exactly the per-body canonical byte cap, including quotes.
    expect(parseReplayScript(replay([entry(body)])).ok).toBe(true);
    const input = replay(Array.from({ length: 129 }, (_, index) => entry(body, index)));
    let result: ReturnType<typeof parseReplayScript> | undefined;
    expect(() => { result = parseReplayScript(input); }).not.toThrow();
    expect(result).toEqual({ ok: false, issues: [{ path: '', code: 'script_too_large' }] });
  });

  it('scopes oversized read_cells withholding by source and worksheet', async () => {
    const large = extraction(); large.inventory.sheets = ['Large', 'Small'];
    large.cells = [cell(1, 1, '\u0001'.repeat(4000)), cell(1, 1, 'Same source readable', 2)];
    const small = extraction(); small.inventory.sheets = ['Small']; small.cells = [cell(1, 1, 'Other source readable')];
    const { host, owner } = hostFor([source(large), source(small, 's02')]);
    const read = async (sourceId: string, sheet: number) => page(await host.dispatch({ tool: 'read_cells', arguments: { sourceId, anchor: at('A1', 'A1', sheet) } }));
    try {
      const first = await read('s01', 1);
      expect(first.items).toEqual([]);
      expect(first.withheld).toEqual([{ id: 'A1', reason: 'item_exceeds_tool_budget' }]);
      for (const [sourceId, sheet, text] of [['s02', 1, 'Other source readable'], ['s01', 2, 'Same source readable']] as const) {
        const result = await read(sourceId, sheet);
        expect(result.withheld).toEqual([]);
        expect(result.items).toHaveLength(1);
        expect(result.items[0]).toMatchObject({ address: 'A1', status: 'present', cell: { text } });
      }
      expect((await read('s01', 1)).withheld).toEqual(first.withheld);
    } finally { owner.cancel(); }
  });
});
