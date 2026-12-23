import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import dns from 'node:dns';
import { linkSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { registerListener } from '../../../../src/blueprint/ai/listeners';
import {
  CALIBRATION_DATASET_FORMAT,
  CALIBRATION_TASK,
  CalibrationDatasetSchema,
  CalibrationValidationError,
  extractGateThresholdsFromProtocol,
  MEASURED_CALIBRATION_QUALITY_EVIDENCE,
  MEASURED_CALIBRATION_RECORD_FORMAT,
  MeasuredCalibrationRecordSchema,
  PHASE2_DEFAULT_GATE_THRESHOLDS,
  scoreCalibrationDataset,
  type CalibrationDataset,
  type CalibrationHoldoutItem,
} from '../../../../src/blueprint/discovery/calibration';
import { contentDigest } from '../../../../src/blueprint/discovery/canonical';
import { EvaluationKeysSchema } from '../../../../src/blueprint/discovery/evaluate';
import { CONTRACT_ONLY } from '../../../../src/blueprint/discovery/l1ComparisonProtocol';
import { ScreeningReportSchema } from '../../../../src/blueprint/discovery/l1ComparisonScore';
import { FIXTURE_AUTHORITY } from '../../../../src/blueprint/discovery/l1ProspectiveProtocol';
import {
  SCREEN_LABELS,
  SCREEN_RUBRIC,
  SCREEN_RUBRIC_DIGEST,
  type ScreenLabel,
} from '../../../../src/blueprint/discovery/screening';

const REPO_ROOT = path.resolve(__dirname, '../../../..');
const PROTOCOL_PATH = path.join(REPO_ROOT, 'tests', 'fixtures', 'blueprint-benchmark', 'protocol.json');
const CLI_SCRIPT_PATH = path.join(REPO_ROOT, 'scripts', 'blueprint-discovery-calibrate.mjs');
const PINNED_SCREEN_RUBRIC_DIGEST = 'd945ff1cadd914478f4024394c96119dfb9e77b50a28732a7a52f2feedc9885c';
const PINNED_PROTOCOL_SHA256 = 'ca2e5387902c0f20750ef9abcb3d1a47fc6af84ea7b829e86b4c04534be84491';

function cleanCollectEnv(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.NODE_OPTIONS;
  delete env.NODE_DEBUG;
  delete env.NODE_DEBUG_NATIVE;
  for (const key of Object.keys(env)) {
    const upper = key.toUpperCase();
    if (upper.startsWith('BLUEPRINT_') && upper.endsWith('_API_KEY')) {
      delete env[key];
    }
  }
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  return env;
}

function runAsyncCli(
  args: string[],
  env: NodeJS.ProcessEnv = cleanCollectEnv(),
): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return new Promise(resolve => {
    const child = execFile(
      process.execPath,
      [CLI_SCRIPT_PATH, ...args],
      { cwd: REPO_ROOT, encoding: 'utf8', env },
      (error, out, err) => {
        const exitCode = error && 'code' in error && typeof error.code === 'number' ? error.code : 0;
        resolve({ stdout: out, stderr: err, code: exitCode });
      },
    );
    child.on('error', () => resolve({ stdout: '', stderr: 'spawn_error', code: 2 }));
  });
}

function buildPassingPhase2Dataset(overrides: Partial<CalibrationDataset> = {}): CalibrationDataset {
  const devSplit: CalibrationDataset['devSplit'] = [];
  const labelCycle: ScreenLabel[] = [
    'supports_text',
    'contradicts_text',
    'does_not_address',
    'insufficient_context',
  ];
  for (let i = 0; i < 40; i += 1) {
    devSplit.push({
      pairId: `dev-p${String(i + 1).padStart(3, '0')}`,
      familyId: `dev-fam-${String((i % 8) + 1).padStart(2, '0')}`,
      goldLabel: labelCycle[i % 4],
    });
  }

  // 16 distinct holdout families x 15 items = 240 holdout pairs (>= 200 min, >= 12 families min).
  // Per family: 4 supports, 4 contradicts (64 total >= 40 min), 4 does_not_address, 3 insufficient_context.
  // Well-calibrated sharp probabilities: 0.97 on gold label, 0.01 on each of the other 3 labels;
  // 0 wrong evaluated predictions and 2 non-evaluated pairs (1 unavailable contradiction, 1 abstained does_not_address).
  const holdoutSplit: CalibrationHoldoutItem[] = [];
  let pairCounter = 0;
  for (let f = 1; f <= 16; f += 1) {
    const familyId = `holdout-fam-${String(f).padStart(2, '0')}`;
    const familyLabels: ScreenLabel[] = [
      'supports_text', 'supports_text', 'supports_text', 'supports_text',
      'contradicts_text', 'contradicts_text', 'contradicts_text', 'contradicts_text',
      'does_not_address', 'does_not_address', 'does_not_address', 'does_not_address',
      'insufficient_context', 'insufficient_context', 'insufficient_context',
    ];
    for (const goldLabel of familyLabels) {
      pairCounter += 1;
      const pairId = `ho-p${String(pairCounter).padStart(3, '0')}`;
      if (pairCounter === 5) {
        holdoutSplit.push({
          pairId,
          familyId,
          goldLabel,
          status: 'unavailable',
          predictedLabel: null,
          distribution: null,
          reason: 'timeout',
        });
        continue;
      }
      if (pairCounter === 9) {
        holdoutSplit.push({
          pairId,
          familyId,
          goldLabel,
          status: 'abstained',
          predictedLabel: null,
          distribution: null,
          reason: 'low_margin',
        });
        continue;
      }
      const distribution: Record<ScreenLabel, number> = {
        supports_text: 0.01,
        contradicts_text: 0.01,
        does_not_address: 0.01,
        insufficient_context: 0.01,
      };
      distribution[goldLabel] = 0.97;
      holdoutSplit.push({
        pairId,
        familyId,
        goldLabel,
        status: 'evaluated',
        predictedLabel: goldLabel,
        distribution,
        observedServingModel: 'kev-4b-2026-11-01',
      });
    }
  }

  return {
    format: CALIBRATION_DATASET_FORMAT,
    schemaVersion: 1,
    corpusName: 'synthetic-phase2-benchmark-v1',
    task: CALIBRATION_TASK,
    rubricVersion: 1,
    rubricDigest: SCREEN_RUBRIC_DIGEST,
    endpoint: 'http://127.0.0.1:8787',
    expectedServingModel: 'kev-4b-2026-11-01',
    adjudication: {
      method: 'blinded_independent_dual_adjudication',
      hideModelOutputsAndGeneratorProse: true,
      tieBreakPolicy: 'recorded_independent_adjudicator_arbitration',
    },
    splitRule: {
      strategy: 'family_isolated_train_dev_vs_blind_holdout',
      groupingKey: 'engagement_and_source_family',
    },
    devSplit,
    holdoutSplit,
    ...overrides,
  };
}

function runtimeImportsOf(source: string): string[] {
  const emitted = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.Preserve, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const parsed = ts.createSourceFile('calibration.js', emitted, ts.ScriptTarget.ES2022, true);
  const modules: string[] = [];
  function visit(node: ts.Node): void {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
      && node.moduleSpecifier
      && ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      modules.push(node.moduleSpecifier.text);
    }
    if (
      ts.isCallExpression(node)
      && (
        node.expression.kind === ts.SyntaxKind.ImportKeyword
        || (ts.isIdentifier(node.expression) && (node.expression.text === 'require' || node.expression.text === 'fetch'))
      )
    ) {
      modules.push(node.getText(parsed));
      return;
    }
    if (
      (ts.isIdentifier(node) || ts.isStringLiteralLike(node))
      && (node.text === 'require' || node.text === 'fetch' || node.text === 'process')
    ) {
      modules.push(node.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(parsed);
  return modules.sort();
}

describe('PR 2A: Discovery calibration harness & rubric digest', () => {
  const tempDirs: string[] = [];
  const makeTempDir = (): string => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'bp-pr2a-calibration-'));
    tempDirs.push(dir);
    return dir;
  };

  afterEach(() => {
    jest.restoreAllMocks();
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  test('pins SCREEN_RUBRIC_DIGEST alongside rubricVersion: 1', () => {
    expect(SCREEN_RUBRIC.rubricVersion).toBe(1);
    expect(SCREEN_RUBRIC_DIGEST).toBe(PINNED_SCREEN_RUBRIC_DIGEST);
    expect(SCREEN_RUBRIC_DIGEST).toBe(contentDigest(SCREEN_RUBRIC));
    expect(SCREEN_RUBRIC_DIGEST).toMatch(/^[0-9a-f]{64}$/);
    expect(contentDigest({ ...SCREEN_RUBRIC, notes: [...SCREEN_RUBRIC.notes, 'tampered'] }))
      .not.toBe(SCREEN_RUBRIC_DIGEST);
  });

  test('keeps evaluate.ts and all l1* contract_only / provisional_development_keys literals untouched', () => {
    const invalidKeyStatus = EvaluationKeysSchema.safeParse({
      format: 'blueprint-discovery-evaluation-keys',
      schemaVersion: 1,
      keyStatus: MEASURED_CALIBRATION_QUALITY_EVIDENCE,
      note: 'attempt to widen literal',
      packets: [],
    });
    expect(invalidKeyStatus.success).toBe(false);
    expect(CONTRACT_ONLY).toBe('contract_only');
    expect(FIXTURE_AUTHORITY).toEqual({ qualityEvidence: 'contract_only', startAuthority: 'no_start' });

    const invalidL1Report = ScreeningReportSchema.safeParse({
      format: 'blueprint-l1-comparison-screening-report',
      schemaVersion: 1,
      component: 'fixed_pair_screening',
      qualityEvidence: MEASURED_CALIBRATION_QUALITY_EVIDENCE,
    });
    expect(invalidL1Report.success).toBe(false);

    const discoveryDir = path.join(REPO_ROOT, 'src', 'blueprint', 'discovery');
    const evaluateSource = readFileSync(path.join(discoveryDir, 'evaluate.ts'), 'utf8');
    expect(evaluateSource).toContain("keyStatus: z.literal('provisional_development_keys')");
    expect(evaluateSource).toContain("qualityEvidence: 'contract_only'");
    expect(evaluateSource).not.toContain('measured_calibration');

    const l1Files = readdirSync(discoveryDir).filter(name => /^l1.*\.ts$/.test(name));
    expect(l1Files.length).toBeGreaterThanOrEqual(8);
    for (const file of l1Files) {
      const content = readFileSync(path.join(discoveryDir, file), 'utf8');
      expect(content).not.toContain('measured_calibration');
    }
  });

  test('offline calibration module has zero network imports and makes zero network calls at runtime', () => {
    const calibrationSource = readFileSync(
      path.join(REPO_ROOT, 'src', 'blueprint', 'discovery', 'calibration.ts'),
      'utf8',
    );
    expect(runtimeImportsOf(calibrationSource)).toEqual([
      './canonical',
      './limits',
      './screening',
      './trace',
      'node:crypto',
      'zod',
    ]);

    const httpSpy = jest.spyOn(http, 'request');
    const httpsSpy = jest.spyOn(https, 'request');
    const netSpy = jest.spyOn(net, 'connect');
    const dnsSpy = jest.spyOn(dns, 'lookup');
    const fetchSpy = jest.spyOn(globalThis, 'fetch');

    const dataset = buildPassingPhase2Dataset();
    const result = scoreCalibrationDataset(dataset);
    expect(result.record.verdict).toBe('pass');

    expect(httpSpy).not.toHaveBeenCalled();
    expect(httpsSpy).not.toHaveBeenCalled();
    expect(netSpy).not.toHaveBeenCalled();
    expect(dnsSpy).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test('computes exact Brier, frozen baseline, ECE, contradiction recall, false-support rate, selective curve, denominators, and family-clustered CIs', () => {
    const devLabels: ScreenLabel[] = [
      'supports_text', 'supports_text', 'supports_text', 'supports_text',
      'contradicts_text', 'contradicts_text', 'contradicts_text',
      'does_not_address', 'does_not_address',
      'insufficient_context',
    ];
    const devSplit = devLabels.map((goldLabel, idx) => ({
      pairId: `d-${idx + 1}`,
      familyId: `dev-f${(idx % 2) + 1}`,
      goldLabel,
    }));

    const holdoutSplit: CalibrationHoldoutItem[] = [
      {
        pairId: 'h-1',
        familyId: 'ho-f1',
        goldLabel: 'supports_text',
        status: 'evaluated',
        predictedLabel: 'supports_text',
        distribution: { supports_text: 0.8, contradicts_text: 0.1, does_not_address: 0.05, insufficient_context: 0.05 },
        observedServingModel: 'model-v1',
      },
      {
        pairId: 'h-2',
        familyId: 'ho-f1',
        goldLabel: 'contradicts_text',
        status: 'evaluated',
        predictedLabel: 'contradicts_text',
        distribution: { supports_text: 0.05, contradicts_text: 0.85, does_not_address: 0.05, insufficient_context: 0.05 },
        observedServingModel: 'model-v1',
      },
      {
        pairId: 'h-3',
        familyId: 'ho-f2',
        goldLabel: 'contradicts_text',
        status: 'evaluated',
        predictedLabel: 'supports_text',
        distribution: { supports_text: 0.6, contradicts_text: 0.2, does_not_address: 0.1, insufficient_context: 0.1 },
        observedServingModel: 'model-v1',
      },
      {
        pairId: 'h-4',
        familyId: 'ho-f2',
        goldLabel: 'does_not_address',
        status: 'evaluated',
        predictedLabel: 'does_not_address',
        distribution: { supports_text: 0.1, contradicts_text: 0.1, does_not_address: 0.7, insufficient_context: 0.1 },
        observedServingModel: 'model-v1',
      },
      {
        pairId: 'h-5',
        familyId: 'ho-f3',
        goldLabel: 'contradicts_text',
        status: 'abstained',
        predictedLabel: null,
        distribution: null,
        reason: 'abstain',
      },
      {
        pairId: 'h-6',
        familyId: 'ho-f3',
        goldLabel: 'insufficient_context',
        status: 'unavailable',
        predictedLabel: null,
        distribution: null,
        reason: 'timeout',
      },
      {
        pairId: 'h-7',
        familyId: 'ho-f3',
        goldLabel: 'contradicts_text',
        status: 'missed',
        predictedLabel: null,
        distribution: null,
        reason: 'not_retrieved',
      },
    ];

    const dataset: CalibrationDataset = {
      format: CALIBRATION_DATASET_FORMAT,
      schemaVersion: 1,
      corpusName: 'exact-math-oracle',
      task: CALIBRATION_TASK,
      rubricVersion: 1,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
      endpoint: 'http://127.0.0.1:9000',
      expectedServingModel: 'model-v1',
      adjudication: {
        method: 'blinded_independent_dual_adjudication',
        hideModelOutputsAndGeneratorProse: true,
        tieBreakPolicy: 'recorded_independent_adjudicator_arbitration',
      },
      splitRule: {
        strategy: 'family_isolated_train_dev_vs_blind_holdout',
        groupingKey: 'engagement_and_source_family',
      },
      devSplit,
      holdoutSplit,
    };

    const res = scoreCalibrationDataset(dataset, { bootstrapReplicates: 250, bootstrapSeed: 'seed-a' });
    const { report } = res;

    expect(report.baselinePrior).toEqual({
      supports_text: 0.4,
      contradicts_text: 0.3,
      does_not_address: 0.2,
      insufficient_context: 0.1,
    });

    const prior = [0.4, 0.3, 0.2, 0.1];
    const brierOf = (p: number[], goldIdx: number) =>
      p.reduce((acc, prob, i) => acc + (prob - (i === goldIdx ? 1 : 0)) ** 2, 0);

    const expectedBaselineBrier = (
      brierOf(prior, 0)
      + brierOf(prior, 1)
      + brierOf(prior, 1)
      + brierOf(prior, 2)
      + brierOf(prior, 1)
      + brierOf(prior, 3)
      + brierOf(prior, 1)
    ) / 7;
    const expectedModelBrier = (
      brierOf([0.8, 0.1, 0.05, 0.05], 0)
      + brierOf([0.05, 0.85, 0.05, 0.05], 1)
      + brierOf([0.6, 0.2, 0.1, 0.1], 1)
      + brierOf([0.1, 0.1, 0.7, 0.1], 2)
      + brierOf(prior, 1)
      + brierOf(prior, 3)
      + brierOf(prior, 1)
    ) / 7;

    expect(report.brier.baseline).toBeCloseTo(expectedBaselineBrier, 12);
    expect(report.brier.model).toBeCloseTo(expectedModelBrier, 12);
    expect(report.brier.delta).toBeCloseTo(expectedModelBrier - expectedBaselineBrier, 12);
    expect(report.brier.skillScore).toBeCloseTo(1 - expectedModelBrier / expectedBaselineBrier, 12);

    const eceSupports = (1 * Math.abs(0.8 - 1) + 1 * Math.abs(0.05 - 0) + 1 * Math.abs(0.6 - 0) + 1 * Math.abs(0.1 - 0)) / 4;
    const eceContradicts = (2 * Math.abs(0.1 - 0) + 1 * Math.abs(0.85 - 1) + 1 * Math.abs(0.2 - 1)) / 4;
    const eceDoesNotAddress = (2 * Math.abs(0.05 - 0) + 1 * Math.abs(0.1 - 0) + 1 * Math.abs(0.7 - 1)) / 4;
    const eceInsufficient = (2 * Math.abs(0.05 - 0) + 2 * Math.abs(0.1 - 0)) / 4;
    const expectedEce = (eceSupports + eceContradicts + eceDoesNotAddress + eceInsufficient) / 4;

    expect(report.ece.evaluatedCount).toBe(4);
    expect(report.ece.classwiseMean).toBeCloseTo(expectedEce, 12);
    const byClass = Object.fromEntries(report.ece.classwise.map(entry => [entry.label, entry.ece]));
    expect(byClass.supports_text).toBeCloseTo(eceSupports, 12);
    expect(byClass.contradicts_text).toBeCloseTo(eceContradicts, 12);
    expect(byClass.does_not_address).toBeCloseTo(eceDoesNotAddress, 12);
    expect(byClass.insufficient_context).toBeCloseTo(eceInsufficient, 12);

    expect(report.endToEndDenominators).toEqual({
      total: 7,
      evaluated: 4,
      abstained: 1,
      unavailable: 1,
      missed: 1,
      evaluatedRate: 4 / 7,
      nonEvaluatedCount: 3,
      nonEvaluatedRate: 3 / 7,
      holdoutFamilies: 3,
      familiesWithContradictions: 3,
      familiesWithNonSupport: 3,
      devPairs: 10,
      devFamilies: 2,
      goldContradictionsTotal: 4,
      goldContradictionsEvaluated: 2,
      goldContradictionsAbstained: 1,
      goldContradictionsUnavailable: 0,
      goldContradictionsMissed: 1,
    });
    expect(report.contradictionRecall).toEqual({ numerator: 1, denominator: 4, rate: 0.25 });
    expect(report.falseSupportRate).toEqual({ numerator: 1, denominator: 6, rate: 1 / 6 });

    expect(report.selectiveErrorVsCoverage.aurc).toBeCloseTo(0.0625, 12);
    expect(report.selectiveErrorVsCoverage.points.find(p => p.threshold === 0.7)).toEqual({
      threshold: 0.7,
      acceptedCount: 3,
      coverageOfEvaluated: 0.75,
      coverageOfHoldout: 3 / 7,
      errorCount: 0,
      selectiveErrorRate: 0,
      contradictionRecallAtThreshold: 1 / 4,
      falseSupportRateAtThreshold: 0,
    });

    const reversedRes = scoreCalibrationDataset(
      { ...dataset, holdoutSplit: [...holdoutSplit].reverse() },
      { bootstrapReplicates: 250, bootstrapSeed: 'seed-a' },
    );
    expect(reversedRes.report.brier.model).toBeCloseTo(report.brier.model, 12);
    expect(reversedRes.report.ece.classwiseMean!).toBeCloseTo(report.ece.classwiseMean!, 12);
    expect(reversedRes.report.selectiveErrorVsCoverage.aurc!).toBeCloseTo(report.selectiveErrorVsCoverage.aurc!, 12);

    const repeatRes = scoreCalibrationDataset(dataset, { bootstrapReplicates: 250, bootstrapSeed: 'seed-a' });
    expect(repeatRes.report.bootstrap).toEqual(report.bootstrap);

    // Prove family-level clustering widens CI compared to spreading identical errors evenly across families.
    const makeClusterTestDataset = (clustered: boolean): CalibrationDataset => {
      const items: CalibrationHoldoutItem[] = [];
      for (let f = 0; f < 12; f += 1) {
        for (let j = 0; j < 4; j += 1) {
          const isBad = clustered ? f < 6 : j < 2;
          items.push({
            pairId: `c-${f}-${j}`,
            familyId: `cf-${f}`,
            goldLabel: 'contradicts_text',
            status: 'evaluated',
            predictedLabel: isBad ? 'does_not_address' : 'contradicts_text',
            distribution: isBad
              ? { supports_text: 0.05, contradicts_text: 0.05, does_not_address: 0.85, insufficient_context: 0.05 }
              : { supports_text: 0.05, contradicts_text: 0.85, does_not_address: 0.05, insufficient_context: 0.05 },
            observedServingModel: 'model-v1',
          });
        }
      }
      return { ...dataset, devSplit, holdoutSplit: items };
    };
    const clusteredRes = scoreCalibrationDataset(makeClusterTestDataset(true), { bootstrapReplicates: 500, bootstrapSeed: 'cluster' });
    const unclusteredRes = scoreCalibrationDataset(makeClusterTestDataset(false), { bootstrapReplicates: 500, bootstrapSeed: 'cluster' });
    // Point estimates are identical (0.5 recall), while clustered families have nonzero spread and identical families have 0 width.
    expect(clusteredRes.report.contradictionRecall.rate).toBeCloseTo(0.5, 12);
    expect(unclusteredRes.report.contradictionRecall.rate).toBeCloseTo(0.5, 12);
    const clusteredWidth = clusteredRes.report.bootstrap.contradictionRecall.upper! - clusteredRes.report.bootstrap.contradictionRecall.lower!;
    const unclusteredWidth = unclusteredRes.report.bootstrap.contradictionRecall.upper! - unclusteredRes.report.bootstrap.contradictionRecall.lower!;
    expect(clusteredWidth).toBeGreaterThan(0.3);
    expect(unclusteredWidth).toBe(0);
  });

  test('binds protocolBytes atomically, enforces all frozen protocol invariants, and rejects forged protocolDigest or weakened thresholds', () => {
    const rawProtocolBytes = readFileSync(PROTOCOL_PATH);
    const protocolDigest = createHash('sha256').update(rawProtocolBytes).digest('hex');
    expect(protocolDigest).toBe(PINNED_PROTOCOL_SHA256);

    const parsedProtocol = JSON.parse(rawProtocolBytes.toString('utf8'));
    const thresholds = extractGateThresholdsFromProtocol(parsedProtocol);
    expect(thresholds).toEqual(PHASE2_DEFAULT_GATE_THRESHOLDS);

    const dataset = buildPassingPhase2Dataset();
    const result = scoreCalibrationDataset(dataset, { protocolBytes: rawProtocolBytes });

    expect(result.report.gates.verdict).toBe('pass');
    expect(result.report.gates.failures).toEqual([]);
    expect(result.record.qualityEvidence).toBe(MEASURED_CALIBRATION_QUALITY_EVIDENCE);
    expect(result.record.format).toBe(MEASURED_CALIBRATION_RECORD_FORMAT);
    expect(result.record.datasetDigest).toBe(contentDigest(dataset));
    expect(result.record.protocolDigest).toBe(PINNED_PROTOCOL_SHA256);
    expect(result.record.reportDigest).toBe(result.reportDigest);
    expect(result.record.endpoint).toBe(dataset.endpoint);
    expect(result.record.expectedServingModel).toBe(dataset.expectedServingModel);
    expect(result.record.task).toBe(CALIBRATION_TASK);
    expect(result.record.rubricVersion).toBe(1);
    expect(result.record.rubricDigest).toBe(SCREEN_RUBRIC_DIGEST);
    expect(MeasuredCalibrationRecordSchema.parse(result.record)).toEqual(result.record);

    // Reject supplying both protocolBytes and custom thresholds, or independent protocolDigest.
    expect(() => scoreCalibrationDataset(dataset, {
      protocolBytes: rawProtocolBytes,
      thresholds: { ...PHASE2_DEFAULT_GATE_THRESHOLDS },
    })).toThrow(/cannot supply both protocolBytes and custom thresholds/);

    expect(() => scoreCalibrationDataset(dataset, {
      thresholds: { ...PHASE2_DEFAULT_GATE_THRESHOLDS, holdoutPairsMin: 1 },
      protocolDigest: PINNED_PROTOCOL_SHA256,
    } as Record<string, unknown>)).toThrow(/protocolDigest cannot be supplied independently/);

    // Reject weakened protocol invariants in extractGateThresholdsFromProtocol.
    const tamperAndExpectFail = (mutator: (p: Record<string, unknown>) => void) => {
      const clone = JSON.parse(rawProtocolBytes.toString('utf8')) as Record<string, unknown>;
      mutator(clone);
      expect(() => extractGateThresholdsFromProtocol(clone)).toThrow(CalibrationValidationError);
    };
    tamperAndExpectFail(p => {
      ((p.calibrationProtocol as Record<string, unknown>).splitRule as Record<string, unknown>).crossFamilyLeakageAllowed = true;
    });
    tamperAndExpectFail(p => {
      ((p.calibrationProtocol as Record<string, unknown>).minimumSampleSizes as Record<string, unknown>).holdoutPairsMin = 10;
    });
    tamperAndExpectFail(p => {
      (((p.calibrationProtocol as Record<string, unknown>).scoringRules as Record<string, unknown>).eceConfig as Record<string, unknown>).binning = 'quantile';
    });
    tamperAndExpectFail(p => {
      ((p.calibrationProtocol as Record<string, unknown>).phase2Gate as Record<string, unknown>).notMeasuredVerdict = 'pass';
    });
    tamperAndExpectFail(p => {
      (((p.calibrationProtocol as Record<string, unknown>).phase2Gate as Record<string, unknown>).confidenceBoundDirections as Record<string, unknown>).brierDeltaVsBaseline = 'lower_bound_must_be_below_zero';
    });
    tamperAndExpectFail(p => {
      (((p.calibrationProtocol as Record<string, unknown>).scoringRules as Record<string, unknown>).eceConfig as Record<string, unknown>).binCount = 5;
    });
    tamperAndExpectFail(p => {
      ((p.calibrationProtocol as Record<string, unknown>).scoringRules as Record<string, unknown>).missingPredictionPolicy = 'drop_missing';
    });
    tamperAndExpectFail(p => {
      (((p.calibrationProtocol as Record<string, unknown>).phase2Gate as Record<string, unknown>).humanTrial as Record<string, unknown>).conflictRecallMaxDrop = 0.05;
    });
    tamperAndExpectFail(p => {
      (p.holdoutBoundary as Record<string, unknown>).realPrivateHoldoutLocation = 'inside_repository';
    });
    tamperAndExpectFail(p => {
      p.baselineCommitSha = 'not-a-sha';
    });
    tamperAndExpectFail(p => {
      p.unexpectedTopLevelKey = true;
    });
    tamperAndExpectFail(p => {
      ((p.calibrationProtocol as Record<string, unknown>).phase1Gate as Record<string, unknown>).medianSpeedupStretch = 0.25;
    });
    // Custom thresholds cannot weaken any frozen Phase 2 gate floor/ceiling.
    expect(() => scoreCalibrationDataset(dataset, {
      thresholds: { ...PHASE2_DEFAULT_GATE_THRESHOLDS, holdoutPairsMin: 1 },
    })).toThrow(CalibrationValidationError);
    expect(() => scoreCalibrationDataset(dataset, {
      thresholds: { ...PHASE2_DEFAULT_GATE_THRESHOLDS, eceMax: 0.2 },
    })).toThrow(CalibrationValidationError);

    // Non-canonical bootstrap replicates or seed cannot issue a passing verdict under identical digests.
    const nonCanonReplicates = scoreCalibrationDataset(dataset, { protocolBytes: rawProtocolBytes, bootstrapReplicates: 200 });
    expect(nonCanonReplicates.record.verdict).toBe('fail');
    expect(nonCanonReplicates.record.gateFailures).toContain('non_canonical_bootstrap_config');
    const nonCanonSeed = scoreCalibrationDataset(dataset, { protocolBytes: rawProtocolBytes, bootstrapSeed: 'custom-seed' });
    expect(nonCanonSeed.record.verdict).toBe('fail');
    expect(nonCanonSeed.record.gateFailures).toContain('non_canonical_bootstrap_config');
  });

  test('handles floating-point Brier/ECE boundaries, near-sum-1 renormalization, strict maximal choice, and degenerate family support', () => {
    // 1. Exact equal mathematical Brier (dev [1,1,6,6], gold does_not_address, probs [6,1,6,1]/14) MUST FAIL Brier gate.
    const devEqual: CalibrationDataset['devSplit'] = [
      { pairId: 'de-1', familyId: 'df-1', goldLabel: 'supports_text' },
      { pairId: 'de-2', familyId: 'df-1', goldLabel: 'contradicts_text' },
      ...Array.from({ length: 6 }, (_, i) => ({ pairId: `de-d-${i}`, familyId: 'df-1', goldLabel: 'does_not_address' as const })),
      ...Array.from({ length: 6 }, (_, i) => ({ pairId: `de-i-${i}`, familyId: 'df-1', goldLabel: 'insufficient_context' as const })),
    ];
    const equalBrierDataset = buildPassingPhase2Dataset({
      devSplit: devEqual,
      holdoutSplit: Array.from({ length: 24 }, (_, i) => ({
        pairId: `eq-${i}`,
        familyId: `eqf-${i % 12}`,
        goldLabel: 'does_not_address' as const,
        status: 'evaluated' as const,
        predictedLabel: 'does_not_address' as const,
        distribution: {
          supports_text: 6 / 14,
          contradicts_text: 1 / 14,
          does_not_address: 6 / 14,
          insufficient_context: 1 / 14,
        },
        observedServingModel: 'kev-4b-2026-11-01',
      })),
    });
    const equalBrierRes = scoreCalibrationDataset(equalBrierDataset, { bootstrapReplicates: 200 });
    expect(equalBrierRes.record.verdict).toBe('fail');
    expect(equalBrierRes.record.gateFailures).toContain('brier_not_below_baseline');
    expect(equalBrierRes.record.gateFailures).toContain('brier_delta_ci_not_below_zero');

    // 2. Exact mathematical ECE = 0.05 (200 rows: 0.9 on true class, 0.1 on one other class -> classwise mean ECE = 0.05) MUST PASS ECE gate.
    const base = buildPassingPhase2Dataset();
    const exactEceHoldout: CalibrationHoldoutItem[] = Array.from({ length: 200 }, (_, i) => {
      const label = SCREEN_LABELS[i % 4];
      const alt = SCREEN_LABELS[(i + 1) % 4];
      const distribution: Record<ScreenLabel, number> = {
        supports_text: 0,
        contradicts_text: 0,
        does_not_address: 0,
        insufficient_context: 0,
      };
      distribution[label] = 0.9;
      distribution[alt] = 0.1;
      return {
        pairId: `ece-${i}`,
        familyId: `ece-fam-${i % 20}`,
        goldLabel: label,
        status: 'evaluated',
        predictedLabel: label,
        distribution,
        observedServingModel: 'kev-4b-2026-11-01',
      };
    });
    const exactEceRes = scoreCalibrationDataset({ ...base, holdoutSplit: exactEceHoldout });
    expect(exactEceRes.report.ece.classwiseMean).toBeCloseTo(0.05, 12);
    expect(exactEceRes.record.gateFailures).not.toContain('ece_above_max');
    expect(exactEceRes.record.verdict).toBe('pass');

    // 2b. Exact-sum [0.10, 0.11, 0.68, 0.11] (float sum 1.0000000000000002) MUST NOT drop 0.10 into bin 0!
    // Verify 0.10 lands in binIndex 1 (0.1..0.2), NOT binIndex 0 (0.0..0.1).
    const binEdgeHoldout: CalibrationHoldoutItem[] = Array.from({ length: 240 }, (_, i) => {
      const fam = `edge-fam-${i % 12}`;
      const isA = i < 120;
      return {
        pairId: `edge-${i}`,
        familyId: fam,
        goldLabel: isA ? 'does_not_address' : 'supports_text',
        status: 'evaluated',
        predictedLabel: 'does_not_address',
        distribution: isA
          ? { supports_text: 0.10, contradicts_text: 0.11, does_not_address: 0.68, insufficient_context: 0.11 }
          : { supports_text: 0.09, contradicts_text: 0.11, does_not_address: 0.69, insufficient_context: 0.11 },
        observedServingModel: 'kev-4b-2026-11-01',
      };
    });
    const binEdgeRes = scoreCalibrationDataset({ ...base, holdoutSplit: binEdgeHoldout });
    const supportsBins = binEdgeRes.report.ece.classwise.find(c => c.label === 'supports_text')!.bins;
    expect(supportsBins[0].count).toBe(120); // 0.09 -> bin 0
    expect(supportsBins[1].count).toBe(120); // 0.10 -> bin 1 (NOT shifted into bin 0)
    expect(binEdgeRes.record.gateFailures).toContain('ece_above_max');

    // 2c. IEEE-754 0.8999999999999999 (where p * 10 === 9, yet p < 0.9) MUST land in bin 8 ([0.8, 0.9)), NOT bin 9.
    const subPointNine = 0.8999999999999999;
    const subPointNineHoldout: CalibrationHoldoutItem[] = Array.from({ length: 240 }, (_, i) => {
      const fam = `sub9-fam-${i % 12}`;
      const isA = i < 120;
      return {
        pairId: `sub9-${i}`,
        familyId: fam,
        goldLabel: isA ? 'supports_text' : 'does_not_address',
        status: 'evaluated',
        predictedLabel: isA ? 'supports_text' : 'supports_text',
        distribution: isA
          ? { supports_text: 0.9, contradicts_text: 0.04, does_not_address: 0.03, insufficient_context: 0.03 }
          : { supports_text: subPointNine, contradicts_text: 0.04, does_not_address: 0.03, insufficient_context: 1 - subPointNine - 0.07 },
        observedServingModel: 'kev-4b-2026-11-01',
      };
    });
    const subPointNineRes = scoreCalibrationDataset({ ...base, holdoutSplit: subPointNineHoldout });
    const sub9Bins = subPointNineRes.report.ece.classwise.find(c => c.label === 'supports_text')!.bins;
    expect(sub9Bins[8].count).toBe(120); // 0.8999999999999999 -> bin 8 [0.8, 0.9)
    expect(sub9Bins[9].count).toBe(120); // 0.9 -> bin 9 [0.9, 1.0]
    expect(subPointNineRes.record.gateFailures).toContain('ece_above_max');

    // 3. Valid distribution within 1e-6 tolerance ([1, 0, 0.0000009, 0]) renormalizes without throwing ZodError (Brier <= 2).
    const nearBoundaryDist = buildPassingPhase2Dataset({
      holdoutSplit: base.holdoutSplit.map((item, idx) =>
        idx === 0 && item.status === 'evaluated'
          ? {
            ...item,
            goldLabel: 'contradicts_text' as const,
            predictedLabel: 'supports_text' as const,
            distribution: { supports_text: 1, contradicts_text: 0, does_not_address: 0.0000009, insufficient_context: 0 },
          }
          : item,
      ),
    });
    const nearRes = scoreCalibrationDataset(nearBoundaryDist, { bootstrapReplicates: 200 });
    expect(nearRes.report.brier.model).toBeLessThanOrEqual(2);
    expect(MeasuredCalibrationRecordSchema.parse(nearRes.record)).toEqual(nearRes.record);

    // 4. Strict maximal choice rejects predictedLabel even 1e-13 below max.
    const slightlySubMax = {
      ...base,
      holdoutSplit: base.holdoutSplit.map((item, idx) =>
        idx === 0 && item.status === 'evaluated'
          ? {
            ...item,
            predictedLabel: 'contradicts_text' as const,
            distribution: {
              supports_text: 0.5 + 1e-13,
              contradicts_text: 0.5 - 1e-13,
              does_not_address: 0,
              insufficient_context: 0,
            },
          }
          : item,
      ),
    };
    expect(() => scoreCalibrationDataset(slightlySubMax)).toThrow(/non_maximal_prediction/);

    // 5. All 40 contradictions concentrated in 1 of 12 families FAILS insufficient_contradiction_family_support.
    const concentratedHoldout: CalibrationHoldoutItem[] = [];
    for (let i = 0; i < 40; i += 1) {
      concentratedHoldout.push({
        pairId: `conc-c-${i}`,
        familyId: 'fam-only-contradictions',
        goldLabel: 'contradicts_text',
        status: 'evaluated',
        predictedLabel: 'contradicts_text',
        distribution: { supports_text: 0.01, contradicts_text: 0.97, does_not_address: 0.01, insufficient_context: 0.01 },
        observedServingModel: 'kev-4b-2026-11-01',
      });
    }
    for (let i = 0; i < 165; i += 1) {
      const gold: ScreenLabel = i % 2 === 0 ? 'supports_text' : 'does_not_address';
      concentratedHoldout.push({
        pairId: `conc-o-${i}`,
        familyId: `fam-other-${(i % 11) + 1}`,
        goldLabel: gold,
        status: 'evaluated',
        predictedLabel: gold,
        distribution: {
          supports_text: gold === 'supports_text' ? 0.97 : 0.01,
          contradicts_text: 0.01,
          does_not_address: gold === 'does_not_address' ? 0.97 : 0.01,
          insufficient_context: 0.01,
        },
        observedServingModel: 'kev-4b-2026-11-01',
      });
    }
    const concRes = scoreCalibrationDataset({ ...base, holdoutSplit: concentratedHoldout }, { bootstrapReplicates: 200 });
    expect(concRes.record.verdict).toBe('fail');
    expect(concRes.report.endToEndDenominators.familiesWithContradictions).toBe(1);
    expect(concRes.record.gateFailures).toContain('insufficient_contradiction_family_support');
  });

  test('rejects dev/holdout family leakage, duplicate pairIds, invalid distributions, and non-maximal predictions', () => {
    const base = buildPassingPhase2Dataset();

    const leaked = {
      ...base,
      holdoutSplit: base.holdoutSplit.map((item, idx) =>
        idx === 0 ? { ...item, familyId: base.devSplit[0].familyId } : item,
      ),
    };
    expect(CalibrationDatasetSchema.safeParse(leaked).success).toBe(false);
    try {
      scoreCalibrationDataset(leaked);
      throw new Error('expected CalibrationValidationError');
    } catch (error) {
      expect(error).toBeInstanceOf(CalibrationValidationError);
      expect((error as CalibrationValidationError).code).toBe('dev_holdout_family_leakage');
    }

    const dupPair = {
      ...base,
      holdoutSplit: base.holdoutSplit.map((item, idx) =>
        idx === 0 ? { ...item, pairId: base.devSplit[0].pairId } : item,
      ),
    };
    expect(() => scoreCalibrationDataset(dupPair)).toThrow(/duplicate_pair_id/);

    const badDist = {
      ...base,
      holdoutSplit: base.holdoutSplit.map((item, idx) =>
        idx === 0 && item.status === 'evaluated'
          ? {
            ...item,
            distribution: { supports_text: 0.5, contradicts_text: 0.5, does_not_address: 0.5, insufficient_context: 0 },
          }
          : item,
      ),
    };
    expect(() => scoreCalibrationDataset(badDist)).toThrow(/invalid_distribution/);
  });

  test('fails cleanly on Brier >= baseline, serving model drift (without persisting raw drifted string in report), rubric mismatch, or all-unavailable', () => {
    const base = buildPassingPhase2Dataset();

    const worseThanBaseline: CalibrationDataset = {
      ...base,
      holdoutSplit: base.holdoutSplit.map(item =>
        item.status === 'evaluated'
          ? {
            ...item,
            predictedLabel: 'supports_text',
            distribution: { supports_text: 0.25, contradicts_text: 0.25, does_not_address: 0.25, insufficient_context: 0.25 },
          }
          : item,
      ),
    };
    const brierFail = scoreCalibrationDataset(worseThanBaseline, { bootstrapReplicates: 200 });
    expect(brierFail.record.verdict).toBe('fail');
    expect(brierFail.report.brier.model).toBeGreaterThanOrEqual(brierFail.report.brier.baseline);
    expect(brierFail.record.gateFailures).toEqual(
      expect.arrayContaining([
        'brier_not_below_baseline',
        'brier_delta_ci_not_below_zero',
        'contradiction_recall_below_floor',
        'false_support_above_ceiling',
      ]),
    );

    const driftedString = 'kev-4b-drifted-secret-2026-12-01';
    const driftedModel: CalibrationDataset = {
      ...base,
      holdoutSplit: base.holdoutSplit.map((item, idx) =>
        idx === 0 && item.status === 'evaluated'
          ? { ...item, observedServingModel: driftedString }
          : item,
      ),
    };
    const driftRes = scoreCalibrationDataset(driftedModel, { bootstrapReplicates: 200 });
    expect(driftRes.record.verdict).toBe('fail');
    expect(driftRes.report.servingModelAudit).toEqual({
      expectedServingModel: 'kev-4b-2026-11-01',
      allEvaluatedMatchExpected: false,
      mismatchCount: 1,
      distinctObservedCount: 2,
    });
    // Raw drifted serving model string must never leak into the report or record.
    expect(JSON.stringify(driftRes.report)).not.toContain(driftedString);
    expect(JSON.stringify(driftRes.record)).not.toContain(driftedString);
    expect(driftRes.record.gateFailures).toContain('serving_model_mismatch');

    const wrongRubric = { ...base, rubricDigest: '0'.repeat(64) };
    const rubricRes = scoreCalibrationDataset(wrongRubric, { bootstrapReplicates: 200 });
    expect(rubricRes.record.verdict).toBe('fail');
    expect(rubricRes.record.gateFailures).toContain('rubric_digest_mismatch');

    const allUnavailable: CalibrationDataset = {
      ...base,
      holdoutSplit: base.holdoutSplit.map(item => ({
        pairId: item.pairId,
        familyId: item.familyId,
        goldLabel: item.goldLabel,
        status: 'unavailable' as const,
        predictedLabel: null,
        distribution: null,
        reason: 'offline',
      })),
    };
    const unavailRes = scoreCalibrationDataset(allUnavailable, { bootstrapReplicates: 200 });
    expect(unavailRes.record.verdict).toBe('fail');
    expect(unavailRes.record.gateFailures).toEqual(
      expect.arrayContaining(['no_evaluated_pairs', 'ece_not_measured', 'brier_not_below_baseline']),
    );
  });

  test('CLI score runs strictly network-free in child process and enforces pass (0), gate-fail (1), path/UNC/Workbench/leakage refusals (2)', () => {
    const dir = makeTempDir();
    const passDatasetPath = path.join(dir, 'pass-dataset.json');
    const outReportPath = path.join(dir, 'report.json');
    const outRecordPath = path.join(dir, 'record.json');

    // Preload hook that throws if the child score process ever attempts any network call.
    const networkTrapPath = path.join(dir, 'network-trap.mjs');
    writeFileSync(
      networkTrapPath,
      [
        "import http from 'node:http';",
        "import https from 'node:https';",
        "import net from 'node:net';",
        "import dns from 'node:dns';",
        "const trip = name => () => { throw new Error('NETWORK_CALL_FORBIDDEN:' + name); };",
        "http.request = trip('http.request');",
        "https.request = trip('https.request');",
        "net.connect = trip('net.connect');",
        "net.createConnection = trip('net.createConnection');",
        "dns.lookup = trip('dns.lookup');",
        "globalThis.fetch = trip('fetch');",
      ].join('\n'),
      'utf8',
    );

    const passing = buildPassingPhase2Dataset();
    writeFileSync(passDatasetPath, JSON.stringify(passing, null, 2), 'utf8');

    const passRun = spawnSync(
      process.execPath,
      [
        '--import', pathToFileURL(networkTrapPath).href,
        CLI_SCRIPT_PATH,
        'score',
        '--dataset', passDatasetPath,
        '--protocol', PROTOCOL_PATH,
        '--out-report', outReportPath,
        '--out-record', outRecordPath,
      ],
      { encoding: 'utf8', cwd: REPO_ROOT, env: cleanCollectEnv() },
    );
    expect(passRun.stderr).toBe('');
    expect(passRun.status).toBe(0);
    const stdoutJson = JSON.parse(passRun.stdout);
    expect(stdoutJson.verdict).toBe('pass');
    expect(stdoutJson.protocolDigest).toBe(PINNED_PROTOCOL_SHA256);
    expect(stdoutJson.rubricVersion).toBe(1);
    expect(stdoutJson.rubricDigest).toBe(SCREEN_RUBRIC_DIGEST);

    const writtenRecord = MeasuredCalibrationRecordSchema.parse(JSON.parse(readFileSync(outRecordPath, 'utf8')));
    expect(writtenRecord.verdict).toBe('pass');
    expect(writtenRecord.reportDigest).toBe(stdoutJson.reportDigest);
    expect(writtenRecord.datasetDigest).toBe(contentDigest(passing));

    // CLI score refuses custom bootstrap seed/replicates flags
    const seedFlagRun = spawnSync(
      process.execPath,
      [CLI_SCRIPT_PATH, 'score', '--dataset', passDatasetPath, '--bootstrap-seed', 'gaming-seed'],
      { encoding: 'utf8', cwd: REPO_ROOT, env: cleanCollectEnv() },
    );
    expect(seedFlagRun.status).toBe(2);
    expect(JSON.parse(seedFlagRun.stderr).error).toBe('unknown_flag');

    // Failing Brier >= baseline dataset -> exit 1
    const failDatasetPath = path.join(dir, 'fail-dataset.json');
    const failing: CalibrationDataset = {
      ...passing,
      holdoutSplit: passing.holdoutSplit.map(item =>
        item.status === 'evaluated'
          ? {
            ...item,
            predictedLabel: 'supports_text',
            distribution: { supports_text: 0.25, contradicts_text: 0.25, does_not_address: 0.25, insufficient_context: 0.25 },
          }
          : item,
      ),
    };
    writeFileSync(failDatasetPath, JSON.stringify(failing, null, 2), 'utf8');
    const failRun = spawnSync(
      process.execPath,
      [CLI_SCRIPT_PATH, 'score', '--dataset', failDatasetPath],
      { encoding: 'utf8', cwd: REPO_ROOT, env: cleanCollectEnv() },
    );
    expect(failRun.status).toBe(1);
    expect(JSON.parse(failRun.stdout).gateFailures).toContain('brier_not_below_baseline');

    // Leaked family dataset -> exit 2
    const leakDatasetPath = path.join(dir, 'leak-dataset.json');
    const leaked = {
      ...passing,
      holdoutSplit: passing.holdoutSplit.map((item, idx) =>
        idx === 0 ? { ...item, familyId: passing.devSplit[0].familyId } : item,
      ),
    };
    writeFileSync(leakDatasetPath, JSON.stringify(leaked, null, 2), 'utf8');
    const leakRun = spawnSync(
      process.execPath,
      [CLI_SCRIPT_PATH, 'score', '--dataset', leakDatasetPath],
      { encoding: 'utf8', cwd: REPO_ROOT, env: cleanCollectEnv() },
    );
    expect(leakRun.status).toBe(2);
    expect(JSON.parse(leakRun.stderr).error).toBe('dev_holdout_family_leakage');

    // Refuses Workbench engagement & activity-log output paths -> exit 2
    for (const forbiddenName of [
      'demo.squire-engagement.private.json',
      'blueprint-session-activity.json',
      'blueprint-launch-activity.json',
    ]) {
      const badRun = spawnSync(
        process.execPath,
        [CLI_SCRIPT_PATH, 'score', '--dataset', passDatasetPath, '--out-record', path.join(dir, forbiddenName)],
        { encoding: 'utf8', cwd: REPO_ROOT, env: cleanCollectEnv() },
      );
      expect(badRun.status).toBe(2);
      expect(JSON.parse(badRun.stderr).error).toBe('forbidden_workbench_output_path');
    }

    // Refuses output path colliding with input (direct and hardlink) -> exit 2
    const collideRun = spawnSync(
      process.execPath,
      [CLI_SCRIPT_PATH, 'score', '--dataset', passDatasetPath, '--out-record', passDatasetPath],
      { encoding: 'utf8', cwd: REPO_ROOT, env: cleanCollectEnv() },
    );
    expect(collideRun.status).toBe(2);
    expect(JSON.parse(collideRun.stderr).error).toBe('output_path_collision');

    const hardlinkPath = path.join(dir, 'hardlink-dataset.json');
    linkSync(passDatasetPath, hardlinkPath);
    const hardlinkRun = spawnSync(
      process.execPath,
      [CLI_SCRIPT_PATH, 'score', '--dataset', passDatasetPath, '--out-record', hardlinkPath],
      { encoding: 'utf8', cwd: REPO_ROOT, env: cleanCollectEnv() },
    );
    expect(hardlinkRun.status).toBe(2);
    expect(JSON.parse(hardlinkRun.stderr).error).toBe('output_path_collision');

    // Refuses UNC network filesystem paths (standard and mixed leading separators) -> exit 2
    for (const uncPath of [
      '\\\\fileserver\\share\\dataset.json',
      '\\/fileserver\\share\\dataset.json',
      '/\\fileserver/share/dataset.json',
    ]) {
      const uncRun = spawnSync(
        process.execPath,
        [CLI_SCRIPT_PATH, 'score', '--dataset', uncPath],
        { encoding: 'utf8', cwd: REPO_ROOT, env: cleanCollectEnv() },
      );
      expect(uncRun.status).toBe(2);
      expect(JSON.parse(uncRun.stderr).error).toBe('forbidden_unc_path');
    }
  });

  test('calibration CLI runtime module closure stays outside contradiction screening and the Workbench', () => {
    // Every CLI spawn transpiles this closure with ts-node when dist/ is absent (as in the reviewer mirror),
    // so pulling in contradiction screening or Workbench modules multiplies the cost of each spawn.
    // Load the CLI's entry modules exactly as its loadBlueprintModule fallback does and read what Node loaded.
    const cliSource = readFileSync(CLI_SCRIPT_PATH, 'utf8').replace(/\r\n/g, '\n');
    expect(cliSource).toContain("require('ts-node').register({\n      transpileOnly: true,\n      project: path.join(REPO_ROOT, 'tsconfig.dev.json'),");
    const entries = [...new Set([...cliSource.matchAll(/loadBlueprintModule\('([^']+)'\)/g)].map(match => match[1]))];
    expect(entries).toContain('blueprint/ai/decisionClients');
    const probe = [
      "const path = require('node:path');",
      `const root = ${JSON.stringify(REPO_ROOT)};`,
      "require('ts-node').register({ transpileOnly: true, project: path.join(root, 'tsconfig.dev.json') });",
      `for (const entry of ${JSON.stringify(entries)}) require(path.join(root, 'src', entry + '.ts'));`,
      "const src = path.join(root, 'src') + path.sep;",
      // Read the cache on exit, after startup microtasks drain: transpiled import() defers its require().
      "process.on('exit', () => require('node:fs').writeSync(1, JSON.stringify(Object.keys(require.cache).filter(file => file.startsWith(src)).map(file => file.slice(src.length).split(path.sep).join('/')))));",
    ].join('\n');
    const run = spawnSync(process.execPath, ['-e', probe], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 120_000 });
    expect(run.status).toBe(0);
    const loaded = JSON.parse(run.stdout) as string[];
    expect(loaded).toContain('blueprint/ai/decisionClients.ts');
    expect(loaded.filter(file => file === 'blueprint/discovery/contradictions.ts' || file.startsWith('blueprint/workbench/'))).toEqual([]);
  }, 150_000);

  test('CLI collect fails closed on missing flags, diagnostics-unsafe env, hosted zero/slack spend, collisions, and preflight schema/secret errors', async () => {
    const dir = makeTempDir();
    const inputPath = path.join(dir, 'collect-input.json');
    const outputPath = path.join(dir, 'collected-dataset.json');
    const keyFilePath = path.join(dir, 'synthetic.key');
    const syntheticKey = 'example-key-placeholder-calib';
    writeFileSync(keyFilePath, `${syntheticKey}\n`, 'utf8');

    const validCollectInput = {
      corpusName: 'approved-synthetic-corpus',
      adjudication: {
        method: 'blinded_independent_dual_adjudication',
        hideModelOutputsAndGeneratorProse: true,
        tieBreakPolicy: 'recorded_independent_adjudicator_arbitration',
      },
      splitRule: {
        strategy: 'family_isolated_train_dev_vs_blind_holdout',
        groupingKey: 'engagement_and_source_family',
      },
      devSplit: [{ pairId: 'd-1', familyId: 'dev-f1', goldLabel: 'supports_text' }],
      holdoutRequests: [
        {
          pairId: 'h-1',
          familyId: 'ho-f1',
          goldLabel: 'contradicts_text',
          formulaCacheDependent: false,
          screenInput: {
            pairId: 'h-1',
            claim: 'Billing closes on day 5.',
            excerpt: {
              sourceId: 's01',
              passageId: 'p1',
              anchor: { kind: 'text', start: 0, end: 25 },
              text: 'Billing closes on day 15.',
            },
            context: [],
            gaps: [],
            gapsOmitted: 0,
            rubric: SCREEN_RUBRIC,
          },
        },
        {
          pairId: 'h-2',
          familyId: 'ho-f2',
          goldLabel: 'supports_text',
          formulaCacheDependent: false,
          screenInput: {
            pairId: 'h-2',
            claim: 'Invoices export daily.',
            excerpt: {
              sourceId: 's01',
              passageId: 'p2',
              anchor: { kind: 'text', start: 27, end: 49 },
              text: 'Invoices export daily.',
            },
            context: [],
            gaps: [],
            gapsOmitted: 0,
            rubric: SCREEN_RUBRIC,
          },
        },
      ],
    };
    writeFileSync(inputPath, JSON.stringify(validCollectInput, null, 2), 'utf8');

    const runCollectSync = (args: string[], extraEnv: Record<string, string | undefined> = {}) =>
      spawnSync(process.execPath, [CLI_SCRIPT_PATH, 'collect', ...args], {
        encoding: 'utf8',
        cwd: REPO_ROOT,
        env: cleanCollectEnv(extraEnv),
      });

    const baseFlags = [
      '--input', inputPath,
      '--output', outputPath,
      '--kind', 'local_decisions',
      '--endpoint', 'http://127.0.0.1:9999',
      '--expected-model', 'kev-4b-local',
    ];

    // 1-4. Missing required governance & budget flags
    expect(JSON.parse(runCollectSync([...baseFlags, '--acknowledge-calibration-amendment', '--max-requests', '10', '--max-spend-usd', '0']).stderr).error)
      .toBe('missing_corpus_authorization');
    expect(JSON.parse(runCollectSync([...baseFlags, '--corpus-authorization', 'approved-synthetic-corpus', '--max-requests', '10', '--max-spend-usd', '0']).stderr).error)
      .toBe('missing_amendment_acknowledgement');
    expect(JSON.parse(runCollectSync([...baseFlags, '--corpus-authorization', 'approved-synthetic-corpus', '--acknowledge-calibration-amendment', '--max-spend-usd', '0']).stderr).error)
      .toBe('missing_required_flag');
    expect(JSON.parse(runCollectSync([...baseFlags, '--corpus-authorization', 'approved-synthetic-corpus', '--acknowledge-calibration-amendment', '--max-requests', '10']).stderr).error)
      .toBe('missing_required_flag');

    // 5. Diagnostics-unsafe environment rejected before reading key/corpus
    expect(JSON.parse(runCollectSync(
      [...baseFlags, '--corpus-authorization', 'approved-synthetic-corpus', '--acknowledge-calibration-amendment', '--max-requests', '10', '--max-spend-usd', '0'],
      { NODE_DEBUG: 'http' },
    ).stderr).error).toBe('unsafe_diagnostics_environment');

    // 5b. Workbench engagement artifact rejected as --input in collect
    const wbInputPath = path.join(dir, 'sample.squire-engagement.private.json');
    writeFileSync(wbInputPath, JSON.stringify(validCollectInput), 'utf8');
    expect(JSON.parse(runCollectSync([
      '--input', wbInputPath,
      '--output', outputPath,
      '--kind', 'local_decisions',
      '--endpoint', 'http://127.0.0.1:9999',
      '--expected-model', 'kev-4b-local',
      '--corpus-authorization', 'approved-synthetic-corpus',
      '--acknowledge-calibration-amendment',
      '--max-requests', '10',
      '--max-spend-usd', '0',
    ]).stderr).error).toBe('forbidden_workbench_output_path');

    // 6. BLUEPRINT_AI_API_KEY env var rejected & --api-key CLI flag rejected
    expect(JSON.parse(runCollectSync(
      [...baseFlags, '--corpus-authorization', 'approved-synthetic-corpus', '--acknowledge-calibration-amendment', '--max-requests', '10', '--max-spend-usd', '0'],
      { BLUEPRINT_AI_API_KEY: 'example-key-placeholder-env' },
    ).stderr).error).toBe('forbidden_env_api_key');
    expect(JSON.parse(runCollectSync(
      [...baseFlags, '--corpus-authorization', 'approved-synthetic-corpus', '--acknowledge-calibration-amendment', '--max-requests', '10', '--max-spend-usd', '0', '--api-key', 'example-key-placeholder-cli'],
    ).stderr).error).toBe('forbidden_cli_secret');

    // 7. Hosted zero spend limit rejected; exact micro-dollar spend cap enforced with zero slack
    const hostedBase = [
      '--input', inputPath,
      '--output', outputPath,
      '--kind', 'openai_decisions',
      '--endpoint', 'https://api.openai.com',
      '--expected-model', 'gpt-decision-v1',
      '--corpus-authorization', 'approved-synthetic-corpus',
      '--acknowledge-calibration-amendment',
      '--max-requests', '10',
      '--api-key-file', keyFilePath,
    ];
    expect(JSON.parse(runCollectSync([...hostedBase, '--max-spend-usd', '0', '--estimated-cost-per-request-usd', '0.01']).stderr).error)
      .toBe('invalid_flag_value');
    expect(JSON.parse(runCollectSync([...hostedBase, '--max-spend-usd', '1', '--estimated-cost-per-request-usd', '0']).stderr).error)
      .toBe('invalid_flag_value');
    expect(JSON.parse(runCollectSync([...hostedBase, '--max-spend-usd', '0.000001', '--estimated-cost-per-request-usd', '0.000001']).stderr).error)
      .toBe('spend_budget_exceeded');

    // 8. Output path collision & Workbench activity-log paths rejected
    expect(JSON.parse(runCollectSync([
      '--input', inputPath, '--output', inputPath, '--kind', 'local_decisions', '--endpoint', 'http://127.0.0.1:9999',
      '--expected-model', 'kev-4b-local', '--corpus-authorization', 'approved-synthetic-corpus',
      '--acknowledge-calibration-amendment', '--max-requests', '10', '--max-spend-usd', '0',
    ]).stderr).error).toBe('output_path_collision');

    expect(JSON.parse(runCollectSync([
      '--input', inputPath, '--output', path.join(dir, 'blueprint-session-activity.json'), '--kind', 'local_decisions',
      '--endpoint', 'http://127.0.0.1:9999', '--expected-model', 'kev-4b-local', '--corpus-authorization', 'approved-synthetic-corpus',
      '--acknowledge-calibration-amendment', '--max-requests', '10', '--max-spend-usd', '0',
    ]).stderr).error).toBe('forbidden_workbench_output_path');

    // 9. Preflight corpus validation, outbound SecretRegistry scan, and live listener exclusion all fire with ZERO requests hitting loopback.
    let requestCount = 0;
    const server = http.createServer((_req, res) => {
      requestCount += 1;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    if (!address || typeof address === 'string') {
      server.close();
      throw new Error('failed to bind loopback port');
    }
    const endpoint = `http://127.0.0.1:${address.port}`;

    try {
      // 9a. Invalid adjudication (hideModelOutputsAndGeneratorProse: false) refused pre-dispatch
      const badAdjPath = path.join(dir, 'bad-adj.json');
      writeFileSync(badAdjPath, JSON.stringify({
        ...validCollectInput,
        adjudication: { ...validCollectInput.adjudication, hideModelOutputsAndGeneratorProse: false },
      }), 'utf8');
      const badAdjRes = await runAsyncCli([
        'collect', '--input', badAdjPath, '--output', outputPath, '--kind', 'local_decisions',
        '--endpoint', endpoint, '--expected-model', 'kev-4b-local',
        '--corpus-authorization', 'approved-synthetic-corpus', '--acknowledge-calibration-amendment',
        '--max-requests', '10', '--max-spend-usd', '0',
      ]);
      expect(badAdjRes.code).toBe(2);
      expect(JSON.parse(badAdjRes.stderr).error).toBe('invalid_collect_input');
      expect(requestCount).toBe(0);

      // 9b. Malformed screenInput.claim (non-string) refused pre-dispatch
      const badClaimPath = path.join(dir, 'bad-claim.json');
      writeFileSync(badClaimPath, JSON.stringify({
        ...validCollectInput,
        holdoutRequests: [
          {
            ...validCollectInput.holdoutRequests[0],
            screenInput: { ...validCollectInput.holdoutRequests[0].screenInput, claim: 42 },
          },
        ],
      }), 'utf8');
      const badClaimRes = await runAsyncCli([
        'collect', '--input', badClaimPath, '--output', outputPath, '--kind', 'local_decisions',
        '--endpoint', endpoint, '--expected-model', 'kev-4b-local',
        '--corpus-authorization', 'approved-synthetic-corpus', '--acknowledge-calibration-amendment',
        '--max-requests', '10', '--max-spend-usd', '0',
      ]);
      expect(badClaimRes.code).toBe(2);
      expect(JSON.parse(badClaimRes.stderr).error).toBe('invalid_collect_input');
      expect(requestCount).toBe(0);

      // 9c. Outbound secret inside pairId refused pre-dispatch WITHOUT echoing key in stderr
      const secretLeakPath = path.join(dir, 'secret-leak.json');
      writeFileSync(secretLeakPath, JSON.stringify({
        ...validCollectInput,
        holdoutRequests: [
          {
            ...validCollectInput.holdoutRequests[0],
            pairId: syntheticKey,
            screenInput: {
              ...validCollectInput.holdoutRequests[0].screenInput,
              pairId: syntheticKey,
              claim: `Leaked key ${syntheticKey} inside claim.`,
            },
          },
        ],
      }), 'utf8');
      const leakRes = await runAsyncCli([
        'collect', '--input', secretLeakPath, '--output', outputPath, '--kind', 'local_decisions',
        '--endpoint', endpoint, '--expected-model', 'kev-4b-local',
        '--api-key-file', keyFilePath,
        '--corpus-authorization', 'approved-synthetic-corpus', '--acknowledge-calibration-amendment',
        '--max-requests', '10', '--max-spend-usd', '0',
      ]);
      expect(leakRes.code).toBe(2);
      expect(JSON.parse(leakRes.stderr).error).toBe('secret_detected_outbound');
      expect(leakRes.stderr).not.toContain(syntheticKey);
      expect(requestCount).toBe(0);

      // 9c-ii. Host-impossible screenInput (context includes excerpt passageId, or text anchor span mismatch) refused pre-dispatch
      const badCtxPath = path.join(dir, 'bad-ctx.json');
      writeFileSync(badCtxPath, JSON.stringify({
        ...validCollectInput,
        holdoutRequests: [
          {
            ...validCollectInput.holdoutRequests[0],
            screenInput: {
              ...validCollectInput.holdoutRequests[0].screenInput,
              context: [{ passageId: 'p1', text: 'Duplicate excerpt passageId' }],
            },
          },
        ],
      }), 'utf8');
      const badCtxRes = await runAsyncCli([
        'collect', '--input', badCtxPath, '--output', outputPath, '--kind', 'local_decisions',
        '--endpoint', endpoint, '--expected-model', 'kev-4b-local',
        '--corpus-authorization', 'approved-synthetic-corpus', '--acknowledge-calibration-amendment',
        '--max-requests', '10', '--max-spend-usd', '0',
      ]);
      expect(badCtxRes.code).toBe(2);
      expect(JSON.parse(badCtxRes.stderr).error).toBe('invalid_collect_input');
      expect(requestCount).toBe(0);

      const badSpanPath = path.join(dir, 'bad-span.json');
      writeFileSync(badSpanPath, JSON.stringify({
        ...validCollectInput,
        holdoutRequests: [
          {
            ...validCollectInput.holdoutRequests[0],
            screenInput: {
              ...validCollectInput.holdoutRequests[0].screenInput,
              excerpt: {
                ...validCollectInput.holdoutRequests[0].screenInput.excerpt,
                anchor: { kind: 'text', start: 0, end: 99 },
              },
            },
          },
        ],
      }), 'utf8');
      const badSpanRes = await runAsyncCli([
        'collect', '--input', badSpanPath, '--output', outputPath, '--kind', 'local_decisions',
        '--endpoint', endpoint, '--expected-model', 'kev-4b-local',
        '--corpus-authorization', 'approved-synthetic-corpus', '--acknowledge-calibration-amendment',
        '--max-requests', '10', '--max-spend-usd', '0',
      ]);
      expect(badSpanRes.code).toBe(2);
      expect(JSON.parse(badSpanRes.stderr).error).toBe('invalid_collect_input');
      expect(requestCount).toBe(0);

      // 9c-iii. Missing explicit formulaCacheDependent boolean rejected pre-dispatch
      const missingFormulaFlagPath = path.join(dir, 'missing-formula-flag.json');
      const { formulaCacheDependent: _omitFlag, ...itemWithoutFormulaFlag } = validCollectInput.holdoutRequests[0];
      void _omitFlag;
      writeFileSync(missingFormulaFlagPath, JSON.stringify({
        ...validCollectInput,
        holdoutRequests: [itemWithoutFormulaFlag],
      }), 'utf8');
      const missingFormulaRes = await runAsyncCli([
        'collect', '--input', missingFormulaFlagPath, '--output', outputPath, '--kind', 'local_decisions',
        '--endpoint', endpoint, '--expected-model', 'kev-4b-local',
        '--corpus-authorization', 'approved-synthetic-corpus', '--acknowledge-calibration-amendment',
        '--max-requests', '10', '--max-spend-usd', '0',
      ]);
      expect(missingFormulaRes.code).toBe(2);
      expect(JSON.parse(missingFormulaRes.stderr).error).toBe('invalid_collect_input');
      expect(requestCount).toBe(0);

      // 9c-iv. Malformed JSON and unrecognized strict-object key names never echo secret values in stderr
      const badJsonSecretPath = path.join(dir, 'bad-json-secret.json');
      writeFileSync(badJsonSecretPath, `{ broken ${syntheticKey} }`, 'utf8');
      const badJsonSecretRes = await runAsyncCli([
        'collect', '--input', badJsonSecretPath, '--output', outputPath, '--kind', 'local_decisions',
        '--endpoint', endpoint, '--expected-model', 'kev-4b-local',
        '--corpus-authorization', 'approved-synthetic-corpus', '--acknowledge-calibration-amendment',
        '--max-requests', '10', '--max-spend-usd', '0',
      ]);
      expect(badJsonSecretRes.code).toBe(2);
      expect(JSON.parse(badJsonSecretRes.stderr).error).toBe('invalid_json');
      expect(badJsonSecretRes.stderr).not.toContain(syntheticKey);
      expect(requestCount).toBe(0);

      const badKeySecretPath = path.join(dir, 'bad-key-secret.json');
      writeFileSync(badKeySecretPath, JSON.stringify({
        ...validCollectInput,
        adjudication: {
          ...validCollectInput.adjudication,
          [syntheticKey]: 'unexpected',
        },
      }), 'utf8');
      const badKeySecretRes = await runAsyncCli([
        'collect', '--input', badKeySecretPath, '--output', outputPath, '--kind', 'local_decisions',
        '--endpoint', endpoint, '--expected-model', 'kev-4b-local',
        '--corpus-authorization', 'approved-synthetic-corpus', '--acknowledge-calibration-amendment',
        '--max-requests', '10', '--max-spend-usd', '0',
      ]);
      expect(badKeySecretRes.code).toBe(2);
      expect(JSON.parse(badKeySecretRes.stderr).error).toBe('invalid_collect_input');
      expect(badKeySecretRes.stderr).not.toContain(syntheticKey);
      expect(requestCount).toBe(0);

      // 9d. Live Workbench/Practice listener port refused before connect
      const unregister = await registerListener(address.port);
      try {
        const listenerRes = await runAsyncCli([
          'collect', '--input', inputPath, '--output', outputPath, '--kind', 'local_decisions',
          '--endpoint', endpoint, '--expected-model', 'kev-4b-local',
          '--corpus-authorization', 'approved-synthetic-corpus', '--acknowledge-calibration-amendment',
          '--max-requests', '10', '--max-spend-usd', '0',
        ]);
        expect(listenerRes.code).toBe(2);
        expect(JSON.parse(listenerRes.stderr).error).toBe('forbidden_workbench_listener_port');
        expect(requestCount).toBe(0);
      } finally {
        await unregister();
      }
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  test('CLI collect records observedServingModel, supports missed/abstained roster, discards key-echo responses, and feeds offline CLI score', async () => {
    const dir = makeTempDir();
    const inputPath = path.join(dir, 'loopback-input.json');
    const datasetPath = path.join(dir, 'loopback-dataset.json');
    const reportPath = path.join(dir, 'loopback-report.json');
    const recordPath = path.join(dir, 'loopback-record.json');
    const keyFilePath = path.join(dir, 'local.key');
    const localKey = 'example-key-placeholder-local';
    writeFileSync(keyFilePath, `${localKey}\n`, 'utf8');

    let requestCount = 0;

    const server = http.createServer((req, res) => {
      requestCount += 1;
      const chunks: Buffer[] = [];
      req.on('data', chunk => chunks.push(chunk as Buffer));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          model: string;
          questions: Record<string, unknown>;
        };
        const pairId = Object.keys(body.questions)[0];
        // Pair h-3 echoes the registered key in body.model — inbound scanSink must discard it!
        const returnedModel = pairId === 'h-3' ? localKey : 'kev-4b-exact-rev-20261208';
        const chosen: ScreenLabel = pairId === 'h-1' ? 'contradicts_text' : 'supports_text';
        const probs: Record<ScreenLabel, number> = {
          supports_text: chosen === 'supports_text' ? 0.94 : 0.02,
          contradicts_text: chosen === 'contradicts_text' ? 0.94 : 0.02,
          does_not_address: 0.02,
          insufficient_context: 0.02,
        };
        const payload = JSON.stringify({
          model: returnedModel,
          answers: {
            [pairId]: {
              type: 'choice',
              choice: chosen,
              confidence: 0.94,
              probabilities: probs,
            },
          },
          usage: { input_tokens: 100, output_tokens: 4 },
        });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(payload);
      });
    });

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    if (!address || typeof address === 'string') {
      server.close();
      throw new Error('failed to bind ephemeral loopback port');
    }
    const endpoint = `http://127.0.0.1:${address.port}`;

    try {
      const collectInput = {
        corpusName: 'loopback-smoke-corpus',
        adjudication: {
          method: 'blinded_independent_dual_adjudication',
          hideModelOutputsAndGeneratorProse: true,
          tieBreakPolicy: 'recorded_independent_adjudicator_arbitration',
        },
        splitRule: {
          strategy: 'family_isolated_train_dev_vs_blind_holdout',
          groupingKey: 'engagement_and_source_family',
        },
        devSplit: [
          { pairId: 'd-1', familyId: 'dev-f1', goldLabel: 'supports_text' },
          { pairId: 'd-2', familyId: 'dev-f1', goldLabel: 'contradicts_text' },
        ],
        holdoutRequests: [
          {
            pairId: 'h-1',
            familyId: 'ho-f1',
            goldLabel: 'contradicts_text',
            formulaCacheDependent: false,
            screenInput: {
              pairId: 'h-1',
              claim: 'Cutoff is Friday.',
              excerpt: {
                sourceId: 's01',
                passageId: 'p1',
                anchor: { kind: 'text', start: 0, end: 17 },
                text: 'Cutoff is Monday.',
              },
              context: [],
              gaps: [],
              gapsOmitted: 0,
              rubric: SCREEN_RUBRIC,
            },
          },
          {
            pairId: 'h-2',
            familyId: 'ho-f2',
            goldLabel: 'supports_text',
            formulaCacheDependent: false,
            screenInput: {
              pairId: 'h-2',
              claim: 'Exports run nightly.',
              excerpt: {
                sourceId: 's01',
                passageId: 'p2',
                anchor: { kind: 'text', start: 19, end: 39 },
                text: 'Exports run nightly.',
              },
              context: [],
              gaps: [],
              gapsOmitted: 0,
              rubric: SCREEN_RUBRIC,
            },
          },
          {
            pairId: 'h-3',
            familyId: 'ho-f3',
            goldLabel: 'supports_text',
            formulaCacheDependent: false,
            screenInput: {
              pairId: 'h-3',
              claim: 'Echo key test.',
              excerpt: {
                sourceId: 's01',
                passageId: 'p3',
                anchor: { kind: 'text', start: 41, end: 55 },
                text: 'Echo key test.',
              },
              context: [],
              gaps: [],
              gapsOmitted: 0,
              rubric: SCREEN_RUBRIC,
            },
          },
          // Formula-cache-dependent pair: decisive supports_text answer must be withheld as unavailable (formula_cache_unverified)
          {
            pairId: 'h-6',
            familyId: 'ho-f5',
            goldLabel: 'supports_text',
            formulaCacheDependent: true,
            screenInput: {
              pairId: 'h-6',
              claim: 'Total equals 100.',
              excerpt: {
                sourceId: 's01',
                passageId: 'p6',
                anchor: { kind: 'text', start: 56, end: 73 },
                text: 'Total equals 100.',
              },
              context: [],
              gaps: [
                {
                  code: 'formula_not_evaluated',
                  anchor: { kind: 'text', start: 56, end: 73 },
                  note: 'These cells hold formula results cached by the authoring application. The formulas were not evaluated, so the values may be stale.',
                },
              ],
              gapsOmitted: 0,
              rubric: SCREEN_RUBRIC,
            },
          },
          // Upstream non-dispatched holdout roster entries (must not hit the wire)
          {
            pairId: 'h-4',
            familyId: 'ho-f4',
            goldLabel: 'contradicts_text',
            status: 'missed',
            reason: 'retrieval_overflow',
          },
          {
            pairId: 'h-5',
            familyId: 'ho-f4',
            goldLabel: 'does_not_address',
            status: 'abstained',
            reason: 'upstream_abstain',
          },
        ],
      };
      writeFileSync(inputPath, JSON.stringify(collectInput, null, 2), 'utf8');

      const collectRes = await runAsyncCli([
        'collect',
        '--input', inputPath,
        '--output', datasetPath,
        '--corpus-authorization', 'loopback-smoke-corpus',
        '--acknowledge-calibration-amendment',
        '--max-requests', '4',
        '--max-spend-usd', '0',
        '--kind', 'local_decisions',
        '--endpoint', endpoint,
        '--expected-model', 'kev-4b-exact-rev-20261208',
        '--api-key-file', keyFilePath,
      ]);

      expect(collectRes.stderr).toBe('');
      expect(collectRes.code).toBe(0);
      // Only the 4 dispatchable items hit the wire; missed/abstained roster items did not.
      expect(requestCount).toBe(4);

      const collectOut = JSON.parse(collectRes.stdout);
      expect(collectOut.ok).toBe(true);
      expect(collectOut.holdoutPairs).toBe(6);
      expect(collectOut.evaluatedPairs).toBe(2);

      const rawDatasetText = readFileSync(datasetPath, 'utf8');
      expect(rawDatasetText).not.toContain(localKey);
      const collectedDataset = CalibrationDatasetSchema.parse(JSON.parse(rawDatasetText));
      expect(collectedDataset.endpoint).toBe(endpoint);
      expect(collectedDataset.rubricDigest).toBe(SCREEN_RUBRIC_DIGEST);

      const byId = Object.fromEntries(collectedDataset.holdoutSplit.map(entry => [entry.pairId, entry]));
      expect(byId['h-1'].status).toBe('evaluated');
      expect(byId['h-2'].status).toBe('evaluated');
      expect(byId['h-3']).toMatchObject({ status: 'unavailable', reason: 'secret_detected_in_response' });
      expect(byId['h-4']).toMatchObject({ status: 'missed', reason: 'retrieval_overflow' });
      expect(byId['h-5']).toMatchObject({ status: 'abstained', reason: 'upstream_abstain' });
      expect(byId['h-6']).toMatchObject({ status: 'unavailable', reason: 'formula_cache_unverified' });

      // Feed the collected dataset straight into the strictly network-free CLI `score` subcommand!
      const scoreRes = await runAsyncCli([
        'score',
        '--dataset', datasetPath,
        '--protocol', PROTOCOL_PATH,
        '--out-report', reportPath,
        '--out-record', recordPath,
      ]);
      // Smoke corpus has 6 holdout pairs (< 200 min), so score exits 1 cleanly with bound report + record.
      expect(scoreRes.code).toBe(1);
      const scoreOut = JSON.parse(scoreRes.stdout);
      expect(scoreOut.verdict).toBe('fail');
      expect(scoreOut.datasetDigest).toBe(collectOut.datasetDigest);
      expect(scoreOut.protocolDigest).toBe(PINNED_PROTOCOL_SHA256);
      expect(scoreOut.endpoint).toBe(endpoint);
      expect(scoreOut.expectedServingModel).toBe('kev-4b-exact-rev-20261208');
      expect(scoreOut.rubricDigest).toBe(SCREEN_RUBRIC_DIGEST);

      const scoredReport = JSON.parse(readFileSync(reportPath, 'utf8'));
      expect(scoredReport.endToEndDenominators).toMatchObject({
        total: 6,
        evaluated: 2,
        abstained: 1,
        unavailable: 2,
        missed: 1,
        goldContradictionsTotal: 2,
        goldContradictionsEvaluated: 1,
        goldContradictionsMissed: 1,
      });
      // 1 of 2 gold contradictions matched (h-4 was missed -> counted in denominator!)
      expect(scoredReport.contradictionRecall).toEqual({ numerator: 1, denominator: 2, rate: 0.5 });

      const scoredRecord = MeasuredCalibrationRecordSchema.parse(JSON.parse(readFileSync(recordPath, 'utf8')));
      expect(scoredRecord.datasetDigest).toBe(collectOut.datasetDigest);
      expect(scoredRecord.protocolDigest).toBe(PINNED_PROTOCOL_SHA256);
      expect(SCREEN_LABELS).toHaveLength(4);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});
