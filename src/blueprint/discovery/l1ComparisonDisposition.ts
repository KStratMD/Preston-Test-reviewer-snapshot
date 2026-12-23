import { z } from 'zod';
import { deepFreeze, type DeepReadonly } from './limits';
import {
  ArmSchema, bounded, CONTRACT_ONLY, FREE_MANUAL_DISCOVERY, IdSchema, MECHANICAL_FIXTURE_ONLY, parseScope, parseStrict,
  refuse, type ScreeningArm,
} from './l1ComparisonProtocol';
import { isVerifiedComparisonReport } from './l1ComparisonScore';

/**
 * Descriptive scalar statistics and dispositions for the L1 comparison. There
 * is no interval, level, p-value, threshold or population claim, and no
 * `pass` or `fail` value exists in this phase: a disposition is `inconclusive`
 * or `not_measured`.
 */
export const DISPOSITION_VALUES = ['inconclusive', 'not_measured'] as const;
export type DispositionValue = typeof DISPOSITION_VALUES[number];

/**
 * Documentation only, never evaluated into authority. The contract's rule: the
 * Kev hybrid arm counts only if an independently passing LLM-only arm exists,
 * and material metrics need a reviewed rubric, an omission key and human
 * evidence, none of which exist in this phase.
 */
export const CONTRACT_RULE_DOCUMENTATION =
  'kev_hybrid requires an independently passing llm_only arm; material metrics need a reviewed rubric, an omission key and human evidence.';

const MAX_FAMILIES = 32 * 120;
const MAX_VALUE = 2 ** 31 - 1;

export interface RationalV1 { readonly num: number; readonly den: number }

export interface FamilyDiffV1 {
  readonly format: 'blueprint-l1-comparison-family-differences';
  readonly schemaVersion: 1;
  readonly scopeSha256: string;
  readonly n: number;
  readonly positive: number;
  readonly negative: number;
  readonly zero: number;
  readonly sum: number;
  readonly mean: RationalV1;
  readonly min: number;
  readonly max: number;
  readonly median: RationalV1;
  readonly lofo:
    | { readonly status: 'defined'; readonly min: RationalV1; readonly max: RationalV1 }
    | { readonly status: 'not_measured'; readonly reason: 'insufficient_families' };
  readonly qualityEvidence: typeof CONTRACT_ONLY;
  readonly authenticity: typeof MECHANICAL_FIXTURE_ONLY;
}

const FamilyValueSchema = z.number().refine(
  value => Number.isSafeInteger(value) && Math.abs(value) <= MAX_VALUE,
  { message: 'input_out_of_bounds' },
);
const FamilyRowsSchema = bounded(z.strictObject({
  familyId: IdSchema,
  a: FamilyValueSchema,
  b: FamilyValueSchema,
}), MAX_FAMILIES);

/**
 * Per-family differences d = a - b over exactly the scope's families. Every
 * value is a safe integer within 2^31 - 1, so each d and the sum S (at most
 * 3840 * 2^32) are exact. Output: sign counts, S, the mean as a rational,
 * min, max, the median, and the leave-one-family-out range of the mean.
 */
export function familyDifferences(scopeInput: unknown, rowsInput: unknown): DeepReadonly<FamilyDiffV1> {
  const scope = parseScope(scopeInput);
  const rows = parseStrict(FamilyRowsSchema, rowsInput);
  const seen = new Set<string>();
  for (const row of rows) {
    if (!scope.index.families.has(row.familyId)) return refuse('family_mismatch', row.familyId);
    if (seen.has(row.familyId)) return refuse('duplicate_record', row.familyId);
    seen.add(row.familyId);
  }
  if (seen.size !== scope.index.families.size) return refuse('family_set_mismatch');

  const n = rows.length;
  const d = rows.map(row => row.a - row.b);
  let sum = 0;
  let positive = 0;
  let negative = 0;
  let min = d[0];
  let max = d[0];
  for (const value of d) {
    sum += value;
    if (value > 0) positive += 1;
    else if (value < 0) negative += 1;
    if (value < min) min = value;
    if (value > max) max = value;
  }
  const sorted = [...d].sort((x, y) => x - y);
  const middle = Math.floor(n / 2);
  const median: RationalV1 = n % 2 === 1 ? { num: sorted[middle], den: 1 } : { num: sorted[middle - 1] + sorted[middle], den: 2 };
  return deepFreeze({
    format: 'blueprint-l1-comparison-family-differences' as const,
    schemaVersion: 1 as const,
    scopeSha256: scope.scopeSha256,
    n,
    positive,
    negative,
    zero: n - positive - negative,
    sum,
    mean: { num: sum, den: n },
    min,
    max,
    median,
    lofo: n < 2
      ? { status: 'not_measured' as const, reason: 'insufficient_families' as const }
      : {
        status: 'defined' as const,
        min: { num: sum - max, den: n - 1 },
        max: { num: sum - min, den: n - 1 },
      },
    qualityEvidence: CONTRACT_ONLY,
    authenticity: MECHANICAL_FIXTURE_ONLY,
  });
}

export type DispositionReason =
  | 'contract_only_fixture' | 'no_reviewed_preregistration' | 'material_metric_not_measured'
  | 'no_report' | 'requires_independently_passing_llm_only';

export interface ArmDispositionV1 {
  readonly format: 'blueprint-l1-comparison-arm-disposition';
  readonly schemaVersion: 1;
  readonly scopeSha256: string;
  readonly arm: ScreeningArm;
  readonly disposition: DispositionValue;
  readonly reasons: readonly DispositionReason[];
  readonly qualityEvidence: typeof CONTRACT_ONLY;
  readonly authenticity: typeof MECHANICAL_FIXTURE_ONLY;
}

/**
 * The disposition of one screening arm in the requested scope. With a report
 * from scoreScreening for the same scope it is
 * `inconclusive`; with none it is `not_measured`. The reasons are fixed:
 * contract-only fixture, no reviewed preregistration and unmeasured material
 * metrics always apply, and the Kev arm always also requires an independently
 * passing LLM-only arm.
 */
export function dispositionForArm(
  scopeInput: unknown,
  armInput: unknown,
  reportInput: unknown,
): DeepReadonly<ArmDispositionV1> {
  if (armInput === FREE_MANUAL_DISCOVERY || armInput === 'manual') return refuse('wrong_component');
  const arm = parseStrict(ArmSchema, armInput);
  const { scope, scopeSha256 } = parseScope(scopeInput);
  if (!scope.arms.includes(arm)) return refuse('unknown_arm', arm);
  if (reportInput !== null) {
    if (!isVerifiedComparisonReport(reportInput)) return refuse('invalid_input', 'unverified_report');
    if (reportInput.scopeSha256 !== scopeSha256) return refuse('scope_mismatch', 'report');
  }
  const reasons: DispositionReason[] = ['contract_only_fixture', 'no_reviewed_preregistration', 'material_metric_not_measured'];
  if (reportInput === null) reasons.push('no_report');
  if (arm === 'kev_screen') reasons.push('requires_independently_passing_llm_only');
  return deepFreeze({
    format: 'blueprint-l1-comparison-arm-disposition' as const,
    schemaVersion: 1 as const,
    scopeSha256,
    arm,
    disposition: reportInput === null ? 'not_measured' as const : 'inconclusive' as const,
    reasons,
    qualityEvidence: CONTRACT_ONLY,
    authenticity: MECHANICAL_FIXTURE_ONLY,
  });
}
