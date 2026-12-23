import { AnchorSchema } from '../../../../src/blueprint/discovery/contracts';
import { canonicalJson, contentDigest } from '../../../../src/blueprint/discovery/canonical';
import { SCREEN_LABELS } from '../../../../src/blueprint/discovery/screening';
import {
  buildAssistedPresentation, buildManualPacket, ComparisonAnchorSchema, ComparisonRefusal, describeScopeCounts,
  decideStart, digestOrRefuse, L1_SCREEN_LABELS, parseMinimumDescriptor, parseScope, presentationMapSha256For,
  requireClock, scheduleFamilies, sealManualDraft, SCREENING_ARMS,
} from '../../../../src/blueprint/discovery/l1ComparisonProtocol';

const SHA = (char: string): string => char.repeat(64);
const ARMS = ['manual_screen', 'llm_screen', 'kev_screen'];

/** Run `fn`, require a refusal, and return it. A non-refusal throw is a test failure. */
function refusal(fn: () => unknown): ComparisonRefusal {
  try {
    fn();
  } catch (error) {
    if (error instanceof ComparisonRefusal) return error;
    throw error;
  }
  throw new Error('expected a ComparisonRefusal, but the call returned');
}

function baseScope(packets = 2, families = 3, pairs = 2): Record<string, unknown> {
  const two = (n: number) => String(n).padStart(2, '0');
  return {
    format: 'blueprint-l1-comparison-fixture-scope',
    schemaVersion: 1,
    corpus: {
      packets: Array.from({ length: packets }, (_, p) => ({
        packetId: `p${two(p + 1)}`,
        families: Array.from({ length: families }, (_, f) => ({
          familyId: `p${two(p + 1)}-f${two(f + 1)}`,
          pairIds: Array.from({ length: pairs }, (_, q) => `p${two(p + 1)}-f${two(f + 1)}-q${q + 1}`),
        })),
      })),
    },
    arms: [...ARMS],
    presentationArms: ['llm_screen', 'kev_screen'],
    orderSeedSha256: SHA('a'),
    roles: { operator: 'M1', reviewers: ['R1', 'R2'] },
    rubricSha256: SHA('b'),
    presentationMapSha256: SHA('0'),
    timingSchemaVersion: 1,
    preregistrationSha256: null,
  };
}

/** A scope whose presentation map digest is the real one for its own bindings. */
function scopeOf(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const base = { ...baseScope(), ...overrides };
  return { ...base, presentationMapSha256: presentationMapSha256For(base) };
}

function rawPacket(packetId = 'p01') {
  return {
    format: 'blueprint-l1-comparison-manual-raw',
    schemaVersion: 1,
    packetId,
    sources: [{
      sourceId: 's01',
      sourceFormat: 'txt',
      inventory: { sheets: [], hiddenSheets: [], pages: null },
      passages: [
        {
          passageId: 'pa1', anchor: { kind: 'text', start: 0, end: 40 },
          text: 'The label supports_text appears; rationale and modelId and claim too.', contextPassageIds: [],
        },
        { passageId: 'pa2', anchor: { kind: 'text', start: 40, end: 80 }, text: 'second passage', contextPassageIds: ['pa1'] },
      ],
    }],
  };
}

function draftOf(): Record<string, unknown> {
  return {
    format: 'blueprint-l1-comparison-manual-draft',
    schemaVersion: 1,
    records: [{ recordId: 'r1', text: 'A human-written note.', sourceRefs: [{ sourceId: 's01', passageId: 'pa1' }] }],
  };
}

const CLOCK = { startedAtMs: 100, endedAtMs: 200, sealedAtMs: 300 };

describe('l1ComparisonProtocol: fixed labels and arms', () => {
  it('keeps the local labels equal to the runtime screening labels', () => {
    expect([...L1_SCREEN_LABELS]).toEqual([...SCREEN_LABELS]);
  });

  it('names exactly the three screening arms', () => {
    expect([...SCREENING_ARMS]).toEqual(['manual_screen', 'llm_screen', 'kev_screen']);
  });
});

describe('l1ComparisonProtocol: fixture scope', () => {
  it('parses a valid scope and binds relationships into one digest', () => {
    const parsed = parseScope(scopeOf());
    expect(parsed.scopeSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(parsed.qualityEvidence).toBe('contract_only');
    expect(parsed.index.pairs.get('p01-f02-q2')).toEqual({ familyId: 'p01-f02', packetId: 'p01' });
    expect(parsed.index.families.size).toBe(6);
  });

  it('is invariant to input ordering of packets, families and pairs', () => {
    const forward = scopeOf();
    const shuffled = JSON.parse(JSON.stringify(forward)) as { corpus: { packets: { families: { pairIds: string[] }[] }[] } };
    shuffled.corpus.packets.reverse();
    for (const packet of shuffled.corpus.packets) {
      packet.families.reverse();
      for (const family of packet.families) family.pairIds.reverse();
    }
    expect(parseScope(shuffled).scopeSha256).toBe(parseScope(forward).scopeSha256);
  });

  it('changes the digest when a relationship changes, not only the id sets', () => {
    const moved = scopeOf() as { corpus: { packets: { families: { pairIds: string[] }[] }[] } };
    const [first, second] = moved.corpus.packets[0].families;
    second.pairIds.push(first.pairIds.pop() as string);
    expect(parseScope(moved).scopeSha256).not.toBe(parseScope(scopeOf()).scopeSha256);
  });

  it('refuses duplicate packet, family and pair ids anywhere', () => {
    const duplicatePacket = scopeOf() as { corpus: { packets: { packetId: string }[] } };
    duplicatePacket.corpus.packets[1].packetId = 'p01';
    expect(refusal(() => parseScope(duplicatePacket)).code).toBe('duplicate_id');

    const duplicateFamily = scopeOf() as { corpus: { packets: { families: { familyId: string }[] }[] } };
    duplicateFamily.corpus.packets[1].families[0].familyId = 'p01-f01';
    expect(refusal(() => parseScope(duplicateFamily)).code).toBe('duplicate_id');

    const duplicatePair = scopeOf() as { corpus: { packets: { families: { pairIds: string[] }[] }[] } };
    duplicatePair.corpus.packets[1].families[0].pairIds[0] = 'p01-f01-q1';
    expect(refusal(() => parseScope(duplicatePair)).code).toBe('duplicate_id');
  });

  it('refuses an empty family, an empty packet and an id that fails the id pattern', () => {
    const emptyFamily = scopeOf() as { corpus: { packets: { families: { pairIds: string[] }[] }[] } };
    emptyFamily.corpus.packets[0].families[0].pairIds = [];
    expect(refusal(() => parseScope(emptyFamily)).code).toBe('invalid_input');

    const emptyPacket = scopeOf() as { corpus: { packets: { families: unknown[] }[] } };
    emptyPacket.corpus.packets[0].families = [];
    expect(refusal(() => parseScope(emptyPacket)).code).toBe('invalid_input');

    const badId = scopeOf() as { corpus: { packets: { packetId: string }[] } };
    badId.corpus.packets[0].packetId = 'P01';
    expect(refusal(() => parseScope(badId)).code).toBe('invalid_input');
  });

  it('enforces the structural caps: 32 packets, 120 families and 120 pairs per packet', () => {
    expect(refusal(() => parseScope(scopeOf({ corpus: baseScope(33, 1, 1).corpus }))).code).toBe('input_out_of_bounds');
    expect(refusal(() => parseScope(scopeOf({ corpus: baseScope(1, 121, 1).corpus }))).code).toBe('input_out_of_bounds');
    // 60 families x 3 pairs = 180 pairs in one packet: each array is in bounds, the packet total is not.
    expect(refusal(() => parseScope(scopeOf({ corpus: baseScope(1, 60, 3).corpus }))).code).toBe('input_out_of_bounds');
  });

  it('parses the maximum valid scope: 32 packets by 120 families, 3840 pairs', () => {
    const parsed = parseScope(scopeOf({ corpus: baseScope(32, 120, 1).corpus }));
    expect(parsed.index.families.size).toBe(3840);
    expect(parsed.index.pairs.size).toBe(3840);
    const counts = describeScopeCounts(scopeOf({ corpus: baseScope(32, 120, 1).corpus }));
    expect(counts).toEqual({ packets: 32, families: 3840, pairs: 3840, heldOutPackets: 0, heldOutFamilies: 0 });
  });

  it('maps an over-cap canonical digest to scope_too_large', () => {
    expect(refusal(() => digestOrRefuse({ text: 'x'.repeat(33 * 1_048_576) })).code).toBe('scope_too_large');
    expect(digestOrRefuse({ a: 1 })).toBe(contentDigest({ a: 1 }));
  });

  it('rejects unknown keys, hand-edited roles and a missing presentationArms', () => {
    expect(refusal(() => parseScope({ ...scopeOf(), extra: 1 })).code).toBe('invalid_input');
    const sameToken = { ...baseScope(), roles: { operator: 'R1', reviewers: ['R1', 'R2'] } };
    expect(refusal(() => parseScope(sameToken)).code).toBe('invalid_input');
    const { presentationArms: _omitted, ...without } = scopeOf();
    expect(refusal(() => parseScope(without)).code).toBe('invalid_input');
    expect(refusal(() => parseScope(scopeOf({ presentationArms: [] }))).code).toBe('invalid_input');
  });

  it('refuses presentation arms that are not scope arms or repeat', () => {
    expect(refusal(() => parseScope(scopeOf({ arms: ['manual_screen', 'llm_screen'], presentationArms: ['kev_screen'] }))).code)
      .toBe('presentation_arms_not_in_arms');
    expect(refusal(() => parseScope(scopeOf({ presentationArms: ['llm_screen', 'llm_screen'] }))).code).toBe('duplicate_id');
    expect(refusal(() => parseScope(scopeOf({ arms: ['llm_screen', 'llm_screen'] }))).code).toBe('duplicate_id');
  });

  it('carries counts only in the minimum descriptor and refuses it as a scope', () => {
    const descriptor = {
      format: 'blueprint-l1-comparison-minimum-descriptor',
      minPairs: 120, minFamilies: 30, minPackets: 12, minHeldOutFamilies: 10, minHeldOutPackets: 4,
    };
    expect(parseMinimumDescriptor(descriptor)).toEqual(descriptor);
    expect(refusal(() => parseScope(descriptor)).code).toBe('not_fixture_scope');
    expect(refusal(() => parseMinimumDescriptor({ ...descriptor, packetIds: ['p01'] })).code).toBe('invalid_input');
    expect(refusal(() => parseMinimumDescriptor({ ...descriptor, minPairs: 80 })).code).toBe('invalid_input');
  });

  it('never reports the 8/26/80 development shape as meeting the minimum', () => {
    const counts = describeScopeCounts(scopeOf({ corpus: baseScope(8, 26, 1).corpus }));
    expect(Object.keys(counts).sort()).toEqual(['families', 'heldOutFamilies', 'heldOutPackets', 'packets', 'pairs']);
    expect(counts.heldOutPackets).toBe(0);
    expect(counts.heldOutFamilies).toBe(0);
  });

  it('refuses the free-discovery component as a screening arm', () => {
    expect(refusal(() => parseScope(scopeOf({ arms: ['free_manual_discovery', 'llm_screen'] }))).code).toBe('wrong_component');
    expect(refusal(() => parseScope(scopeOf({ presentationArms: ['manual'] }))).code).toBe('wrong_component');
  });

  it('never starts anything: null and non-null preregistration both mean no_start', () => {
    expect(decideStart(scopeOf())).toMatchObject({ start: 'no_start', reason: 'no_preregistration', authenticity: 'mechanical_fixture_only' });
    expect(decideStart(scopeOf({ preregistrationSha256: SHA('c') })))
      .toMatchObject({ start: 'no_start', reason: 'mechanical_fixture_only_preregistration' });
  });
});

describe('l1ComparisonProtocol: clocks', () => {
  it('accepts non-negative safe integers only', () => {
    expect(requireClock(0)).toBe(0);
    expect(requireClock(Number.MAX_SAFE_INTEGER)).toBe(Number.MAX_SAFE_INTEGER);
    for (const bad of [Number.NaN, 1.5, -1, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, '5', undefined, null]) {
      expect(refusal(() => requireClock(bad)).code).toBe('invalid_clock');
    }
  });
});

describe('l1ComparisonProtocol: manual raw packet', () => {
  it('P1a: preserves canonical packet content across input key orders', () => {
    const input = rawPacket();
    const packet = buildManualPacket(Object.fromEntries(Object.entries(input).reverse()));
    expect(packet).toEqual(input);
    expect(canonicalJson(packet)).toBe(canonicalJson(input));
    expect(Object.isFrozen(packet)).toBe(true);
    expect(Object.isFrozen(packet.sources[0].passages[0])).toBe(true);
  });

  const injections: [string, (packet: ReturnType<typeof rawPacket>) => Record<string, unknown>, string][] = [
    ['packet', packet => packet, 'label'],
    ['source', packet => packet.sources[0], 'modelId'],
    ['inventory', packet => packet.sources[0].inventory, 'rationale'],
    ['passage', packet => packet.sources[0].passages[0], 'claim'],
    ['anchor', packet => packet.sources[0].passages[0].anchor, 'distribution'],
  ];
  it.each(injections)('P1b: an injected field at the %s level rejects and names its path', (level, pick, key) => {
    const packet = rawPacket();
    pick(packet)[key] = 'x';
    const error = refusal(() => buildManualPacket(packet));
    expect(error.code).toBe('invalid_input');
    expect(error.detail).toContain(key);
    if (level === 'passage') expect(error.detail).toMatch(/sources\.0\.passages\.0\.claim/);
  });

  it('checks array bounds before it parses any element', () => {
    const tooManySources = { ...rawPacket(), sources: Array.from({ length: 13 }, () => 0) };
    expect(refusal(() => buildManualPacket(tooManySources)).code).toBe('input_out_of_bounds');
    const source = (rawPacket() as { sources: { passages: unknown[] }[] }).sources[0];
    const tooManyPassages = { ...rawPacket(), sources: [{ ...source, passages: Array.from({ length: 50_001 }, () => 0) }] };
    expect(refusal(() => buildManualPacket(tooManyPassages)).code).toBe('input_out_of_bounds');
  });

  it('refuses duplicate source and passage ids and dangling or self context references', () => {
    const duplicateSource = rawPacket() as { sources: unknown[] };
    duplicateSource.sources.push(duplicateSource.sources[0]);
    expect(refusal(() => buildManualPacket(duplicateSource)).code).toBe('duplicate_id');

    const duplicatePassage = rawPacket() as { sources: { passages: { passageId: string }[] }[] };
    duplicatePassage.sources[0].passages[1].passageId = 'pa1';
    expect(refusal(() => buildManualPacket(duplicatePassage)).code).toBe('duplicate_id');

    const dangling = rawPacket() as { sources: { passages: { contextPassageIds: string[] }[] }[] };
    dangling.sources[0].passages[1].contextPassageIds = ['nope'];
    expect(refusal(() => buildManualPacket(dangling)).code).toBe('dangling_ref');

    const self = rawPacket() as { sources: { passages: { contextPassageIds: string[] }[] }[] };
    self.sources[0].passages[1].contextPassageIds = ['pa2'];
    expect(refusal(() => buildManualPacket(self)).code).toBe('dangling_ref');
  });

  it('enforces the aggregate text caps per source and per packet', () => {
    const passage = (id: string, anchorIndex: number) => ({
      passageId: id, anchor: { kind: 'text', start: anchorIndex, end: anchorIndex + 1 },
      text: 'x'.repeat(8_000), contextPassageIds: [] as string[],
    });
    const oneSource = rawPacket() as { sources: { passages: unknown[] }[] };
    oneSource.sources[0].passages = Array.from({ length: 63 }, (_, index) => passage(`p${index}`, index));
    expect(refusal(() => buildManualPacket(oneSource)).code).toBe('input_out_of_bounds');

    const sources = Array.from({ length: 12 }, (_, index) => ({
      sourceId: `s${String(index + 1).padStart(2, '0')}`,
      sourceFormat: 'txt',
      inventory: { sheets: [] as string[], hiddenSheets: [] as number[], pages: null as number | null },
      passages: Array.from({ length: 16 }, (__, at) => passage(`p${at}`, at)),
    }));
    expect(refusal(() => buildManualPacket({ ...rawPacket(), sources })).code).toBe('input_out_of_bounds');
  });

  it('refuses an anchor whose kind does not match the source format and bad inventory', () => {
    const wrongKind = rawPacket() as { sources: { passages: { anchor: unknown }[] }[] };
    wrongKind.sources[0].passages[0].anchor = { kind: 'csv', row: 1, firstColumn: 1, lastColumn: 1 };
    expect(refusal(() => buildManualPacket(wrongKind)).code).toBe('anchor_kind_mismatch');

    const hidden = rawPacket() as { sources: { inventory: { hiddenSheets: number[] } }[] };
    hidden.sources[0].inventory.hiddenSheets = [1];
    expect(refusal(() => buildManualPacket(hidden)).code).toBe('invalid_input');
  });
});

describe('l1ComparisonProtocol: local anchor DTO', () => {
  const cases: [string, unknown, boolean][] = [
    ['text ok', { kind: 'text', start: 0, end: 1 }, true],
    ['text empty range', { kind: 'text', start: 5, end: 5 }, false],
    ['text over file cap', { kind: 'text', start: 0, end: 500_001 }, false],
    ['text string number', { kind: 'text', start: '0', end: 1 }, false],
    ['pdf ok', { kind: 'pdf', page: 1, firstRun: 1, lastRun: 2 }, true],
    ['pdf page over cap', { kind: 'pdf', page: 51, firstRun: 1, lastRun: 1 }, false],
    ['pdf reversed runs', { kind: 'pdf', page: 1, firstRun: 3, lastRun: 2 }, false],
    ['docx block only', { kind: 'docx', block: 1, row: null, cell: null }, true],
    ['docx row and cell', { kind: 'docx', block: 1, row: 1, cell: 2 }, true],
    ['docx row without cell', { kind: 'docx', block: 1, row: 1, cell: null }, false],
    ['csv ok', { kind: 'csv', row: 1, firstColumn: 1, lastColumn: 128 }, true],
    ['csv column over cap', { kind: 'csv', row: 1, firstColumn: 1, lastColumn: 129 }, false],
    ['csv reversed columns', { kind: 'csv', row: 1, firstColumn: 3, lastColumn: 2 }, false],
    ['xlsx ok', { kind: 'xlsx', sheet: 1, firstCell: 'A1', lastCell: 'B2' }, true],
    ['xlsx lowercase a1', { kind: 'xlsx', sheet: 1, firstCell: 'a1', lastCell: 'B2' }, false],
    ['xlsx reversed range', { kind: 'xlsx', sheet: 1, firstCell: 'B2', lastCell: 'A1' }, false],
    ['xlsx row over cap', { kind: 'xlsx', sheet: 1, firstCell: 'A1', lastCell: 'A5001' }, false],
    ['unknown kind', { kind: 'html', start: 0, end: 1 }, false],
    ['extra key', { kind: 'text', start: 0, end: 1, extra: true }, false],
  ];
  it.each(cases)('%s matches the repository AnchorSchema', (_name, anchor, expected) => {
    expect(ComparisonAnchorSchema.safeParse(anchor).success).toBe(expected);
    expect(AnchorSchema.safeParse(anchor).success).toBe(expected);
  });
});

describe('l1ComparisonProtocol: manual seal and assisted presentation', () => {
  const seal = (overrides: Record<string, unknown> = {}) => ({ ...sealManualDraft(scopeOf(), rawPacket('p01'), 'p01-f01', draftOf(), CLOCK), ...overrides });

  it('seals a human draft bound to the scope, the family and the free-discovery component', () => {
    const sealed = sealManualDraft(scopeOf(), rawPacket('p01'), 'p01-f01', draftOf(), CLOCK);
    expect(sealed).toMatchObject({
      component: 'free_manual_discovery', familyId: 'p01-f01', operator: 'M1',
      authenticity: 'mechanical_fixture_only', qualityEvidence: 'contract_only',
      sealedAtMs: 300, scopeSha256: parseScope(scopeOf()).scopeSha256,
    });
    expect(sealed.draftSha256).toBe(contentDigest(draftOf()));
  });

  it('refuses a seal for an unknown family, a wrong packet, a dangling source ref and a duplicate record', () => {
    expect(refusal(() => sealManualDraft(scopeOf(), rawPacket('p01'), 'zz-f01', draftOf(), CLOCK)).code).toBe('dangling_family');
    expect(refusal(() => sealManualDraft(scopeOf(), rawPacket('p02'), 'p01-f01', draftOf(), CLOCK)).code).toBe('family_mismatch');
    const dangling = draftOf() as { records: { sourceRefs: { passageId: string }[] }[] };
    dangling.records[0].sourceRefs[0].passageId = 'nope';
    expect(refusal(() => sealManualDraft(scopeOf(), rawPacket('p01'), 'p01-f01', dangling, CLOCK)).code).toBe('dangling_ref');
    const duplicate = draftOf() as { records: unknown[] };
    duplicate.records.push(duplicate.records[0]);
    expect(refusal(() => sealManualDraft(scopeOf(), rawPacket('p01'), 'p01-f01', duplicate, CLOCK)).code).toBe('duplicate_id');
  });

  it('refuses a draft carrying model fields or a rationale', () => {
    const modelled = draftOf() as { records: Record<string, unknown>[] };
    modelled.records[0].modelId = 'm';
    expect(refusal(() => sealManualDraft(scopeOf(), rawPacket('p01'), 'p01-f01', modelled, CLOCK)).code).toBe('invalid_input');
  });

  it('requires explicit, ordered integer clocks', () => {
    expect(refusal(() => sealManualDraft(scopeOf(), rawPacket('p01'), 'p01-f01', draftOf(), { ...CLOCK, sealedAtMs: Number.NaN })).code).toBe('invalid_clock');
    expect(refusal(() => sealManualDraft(scopeOf(), rawPacket('p01'), 'p01-f01', draftOf(), { ...CLOCK, startedAtMs: undefined })).code).toBe('invalid_clock');
    expect(refusal(() => sealManualDraft(scopeOf(), rawPacket('p01'), 'p01-f01', draftOf(), { startedAtMs: 200, endedAtMs: 100, sealedAtMs: 300 })).code).toBe('invalid_clock');
    expect(refusal(() => sealManualDraft(scopeOf(), rawPacket('p01'), 'p01-f01', draftOf(), { startedAtMs: 100, endedAtMs: 200, sealedAtMs: 150 })).code).toBe('invalid_clock');
  });

  it('P2: refuses a presentation with no seal, a seal time at or after it, or a foreign scope seal', () => {
    const options = { reviewerRole: 'R1', createdAtMs: 400 };
    expect(refusal(() => buildAssistedPresentation(scopeOf(), [], 'p01-f01', options)).code).toBe('seal_missing');
    expect(refusal(() => buildAssistedPresentation(scopeOf(), [seal()], 'p01-f02', options)).code).toBe('seal_missing');
    expect(refusal(() => buildAssistedPresentation(scopeOf(), [seal()], 'p01-f01', { ...options, createdAtMs: 300 })).code)
      .toBe('seal_not_before_presentation');
    expect(refusal(() => buildAssistedPresentation(scopeOf(), [seal()], 'p01-f01', { ...options, createdAtMs: 299 })).code)
      .toBe('seal_not_before_presentation');
    expect(refusal(() => buildAssistedPresentation(scopeOf(), [seal({ scopeSha256: SHA('d') })], 'p01-f01', options)).code).toBe('scope_mismatch');
    expect(refusal(() => buildAssistedPresentation(scopeOf(), [seal(), seal()], 'p01-f01', options)).code).toBe('duplicate_record');
    expect(refusal(() => buildAssistedPresentation(scopeOf(), [seal()], 'p01-f01', { ...options, createdAtMs: -1 })).code).toBe('invalid_clock');
  });

  it('P2: refuses operator-as-reviewer and unknown roles', () => {
    expect(refusal(() => buildAssistedPresentation(scopeOf(), [seal()], 'p01-f01', { reviewerRole: 'M1', createdAtMs: 400 })).code).toBe('role_conflict');
    expect(refusal(() => buildAssistedPresentation(scopeOf(), [seal()], 'p01-f01', { reviewerRole: 'R3', createdAtMs: 400 })).code).toBe('unknown_role');
  });

  it('refuses a same-scope seal with an invalid clock or family anywhere in the seal list', () => {
    const scope = scopeOf();
    const options = { reviewerRole: 'R1', createdAtMs: 400 };
    const present = (seals: unknown) => buildAssistedPresentation(scope, seals, 'p01-f01', options);
    expect(refusal(() => present([seal({ startedAtMs: 500 })])).code).toBe('invalid_clock');
    expect(refusal(() => present([seal(), seal({ familyId: 'p01-f02', endedAtMs: 501 })])).code).toBe('invalid_clock');
    expect(refusal(() => present([seal(), seal({ familyId: 'p01-f99' })])).code).toBe('dangling_family');
    const other = sealManualDraft(scope, rawPacket('p01'), 'p01-f02', draftOf(), CLOCK);
    expect(refusal(() => present([seal(), other, other])).code).toBe('duplicate_record');
    expect(present([seal(), other]).presentation.familyId).toBe('p01-f01');
  });

  it('reports duplicate and dangling seals consistently even in a one-family scope', () => {
    const scope = scopeOf({ corpus: baseScope(1, 1, 1).corpus });
    const valid = sealManualDraft(scope, rawPacket('p01'), 'p01-f01', draftOf(), CLOCK);
    const present = (seals: unknown) => buildAssistedPresentation(
      scope, seals, 'p01-f01', { reviewerRole: 'R1', createdAtMs: 400 },
    );
    expect(refusal(() => present([valid, valid])).code).toBe('duplicate_record');
    expect(refusal(() => present([valid, { ...valid, familyId: 'p01-f02' }])).code).toBe('dangling_family');
    expect(refusal(() => present(Array.from({ length: 3_841 }, () => null))).code).toBe('input_out_of_bounds');
  });

  it('P2: the reviewer view has no arm, model or probability, and the arm map digest matches', () => {
    const result = buildAssistedPresentation(scopeOf(), [seal()], 'p01-f01', { reviewerRole: 'R2', createdAtMs: 400 });
    const view = JSON.stringify(result.presentation);
    for (const word of [...ARMS, 'arm', 'model', 'probability', 'distribution', 'label']) expect(view).not.toContain(word);
    expect(result.presentation.items).toHaveLength(2);
    expect(result.armMap.entries.map(entry => entry.arm).sort()).toEqual(['kev_screen', 'llm_screen']);
    expect(result.presentation.assignmentMapSha256).toBe(contentDigest(result.armMap.entries));
    expect(result.presentation.items.map(item => item.presentationId).sort())
      .toEqual(result.armMap.entries.map(entry => entry.presentationId).sort());
    expect(result.presentation.authenticity).toBe('mechanical_fixture_only');
  });

  it('refuses a scope whose presentation map digest is not the actual map', () => {
    const wrong = { ...scopeOf(), presentationMapSha256: SHA('e') };
    expect(refusal(() => buildAssistedPresentation(wrong, [seal()], 'p01-f01', { reviewerRole: 'R1', createdAtMs: 400 })).code)
      .toBe('presentation_map_mismatch');
    const reseeded = scopeOf({ orderSeedSha256: SHA('9') });
    expect(reseeded.presentationMapSha256).not.toBe(scopeOf().presentationMapSha256);
  });

  it('P5: a screening-records envelope is refused where a manual seal is expected', () => {
    const screening = { format: 'blueprint-l1-comparison-screening-records', schemaVersion: 1, component: 'fixed_pair_screening', records: [] as unknown[] };
    expect(refusal(() => buildAssistedPresentation(scopeOf(), [screening], 'p01-f01', { reviewerRole: 'R1', createdAtMs: 400 })).code)
      .toBe('wrong_component');
  });
});

describe('l1ComparisonProtocol: counterbalanced schedule', () => {
  const familiesScope = (families: number) => scopeOf({ corpus: baseScope(1, families, 1).corpus });

  it('P3: is deterministic for a seed and changes with the seed', () => {
    const first = scheduleFamilies(scopeOf());
    expect(scheduleFamilies(scopeOf())).toEqual(first);
    expect(scheduleFamilies(scopeOf({ orderSeedSha256: SHA('9') })).orders).not.toEqual(first.orders);
  });

  it('P3: uses at most six orders and reports zero imbalance when families divide evenly', () => {
    const schedule = scheduleFamilies(familiesScope(12));
    expect(schedule.orderCounts).toHaveLength(6);
    expect(schedule.orderCounts.every(row => row.count === 2)).toBe(true);
    expect(schedule.imbalance).toBe(0);
    const positions = schedule.armPositionCounts;
    for (const arm of ARMS) expect(positions[arm]).toEqual([4, 4, 4]);
  });

  it('P3: reports imbalance for 26 and 38 families and lists order positions', () => {
    for (const families of [26, 38]) {
      const schedule = scheduleFamilies(familiesScope(families));
      expect(schedule.orders).toHaveLength(families);
      expect(schedule.orderCounts.reduce((sum, row) => sum + row.count, 0)).toBe(families);
      expect(schedule.imbalance).toBe(1);
      for (const row of schedule.orders) expect([...row.order].sort()).toEqual([...ARMS].sort());
    }
  });

  it('counts adjacent arm transitions for carryover', () => {
    const schedule = scheduleFamilies(familiesScope(6));
    const total = schedule.carryoverPairs.reduce((sum, row) => sum + row.count, 0);
    expect(total).toBe(6 * 2);
  });

  it('uses two orders for a two-arm scope', () => {
    const schedule = scheduleFamilies(scopeOf({ arms: ['manual_screen', 'llm_screen'], presentationArms: ['llm_screen'], corpus: baseScope(1, 4, 1).corpus }));
    expect(schedule.orderCounts).toHaveLength(2);
    expect(schedule.imbalance).toBe(0);
  });

  it('covers every scope family exactly once', () => {
    const schedule = scheduleFamilies(scopeOf());
    const ids = schedule.orders.map(row => row.familyId).sort();
    expect(ids).toEqual([...parseScope(scopeOf()).index.families.keys()].sort());
  });
});

describe('D5 L1 arbitrary input boundary', () => {
  it('refuses getters and proxies before inspecting the scope', () => {
    const read = jest.fn(() => { throw new Error('unsafe property read'); });
    const getter = Object.defineProperty(baseScope(), 'format', { enumerable: true, get: read });
    const proxy = new Proxy(baseScope(), { get: read, ownKeys: read });
    for (const input of [getter, proxy]) {
      expect(refusal(() => parseScope(input)).code).toBe('invalid_input');
    }
    expect(read).not.toHaveBeenCalled();
  });

  it('checks packet, clock, seal list and presentation options before reading caller fields', () => {
    const read = jest.fn(() => { throw new Error('unsafe property read'); });
    const withGetter = <T extends object>(value: T, field: string) =>
      Object.defineProperty(value, field, { enumerable: true, get: read });
    const scope = scopeOf();
    const options = { reviewerRole: 'R1', createdAtMs: 400 };
    expect(refusal(() => buildManualPacket(withGetter(rawPacket(), 'sources'))).code).toBe('invalid_input');
    expect(refusal(() => sealManualDraft(scope, rawPacket(), 'p01-f01', draftOf(), withGetter({ ...CLOCK }, 'sealedAtMs'))).code)
      .toBe('invalid_clock');
    expect(refusal(() => buildAssistedPresentation(scope, [], 'p01-f01', withGetter({ ...options }, 'createdAtMs'))).code).toBe('invalid_input');
    expect(refusal(() => buildAssistedPresentation(scope, new Proxy([], { get: read, ownKeys: read }), 'p01-f01', options)).code)
      .toBe('invalid_input');
    expect(read).not.toHaveBeenCalled();
  });

  it('refuses inherited, cyclic and over-cap input before schema interpretation', () => {
    const inherited = Object.create(baseScope()) as unknown;
    const cycle: { self?: unknown } = {};
    cycle.self = cycle;
    expect(refusal(() => parseScope(inherited)).code).toBe('invalid_input');
    expect(refusal(() => parseScope(cycle)).code).toBe('invalid_input');
    expect(refusal(() => parseScope({ format: 'x'.repeat(32 * 1024 * 1024 + 1) })).code).toBe('input_out_of_bounds');
  });
});
