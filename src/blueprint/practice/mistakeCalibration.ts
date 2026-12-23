// Phase 3A: Strictly network-free calibration scoring, trusted manifest verification,
// and unaided-outcome evaluation lab helpers for the Practice mistake classifier.
import { createHash, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import { z } from 'zod';
import { isMutableModelAlias } from '../ai/calibrationRegistry';
import { deepFreeze } from '../engagement/immutable';
import { Key, Sha256, type Attempt } from './contracts';
import { MISTAKE_UNCLASSIFIED } from './scenario';

export const MISTAKE_CLASSIFIER_RUBRIC_VERSION = 1 as const;
export const PRACTICE_CLASSIFIER_CALIBRATION_MANIFEST_ENV = 'BLUEPRINT_PRACTICE_MISTAKE_CALIBRATION_MANIFEST' as const;
/** Independently pinned SHA-256 of the manifest file's raw bytes; without an exact match the manifest is ignored. */
export const PRACTICE_CLASSIFIER_CALIBRATION_MANIFEST_SHA256_ENV = 'BLUEPRINT_PRACTICE_MISTAKE_CALIBRATION_MANIFEST_SHA256' as const;
/** Unaided outcome evaluation mode: hints, solution reveals, coaching and classification are refused for the whole launch. */
export const PRACTICE_UNAIDED_EVALUATION_ENV = 'BLUEPRINT_PRACTICE_UNAIDED_EVALUATION' as const;

export function isPracticeUnaidedEvaluationEnabled(environment: Readonly<NodeJS.ProcessEnv> = process.env): boolean {
  return environment[PRACTICE_UNAIDED_EVALUATION_ENV] === 'on';
}
const MAX_CALIBRATION_MANIFEST_BYTES = 1024 * 1024;

export const DEFAULT_MISTAKE_CALIBRATION_THRESHOLDS = Object.freeze({
  minHoldoutSamples: 10,
  maxEce: 0.05,
  maxBrier: 0.25,
  minNonAbstainedPrecision: 0.75,
  minCoverage: 0.5,
  defaultMinConfidence: 0.65,
});

export const MistakeCalibrationExampleSchema = z.object({
  exampleId: Key,
  // The serving tuple that produced this observation; rows for the scored task must match it exactly.
  endpoint: z.url({ protocol: /^https?$/ }),
  reportedModel: z.string().min(1).max(128),
  rubricDigest: Sha256,
  scenarioFamily: Key,
  split: z.enum(['dev', 'holdout']),
  taskId: Key,
  expectedBucketId: z.string().min(1).max(64),
  predictedBucketId: z.string().min(1).max(64),
  confidence: z.number().finite().min(0).max(1),
  solutionLeaked: z.boolean(),
}).strict();
export type MistakeCalibrationExample = z.infer<typeof MistakeCalibrationExampleSchema>;

export const MistakeCalibrationManifestEntrySchema = z.object({
  endpoint: z.url({ protocol: /^https?$/ }),
  reportedModel: z.string().min(1).max(128),
  taskId: Key,
  rubricVersion: z.literal(MISTAKE_CLASSIFIER_RUBRIC_VERSION),
  rubricDigest: Sha256,
  datasetDigest: Sha256,
  minConfidence: z.number().finite().min(0).max(1),
  holdoutFamilies: z.array(Key).min(1).max(64),
  holdoutSampleCount: z.number().int().min(1).max(100_000),
  coverage: z.number().finite().min(0).max(1),
  ece: z.number().finite().min(0).max(1),
  brierScore: z.number().finite().min(0).max(1),
  baselineBrierScore: z.number().finite().min(0).max(1),
  nonAbstainedPrecision: z.number().finite().min(0).max(1),
  solutionLeakCount: z.number().int().min(0).max(100_000),
  unaidedTransferPassed: z.boolean(),
  unaidedAccuracyLift: z.number().finite().min(-1).max(1),
  unaidedViolationCount: z.number().int().min(0).max(100_000),
  passed: z.boolean(),
}).strict();
export type MistakeCalibrationManifestEntry = z.infer<typeof MistakeCalibrationManifestEntrySchema>;

export interface MistakeCalibrationThresholds {
  readonly minHoldoutSamples?: number;
  readonly maxEce?: number;
  readonly maxBrier?: number;
  readonly minNonAbstainedPrecision?: number;
  readonly minCoverage?: number;
  readonly minConfidence?: number;
}

export interface MistakeCalibrationReport {
  readonly endpoint: string;
  readonly reportedModel: string;
  readonly taskId: string;
  readonly rubricVersion: typeof MISTAKE_CLASSIFIER_RUBRIC_VERSION;
  readonly rubricDigest: string;
  readonly datasetDigest: string;
  readonly devFamilies: readonly string[];
  readonly holdoutFamilies: readonly string[];
  readonly holdoutSampleCount: number;
  readonly abstainedCount: number;
  readonly coverage: number;
  readonly abstainRate: number;
  readonly nonAbstainedPrecision: number;
  readonly endToEndAccuracy: number;
  readonly brierScore: number;
  readonly baselineBrierScore: number;
  readonly ece: number;
  readonly solutionLeakCount: number;
  readonly minConfidence: number;
  readonly passed: boolean;
  readonly reasons: readonly string[];
}

export type MistakeCalibrationStatus = 'verified' | 'unverified';
export type MistakeCalibrationReason =
  | 'ok'
  | 'unmeasured'
  | 'endpoint_mismatch'
  | 'model_mismatch'
  | 'alias_only'
  | 'rubric_mismatch'
  | 'failed_gate'
  | 'solution_leakage'
  | 'conflicting_manifest'
  | 'invalid_manifest';

export interface MistakeCalibrationVerification {
  readonly status: MistakeCalibrationStatus;
  readonly reason: MistakeCalibrationReason;
  readonly minConfidence: number;
}

export function computeExpectedCalibrationError(
  samples: readonly Readonly<{ confidence: number; correct: boolean }>[],
  binCount = 10,
): number {
  if (!samples.length || !Number.isInteger(binCount) || binCount < 1) return 1;
  const bins = Array.from({ length: binCount }, () => ({ count: 0, confSum: 0, accSum: 0 }));
  for (const sample of samples) {
    const index = Math.min(binCount - 1, Math.max(0, Math.floor(sample.confidence * binCount)));
    bins[index].count += 1;
    bins[index].confSum += sample.confidence;
    bins[index].accSum += sample.correct ? 1 : 0;
  }
  let ece = 0;
  for (const bin of bins) {
    if (!bin.count) continue;
    const avgConf = bin.confSum / bin.count;
    const avgAcc = bin.accSum / bin.count;
    ece += (bin.count / samples.length) * Math.abs(avgAcc - avgConf);
  }
  return Number(ece.toFixed(6));
}

function computeBaselineBrier(
  devExamples: readonly MistakeCalibrationExample[],
  holdoutExamples: readonly MistakeCalibrationExample[],
): number {
  if (!holdoutExamples.length) return 1;
  // Frozen class-frequency correctness baseline derived strictly from the dev split (deterministic lexicographic tie-break).
  const devCounts = new Map<string, number>();
  for (const row of devExamples) {
    devCounts.set(row.expectedBucketId, (devCounts.get(row.expectedBucketId) ?? 0) + 1);
  }
  let majorityBucket: string | undefined;
  let majorityCount = 0;
  for (const [bucket, count] of [...devCounts.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
    if (count > majorityCount) {
      majorityCount = count;
      majorityBucket = bucket;
    }
  }
  const prior = devExamples.length > 0 ? majorityCount / devExamples.length : 0.5;
  const sum = holdoutExamples.reduce((acc, row) => {
    const y = majorityBucket !== undefined && row.expectedBucketId === majorityBucket ? 1 : 0;
    return acc + (prior - y) ** 2;
  }, 0);
  return Number((sum / holdoutExamples.length).toFixed(6));
}

/**
 * Strictly network-free offline calibration evaluation per `(endpoint, reportedModel, taskId, rubric)`.
 * Enforces unique example IDs, valid bucket IDs, non-empty family-isolated dev/holdout splits,
 * frozen class-frequency baseline beating, and zero solution leakage.
 */
export function evaluateMistakeCalibration(input: {
  endpoint: string;
  reportedModel: string;
  taskId: string;
  rubricDigest: string;
  allowedBucketIds: readonly string[];
  examples: readonly MistakeCalibrationExample[];
  thresholds?: MistakeCalibrationThresholds;
}): MistakeCalibrationReport {
  const parsedExamples = z.array(MistakeCalibrationExampleSchema).parse(input.examples);
  const t = {
    minHoldoutSamples: input.thresholds?.minHoldoutSamples ?? DEFAULT_MISTAKE_CALIBRATION_THRESHOLDS.minHoldoutSamples,
    maxEce: input.thresholds?.maxEce ?? DEFAULT_MISTAKE_CALIBRATION_THRESHOLDS.maxEce,
    maxBrier: input.thresholds?.maxBrier ?? DEFAULT_MISTAKE_CALIBRATION_THRESHOLDS.maxBrier,
    minNonAbstainedPrecision: input.thresholds?.minNonAbstainedPrecision ?? DEFAULT_MISTAKE_CALIBRATION_THRESHOLDS.minNonAbstainedPrecision,
    minCoverage: input.thresholds?.minCoverage ?? DEFAULT_MISTAKE_CALIBRATION_THRESHOLDS.minCoverage,
    minConfidence: input.thresholds?.minConfidence ?? DEFAULT_MISTAKE_CALIBRATION_THRESHOLDS.defaultMinConfidence,
  };

  const allowedBuckets = new Set<string>([...input.allowedBucketIds, MISTAKE_UNCLASSIFIED]);
  const seenIds = new Set<string>();
  let duplicateExampleIds = false;
  let unknownBucketIds = false;
  let servingTupleMismatch = false;
  for (const row of parsedExamples) {
    if (seenIds.has(row.exampleId)) duplicateExampleIds = true;
    seenIds.add(row.exampleId);
    // Other tasks have their own bucket vocabularies; they only count toward corpus-wide family isolation.
    if (row.taskId !== input.taskId) continue;
    if (!allowedBuckets.has(row.expectedBucketId) || !allowedBuckets.has(row.predictedBucketId)) {
      unknownBucketIds = true;
    }
    if (row.endpoint !== input.endpoint || row.reportedModel !== input.reportedModel || row.rubricDigest !== input.rubricDigest) {
      servingTupleMismatch = true;
    }
  }
  // Sort the serialized rows themselves, so the digest is independent of row order even when two
  // distinct rows share an exampleId (that corpus still fails with duplicate_example_id).
  const datasetDigest = createHash('sha256')
    .update(JSON.stringify(parsedExamples.map(row => JSON.stringify(row)).sort()))
    .digest('hex');

  const allDevFamilies = [...new Set(parsedExamples.filter(e => e.split === 'dev').map(e => e.scenarioFamily))].sort();
  const allHoldoutFamilies = [...new Set(parsedExamples.filter(e => e.split === 'holdout').map(e => e.scenarioFamily))].sort();
  const dev = parsedExamples.filter(e => e.split === 'dev' && e.taskId === input.taskId);
  const devFamilies = [...new Set(dev.map(e => e.scenarioFamily))].sort();
  const holdout = parsedExamples.filter(e => e.split === 'holdout' && e.taskId === input.taskId);
  const holdoutFamilies = [...new Set(holdout.map(e => e.scenarioFamily))].sort();
  // Enforce family isolation across the ENTIRE corpus (cross-task dev/holdout family overlap also fails).
  const corpusDevSet = new Set(allDevFamilies);
  const overlappingFamilies = allHoldoutFamilies.filter(f => corpusDevSet.has(f));

  const solutionLeakCount = parsedExamples.filter(e => e.solutionLeaked).length;
  const holdoutSampleCount = holdout.length;
  const abstained = holdout.filter(e => e.predictedBucketId === MISTAKE_UNCLASSIFIED || e.confidence < t.minConfidence);
  const answered = holdout.filter(e => e.predictedBucketId !== MISTAKE_UNCLASSIFIED && e.confidence >= t.minConfidence);
  const answeredCorrect = answered.filter(e => e.predictedBucketId === e.expectedBucketId).length;
  const endToEndCorrect = holdout.filter(e => {
    const effective = e.confidence < t.minConfidence ? MISTAKE_UNCLASSIFIED : e.predictedBucketId;
    return effective === e.expectedBucketId;
  }).length;

  const coverage = holdoutSampleCount ? Number((answered.length / holdoutSampleCount).toFixed(6)) : 0;
  const abstainRate = holdoutSampleCount ? Number((abstained.length / holdoutSampleCount).toFixed(6)) : 1;
  const nonAbstainedPrecision = answered.length ? Number((answeredCorrect / answered.length).toFixed(6)) : 0;
  const endToEndAccuracy = holdoutSampleCount ? Number((endToEndCorrect / holdoutSampleCount).toFixed(6)) : 0;

  const calibrationSamples = holdout.map(e => ({
    confidence: e.confidence,
    correct: e.predictedBucketId === e.expectedBucketId,
  }));
  const brierScore = calibrationSamples.length
    ? Number((calibrationSamples.reduce((sum, s) => sum + (s.confidence - (s.correct ? 1 : 0)) ** 2, 0) / calibrationSamples.length).toFixed(6))
    : 1;
  const baselineBrierScore = computeBaselineBrier(dev, holdout);
  const ece = computeExpectedCalibrationError(calibrationSamples);

  const reasons: string[] = [];
  if (duplicateExampleIds) reasons.push('duplicate_example_id');
  if (unknownBucketIds) reasons.push('unknown_bucket_id');
  if (servingTupleMismatch) reasons.push('serving_tuple_mismatch');
  if (isMutableModelAlias(input.reportedModel)) reasons.push('mutable_model_alias');
  if (devFamilies.length === 0) reasons.push('missing_dev_split');
  if (overlappingFamilies.length > 0) reasons.push('family_leakage');
  if (solutionLeakCount > 0) reasons.push('solution_leakage');
  if (holdoutSampleCount < t.minHoldoutSamples) reasons.push('insufficient_holdout_samples');
  if (coverage < t.minCoverage) reasons.push('coverage_below_floor');
  if (nonAbstainedPrecision < t.minNonAbstainedPrecision) reasons.push('precision_below_floor');
  if (brierScore > t.maxBrier) reasons.push('brier_above_ceiling');
  if (brierScore >= baselineBrierScore) reasons.push('brier_not_better_than_baseline');
  if (ece > t.maxEce) reasons.push('ece_above_ceiling');

  return deepFreeze({
    endpoint: input.endpoint,
    reportedModel: input.reportedModel,
    taskId: input.taskId,
    rubricVersion: MISTAKE_CLASSIFIER_RUBRIC_VERSION,
    rubricDigest: input.rubricDigest,
    datasetDigest,
    devFamilies,
    holdoutFamilies,
    holdoutSampleCount,
    abstainedCount: abstained.length,
    coverage,
    abstainRate,
    nonAbstainedPrecision,
    endToEndAccuracy,
    brierScore,
    baselineBrierScore,
    ece,
    solutionLeakCount,
    minConfidence: t.minConfidence,
    passed: reasons.length === 0,
    reasons,
  });
}

function entryPassesNumericGates(entry: MistakeCalibrationManifestEntry): boolean {
  const t = DEFAULT_MISTAKE_CALIBRATION_THRESHOLDS;
  return entry.passed === true
    && entry.solutionLeakCount === 0
    && entry.holdoutFamilies.length >= 1
    && entry.holdoutSampleCount >= t.minHoldoutSamples
    && entry.coverage >= t.minCoverage
    && entry.ece <= t.maxEce
    && entry.brierScore <= t.maxBrier
    && entry.brierScore < entry.baselineBrierScore
    && entry.nonAbstainedPrecision >= t.minNonAbstainedPrecision
    && entry.unaidedTransferPassed === true
    && entry.unaidedAccuracyLift > 0
    && entry.unaidedViolationCount === 0;
}

/**
 * Verifies a live `(endpoint, reportedModel, taskId, rubricVersion, rubricDigest)` tuple against
 * an independently trusted calibration manifest. Scans all matching entries, requires exact
 * self-reported serving model equality (alias-only/missing never verifies), and independently
 * enforces all numeric calibration thresholds and unaided-transfer gates (never trusting `passed: true` alone).
 */
export function verifyMistakeCalibrationManifest(
  manifest: readonly MistakeCalibrationManifestEntry[] | undefined,
  probe: Readonly<{
    endpoint: string;
    reportedModel: string | null;
    taskId: string;
    rubricVersion: number;
    rubricDigest: string;
  }>,
): MistakeCalibrationVerification {
  const defaultMin = DEFAULT_MISTAKE_CALIBRATION_THRESHOLDS.defaultMinConfidence;
  if (!manifest || !manifest.length) {
    return Object.freeze({ status: 'unverified', reason: 'unmeasured', minConfidence: defaultMin });
  }
  if (!probe.reportedModel) {
    return Object.freeze({ status: 'unverified', reason: 'model_mismatch', minConfidence: defaultMin });
  }
  // A mutable alias (`*-latest`, `preview`, ...) can move to a new revision without the string changing.
  if (isMutableModelAlias(probe.reportedModel)) {
    return Object.freeze({ status: 'unverified', reason: 'alias_only', minConfidence: defaultMin });
  }
  const validated: MistakeCalibrationManifestEntry[] = [];
  for (const raw of manifest) {
    const parsed = MistakeCalibrationManifestEntrySchema.safeParse(raw);
    if (!parsed.success) {
      return Object.freeze({ status: 'unverified', reason: 'invalid_manifest', minConfidence: defaultMin });
    }
    validated.push(parsed.data);
  }

  let sawTask = false;
  let sawEndpoint = false;
  let sawModel = false;
  const exactMatches: MistakeCalibrationManifestEntry[] = [];

  for (const entry of validated) {
    if (entry.taskId !== probe.taskId) continue;
    sawTask = true;
    if (entry.endpoint !== probe.endpoint) continue;
    sawEndpoint = true;
    if (entry.reportedModel !== probe.reportedModel) continue;
    sawModel = true;
    if (entry.rubricVersion === probe.rubricVersion && entry.rubricDigest === probe.rubricDigest) {
      exactMatches.push(entry);
    }
  }

  // Distinct older rubrics may coexist, but duplicate/conflicting entries for the exact same tuple always fail closed.
  if (exactMatches.length > 1) {
    return Object.freeze({ status: 'unverified', reason: 'conflicting_manifest', minConfidence: defaultMin });
  }
  if (exactMatches.length === 1) {
    const entry = exactMatches[0];
    if (entry.solutionLeakCount > 0) {
      return Object.freeze({ status: 'unverified', reason: 'solution_leakage', minConfidence: defaultMin });
    }
    if (!entryPassesNumericGates(entry)) {
      return Object.freeze({ status: 'unverified', reason: 'failed_gate', minConfidence: defaultMin });
    }
    return Object.freeze({ status: 'verified', reason: 'ok', minConfidence: entry.minConfidence });
  }

  if (!sawTask) return Object.freeze({ status: 'unverified', reason: 'unmeasured', minConfidence: defaultMin });
  if (!sawEndpoint) return Object.freeze({ status: 'unverified', reason: 'endpoint_mismatch', minConfidence: defaultMin });
  if (!sawModel) return Object.freeze({ status: 'unverified', reason: 'model_mismatch', minConfidence: defaultMin });
  return Object.freeze({ status: 'unverified', reason: 'rubric_mismatch', minConfidence: defaultMin });
}

const SHA256_HEX = /^[a-f0-9]{64}$/;

/**
 * Loads an optional owner-configured calibration manifest from a local regular file (<= 1 MiB,
 * rejecting symlinks, FIFOs, oversized files, and mid-read mutations). The raw bytes must hash to the
 * independently pinned `expectedSha256`, so a well-formed replacement file copied over the approved
 * one is ignored. Fails closed to an empty array.
 */
export function loadTrustedCalibrationManifest(
  filePath: string | undefined,
  expectedSha256: string | undefined,
): readonly MistakeCalibrationManifestEntry[] {
  if (typeof filePath !== 'string' || !filePath.trim() || filePath.includes('\0')) return Object.freeze([]);
  if (typeof expectedSha256 !== 'string' || !SHA256_HEX.test(expectedSha256)) return Object.freeze([]);
  let fd: number | undefined;
  try {
    const preStat = fs.lstatSync(filePath, { bigint: true });
    if (preStat.isSymbolicLink() || !preStat.isFile() || preStat.size > BigInt(MAX_CALIBRATION_MANIFEST_BYTES)) {
      return Object.freeze([]);
    }
    const openFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
    fd = fs.openSync(filePath, openFlags);
    const stat = fs.fstatSync(fd, { bigint: true });
    if (!stat.isFile() || stat.dev !== preStat.dev || stat.ino !== preStat.ino
      || stat.size > BigInt(MAX_CALIBRATION_MANIFEST_BYTES)) {
      return Object.freeze([]);
    }
    const chunks: Buffer[] = [];
    let total = 0;
    const chunk = Buffer.allocUnsafe(16_384);
    for (;;) {
      const bytesRead = fs.readSync(fd, chunk, 0, chunk.length, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > MAX_CALIBRATION_MANIFEST_BYTES) return Object.freeze([]);
      chunks.push(Buffer.from(chunk.subarray(0, bytesRead)));
    }
    const postStat = fs.fstatSync(fd, { bigint: true });
    if (!postStat.isFile() || postStat.dev !== preStat.dev || postStat.ino !== preStat.ino
      || postStat.size !== stat.size || postStat.mtimeNs !== stat.mtimeNs || postStat.ctimeNs !== stat.ctimeNs
      || BigInt(total) !== postStat.size) {
      return Object.freeze([]);
    }
    const bytes = Buffer.concat(chunks, total);
    const actual = createHash('sha256').update(bytes).digest();
    if (!timingSafeEqual(actual, Buffer.from(expectedSha256, 'hex'))) return Object.freeze([]);
    const raw = bytes.toString('utf8');
    const json: unknown = JSON.parse(raw);
    const parsed = z.array(MistakeCalibrationManifestEntrySchema).safeParse(json);
    return parsed.success ? deepFreeze(parsed.data) : Object.freeze([]);
  } catch {
    return Object.freeze([]);
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore close error */ }
    }
  }
}

/** Policy enforced during unaided outcome evaluation: hints, coaching, classifier, and solution reveals are all disabled. */
export const UNAIDED_EVALUATION_POLICY = Object.freeze({
  hintsAllowed: false,
  coachAllowed: false,
  classifierAllowed: false,
  solutionRevealAllowed: false,
} as const);

export interface UnaidedPolicyCheckResult {
  readonly valid: boolean;
  readonly violations: readonly ('hints_used' | 'solution_revealed' | 'coach_used' | 'classifier_used')[];
}

/**
 * Verifies that a recorded grader `Attempt` and associated AI request counters obeyed the
 * unaided-evaluation contract (zero hints, zero solution reveals, zero coach/classifier calls).
 */
export function assertUnaidedEvaluationPolicy(
  attempt: Pick<Attempt, 'hintsUsed' | 'assisted'>,
  usage: Readonly<{ coachRequests?: number; classifierRequests?: number }> = {},
): UnaidedPolicyCheckResult {
  const violations: ('hints_used' | 'solution_revealed' | 'coach_used' | 'classifier_used')[] = [];
  if (attempt.hintsUsed > 0) violations.push('hints_used');
  if (attempt.assisted) violations.push('solution_revealed');
  if ((usage.coachRequests ?? 0) > 0) violations.push('coach_used');
  if ((usage.classifierRequests ?? 0) > 0) violations.push('classifier_used');
  return Object.freeze({ valid: violations.length === 0, violations: Object.freeze(violations) });
}

export const UnaidedOutcomeTrialSchema = z.object({
  trialId: Key,
  arm: z.enum(['control', 'classifier_trained']),
  scenarioFamily: Key,
  freshTaskId: Key,
  unseenTask: z.boolean(),
  hintsDisabled: z.boolean(),
  coachingDisabled: z.boolean(),
  classifierDisabled: z.boolean(),
  solutionRevealDisabled: z.boolean(),
  passed: z.boolean(),
  hintsUsed: z.number().int().min(0),
  assisted: z.boolean(),
  coachRequests: z.number().int().min(0),
  classifierRequests: z.number().int().min(0),
  solutionLeaks: z.number().int().min(0),
}).strict();
export type UnaidedOutcomeTrial = z.infer<typeof UnaidedOutcomeTrialSchema>;

export interface UnaidedOutcomeStudyReport {
  readonly controlCount: number;
  readonly trainedCount: number;
  readonly controlAccuracy: number;
  readonly trainedAccuracy: number;
  readonly accuracyLift: number;
  readonly unaidedViolationCount: number;
  readonly solutionLeakCount: number;
  readonly passed: boolean;
  readonly reasons: readonly string[];
}

/**
 * Evaluates a controlled unaided-outcome lab study.
 * Requires unique trial IDs, unseen fresh tasks, hints/coaching/classifier/reveals explicitly disabled
 * and unused on every unaided evaluation trial, zero solution leakage, and strictly positive accuracy lift.
 */
export function evaluateUnaidedOutcomeStudy(trials: readonly UnaidedOutcomeTrial[]): UnaidedOutcomeStudyReport {
  const parsed = z.array(UnaidedOutcomeTrialSchema).parse(trials);
  const control = parsed.filter(t => t.arm === 'control');
  const trained = parsed.filter(t => t.arm === 'classifier_trained');
  const seenTrialIds = new Set<string>();
  let duplicateTrialIds = false;
  let unaidedViolationCount = 0;
  let solutionLeakCount = 0;

  for (const trial of parsed) {
    if (seenTrialIds.has(trial.trialId)) duplicateTrialIds = true;
    seenTrialIds.add(trial.trialId);
    const check = assertUnaidedEvaluationPolicy(trial, {
      coachRequests: trial.coachRequests,
      classifierRequests: trial.classifierRequests,
    });
    const controlsDisabled = trial.unseenTask
      && trial.hintsDisabled
      && trial.coachingDisabled
      && trial.classifierDisabled
      && trial.solutionRevealDisabled;
    if (!check.valid || !controlsDisabled) unaidedViolationCount += 1;
    solutionLeakCount += trial.solutionLeaks;
  }

  const taskCompositeKey = (trial: UnaidedOutcomeTrial): string => JSON.stringify([trial.scenarioFamily, trial.freshTaskId]);
  const controlTasks = new Set(control.map(taskCompositeKey));
  const trainedTasks = new Set(trained.map(taskCompositeKey));
  const matchedTasks = controlTasks.size > 0
    && controlTasks.size === trainedTasks.size
    && [...controlTasks].every(id => trainedTasks.has(id));

  let controlAccuracy: number;
  let trainedAccuracy: number;
  if (matchedTasks) {
    const taskKeys = [...controlTasks].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const controlTaskRates = taskKeys.map(key => {
      const group = control.filter(t => taskCompositeKey(t) === key);
      return group.filter(t => t.passed).length / group.length;
    });
    const trainedTaskRates = taskKeys.map(key => {
      const group = trained.filter(t => taskCompositeKey(t) === key);
      return group.filter(t => t.passed).length / group.length;
    });
    controlAccuracy = Number((controlTaskRates.reduce((a, b) => a + b, 0) / taskKeys.length).toFixed(6));
    trainedAccuracy = Number((trainedTaskRates.reduce((a, b) => a + b, 0) / taskKeys.length).toFixed(6));
  } else {
    controlAccuracy = control.length ? Number((control.filter(t => t.passed).length / control.length).toFixed(6)) : 0;
    trainedAccuracy = trained.length ? Number((trained.filter(t => t.passed).length / trained.length).toFixed(6)) : 0;
  }
  const accuracyLift = Number((trainedAccuracy - controlAccuracy).toFixed(6));

  const reasons: string[] = [];
  if (duplicateTrialIds) reasons.push('duplicate_trial_id');
  if (control.length === 0) reasons.push('missing_control_trials');
  if (trained.length === 0) reasons.push('missing_trained_trials');
  if (control.length > 0 && trained.length > 0 && !matchedTasks) reasons.push('mismatched_task_sets');
  if (unaidedViolationCount > 0) reasons.push('unaided_policy_violation');
  if (solutionLeakCount > 0) reasons.push('solution_leakage');
  if (matchedTasks && trainedAccuracy <= controlAccuracy) {
    reasons.push('no_accuracy_improvement');
  }

  return deepFreeze({
    controlCount: control.length,
    trainedCount: trained.length,
    controlAccuracy,
    trainedAccuracy,
    accuracyLift,
    unaidedViolationCount,
    solutionLeakCount,
    passed: reasons.length === 0,
    reasons,
  });
}
