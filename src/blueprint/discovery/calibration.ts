import { createHash } from 'node:crypto';
import { z } from 'zod';
import { CanonicalJsonError, canonicalCopy, contentDigest } from './canonical';
import { DISCOVERY_LIMITS, deepFreeze, type DeepReadonly } from './limits';
import {
  SCREEN_LABELS,
  SCREEN_RUBRIC,
  SCREEN_RUBRIC_DIGEST,
  validDistribution,
  type ScreenLabel,
} from './screening';
import { PairIdSchema } from './trace';

/**
 * Network-free offline measured calibration harness for Discovery evidence
 * screening (PR 2A).
 *
 * This module defines separate strict schemas: `CalibrationDatasetSchema`
 * validates the offline split dataset, and `MeasuredCalibrationRecordSchema`
 * carries `qualityEvidence: 'measured_calibration'`. It never widens or alters
 * `evaluate.ts` or any `l1*` `contract_only` / `provisional_development_keys`
 * literal.
 *
 * All scoring is strictly offline, deterministic, and network-free:
 * - Frozen dev-split class-frequency baseline prior;
 * - Multiclass Brier score over all blind holdout pairs (assigning the frozen
 *   dev-split prior to abstained, unavailable, and missed pairs, with
 *   renormalized probability vectors and compensated summation);
 * - Classwise reliability bins and classwise-mean ECE over evaluated pairs;
 * - End-to-end contradiction recall and false-support rate;
 * - Selective error-vs-coverage curve and order-invariant AURC;
 * - Deterministic family-level cluster bootstrap confidence intervals with
 *   explicit multi-family support checks.
 */

export const MEASURED_CALIBRATION_QUALITY_EVIDENCE = 'measured_calibration' as const;
export const CALIBRATION_DATASET_FORMAT = 'blueprint-discovery-calibration-dataset' as const;
export const CALIBRATION_REPORT_FORMAT = 'blueprint-discovery-calibration-report' as const;
export const MEASURED_CALIBRATION_RECORD_FORMAT = 'blueprint-discovery-measured-calibration-record' as const;
export const CALIBRATION_TASK = 'discovery_evidence_screening' as const;
export const CALIBRATION_TRUST_NOTE =
  'Self-reported serving identity is not cryptographic attestation. A candidate record does not unlock calibrated triage until owner-approved in a trusted manifest.' as const;

export const DEFAULT_BOOTSTRAP_REPLICATES = 1000;
export const MIN_BOOTSTRAP_REPLICATES = 100;
export const MAX_BOOTSTRAP_REPLICATES = 5_000;
export const DEFAULT_BOOTSTRAP_SEED = 'blueprint-discovery-calibration-v1';

export const MAX_ITEMS_PER_SPLIT = 10_000;
export const MAX_HOLDOUT_FAMILIES = 2_000;
export const MAX_BOOTSTRAP_FAMILY_DRAWS = 2_000_000;
export const MIN_FAMILIES_FOR_RATE_SUPPORT = 2;
export const MIN_BOOTSTRAP_DEFINED_FRACTION = 0.95;

const NUMERICAL_EPSILON = 1e-12;

export const SELECTIVE_COVERAGE_THRESHOLDS = [
  0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.95, 1,
] as const;

export const CALIBRATION_GATE_FAILURE_REASONS = [
  'rubric_digest_mismatch',
  'serving_model_mismatch',
  'non_canonical_bootstrap_config',
  'insufficient_holdout_pairs',
  'insufficient_holdout_families',
  'insufficient_contradiction_pairs',
  'insufficient_contradiction_family_support',
  'insufficient_non_support_family_support',
  'no_evaluated_pairs',
  'brier_not_below_baseline',
  'brier_delta_ci_not_below_zero',
  'ece_not_measured',
  'ece_above_max',
  'contradiction_recall_not_measured',
  'contradiction_recall_below_floor',
  'contradiction_recall_ci_below_floor',
  'false_support_not_measured',
  'false_support_above_ceiling',
  'false_support_ci_above_ceiling',
] as const;
export type CalibrationGateFailureReason = typeof CALIBRATION_GATE_FAILURE_REASONS[number];

export type CalibrationValidationErrorCode =
  | 'invalid_input'
  | 'invalid_dataset'
  | 'invalid_protocol'
  | 'dev_holdout_family_leakage'
  | 'duplicate_pair_id'
  | 'invalid_distribution'
  | 'non_maximal_prediction';

export class CalibrationValidationError extends Error {
  constructor(readonly code: CalibrationValidationErrorCode, readonly detail = '') {
    super(`calibration validation failed: ${code}${detail === '' ? '' : ` (${detail})`}`);
    this.name = 'CalibrationValidationError';
  }
}

const VALIDATION_ERROR_CODES: ReadonlySet<string> = new Set<CalibrationValidationErrorCode>([
  'invalid_input',
  'invalid_dataset',
  'invalid_protocol',
  'dev_holdout_family_leakage',
  'duplicate_pair_id',
  'invalid_distribution',
  'non_maximal_prediction',
]);

export const Sha256Schema = z.string().regex(/^[0-9a-f]{64}$/);
export const FamilyIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);
export const ScreenLabelSchema = z.enum(SCREEN_LABELS);

const MAX_ENDPOINT_LENGTH = 2048;

export function isValidCalibrationModelId(value: string): boolean {
  if (value.length < 1 || value.length > DISCOVERY_LIMITS.structural.maxVersionChars) return false;
  if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(value) || /\s/u.test(value)) return false;
  return !value.split('/').some(segment => segment === '' || segment === '.' || segment === '..');
}

export const CalibrationModelIdSchema = z
  .string()
  .min(1)
  .max(DISCOVERY_LIMITS.structural.maxVersionChars)
  .refine(isValidCalibrationModelId, { message: 'invalid_model_id' });

export function isValidCanonicalEndpoint(value: string): boolean {
  if (value.length < 8 || value.length > MAX_ENDPOINT_LENGTH) return false;
  if (/[\s\p{Cc}\\@?#]/u.test(value)) return false;
  const parts = /^(https?):\/\/(\[[\da-f:.]+\]|[^/:%[\]]+)(?::\d+)?(\/.*)?$/iu.exec(value);
  if (!parts) return false;
  const path = parts[3] ?? '';
  if (path.endsWith('/')) return false;
  if (path.split('/').some(segment => segment === '.' || segment === '..')) return false;
  if (/%(?:[01][0-9a-f]|20|25|2e|2f|5c|7f)|%(?![\da-f]{2})/i.test(path)) return false;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  const local = parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]' || parsed.hostname === 'localhost';
  if (parsed.protocol !== 'https:' && (!local || parsed.protocol !== 'http:')) return false;
  if (parsed.username !== '' || parsed.password !== '' || parsed.search !== '' || parsed.hash !== '') return false;
  const normalized = parsed.origin + parsed.pathname.replace(/\/+$/, '');
  return normalized === value;
}

export const CanonicalEndpointSchema = z
  .string()
  .min(8)
  .max(MAX_ENDPOINT_LENGTH)
  .refine(isValidCanonicalEndpoint, { message: 'invalid_canonical_endpoint' });

export const ScreenDistributionSchema = z
  .strictObject({
    supports_text: z.number().finite().min(0).max(1),
    contradicts_text: z.number().finite().min(0).max(1),
    does_not_address: z.number().finite().min(0).max(1),
    insufficient_context: z.number().finite().min(0).max(1),
  })
  .refine(value => validDistribution(value), { message: 'invalid_distribution' });

export const CalibrationAdjudicationSchema = z.strictObject({
  method: z.literal('blinded_independent_dual_adjudication'),
  hideModelOutputsAndGeneratorProse: z.literal(true),
  tieBreakPolicy: z.literal('recorded_independent_adjudicator_arbitration'),
});

export const CalibrationSplitRuleSchema = z.strictObject({
  strategy: z.literal('family_isolated_train_dev_vs_blind_holdout'),
  groupingKey: z.literal('engagement_and_source_family'),
});

export const CalibrationDevItemSchema = z.strictObject({
  pairId: PairIdSchema,
  familyId: FamilyIdSchema,
  goldLabel: ScreenLabelSchema,
});

const EvaluatedHoldoutItemSchema = z
  .strictObject({
    pairId: PairIdSchema,
    familyId: FamilyIdSchema,
    goldLabel: ScreenLabelSchema,
    status: z.literal('evaluated'),
    predictedLabel: ScreenLabelSchema,
    distribution: ScreenDistributionSchema,
    observedServingModel: CalibrationModelIdSchema,
  })
  .superRefine((item, ctx) => {
    const predictedProb = item.distribution[item.predictedLabel];
    let maxProb = 0;
    for (const label of SCREEN_LABELS) {
      if (item.distribution[label] > maxProb) maxProb = item.distribution[label];
    }
    // Strict maximal choice (ties allowed, matching decisionDistribution.ts).
    if (predictedProb < maxProb) {
      ctx.addIssue({
        code: 'custom',
        message: 'non_maximal_prediction',
        path: ['predictedLabel'],
      });
    }
  });

const NonEvaluatedHoldoutItemSchema = z.strictObject({
  pairId: PairIdSchema,
  familyId: FamilyIdSchema,
  goldLabel: ScreenLabelSchema,
  status: z.enum(['abstained', 'unavailable', 'missed']),
  predictedLabel: z.null(),
  distribution: z.null(),
  reason: z.string().min(1).max(128).optional(),
});

export const CalibrationHoldoutItemSchema = z.discriminatedUnion('status', [
  EvaluatedHoldoutItemSchema,
  NonEvaluatedHoldoutItemSchema,
]);

export const CalibrationDatasetSchema = z
  .strictObject({
    format: z.literal(CALIBRATION_DATASET_FORMAT),
    schemaVersion: z.literal(1),
    corpusName: z.string().min(1).max(128).regex(/^[^\p{Cc}]+$/u),
    task: z.literal(CALIBRATION_TASK),
    rubricVersion: z.literal(SCREEN_RUBRIC.rubricVersion),
    rubricDigest: Sha256Schema,
    endpoint: CanonicalEndpointSchema,
    expectedServingModel: CalibrationModelIdSchema,
    adjudication: CalibrationAdjudicationSchema,
    splitRule: CalibrationSplitRuleSchema,
    devSplit: z.array(CalibrationDevItemSchema).min(1).max(MAX_ITEMS_PER_SPLIT),
    holdoutSplit: z.array(CalibrationHoldoutItemSchema).min(1).max(MAX_ITEMS_PER_SPLIT),
  })
  .superRefine((dataset, ctx) => {
    const devPairs = new Set<string>();
    const devFamilies = new Set<string>();
    dataset.devSplit.forEach((item, index) => {
      if (devPairs.has(item.pairId)) {
        ctx.addIssue({
          code: 'custom',
          message: 'duplicate_pair_id',
          path: ['devSplit', index, 'pairId'],
        });
      }
      devPairs.add(item.pairId);
      devFamilies.add(item.familyId);
    });

    const holdoutPairs = new Set<string>();
    const holdoutFamilies = new Set<string>();
    const leakedFamilies = new Set<string>();
    dataset.holdoutSplit.forEach((item, index) => {
      if (holdoutPairs.has(item.pairId) || devPairs.has(item.pairId)) {
        ctx.addIssue({
          code: 'custom',
          message: 'duplicate_pair_id',
          path: ['holdoutSplit', index, 'pairId'],
        });
      }
      holdoutPairs.add(item.pairId);
      holdoutFamilies.add(item.familyId);
      if (devFamilies.has(item.familyId) && !leakedFamilies.has(item.familyId)) {
        leakedFamilies.add(item.familyId);
        ctx.addIssue({
          code: 'custom',
          message: 'dev_holdout_family_leakage',
          path: ['holdoutSplit', index, 'familyId'],
        });
      }
    });

    if (holdoutFamilies.size > MAX_HOLDOUT_FAMILIES) {
      ctx.addIssue({
        code: 'custom',
        message: 'invalid_dataset',
        path: ['holdoutSplit'],
      });
    }
  });

export type CalibrationDataset = z.output<typeof CalibrationDatasetSchema>;
export type CalibrationDevItem = z.output<typeof CalibrationDevItemSchema>;
export type CalibrationHoldoutItem = z.output<typeof CalibrationHoldoutItemSchema>;

export const CalibrationGateThresholdsSchema = z
  .strictObject({
    holdoutPairsMin: z.number().int().min(200).max(MAX_ITEMS_PER_SPLIT),
    holdoutFamiliesMin: z.number().int().min(12).max(MAX_HOLDOUT_FAMILIES),
    contradictionPairsMin: z.number().int().min(40).max(MAX_ITEMS_PER_SPLIT),
    eceBinCount: z.literal(10),
    eceMax: z.number().finite().gt(0).max(0.05),
    brierStrictlyBelowBaseline: z.literal(true),
    contradictionRecallFloor: z.number().finite().min(0.85).max(1),
    contradictionRecallLowerCi95Floor: z.number().finite().min(0.75).max(1),
    falseSupportCeiling: z.number().finite().min(0).max(0.05),
    falseSupportUpperCi95Ceiling: z.number().finite().min(0).max(0.1),
    confidenceLevel: z.literal(0.95),
  })
  .refine(
    cfg => cfg.contradictionRecallLowerCi95Floor <= cfg.contradictionRecallFloor
      && cfg.falseSupportUpperCi95Ceiling >= cfg.falseSupportCeiling,
    { message: 'invalid_protocol' },
  );

export type CalibrationGateThresholds = z.output<typeof CalibrationGateThresholdsSchema>;

/** Phase 2 gate defaults matching frozen `tests/fixtures/blueprint-benchmark/protocol.json`. */
export const PHASE2_DEFAULT_GATE_THRESHOLDS: DeepReadonly<CalibrationGateThresholds> = deepFreeze({
  holdoutPairsMin: 200,
  holdoutFamiliesMin: 12,
  contradictionPairsMin: 40,
  eceBinCount: 10,
  eceMax: 0.05,
  brierStrictlyBelowBaseline: true as const,
  contradictionRecallFloor: 0.85,
  contradictionRecallLowerCi95Floor: 0.75,
  falseSupportCeiling: 0.05,
  falseSupportUpperCi95Ceiling: 0.1,
  confidenceLevel: 0.95 as const,
});

const BenchmarkProtocolExtractSchema = z.strictObject({
  schemaVersion: z.literal(1),
  frozenAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  baselineCommitSha: z.string().regex(/^[0-9a-f]{40}$/),
  baselineTreeSha: z.string().regex(/^[0-9a-f]{40}$/),
  approvedPlanArtifactSha256: Sha256Schema,
  repoPlanCopyPath: z.literal('docs/superpowers/plans/2026-12-08-blueprint-ai-automation-plan.md'),
  repoPlanCopySha256: Sha256Schema,
  signOffModels: z.array(z.string().min(1)).min(1),
  humanTimingBenchmark: z.strictObject({
    participantTiers: z.tuple([z.literal('novice'), z.literal('experienced')]),
    design: z.literal('counterbalanced_ab_ba_task_pairs'),
    randomizedOrderWithinTier: z.literal(true),
    taskTimeoutSeconds: z.literal(600),
    taskCompletionDefinition: z.string().min(1),
    failedOrAbandonedHandling: z.strictObject({
      retainInDenominator: z.literal(true),
      dropFromEvaluation: z.literal(false),
      abandonedTimePolicy: z.literal('censored_at_timeout_cap_600s_for_median_and_p90'),
      incompleteTrialMedianAndP90Policy: z.literal(
        'retain_all_trials_with_incomplete_and_timeout_coded_as_taskTimeoutSeconds_600s_and_report_completion_rate_separately',
      ),
      undiscoveredConflictPolicy: z.literal('counted_as_task_failure_recall_miss_and_600s_penalty_time'),
    }),
    recordedMetrics: z.array(z.string().min(1)).min(1),
    tasks: z.array(z.strictObject({
      id: z.string().min(1),
      phase: z.enum(['phase_1', 'phase_2', 'phase_3']),
      description: z.string().min(1),
      baselineArmProcedure: z.string().min(1),
      treatmentArmProcedure: z.string().min(1),
      deterministicSuccessArtifact: z.string().min(1),
    })).min(1),
  }),
  calibrationProtocol: z.strictObject({
    splitRule: z.strictObject({
      strategy: z.literal('family_isolated_train_dev_vs_blind_holdout'),
      groupingKey: z.literal('engagement_and_source_family'),
      crossFamilyLeakageAllowed: z.literal(false),
    }),
    adjudication: z.strictObject({
      method: z.literal('blinded_independent_dual_adjudication'),
      hideModelOutputsAndGeneratorProse: z.literal(true),
      tieBreakPolicy: z.literal('recorded_independent_adjudicator_arbitration'),
    }),
    scoringRules: z.strictObject({
      adjudicationRubric: z.literal(
        'Four fixed labels (supports_text, contradicts_text, does_not_address, insufficient_context) matching SCREEN_RUBRIC, adjudicated solely from (claimText, hostSelectedExcerpt, hostContext) with zero model outputs or generator rationale visible.',
      ),
      brierReferencePopulation: z.literal(
        'All eligible pairs in the blind holdout split (evaluated, abstained, unavailable, and missed), scored identically against the frozen dev-split class-frequency prior baseline.',
      ),
      missingPredictionPolicy: z.literal(
        'Assign frozen dev-split class-frequency prior probabilities when computing multiclass Brier on abstained/unavailable/missed pairs, and count all abstained/unavailable/missed gold contradictions as recall misses in end-to-end recall.',
      ),
      eceConfig: z.strictObject({
        binCount: z.literal(10),
        binning: z.literal('equal_width_0_to_1'),
        norm: z.literal('l1_weighted_by_bin_proportion'),
        multiclassAggregation: z.literal('classwise_mean'),
        evaluationPopulation: z.literal('evaluated_holdout_pairs_with_model_probability_distribution'),
        abstainedOrUnavailableHandling: z.literal(
          'excluded_from_ece_bins_and_reported_separately_in_endToEndDenominators_while_penalized_in_brier_and_recall',
        ),
      }),
      falseSupportDefinition: z.strictObject({
        numerator: z.literal('pairs predicted as supports_text whose gold label is not supports_text'),
        denominator: z.literal('all blind holdout pairs whose gold label is not supports_text'),
      }),
      endToEndRecallDefinition: z.strictObject({
        numerator: z.literal('gold contradicts_text pairs predicted as contradicts_text'),
        denominator: z.literal(
          'all gold contradicts_text pairs in the blind holdout split including evaluated, abstained, unavailable, and missed',
        ),
      }),
    }),
    minimumSampleSizes: z.strictObject({
      holdoutPairsMin: z.number().int().min(200).max(MAX_ITEMS_PER_SPLIT),
      holdoutFamiliesMin: z.number().int().min(12).max(MAX_HOLDOUT_FAMILIES),
      contradictionPairsMin: z.number().int().min(40).max(MAX_ITEMS_PER_SPLIT),
      humanTrialParticipantsPerTierMin: z.number().int().min(6),
    }),
    phase1Gate: z.strictObject({
      speedupFormula: z.literal('1 - (treatmentMedian / baselineMedian)'),
      speedupDirection: z.literal('higher_is_faster_must_meet_or_exceed_floor'),
      medianSpeedupFloor: z.literal(0.25),
      medianSpeedupStretch: z.literal(0.4),
      maxAiOffProviderRequests: z.literal(0),
      maxExternalPrivateCanaries: z.literal(0),
      maxCustodyConsentOrDeterministicRegressions: z.literal(0),
    }),
    phase2Gate: z.strictObject({
      notMeasuredVerdict: z.literal('fail'),
      brierStrictlyBelowFrozenBaseline: z.literal(true),
      eceMax: z.number().finite().gt(0).max(0.05),
      contradictionRecallFloor: z.number().finite().min(0.85).max(1),
      contradictionRecallLowerCi95Floor: z.number().finite().min(0.75).max(1),
      falseSupportCeiling: z.number().finite().min(0).max(0.05),
      falseSupportUpperCi95Ceiling: z.number().finite().min(0).max(0.1),
      confidenceBoundDirections: z.strictObject({
        contradictionRecall: z.literal('lower_bound_must_meet_floor'),
        falseSupportRate: z.literal('upper_bound_must_not_exceed_ceiling'),
        brierDeltaVsBaseline: z.literal('upper_bound_must_be_below_zero'),
      }),
      endToEndDenominatorsInclude: z.tuple([
        z.literal('evaluated'),
        z.literal('abstained'),
        z.literal('unavailable'),
        z.literal('missed'),
      ]),
      humanTrial: z.strictObject({
        speedupFormula: z.literal('1 - (treatmentMedian / baselineMedian)'),
        speedupDirection: z.literal('higher_is_faster_must_meet_or_exceed_floor'),
        medianTimeToFirstConflictSpeedupFloor: z.number().finite().min(0.2).max(1),
        conflictRecallMaxDrop: z.literal(0),
        seededWrongSuggestionOverrideFloor: z.number().finite().min(0.9).max(1),
      }),
    }),
    phase3Gates: z.strictObject({
      practiceMistakeClassifier: z.strictObject({
        requiresPerEndpointModelRubricCalibration: z.literal(true),
        requiresUnaidedTransferImprovement: z.literal(true),
        maxSolutionLeakage: z.literal(0),
      }),
      contradictionPairScreening: z.strictObject({
        precisionFloor: z.number().finite().min(0.7).max(1),
        maxConflictRecallLoss: z.literal(0),
        maxReopenedContradictionIncrease: z.literal(0),
      }),
      linkRanking: z.strictObject({
        lexicalMustBeatPhase1Baseline: z.literal(true),
        decisionModelMustBeatLexicalOnBlindedNearMatch: z.literal(true),
        maxWrongLinkIncrease: z.literal(0),
      }),
      localExternalSensitivityTriage: z.strictObject({
        localDestinationAndNonForwardingRequired: z.literal(true),
        plantedSubtleCanaryDetectionFloor: z.number().finite().min(0.9).max(1),
        maxNonLoopbackRequests: z.literal(0),
        maxAutomaticMutations: z.literal(0),
      }),
    }),
  }),
  seededDefectMatrix: z.array(z.strictObject({
    id: z.string().min(1),
    category: z.string().min(1),
    phaseScope: z.array(z.enum(['phase_1', 'phase_2', 'phase_3'])).min(1),
    syntheticOnly: z.literal(true),
    description: z.string().min(1),
    expectedBehavior: z.string().min(1),
    failureCriterion: z.string().min(1),
  })).min(1),
  holdoutBoundary: z.strictObject({
    shippedFixturesSyntheticOnly: z.literal(true),
    realPrivateHoldoutLocation: z.literal('outside_repository_only'),
  }),
});

/** Extract and verify every frozen Phase 2 invariant and gate threshold from a benchmark `protocol.json` document. */
export function extractGateThresholdsFromProtocol(rawProtocol: unknown): DeepReadonly<CalibrationGateThresholds> {
  const snapshot = copyPlainOrThrow(rawProtocol, 'invalid_protocol');
  const parsed = BenchmarkProtocolExtractSchema.safeParse(snapshot);
  if (!parsed.success) {
    throw new CalibrationValidationError('invalid_protocol', formatZodIssue(parsed.error.issues[0]));
  }
  const { minimumSampleSizes, scoringRules, phase2Gate } = parsed.data.calibrationProtocol;
  const validated = CalibrationGateThresholdsSchema.safeParse({
    holdoutPairsMin: minimumSampleSizes.holdoutPairsMin,
    holdoutFamiliesMin: minimumSampleSizes.holdoutFamiliesMin,
    contradictionPairsMin: minimumSampleSizes.contradictionPairsMin,
    eceBinCount: scoringRules.eceConfig.binCount,
    eceMax: phase2Gate.eceMax,
    brierStrictlyBelowBaseline: phase2Gate.brierStrictlyBelowFrozenBaseline,
    contradictionRecallFloor: phase2Gate.contradictionRecallFloor,
    contradictionRecallLowerCi95Floor: phase2Gate.contradictionRecallLowerCi95Floor,
    falseSupportCeiling: phase2Gate.falseSupportCeiling,
    falseSupportUpperCi95Ceiling: phase2Gate.falseSupportUpperCi95Ceiling,
    confidenceLevel: 0.95 as const,
  });
  if (!validated.success) {
    throw new CalibrationValidationError('invalid_protocol', formatZodIssue(validated.error.issues[0]));
  }
  return deepFreeze(validated.data);
}

export const CalibrationGateFailureReasonSchema = z.enum(CALIBRATION_GATE_FAILURE_REASONS);

export const MeasuredCalibrationRecordSchema = z
  .strictObject({
    format: z.literal(MEASURED_CALIBRATION_RECORD_FORMAT),
    schemaVersion: z.literal(1),
    qualityEvidence: z.literal(MEASURED_CALIBRATION_QUALITY_EVIDENCE),
    verdict: z.enum(['pass', 'fail']),
    gateFailures: z.array(CalibrationGateFailureReasonSchema),
    datasetDigest: Sha256Schema,
    protocolDigest: Sha256Schema,
    reportDigest: Sha256Schema,
    endpoint: CanonicalEndpointSchema,
    expectedServingModel: CalibrationModelIdSchema,
    task: z.literal(CALIBRATION_TASK),
    rubricVersion: z.literal(SCREEN_RUBRIC.rubricVersion),
    rubricDigest: Sha256Schema,
    summary: z.strictObject({
      holdoutPairs: z.number().int().min(1),
      holdoutFamilies: z.number().int().min(1),
      evaluatedPairs: z.number().int().min(0),
      nonEvaluatedPairs: z.number().int().min(0),
      brierScore: z.number().finite().min(0).max(2),
      baselineBrierScore: z.number().finite().min(0).max(2),
      brierDelta: z.number().finite().min(-2).max(2),
      brierDeltaCi95Upper: z.number().finite().min(-2).max(2).nullable(),
      ece: z.number().finite().min(0).max(1).nullable(),
      contradictionRecall: z.number().finite().min(0).max(1).nullable(),
      contradictionRecallCi95Lower: z.number().finite().min(0).max(1).nullable(),
      falseSupportRate: z.number().finite().min(0).max(1).nullable(),
      falseSupportRateCi95Upper: z.number().finite().min(0).max(1).nullable(),
    }),
    trustNote: z.literal(CALIBRATION_TRUST_NOTE),
  })
  .refine(
    record => (record.verdict === 'pass') === (record.gateFailures.length === 0),
    { message: 'verdict_gate_failure_mismatch' },
  );

export type MeasuredCalibrationRecord = z.output<typeof MeasuredCalibrationRecordSchema>;

export interface ReliabilityBin {
  readonly binIndex: number;
  readonly lowerBound: number;
  readonly upperBound: number;
  readonly count: number;
  readonly meanConfidence: number | null;
  readonly empiricalAccuracy: number | null;
  readonly calibrationGap: number;
}

export interface ClasswiseReliability {
  readonly label: ScreenLabel;
  readonly ece: number | null;
  readonly bins: readonly ReliabilityBin[];
}

export interface BootstrapConfidenceInterval {
  readonly lower: number | null;
  readonly upper: number | null;
  readonly definedReplicates: number;
}

export interface SelectiveCoveragePoint {
  readonly threshold: number;
  readonly acceptedCount: number;
  readonly coverageOfEvaluated: number;
  readonly coverageOfHoldout: number;
  readonly errorCount: number;
  readonly selectiveErrorRate: number | null;
  readonly contradictionRecallAtThreshold: number | null;
  readonly falseSupportRateAtThreshold: number | null;
}

export interface EndToEndDenominators {
  readonly total: number;
  readonly evaluated: number;
  readonly abstained: number;
  readonly unavailable: number;
  readonly missed: number;
  readonly evaluatedRate: number;
  readonly nonEvaluatedCount: number;
  readonly nonEvaluatedRate: number;
  readonly holdoutFamilies: number;
  readonly familiesWithContradictions: number;
  readonly familiesWithNonSupport: number;
  readonly devPairs: number;
  readonly devFamilies: number;
  readonly goldContradictionsTotal: number;
  readonly goldContradictionsEvaluated: number;
  readonly goldContradictionsAbstained: number;
  readonly goldContradictionsUnavailable: number;
  readonly goldContradictionsMissed: number;
}

export interface RateMetric {
  readonly numerator: number;
  readonly denominator: number;
  readonly rate: number | null;
}

export interface CalibrationReport {
  readonly format: typeof CALIBRATION_REPORT_FORMAT;
  readonly schemaVersion: 1;
  readonly qualityEvidence: typeof MEASURED_CALIBRATION_QUALITY_EVIDENCE;
  readonly corpusName: string;
  readonly binding: {
    readonly datasetDigest: string;
    readonly protocolDigest: string;
    readonly endpoint: string;
    readonly expectedServingModel: string;
    readonly task: typeof CALIBRATION_TASK;
    readonly rubricVersion: typeof SCREEN_RUBRIC.rubricVersion;
    readonly rubricDigest: string;
  };
  /** Aggregate serving-model audit only; exact raw drifted model strings remain strictly inside the isolated dataset. */
  readonly servingModelAudit: {
    readonly expectedServingModel: string;
    readonly allEvaluatedMatchExpected: boolean;
    readonly mismatchCount: number;
    readonly distinctObservedCount: number;
  };
  readonly baselinePrior: Readonly<Record<ScreenLabel, number>>;
  readonly brier: {
    readonly model: number;
    readonly baseline: number;
    readonly delta: number;
    readonly skillScore: number | null;
  };
  readonly ece: {
    readonly binCount: number;
    readonly classwiseMean: number | null;
    readonly evaluatedCount: number;
    readonly classwise: readonly ClasswiseReliability[];
  };
  readonly contradictionRecall: RateMetric;
  readonly falseSupportRate: RateMetric;
  readonly endToEndDenominators: EndToEndDenominators;
  readonly selectiveErrorVsCoverage: {
    readonly aurc: number | null;
    readonly points: readonly SelectiveCoveragePoint[];
  };
  readonly bootstrap: {
    readonly method: 'family_cluster_percentile';
    readonly confidenceLevel: 0.95;
    readonly replicates: number;
    readonly familyCount: number;
    readonly seed: string;
    readonly brierScore: BootstrapConfidenceInterval;
    readonly brierDelta: BootstrapConfidenceInterval;
    readonly ece: BootstrapConfidenceInterval;
    readonly contradictionRecall: BootstrapConfidenceInterval;
    readonly falseSupportRate: BootstrapConfidenceInterval;
  };
  readonly gates: {
    readonly thresholds: CalibrationGateThresholds;
    readonly verdict: 'pass' | 'fail';
    readonly failures: readonly CalibrationGateFailureReason[];
  };
  readonly trustNote: typeof CALIBRATION_TRUST_NOTE;
}

/**
 * Protocol binding is atomic: supply raw `protocolBytes` (deriving both
 * thresholds and `protocolDigest = sha256(protocolBytes)`), OR supply custom
 * `thresholds` (deriving `protocolDigest = contentDigest(thresholds)`), OR omit
 * both to use `PHASE2_DEFAULT_GATE_THRESHOLDS`. Supplying both `protocolBytes`
 * and `thresholds`, or an independent `protocolDigest`, is refused.
 */
export interface ScoreCalibrationOptions {
  readonly protocolBytes?: Uint8Array | string;
  readonly thresholds?: CalibrationGateThresholds;
  readonly bootstrapReplicates?: number;
  readonly bootstrapSeed?: string;
}

export interface ScoreCalibrationResult {
  readonly report: DeepReadonly<CalibrationReport>;
  readonly reportDigest: string;
  readonly record: DeepReadonly<MeasuredCalibrationRecord>;
}

function formatZodIssue(issue: z.core.$ZodIssue | undefined): string {
  if (!issue) return 'schema validation error';
  const path = issue.path.map(String).join('.');
  return path === '' ? issue.message : `${path}: ${issue.message}`;
}

function copyPlainOrThrow(value: unknown, code: CalibrationValidationErrorCode): unknown {
  try {
    return canonicalCopy(value);
  } catch (error) {
    if (error instanceof CanonicalJsonError) {
      throw new CalibrationValidationError(code, error.code);
    }
    throw error;
  }
}

/** Validate a calibration dataset strictly, rejecting schema errors, duplicate pairIds, and dev/holdout family leakage. */
export function parseCalibrationDataset(input: unknown): CalibrationDataset {
  const snapshot = copyPlainOrThrow(input, 'invalid_dataset');
  const parsed = CalibrationDatasetSchema.safeParse(snapshot);
  if (parsed.success) return parsed.data;
  const leakageIssue = parsed.error.issues.find(issue => issue.code === 'custom' && issue.message === 'dev_holdout_family_leakage');
  if (leakageIssue) {
    throw new CalibrationValidationError('dev_holdout_family_leakage', formatZodIssue(leakageIssue));
  }
  const first = parsed.error.issues[0];
  const code: CalibrationValidationErrorCode =
    first && first.code === 'custom' && VALIDATION_ERROR_CODES.has(first.message)
      ? (first.message as CalibrationValidationErrorCode)
      : 'invalid_dataset';
  throw new CalibrationValidationError(code, formatZodIssue(first));
}

function resolveProtocolAndThresholds(options: ScoreCalibrationOptions): {
  thresholds: CalibrationGateThresholds;
  protocolDigest: string;
} {
  if ('protocolDigest' in options && (options as Record<string, unknown>).protocolDigest !== undefined) {
    throw new CalibrationValidationError(
      'invalid_protocol',
      'protocolDigest cannot be supplied independently; pass protocolBytes so thresholds and digest bind atomically',
    );
  }
  if (options.protocolBytes !== undefined && options.thresholds !== undefined) {
    throw new CalibrationValidationError(
      'invalid_protocol',
      'cannot supply both protocolBytes and custom thresholds',
    );
  }
  if (options.protocolBytes !== undefined) {
    const rawBytes = typeof options.protocolBytes === 'string'
      ? Buffer.from(options.protocolBytes, 'utf8')
      : Buffer.from(options.protocolBytes);
    const protocolDigest = createHash('sha256').update(rawBytes).digest('hex');
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawBytes.toString('utf8'));
    } catch {
      throw new CalibrationValidationError('invalid_protocol', 'protocolBytes is not valid JSON');
    }
    const thresholds = extractGateThresholdsFromProtocol(parsedJson);
    return { thresholds: { ...thresholds }, protocolDigest };
  }
  const rawThresholds = options.thresholds ?? PHASE2_DEFAULT_GATE_THRESHOLDS;
  const parsedThresholds = CalibrationGateThresholdsSchema.safeParse(copyPlainOrThrow(rawThresholds, 'invalid_protocol'));
  if (!parsedThresholds.success) {
    throw new CalibrationValidationError('invalid_protocol', formatZodIssue(parsedThresholds.error.issues[0]));
  }
  return {
    thresholds: parsedThresholds.data,
    protocolDigest: contentDigest(parsedThresholds.data),
  };
}

function normalizeDistribution(dist: Readonly<Record<ScreenLabel, number>>): Record<ScreenLabel, number> {
  const sum = dist.supports_text + dist.contradicts_text + dist.does_not_address + dist.insufficient_context;
  if (!(sum > 0)) {
    throw new CalibrationValidationError('invalid_distribution', 'distribution sum must be positive');
  }
  // Preserve already-normalized distributions without dividing by IEEE-754 sum
  // drift (e.g. 1.0000000000000002), which would shift exact bin edges like 0.10 -> 0.09999999999999998.
  if (Math.abs(sum - 1) <= NUMERICAL_EPSILON) {
    return {
      supports_text: dist.supports_text,
      contradicts_text: dist.contradicts_text,
      does_not_address: dist.does_not_address,
      insufficient_context: dist.insufficient_context,
    };
  }
  return {
    supports_text: dist.supports_text / sum,
    contradicts_text: dist.contradicts_text / sum,
    does_not_address: dist.does_not_address / sum,
    insufficient_context: dist.insufficient_context / sum,
  };
}

function computeBaselinePrior(devSplit: readonly CalibrationDevItem[]): Record<ScreenLabel, number> {
  const counts: Record<ScreenLabel, number> = {
    supports_text: 0,
    contradicts_text: 0,
    does_not_address: 0,
    insufficient_context: 0,
  };
  for (const item of devSplit) {
    counts[item.goldLabel] += 1;
  }
  const total = devSplit.length;
  return {
    supports_text: counts.supports_text / total,
    contradicts_text: counts.contradicts_text / total,
    does_not_address: counts.does_not_address / total,
    insufficient_context: counts.insufficient_context / total,
  };
}

function multiclassBrierForItem(distribution: Readonly<Record<ScreenLabel, number>>, goldLabel: ScreenLabel): number {
  let sum = 0;
  for (const label of SCREEN_LABELS) {
    const target = label === goldLabel ? 1 : 0;
    const diff = distribution[label] - target;
    sum += diff * diff;
  }
  return Math.min(2, Math.max(0, sum));
}

function eceBinIndex(probability: number, binCount: number): number {
  let idx = Math.floor(probability * binCount);
  if (idx < 0) idx = 0;
  else if (idx >= binCount) idx = binCount - 1;
  // Reconcile against the exact reported bin boundaries [idx/B, (idx+1)/B) so
  // IEEE-754 values like 0.8999999999999999 (where p * 10 === 9) stay in bin 8.
  while (idx > 0 && probability < idx / binCount) idx -= 1;
  while (idx < binCount - 1 && probability >= (idx + 1) / binCount) idx += 1;
  return idx;
}

interface KahanAccumulator {
  sum: number;
  comp: number;
}

function kahanAdd(acc: KahanAccumulator, value: number): void {
  const y = value - acc.comp;
  const t = acc.sum + y;
  acc.comp = (t - acc.sum) - y;
  acc.sum = t;
}

interface BinAccumulator {
  count: number;
  probSum: number;
  probComp: number;
  labelSum: number;
}

function addToBin(bin: BinAccumulator, prob: number, indicator: number): void {
  bin.count += 1;
  const y = prob - bin.probComp;
  const t = bin.probSum + y;
  bin.probComp = (t - bin.probSum) - y;
  bin.probSum = t;
  bin.labelSum += indicator;
}

function emptyClassBins(binCount: number): Record<ScreenLabel, BinAccumulator[]> {
  const make = (): BinAccumulator[] =>
    Array.from({ length: binCount }, () => ({ count: 0, probSum: 0, probComp: 0, labelSum: 0 }));
  return {
    supports_text: make(),
    contradicts_text: make(),
    does_not_address: make(),
    insufficient_context: make(),
  };
}

function computeClasswiseEceFromAccumulators(
  binsByClass: Record<ScreenLabel, readonly BinAccumulator[]>,
  evaluatedCount: number,
  binCount: number,
): { classwiseMean: number | null; classwise: ClasswiseReliability[] } {
  const classwise: ClasswiseReliability[] = [];
  const classEceAcc: KahanAccumulator = { sum: 0, comp: 0 };
  for (const label of SCREEN_LABELS) {
    const accs = binsByClass[label];
    const bins: ReliabilityBin[] = [];
    const eceAcc: KahanAccumulator = { sum: 0, comp: 0 };
    for (let binIndex = 0; binIndex < binCount; binIndex += 1) {
      const acc = accs[binIndex];
      const lowerBound = binIndex / binCount;
      const upperBound = (binIndex + 1) / binCount;
      if (acc.count === 0) {
        bins.push({
          binIndex,
          lowerBound,
          upperBound,
          count: 0,
          meanConfidence: null,
          empiricalAccuracy: null,
          calibrationGap: 0,
        });
      } else {
        const meanConfidence = acc.probSum / acc.count;
        const empiricalAccuracy = acc.labelSum / acc.count;
        const calibrationGap = Math.abs(meanConfidence - empiricalAccuracy);
        if (evaluatedCount > 0) {
          kahanAdd(eceAcc, (acc.count / evaluatedCount) * calibrationGap);
        }
        bins.push({
          binIndex,
          lowerBound,
          upperBound,
          count: acc.count,
          meanConfidence,
          empiricalAccuracy,
          calibrationGap,
        });
      }
    }
    const classEce = evaluatedCount > 0 ? Math.min(1, Math.max(0, eceAcc.sum)) : null;
    if (classEce !== null) kahanAdd(classEceAcc, classEce);
    classwise.push({ label, ece: classEce, bins });
  }
  return {
    classwiseMean: evaluatedCount > 0 ? Math.min(1, Math.max(0, classEceAcc.sum / SCREEN_LABELS.length)) : null,
    classwise,
  };
}

interface NormalizedEvaluatedItem {
  readonly goldLabel: ScreenLabel;
  readonly predictedLabel: ScreenLabel;
  readonly distribution: Record<ScreenLabel, number>;
}

function computeSelectiveCoverage(
  evaluated: readonly NormalizedEvaluatedItem[],
  totalHoldout: number,
  goldContradictionsTotal: number,
  nonSupportTotal: number,
): { aurc: number | null; points: SelectiveCoveragePoint[] } {
  const totalEvaluated = evaluated.length;

  const points: SelectiveCoveragePoint[] = SELECTIVE_COVERAGE_THRESHOLDS.map(threshold => {
    let acceptedCount = 0;
    let errorCount = 0;
    let matchedContradictions = 0;
    let falseSupports = 0;
    for (const item of evaluated) {
      const confidence = item.distribution[item.predictedLabel];
      if (confidence + NUMERICAL_EPSILON < threshold) continue;
      acceptedCount += 1;
      if (item.predictedLabel !== item.goldLabel) errorCount += 1;
      if (item.goldLabel === 'contradicts_text' && item.predictedLabel === 'contradicts_text') {
        matchedContradictions += 1;
      }
      if (item.goldLabel !== 'supports_text' && item.predictedLabel === 'supports_text') {
        falseSupports += 1;
      }
    }
    return {
      threshold,
      acceptedCount,
      coverageOfEvaluated: totalEvaluated > 0 ? acceptedCount / totalEvaluated : 0,
      coverageOfHoldout: totalHoldout > 0 ? acceptedCount / totalHoldout : 0,
      errorCount,
      selectiveErrorRate: acceptedCount > 0 ? errorCount / acceptedCount : null,
      contradictionRecallAtThreshold: goldContradictionsTotal > 0 ? matchedContradictions / goldContradictionsTotal : null,
      falseSupportRateAtThreshold: nonSupportTotal > 0 ? falseSupports / nonSupportTotal : null,
    };
  });

  if (totalEvaluated === 0) {
    return { aurc: null, points };
  }

  // Group tied confidence values so AURC is strictly invariant to input item order.
  const byConfidence = new Map<number, { count: number; errors: number }>();
  for (const item of evaluated) {
    const confidence = item.distribution[item.predictedLabel];
    const bucket = byConfidence.get(confidence);
    const isError = item.predictedLabel !== item.goldLabel ? 1 : 0;
    if (bucket) {
      bucket.count += 1;
      bucket.errors += isError;
    } else {
      byConfidence.set(confidence, { count: 1, errors: isError });
    }
  }
  const levels = [...byConfidence.entries()].sort((a, b) => b[0] - a[0]);
  let cumCount = 0;
  let cumErrors = 0;
  const aurcAcc: KahanAccumulator = { sum: 0, comp: 0 };
  for (const [, group] of levels) {
    const prevCoverage = cumCount / totalEvaluated;
    cumCount += group.count;
    cumErrors += group.errors;
    const coverage = cumCount / totalEvaluated;
    const risk = cumErrors / cumCount;
    kahanAdd(aurcAcc, (coverage - prevCoverage) * risk);
  }

  return { aurc: Math.min(1, Math.max(0, aurcAcc.sum)), points };
}

/** Deterministic Xoshiro128++ PRNG seeded from SHA-256 bytes (never uses Math.random). */
function createDeterministicRng(seedMaterial: string): () => number {
  const hash = createHash('sha256').update(seedMaterial, 'utf8').digest();
  let s0 = hash.readUInt32LE(0);
  let s1 = hash.readUInt32LE(4);
  let s2 = hash.readUInt32LE(8);
  let s3 = hash.readUInt32LE(12);
  if ((s0 | s1 | s2 | s3) === 0) {
    s0 = 0x9e3779b9;
  }
  const rotl = (x: number, k: number): number => ((x << k) | (x >>> (32 - k))) >>> 0;
  return (): number => {
    const result = (rotl((s0 + s3) >>> 0, 7) + s0) >>> 0;
    const t = (s1 << 9) >>> 0;
    s2 = (s2 ^ s0) >>> 0;
    s3 = (s3 ^ s1) >>> 0;
    s1 = (s1 ^ s2) >>> 0;
    s0 = (s0 ^ s3) >>> 0;
    s2 = (s2 ^ t) >>> 0;
    s3 = rotl(s3, 11);
    return result;
  };
}

function nextIndex(nextUint32: () => number, bound: number): number {
  const limit = Math.floor(0x1_0000_0000 / bound) * bound;
  let value = nextUint32();
  while (value >= limit) {
    value = nextUint32();
  }
  return value % bound;
}

function quantileSorted(sorted: readonly number[], q: number): number {
  const n = sorted.length;
  if (n === 1) return sorted[0];
  const pos = q * (n - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (pos - lo) * (sorted[hi] - sorted[lo]);
}

function percentileCi95(samples: readonly number[]): BootstrapConfidenceInterval {
  if (samples.length === 0) {
    return { lower: null, upper: null, definedReplicates: 0 };
  }
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    lower: quantileSorted(sorted, 0.025),
    upper: quantileSorted(sorted, 0.975),
    definedReplicates: sorted.length,
  };
}

interface SparseBinEntry {
  readonly slot: number;
  count: number;
  probSum: number;
  probComp: number;
  labelSum: number;
}

interface FamilySufficientStats {
  readonly familyId: string;
  total: number;
  evaluated: number;
  brierAcc: KahanAccumulator;
  baselineBrierAcc: KahanAccumulator;
  contradictionsDen: number;
  contradictionsNum: number;
  nonSupportDen: number;
  falseSupportNum: number;
  readonly sparseBins: Map<number, SparseBinEntry>;
}

interface CompactFamilyStats {
  readonly total: number;
  readonly evaluated: number;
  readonly brierSum: number;
  readonly baselineBrierSum: number;
  readonly contradictionsDen: number;
  readonly contradictionsNum: number;
  readonly nonSupportDen: number;
  readonly falseSupportNum: number;
  readonly bins: readonly { readonly slot: number; readonly count: number; readonly probSum: number; readonly labelSum: number }[];
}

function computeFamilyBootstrap(
  families: readonly CompactFamilyStats[],
  binCount: number,
  replicates: number,
  seedMaterial: string,
): {
  brierScore: BootstrapConfidenceInterval;
  brierDelta: BootstrapConfidenceInterval;
  ece: BootstrapConfidenceInterval;
  contradictionRecall: BootstrapConfidenceInterval;
  falseSupportRate: BootstrapConfidenceInterval;
} {
  const familyCount = families.length;
  const nextUint32 = createDeterministicRng(seedMaterial);
  const totalSlots = SCREEN_LABELS.length * binCount;
  const pooledCount = new Int32Array(totalSlots);
  const pooledProb = new Float64Array(totalSlots);
  const pooledLabel = new Int32Array(totalSlots);
  const touchedSlots = new Int32Array(totalSlots);

  const brierSamples: number[] = [];
  const brierDeltaSamples: number[] = [];
  const eceSamples: number[] = [];
  const recallSamples: number[] = [];
  const falseSupportSamples: number[] = [];

  for (let rep = 0; rep < replicates; rep += 1) {
    let total = 0;
    let evaluated = 0;
    const brierAcc: KahanAccumulator = { sum: 0, comp: 0 };
    const baselineBrierAcc: KahanAccumulator = { sum: 0, comp: 0 };
    let contradictionsDen = 0;
    let contradictionsNum = 0;
    let nonSupportDen = 0;
    let falseSupportNum = 0;
    let touchedLen = 0;

    for (let draw = 0; draw < familyCount; draw += 1) {
      const fam = families[nextIndex(nextUint32, familyCount)];
      total += fam.total;
      evaluated += fam.evaluated;
      kahanAdd(brierAcc, fam.brierSum);
      kahanAdd(baselineBrierAcc, fam.baselineBrierSum);
      contradictionsDen += fam.contradictionsDen;
      contradictionsNum += fam.contradictionsNum;
      nonSupportDen += fam.nonSupportDen;
      falseSupportNum += fam.falseSupportNum;
      for (const bin of fam.bins) {
        if (pooledCount[bin.slot] === 0) {
          touchedSlots[touchedLen] = bin.slot;
          touchedLen += 1;
        }
        pooledCount[bin.slot] += bin.count;
        pooledProb[bin.slot] += bin.probSum;
        pooledLabel[bin.slot] += bin.labelSum;
      }
    }

    if (total > 0) {
      const brier = Math.min(2, Math.max(0, brierAcc.sum / total));
      const baselineBrier = Math.min(2, Math.max(0, baselineBrierAcc.sum / total));
      brierSamples.push(brier);
      brierDeltaSamples.push(brier - baselineBrier);
    }
    if (evaluated > 0) {
      const eceAcc: KahanAccumulator = { sum: 0, comp: 0 };
      for (let i = 0; i < touchedLen; i += 1) {
        const slot = touchedSlots[i];
        const cnt = pooledCount[slot];
        const meanConf = pooledProb[slot] / cnt;
        const empAcc = pooledLabel[slot] / cnt;
        kahanAdd(eceAcc, (cnt / evaluated) * Math.abs(meanConf - empAcc));
        pooledCount[slot] = 0;
        pooledProb[slot] = 0;
        pooledLabel[slot] = 0;
      }
      eceSamples.push(Math.min(1, Math.max(0, eceAcc.sum / SCREEN_LABELS.length)));
    } else {
      for (let i = 0; i < touchedLen; i += 1) {
        const slot = touchedSlots[i];
        pooledCount[slot] = 0;
        pooledProb[slot] = 0;
        pooledLabel[slot] = 0;
      }
    }
    if (contradictionsDen > 0) {
      recallSamples.push(contradictionsNum / contradictionsDen);
    }
    if (nonSupportDen > 0) {
      falseSupportSamples.push(falseSupportNum / nonSupportDen);
    }
  }

  return {
    brierScore: percentileCi95(brierSamples),
    brierDelta: percentileCi95(brierDeltaSamples),
    ece: percentileCi95(eceSamples),
    contradictionRecall: percentileCi95(recallSamples),
    falseSupportRate: percentileCi95(falseSupportSamples),
  };
}

/**
 * Strictly network-free offline measured calibration scorer.
 *
 * Rejects malformed datasets, duplicate pairIds, and dev/holdout family leakage
 * via `CalibrationValidationError`. Evaluates all Phase 2 calibration metrics
 * and gates, emitting a deeply frozen `CalibrationReport` and bound
 * `MeasuredCalibrationRecord` (`verdict: 'pass' | 'fail'`).
 */
export function scoreCalibrationDataset(
  datasetInput: unknown,
  options: ScoreCalibrationOptions = {},
): ScoreCalibrationResult {
  const dataset = parseCalibrationDataset(datasetInput);
  const { thresholds, protocolDigest } = resolveProtocolAndThresholds(options);

  const bootstrapReplicates = options.bootstrapReplicates ?? DEFAULT_BOOTSTRAP_REPLICATES;
  if (
    !Number.isSafeInteger(bootstrapReplicates)
    || bootstrapReplicates < MIN_BOOTSTRAP_REPLICATES
    || bootstrapReplicates > MAX_BOOTSTRAP_REPLICATES
  ) {
    throw new CalibrationValidationError(
      'invalid_input',
      `bootstrapReplicates must be an integer in [${MIN_BOOTSTRAP_REPLICATES}, ${MAX_BOOTSTRAP_REPLICATES}]`,
    );
  }
  const bootstrapSeed = options.bootstrapSeed ?? DEFAULT_BOOTSTRAP_SEED;
  if (typeof bootstrapSeed !== 'string' || bootstrapSeed.length < 1 || bootstrapSeed.length > 256) {
    throw new CalibrationValidationError('invalid_input', 'bootstrapSeed must be a non-empty string up to 256 chars');
  }

  const datasetDigest = contentDigest(dataset);
  const baselinePrior = computeBaselinePrior(dataset.devSplit);
  const devFamilies = new Set(dataset.devSplit.map(item => item.familyId));

  const binCount = thresholds.eceBinCount;
  const totalBins = emptyClassBins(binCount);
  const familyMap = new Map<string, FamilySufficientStats>();
  const observedServingModels = new Set<string>();
  const normalizedEvaluated: NormalizedEvaluatedItem[] = [];

  let evaluatedCount = 0;
  let abstainedCount = 0;
  let unavailableCount = 0;
  let missedCount = 0;
  let goldContradictionsTotal = 0;
  let goldContradictionsEvaluated = 0;
  let goldContradictionsAbstained = 0;
  let goldContradictionsUnavailable = 0;
  let goldContradictionsMissed = 0;
  let contradictionRecallNum = 0;
  let nonSupportTotal = 0;
  let falseSupportNum = 0;
  const modelBrierAcc: KahanAccumulator = { sum: 0, comp: 0 };
  const baselineBrierAcc: KahanAccumulator = { sum: 0, comp: 0 };
  let servingModelMismatchCount = 0;

  for (const item of dataset.holdoutSplit) {
    let fam = familyMap.get(item.familyId);
    if (!fam) {
      fam = {
        familyId: item.familyId,
        total: 0,
        evaluated: 0,
        brierAcc: { sum: 0, comp: 0 },
        baselineBrierAcc: { sum: 0, comp: 0 },
        contradictionsDen: 0,
        contradictionsNum: 0,
        nonSupportDen: 0,
        falseSupportNum: 0,
        sparseBins: new Map(),
      };
      familyMap.set(item.familyId, fam);
    }

    fam.total += 1;
    const baselineItemBrier = multiclassBrierForItem(baselinePrior, item.goldLabel);
    kahanAdd(baselineBrierAcc, baselineItemBrier);
    kahanAdd(fam.baselineBrierAcc, baselineItemBrier);

    if (item.goldLabel === 'contradicts_text') {
      goldContradictionsTotal += 1;
      fam.contradictionsDen += 1;
    }
    if (item.goldLabel !== 'supports_text') {
      nonSupportTotal += 1;
      fam.nonSupportDen += 1;
    }

    if (item.status === 'evaluated') {
      evaluatedCount += 1;
      fam.evaluated += 1;
      observedServingModels.add(item.observedServingModel);
      if (item.observedServingModel !== dataset.expectedServingModel) {
        servingModelMismatchCount += 1;
      }

      const normDist = normalizeDistribution(item.distribution);
      normalizedEvaluated.push({
        goldLabel: item.goldLabel,
        predictedLabel: item.predictedLabel,
        distribution: normDist,
      });

      const modelItemBrier = multiclassBrierForItem(normDist, item.goldLabel);
      kahanAdd(modelBrierAcc, modelItemBrier);
      kahanAdd(fam.brierAcc, modelItemBrier);

      for (let labelIdx = 0; labelIdx < SCREEN_LABELS.length; labelIdx += 1) {
        const label = SCREEN_LABELS[labelIdx];
        const prob = normDist[label];
        const binIdx = eceBinIndex(prob, binCount);
        const indicator = item.goldLabel === label ? 1 : 0;

        addToBin(totalBins[label][binIdx], prob, indicator);

        const slot = labelIdx * binCount + binIdx;
        const existing = fam.sparseBins.get(slot);
        if (existing) {
          addToBin(existing, prob, indicator);
        } else {
          fam.sparseBins.set(slot, { slot, count: 1, probSum: prob, probComp: 0, labelSum: indicator });
        }
      }

      if (item.goldLabel === 'contradicts_text') {
        goldContradictionsEvaluated += 1;
        if (item.predictedLabel === 'contradicts_text') {
          contradictionRecallNum += 1;
          fam.contradictionsNum += 1;
        }
      }
      if (item.goldLabel !== 'supports_text' && item.predictedLabel === 'supports_text') {
        falseSupportNum += 1;
        fam.falseSupportNum += 1;
      }
    } else {
      // Per frozen protocol: assign frozen dev-split class-frequency prior to
      // abstained/unavailable/missed pairs in multiclass Brier, and count all
      // non-evaluated gold contradictions as recall misses.
      kahanAdd(modelBrierAcc, baselineItemBrier);
      kahanAdd(fam.brierAcc, baselineItemBrier);

      if (item.status === 'abstained') {
        abstainedCount += 1;
        if (item.goldLabel === 'contradicts_text') goldContradictionsAbstained += 1;
      } else if (item.status === 'unavailable') {
        unavailableCount += 1;
        if (item.goldLabel === 'contradicts_text') goldContradictionsUnavailable += 1;
      } else {
        missedCount += 1;
        if (item.goldLabel === 'contradicts_text') goldContradictionsMissed += 1;
      }
    }
  }

  const sortedFamiliesRaw = [...familyMap.values()].sort((a, b) =>
    a.familyId < b.familyId ? -1 : a.familyId > b.familyId ? 1 : 0,
  );
  if (sortedFamiliesRaw.length * bootstrapReplicates > MAX_BOOTSTRAP_FAMILY_DRAWS) {
    throw new CalibrationValidationError(
      'invalid_input',
      `bootstrap work (families=${sortedFamiliesRaw.length} * replicates=${bootstrapReplicates}) exceeds ${MAX_BOOTSTRAP_FAMILY_DRAWS}`,
    );
  }

  let familiesWithContradictions = 0;
  let familiesWithNonSupport = 0;
  const compactFamilies: CompactFamilyStats[] = sortedFamiliesRaw.map(fam => {
    if (fam.contradictionsDen > 0) familiesWithContradictions += 1;
    if (fam.nonSupportDen > 0) familiesWithNonSupport += 1;
    return {
      total: fam.total,
      evaluated: fam.evaluated,
      brierSum: fam.brierAcc.sum,
      baselineBrierSum: fam.baselineBrierAcc.sum,
      contradictionsDen: fam.contradictionsDen,
      contradictionsNum: fam.contradictionsNum,
      nonSupportDen: fam.nonSupportDen,
      falseSupportNum: fam.falseSupportNum,
      bins: [...fam.sparseBins.values()].map(b => ({
        slot: b.slot,
        count: b.count,
        probSum: b.probSum,
        labelSum: b.labelSum,
      })),
    };
  });

  const totalHoldout = dataset.holdoutSplit.length;
  const nonEvaluatedCount = abstainedCount + unavailableCount + missedCount;
  const modelBrier = Math.min(2, Math.max(0, modelBrierAcc.sum / totalHoldout));
  const baselineBrier = Math.min(2, Math.max(0, baselineBrierAcc.sum / totalHoldout));
  const brierDelta = modelBrier - baselineBrier;
  const skillScore = baselineBrier > 0 ? 1 - modelBrier / baselineBrier : null;

  const { classwiseMean: eceMean, classwise } = computeClasswiseEceFromAccumulators(
    totalBins,
    evaluatedCount,
    binCount,
  );

  const contradictionRecall: RateMetric = {
    numerator: contradictionRecallNum,
    denominator: goldContradictionsTotal,
    rate: goldContradictionsTotal > 0 ? contradictionRecallNum / goldContradictionsTotal : null,
  };
  const falseSupportRate: RateMetric = {
    numerator: falseSupportNum,
    denominator: nonSupportTotal,
    rate: nonSupportTotal > 0 ? falseSupportNum / nonSupportTotal : null,
  };

  const selectiveErrorVsCoverage = computeSelectiveCoverage(
    normalizedEvaluated,
    totalHoldout,
    goldContradictionsTotal,
    nonSupportTotal,
  );

  const bootstrapSeedMaterial = `${datasetDigest}:${protocolDigest}:${bootstrapSeed}`;
  const bootstrapCIs = computeFamilyBootstrap(compactFamilies, binCount, bootstrapReplicates, bootstrapSeedMaterial);
  const minDefinedReplicates = Math.ceil(bootstrapReplicates * MIN_BOOTSTRAP_DEFINED_FRACTION);

  const failures: CalibrationGateFailureReason[] = [];
  if (dataset.rubricDigest !== SCREEN_RUBRIC_DIGEST) {
    failures.push('rubric_digest_mismatch');
  }
  if (servingModelMismatchCount > 0) {
    failures.push('serving_model_mismatch');
  }
  if (bootstrapReplicates !== DEFAULT_BOOTSTRAP_REPLICATES || bootstrapSeed !== DEFAULT_BOOTSTRAP_SEED) {
    failures.push('non_canonical_bootstrap_config');
  }
  if (totalHoldout < thresholds.holdoutPairsMin) {
    failures.push('insufficient_holdout_pairs');
  }
  if (compactFamilies.length < thresholds.holdoutFamiliesMin) {
    failures.push('insufficient_holdout_families');
  }
  if (goldContradictionsTotal < thresholds.contradictionPairsMin) {
    failures.push('insufficient_contradiction_pairs');
  }
  if (
    familiesWithContradictions < MIN_FAMILIES_FOR_RATE_SUPPORT
    || bootstrapCIs.contradictionRecall.definedReplicates < minDefinedReplicates
  ) {
    failures.push('insufficient_contradiction_family_support');
  }
  if (
    familiesWithNonSupport < MIN_FAMILIES_FOR_RATE_SUPPORT
    || bootstrapCIs.falseSupportRate.definedReplicates < minDefinedReplicates
  ) {
    failures.push('insufficient_non_support_family_support');
  }
  if (evaluatedCount === 0) {
    failures.push('no_evaluated_pairs');
  }
  // Require strict improvement beyond numerical epsilon so mathematically equal
  // Brier scores can never pass due to floating-point rounding drift.
  if (brierDelta >= -NUMERICAL_EPSILON) {
    failures.push('brier_not_below_baseline');
  }
  if (bootstrapCIs.brierDelta.upper === null || bootstrapCIs.brierDelta.upper >= -NUMERICAL_EPSILON) {
    failures.push('brier_delta_ci_not_below_zero');
  }
  if (eceMean === null) {
    failures.push('ece_not_measured');
  } else if (eceMean > thresholds.eceMax + NUMERICAL_EPSILON) {
    failures.push('ece_above_max');
  }
  if (contradictionRecall.rate === null) {
    failures.push('contradiction_recall_not_measured');
  } else {
    if (contradictionRecall.rate + NUMERICAL_EPSILON < thresholds.contradictionRecallFloor) {
      failures.push('contradiction_recall_below_floor');
    }
    if (
      bootstrapCIs.contradictionRecall.lower === null
      || bootstrapCIs.contradictionRecall.lower + NUMERICAL_EPSILON < thresholds.contradictionRecallLowerCi95Floor
    ) {
      failures.push('contradiction_recall_ci_below_floor');
    }
  }
  if (falseSupportRate.rate === null) {
    failures.push('false_support_not_measured');
  } else {
    if (falseSupportRate.rate > thresholds.falseSupportCeiling + NUMERICAL_EPSILON) {
      failures.push('false_support_above_ceiling');
    }
    if (
      bootstrapCIs.falseSupportRate.upper === null
      || bootstrapCIs.falseSupportRate.upper > thresholds.falseSupportUpperCi95Ceiling + NUMERICAL_EPSILON
    ) {
      failures.push('false_support_ci_above_ceiling');
    }
  }

  const verdict: 'pass' | 'fail' = failures.length === 0 ? 'pass' : 'fail';

  const report: CalibrationReport = {
    format: CALIBRATION_REPORT_FORMAT,
    schemaVersion: 1,
    qualityEvidence: MEASURED_CALIBRATION_QUALITY_EVIDENCE,
    corpusName: dataset.corpusName,
    binding: {
      datasetDigest,
      protocolDigest,
      endpoint: dataset.endpoint,
      expectedServingModel: dataset.expectedServingModel,
      task: dataset.task,
      rubricVersion: dataset.rubricVersion,
      rubricDigest: dataset.rubricDigest,
    },
    servingModelAudit: {
      expectedServingModel: dataset.expectedServingModel,
      allEvaluatedMatchExpected: servingModelMismatchCount === 0,
      mismatchCount: servingModelMismatchCount,
      distinctObservedCount: observedServingModels.size,
    },
    baselinePrior,
    brier: {
      model: modelBrier,
      baseline: baselineBrier,
      delta: brierDelta,
      skillScore,
    },
    ece: {
      binCount,
      classwiseMean: eceMean,
      evaluatedCount,
      classwise,
    },
    contradictionRecall,
    falseSupportRate,
    endToEndDenominators: {
      total: totalHoldout,
      evaluated: evaluatedCount,
      abstained: abstainedCount,
      unavailable: unavailableCount,
      missed: missedCount,
      evaluatedRate: evaluatedCount / totalHoldout,
      nonEvaluatedCount,
      nonEvaluatedRate: nonEvaluatedCount / totalHoldout,
      holdoutFamilies: compactFamilies.length,
      familiesWithContradictions,
      familiesWithNonSupport,
      devPairs: dataset.devSplit.length,
      devFamilies: devFamilies.size,
      goldContradictionsTotal,
      goldContradictionsEvaluated,
      goldContradictionsAbstained,
      goldContradictionsUnavailable,
      goldContradictionsMissed,
    },
    selectiveErrorVsCoverage,
    bootstrap: {
      method: 'family_cluster_percentile',
      confidenceLevel: 0.95,
      replicates: bootstrapReplicates,
      familyCount: compactFamilies.length,
      seed: bootstrapSeed,
      brierScore: bootstrapCIs.brierScore,
      brierDelta: bootstrapCIs.brierDelta,
      ece: bootstrapCIs.ece,
      contradictionRecall: bootstrapCIs.contradictionRecall,
      falseSupportRate: bootstrapCIs.falseSupportRate,
    },
    gates: {
      thresholds,
      verdict,
      failures,
    },
    trustNote: CALIBRATION_TRUST_NOTE,
  };

  const reportDigest = contentDigest(report);
  const record = MeasuredCalibrationRecordSchema.parse({
    format: MEASURED_CALIBRATION_RECORD_FORMAT,
    schemaVersion: 1,
    qualityEvidence: MEASURED_CALIBRATION_QUALITY_EVIDENCE,
    verdict,
    gateFailures: [...failures],
    datasetDigest,
    protocolDigest,
    reportDigest,
    endpoint: dataset.endpoint,
    expectedServingModel: dataset.expectedServingModel,
    task: dataset.task,
    rubricVersion: dataset.rubricVersion,
    rubricDigest: dataset.rubricDigest,
    summary: {
      holdoutPairs: totalHoldout,
      holdoutFamilies: compactFamilies.length,
      evaluatedPairs: evaluatedCount,
      nonEvaluatedPairs: nonEvaluatedCount,
      brierScore: modelBrier,
      baselineBrierScore: baselineBrier,
      brierDelta,
      brierDeltaCi95Upper: bootstrapCIs.brierDelta.upper,
      ece: eceMean,
      contradictionRecall: contradictionRecall.rate,
      contradictionRecallCi95Lower: bootstrapCIs.contradictionRecall.lower,
      falseSupportRate: falseSupportRate.rate,
      falseSupportRateCi95Upper: bootstrapCIs.falseSupportRate.upper,
    },
    trustNote: CALIBRATION_TRUST_NOTE,
  });

  return {
    report: deepFreeze(report),
    reportDigest,
    record: deepFreeze(record),
  };
}
