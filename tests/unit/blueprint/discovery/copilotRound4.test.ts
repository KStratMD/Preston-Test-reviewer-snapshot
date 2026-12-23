import { contentDigest, sha256Hex } from '../../../../src/blueprint/discovery/canonical';
import { parseDiscoveryPacket, type Extraction, type PacketSource } from '../../../../src/blueprint/discovery/contracts';
import { DiscoveryRunOwner, type DiscoveryClock } from '../../../../src/blueprint/discovery/runState';
import { createToolCapability, DiscoveryToolHost, type ToolOutcome } from '../../../../src/blueprint/discovery/tools';

// Generated data and an inert adapter only; no fixture or operational imports.
const clock: DiscoveryClock = { now: () => 0, schedule: () => () => undefined };
function hostFor() {
  const extraction: Extraction = {
    schemaVersion: 1, parserId: 'd5-generated', parserVersion: '1', policyVersion: 1,
    passages: Array.from({ length: 9 }, (_, index) => ({
      passageId: `generated-${index}`, anchor: { kind: 'text' as const, start: index * 8000, end: (index + 1) * 8000 },
      text: 'x'.repeat(8000), contextPassageIds: [] as string[], eligibleForScreening: true,
    })),
    cells: [], pdfRuns: [], gaps: [], inventory: { sheets: [], hiddenSheets: [], pages: null },
  };
  const source: PacketSource = {
    sourceId: 's01', displayName: 'generated.txt', format: 'txt', originalSha256: sha256Hex(Buffer.from('generated')), originalBytes: 9,
    declared: { origin: 'generated', version: '1', date: null, environment: 'test' }, extractionSha256: contentDigest(extraction), extraction,
  };
  const parsed = parseDiscoveryPacket({ format: 'blueprint-discovery-packet', schemaVersion: 1, fixtureId: 'd5-round4-generated', sources: [source], requiredTopics: [] });
  if (parsed.ok === false) throw new Error(JSON.stringify(parsed.issues));
  const owner = DiscoveryRunOwner.create({ clock, ids: { nextRun: () => ({ runId: 'd5-round4', generation: 1 }) }, packetSha256: parsed.packetSha256 });
  owner.begin();
  const host = new DiscoveryToolHost(createToolCapability({ owner, packet: parsed.packet }), {
    modelId: 'generated-screen', screen: async () => ({ kind: 'failure', code: 'adapter_error' }),
  });
  const proposal = (proposalId: string, end: number) => ({
    proposalId, kind: 'response', text: 'Generated response', questionProposalId: null as string | null,
    sourceRefs: [{ sourceId: 's01', originalSha256: source.originalSha256, extractionSha256: source.extractionSha256, anchor: { kind: 'text', start: 0, end } }],
  });
  return { host, owner, proposal };
}
function page(result: ToolOutcome) {
  if (result.status !== 'ok') throw new Error(JSON.stringify(result));
  return result.page;
}
const propose = (proposals: unknown) => ({ tool: 'propose', arguments: { proposals } });
const scratch = (proposalIds: string[]) => ({ tool: 'validate_scratch', arguments: { proposalIds } });
const withheld = { id: 'p02', reason: 'item_exceeds_tool_budget' };
const scratchItem = (proposalId: string, length: number) => ({
  proposalId, present: true, kind: 'response', references: [{ index: 0, status: 'located', quote: 'x'.repeat(length), reason: null as string | null }],
});
function scratchPage(items: unknown[], withheldItems: typeof withheld[] = [], remainingIds: string[] = [], nextCursor: string | null = null) {
  return { tool: 'validate_scratch', header: { scratchPresent: true }, items, withheld: withheldItems, remainingIds, nextCursor };
}
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');

describe('D5 Copilot round 4 generated regressions', () => {
  it.each(['valid', 'invalid'])('concurrent proposals preserve replacement_exhausted without charging the refused %s batch', async last => {
    const { host, owner } = hostFor();
    try {
      const [first, replacement, refused] = await Promise.all([
        host.dispatch(propose(null)), host.dispatch(propose(null)),
        host.dispatch(propose(last === 'valid' ? [{ proposalId: 'p01', kind: 'question', text: 'Generated question', sourceRefs: [] }] : null)),
      ]);
      expect(page(first).header).toMatchObject({ accepted: false, replacementsRemaining: 1 });
      expect(page(replacement).header).toMatchObject({ accepted: false, replacementsRemaining: 0 });
      expect(refused).toEqual({ status: 'rejected', tool: 'propose', code: 'replacement_exhausted', issues: [] });
      expect(host.proposalRejections).toBe(2);
      expect(host.hasProposals()).toBe(false);
      expect(host.assembleBundle('tool_loop').proposals).toEqual([]);
      expect(owner.snapshot().budget.used.toolCalls).toBe(2);
    } finally { owner.cancel(); }
  });

  it('concurrent proposal admission releases after tool-budget denial without consuming replacements', async () => {
    const { host, owner } = hostFor();
    try {
      while (owner.snapshot().budget.remaining.toolCalls > 1) {
        expect((await owner.dispatch({ resource: 'tool_call', toolName: 'inventory', input: {} }, async () => ({ kind: 'ok', value: null }))).status).toBe('ok');
      }
      const results = await Promise.all([host.dispatch(propose(null)), host.dispatch(propose(null)), host.dispatch(propose(null))]);
      expect(page(results[0]).header).toMatchObject({ accepted: false, replacementsRemaining: 1 });
      expect(results.slice(1)).toEqual([
        { status: 'denied', tool: 'propose', reason: 'budget_exhausted' },
        { status: 'denied', tool: 'propose', reason: 'budget_exhausted' },
      ]);
      expect(host.proposalRejections).toBe(1);
      expect(owner.snapshot().budget.used.toolCalls).toBe(40);
    } finally { owner.cancel(); }
  });

  it('queued proposals cancelled before admission publish no late state or observations', async () => {
    const { host, owner } = hostFor();
    const pending = Promise.all([host.dispatch(propose(null)), host.dispatch(propose(null))]);
    owner.cancel();
    const before = host.stateDigest();
    expect(await pending).toEqual([{ status: 'fenced', tool: 'propose' }, { status: 'fenced', tool: 'propose' }]);
    expect(host.proposalRejections).toBe(0);
    expect(host.stateDigest()).toBe(before);
  });

  it.each([65536, 65537])('two-item scratch pages accept a terminal item at 65536 bytes and withhold 65537 (%s)', async terminalBytes => {
    const { host, owner, proposal } = hostFor();
    // The expected envelope is independent of the paginator and includes the
    // actual terminal null cursor, empty remaining IDs and scratch header.
    const length = terminalBytes - bytes(scratchPage([scratchItem('p02', 0)]));
    const terminal = scratchPage([scratchItem('p02', length)]);
    expect(bytes(terminal)).toBe(terminalBytes);
    try {
      expect(page(await host.dispatch(propose([proposal('p01', 8000), proposal('p02', length)]))).header.accepted).toBe(true);
      const first = page(await host.dispatch(scratch(['p01', 'p02'])));
      expect(first.items).toEqual([scratchItem('p01', 8000)]);
      if (terminalBytes === 65536) {
        expect(first.withheld).toEqual([]);
        expect(first.remainingIds).toEqual(['p02']);
        expect(first.nextCursor).not.toBeNull();
        const next = page(await host.dispatch({ tool: 'validate_scratch', arguments: { cursor: first.nextCursor } }));
        expect(next).toEqual(terminal);
        expect(bytes(next)).toBe(65536);
      } else {
        expect(first.withheld).toEqual([withheld]);
        expect(first.remainingIds).toEqual([]);
        expect(first.nextCursor).toBeNull();
      }
    } finally { owner.cancel(); }
  });

  it.each([false, true])('withholding respects an exactly full nonterminal page (cached=%s)', async cached => {
    const { host, owner, proposal } = hostFor();
    const length = 65536 - bytes(scratchPage([scratchItem('p01', 0)], [], ['p02'], 'cur-000'));
    try {
      expect(page(await host.dispatch(propose([proposal('p01', length), proposal('p02', 72000)]))).header.accepted).toBe(true);
      if (cached) expect(page(await host.dispatch(scratch(['p02']))).withheld).toEqual([withheld]);
      const first = page(await host.dispatch(scratch(['p01', 'p02'])));
      expect(first.items).toEqual([scratchItem('p01', length)]);
      expect(first.withheld).toEqual([]);
      expect(first.remainingIds).toEqual(['p02']);
      expect(first.nextCursor).not.toBeNull();
      expect(bytes(first)).toBe(65536);
      const next = page(await host.dispatch({ tool: 'validate_scratch', arguments: { cursor: first.nextCursor } }));
      expect(next).toEqual(scratchPage([], [withheld]));
    } finally { owner.cancel(); }
  });

  it.each([65536, 65537])('withheld metadata participates in the final page boundary (%s bytes)', async finalBytes => {
    const { host, owner, proposal } = hostFor();
    const length = finalBytes - bytes(scratchPage([scratchItem('p01', 0)], [withheld]));
    const combined = scratchPage([scratchItem('p01', length)], [withheld]);
    expect(bytes(combined)).toBe(finalBytes);
    try {
      expect(page(await host.dispatch(propose([proposal('p01', length), proposal('p02', 72000)]))).header.accepted).toBe(true);
      const first = page(await host.dispatch(scratch(['p01', 'p02'])));
      if (finalBytes === 65536) {
        expect(first).toEqual(combined);
        expect(bytes(first)).toBe(65536);
      } else {
        expect(first.items).toEqual([scratchItem('p01', length)]);
        expect(first.withheld).toEqual([]);
        expect(first.remainingIds).toEqual(['p02']);
        expect(first.nextCursor).not.toBeNull();
        expect(bytes(first)).toBeLessThanOrEqual(65536);
        expect(page(await host.dispatch({ tool: 'validate_scratch', arguments: { cursor: first.nextCursor } }))).toEqual(scratchPage([], [withheld]));
      }
    } finally { owner.cancel(); }
  });

  it('a nonterminal fit refusal does not poison the same item in a terminal request', async () => {
    const { host, owner, proposal } = hostFor();
    const length = 65536 - bytes(scratchPage([scratchItem('p01', 0)]));
    try {
      expect(page(await host.dispatch(propose([proposal('p01', length), proposal('p02', 1)]))).header.accepted).toBe(true);
      const nonterminal = page(await host.dispatch(scratch(['p01', 'p02'])));
      expect(nonterminal.withheld).toEqual([{ id: 'p01', reason: 'item_exceeds_tool_budget' }]);
      expect(nonterminal.items).toEqual([scratchItem('p02', 1)]);
      const terminal = page(await host.dispatch(scratch(['p01'])));
      expect(terminal).toEqual(scratchPage([scratchItem('p01', length)]));
      expect(bytes(terminal)).toBe(65536);
    } finally { owner.cancel(); }
  });
});
