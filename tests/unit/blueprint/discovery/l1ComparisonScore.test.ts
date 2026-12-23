import {
  ComparisonRefusal, parseScope, presentationMapSha256For, type ScreeningArm,
} from '../../../../src/blueprint/discovery/l1ComparisonProtocol';
import {
  CANDIDATE_RUBRIC_DIMENSIONS_PENDING_REVIEW, scoreScreening, ScreeningReportSchema,
} from '../../../../src/blueprint/discovery/l1ComparisonScore';

type MutableReportFixture = {
  materialMetrics: { omissions: Record<string, unknown> };
  allPairs: { arms: Record<string, unknown>[] };
  [key: string]: unknown;
};

const SHA = (char: string): string => char.repeat(64);
const S = 'supports_text';
const C = 'contradicts_text';
const D = 'does_not_address';
const I = 'insufficient_context';
const pairIds = ['f01', 'f02', 'f03'].flatMap(family => [1, 2, 3, 4].map(n => `p01-${family}-q${n}`));
const familyOf = (pairId: string): string => pairId.slice(0, 7);

function refusal(fn: () => unknown): ComparisonRefusal {
  try {
    fn();
  } catch (error) {
    if (error instanceof ComparisonRefusal) return error;
    throw error;
  }
  throw new Error('expected a ComparisonRefusal, but the call returned');
}

function scopeOf(arms: ScreeningArm[] = ['manual_screen', 'llm_screen', 'kev_screen']): Record<string, unknown> {
  const base = {
    format: 'blueprint-l1-comparison-fixture-scope',
    schemaVersion: 1,
    corpus: {
      packets: [{
        packetId: 'p01',
        families: ['f01', 'f02', 'f03'].map(family => ({
          familyId: `p01-${family}`,
          pairIds: [1, 2, 3, 4].map(n => `p01-${family}-q${n}`),
        })),
      }],
    },
    arms,
    presentationArms: [arms[0]],
    orderSeedSha256: SHA('a'),
    roles: { operator: 'M1', reviewers: ['R1', 'R2'] },
    rubricSha256: SHA('b'),
    presentationMapSha256: SHA('0'),
    timingSchemaVersion: 1,
    preregistrationSha256: null as string | null,
  };
  return { ...base, presentationMapSha256: presentationMapSha256For(base) };
}

const KEY_LABELS = [S, S, C, C, D, D, I, I, S, C, D, I];

function keyOf(scope: Record<string, unknown>, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    format: 'blueprint-l1-comparison-fixture-key',
    schemaVersion: 1,
    qualityEvidence: 'contract_only',
    scopeSha256: scopeDigest(scope),
    labels: pairIds.map((pairId, at) => ({ pairId, label: KEY_LABELS[at] })),
    ...overrides,
  };
}

const scopeDigest = (scope: Record<string, unknown>): string => parseScope(scope).scopeSha256;

type Outcome = { availability: string; label?: string };
const ok = (label: string): Outcome => ({ availability: 'available', label });
const no = (availability: 'unavailable' | 'invalid' | 'not_attempted'): Outcome => ({ availability });

const MANUAL: Outcome[] = [ok(S), ok(C), ok(C), ok(S), ok(D), ok(S), ok(I), ok(D), ok(S), ok(C), ok(I), ok(I)];
const LLM: Outcome[] = [
  ok(S), ok(S), no('unavailable'), ok(C), no('invalid'), ok(D), no('not_attempted'), ok(S), ok(S), ok(D), ok(D), no('unavailable'),
];
const KEV: Outcome[] = [
  no('unavailable'), no('unavailable'), ok(C), ok(C), ok(S), ok(C), ok(I), ok(I), ok(C), ok(C), ok(D), ok(S),
];

function recordsOf(scope: Record<string, unknown>, byArm: Record<string, Outcome[]>): Record<string, unknown> {
  return {
    format: 'blueprint-l1-comparison-screening-records',
    schemaVersion: 1,
    component: 'fixed_pair_screening',
    scopeSha256: scopeDigest(scope),
    records: Object.entries(byArm).flatMap(([arm, outcomes]) => outcomes.map((outcome, at) => ({
      arm, pairId: pairIds[at], familyId: familyOf(pairIds[at]), packetId: 'p01', outcome,
    }))),
  };
}

const rate = (num: number, den: number) => ({ status: 'defined', num, den });
const ZERO_RATE = { status: 'null', reason: 'zero_denominator' };

function fullReport() {
  const scope = scopeOf();
  return scoreScreening(scope, keyOf(scope), recordsOf(scope, { manual_screen: MANUAL, llm_screen: LLM, kev_screen: KEV }));
}

describe('l1ComparisonScore: hand-computed label mechanics', () => {
  it('S1: scores all three pairwise bothAnswered views with exact rationals', () => {
    const report = fullReport();
    expect(report.pairCount).toBe(12);
    expect(report.comparisons.map(row => [row.a, row.b])).toEqual([
      ['manual_screen', 'llm_screen'], ['manual_screen', 'kev_screen'], ['llm_screen', 'kev_screen'],
    ]);
    const arm = (index: number, name: string) => report.comparisons[index].bothAnswered.arms.find(row => row.arm === name);

    expect(report.comparisons[0].bothAnswered.n).toBe(8);
    expect(arm(0, 'manual_screen')).toMatchObject({ match: 3, mismatch: 5, decisiveMismatch: 3, falseSupport: 2, matchRate: rate(3, 8) });
    expect(arm(0, 'llm_screen')).toMatchObject({ match: 6, mismatch: 2, decisiveMismatch: 1, falseSupport: 1, matchRate: rate(6, 8) });

    expect(report.comparisons[1].bothAnswered.n).toBe(10);
    expect(arm(1, 'manual_screen')).toMatchObject({ match: 6, mismatch: 4, decisiveMismatch: 2, falseSupport: 2 });
    expect(arm(1, 'kev_screen')).toMatchObject({ match: 6, mismatch: 4, decisiveMismatch: 4, falseSupport: 2, falseSupportRate: rate(2, 10) });

    expect(report.comparisons[2].bothAnswered.n).toBe(6);
    expect(arm(2, 'llm_screen')).toMatchObject({ match: 4, mismatch: 2, decisiveMismatch: 1, falseSupport: 1 });
    expect(arm(2, 'kev_screen')).toMatchObject({ match: 4, mismatch: 2, decisiveMismatch: 2, falseSupport: 0, decisiveMismatchRate: rate(2, 6) });
  });

  it('S1: scores the allPairs view over every scope pair, with unassisted outcomes uncredited', () => {
    const report = fullReport();
    expect(report.allPairs.denominator).toBe(12);
    const arm = (name: string) => report.allPairs.arms.find(row => row.arm === name);
    expect(arm('manual_screen')).toMatchObject({
      match: 7, mismatch: 5, unassisted: 0, decisiveMismatch: 3, falseSupport: 2,
      availability: { available: 12, unavailable: 0, invalid: 0, not_attempted: 0 }, matchRate: rate(7, 12), unassistedRate: rate(0, 12),
    });
    expect(arm('llm_screen')).toMatchObject({
      match: 6, mismatch: 2, unassisted: 4, decisiveMismatch: 1, falseSupport: 1,
      availability: { available: 8, unavailable: 2, invalid: 1, not_attempted: 1 }, matchRate: rate(6, 12), unassistedRate: rate(4, 12),
    });
    expect(arm('kev_screen')).toMatchObject({
      match: 6, mismatch: 4, unassisted: 2, decisiveMismatch: 4, falseSupport: 2,
      availability: { available: 10, unavailable: 2, invalid: 0, not_attempted: 0 },
    });
  });

  it('returns a null rate with zero_denominator when no pair is answered by both arms', () => {
    const scope = scopeOf(['llm_screen', 'kev_screen']);
    const llm: Outcome[] = pairIds.map((_, at) => (at === 0 ? ok(S) : no('unavailable')));
    const kev: Outcome[] = pairIds.map((_, at) => (at === 1 ? ok(S) : no('not_attempted')));
    const report = scoreScreening(scope, keyOf(scope), recordsOf(scope, { llm_screen: llm, kev_screen: kev }));
    expect(report.confounds.stageOrder).toBe('hosted_first');
    const [only] = report.comparisons;
    expect(only.bothAnswered.n).toBe(0);
    for (const row of only.bothAnswered.arms) {
      expect(row).toMatchObject({ match: 0, mismatch: 0, decisiveMismatch: 0, falseSupport: 0, matchRate: ZERO_RATE, decisiveMismatchRate: ZERO_RATE, falseSupportRate: ZERO_RATE });
    }
  });

  it('uses only the arms named by the scope: two arms give one comparison', () => {
    const scope = scopeOf(['manual_screen', 'llm_screen']);
    const report = scoreScreening(scope, keyOf(scope), recordsOf(scope, { manual_screen: MANUAL, llm_screen: LLM }));
    expect(report.comparisons).toHaveLength(1);
    expect(report.allPairs.arms.map(row => row.arm)).toEqual(['manual_screen', 'llm_screen']);
    expect(report.confounds).toEqual({
      generatorScreenerDependence: 'llm_screen', hostedBatchContext: 'up_to_6_pairs',
      singlePairContext: null, stageOrder: null, carryover: 'see_schedule_positions',
    });
    expect(ScreeningReportSchema.safeParse(report).success).toBe(true);
  });

  it('reports only the single-pair context when the hosted arm is absent', () => {
    const scope = scopeOf(['manual_screen', 'kev_screen']);
    const report = scoreScreening(scope, keyOf(scope), recordsOf(scope, { manual_screen: MANUAL, kev_screen: KEV }));
    expect(report.confounds).toEqual({
      generatorScreenerDependence: null, hostedBatchContext: null,
      singlePairContext: 'kev_screen', stageOrder: null, carryover: 'see_schedule_positions',
    });
    expect(ScreeningReportSchema.safeParse(report).success).toBe(true);
  });

  it('S3: material metrics are fixed not_measured with their reasons, and the report is contract_only', () => {
    const report = fullReport();
    expect(report.materialMetrics).toEqual({
      missedContradictions: { status: 'not_measured', reason: 'no_reviewed_rubric' },
      omissions: { status: 'not_measured', reason: 'no_omission_key_v1' },
      wrongAcceptedRecords: { status: 'not_measured', reason: 'no_human_evidence' },
    });
    expect(report).toMatchObject({
      component: 'fixed_pair_screening', qualityEvidence: 'contract_only', authenticity: 'mechanical_fixture_only',
      confounds: {
        generatorScreenerDependence: 'llm_screen', hostedBatchContext: 'up_to_6_pairs', singlePairContext: 'kev_screen',
        stageOrder: 'hosted_first', carryover: 'see_schedule_positions',
      },
    });
    expect(Object.isFrozen(report)).toBe(true);
  });

  it('S3: no schema path can produce a measured value, a pass or another authority', () => {
    const report = JSON.parse(JSON.stringify(fullReport())) as MutableReportFixture;
    expect(ScreeningReportSchema.safeParse(report).success).toBe(true);
    const restamped = (mutate: (copy: MutableReportFixture) => void) => {
      const copy = JSON.parse(JSON.stringify(report)) as MutableReportFixture;
      mutate(copy);
      return ScreeningReportSchema.safeParse(copy).success;
    };
    expect(restamped(copy => { copy.materialMetrics.omissions.status = 'measured'; })).toBe(false);
    expect(restamped(copy => { copy.materialMetrics.omissions = { status: 'measured', value: 0 }; })).toBe(false);
    expect(restamped(copy => { copy.qualityEvidence = 'measured'; })).toBe(false);
    expect(restamped(copy => { copy.qualityEvidence = 'pass'; })).toBe(false);
    expect(restamped(copy => { copy.authenticity = 'human_verified'; })).toBe(false);
    expect(restamped(copy => { copy.verdict = 'pass'; })).toBe(false);
    expect(restamped(copy => { copy.allPairs.arms[0].extra = 1; })).toBe(false);
  });

  it('keeps the candidate rubric list as documentation only', () => {
    expect([...CANDIDATE_RUBRIC_DIMENSIONS_PENDING_REVIEW]).toEqual(['entity', 'units', 'citation', 'contradiction', 'omission', 'review']);
  });
});

describe('l1ComparisonScore: refusals', () => {
  const scope = scopeOf();
  const records = () => recordsOf(scope, { manual_screen: MANUAL, llm_screen: LLM, kev_screen: KEV });
  const score = (key: unknown, input: unknown, withScope: unknown = scope) => scoreScreening(withScope, key, input);

  it('S2: refuses the real development key format and any non-fixture key', () => {
    const realFormat = keyOf(scope, { format: 'blueprint-l1-development-evaluation-key' });
    expect(refusal(() => score(realFormat, records())).code).toBe('not_fixture_key');
    expect(refusal(() => score({ ...keyOf(scope), format: 'something-else' }, records())).code).toBe('not_fixture_key');
    expect(refusal(() => score(keyOf(scope, { qualityEvidence: 'measured' }), records())).code).toBe('invalid_input');
    expect(refusal(() => score({ ...keyOf(scope), extra: 1 }, records())).code).toBe('invalid_input');
  });

  it('S2: refuses a key with a missing, extra, duplicate or unknown-label row', () => {
    const labels = pairIds.map((pairId, at) => ({ pairId, label: KEY_LABELS[at] }));
    expect(refusal(() => score(keyOf(scope, { labels: labels.slice(1) }), records())).code).toBe('key_incomplete');
    expect(refusal(() => score(keyOf(scope, { labels: [...labels, { pairId: 'p01-f09-q1', label: S }] }), records())).code).toBe('dangling_pair');
    expect(refusal(() => score(keyOf(scope, { labels: [...labels.slice(1), labels[1]] }), records())).code).toBe('duplicate_record');
    expect(refusal(() => score(keyOf(scope, { labels: [{ pairId: pairIds[0], label: 'pass' }, ...labels.slice(1)] }), records())).code).toBe('invalid_input');
    expect(refusal(() => score(keyOf(scope, { scopeSha256: SHA('9') }), records())).code).toBe('scope_mismatch');
  });

  it('S2: refuses records with a missing arm record, a dangling pair, a family mismatch or a duplicate', () => {
    const base = records() as { records: Record<string, unknown>[] };
    const withRecords = (rows: unknown[]) => ({ ...base, records: rows });
    expect(refusal(() => score(keyOf(scope), withRecords(base.records.slice(1)))).code).toBe('incomplete_arm');
    expect(refusal(() => score(keyOf(scope), withRecords([...base.records, { ...base.records[0], pairId: 'p01-f09-q1' }]))).code).toBe('dangling_pair');
    expect(refusal(() => score(keyOf(scope), withRecords([{ ...base.records[0], familyId: 'p01-f02' }, ...base.records.slice(1)]))).code).toBe('family_mismatch');
    expect(refusal(() => score(keyOf(scope), withRecords([{ ...base.records[0], packetId: 'p02' }, ...base.records.slice(1)]))).code).toBe('family_mismatch');
    expect(refusal(() => score(keyOf(scope), withRecords([...base.records, base.records[0]]))).code).toBe('duplicate_record');
    expect(refusal(() => score(keyOf(scope), { ...base, scopeSha256: SHA('9') })).code).toBe('scope_mismatch');
  });

  it('refuses an arm that the scope does not list', () => {
    const twoArms = scopeOf(['manual_screen', 'llm_screen']);
    const input = recordsOf(twoArms, { manual_screen: MANUAL, llm_screen: LLM });
    const extra = { ...input, records: [...(input.records as unknown[]), { arm: 'kev_screen', pairId: pairIds[0], familyId: familyOf(pairIds[0]), packetId: 'p01', outcome: ok(S) }] };
    expect(refusal(() => scoreScreening(twoArms, keyOf(twoArms), extra)).code).toBe('unknown_arm');
  });

  it('keeps outcome variants strict: a label on an unavailable outcome is rejected', () => {
    const base = records() as { records: { outcome: Record<string, unknown> }[] };
    const tampered = JSON.parse(JSON.stringify(base)) as typeof base;
    const at = tampered.records.findIndex(row => row.outcome.availability === 'unavailable');
    tampered.records[at].outcome.label = S;
    expect(refusal(() => score(keyOf(scope), tampered)).code).toBe('invalid_input');
    const available = JSON.parse(JSON.stringify(base)) as typeof base;
    delete available.records[0].outcome.label;
    expect(refusal(() => score(keyOf(scope), available)).code).toBe('invalid_input');
  });

  it('P5: refuses the free-discovery component as records, as an arm, and the minimum descriptor as a scope', () => {
    expect(refusal(() => score(keyOf(scope), { ...records() as object, component: 'free_manual_discovery' })).code).toBe('wrong_component');
    const sealLike = { format: 'blueprint-l1-comparison-manual-seal', component: 'free_manual_discovery' };
    expect(refusal(() => score(keyOf(scope), sealLike)).code).toBe('wrong_component');
    const armRows = (records() as { records: Record<string, unknown>[] }).records.map(row => ({ ...row, arm: 'free_manual_discovery' }));
    expect(refusal(() => score(keyOf(scope), { ...records() as object, records: armRows })).code).toBe('wrong_component');
    const descriptor = { format: 'blueprint-l1-comparison-minimum-descriptor', minPairs: 120, minFamilies: 30, minPackets: 12, minHeldOutFamilies: 10, minHeldOutPackets: 4 };
    expect(refusal(() => score(keyOf(scope), records(), descriptor)).code).toBe('not_fixture_scope');
  });

  it('checks the records array bound before any element is parsed', () => {
    const oversize = { ...(records() as object), records: Array.from({ length: 11_521 }, () => 0) };
    expect(refusal(() => score(keyOf(scope), oversize)).code).toBe('input_out_of_bounds');
  });
});

describe('D5 score input boundary', () => {
  it('refuses accessors and proxies before inspecting key or record fields', () => {
    const scope = scopeOf();
    const read = jest.fn(() => { throw new Error('unsafe score input read'); });
    const key = keyOf(scope);
    const records = recordsOf(scope, { manual_screen: MANUAL, llm_screen: LLM, kev_screen: KEV });
    const keyGetter = Object.defineProperty(keyOf(scope), 'format', { enumerable: true, get: read });
    const recordsProxy = new Proxy(records as object, { get: read, ownKeys: read });
    expect(refusal(() => scoreScreening(scope, keyGetter, records)).code).toBe('invalid_input');
    expect(refusal(() => scoreScreening(scope, key, recordsProxy)).code).toBe('invalid_input');
    expect(read).not.toHaveBeenCalled();
  });
});
