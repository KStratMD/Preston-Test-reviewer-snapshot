import { canonicalJson, contentDigest, sha256Hex } from '../../../../src/blueprint/discovery/canonical';
import { DISCOVERY_LIMITS } from '../../../../src/blueprint/discovery/limits';
import { ProspectiveRefusal, validateProspectiveFixtureScopeV1 } from '../../../../src/blueprint/discovery/l1ProspectiveProtocol';
import * as prospective from '../../../../src/blueprint/discovery/l1ProspectiveProtocol';
import { assembleBindingFinal, assembleLiteralBindings } from '../../../../src/blueprint/discovery/l1MsiBindingAssembler';
import type {
  AssembleInput, AuthorCase, AuthorDraft, AuthoritySlot, BindingAuthority, FinalBinding, JudgmentLabel, SourceLocator,
} from '../../../../src/blueprint/discovery/l1MsiBindingContract';
import { validateBindingFinal, validateLiteralBindings } from '../../../../src/blueprint/discovery/l1MsiBindingValidator';
import { clone, H, rebindScopeFixture, refFixture, scopeFixture } from './l1ProspectiveFixtures';

const NL = String.fromCharCode(10);
const CRLF = String.fromCharCode(13, 10);
const TAB = String.fromCharCode(9);
const NBSP = String.fromCharCode(0xa0);
const UNI = ['  Leading', NBSP, 'space e\u0301 é 日本語 🚀', CRLF, TAB, 'tail  '].join('');
const DRAFT_NAME = 'msi-binding-author-draft.synthetic40.v1.json';
const FINAL_NAME = 'msi-binding-final.synthetic40.v1.json';
const AUTHORITY_FORMAT = 'blueprint-l1-msi-binding-authority-synthetic40';
const DRAFT_FORMAT = 'blueprint-l1-msi-author-draft-synthetic40';
const FINAL_FORMAT = 'blueprint-l1-msi-binding-final-synthetic40';
const RUBRIC_SHA = 'b'.repeat(64);
const MATERIAL_SHA = 'c'.repeat(64);
const INSTRUCTIONS = ['Read only the listed source passages.', 'Judge the text against the passages; do not infer unlisted sources.'];
const LABELS: readonly JudgmentLabel[] = ['supports_text', 'contradicts_text', 'does_not_address', 'insufficient_context'];

type Scope = ReturnType<typeof scopeFixture>;

const emit = (value: unknown): Buffer => Buffer.from(canonicalJson(value) + NL, 'utf8');
const flip = (sha: string): string => (sha[0] === '0' ? '1' : '0') + sha.slice(1);
const asRecord = (value: object): Record<string, unknown> => value as Record<string, unknown>;

function expectRefusal(fn: () => unknown, code?: string): void {
  let caught: unknown;
  try { fn(); } catch (error) { caught = error; }
  expect(caught).toBeInstanceOf(ProspectiveRefusal);
  if (code !== undefined) expect((caught as ProspectiveRefusal).code).toBe(code);
}

// ---------------------------------------------------------------- synthetic40 builders (test-local oracle)

/** Same scope, but passage p-1 of every packet carries the given context ids. */
function contextScope(contextForP1: string[]): Scope {
  const scope = primaryScope();
  for (const packet of scope.packets) packet.sources[0].passages[0].contextPassageIds = [...contextForP1];
  return rebindScopeFixture(scope);
}

function primaryScope(): Scope {
  const scope = scopeFixture();
  for (const brief of scope.briefs) brief.eligiblePassageIds.push('p-3');
  return rebindScopeFixture(scope);
}

interface Ctx {
  scope: Scope;
  scopeBytes: Buffer;
  authority: BindingAuthority;
  authorityBytes: Buffer;
  slots: AuthoritySlot[];
  contextByPassage: Record<string, string[]>;
}

function makeCtx(scope: Scope = primaryScope(), contextByPassage: Record<string, string[]> = {}): Ctx {
  const holdout = new Set(scope.packets.filter(p => p.split === 'holdout').map(p => p.packetId));
  const slots: AuthoritySlot[] = scope.families.filter(f => holdout.has(f.packetId))
    .flatMap(f => f.pairIds.map(pairId => ({ familyId: f.familyId, packetId: f.packetId, pairId })))
    .map((s, i) => ({ slotIndex: i, ...s, layoutId: `layout-${i + 1}`, orderIndex: i + 1, humanLabel: '' as const, humanRationale: '' as const }));
  const authority: BindingAuthority = {
    format: AUTHORITY_FORMAT, schemaVersion: 1, scopeSha256: contentDigest(scope),
    sourceBindingSha256: scope.sourceBindingSha256, rubricSha256: RUBRIC_SHA, materialReferenceSha256: MATERIAL_SHA,
    instructions: [...INSTRUCTIONS], slots,
  };
  return { scope, scopeBytes: emit(scope), authority, authorityBytes: emit(authority), slots, contextByPassage };
}

function defaultCase(slot: AuthoritySlot, i: number): AuthorCase {
  const loc = (passageId: string): SourceLocator => ({ kind: 'passage', packetId: slot.packetId, sourceId: 's01', passageId });
  const sourceLocators = i === 0 ? [loc('p-2'), loc('p-1'), loc('p-3')] : i % 3 === 0 ? [loc('p-3')] : [loc('p-1')];
  return {
    caseLocator: { familyId: slot.familyId, pairId: slot.pairId },
    text: i === 1 ? UNI : `Constructed statement ${i}.`,
    judgment: LABELS[i % 4],
    rationale: i === 2 ? `  padded rationale  ${NL}${NL}` : `Constructed rationale ${i}.`,
    sourceLocators,
  };
}

const envelope = (cases: AuthorCase[]): AuthorDraft => ({ format: DRAFT_FORMAT, schemaVersion: 1, cases });

function makeInput(ctx: Ctx, cases: AuthorCase[]): AssembleInput {
  const draftBytes = emit(envelope(cases));
  return {
    authorityBytes: ctx.authorityBytes, scopeBytes: ctx.scopeBytes, draftBytes,
    pins: { authorityRawSha256: sha256Hex(ctx.authorityBytes), scopeRawSha256: sha256Hex(ctx.scopeBytes), draftRawSha256: sha256Hex(draftBytes) },
  };
}

function withBytes(input: AssembleInput, patch: { authorityBytes?: Uint8Array; scopeBytes?: Uint8Array; draftBytes?: Uint8Array }): AssembleInput {
  const next = { ...input, ...patch };
  return {
    ...next,
    pins: { authorityRawSha256: sha256Hex(next.authorityBytes), scopeRawSha256: sha256Hex(next.scopeBytes), draftRawSha256: sha256Hex(next.draftBytes) },
  };
}

function expectedFinal(ctx: Ctx, input: AssembleInput, cases: AuthorCase[]): FinalBinding {
  return {
    format: FINAL_FORMAT, schemaVersion: 1, qualityEvidence: 'contract_only', startAuthority: 'no_start',
    pins: {
      authorityRawSha256: input.pins.authorityRawSha256, scopeRawSha256: input.pins.scopeRawSha256,
      draftRawSha256: input.pins.draftRawSha256, authorityCanonicalSha256: contentDigest(ctx.authority),
      draftCanonicalSha256: contentDigest(envelope(cases)),
    },
    scopeSha256: contentDigest(ctx.scope), sourceBindingSha256: ctx.scope.sourceBindingSha256,
    rubricSha256: RUBRIC_SHA, materialReferenceSha256: MATERIAL_SHA, instructions: [...INSTRUCTIONS],
    cases: ctx.slots.map((slot, i) => ({
      slotIndex: slot.slotIndex, familyId: slot.familyId, packetId: slot.packetId, pairId: slot.pairId,
      layoutId: slot.layoutId, orderIndex: slot.orderIndex,
      briefSha256: contentDigest(ctx.scope.briefs.find(b => b.familyId === slot.familyId)),
      humanLabel: '' as const, humanRationale: '' as const,
      text: cases[i].text, judgment: cases[i].judgment, rationale: cases[i].rationale,
      sourceLocators: cases[i].sourceLocators,
      sourceRefs: cases[i].sourceLocators.map(l => ({ ...refFixture(l.passageId), contextPassageIds: ctx.contextByPassage[l.passageId] ?? [] })),
    })),
  };
}

const BASE = makeCtx();
const baseCases = (): AuthorCase[] => clone(BASE.slots.map(defaultCase));
const baseInput = (): AssembleInput => makeInput(BASE, baseCases());
const oracleFinal = (input: AssembleInput = baseInput(), cases: AuthorCase[] = baseCases()): FinalBinding => expectedFinal(BASE, input, cases);
const validate = (input: AssembleInput, finalBytes: Uint8Array) => validateBindingFinal({ ...input, finalBytes });

it('matches the independent synthetic40 oracle for the explicitly eligible passages', () => {
  const expected = emit(oracleFinal());
  const golden = 'e57a1525a13394ab6633e967fff59f3e2a0719c13d3b1050d35730a905388f49';
  const finalBytes = emit(assembleBindingFinal(baseInput()));
  expect(sha256Hex(expected)).toBe(golden);
  expect(finalBytes).toEqual(expected);
  expect(validate(baseInput(), finalBytes).finalRawSha256).toBe(golden);
});

it('refuses the legacy fixture that cites a context-only primary in the draft and final', () => {
  const legacy = makeCtx(scopeFixture());
  const cases = legacy.slots.map(defaultCase);
  const input = makeInput(legacy, cases);
  const final = emit(expectedFinal(legacy, input, cases));
  expect(sha256Hex(final)).toBe('e2aa8fab2051742d0f5e5f53b1526cd4e84c62b2e00b1c87221e008f7b212ddb');
  expectRefusal(() => assembleBindingFinal(input), 'source_scope');
  expectRefusal(() => validate(input, final), 'source_scope');
});

it('refuses a declared passage with two eligible owners in both binding paths', () => {
  const scope = primaryScope();
  const family = scope.families[26];
  const packet = scope.packets.find(packet => packet.packetId === family.packetId);
  const brief = scope.briefs.find(brief => brief.familyId === family.familyId);
  if (!packet || !brief) throw new Error('Missing generated holdout preset');
  const source = packet.sources[0];
  packet.sources.push({ ...source, sourceId: 's02', passages: [source.passages[0]] });
  brief.eligibleSourceIds.push('s02');
  const ctx = makeCtx(rebindScopeFixture(scope));
  const cases = ctx.slots.map(defaultCase);
  const input = makeInput(ctx, cases);
  expectRefusal(() => assembleBindingFinal(input), 'source_scope');
  expectRefusal(() => validate(input, emit(expectedFinal(ctx, input, cases))), 'source_scope');
});

it('validates development-family source rules before accepting a holdout artifact', () => {
  const scope = primaryScope();
  scope.briefs[0].eligiblePassageIds = ['missing'];
  const ctx = makeCtx(rebindScopeFixture(scope));
  const cases = ctx.slots.map(defaultCase);
  const input = makeInput(ctx, cases);
  const final = emit(expectedFinal(ctx, input, cases));
  expectRefusal(() => assembleBindingFinal(input), 'source_scope');
  expectRefusal(() => validate(input, final), 'source_scope');
});

it('independently validates a binding when the assembler source resolver is unavailable', () => {
  const input = baseInput();
  const final = emit(oracleFinal(input));
  const resolver = jest.spyOn(prospective, 'validateFamilySourceRefV1').mockImplementation(() => {
    throw new Error('Assembler source resolver was called');
  });
  const scopeIndex = jest.spyOn(prospective, 'validateProspectiveFixtureScopeV1').mockImplementation(() => {
    throw new Error('Assembler scope index was called');
  });
  try {
    expect(validate(input, final).finalRawSha256).toBe(sha256Hex(final));
    expect(resolver).not.toHaveBeenCalled();
    expect(scopeIndex).not.toHaveBeenCalled();
  } finally {
    resolver.mockRestore();
    scopeIndex.mockRestore();
  }
});

it('refuses all stale pins before decoding a malformed input', () => {
  const input = withBytes(baseInput(), { authorityBytes: Buffer.from('not JSON') });
  input.pins.draftRawSha256 = flip(input.pins.draftRawSha256);
  expectRefusal(() => assembleBindingFinal(input), 'pin_mismatch');
  expectRefusal(() => validate(input, emit(oracleFinal())), 'pin_mismatch');
});

it('refuses an oversized final before decoding other pinned documents', () => {
  const input = withBytes(baseInput(), { authorityBytes: Buffer.from('not JSON') });
  const finalBytes = new Uint8Array(DISCOVERY_LIMITS.packet.maxSerializedBytes + 1);
  expectRefusal(() => validate(input, finalBytes), 'input_out_of_bounds');
});

it('refuses accessor-bearing inputs and pin sets without touching the getter', () => {
  const input = baseInput();
  const trap = jest.fn(() => { throw new Error('unsafe input property'); });
  const accessorInput = Object.defineProperty({ ...input }, 'draftBytes', { enumerable: true, get: trap });
  const pins = Object.defineProperty({ ...input.pins }, 'draftRawSha256', { enumerable: true, get: trap });
  expectRefusal(() => assembleBindingFinal(accessorInput), 'invalid_input');
  expectRefusal(() => assembleBindingFinal({ ...input, pins }), 'noncanonical_input');
  expect(trap).not.toHaveBeenCalled();
});

function mutatedFinal(mutate: (f: FinalBinding) => void): Buffer {
  const value = clone(oracleFinal());
  mutate(value);
  return emit(value);
}

describe('assembleBindingFinal (synthetic40)', () => {
  it('compatibility: the existing validated 12/38/120 scope holds the selected holdout 4/12/40 cohort', () => {
    const scope = validateProspectiveFixtureScopeV1(clone(BASE.scope));
    expect([scope.packets.length, scope.families.length, scope.families.flatMap(f => f.pairIds).length]).toEqual([12, 38, 120]);
    const holdout = new Set(scope.packets.filter(p => p.split === 'holdout').map(p => p.packetId));
    const families = scope.families.filter(f => holdout.has(f.packetId));
    expect([holdout.size, families.length, families.flatMap(f => f.pairIds).length]).toEqual([4, 12, 40]);
    expect(BASE.slots).toHaveLength(40);

    const out = assembleBindingFinal(baseInput());
    expect(out.cases).toHaveLength(40);
    expect(new Set(out.cases.map(c => c.packetId))).toEqual(holdout);
    expect(new Set(out.cases.map(c => c.familyId)).size).toBe(12);
    expect(out.cases.map(c => c.pairId)).toEqual(families.flatMap(f => f.pairIds));
    expect(out.cases.every(c => holdout.has(c.packetId))).toBe(true);
  });

  it('builds the exact binding: hashes, layout, instructions, order, blank human fields, refs', () => {
    const input = baseInput();
    const out = assembleBindingFinal(input);
    const expected = oracleFinal(input);
    expect(out).toEqual(expected);
    expect(canonicalJson(out)).toBe(canonicalJson(expected));
    expect(out.qualityEvidence).toBe('contract_only');
    expect(out.startAuthority).toBe('no_start');
    expect(out.instructions).toEqual(INSTRUCTIONS);
    expect(out.cases.map(c => c.orderIndex)).toEqual(BASE.slots.map(s => s.orderIndex));
    expect(out.cases.every(c => c.humanLabel === '' && c.humanRationale === '')).toBe(true);
    expect(out.cases[0].briefSha256).toBe(contentDigest(BASE.scope.briefs.find(b => b.familyId === out.cases[0].familyId)));
    expect(out.cases[0].sourceRefs).toEqual([refFixture('p-2'), refFixture('p-1'), refFixture('p-3')]);
    expect(Object.keys(out).some(k => /ok|valid|verified|seal/i.test(k))).toBe(false);
  });

  it('preserves author text, judgment, rationale and source order exactly, including Unicode and whitespace', () => {
    const cases = baseCases();
    const out = assembleBindingFinal(makeInput(BASE, cases));
    expect(out.cases[1].text).toBe(UNI);
    expect(out.cases[2].rationale).toBe(`  padded rationale  ${NL}${NL}`);
    expect(out.cases.map(c => c.judgment)).toEqual(cases.map(c => c.judgment));
    expect(out.cases.map(c => c.text)).toEqual(cases.map(c => c.text));
    expect(out.cases.map(c => c.rationale)).toEqual(cases.map(c => c.rationale));
    expect(out.cases[0].sourceLocators.map(l => l.passageId)).toEqual(['p-2', 'p-1', 'p-3']);
    expect(out.cases[3].judgment).toBe('insufficient_context');
    expect(out.cases[3].sourceRefs).toHaveLength(1);
  });

  it('copies source anchor and context from the pinned passage, not from the author', () => {
    const ctx = makeCtx(contextScope(['p-3']), { 'p-1': ['p-3'] });
    const cases = ctx.slots.map(defaultCase);
    const input = makeInput(ctx, cases);
    const out = assembleBindingFinal(input);
    expect(out).toEqual(expectedFinal(ctx, input, cases));
    expect(out.cases[0].sourceRefs[1]).toEqual({ ...refFixture('p-1'), contextPassageIds: ['p-3'] });
  });

  it('binds the distinct hashes and anchor of a selected holdout packet and no other packet', () => {
    const scope = primaryScope();
    const target = scope.packets[9];
    const ORIGINAL = 'd'.repeat(64);
    const EXTRACTION = 'e'.repeat(64);
    const anchor = { kind: 'text' as const, start: 300, end: 340 };
    target.sources[0].originalSha256 = ORIGINAL;
    target.sources[0].extractionSha256 = EXTRACTION;
    target.sources[0].passages[0].anchor = anchor;
    const ctx = makeCtx(rebindScopeFixture(scope));
    const cases = ctx.slots.map(defaultCase);
    const input = makeInput(ctx, cases);
    const inTarget = (c: { packetId: string }): boolean => c.packetId === target.packetId;
    const expected = clone(expectedFinal(ctx, input, cases));
    for (const c of expected.cases.filter(inTarget)) {
      c.sourceRefs = c.sourceLocators.map(l => ({
        ...refFixture(l.passageId), originalSha256: ORIGINAL, extractionSha256: EXTRACTION,
        anchor: l.passageId === 'p-1' ? anchor : refFixture(l.passageId).anchor,
      }));
    }
    const out = assembleBindingFinal(input);
    expect(out).toEqual(expected);
    expect(out.cases.filter(inTarget).length).toBeGreaterThan(0);
    const targetRefs = out.cases.filter(inTarget).flatMap(c => c.sourceRefs);
    expect(targetRefs.find(r => r.passageId === 'p-1')).toEqual({
      sourceId: 's01', originalSha256: ORIGINAL, extractionSha256: EXTRACTION, passageId: 'p-1', anchor, contextPassageIds: [],
    });
    expect(targetRefs.every(r => r.originalSha256 === ORIGINAL && r.extractionSha256 === EXTRACTION)).toBe(true);
    expect(out.cases.filter(c => !inTarget(c)).flatMap(c => c.sourceRefs).every(r => r.originalSha256 === H && r.extractionSha256 === H)).toBe(true);
    expect(() => validate(input, emit(expected))).not.toThrow();
    expect(validate(input, emit(out)).finalRawSha256).toBe(sha256Hex(emit(expected)));

    const wrongOther = clone(expected);
    const otherCase = wrongOther.cases.find(c => !inTarget(c));
    if (!otherCase) throw new Error('Fixture has no other holdout case');
    otherCase.sourceRefs[0].originalSha256 = ORIGINAL;
    expectRefusal(() => validate(input, emit(wrongOther)));
    const wrongTarget = clone(expected);
    const targetCase = wrongTarget.cases.find(inTarget);
    if (!targetCase) throw new Error('Fixture has no target holdout case');
    for (const ref of targetCase.sourceRefs) {
      ref.originalSha256 = H;
      ref.extractionSha256 = H;
    }
    expectRefusal(() => validate(input, emit(wrongTarget)));
  });

  it('stops when a pinned passage context is outside the family brief context', () => {
    const ctx = makeCtx(contextScope(['p-4']), { 'p-1': ['p-4'] });
    expectRefusal(() => assembleBindingFinal(makeInput(ctx, ctx.slots.map(defaultCase))));
  });

  const locatorFaults: readonly (readonly [string, (cases: AuthorCase[]) => void])[] = [
    ['missing packetId', c => { delete asRecord(c[0].sourceLocators[0]).packetId; }],
    ['wrong development packet', c => { c[0].sourceLocators[0].packetId = 'packet-1'; }],
    ['another holdout packet', c => { c[0].sourceLocators[0].packetId = 'packet-10'; }],
    ['unknown packet', c => { c[0].sourceLocators[0].packetId = 'packet-99'; }],
    ['unknown source', c => { c[0].sourceLocators[0].sourceId = 's02'; }],
    ['malformed source id', c => { c[0].sourceLocators[0].sourceId = 'source-1'; }],
    ['unknown passage', c => { c[0].sourceLocators[0].passageId = 'p-9'; }],
    ['passage outside the brief', c => { c[0].sourceLocators[0].passageId = 'p-4'; }],
    ['wildcard passage', c => { c[0].sourceLocators[0].passageId = '*'; }],
    ['duplicate locator', c => { c[0].sourceLocators = [c[0].sourceLocators[0], { ...c[0].sourceLocators[0] }]; }],
    ['empty locator list', c => { c[0].sourceLocators = []; }],
    ['missing locator list', c => { delete asRecord(c[0]).sourceLocators; }],
    ['extra locator key', c => { asRecord(c[0].sourceLocators[0]).hash = H; }],
    ['non-passage kind', c => { asRecord(c[0].sourceLocators[0]).kind = 'range'; }],
    ['invalid judgment label', c => { asRecord(c[0]).judgment = 'probably_supports'; }],
    ['empty text', c => { c[0].text = ''; }],
  ];
  it.each(locatorFaults)('stops on %s', (_name, mutate) => {
    const cases = baseCases();
    mutate(cases);
    expectRefusal(() => assembleBindingFinal(makeInput(BASE, cases)));
  });

  const caseFaults: readonly (readonly [string, (cases: AuthorCase[]) => void])[] = [
    ['shuffled cases', c => { [c[0], c[1]] = [c[1], c[0]]; }],
    ['reversed cases', c => { c.reverse(); }],
    ['missing case', c => { c.pop(); }],
    ['duplicate case', c => { c[1] = clone(c[0]); }],
    ['extra case', c => { c.push(clone(c[0])); }],
    ['wrong family locator', c => { c[0].caseLocator.familyId = 'family-28'; }],
    ['unknown pair locator', c => { c[0].caseLocator.pairId = 'pair-99-1'; }],
    ['development family locator', c => { c[0].caseLocator = { familyId: 'family-01', pairId: 'pair-1-1' }; }],
  ];
  it.each(caseFaults)('stops on %s without reordering or repairing', (_name, mutate) => {
    const cases = baseCases();
    mutate(cases);
    expectRefusal(() => assembleBindingFinal(makeInput(BASE, cases)));
  });

  const authorOverrides: readonly (readonly [string, 'payload' | 'case' | 'locator', string, unknown])[] = [
    // envelope format / schemaVersion origin is asserted at the createAuthorDraft raw payload boundary (see that describe block).
    // An unchanged valid code envelope in draft bytes is the only valid draft shape, so it cannot indicate model origin here.
    ['sealSha256', 'payload', 'sealSha256', H],
    ['scopeSha256', 'payload', 'scopeSha256', contentDigest(BASE.scope)],
    ['rubricSha256', 'payload', 'rubricSha256', RUBRIC_SHA],
    ['instructions', 'payload', 'instructions', INSTRUCTIONS],
    ['slotIndex', 'case', 'slotIndex', 0],
    ['briefSha256', 'case', 'briefSha256', contentDigest(BASE.scope.briefs.find(b => b.familyId === 'family-27'))],
    ['layoutId', 'case', 'layoutId', 'layout-1'],
    ['orderIndex', 'case', 'orderIndex', 1],
    ['humanLabel', 'case', 'humanLabel', ''],
    ['humanRationale', 'case', 'humanRationale', ''],
    ['sourceRefs', 'case', 'sourceRefs', [refFixture('p-2')]],
    ['immutable', 'case', 'immutable', {}],
    ['anchor', 'locator', 'anchor', refFixture('p-2').anchor],
    ['originalSha256', 'locator', 'originalSha256', H],
    ['extractionSha256', 'locator', 'extractionSha256', H],
    ['contextPassageIds', 'locator', 'contextPassageIds', []],
  ];

  it.each(authorOverrides)('refuses author-supplied %s even with the correct value (draft bytes)', (_name, level, key, value) => {
    const cases = baseCases();
    const envelopeValue = clone(envelope(cases));
    const target = level === 'payload' ? asRecord(envelopeValue)
      : level === 'case' ? asRecord(envelopeValue.cases[0]) : asRecord(envelopeValue.cases[0].sourceLocators[0]);
    target[key] = value;
    expectRefusal(() => assembleBindingFinal(withBytes(baseInput(), { draftBytes: emit(envelopeValue) })), 'invalid_input');
  });

  it('stops on a changed raw pin for the authority, scope or draft', () => {
    const input = baseInput();
    for (const key of ['authorityRawSha256', 'scopeRawSha256', 'draftRawSha256'] as const) {
      expectRefusal(() => assembleBindingFinal({ ...input, pins: { ...input.pins, [key]: flip(input.pins[key]) } }));
    }
    expectRefusal(() => assembleBindingFinal({ ...input, pins: { ...input.pins, scopeRawSha256: 'not-a-sha' } }));
    const padded = Buffer.concat([input.scopeBytes, Buffer.from(NL)]);
    expectRefusal(() => assembleBindingFinal({ ...input, scopeBytes: padded }));
  });

  it('records raw and canonical hashes separately when the scope bytes are reformatted but equal', () => {
    const pretty = Buffer.from(JSON.stringify(BASE.scope, null, 2) + NL, 'utf8');
    const input = withBytes(baseInput(), { scopeBytes: pretty });
    const out = assembleBindingFinal(input);
    expect(out.pins.scopeRawSha256).toBe(sha256Hex(pretty));
    expect(out.pins.scopeRawSha256).not.toBe(sha256Hex(BASE.scopeBytes));
    expect(out.scopeSha256).toBe(contentDigest(BASE.scope));
  });

  it('stops on a changed scope even when its raw pin is updated', () => {
    const input = baseInput();
    const editedAnchor = clone(BASE.scope);
    editedAnchor.packets[8].sources[0].passages[0].anchor = { kind: 'text', start: 500, end: 600 };
    expectRefusal(() => assembleBindingFinal(withBytes(input, { scopeBytes: emit(editedAnchor) })));
    const rebound = rebindScopeFixture(editedAnchor);
    expectRefusal(() => assembleBindingFinal(withBytes(input, { scopeBytes: emit(rebound) })));
    const badBinding = clone(BASE.scope);
    badBinding.sourceBindingSha256 = flip(badBinding.sourceBindingSha256);
    expectRefusal(() => assembleBindingFinal(withBytes(input, { scopeBytes: emit(badBinding) })));
    const unknownKey = { ...clone(BASE.scope), extra: true };
    expectRefusal(() => assembleBindingFinal(withBytes(input, { scopeBytes: emit(unknownKey) })));
  });

  const authorityFaults: readonly (readonly [string, (a: BindingAuthority) => void])[] = [
    ['shuffled slots', a => { [a.slots[0], a.slots[1]] = [a.slots[1], a.slots[0]]; }],
    ['development family slot', a => { a.slots[0].familyId = 'family-01'; a.slots[0].packetId = 'packet-1'; a.slots[0].pairId = 'pair-1-1'; }],
    ['missing slot', a => { a.slots.pop(); }],
    ['wrong slotIndex', a => { a.slots[3].slotIndex = 4; }],
    ['nonblank humanLabel', a => { asRecord(a.slots[0]).humanLabel = 'supports_text'; }],
    ['nonblank humanRationale', a => { asRecord(a.slots[0]).humanRationale = 'x'; }],
    ['missing humanLabel', a => { delete asRecord(a.slots[0]).humanLabel; }],
    ['stale scopeSha256', a => { a.scopeSha256 = flip(a.scopeSha256); }],
    ['stale sourceBindingSha256', a => { a.sourceBindingSha256 = flip(a.sourceBindingSha256); }],
    ['empty instructions', a => { a.instructions = []; }],
    ['unknown authority key', a => { asRecord(a).extra = 1; }],
    ['wrong format', a => { asRecord(a).format = 'blueprint-l1-msi-binding-authority-private'; }],
  ];
  it.each(authorityFaults)('stops on authority fault: %s (pin updated to the edited bytes)', (_name, mutate) => {
    const authority = clone(BASE.authority);
    mutate(authority);
    expectRefusal(() => assembleBindingFinal(withBytes(baseInput(), { authorityBytes: emit(authority) })));
  });
});

// ---------------------------------------------------------------- independent validator

describe('validateBindingFinal (independent of the assembler)', () => {
  it('accepts the exact final and returns distinct raw and canonical digests', () => {
    const input = baseInput();
    const finalBytes = emit(oracleFinal(input));
    const receipt = validate(input, finalBytes);
    expect(receipt.finalRawSha256).toBe(sha256Hex(finalBytes));
    expect(receipt.finalCanonicalSha256).toBe(contentDigest(oracleFinal(input)));
    expect(receipt.finalRawSha256).not.toBe(receipt.finalCanonicalSha256);
    expect(finalBytes.toString('utf8')).not.toContain(receipt.finalRawSha256);
    expect(finalBytes.toString('utf8')).not.toContain(receipt.finalCanonicalSha256);
  });

  it('accepts the exact final built with pinned passage context', () => {
    const ctx = makeCtx(contextScope(['p-3']), { 'p-1': ['p-3'] });
    const cases = ctx.slots.map(defaultCase);
    const input = makeInput(ctx, cases);
    expect(() => validate(input, emit(expectedFinal(ctx, input, cases)))).not.toThrow();
    const dropped = clone(expectedFinal(ctx, input, cases));
    dropped.cases[0].sourceRefs[1].contextPassageIds = [];
    expectRefusal(() => validate(input, emit(dropped)));
  });

  it('rejects a final carrying context outside the brief context', () => {
    const ctx = makeCtx(contextScope(['p-4']), { 'p-1': ['p-4'] });
    const cases = ctx.slots.map(defaultCase);
    const input = makeInput(ctx, cases);
    expectRefusal(() => validate(input, emit(expectedFinal(ctx, input, cases))));
  });

  it('rejects what the assembler produced after a post-assembly mutation, whatever the assembler reported', () => {
    const input = baseInput();
    const assembled = clone(assembleBindingFinal(input));
    expect(() => validate(input, emit(assembled))).not.toThrow();
    const badRef = clone(assembled);
    badRef.cases[5].sourceRefs[0].originalSha256 = flip(badRef.cases[5].sourceRefs[0].originalSha256);
    expectRefusal(() => validate(input, emit(badRef)));
    const swapped = clone(assembled);
    [swapped.cases[2], swapped.cases[3]] = [swapped.cases[3], swapped.cases[2]];
    expectRefusal(() => validate(input, emit(swapped)));
  });

  const finalFaults: readonly (readonly [string, (f: FinalBinding) => void])[] = [
    ['case briefSha256', f => { f.cases[7].briefSha256 = flip(f.cases[7].briefSha256); }],
    ['case packetId', f => { f.cases[0].packetId = 'packet-10'; }],
    ['case familyId', f => { f.cases[0].familyId = 'family-28'; }],
    ['case pairId', f => { f.cases[0].pairId = f.cases[1].pairId; }],
    ['case slotIndex', f => { f.cases[4].slotIndex = 5; }],
    ['scopeSha256', f => { f.scopeSha256 = flip(f.scopeSha256); }],
    ['sourceBindingSha256', f => { f.sourceBindingSha256 = flip(f.sourceBindingSha256); }],
    ['rubricSha256', f => { f.rubricSha256 = flip(f.rubricSha256); }],
    ['materialReferenceSha256', f => { f.materialReferenceSha256 = flip(f.materialReferenceSha256); }],
    ['pins.authorityCanonicalSha256', f => { f.pins.authorityCanonicalSha256 = flip(f.pins.authorityCanonicalSha256); }],
    ['pins.draftRawSha256', f => { f.pins.draftRawSha256 = flip(f.pins.draftRawSha256); }],
    ['qualityEvidence', f => { asRecord(f).qualityEvidence = 'verified'; }],
    ['startAuthority', f => { asRecord(f).startAuthority = 'start'; }],
    ['source originalSha256', f => { f.cases[0].sourceRefs[0].originalSha256 = flip(f.cases[0].sourceRefs[0].originalSha256); }],
    ['source extractionSha256', f => { f.cases[0].sourceRefs[0].extractionSha256 = flip(f.cases[0].sourceRefs[0].extractionSha256); }],
    ['source anchor', f => { f.cases[0].sourceRefs[0].anchor = { kind: 'text', start: 1, end: 2 }; }],
    ['source context', f => { f.cases[0].sourceRefs[1].contextPassageIds = ['p-3']; }],
    ['source passageId', f => { f.cases[0].sourceRefs[0].passageId = 'p-1'; }],
    ['source order', f => { f.cases[0].sourceRefs.reverse(); }],
    ['dropped source ref', f => { f.cases[0].sourceRefs.pop(); }],
    ['duplicated source ref', f => { f.cases[0].sourceRefs.push({ ...f.cases[0].sourceRefs[0] }); }],
    ['sourceLocators changed', f => { f.cases[0].sourceLocators[0].passageId = 'p-1'; }],
    ['sourceLocators order', f => { f.cases[0].sourceLocators.reverse(); }],
    ['author text changed', f => { f.cases[1].text = f.cases[1].text.trim(); }],
    ['author text unicode normalised', f => { f.cases[1].text = f.cases[1].text.normalize('NFC'); }],
    ['author judgment changed', f => { f.cases[0].judgment = f.cases[0].judgment === 'supports_text' ? 'contradicts_text' : 'supports_text'; }],
    ['author rationale whitespace', f => { f.cases[2].rationale = f.cases[2].rationale.trim(); }],
    ['instructions text', f => { f.instructions[0] = f.instructions[0] + ' '; }],
    ['instructions order', f => { f.instructions.reverse(); }],
    ['instructions dropped', f => { f.instructions.pop(); }],
    ['layoutId', f => { f.cases[0].layoutId = 'layout-2'; }],
    ['orderIndex', f => { f.cases[0].orderIndex = 99; }],
    ['nonblank humanLabel', f => { asRecord(f.cases[0]).humanLabel = 'supports_text'; }],
    ['nonblank humanRationale', f => { asRecord(f.cases[0]).humanRationale = 'x'; }],
    ['missing humanLabel', f => { delete asRecord(f.cases[0]).humanLabel; }],
    ['swapped cases', f => { [f.cases[0], f.cases[1]] = [f.cases[1], f.cases[0]]; }],
    ['dropped case', f => { f.cases.pop(); }],
    ['duplicated case', f => { f.cases[1] = clone(f.cases[0]); }],
    ['success flag ok', f => { asRecord(f).ok = true; }],
    ['success flag verified', f => { asRecord(f).verified = true; }],
    ['self digest sealSha256', f => { asRecord(f).sealSha256 = H; }],
    ['unknown case key', f => { asRecord(f.cases[0]).extra = 1; }],
  ];
  it.each(finalFaults)('rejects a changed final: %s', (_name, mutate) => {
    expectRefusal(() => validate(baseInput(), mutatedFinal(mutate)));
  });

  it('rejects non-canonical raw bytes even when the value is semantically equal', () => {
    const input = baseInput();
    const value = oracleFinal(input);
    expectRefusal(() => validate(input, Buffer.from(JSON.stringify(value, null, 2) + NL, 'utf8')));
    expectRefusal(() => validate(input, Buffer.from(canonicalJson(value), 'utf8')));
    expectRefusal(() => validate(input, Buffer.from(canonicalJson(value) + NL + NL, 'utf8')));
    expectRefusal(() => validate(input, Buffer.from(JSON.stringify(value) + NL, 'utf8')));
  });

  it('stops on a changed raw pin or accepted commitment', () => {
    const input = baseInput();
    const finalBytes = emit(oracleFinal(input));
    for (const key of ['authorityRawSha256', 'scopeRawSha256', 'draftRawSha256'] as const) {
      expectRefusal(() => validate({ ...input, pins: { ...input.pins, [key]: flip(input.pins[key]) } }, finalBytes));
    }
    const changedAuthority = clone(BASE.authority);
    changedAuthority.rubricSha256 = flip(changedAuthority.rubricSha256);
    expectRefusal(() => validate(withBytes(input, { authorityBytes: emit(changedAuthority) }), finalBytes));
    const changedInstructions = clone(BASE.authority);
    changedInstructions.instructions[0] = 'Changed fixed instruction.';
    expectRefusal(() => validate(withBytes(input, { authorityBytes: emit(changedInstructions) }), finalBytes));
    const otherDraft = baseCases();
    otherDraft[0].text = 'A different author text.';
    expectRefusal(() => validate(withBytes(input, { draftBytes: emit(envelope(otherDraft)) }), finalBytes));
  });


});

describe('synthetic ordered literal bindings', () => {


  const fakeSha = (n: number): string => n.toString(16).padStart(64, '0');
  const fakeRow = (id: string, n: number): Record<string, unknown> => ({
    id, family: 'F-1', claim: `Constructed claim ${n}.`, evidence_sha256: fakeSha(n), nonprojected: { ignored: true },
  });
  const fakeRows = (prefix: string, count: number, offset = 0): Record<string, unknown>[] =>
    Array.from({ length: count }, (_, i) => fakeRow(`${prefix}-${i}`, offset + i + 1));
  const without = (row: Record<string, unknown>, key: string): Record<string, unknown> => {
    const copy = { ...row };
    delete copy[key];
    return copy;
  };
  const projectFake = (row: Record<string, unknown>): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const key of ['id', 'family', 'claim', 'evidence_sha256']) if (key in row) out[key] = row[key];
    return out;
  };
  function freshLiteral(first: unknown[], second: unknown[]) {
    const manifestBytes: Uint8Array[] = [emit({ cases: first }), emit({ cases: second })];
    return { manifestBytes, manifestRawSha256: manifestBytes.map(bytes => sha256Hex(bytes)) };
  }
  function validateFresh(first: Record<string, unknown>[], second: Record<string, unknown>[]) {
    const outputBytes = emit([...first, ...second].map(projectFake));
    return validateLiteralBindings({ ...freshLiteral(first, second), outputBytes, outputRawSha256: sha256Hex(outputBytes) });
  }

  it('refuses repinned output with a stale evidence hash or changed manifest order', () => {
    const first = [fakeRow('A-1', 1)];
    const second = [fakeRow('B-1', 2)];
    const inputs = freshLiteral(first, second);
    const expected = [...first, ...second].map(projectFake);
    const changed = [{ ...expected[0], evidence_sha256: fakeSha(5) }, expected[1]];
    for (const output of [changed, [...expected].reverse()]) {
      const outputBytes = emit(output);
      expectRefusal(() => validateLiteralBindings({
        ...inputs,
        outputBytes,
        outputRawSha256: sha256Hex(outputBytes),
      }), 'binding_mismatch');
    }
  });

  it('accepts unambiguous formatting and refuses duplicate fields in otherwise matching output', () => {
    const first = [fakeRow('A-1', 1)];
    const second = [fakeRow('B-1', 2)];
    const inputs = freshLiteral(first, second);
    const rows = [...first, ...second].map(projectFake);
    const formatted = Buffer.from(JSON.stringify(rows, null, 2));
    const receipt = validateLiteralBindings({
      ...inputs, outputBytes: formatted, outputRawSha256: sha256Hex(formatted),
    });
    expect(receipt.outputCanonicalSha256).toBe(contentDigest(rows));
    expect(receipt.outputRawSha256).toBe(sha256Hex(formatted));
    const ambiguous = Buffer.from(JSON.stringify(rows).replace('"id":"A-1"', '"id":"STALE","id":"A-1"'));
    expectRefusal(() => validateLiteralBindings({
      ...inputs, outputBytes: ambiguous, outputRawSha256: sha256Hex(ambiguous),
    }), 'invalid_input');
  });

  it('refuses a later stale manifest pin before decoding an earlier malformed manifest', () => {
    const malformed = Buffer.from('not JSON');
    const later = emit({ cases: [fakeRow('B-1', 2)] });
    const inputs = { manifestBytes: [malformed, later], manifestRawSha256: [sha256Hex(malformed), H] };
    const outputBytes = emit([projectFake(fakeRow('B-1', 2))]);
    expectRefusal(() => assembleLiteralBindings(inputs), 'pin_mismatch');
    expectRefusal(() => validateLiteralBindings({
      ...inputs,
      outputBytes,
      outputRawSha256: sha256Hex(outputBytes),
    }), 'pin_mismatch');
  });

  it('accepts fresh raw-pinned manifests at the combined bound of 512 and ignores nonprojected fields', () => {
    const first = fakeRows('A', 300);
    const second = fakeRows('B', 212, 300);
    const rows = assembleLiteralBindings(freshLiteral(first, second));
    expect(rows).toHaveLength(512);
    expect(rows[0]).toEqual(projectFake(first[0]));
    expect(Object.keys(rows[0]).sort()).toEqual(['claim', 'evidence_sha256', 'family', 'id']);
    expect(validateFresh(first, second).rowCount).toBe(512);
  });

  const freshFaults: readonly (readonly [string, Record<string, unknown>[], Record<string, unknown>[], string])[] = [
    ['a duplicate id within the first manifest', [fakeRow('X-1', 1), fakeRow('X-1', 2)], [fakeRow('X-2', 3)], 'duplicate_id'],
    ['a duplicate id within the second manifest', [fakeRow('X-1', 1)], [fakeRow('X-2', 2), fakeRow('X-2', 3)], 'duplicate_id'],
    ['a duplicate id across the two manifests', [fakeRow('X-1', 1)], [fakeRow('X-1', 2)], 'duplicate_id'],
    ['a non-hash evidence_sha256', [{ ...fakeRow('X-1', 1), evidence_sha256: 'not-a-sha' }], [fakeRow('X-2', 2)], 'invalid_input'],
    ['an uppercase evidence_sha256', [{ ...fakeRow('X-1', 1), evidence_sha256: 'A'.repeat(64) }], [fakeRow('X-2', 2)], 'invalid_input'],
    ['an empty id', [fakeRow('', 1)], [fakeRow('X-2', 2)], 'invalid_input'],
    ['an empty family', [{ ...fakeRow('X-1', 1), family: '' }], [fakeRow('X-2', 2)], 'invalid_input'],
    ['a missing id', [without(fakeRow('X-1', 1), 'id')], [fakeRow('X-2', 2)], 'invalid_input'],
    ['a missing claim', [without(fakeRow('X-1', 1), 'claim')], [fakeRow('X-2', 2)], 'invalid_input'],
    ['a missing evidence_sha256', [without(fakeRow('X-1', 1), 'evidence_sha256')], [fakeRow('X-2', 2)], 'invalid_input'],
    ['513 combined rows', fakeRows('A', 300), fakeRows('B', 213, 300), 'literal_bound'],
    ['1024 combined rows from two per-manifest-512 inputs', fakeRows('A', 512), fakeRows('B', 512, 512), 'literal_bound'],
  ];
  it.each(freshFaults)('refuses fresh raw-pinned manifests with %s in both assembly and independent validation', (_name, first, second, code) => {
    expectRefusal(() => assembleLiteralBindings(freshLiteral(first, second)), code);
    expectRefusal(() => validateFresh(first, second), code);
  });


});
