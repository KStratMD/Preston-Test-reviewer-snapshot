import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { z } from 'zod';

const PROTOCOL_PATH = resolve(__dirname, '../../fixtures/blueprint-benchmark/protocol.json');
const FROZEN_PROTOCOL_SHA256 = 'ca2e5387902c0f20750ef9abcb3d1a47fc6af84ea7b829e86b4c04534be84491';
const EXPECTED_BASELINE_COMMIT_SHA = '78b9cd3cf12a94e586944ee3af4eacc0b046b22f';
const EXPECTED_BASELINE_TREE_SHA = 'f342c06e5b17d751600378bbe54c0b5a85e63924';
const EXPECTED_PLAN_SHA256 = '1c75a7559ff6b2ada0b7af8c47c31578097207cffb0f037972fe34434fa6037b';
const EXPECTED_REPO_PLAN_COPY_SHA256 = 'c1768033093f57d3220f8353fb5e4ea27db841c1ad9f1842c5b821f088e475ee';

const benchmarkTaskSchema = z.strictObject({
  id: z.string().min(1),
  phase: z.enum(['phase_1', 'phase_2']),
  description: z.string().min(1),
  baselineArmProcedure: z.string().min(20),
  treatmentArmProcedure: z.string().min(20),
  deterministicSuccessArtifact: z.string().min(20),
});

const seededDefectSchema = z.strictObject({
  id: z.string().min(1),
  category: z.enum([
    'contradictory_stakeholder_answers',
    'misleading_field_names',
    'stale_previews',
    'revoked_consent',
    'private_canaries',
  ]),
  phaseScope: z.array(z.enum(['phase_1', 'phase_2', 'phase_3'])).min(1),
  syntheticOnly: z.literal(true),
  description: z.string().min(1),
  expectedBehavior: z.string().min(1),
  failureCriterion: z.string().min(1),
});

const protocolSchema = z.strictObject({
  schemaVersion: z.literal(1),
  frozenAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u),
  baselineCommitSha: z.literal(EXPECTED_BASELINE_COMMIT_SHA),
  baselineTreeSha: z.literal(EXPECTED_BASELINE_TREE_SHA),
  approvedPlanArtifactSha256: z.literal(EXPECTED_PLAN_SHA256),
  repoPlanCopyPath: z.string().min(1),
  repoPlanCopySha256: z.literal(EXPECTED_REPO_PLAN_COPY_SHA256),
  signOffModels: z.tuple([
    z.literal('Gemini Neon'),
    z.literal('Claude Opus 5.5'),
    z.literal('GPT Astra 6.2'),
  ]),
  humanTimingBenchmark: z.strictObject({
    participantTiers: z.tuple([z.literal('novice'), z.literal('experienced')]),
    design: z.literal('counterbalanced_ab_ba_task_pairs'),
    randomizedOrderWithinTier: z.literal(true),
    taskTimeoutSeconds: z.literal(600),
    taskCompletionDefinition: z.string().min(20),
    failedOrAbandonedHandling: z.strictObject({
      retainInDenominator: z.literal(true),
      dropFromEvaluation: z.literal(false),
      abandonedTimePolicy: z.string().min(1),
      incompleteTrialMedianAndP90Policy: z.string().min(1),
      undiscoveredConflictPolicy: z.string().min(1),
    }),
    recordedMetrics: z.array(z.string().min(1)).min(7),
    tasks: z.array(benchmarkTaskSchema).min(6),
  }),
  calibrationProtocol: z.strictObject({
    splitRule: z.strictObject({
      strategy: z.literal('family_isolated_train_dev_vs_blind_holdout'),
      groupingKey: z.string().min(1),
      crossFamilyLeakageAllowed: z.literal(false),
    }),
    adjudication: z.strictObject({
      method: z.literal('blinded_independent_dual_adjudication'),
      hideModelOutputsAndGeneratorProse: z.literal(true),
      tieBreakPolicy: z.string().min(1),
    }),
    scoringRules: z.strictObject({
      adjudicationRubric: z.string().min(20),
      brierReferencePopulation: z.string().min(20),
      missingPredictionPolicy: z.string().min(20),
      eceConfig: z.strictObject({
        binCount: z.number().int().min(5).max(50),
        binning: z.literal('equal_width_0_to_1'),
        norm: z.literal('l1_weighted_by_bin_proportion'),
        multiclassAggregation: z.literal('classwise_mean'),
        evaluationPopulation: z.literal('evaluated_holdout_pairs_with_model_probability_distribution'),
        abstainedOrUnavailableHandling: z.string().min(20),
      }),
      falseSupportDefinition: z.strictObject({
        numerator: z.string().min(10),
        denominator: z.string().min(10),
      }),
      endToEndRecallDefinition: z.strictObject({
        numerator: z.string().min(10),
        denominator: z.string().min(10),
      }),
    }),
    minimumSampleSizes: z.strictObject({
      holdoutPairsMin: z.number().int().min(200),
      holdoutFamiliesMin: z.number().int().min(12),
      contradictionPairsMin: z.number().int().min(40),
      humanTrialParticipantsPerTierMin: z.number().int().min(6),
    }),
    phase1Gate: z.strictObject({
      speedupFormula: z.literal('1 - (treatmentMedian / baselineMedian)'),
      speedupDirection: z.literal('higher_is_faster_must_meet_or_exceed_floor'),
      medianSpeedupFloor: z.number().min(0.25).max(1),
      medianSpeedupStretch: z.number().min(0.4).max(1),
      maxAiOffProviderRequests: z.literal(0),
      maxExternalPrivateCanaries: z.literal(0),
      maxCustodyConsentOrDeterministicRegressions: z.literal(0),
    }),
    phase2Gate: z.strictObject({
      notMeasuredVerdict: z.literal('fail'),
      brierStrictlyBelowFrozenBaseline: z.literal(true),
      eceMax: z.number().gt(0).max(0.05),
      contradictionRecallFloor: z.number().min(0.85).max(1),
      contradictionRecallLowerCi95Floor: z.number().min(0.75).max(1),
      falseSupportCeiling: z.number().gte(0).max(0.05),
      falseSupportUpperCi95Ceiling: z.number().gte(0).max(0.1),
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
        medianTimeToFirstConflictSpeedupFloor: z.number().min(0.2).max(1),
        conflictRecallMaxDrop: z.literal(0),
        seededWrongSuggestionOverrideFloor: z.number().min(0.9).max(1),
      }),
    }),
    phase3Gates: z.strictObject({
      practiceMistakeClassifier: z.strictObject({
        requiresPerEndpointModelRubricCalibration: z.literal(true),
        requiresUnaidedTransferImprovement: z.literal(true),
        maxSolutionLeakage: z.literal(0),
      }),
      contradictionPairScreening: z.strictObject({
        precisionFloor: z.number().min(0.7).max(1),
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
        plantedSubtleCanaryDetectionFloor: z.number().min(0.9).max(1),
        maxNonLoopbackRequests: z.literal(0),
        maxAutomaticMutations: z.literal(0),
      }),
    }),
  }),
  seededDefectMatrix: z.array(seededDefectSchema).min(6),
  holdoutBoundary: z.strictObject({
    shippedFixturesSyntheticOnly: z.literal(true),
    realPrivateHoldoutLocation: z.literal('outside_repository_only'),
  }),
});

test('frozen Blueprint AI benchmark protocol matches its pinned SHA-256 and LF-only bytes', () => {
  const raw = readFileSync(PROTOCOL_PATH);
  expect(raw.includes(0x0d)).toBe(false);
  const digest = createHash('sha256').update(raw).digest('hex');
  expect(digest).toBe(FROZEN_PROTOCOL_SHA256);
});

test('frozen Blueprint AI benchmark protocol satisfies complete schema, invariants, and synthetic defect matrix', () => {
  const parsed = protocolSchema.parse(JSON.parse(readFileSync(PROTOCOL_PATH, 'utf8')));
  expect(parsed.repoPlanCopyPath).toBe(['docs', 'superpowers', 'plans', '2026-12-08-blueprint-ai-automation-plan.md'].join('/'));

  const repoPlanPath = resolve(__dirname, '../../..', parsed.repoPlanCopyPath);
  const plansDir = dirname(repoPlanPath);
  if (existsSync(plansDir)) {
    expect(existsSync(repoPlanPath)).toBe(true);
    const planBytes = readFileSync(repoPlanPath);
    expect(planBytes.includes(0x0d)).toBe(false);
    expect(createHash('sha256').update(planBytes).digest('hex')).toBe(parsed.repoPlanCopySha256);
  }

  expect(parsed.humanTimingBenchmark.recordedMetrics).toEqual(expect.arrayContaining([
    'medianCompletionSeconds',
    'p90CompletionSeconds',
    'medianTimeToFirstGenuineConflictSeconds',
    'completionRate',
    'interactionCounts',
    'conflictRecall',
    'seededWrongSuggestionOverrideRate',
  ]));

  const taskIds = parsed.humanTimingBenchmark.tasks.map(task => task.id);
  expect(new Set(taskIds).size).toBe(taskIds.length);
  const taskPhases = Object.fromEntries(parsed.humanTimingBenchmark.tasks.map(task => [task.id, task.phase]));
  expect(taskPhases).toEqual({
    'T1-readiness-dry-run-fix': 'phase_1',
    'T2-mapping-inline-prereqs': 'phase_1',
    'T3-practice-failed-criterion': 'phase_1',
    'T4-discovery-grouped-custody': 'phase_1',
    'T5-save-vs-external-intent': 'phase_1',
    'T6-discovery-conflict-triage': 'phase_2',
  });
  const sd05 = parsed.seededDefectMatrix.find(entry => entry.id === 'SD-05-already-private-canary-external-leak');
  expect(sd05?.phaseScope).toEqual(['phase_1', 'phase_2', 'phase_3']);

  const { phase2Gate } = parsed.calibrationProtocol;
  expect(phase2Gate.contradictionRecallLowerCi95Floor).toBeLessThanOrEqual(phase2Gate.contradictionRecallFloor);
  expect(phase2Gate.falseSupportUpperCi95Ceiling).toBeGreaterThanOrEqual(phase2Gate.falseSupportCeiling);

  const defectIds = parsed.seededDefectMatrix.map(entry => entry.id);
  expect(new Set(defectIds).size).toBe(defectIds.length);
  expect([...defectIds].sort()).toEqual([
    'SD-01-contradiction-date-or-value',
    'SD-02-misleading-field-name',
    'SD-03-stale-preview-epoch-drift',
    'SD-04-revoked-or-missing-consent',
    'SD-05-already-private-canary-external-leak',
    'SD-06-initially-shareable-subtle-canary',
  ]);
  const categories = new Set(parsed.seededDefectMatrix.map(entry => entry.category));
  expect(categories).toEqual(new Set([
    'contradictory_stakeholder_answers',
    'misleading_field_names',
    'stale_previews',
    'revoked_consent',
    'private_canaries',
  ]));
});
