import { z } from 'zod';
import { deepFreeze, type DeepReadonly } from './limits';
import {
  ArmSchema, bounded, CONTRACT_ONLY, FIXED_PAIR_SCREENING, FREE_MANUAL_DISCOVERY, IdSchema, isRecord,
  L1_SCREEN_LABELS, MECHANICAL_FIXTURE_ONLY, PairIdSchema, parseScope, parseStrict, refuse, ShaSchema,
  type ParsedScope, type ScreeningArm,
} from './l1ComparisonProtocol';

/**
 * Label mechanics for fixed-pair screening over a CONSTRUCTED fixture key.
 * Nothing here is a quality result: every report is `contract_only`, the
 * material metrics are fixed `not_measured`, and no schema path can express
 * `measured` or `pass`. A key in the real development key format is refused.
 */
export const FIXTURE_KEY_FORMAT = 'blueprint-l1-comparison-fixture-key' as const;
export const SCREENING_RECORDS_FORMAT = 'blueprint-l1-comparison-screening-records' as const;
export const SCREENING_REPORT_FORMAT = 'blueprint-l1-comparison-screening-report' as const;

/** Pending independent review; not defined classes; not scored. */
export const CANDIDATE_RUBRIC_DIMENSIONS_PENDING_REVIEW = [
  'entity', 'units', 'citation', 'contradiction', 'omission', 'review',
] as const;

const MAX_PAIRS = 32 * 120;
const MAX_ARMS = 3;
const LabelSchema = z.enum(L1_SCREEN_LABELS);

const FixtureKeySchema = z.strictObject({
  format: z.literal(FIXTURE_KEY_FORMAT),
  schemaVersion: z.literal(1),
  qualityEvidence: z.literal(CONTRACT_ONLY),
  scopeSha256: ShaSchema,
  labels: bounded(z.strictObject({ pairId: PairIdSchema, label: LabelSchema }), MAX_PAIRS, 1),
});

const OutcomeSchema = z.discriminatedUnion('availability', [
  z.strictObject({ availability: z.literal('available'), label: LabelSchema }),
  z.strictObject({ availability: z.literal('unavailable') }),
  z.strictObject({ availability: z.literal('invalid') }),
  z.strictObject({ availability: z.literal('not_attempted') }),
]);

const ScreeningRecordsSchema = z.strictObject({
  format: z.literal(SCREENING_RECORDS_FORMAT),
  schemaVersion: z.literal(1),
  component: z.literal(FIXED_PAIR_SCREENING),
  scopeSha256: ShaSchema,
  records: bounded(
    z.strictObject({ arm: ArmSchema, pairId: PairIdSchema, familyId: IdSchema, packetId: IdSchema, outcome: OutcomeSchema }),
    MAX_PAIRS * MAX_ARMS,
    1,
  ),
});

// ---------------------------------------------------------------- report schema

const count = z.number().int().min(0);
const RateSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('defined'), num: count, den: z.number().int().min(1) }),
  z.strictObject({ status: z.literal('null'), reason: z.literal('zero_denominator') }),
]);
export type RateV1 = z.output<typeof RateSchema>;

const BothAnsweredArmSchema = z.strictObject({
  arm: ArmSchema,
  match: count,
  mismatch: count,
  decisiveMismatch: count,
  falseSupport: count,
  matchRate: RateSchema,
  decisiveMismatchRate: RateSchema,
  falseSupportRate: RateSchema,
});

const AllPairsArmSchema = z.strictObject({
  arm: ArmSchema,
  match: count,
  mismatch: count,
  unassisted: count,
  availability: z.strictObject({ available: count, unavailable: count, invalid: count, not_attempted: count }),
  decisiveMismatch: count,
  falseSupport: count,
  matchRate: RateSchema,
  unassistedRate: RateSchema,
});

const MaterialMetricsSchema = z.strictObject({
  missedContradictions: z.strictObject({ status: z.literal('not_measured'), reason: z.literal('no_reviewed_rubric') }),
  omissions: z.strictObject({ status: z.literal('not_measured'), reason: z.literal('no_omission_key_v1') }),
  wrongAcceptedRecords: z.strictObject({ status: z.literal('not_measured'), reason: z.literal('no_human_evidence') }),
});
export type MaterialMetricsV1 = z.output<typeof MaterialMetricsSchema>;

const ConfoundsSchema = z.strictObject({
  generatorScreenerDependence: z.literal('llm_screen').nullable(),
  hostedBatchContext: z.literal('up_to_6_pairs').nullable(),
  singlePairContext: z.literal('kev_screen').nullable(),
  stageOrder: z.literal('hosted_first').nullable(),
  carryover: z.literal('see_schedule_positions'),
});

export const ScreeningReportSchema = z.strictObject({
  format: z.literal(SCREENING_REPORT_FORMAT),
  schemaVersion: z.literal(1),
  component: z.literal(FIXED_PAIR_SCREENING),
  qualityEvidence: z.literal(CONTRACT_ONLY),
  authenticity: z.literal(MECHANICAL_FIXTURE_ONLY),
  scopeSha256: ShaSchema,
  pairCount: z.number().int().min(1),
  arms: bounded(ArmSchema, MAX_ARMS, 2),
  allPairs: z.strictObject({ denominator: z.number().int().min(1), arms: bounded(AllPairsArmSchema, MAX_ARMS, 2) }),
  comparisons: bounded(
    z.strictObject({
      a: ArmSchema,
      b: ArmSchema,
      bothAnswered: z.strictObject({ n: count, arms: bounded(BothAnsweredArmSchema, 2, 2) }),
    }),
    MAX_ARMS,
    1,
  ),
  materialMetrics: MaterialMetricsSchema,
  confounds: ConfoundsSchema,
});
export type ScreeningReportV1 = z.output<typeof ScreeningReportSchema>;

const verifiedReports = new WeakSet<object>();

/** Only this module's immutable results can supply a measured scope to disposition. */
export function isVerifiedComparisonReport(value: unknown): value is DeepReadonly<ScreeningReportV1> {
  return typeof value === 'object' && value !== null && verifiedReports.has(value);
}

// ---------------------------------------------------------------- scoring

type Outcome = z.output<typeof OutcomeSchema>;
type Label = z.output<typeof LabelSchema>;

const rate = (num: number, den: number): RateV1 =>
  den === 0 ? { status: 'null', reason: 'zero_denominator' } : { status: 'defined', num, den };

const isDecisive = (label: Label): boolean => label === 'supports_text' || label === 'contradicts_text';

interface Tally { match: number; mismatch: number; decisiveMismatch: number; falseSupport: number }

/** Mechanical label counts for one arm over the given pairs, among its available outcomes only. */
function tally(pairs: readonly string[], outcomes: ReadonlyMap<string, Outcome>, key: ReadonlyMap<string, Label>): Tally {
  const result: Tally = { match: 0, mismatch: 0, decisiveMismatch: 0, falseSupport: 0 };
  for (const pairId of pairs) {
    const outcome = outcomes.get(pairId) as Outcome;
    if (outcome.availability !== 'available') continue;
    const expected = key.get(pairId) as Label;
    if (outcome.label === expected) {
      result.match += 1;
      continue;
    }
    result.mismatch += 1;
    if (isDecisive(outcome.label)) result.decisiveMismatch += 1;
    if (outcome.label === 'supports_text') result.falseSupport += 1;
  }
  return result;
}

function parseKey(keyInput: unknown, scope: ParsedScope): Map<string, Label> {
  const key = parseStrict(FixtureKeySchema, keyInput, snapshot => {
    if (isRecord(snapshot) && snapshot.format !== FIXTURE_KEY_FORMAT) refuse('not_fixture_key');
  });
  if (key.scopeSha256 !== scope.scopeSha256) return refuse('scope_mismatch', 'key');
  const labels = new Map<string, Label>();
  for (const row of key.labels) {
    if (labels.has(row.pairId)) return refuse('duplicate_record', row.pairId);
    labels.set(row.pairId, row.label);
  }
  for (const pairId of labels.keys()) if (!scope.index.pairs.has(pairId)) return refuse('dangling_pair', pairId);
  if (labels.size !== scope.index.pairs.size) return refuse('key_incomplete');
  return labels;
}

function parseRecords(input: unknown, scope: ParsedScope): Map<ScreeningArm, Map<string, Outcome>> {
  const parsed = parseStrict(ScreeningRecordsSchema, input, snapshot => {
    if (!isRecord(snapshot)) return;
    const manualFormat = typeof snapshot.format === 'string' && snapshot.format.includes('manual-seal');
    if (snapshot.component === FREE_MANUAL_DISCOVERY || manualFormat) refuse('wrong_component');
    const rows = snapshot.records;
    if (Array.isArray(rows) && rows.length <= MAX_PAIRS * MAX_ARMS
      && rows.some(row => isRecord(row) && (row.arm === FREE_MANUAL_DISCOVERY || row.arm === 'manual'))) {
      refuse('wrong_component', 'arm');
    }
  });
  if (parsed.scopeSha256 !== scope.scopeSha256) return refuse('scope_mismatch', 'records');
  const byArm = new Map<ScreeningArm, Map<string, Outcome>>(
    scope.scope.arms.map((arm): [ScreeningArm, Map<string, Outcome>] => [arm, new Map()]),
  );
  for (const row of parsed.records) {
    const outcomes = byArm.get(row.arm);
    if (outcomes === undefined) return refuse('unknown_arm', row.arm);
    const home = scope.index.pairs.get(row.pairId);
    if (home === undefined) return refuse('dangling_pair', row.pairId);
    if (home.familyId !== row.familyId || home.packetId !== row.packetId) return refuse('family_mismatch', row.pairId);
    if (outcomes.has(row.pairId)) return refuse('duplicate_record', `${row.arm}/${row.pairId}`);
    outcomes.set(row.pairId, row.outcome);
  }
  for (const [arm, outcomes] of byArm) if (outcomes.size !== scope.index.pairs.size) return refuse('incomplete_arm', arm);
  return byArm;
}

/**
 * Score constructed fixture labels for every arm and for every unique pair of
 * arms. `bothAnswered` counts the pairs both arms answered; `allPairs` counts
 * every scope pair and gives unassisted outcomes no label credit. Rates are
 * exact rationals, or null with `zero_denominator`. Label mechanics only.
 */
export function scoreScreening(scopeInput: unknown, keyInput: unknown, recordsInput: unknown): DeepReadonly<ScreeningReportV1> {
  const scope = parseScope(scopeInput);
  const key = parseKey(keyInput, scope);
  const byArm = parseRecords(recordsInput, scope);
  const pairs = [...scope.index.pairs.keys()].sort();
  const arms = [...scope.scope.arms];
  const hasHostedArm = arms.includes('llm_screen');
  const hasSinglePairArm = arms.includes('kev_screen');
  const pairCount = pairs.length;

  const allPairsArms = arms.map(arm => {
    const outcomes = byArm.get(arm) as Map<string, Outcome>;
    const counts = tally(pairs, outcomes, key);
    const availability = { available: 0, unavailable: 0, invalid: 0, not_attempted: 0 };
    for (const pairId of pairs) availability[(outcomes.get(pairId) as Outcome).availability] += 1;
    const unassisted = pairCount - availability.available;
    return {
      arm, match: counts.match, mismatch: counts.mismatch, unassisted, availability,
      decisiveMismatch: counts.decisiveMismatch, falseSupport: counts.falseSupport,
      matchRate: rate(counts.match, pairCount), unassistedRate: rate(unassisted, pairCount),
    };
  });

  const comparisons = arms.flatMap((a, at) => arms.slice(at + 1).map(b => {
    const left = byArm.get(a) as Map<string, Outcome>;
    const right = byArm.get(b) as Map<string, Outcome>;
    const both = pairs.filter(pairId => (left.get(pairId) as Outcome).availability === 'available'
      && (right.get(pairId) as Outcome).availability === 'available');
    const view = (arm: ScreeningArm, outcomes: Map<string, Outcome>) => {
      const counts = tally(both, outcomes, key);
      return {
        arm, ...counts,
        matchRate: rate(counts.match, both.length),
        decisiveMismatchRate: rate(counts.decisiveMismatch, both.length),
        falseSupportRate: rate(counts.falseSupport, both.length),
      };
    };
    return { a, b, bothAnswered: { n: both.length, arms: [view(a, left), view(b, right)] } };
  }));

  const report = deepFreeze({
    format: SCREENING_REPORT_FORMAT,
    schemaVersion: 1 as const,
    component: FIXED_PAIR_SCREENING,
    qualityEvidence: CONTRACT_ONLY,
    authenticity: MECHANICAL_FIXTURE_ONLY,
    scopeSha256: scope.scopeSha256,
    pairCount,
    arms,
    allPairs: { denominator: pairCount, arms: allPairsArms },
    comparisons,
    materialMetrics: {
      missedContradictions: { status: 'not_measured' as const, reason: 'no_reviewed_rubric' as const },
      omissions: { status: 'not_measured' as const, reason: 'no_omission_key_v1' as const },
      wrongAcceptedRecords: { status: 'not_measured' as const, reason: 'no_human_evidence' as const },
    },
    confounds: {
      generatorScreenerDependence: hasHostedArm ? 'llm_screen' as const : null,
      hostedBatchContext: hasHostedArm ? 'up_to_6_pairs' as const : null,
      singlePairContext: hasSinglePairArm ? 'kev_screen' as const : null,
      stageOrder: hasHostedArm && hasSinglePairArm ? 'hosted_first' as const : null,
      carryover: 'see_schedule_positions' as const,
    },
  });
  verifiedReports.add(report);
  return report;
}
