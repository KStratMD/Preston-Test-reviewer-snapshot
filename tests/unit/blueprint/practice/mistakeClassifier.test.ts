import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createActivityLog } from '../../../../src/blueprint/ai/activity';
import { createAuthorityStore } from '../../../../src/blueprint/ai/authority';
import { createSecretRegistry } from '../../../../src/blueprint/ai/credentials';
import { canonicalDestination, type RoleBinding } from '../../../../src/blueprint/ai/destination';
import { createDispatchState } from '../../../../src/blueprint/ai/dispatch';
import { serializeTurn } from '../../../../src/blueprint/ai/generator';
import { A7_LIMITS } from '../../../../src/blueprint/ai/limits';
import { createPreferences } from '../../../../src/blueprint/ai/preferences';
import { createProbeController } from '../../../../src/blueprint/ai/probes';
import { createReceiptStore, type PreviewHandle, type SingleCallReceipt } from '../../../../src/blueprint/ai/receipts';
import { createLedger, type SpendCaps } from '../../../../src/blueprint/ai/spend';
import {
  buildMistakeClassifierTurn, checkSolution, mistakeRubricDigest, projectMistakeClassifier,
  validateCoach, validateMistakeClassifierOutput, validateMistakeClassifierProjection,
  type MistakeClassificationView,
} from '../../../../src/blueprint/practice/coach';
import {
  createPracticeCoachHost, isPracticeMistakeClassifierEnabled, practiceAiAction, verifiedServingModel,
  type ClassifierPreviewManifest,
} from '../../../../src/blueprint/practice/coachHost';
import { approvedGraderCriteria, assessTask } from '../../../../src/blueprint/practice/grader';
import {
  PRACTICE_CLASSIFIER_CALIBRATION_MANIFEST_ENV, PRACTICE_CLASSIFIER_CALIBRATION_MANIFEST_SHA256_ENV, PRACTICE_UNAIDED_EVALUATION_ENV,
  UNAIDED_EVALUATION_POLICY, isPracticeUnaidedEvaluationEnabled,
  assertUnaidedEvaluationPolicy, evaluateMistakeCalibration, evaluateUnaidedOutcomeStudy,
  loadTrustedCalibrationManifest, verifyMistakeCalibrationManifest,
  type MistakeCalibrationExample, type MistakeCalibrationManifestEntry, type UnaidedOutcomeTrial,
} from '../../../../src/blueprint/practice/mistakeCalibration';
import {
  DEFAULT_SCENARIO_DIR, MISTAKE_UNCLASSIFIED, NEUTRAL_CLASSIFIER_LESSON_SUMMARY, NEUTRAL_GENERIC_LESSON_HINT,
  SCENARIO_SUFFIX, containsTaskHint, findTask, genericLessonHint, loadScenarioRepository, parseScenario, publicTask,
  publicTaskFor, safeClassifierLesson, taskMistakeBuckets, type Scenario,
} from '../../../../src/blueprint/practice/scenario';
import { createPracticeServer } from '../../../../src/blueprint/practice/server';
import {
  attemptFrom, initialState, proposeAnswers, proposeDocument, taskProgress,
  type PracticeSession,
} from '../../../../src/blueprint/practice/sessions';
import { applyEdit, defaultAuthoringDeps } from '../../../../src/blueprint/engagement/authoring';

const MODEL = 'practice-classifier-fixture';
const AI_BASE = '/api/practice/ai/';
const repository = loadScenarioRepository(undefined, { includeD2: true });

function installed(id = 'order-to-cash-discovery'): Scenario {
  const scenario = repository.latest(id);
  if (!scenario) throw new Error(`missing scenario ${id}`);
  return scenario;
}

function portOf(server: http.Server): number {
  return (server.address() as AddressInfo).port;
}

async function listen(server: http.Server, event = 'listening'): Promise<number> {
  const ready = once(server, event);
  server.listen(0, '127.0.0.1');
  await ready;
  return portOf(server);
}

async function stop(server: http.Server): Promise<void> {
  if (!server.listening) return;
  server.closeAllConnections();
  await new Promise<void>(done => server.close(() => done()));
}

async function eventually(predicate: () => boolean): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error('bounded condition not reached');
}

type JsonBody = {
  ok?: boolean;
  error?: string;
  fallbackHint?: string;
  session?: { sessionId: string; epoch: number; revision: number; coachEvidenceGen: number };
  generator?: RoleBinding;
  classifierEnabled?: boolean;
  classifierAcknowledged?: boolean;
  preview?: PreviewHandle;
  manifest?: ClassifierPreviewManifest;
  classification?: MistakeClassificationView & { handle: string; provider: string; model: string; rationale?: string };
  assessment?: { taskId: string; passed: boolean; criteria: Array<{ id: string; status: string }> };
  assessments?: Array<{ taskId: string; passed: boolean; criteria: Array<{ id: string; status: string }> }>;
  lesson?: {
    currentTaskId: string;
    tasks: Array<{ id: string; classifierSupported?: boolean }>;
    progress: Array<{ taskId: string; current: string; totalAttempts: number; hintsUsed: number; assisted: boolean }>;
  };
  bytes?: string;
};

async function httpCall(port: number, route: string, body?: unknown, extra: Record<string, string | undefined> = {}) {
  const outgoing = body === undefined ? '' : JSON.stringify(body);
  const headers: Record<string, string> = {
    Host: `127.0.0.1:${port}`,
    ...(body === undefined ? {} : {
      Origin: `http://127.0.0.1:${port}`,
      'Content-Type': 'application/json',
      'Content-Length': String(Buffer.byteLength(outgoing)),
      'Sec-Fetch-Site': 'same-origin',
    }),
  };
  for (const [name, value] of Object.entries(extra)) {
    if (value === undefined) delete headers[name];
    else headers[name] = value;
  }
  const result = await new Promise<{ status: number; text: string }>((accept, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, path: route, method: body === undefined ? 'GET' : 'POST', headers, agent: false,
    }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => accept({ status: res.statusCode ?? 0, text }));
    });
    req.setTimeout(5_000, () => req.destroy(new Error('fixture request timed out')));
    req.on('error', reject);
    req.end(outgoing);
  });
  return { ...result, get body(): JsonBody { return JSON.parse(result.text) as JsonBody; } };
}

async function openLearner(port: number, startBody: Record<string, unknown> = { scenarioId: 'order-to-cash-discovery', path: 'discovery' }) {
  const home = await httpCall(port, '/');
  const token = home.text.match(/<meta name="practice-token" content="([a-f0-9]{64})">/)?.[1];
  if (!token) throw new Error('missing practice token');
  const headers = { 'X-Practice-Token': token };
  const created = await httpCall(port, '/api/practice/sessions', startBody, headers);
  if (created.status !== 200 || !created.body.session) throw new Error(`open failed: ${created.text}`);
  const opened = created.body.session;
  const authorized = { ...headers, 'X-Practice-Session': opened.sessionId };
  return {
    homeHtml: home.text,
    opened,
    lesson: created.body.lesson!,
    authorized,
    call: (route: string, body: unknown) => httpCall(port, AI_BASE + route, body, authorized),
    conventional: (route: string, body?: unknown) =>
      httpCall(port, `/api/practice/sessions/${opened.sessionId}${route ? '/' + route : ''}`, body, authorized),
  };
}

function createClassifierPeer(replyFn: () => { model?: string; content: string; status?: number }) {
  const received: Array<{ text: string; send(): void }> = [];
  let hold = false;
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const text = Buffer.concat(chunks).toString('utf8');
    const send = () => {
      const next = replyFn();
      res.writeHead(next.status ?? 200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        model: next.model ?? MODEL,
        choices: [{ index: 0, message: { role: 'assistant', content: next.content }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 18, completion_tokens: 12 },
      }));
    };
    received.push({ text, send });
    if (!hold) send();
  });
  return { server, received, hold: () => { hold = true; }, unhold: () => { hold = false; } };
}

function makeSession(scenario: Scenario, taskId = scenario.tasks[0].id): PracticeSession {
  const state = initialState(scenario);
  state.progress.currentTaskId = taskId;
  state.epoch = 4;
  return {
    id: 'session-fixture-classifier',
    scenario,
    restored: false,
    state,
    evidenceGen: 2,
    dirty: false,
    lastActivity: 0,
    technicalChecks: {},
    packages: {},
    simulations: {},
    opTicket: 0,
    latestTicket: {},
    released: false,
  };
}

async function runLiveCheck(session: PracticeSession): Promise<void> {
  const taskId = session.state.progress.currentTaskId;
  const answers = taskProgress(session.state, taskId).answers;
  const assessment = await assessTask(session.scenario, session.state.document, taskId, answers, {});
  const attempt = attemptFrom(session.scenario, assessment, {
    at: '2026-12-08T12:00:00.000Z',
    epoch: session.state.epoch,
    evidenceGen: session.evidenceGen,
    answers,
    hintsUsed: 0,
    assisted: false,
  });
  session.state.progress.tasks[taskId] = {
    ...taskProgress(session.state, taskId),
    attempts: [attempt],
    totalAttempts: taskProgress(session.state, taskId).totalAttempts + 1,
  };
  session.latestAssessment = assessment;
  session.latestAssessments = {
    ...(session.latestAssessments ?? {}),
    [taskId]: { assessment, epoch: session.state.epoch, evidenceGen: session.evidenceGen },
  };
}

function calibratedEntryFor(endpoint: string, scenario: Scenario, taskId: string, overrides: Partial<MistakeCalibrationManifestEntry> = {}): MistakeCalibrationManifestEntry {
  const task = findTask(scenario, taskId)!;
  const buckets = taskMistakeBuckets(scenario, task);
  return {
    endpoint,
    reportedModel: MODEL,
    taskId,
    rubricVersion: 1,
    rubricDigest: mistakeRubricDigest(scenario, task, buckets),
    datasetDigest: 'd'.repeat(64),
    minConfidence: 0.65,
    holdoutFamilies: ['family-holdout-a', 'family-holdout-b'],
    holdoutSampleCount: 24,
    coverage: 0.9,
    ece: 0.02,
    brierScore: 0.08,
    baselineBrierScore: 0.22,
    nonAbstainedPrecision: 0.9,
    solutionLeakCount: 0,
    unaidedTransferPassed: true,
    unaidedAccuracyLift: 0.25,
    unaidedViolationCount: 0,
    passed: true,
    ...overrides,
  };
}

describe('PR 3A mistakeBuckets schema validation, solution-screened fallback & rubric digest', () => {
  const scenarioFile = join(DEFAULT_SCENARIO_DIR, `order-to-cash-discovery${SCENARIO_SUFFIX}`);

  async function loadRawC1(): Promise<Record<string, unknown>> {
    return JSON.parse(await fs.readFile(scenarioFile, 'utf8')) as Record<string, unknown>;
  }

  test('accepts valid inline mistakeBuckets on C1 tasks and keeps bucket prose out of publicTask()', async () => {
    const raw = await loadRawC1();
    const tasks = raw.tasks as Array<Record<string, unknown>>;
    tasks[0].mistakeBuckets = [
      {
        id: 'custom-purpose-gap',
        label: 'Purpose not filled in',
        description: 'The engagement purpose criterion failed.',
        criterionIds: ['purpose-recorded'],
        feedbackReasons: ['empty'],
        hint: 'Add a short business purpose in the Engagement section.',
      },
    ];
    const parsed = parseScenario(JSON.stringify(raw));
    const task = parsed.tasks[0];
    expect(taskMistakeBuckets(parsed, task)).toEqual(tasks[0].mistakeBuckets);
    expect(Object.isFrozen(task.mistakeBuckets?.[0])).toBe(true);
    expect(publicTaskFor(parsed, task).classifierSupported).toBe(true);
    const pub = JSON.stringify(publicTask(task));
    expect(pub).not.toContain('mistakeBuckets');
    expect(pub).not.toContain('custom-purpose-gap');
    expect(pub).not.toContain('Add a short business purpose');
  });

  test.each<[string, (tasks: Array<Record<string, unknown>>) => void, RegExp]>([
    ['reserved unclassified bucket id', tasks => {
      tasks[0].mistakeBuckets = [{ id: MISTAKE_UNCLASSIFIED, label: 'Reserved', description: 'Bad', criterionIds: ['purpose-recorded'], hint: 'Hint' }];
    }, /reserved id unclassified/],
    ['duplicate bucket id', tasks => {
      const bucket = { id: 'dup-bucket', label: 'A', description: 'Desc', criterionIds: ['purpose-recorded'], hint: 'Hint' };
      tasks[0].mistakeBuckets = [bucket, { ...bucket, label: 'B' }];
    }, /duplicate mistake bucket/],
    ['unknown criterion id', tasks => {
      tasks[0].mistakeBuckets = [{ id: 'bad-crit', label: 'A', description: 'Desc', criterionIds: ['nonexistent-criterion'], hint: 'Hint' }];
    }, /references unknown criterion/],
    ['duplicate criterion id inside bucket', tasks => {
      tasks[0].mistakeBuckets = [{ id: 'dup-crit', label: 'A', description: 'Desc', criterionIds: ['purpose-recorded', 'purpose-recorded'], hint: 'Hint' }];
    }, /duplicate mistake bucket criterion/],
    ['duplicate feedbackReason inside bucket', tasks => {
      tasks[0].mistakeBuckets = [{ id: 'dup-fb', label: 'A', description: 'Desc', criterionIds: ['purpose-recorded'], feedbackReasons: ['empty', 'empty'], hint: 'Hint' }];
    }, /duplicate mistake bucket feedback reason/],
    ['bucket description repeats an authored hint', tasks => {
      const hints = tasks[0].hints as string[];
      tasks[0].mistakeBuckets = [{ id: 'hint-copy', label: 'A', description: `Remember: ${hints[0]}`, criterionIds: ['purpose-recorded'], hint: 'Hint' }];
    }, /repeats an authored hint/],
    ['bucket label repeats an authored hint', tasks => {
      const hints = tasks[0].hints as string[];
      tasks[0].mistakeBuckets = [{ id: 'hint-label', label: hints[0].toUpperCase(), description: 'Desc', criterionIds: ['purpose-recorded'], hint: 'Hint' }];
    }, /repeats an authored hint/],
    ['undeclared extra field on bucket', tasks => {
      tasks[0].mistakeBuckets = [{ id: 'extra', label: 'A', description: 'Desc', criterionIds: ['purpose-recorded'], hint: 'Hint', script: 'bad' }];
    }, /schema/],
    ['empty criterionIds list', tasks => {
      tasks[0].mistakeBuckets = [{ id: 'empty-c', label: 'A', description: 'Desc', criterionIds: [], hint: 'Hint' }];
    }, /schema/],
    ['more than 8 buckets', tasks => {
      tasks[0].mistakeBuckets = Array.from({ length: 9 }, (_, i) => ({
        id: `bucket-${i}`, label: `L${i}`, description: `D${i}`, criterionIds: ['purpose-recorded'], hint: `H${i}`,
      }));
    }, /schema/],
  ])('rejects malformed mistakeBuckets (%s)', async (_label, mutate, expectedError) => {
    const raw = await loadRawC1();
    mutate(raw.tasks as Array<Record<string, unknown>>);
    expect(() => parseScenario(JSON.stringify(raw))).toThrow(expectedError);
  });

  test('authored hints never reach a classifier request, whatever field they are copied into (Codex 3A r1 P2)', async () => {
    const installedScenario = installed('order-to-cash-discovery');
    const task = installedScenario.tasks[0];
    expect(task.hints.length).toBeGreaterThan(0);
    // A bucket that skipped parse-time validation (bundled or constructed) is dropped, so the task is unsupported.
    const hinted = {
      ...task,
      mistakeBuckets: [{ id: 'hint-copy', label: 'Purpose gap', description: `Remember: ${task.hints[0]}`, criterionIds: [task.criteria[0].id], hint: 'Fix it.' }],
    };
    expect(taskMistakeBuckets(installedScenario, hinted)).toEqual([]);
    expect(publicTaskFor(installedScenario, hinted).classifierSupported).toBe(false);

    // An objective that repeats a hint is replaced by the neutral summary before it can be sent.
    const raw = await loadRawC1();
    const tasks = raw.tasks as Array<Record<string, unknown>>;
    (tasks[0].hints as string[])[0] = tasks[0].objective as string;
    // Changed content no longer matches the pinned digest, so the reviewed buckets are authored inline.
    tasks[0].mistakeBuckets = structuredClone(taskMistakeBuckets(installedScenario, task));
    const parsed = parseScenario(JSON.stringify(raw));
    expect(safeClassifierLesson(parsed.tasks[0])).toBe(NEUTRAL_CLASSIFIER_LESSON_SUMMARY);
    const session = makeSession(parsed, parsed.tasks[0].id);
    await runLiveCheck(session);
    const projection = projectMistakeClassifier(session, parsed, 1);
    const wire = JSON.stringify(buildMistakeClassifierTurn(projection));
    for (const hint of parsed.tasks[0].hints) expect(wire).not.toContain(hint);

    // Codex 3A r4 P2: grader feedback reasons go on the wire too; a hint equal to one refuses classification.
    const reasonRow = projection.criterionResults.find(row => row.feedback?.kind === 'reason');
    expect(reasonRow).toBeDefined();
    const reason = (reasonRow!.feedback as { kind: 'reason'; reason: string }).reason;
    // The bucket itself names no reason, so only the grader's own feedback would carry the hint.
    const leaky: Scenario = { ...parsed, tasks: parsed.tasks.map((t, i) => (i === 0 ? { ...t, hints: [reason], mistakeBuckets: [{
      id: 'purpose-gap', label: 'Purpose gap', description: 'The purpose check failed.', criterionIds: [reasonRow!.id], hint: 'Fix it.',
    }] } : t)) };
    expect(taskMistakeBuckets(leaky, leaky.tasks[0]).length).toBeGreaterThan(0);
    expect(() => projectMistakeClassifier(session, leaky, 1)).toThrow('classifier_unsupported_task');
    // Codex 3A r5 P2: criterion kinds and statuses go on the wire too.
    // Codex 3A r6 P2: the abstention ID and numbers in the serialized payload are screened too.
    for (const wireValue of [reasonRow!.status, reasonRow!.kind, 'unclassified', String(projection.rubricVersion)]) {
      const statusLeaky: Scenario = { ...leaky, tasks: leaky.tasks.map((t, i) => (i === 0 ? { ...t, hints: [wireValue] } : t)) };
      expect(() => projectMistakeClassifier(session, statusLeaky, 1)).toThrow('classifier_unsupported_task');
    }
    // Copilot #1580: the whole turn is screened, not only the user payload: system text, schema keys and the schema name.
    for (const turnValue of ['quoted material', 'bucketId', 'confidence', 'practice_mistake_classification', 'allowedBuckets']) {
      const turnLeaky: Scenario = { ...leaky, tasks: leaky.tasks.map((t, i) => (i === 0 ? { ...t, hints: [turnValue] } : t)) };
      expect(() => projectMistakeClassifier(session, turnLeaky, 1)).toThrow('classifier_unsupported_task');
    }
    // The bundled categories for the installed task carry no hint text on the wire either.
    const installedSession = makeSession(installedScenario, task.id);
    await runLiveCheck(installedSession);
    const installedWire = JSON.stringify(buildMistakeClassifierTurn(projectMistakeClassifier(installedSession, installedScenario, 1)));
    for (const hint of task.hints) expect(installedWire).not.toContain(hint);

    // Codex 3A r2 P2: a hint shorter than 12 characters is matched on word boundaries, so it cannot slip
    // into a bucket description (and onto the wire) just by being short.
    expect(containsTaskHint({ hints: ['Use purpose'] }, 'Learners should use  PURPOSE here.')).toBe(true);
    expect(containsTaskHint({ hints: ['Use purpose'] }, 'Reuse purposeful wording.')).toBe(false);
    expect(containsTaskHint({ hints: ['Use purpose'] }, 'Unrelated description.')).toBe(false);
    const shortRaw = await loadRawC1();
    const shortTasks = shortRaw.tasks as Array<Record<string, unknown>>;
    shortTasks[0].hints = ['Use purpose'];
    shortTasks[0].mistakeBuckets = [{
      id: 'short-hint-copy', label: 'Purpose gap', description: 'Use purpose to describe the engagement.',
      criterionIds: ['purpose-recorded'], hint: 'Add a short business purpose in the Engagement section.',
    }];
    expect(() => parseScenario(JSON.stringify(shortRaw))).toThrow();
    const shortHinted = { ...task, hints: ['Use purpose'], mistakeBuckets: [{
      id: 'short-hint-copy', label: 'Purpose gap', description: 'Use purpose to describe the engagement.',
      criterionIds: [task.criteria[0].id], hint: 'Fix it.',
    }] };
    expect(taskMistakeBuckets(installedScenario, shortHinted)).toEqual([]);

    // Codex 3A r3 P2/P3: punctuation-only hints still match, the boundary check keeps distinct operators
    // apart, and every authored bucket string that goes on the wire (id and feedback reasons too) is screened.
    expect(containsTaskHint({ hints: ['!='] }, 'Look for the != operator.')).toBe(true);
    expect(containsTaskHint({ hints: ['Use +1'] }, 'Use -1 as an offset in this case.')).toBe(false);
    expect(containsTaskHint({ hints: ['Use +1'] }, 'Remember: use +1 here.')).toBe(true);
    const bucketFor = (overrides: Record<string, unknown>) => ({ ...task, hints: ['set-context'], mistakeBuckets: [{
      id: 'purpose-gap', label: 'Purpose gap', description: 'The purpose was left blank.',
      criterionIds: [task.criteria[0].id], hint: 'Fix it.', ...overrides,
    }] });
    expect(taskMistakeBuckets(installedScenario, bucketFor({}))).toHaveLength(1);
    expect(taskMistakeBuckets(installedScenario, bucketFor({ id: 'set-context' }))).toEqual([]);
    expect(taskMistakeBuckets(installedScenario, bucketFor({ feedbackReasons: ['set-context'] }))).toEqual([]);
    const idRaw = await loadRawC1();
    const idTasks = idRaw.tasks as Array<Record<string, unknown>>;
    idTasks[0].hints = ['set-context'];
    idTasks[0].mistakeBuckets = [{
      id: 'set-context', label: 'Purpose gap', description: 'The purpose was left blank.',
      criterionIds: ['purpose-recorded'], hint: 'Add a short business purpose in the Engagement section.',
    }];
    expect(() => parseScenario(JSON.stringify(idRaw))).toThrow();

    // Codex 3A r4 P2: edge punctuation does not disguise a prose hint.
    expect(containsTaskHint({ hints: ['Check tax.'] }, 'Check tax!')).toBe(true);
    expect(containsTaskHint({ hints: ['"Check tax"'] }, 'Please check tax, then continue.')).toBe(true);
    // Codex 3A r5: symbol edges match as plain substrings, since operator runs cannot be split reliably and a
    // false match only withholds the classifier. `!=` is found inside `!==`, `x!=-1` and `=+1` alike.
    expect(containsTaskHint({ hints: ['!='] }, 'The !== operator was selected.')).toBe(true);
    expect(containsTaskHint({ hints: ['!='] }, 'Compare x!=-1 first.')).toBe(true);
    expect(containsTaskHint({ hints: ['+1'] }, 'Set x=+1 here.')).toBe(true);
    // Only punctuation glued to a word is trimmed: a detached `!` stays part of the hint.
    expect(containsTaskHint({ hints: ['Use !'] }, 'Use a different field.')).toBe(false);
    expect(containsTaskHint({ hints: ['Use !'] }, 'Use ! to negate.')).toBe(true);
    // Quotes of any script are trimmed when glued to the hint.
    expect(containsTaskHint({ hints: ['\u00abCheck tax\u00bb'] }, 'Please check tax, then continue.')).toBe(true);
    expect(containsTaskHint({ hints: ['\u2039Check tax\u203a'] }, 'Please check tax, then continue.')).toBe(true);
    // Codex 3A r6: quotes and brackets are trimmed even when spaced away from the hint.
    expect(containsTaskHint({ hints: ['" Check tax "'] }, 'Check tax!')).toBe(true);
    expect(containsTaskHint({ hints: ['\u00ab Check tax \u00bb'] }, 'Please check tax, then continue.')).toBe(true);
    expect(containsTaskHint({ hints: ['"!="'] }, 'Compare x != y.')).toBe(true);
    // Codex 3A r7: a hint made only of wrappers is compared exactly, never trimmed to nothing.
    expect(containsTaskHint({ hints: ['[]'] }, 'Return [] for no rows.')).toBe(true);
    expect(containsTaskHint({ hints: ['[]'] }, 'Return the rows.')).toBe(false);
    expect(containsTaskHint({ hints: ['+1'] }, 'Try +1 next.')).toBe(true);
    expect(containsTaskHint({ hints: ['+1'] }, 'Try -1 next.')).toBe(false);
    // Criterion IDs go on the wire with every grader result: a hint equal to one makes the task unsupported.
    expect(taskMistakeBuckets(installedScenario, { ...bucketFor({}), hints: [task.criteria[0].id] })).toEqual([]);
    const criterionRaw = await loadRawC1();
    const criterionTasks = criterionRaw.tasks as Array<Record<string, unknown>>;
    criterionTasks[0].hints = ['purpose-recorded'];
    criterionTasks[0].mistakeBuckets = [{
      id: 'purpose-gap', label: 'Purpose gap', description: 'The purpose was left blank.',
      criterionIds: ['purpose-recorded'], hint: 'Add a short business purpose in the Engagement section.',
    }];
    expect(() => parseScenario(JSON.stringify(criterionRaw))).toThrow(/criterion purpose-recorded .*repeats an authored hint/);
  });

  test('rejects mistakeBuckets on a d2 reasoning_only task with zero criteria', async () => {
    const raw = JSON.parse(await fs.readFile(join(DEFAULT_SCENARIO_DIR, `d-orientation${SCENARIO_SUFFIX}`), 'utf8')) as {
      tasks: Array<Record<string, unknown>>;
    };
    const reasoning = raw.tasks.find(t => t.kind === 'reasoning_only');
    expect(reasoning).toBeDefined();
    reasoning!.mistakeBuckets = [{ id: 'bad', label: 'Bad', description: 'No criteria exist', criterionIds: ['any-id'], hint: 'Hint' }];
    expect(() => parseScenario(JSON.stringify(raw))).toThrow(/references unknown criterion/);
  });

  test('the bundled fallback buckets apply only to the reviewed task content (Copilot #1580)', () => {
    const scenario = installed('order-to-cash-discovery');
    for (const task of scenario.tasks) expect(taskMistakeBuckets(scenario, task).length).toBeGreaterThan(0);
    const task = scenario.tasks[0];
    // A replacement scenario reusing the scenario ID, version and task ID with different content gets no fallback.
    for (const changed of [
      { ...task, objective: `${task.objective} Updated.` },
      { ...task, solution: [...task.solution, 'Another step.'] },
      { ...task, hints: [...task.hints, 'Another hint.'] },
    ] as typeof task[]) {
      const replaced = { ...scenario, tasks: scenario.tasks.map((t, i) => (i === 0 ? changed : t)) } as typeof scenario;
      expect(taskMistakeBuckets(replaced, replaced.tasks[0])).toHaveLength(0);
    }
  });

  test('every bundled mistake bucket for order-to-cash-discovery passes checkSolution without leakage', () => {
    const scenario = installed('order-to-cash-discovery');
    for (const task of scenario.tasks) {
      const buckets = taskMistakeBuckets(scenario, task);
      expect(buckets.length).toBeGreaterThan(0);
      for (const bucket of buckets) {
        expect(bucket.id).not.toBe(MISTAKE_UNCLASSIFIED);
        expect(() => checkSolution(task, [bucket.id, bucket.label, bucket.description, bucket.hint])).not.toThrow();
      }
    }
  });

  test('screens task.objective and assembled genericLessonHint through checkSolution for d-scope-delivery delivery task and boundary overlaps (P1 #1/#3)', async () => {
    const scopeDelivery = installed('d-scope-delivery');
    const deliveryTask = findTask(scopeDelivery, 'delivery')!;
    // d-scope-delivery/delivery objective repeats a solution step -> must fall back to neutral strings!
    expect(genericLessonHint(deliveryTask)).toBe(NEUTRAL_GENERIC_LESSON_HINT);
    expect(safeClassifierLesson(deliveryTask)).toBe(NEUTRAL_CLASSIFIER_LESSON_SUMMARY);
    expect(() => checkSolution(deliveryTask, [genericLessonHint(deliveryTask), safeClassifierLesson(deliveryTask)])).not.toThrow();

    // Even when task.objective alone is short/benign, if the assembled prefix + objective matches task.solution, fall back to neutral!
    const boundaryTask = {
      ...deliveryTask,
      objective: 'Alpha',
      solution: ['unmet criterion: Alpha'],
    };
    expect(genericLessonHint(boundaryTask)).toBe(NEUTRAL_GENERIC_LESSON_HINT);

    // P1 #1 (Round 3): If BOTH task.objective AND NEUTRAL_GENERIC_LESSON_HINT overlap task.solution,
    // validateMistakeClassifierOutput fails closed with solution_disclosure (never emitting a rejected string).
    const neutralOverlapScenario = structuredClone(installed('order-to-cash-discovery'));
    neutralOverlapScenario.tasks[0].solution = [
      neutralOverlapScenario.tasks[0].objective,
      NEUTRAL_GENERIC_LESSON_HINT,
    ];
    // Changed content no longer matches the pinned digest, so the reviewed buckets are authored inline.
    neutralOverlapScenario.tasks[0].mistakeBuckets = structuredClone(
      taskMistakeBuckets(installed('order-to-cash-discovery'), installed('order-to-cash-discovery').tasks[0]),
    ) as typeof neutralOverlapScenario.tasks[0]['mistakeBuckets'];
    const neutralSession = makeSession(neutralOverlapScenario, 'record-purpose');
    await runLiveCheck(neutralSession);
    const neutralProj = projectMistakeClassifier(neutralSession, neutralOverlapScenario, 1);
    expect(() => validateMistakeClassifierOutput(JSON.stringify({
      bucketId: MISTAKE_UNCLASSIFIED,
      confidence: 0.4,
    }), neutralProj, neutralOverlapScenario, { calibrationStatus: 'verified', minConfidence: 0.65 })).toThrow('solution_disclosure');
  });

  test('rubricDigest commits to scenario, objective, criteria, and learner-facing bucket hints (P2 #4)', () => {
    const scenario = installed('order-to-cash-discovery');
    const task = scenario.tasks[0];
    const buckets = taskMistakeBuckets(scenario, task);
    const base = mistakeRubricDigest(scenario, task, buckets);
    const changedHint = mistakeRubricDigest(scenario, task, buckets.map((b, i) => (i === 0 ? { ...b, hint: 'Different learner hint' } : b)));
    const changedObjective = mistakeRubricDigest(scenario, { ...task, objective: 'Different objective' }, buckets);
    const changedScenario = mistakeRubricDigest({ ...scenario, version: 2 }, task, buckets);
    expect(changedHint).not.toBe(base);
    expect(changedObjective).not.toBe(base);
    expect(changedScenario).not.toBe(base);
  });
});

describe('PR 3A projection from approved per-criterion grader results, grounding & leakage guards', () => {
  test('classifies strictly from approved per-criterion grader results and rejects missing, edit-and-revert stale, bucketless, or all-met assessments', async () => {
    const scenario = installed('order-to-cash-discovery');
    const session = makeSession(scenario, 'record-purpose');

    // Without an approved TaskAssessment from grader.ts, projection is refused.
    expect(() => projectMistakeClassifier(session, scenario, 1)).toThrow('invalid_classifier_projection');
    const syntheticAssessment = await assessTask(scenario, session.state.document, 'record-purpose', { choices: {} }, {});
    expect(approvedGraderCriteria(scenario, 'record-purpose', undefined)).toBeNull();
    expect(approvedGraderCriteria(scenario, 'capture-third-response', syntheticAssessment)).toBeNull();
    expect(approvedGraderCriteria(scenario, 'record-purpose', {
      ...syntheticAssessment,
      criteria: [...syntheticAssessment.criteria, { id: 'injected', kind: 'field_nonempty', status: 'not_met' }],
    })).toBeNull();
    // Copilot #1580: grader feedback is rebuilt from its closed fields; any extra field or free text fails closed.
    const first = syntheticAssessment.criteria[0];
    const withFeedback = (feedback: unknown) => approvedGraderCriteria(scenario, 'record-purpose', {
      ...syntheticAssessment,
      criteria: [{ ...first, status: 'not_met', feedback } as typeof first, ...syntheticAssessment.criteria.slice(1)],
    });
    expect(withFeedback({ kind: 'reason', reason: 'missing' })?.[0].feedback).toEqual({ kind: 'reason', reason: 'missing' });
    expect(withFeedback({ kind: 'count', actual: 1, required: 3 })?.[0].feedback).toEqual({ kind: 'count', actual: 1, required: 3 });
    expect(withFeedback({ kind: 'findings', codes: ['anchor_record_missing'] })?.[0].feedback).toEqual({ kind: 'findings', codes: ['anchor_record_missing'] });
    for (const malformed of [
      { kind: 'reason', reason: 'missing', note: 'Use the purpose field.' },
      { kind: 'reason', reason: 'Use the purpose field.' },
      { kind: 'count', actual: 1.5, required: 3 },
      { kind: 'count', actual: -1, required: 3 },
      { kind: 'findings', codes: ['Use the purpose field.'] },
      { kind: 'findings', codes: 'anchor_record_missing' },
      { kind: 'solution', text: 'Use the purpose field.' },
    ]) expect(withFeedback(malformed)).toBeNull();

    // Bucketless task (e.g. d-discovery) refuses pre-dispatch with classifier_unsupported_task (P2 #9).
    const dDiscovery = installed('d-discovery');
    const bucketlessSession = makeSession(dDiscovery, dDiscovery.tasks[0].id);
    await runLiveCheck(bucketlessSession);
    expect(() => projectMistakeClassifier(bucketlessSession, dDiscovery, 1)).toThrow('classifier_unsupported_task');

    // Populate a live approved assessment from grader.ts.
    await runLiveCheck(session);
    const projection = projectMistakeClassifier(session, scenario, 1);
    expect(projection.feature).toBe('practice_mistake_classifier');
    expect(projection.criterionResults).toEqual([
      { id: 'purpose-recorded', kind: 'field_nonempty', status: 'not_met', feedback: { kind: 'reason', reason: 'empty' } },
      { id: 'current-process-recorded', kind: 'field_nonempty', status: 'not_met', feedback: { kind: 'reason', reason: 'empty' } },
    ]);
    expect(projection.buckets.map(b => b.id)).toEqual(['missing-purpose', 'missing-current-process']);
    expect(() => validateMistakeClassifierProjection(projection, scenario)).not.toThrow();

    // Serialized wire body carries approved criterion results & bucket metadata, never solutions, hints, choices, or reflection.
    const dest = canonicalDestination({ role: 'generator', kind: 'openai_compatible', requestedModel: MODEL, canonicalBaseUrl: 'http://127.0.0.1:41234/v1' });
    const wire = serializeTurn(dest, buildMistakeClassifierTurn(projection), 'json_schema').toString('utf8');
    expect(wire).toContain('purpose-recorded');
    expect(wire).toContain('missing-purpose');
    expect(wire).toContain(MISTAKE_UNCLASSIFIED);
    const task = scenario.tasks[0];
    for (const secret of [...task.solution, ...task.hints, ...task.questions[0].choices.map(c => c.text), session.id, taskMistakeBuckets(scenario, task)[0].hint]) {
      expect(wire).not.toContain(secret);
    }

    // Edit-and-revert advances session.state.epoch even when answers return to original -> stale (P2 #2)!
    const step1 = proposeAnswers(scenario, session.state, 'record-purpose', { choices: { 'purpose-effect': 'clears-finding' } });
    if (!step1.ok) throw new Error('answer edit failed');
    const step2 = proposeAnswers(scenario, step1.state, 'record-purpose', { choices: {} });
    if (!step2.ok) throw new Error('answer revert failed');
    session.state = step2.state;
    expect(() => projectMistakeClassifier(session, scenario, 2)).toThrow('invalid_classifier_projection');

    // Completing all artifact criteria (even if quiz question is unanswered) -> no_failed_criteria (P2 #9).
    const edited = applyEdit(session.state.document, session.state.document.revision.number, {
      op: 'set_context',
      patch: { purpose: 'Ensure paid orders reach ERP', currentProcess: 'Manual CSV uploads today' },
    }, defaultAuthoringDeps);
    if (!edited.ok) throw new Error('context edit failed');
    const nextDoc = proposeDocument(scenario, session.state, edited.document);
    if (!nextDoc.ok) throw new Error('doc transition failed');
    session.state = nextDoc.state;
    await runLiveCheck(session);
    expect(() => projectMistakeClassifier(session, scenario, 3)).toThrow('no_failed_criteria');
  });

  test('checkSolution refuses leakage and model rationale is NEVER returned to the learner (P1 #2)', async () => {
    const scenario = installed('order-to-cash-discovery');
    const session = makeSession(scenario, 'record-purpose');
    await runLiveCheck(session);
    const projection = projectMistakeClassifier(session, scenario, 1);
    const task = scenario.tasks[0];
    const correctChoice = task.questions[0].choices.find(c => c.id === task.questions[0].correctChoiceId)!.text;

    expect(() => checkSolution(task, [task.solution[0]])).toThrow('solution_disclosure');
    expect(() => checkSolution(task, [correctChoice.toUpperCase()])).toThrow('solution_disclosure');

    // The decoder accepts exactly what the advertised wire schema allows: bucketId + confidence, nothing else.
    const clean = validateMistakeClassifierOutput(JSON.stringify({ bucketId: 'missing-purpose', confidence: 0.9 }),
      projection, scenario, { calibrationStatus: 'verified', minConfidence: 0.65 });
    expect(clean.bucketId).toBe('missing-purpose');
    const turn = buildMistakeClassifierTurn(projection);
    expect(turn.responseSchema?.schema).toMatchObject({ additionalProperties: false, required: ['bucketId', 'confidence'] });
    expect(Object.keys((turn.responseSchema?.schema as { properties: Record<string, unknown> }).properties).sort()).toEqual(['bucketId', 'confidence']);
    const extraKeyReplies = [
      { bucketId: 'missing-purpose', confidence: 0.9, rationale: 'Paraphrased free-form model note.' },
      { bucketId: 'missing-purpose', confidence: 0.92, rationale: `Try this: ${task.solution[0]}` },
      { bucketId: MISTAKE_UNCLASSIFIED, confidence: 0.2, rationale: `Hint: ${correctChoice}` },
      { bucketId: 'missing-purpose', confidence: 0.9, note: 'any other key' },
    ];
    for (const reply of extraKeyReplies) {
      expect(turn.responseSchema?.validate(reply)).toBe(false);
      for (const calibrationStatus of ['verified', 'unverified'] as const) {
        expect(() => validateMistakeClassifierOutput(JSON.stringify(reply), projection, scenario, { calibrationStatus, minConfidence: 0.65 }))
          .toThrow('invalid_classifier_output');
      }
    }
    expect(turn.responseSchema?.validate({ bucketId: 'missing-purpose', confidence: 0.9 })).toBe(true);

    // validateCoach continues to block solution disclosure in non-exempt fields unchanged.
    expect(() => validateCoach({
      question: 'Why did this check fail?',
      lesson: task.objective,
      revealedHints: [],
      criterionResults: [{ id: task.solution[0], status: 'not-yet' }],
      taskId: task.id,
      epoch: session.state.epoch,
      evidenceGeneration: 1,
      projectionDigest: '0'.repeat(64),
    }, scenario)).toThrow('solution_disclosure');
  });

  test('grounds bucket to failed criterion feedback reason and focused criterion, and falls back cleanly on unclassified/uncalibrated/low-confidence (P2 #3)', async () => {
    const scenario = installed('order-to-cash-discovery');

    // P2 #3a: On baseline-and-export with NO baseline, external-package-excludes-private fails with reason 'no_baseline' (NOT 'private_value_exposed').
    const baselineSession = makeSession(scenario, 'baseline-and-export');
    await runLiveCheck(baselineSession);
    const baselineProj = projectMistakeClassifier(baselineSession, scenario, 1);
    expect(() => validateMistakeClassifierOutput(JSON.stringify({
      bucketId: 'private-sentinel-exposed',
      confidence: 0.95,
    }), baselineProj, scenario, { calibrationStatus: 'verified', minConfidence: 0.65 })).toThrow('invalid_classifier_output');
    // 'baseline-missing-or-stale' matches feedback reason 'no_baseline' -> accepted!
    const validBaseline = validateMistakeClassifierOutput(JSON.stringify({
      bucketId: 'baseline-missing-or-stale',
      confidence: 0.91,
    }), baselineProj, scenario, { calibrationStatus: 'verified', minConfidence: 0.65 });
    expect(validBaseline).toMatchObject({ bucketId: 'baseline-missing-or-stale', abstained: false });

    // P2 #3b: Focused criterion rejects a bucket that does not cover focusCriterionId.
    const focusSession = makeSession(scenario, 'record-purpose');
    await runLiveCheck(focusSession);
    const focusedProj = projectMistakeClassifier(focusSession, scenario, 1, 'current-process-recorded');
    expect(() => validateMistakeClassifierOutput(JSON.stringify({
      bucketId: 'missing-purpose',
      confidence: 0.92,
    }), focusedProj, scenario, { calibrationStatus: 'verified', minConfidence: 0.65 })).toThrow('invalid_classifier_output');
    const focusedOk = validateMistakeClassifierOutput(JSON.stringify({
      bucketId: 'missing-current-process',
      confidence: 0.88,
    }), focusedProj, scenario, { calibrationStatus: 'verified', minConfidence: 0.65 });
    expect(focusedOk).toMatchObject({ bucketId: 'missing-current-process', abstained: false });

    // P2 #2 (Round 2): Focused criterion must satisfy BOTH criterionIds AND its own feedbackReasons (not another failed criterion's reason).
    const multiScenario = structuredClone(scenario);
    const baselineTask = findTask(multiScenario, 'baseline-and-export')!;
    baselineTask.mistakeBuckets = [{
      id: 'shared-export-bucket',
      label: 'Private exposure or stale baseline',
      description: 'Covers both criteria when private exposure reason fires.',
      criterionIds: ['latest-baseline-current', 'external-package-excludes-private'],
      feedbackReasons: ['private_value_exposed'],
      hint: 'Check external review sharing settings.',
    }];
    const multiSession = makeSession(multiScenario, 'baseline-and-export');
    await runLiveCheck(multiSession);
    // Simulate: latest-baseline-current failed with 'no_baseline' (focused), while external-package-excludes-private failed with 'private_value_exposed'.
    const rec = multiSession.latestAssessments!['baseline-and-export']!;
    const mutatedAssessment = {
      ...rec.assessment,
      criteria: rec.assessment.criteria.map(c =>
        c.id === 'external-package-excludes-private'
          ? { ...c, status: 'not_met' as const, feedback: { kind: 'reason' as const, reason: 'private_value_exposed' as const } }
          : c),
    };
    multiSession.latestAssessments!['baseline-and-export'] = { ...rec, assessment: mutatedAssessment };
    const focusedBaselineProj = projectMistakeClassifier(multiSession, multiScenario, 1, 'latest-baseline-current');
    // Focusing latest-baseline-current (reason 'no_baseline') must REJECT 'shared-export-bucket' even though another criterion had 'private_value_exposed'!
    expect(() => validateMistakeClassifierOutput(JSON.stringify({
      bucketId: 'shared-export-bucket',
      confidence: 0.91,
    }), focusedBaselineProj, multiScenario, { calibrationStatus: 'verified', minConfidence: 0.65 })).toThrow('invalid_classifier_output');

    const task = scenario.tasks[0];
    // Abstention -> generic lesson hint.
    expect(validateMistakeClassifierOutput(JSON.stringify({
      bucketId: MISTAKE_UNCLASSIFIED, confidence: 0.4,
    }), focusedProj, scenario, { calibrationStatus: 'verified', minConfidence: 0.65 })).toMatchObject({
      bucketId: MISTAKE_UNCLASSIFIED, abstained: true, fallbackReason: 'model_abstained', hint: genericLessonHint(task),
    });
    // Uncalibrated -> generic lesson hint.
    expect(validateMistakeClassifierOutput(JSON.stringify({
      bucketId: 'missing-current-process', confidence: 0.95,
    }), focusedProj, scenario, { calibrationStatus: 'unverified', minConfidence: 0.65 })).toMatchObject({
      bucketId: MISTAKE_UNCLASSIFIED, abstained: true, fallbackReason: 'uncalibrated', hint: genericLessonHint(task),
    });
    // Low confidence -> generic lesson hint.
    expect(validateMistakeClassifierOutput(JSON.stringify({
      bucketId: 'missing-current-process', confidence: 0.5,
    }), focusedProj, scenario, { calibrationStatus: 'verified', minConfidence: 0.65 })).toMatchObject({
      bucketId: MISTAKE_UNCLASSIFIED, abstained: true, fallbackReason: 'low_confidence', hint: genericLessonHint(task),
    });
  });
});

describe('PR 3A host kill switch, scoped consent, manifest loader, budget settlement, and grader credit authority', () => {
  let tempDir: string;
  let peer: ReturnType<typeof createClassifierPeer>;
  let peerPort: number;
  let nextReply: () => { model?: string; content: string; status?: number };
  let server: http.Server | undefined;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(join(tmpdir(), 'bp-pr3a-classifier-'));
    nextReply = () => ({
      model: MODEL,
      content: JSON.stringify({ bucketId: 'missing-purpose', confidence: 0.91 }),
    });
    peer = createClassifierPeer(() => nextReply());
    peerPort = await listen(peer.server);
  });

  afterEach(async () => {
    if (server) {
      await stop(server);
      server = undefined;
    }
    await stop(peer.server);
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  test('kill switch requires exact "on", omits controls from served HTML when off, and refuses pre-dispatch (P1 #1)', async () => {
    expect(isPracticeMistakeClassifierEnabled({})).toBe(false);
    expect(isPracticeMistakeClassifierEnabled({ BLUEPRINT_PRACTICE_MISTAKE_CLASSIFIER: 'off' })).toBe(false);
    expect(isPracticeMistakeClassifierEnabled({ BLUEPRINT_PRACTICE_MISTAKE_CLASSIFIER: 'ON' })).toBe(false);
    expect(isPracticeMistakeClassifierEnabled({ BLUEPRINT_PRACTICE_MISTAKE_CLASSIFIER: ' on ' })).toBe(false);
    expect(isPracticeMistakeClassifierEnabled({ BLUEPRINT_PRACTICE_MISTAKE_CLASSIFIER: 'true' })).toBe(false);
    expect(isPracticeMistakeClassifierEnabled({ BLUEPRINT_PRACTICE_MISTAKE_CLASSIFIER: 'on' })).toBe(true);
    expect(practiceAiAction('/api/practice/ai/classifier/preview')).toBeUndefined();
    expect(practiceAiAction('/api/practice/ai/classifier/preview', { classifierEnabled: true })).toBe('classifier/preview');

    // Direct host pre-dispatch refusal when flag is off or non-exact ('ON').
    const scenario = installed('order-to-cash-discovery');
    const session = makeSession(scenario, 'record-purpose');
    await runLiveCheck(session);
    const authority = createAuthorityStore();
    const registry = createSecretRegistry(() => undefined);
    const role: RoleBinding = {
      role: 'generator',
      generation: 1,
      destination: canonicalDestination({ role: 'generator', kind: 'openai_compatible', canonicalBaseUrl: `http://127.0.0.1:${peerPort}/v1`, requestedModel: MODEL }),
    };
    const receipts = createReceiptStore(Date.now, createLedger(A7_LIMITS.launch), authority);
    const activity = createActivityLog(registry);
    const preferences = createPreferences(tempDir, {}, registry);
    const state = createDispatchState({
      receipts, authority, activity, registry, now: Date.now,
      live: { current: () => true, rebuild: () => null, turn: () => null, deadline: () => Infinity, disabled: () => false },
      logContext: () => ({ scope: { kind: 'session', app: 'practice', launchId: 'l', lifetimeId: 'l', sessionId: session.id }, engagementHandle: null }),
    });
    const probes = createProbeController(state, receipts, { current: () => true, currentAck: authority.currentAck });
    const hostNonExact = createPracticeCoachHost({
      authority, registry, activity, preferences, receipts, state, probes,
      environment: { BLUEPRINT_PRACTICE_MISTAKE_CLASSIFIER: 'ON' },
      currentRole: () => role,
      liveSession: () => session,
      scenario: () => scenario,
    });
    const ack = authority.acknowledge({
      app: 'practice', sessionId: session.id, taskId: 'record-purpose', epoch: session.state.epoch,
      evidenceGeneration: 0, inputDigest: '0'.repeat(64),
    }, role, 'practice_mistake_classifier');
    expect(() => hostNonExact.previewClassifier(session, ack)).toThrow('mistake_classifier_disabled');
    expect(await hostNonExact.approveClassifier(session, '00000000-0000-4000-8000-000000000000', 'a'.repeat(64), new AbortController().signal))
      .toMatchObject({ status: 403, body: { ok: false, error: 'mistake_classifier_disabled' } });
    const fakeReceipt: SingleCallReceipt = {
      kind: 'single', feature: 'practice_mistake_classifier', role,
      scope: { app: 'practice', sessionId: session.id, taskId: 'record-purpose', epoch: session.state.epoch, evidenceGeneration: 0, inputDigest: '0'.repeat(64) },
      acknowledgementId: ack.id, sha256: 'a'.repeat(64), maxOutputTokens: 256, expiresAt: Date.now() + 60_000,
    };
    expect(hostNonExact.liveRequest(fakeReceipt)).toBeNull();
    receipts.dispose();

    // Full HTTP server with non-exact ' on ': classifier controls omitted from HTML and routes return 404.
    server = createPracticeServer({
      coach: { preferencesDirectory: tempDir, environment: { BLUEPRINT_PRACTICE_MISTAKE_CLASSIFIER: ' on ' }, listeners: { registryDir: join(tempDir, 'listeners') } },
    });
    const port = await listen(server, 'practice-ready');
    const learner = await openLearner(port);
    expect(learner.homeHtml).toContain('data-classifier-availability="off"');
    expect(learner.homeHtml).not.toContain('id="classifier-controls"');
    // The lesson payload says nothing about classifier support when the flag is off.
    expect(learner.lesson.tasks.length).toBeGreaterThan(0);
    for (const lessonTask of learner.lesson.tasks) expect(Object.hasOwn(lessonTask, 'classifierSupported')).toBe(false);
    expect(JSON.stringify(learner.lesson)).not.toContain('classifierSupported');
    expect((await learner.call('classifier/acknowledge', { generation: 0, accepted: true, feature: 'practice_mistake_classifier' })).status).toBe(404);
    expect((await learner.call('classifier/preview', {})).status).toBe(404);
    expect((await learner.call('classifier/dispatch', { handle: '00000000-0000-4000-8000-000000000000', sha256: 'a'.repeat(64) })).status).toBe(404);
    expect(peer.received).toHaveLength(0);
  });

  test('loads optional trusted manifest via env, enforces scoped consent, Gate 1 preview/manifest, budget cap, leakage refusal, and unchanged grader credit', async () => {
    const scenario = installed('order-to-cash-discovery');
    const endpoint = `http://127.0.0.1:${peerPort}/v1/chat/completions`;
    const manifestPath = join(tempDir, 'trusted-calibration-manifest.json');
    const approvedBytes = JSON.stringify([calibratedEntryFor(endpoint, scenario, 'record-purpose')]);
    await fs.writeFile(manifestPath, approvedBytes, 'utf8');
    const pinned = createHash('sha256').update(approvedBytes).digest('hex');
    expect(loadTrustedCalibrationManifest(manifestPath, pinned)).toHaveLength(1);
    expect(loadTrustedCalibrationManifest(join(tempDir, 'missing.json'), pinned)).toEqual([]);
    // Without an independently pinned digest, or with a wrong one, the file is ignored.
    expect(loadTrustedCalibrationManifest(manifestPath, undefined)).toEqual([]);
    expect(loadTrustedCalibrationManifest(manifestPath, '0'.repeat(64))).toEqual([]);
    expect(loadTrustedCalibrationManifest(manifestPath, pinned.toUpperCase())).toEqual([]);
    // A well-formed replacement copied over the approved file no longer matches the pin.
    const replacementPath = join(tempDir, 'replacement-manifest.json');
    await fs.writeFile(replacementPath, JSON.stringify([calibratedEntryFor(endpoint, scenario, 'record-purpose', { ece: 0.01 })]), 'utf8');
    expect(loadTrustedCalibrationManifest(replacementPath, pinned)).toEqual([]);

    const budget: SpendCaps = { requests: 2, bodyBytes: 64 * 1024, estimatedTokens: 60_000 };
    server = createPracticeServer({
      coach: {
        preferencesDirectory: tempDir,
        environment: {
          BLUEPRINT_PRACTICE_MISTAKE_CLASSIFIER: 'on',
          [PRACTICE_CLASSIFIER_CALIBRATION_MANIFEST_ENV]: manifestPath,
          [PRACTICE_CLASSIFIER_CALIBRATION_MANIFEST_SHA256_ENV]: pinned,
        },
        listeners: { registryDir: join(tempDir, 'listeners') },
        classifierBudget: budget,
      },
    });
    const port = await listen(server, 'practice-ready');
    const learner = await openLearner(port);
    expect(learner.homeHtml).toContain('data-classifier-availability="available"');
    expect(learner.homeHtml).toContain('id="classifier-controls"');
    expect(learner.lesson.tasks[0].classifierSupported).toBe(true);

    const settingsRes = await learner.call('settings', {
      enabled: true,
      generator: { kind: 'openai_compatible', canonicalBaseUrl: `http://127.0.0.1:${peerPort}/v1`, requestedModel: MODEL },
    });
    expect(settingsRes.status).toBe(200);
    expect(settingsRes.body.classifierEnabled).toBe(true);
    expect(settingsRes.body.classifierAcknowledged).toBe(false);
    const role = settingsRes.body.generator!;
    expect((await learner.call('acknowledge', { generation: role.generation, accepted: true })).status).toBe(200);

    const checkAll = await learner.conventional('check-all', {
      expectedEpoch: learner.opened.epoch,
      expectedRevision: learner.opened.revision,
    });
    expect(checkAll.status).toBe(200);
    const beforeProgress = checkAll.body.lesson!.progress.find(p => p.taskId === 'record-purpose')!;
    expect(beforeProgress.current).toBe('not_met');

    // Coach acknowledgement alone is refused for classifier.
    expect(await learner.call('classifier/preview', {})).toMatchObject({
      status: 403, body: { ok: false, error: 'acknowledgement_required' },
    });
    expect(peer.received).toHaveLength(0);

    // Separate feature-scoped acknowledgement.
    const ackRes = await learner.call('classifier/acknowledge', {
      generation: role.generation, accepted: true, feature: 'practice_mistake_classifier',
    });
    expect(ackRes).toMatchObject({ status: 200, body: { classifierAcknowledged: true } });

    // Gate 1 preview returns exact bytes + sha256 + manifest with ZERO provider requests.
    const previewRes = await learner.call('classifier/preview', {});
    expect(previewRes.status).toBe(200);
    expect(previewRes.body.manifest).toMatchObject({
      feature: 'practice_mistake_classifier',
      dataClasses: ['D1'],
      destination: endpoint,
      taskId: 'record-purpose',
      rubricVersion: 1,
      failedCriterionIds: ['purpose-recorded', 'current-process-recorded'],
      bucketIds: ['missing-purpose', 'missing-current-process'],
      abstentionId: MISTAKE_UNCLASSIFIED,
      sha256: previewRes.body.preview!.sha256,
    });
    expect(peer.received).toHaveLength(0);

    // Dispatch #1 (calibrated): sends exact previewed bytes, returns ONLY authored label+hint (no rationale), leaves grader credit unchanged.
    const dispatch1 = await learner.call('classifier/dispatch', {
      handle: previewRes.body.preview!.handle,
      sha256: previewRes.body.preview!.sha256,
    });
    expect(dispatch1.status).toBe(200);
    expect(peer.received).toHaveLength(1);
    expect(peer.received[0].text).toBe(previewRes.body.preview!.body);
    expect(createHash('sha256').update(peer.received[0].text).digest('hex')).toBe(previewRes.body.preview!.sha256);
    expect(dispatch1.body.classification).toMatchObject({
      visible: true,
      taskId: 'record-purpose',
      bucketId: 'missing-purpose',
      abstained: false,
      calibrationStatus: 'verified',
      creditAuthority: 'deterministic_grader_only',
    });
    expect(dispatch1.body.classification?.rationale).toBeUndefined();

    // Deterministic grader credit & saved practice file are completely untouched.
    const afterSession = await learner.conventional('');
    expect(afterSession.body.lesson!.progress.find(p => p.taskId === 'record-purpose')).toEqual(beforeProgress);
    const saved = await learner.conventional('save', {
      expectedEpoch: learner.opened.epoch,
      expectedRevision: learner.opened.revision,
    });
    expect(saved.status).toBe(200);
    expect(saved.body.bytes).not.toContain('missing-purpose');
    expect(saved.body.bytes).not.toContain(previewRes.body.preview!.handle);

    // Dispatch #2 (solution leakage attempt in a free-form key the wire schema forbids): rejected, never echoed.
    const task = scenario.tasks[0];
    nextReply = () => ({
      model: MODEL,
      content: JSON.stringify({ bucketId: 'missing-purpose', confidence: 0.94, rationale: `Exact step: ${task.solution[0]}` }),
    });
    const preview2 = await learner.call('classifier/preview', {});
    expect(preview2.status).toBe(200);
    const dispatch2 = await learner.call('classifier/dispatch', {
      handle: preview2.body.preview!.handle,
      sha256: preview2.body.preview!.sha256,
    });
    expect(dispatch2).toMatchObject({ status: 422, body: { ok: false, error: 'classifier_reply_unavailable' } });
    expect(dispatch2.text).not.toContain(task.solution[0]);
    expect(peer.received).toHaveLength(2);

    // Dispatch #3: classifier budget (requests: 2) exhausted -> 429 pre-dispatch with ZERO new provider calls.
    const preview3 = await learner.call('classifier/preview', {});
    expect(preview3.status).toBe(200);
    const dispatch3 = await learner.call('classifier/dispatch', {
      handle: preview3.body.preview!.handle,
      sha256: preview3.body.preview!.sha256,
    });
    expect(dispatch3).toMatchObject({ status: 429, body: { ok: false, error: 'classifier_budget_exceeded' } });
    expect(peer.received).toHaveLength(2);
  });

  test('never refunds classifier budget after physical send is revoked mid-flight (P2 #1)', async () => {
    const scenario = installed('order-to-cash-discovery');
    const endpoint = `http://127.0.0.1:${peerPort}/v1/chat/completions`;
    server = createPracticeServer({
      coach: {
        preferencesDirectory: tempDir,
        environment: { BLUEPRINT_PRACTICE_MISTAKE_CLASSIFIER: 'on' },
        listeners: { registryDir: join(tempDir, 'listeners') },
        classifierCalibration: [calibratedEntryFor(endpoint, scenario, 'record-purpose')],
        classifierBudget: { requests: 1, bodyBytes: 64 * 1024, estimatedTokens: 60_000 },
      },
    });
    const port = await listen(server, 'practice-ready');
    const learner = await openLearner(port);
    const settingsRes = await learner.call('settings', {
      enabled: true,
      generator: { kind: 'openai_compatible', canonicalBaseUrl: `http://127.0.0.1:${peerPort}/v1`, requestedModel: MODEL },
    });
    const role = settingsRes.body.generator!;
    await learner.call('classifier/acknowledge', { generation: role.generation, accepted: true, feature: 'practice_mistake_classifier' });
    await learner.conventional('check', {
      expectedEpoch: learner.opened.epoch, expectedRevision: learner.opened.revision, taskId: 'record-purpose', answers: { choices: {} },
    });

    const p1 = await learner.call('classifier/preview', {});
    expect(p1.status).toBe(200);
    peer.hold();
    const inFlight = learner.call('classifier/dispatch', { handle: p1.body.preview!.handle, sha256: p1.body.preview!.sha256 });
    await eventually(() => peer.received.length === 1);
    // Re-check mid-flight revokes the active binding AFTER physical send!
    await learner.conventional('check', {
      expectedEpoch: learner.opened.epoch, expectedRevision: learner.opened.revision, taskId: 'record-purpose', answers: { choices: {} },
    });
    peer.received[0].send();
    expect(await inFlight).toMatchObject({ status: 409, body: { error: 'stale_preview' } });
    peer.unhold();

    // Budget (requests: 1) MUST remain consumed — second attempt is blocked with 429 and ZERO extra provider calls!
    const p2 = await learner.call('classifier/preview', {});
    expect(p2.status).toBe(200);
    const d2 = await learner.call('classifier/dispatch', { handle: p2.body.preview!.handle, sha256: p2.body.preview!.sha256 });
    expect(d2).toMatchObject({ status: 429, body: { ok: false, error: 'classifier_budget_exceeded' } });
    expect(peer.received).toHaveLength(1);
  });

  // Keep the real grader and the original test deadline. Give each launch its own
  // isolated home, peer and worker instead of timing both evaluations as one.
  test.each([true, false])('unaided evaluation mode refuses hints, reveals, coaching and classification for the whole launch (classifier flag %s)', async coached => {
    expect(isPracticeUnaidedEvaluationEnabled({})).toBe(false);
    expect(isPracticeUnaidedEvaluationEnabled({ [PRACTICE_UNAIDED_EVALUATION_ENV]: 'ON' })).toBe(false);
    expect(isPracticeUnaidedEvaluationEnabled({ [PRACTICE_UNAIDED_EVALUATION_ENV]: 'on' })).toBe(true);
    const unaidedEnv = { [PRACTICE_UNAIDED_EVALUATION_ENV]: 'on', BLUEPRINT_PRACTICE_MISTAKE_CLASSIFIER: 'on' };

    // Codex 3A r2 P2: a session saved after revealing a hint in ordinary mode must not carry that hint
    // text into an unaided evaluation when it is restored there.
    const ordinary = createPracticeServer({ clock: () => Date.parse('2026-12-16T10:01:00.000Z'), coach: { preferencesDirectory: await fs.mkdtemp(join(tempDir, 'aided-')), environment: {} } });
    let savedBytes: string;
    let unhintedBytes: string;
    let revealedHint: string;
    try {
      const aided = await openLearner(await listen(ordinary, 'practice-ready'));
      const aidedGuards = { expectedEpoch: aided.opened.epoch, expectedRevision: aided.opened.revision, taskId: 'record-purpose' };
      // Codex 3A r5 P2: an ordinary-launch save records no Coach or classifier use, so even one with no hints
      // could carry guided work.
      const unhinted = await aided.conventional('save', { expectedEpoch: aided.opened.epoch, expectedRevision: aided.opened.revision });
      expect(unhinted.status).toBe(200);
      unhintedBytes = unhinted.body.bytes as string;
      expect(JSON.parse(unhintedBytes).savedAt).toBe('2026-12-16T10:01:00.000Z');
      const hinted = await aided.conventional('hint', aidedGuards);
      expect(hinted.status).toBe(200);
      const hintedProgress = (hinted.body.lesson as { progress: Array<{ taskId: string; hints: string[] }> }).progress
        .find(item => item.taskId === 'record-purpose')!;
      expect(hintedProgress.hints.length).toBeGreaterThan(0);
      revealedHint = hintedProgress.hints[0];
      const session = hinted.body.session as { epoch: number; revision: number };
      const saved = await aided.conventional('save', { expectedEpoch: session.epoch, expectedRevision: session.revision });
      expect(saved.status).toBe(200);
      savedBytes = saved.body.bytes as string;
    } finally {
      await stop(ordinary);
    }

    // Distinct instants keep the two launches' unhinted files distinct even on a fast clock.
    const savedAt = coached ? '2026-12-16T10:02:00.000Z' : '2026-12-16T10:03:00.000Z';
    const clock = () => Date.parse(savedAt);
    const local = createPracticeServer(coached
      ? { clock, coach: { preferencesDirectory: await fs.mkdtemp(join(tempDir, 'unaided-')), environment: unaidedEnv, listeners: { registryDir: join(tempDir, 'listeners') } } }
      : { clock, coach: { preferencesDirectory: await fs.mkdtemp(join(tempDir, 'unaided-')), environment: { [PRACTICE_UNAIDED_EVALUATION_ENV]: 'on' } } });
    try {
      const port = await listen(local, 'practice-ready');
      const learner = await openLearner(port);
      expect(learner.lesson.unaidedEvaluation).toBe(true);
      expect(learner.homeHtml).toContain('data-classifier-availability="off"');
      expect(learner.homeHtml).not.toContain('id="classifier-controls"');
      for (const lessonTask of learner.lesson.tasks) expect(Object.hasOwn(lessonTask, 'classifierSupported')).toBe(false);
      const guards = { expectedEpoch: learner.opened.epoch, expectedRevision: learner.opened.revision, taskId: 'record-purpose' };
      expect(await learner.conventional('hint', guards)).toMatchObject({ status: 403, body: { ok: false, error: 'unaided_evaluation' } });
      expect(await learner.conventional('reveal', guards)).toMatchObject({ status: 403, body: { ok: false, error: 'unaided_evaluation' } });
      // Checking still works: the deterministic grader is the measurement.
      expect((await learner.conventional('check', { ...guards, answers: { choices: {} } })).status).toBe(200);
      // No AI surface exists: coach and classifier routes are not served.
      const settings = await learner.call('settings', {});
      expect(settings.status).not.toBe(200);
      expect(settings.body.ok).toBe(false);
      expect(learner.homeHtml).toContain('id="practice-coach" data-availability="off"');
      expect((await learner.call('classifier/preview', {})).status).toBe(404);
      const after = await learner.conventional('', undefined);
      const progress = (after.body.lesson as { progress: Array<{ taskId: string; hintsUsed: number; assisted: boolean }> }).progress
        .find(item => item.taskId === 'record-purpose')!;
      expect(progress).toMatchObject({ hintsUsed: 0, assisted: false });

      // Codex 3A r3 P2: a saved session carries aided history (revealed hints, solved attempts and their
      // recomputed assessment), so an unaided evaluation refuses to restore one at all.
      const refusedRestore = await httpCall(port, '/api/practice/sessions', { restore: savedBytes },
        { 'X-Practice-Token': learner.authorized['X-Practice-Token'] });
      expect(refusedRestore).toMatchObject({ status: 403, body: { ok: false, error: 'unaided_evaluation' } });
      expect(refusedRestore.text).not.toContain(revealedHint);

      // Codex 3A r4 P2: this launch's own save still reopens here, so "Save, reopen and compare" can pass.
      const ownSave = await learner.conventional('save', { expectedEpoch: learner.opened.epoch, expectedRevision: learner.opened.revision });
      expect(ownSave.status).toBe(200);
      expect(JSON.parse(ownSave.body.bytes as string).savedAt).toBe(savedAt);
      const reopened = await httpCall(port, '/api/practice/sessions', { restore: ownSave.body.bytes as string },
        { 'X-Practice-Token': learner.authorized['X-Practice-Token'] });
      expect(reopened.status).toBe(200);
      // A file saved by another launch is refused even without hint history, and so is an edited own save.
      const foreign = await httpCall(port, '/api/practice/sessions', { restore: unhintedBytes },
        { 'X-Practice-Token': learner.authorized['X-Practice-Token'] });
      expect(foreign).toMatchObject({ status: 403, body: { ok: false, error: 'unaided_evaluation' } });
      const edited = (ownSave.body.bytes as string).replace(/"savedAt": "[^"]+"/u, '"savedAt": "2026-01-01T00:00:00.000Z"');
      expect(edited).not.toBe(ownSave.body.bytes);
      const editedRes = await httpCall(port, '/api/practice/sessions', { restore: edited },
        { 'X-Practice-Token': learner.authorized['X-Practice-Token'] });
      expect(editedRes).toMatchObject({ status: 403, body: { ok: false, error: 'unaided_evaluation' } });
    } finally {
      await stop(local);
    }
    expect(peer.received).toHaveLength(0);
  });

  test('binds calibration to the pinned versionLabel or the requested model, and never to a mutable alias (Codex 3A r1 P1)', async () => {
    const scenario = installed('order-to-cash-discovery');
    const endpoint = `http://127.0.0.1:${peerPort}/v1/chat/completions`;
    async function classify(generator: { requestedModel: string; versionLabel?: string }, measuredModel: string, replyModel: string) {
      const local = createPracticeServer({
        coach: {
          preferencesDirectory: await fs.mkdtemp(join(tempDir, 'identity-')),
          environment: { BLUEPRINT_PRACTICE_MISTAKE_CLASSIFIER: 'on' },
          listeners: { registryDir: join(tempDir, 'listeners') },
          classifierCalibration: [calibratedEntryFor(endpoint, scenario, 'record-purpose', { reportedModel: measuredModel })],
        },
      });
      try {
        const port = await listen(local, 'practice-ready');
        const learner = await openLearner(port);
        const settingsRes = await learner.call('settings', {
          enabled: true, generator: { kind: 'openai_compatible', canonicalBaseUrl: `http://127.0.0.1:${peerPort}/v1`, ...generator },
        });
        expect(settingsRes.status).toBe(200);
        await learner.call('classifier/acknowledge', { generation: settingsRes.body.generator!.generation, accepted: true, feature: 'practice_mistake_classifier' });
        await learner.conventional('check', {
          expectedEpoch: learner.opened.epoch, expectedRevision: learner.opened.revision, taskId: 'record-purpose', answers: { choices: {} },
        });
        nextReply = () => ({ model: replyModel, content: JSON.stringify({ bucketId: 'missing-purpose', confidence: 0.99 }) });
        const preview = await learner.call('classifier/preview', {});
        expect(preview.status).toBe(200);
        const sent = await learner.call('classifier/dispatch', { handle: preview.body.preview!.handle, sha256: preview.body.preview!.sha256 });
        expect(sent.status).toBe(200);
        return sent.body.classification!;
      } finally {
        await stop(local);
      }
    }

    // A pinned revision verifies when the reply reports exactly that revision and the manifest measured it.
    expect(await classify({ requestedModel: 'acme-classifier', versionLabel: 'acme-classifier-2026-12-01' }, 'acme-classifier-2026-12-01', 'acme-classifier-2026-12-01'))
      .toMatchObject({ bucketId: 'missing-purpose', abstained: false, calibrationStatus: 'verified' });
    // With a pinned revision configured, a reply that only echoes the requested name proves nothing about the revision.
    expect(await classify({ requestedModel: 'acme-classifier', versionLabel: 'acme-classifier-2026-12-01' }, 'acme-classifier-2026-12-01', 'acme-classifier'))
      .toMatchObject({ bucketId: MISTAKE_UNCLASSIFIED, fallbackReason: 'uncalibrated', calibrationStatus: 'unverified' });
    // Without a pinned revision, an exact echo of the requested model verifies.
    expect(await classify({ requestedModel: 'acme-classifier-2026-12-01' }, 'acme-classifier-2026-12-01', 'acme-classifier-2026-12-01'))
      .toMatchObject({ bucketId: 'missing-purpose', calibrationStatus: 'verified' });
    // A mutable alias can move to a new revision while the string stays the same: never verified, even when the manifest names it.
    expect(await classify({ requestedModel: 'acme-classifier-latest' }, 'acme-classifier-latest', 'acme-classifier-latest'))
      .toMatchObject({ bucketId: MISTAKE_UNCLASSIFIED, fallbackReason: 'uncalibrated', calibrationStatus: 'unverified' });
    expect(await classify({ requestedModel: 'acme-classifier', versionLabel: 'acme-classifier-preview' }, 'acme-classifier-preview', 'acme-classifier-preview'))
      .toMatchObject({ bucketId: MISTAKE_UNCLASSIFIED, fallbackReason: 'uncalibrated', calibrationStatus: 'unverified' });

    expect(verifiedServingModel({ requestedModel: 'm-1', versionLabel: null }, 'matched')).toBe('m-1');
    expect(verifiedServingModel({ requestedModel: 'm-1', versionLabel: null }, 'version_label')).toBeNull();
    expect(verifiedServingModel({ requestedModel: 'm-1', versionLabel: 'm-1' }, 'matched')).toBe('m-1');
    expect(verifiedServingModel({ requestedModel: 'm', versionLabel: 'm-2026' }, 'matched')).toBeNull();
    expect(verifiedServingModel({ requestedModel: 'm', versionLabel: 'm-2026' }, 'version_label')).toBe('m-2026');
    for (const status of ['unrecognized', 'unavailable', null] as const) {
      expect(verifiedServingModel({ requestedModel: 'm', versionLabel: 'm-2026' }, status)).toBeNull();
      expect(verifiedServingModel({ requestedModel: 'm', versionLabel: null }, status)).toBeNull();
    }
  });

  test('falls back cleanly to unclassified generic lesson hint on alias-only reported model and returns deterministic fallbackHint on bucketless task', async () => {
    const scenario = installed('order-to-cash-discovery');
    const endpoint = `http://127.0.0.1:${peerPort}/v1/chat/completions`;
    server = createPracticeServer({
      coach: {
        preferencesDirectory: tempDir,
        environment: { BLUEPRINT_PRACTICE_MISTAKE_CLASSIFIER: 'on' },
        listeners: { registryDir: join(tempDir, 'listeners') },
        classifierCalibration: [calibratedEntryFor(endpoint, scenario, 'record-purpose')],
      },
    });
    const port = await listen(server, 'practice-ready');
    const learner = await openLearner(port);
    const settingsRes = await learner.call('settings', {
      enabled: true,
      generator: { kind: 'openai_compatible', canonicalBaseUrl: `http://127.0.0.1:${peerPort}/v1`, requestedModel: MODEL, versionLabel: 'alias-v1' },
    });
    const role = settingsRes.body.generator!;
    await learner.call('classifier/acknowledge', { generation: role.generation, accepted: true, feature: 'practice_mistake_classifier' });
    await learner.conventional('check', {
      expectedEpoch: learner.opened.epoch, expectedRevision: learner.opened.revision, taskId: 'record-purpose', answers: { choices: {} },
    });

    // Alias-only reported model ('alias-v1') must NOT unlock calibrated classification -> falls back to generic lesson hint.
    nextReply = () => ({
      model: 'alias-v1',
      content: JSON.stringify({ bucketId: 'missing-purpose', confidence: 0.99 }),
    });
    const preview = await learner.call('classifier/preview', {});
    expect(preview.status).toBe(200);
    const dispatch = await learner.call('classifier/dispatch', {
      handle: preview.body.preview!.handle,
      sha256: preview.body.preview!.sha256,
    });
    expect(dispatch.status).toBe(200);
    expect(dispatch.body.classification).toMatchObject({
      bucketId: MISTAKE_UNCLASSIFIED,
      abstained: true,
      fallbackReason: 'uncalibrated',
      calibrationStatus: 'unverified',
      hint: genericLessonHint(scenario.tasks[0]),
      creditAuthority: 'deterministic_grader_only',
    });

    // Bucketless D2 scenario returns 422 classifier_unsupported_task with deterministic fallbackHint and ZERO provider calls.
    const dLearner = await openLearner(port, {
      scenarioId: 'd-discovery', scenarioVersion: 1, path: 'discovery',
      scenarioSchemaVersion: 2, practiceSchemaVersion: 2, curriculumVersion: 2, graderVersion: 2,
    });
    expect(dLearner.lesson.tasks[0].classifierSupported).toBe(false);
    await dLearner.call('classifier/acknowledge', { generation: role.generation, accepted: true, feature: 'practice_mistake_classifier' });
    await dLearner.conventional('check', {
      expectedEpoch: dLearner.opened.epoch, expectedRevision: dLearner.opened.revision,
      taskId: dLearner.lesson.currentTaskId, answers: { choices: {} },
    });
    const unsupported = await dLearner.call('classifier/preview', {});
    expect(unsupported).toMatchObject({
      status: 422,
      body: { ok: false, error: 'classifier_unsupported_task', fallbackHint: expect.any(String) },
    });
    expect(peer.received).toHaveLength(1);
  });
});

describe('PR 3A offline calibration lab & unaided-outcome evaluation helpers', () => {
  const endpoint = 'https://api.openai.com/v1/chat/completions';
  const rubricDigest = 'c'.repeat(64);
  const allowedBucketIds = ['missing-purpose', 'missing-current-process'];
  const tuple = { endpoint, reportedModel: 'gpt-4o-2026-01-01', rubricDigest } as const;

  function buildPassingExamples(): MistakeCalibrationExample[] {
    const dev: MistakeCalibrationExample[] = [
      { ...tuple, exampleId: 'dev-1', scenarioFamily: 'family-dev', split: 'dev', taskId: 'record-purpose', expectedBucketId: 'missing-purpose', predictedBucketId: 'missing-purpose', confidence: 0.9, solutionLeaked: false },
      { ...tuple, exampleId: 'dev-2', scenarioFamily: 'family-dev', split: 'dev', taskId: 'record-purpose', expectedBucketId: 'missing-current-process', predictedBucketId: 'missing-current-process', confidence: 0.9, solutionLeaked: false },
    ];
    const holdout: MistakeCalibrationExample[] = Array.from({ length: 12 }, (_, i) => ({
      ...tuple,
      exampleId: `holdout-${i}`,
      scenarioFamily: i < 6 ? 'family-holdout-a' : 'family-holdout-b',
      split: 'holdout',
      taskId: 'record-purpose',
      expectedBucketId: i % 2 === 0 ? 'missing-current-process' : 'missing-purpose',
      predictedBucketId: i % 2 === 0 ? 'missing-current-process' : 'missing-purpose',
      confidence: 0.96,
      solutionLeaked: false,
    }));
    return [...dev, ...holdout];
  }

  test('evaluates offline calibration and rejects duplicate exampleIds, unknown buckets, missing dev split, family leakage, and solution leakage (P2 #6)', () => {
    const good = evaluateMistakeCalibration({
      endpoint, reportedModel: 'gpt-4o-2026-01-01', taskId: 'record-purpose', rubricDigest, allowedBucketIds, examples: buildPassingExamples(),
    });
    expect(good.passed).toBe(true);
    expect(good.reasons).toEqual([]);
    expect(good.brierScore).toBeLessThan(good.baselineBrierScore);
    expect(good.ece).toBeLessThanOrEqual(0.05);
    expect(good.solutionLeakCount).toBe(0);
    expect(good.datasetDigest).toMatch(/^[a-f0-9]{64}$/);
    // The dataset digest binds the exact rows: order-independent, but any changed row changes it.
    const shuffled = [...buildPassingExamples()].reverse();
    expect(evaluateMistakeCalibration({ ...tuple, taskId: 'record-purpose', allowedBucketIds, examples: shuffled }).datasetDigest).toBe(good.datasetDigest);
    const edited = buildPassingExamples();
    edited[5] = { ...edited[5], confidence: 0.95 };
    expect(evaluateMistakeCalibration({ ...tuple, taskId: 'record-purpose', allowedBucketIds, examples: edited }).datasetDigest).not.toBe(good.datasetDigest);
    // Codex 3A r2 P3: two distinct rows sharing an exampleId still digest the same in either order.
    const twins = buildPassingExamples();
    twins[1] = { ...twins[1], exampleId: twins[0].exampleId };
    const forward = evaluateMistakeCalibration({ ...tuple, taskId: 'record-purpose', allowedBucketIds, examples: twins });
    const backward = evaluateMistakeCalibration({ ...tuple, taskId: 'record-purpose', allowedBucketIds, examples: [...twins].reverse() });
    expect(forward.reasons).toContain('duplicate_example_id');
    expect(backward.datasetDigest).toBe(forward.datasetDigest);

    // Rows record the serving tuple that produced them: scoring them under any other tuple fails.
    for (const other of [
      { endpoint: 'https://example.test/v1/chat/completions' },
      { reportedModel: 'gpt-4o-2026-02-02' },
      { rubricDigest: 'e'.repeat(64) },
    ]) {
      expect(evaluateMistakeCalibration({ ...tuple, ...other, taskId: 'record-purpose', allowedBucketIds, examples: buildPassingExamples() }))
        .toMatchObject({ passed: false, reasons: expect.arrayContaining(['serving_tuple_mismatch']) });
    }
    const mixedModel = buildPassingExamples();
    mixedModel[7] = { ...mixedModel[7], reportedModel: 'gpt-4o-2026-02-02' };
    expect(evaluateMistakeCalibration({ ...tuple, taskId: 'record-purpose', allowedBucketIds, examples: mixedModel }))
      .toMatchObject({ passed: false, reasons: ['serving_tuple_mismatch'] });

    // A mutable alias names no fixed revision, so it can never be calibrated.
    const aliasRows = buildPassingExamples().map(row => ({ ...row, reportedModel: 'gpt-4o-latest' }));
    expect(evaluateMistakeCalibration({ ...tuple, reportedModel: 'gpt-4o-latest', taskId: 'record-purpose', allowedBucketIds, examples: aliasRows }))
      .toMatchObject({ passed: false, reasons: ['mutable_model_alias'] });

    // A correctly labeled row for another task, from a disjoint family, uses that task's own vocabulary and does not fail this task.
    const otherTaskRows: MistakeCalibrationExample[] = [
      ...buildPassingExamples(),
      { ...tuple, rubricDigest: 'f'.repeat(64), exampleId: 'ownership-dev', scenarioFamily: 'family-ownership', split: 'dev', taskId: 'resolve-ownership', expectedBucketId: 'missing-owner-role', predictedBucketId: 'missing-owner-role', confidence: 0.9, solutionLeaked: false },
    ];
    expect(evaluateMistakeCalibration({ ...tuple, taskId: 'record-purpose', allowedBucketIds, examples: otherTaskRows }))
      .toMatchObject({ passed: true, reasons: [] });

    // Duplicate exampleId -> rejected.
    const dupId = buildPassingExamples();
    dupId[3] = { ...dupId[3], exampleId: dupId[2].exampleId };
    expect(evaluateMistakeCalibration({
      endpoint, reportedModel: 'gpt-4o-2026-01-01', taskId: 'record-purpose', rubricDigest, allowedBucketIds, examples: dupId,
    })).toMatchObject({ passed: false, reasons: expect.arrayContaining(['duplicate_example_id']) });

    // Unknown bucket ID -> rejected.
    const unknownBucket = buildPassingExamples();
    unknownBucket[3] = { ...unknownBucket[3], predictedBucketId: 'invented-bucket' };
    expect(evaluateMistakeCalibration({
      endpoint, reportedModel: 'gpt-4o-2026-01-01', taskId: 'record-purpose', rubricDigest, allowedBucketIds, examples: unknownBucket,
    })).toMatchObject({ passed: false, reasons: expect.arrayContaining(['unknown_bucket_id']) });

    // Missing dev split -> rejected.
    const noDev = buildPassingExamples().filter(e => e.split === 'holdout');
    expect(evaluateMistakeCalibration({
      endpoint, reportedModel: 'gpt-4o-2026-01-01', taskId: 'record-purpose', rubricDigest, allowedBucketIds, examples: noDev,
    })).toMatchObject({ passed: false, reasons: expect.arrayContaining(['missing_dev_split']) });

    // Family overlap between dev and holdout (same task AND cross-task) -> rejected.
    const leakedFamily = buildPassingExamples();
    leakedFamily[2] = { ...leakedFamily[2], scenarioFamily: 'family-dev' };
    expect(evaluateMistakeCalibration({
      endpoint, reportedModel: 'gpt-4o-2026-01-01', taskId: 'record-purpose', rubricDigest, allowedBucketIds, examples: leakedFamily,
    })).toMatchObject({ passed: false, reasons: expect.arrayContaining(['family_leakage']) });

    const crossTaskLeak: MistakeCalibrationExample[] = [
      ...buildPassingExamples(),
      { ...tuple, exampleId: 'other-task-dev', scenarioFamily: 'family-holdout-a', split: 'dev', taskId: 'resolve-ownership', expectedBucketId: 'missing-purpose', predictedBucketId: 'missing-purpose', confidence: 0.9, solutionLeaked: false },
    ];
    expect(evaluateMistakeCalibration({
      endpoint, reportedModel: 'gpt-4o-2026-01-01', taskId: 'record-purpose', rubricDigest, allowedBucketIds, examples: crossTaskLeak,
    })).toMatchObject({ passed: false, reasons: expect.arrayContaining(['family_leakage']) });

    // Order-independent baselineBrierScore on tied dev class counts.
    const ordered = buildPassingExamples();
    const reversedDev = [ordered[1], ordered[0], ...ordered.slice(2)];
    const r1 = evaluateMistakeCalibration({
      endpoint, reportedModel: 'gpt-4o-2026-01-01', taskId: 'record-purpose', rubricDigest, allowedBucketIds, examples: ordered,
    });
    const r2 = evaluateMistakeCalibration({
      endpoint, reportedModel: 'gpt-4o-2026-01-01', taskId: 'record-purpose', rubricDigest, allowedBucketIds, examples: reversedDev,
    });
    expect(r1.baselineBrierScore).toBe(r2.baselineBrierScore);

    // Solution leak -> rejected.
    const leakedSolution = buildPassingExamples();
    leakedSolution[3] = { ...leakedSolution[3], solutionLeaked: true };
    expect(evaluateMistakeCalibration({
      endpoint, reportedModel: 'gpt-4o-2026-01-01', taskId: 'record-purpose', rubricDigest, allowedBucketIds, examples: leakedSolution,
    })).toMatchObject({ passed: false, reasons: expect.arrayContaining(['solution_leakage']) });
  });

  test('live manifest verifier enforces numeric gates and unaided transfer evidence (even when passed: true) and scans all entries (P1 #4, P2 #5)', () => {
    const passingEntry: MistakeCalibrationManifestEntry = {
      endpoint,
      reportedModel: 'gpt-4o-2026-01-01',
      taskId: 'record-purpose',
      rubricVersion: 1,
      rubricDigest,
      datasetDigest: 'a'.repeat(64),
      minConfidence: 0.7,
      holdoutFamilies: ['family-holdout-a'],
      holdoutSampleCount: 16,
      coverage: 0.9,
      ece: 0.03,
      brierScore: 0.08,
      baselineBrierScore: 0.24,
      nonAbstainedPrecision: 0.92,
      solutionLeakCount: 0,
      unaidedTransferPassed: true,
      unaidedAccuracyLift: 0.2,
      unaidedViolationCount: 0,
      passed: true,
    };

    // P2 #5: An older rubric entry listed FIRST does not block a matching current-rubric entry listed second!
    const oldRubricEntry: MistakeCalibrationManifestEntry = { ...passingEntry, rubricDigest: 'd'.repeat(64) };
    expect(verifyMistakeCalibrationManifest([oldRubricEntry, passingEntry], {
      endpoint, reportedModel: 'gpt-4o-2026-01-01', taskId: 'record-purpose', rubricVersion: 1, rubricDigest,
    })).toEqual({ status: 'verified', reason: 'ok', minConfidence: 0.7 });

    // P1 #2 (Round 2): Duplicate/conflicting entries for the EXACT same tuple fail closed even if one passes!
    const leakingSameTuple: MistakeCalibrationManifestEntry = { ...passingEntry, solutionLeakCount: 1, passed: false };
    expect(verifyMistakeCalibrationManifest([leakingSameTuple, passingEntry], {
      endpoint, reportedModel: 'gpt-4o-2026-01-01', taskId: 'record-purpose', rubricVersion: 1, rubricDigest,
    })).toMatchObject({ status: 'unverified', reason: 'conflicting_manifest' });
    expect(verifyMistakeCalibrationManifest([passingEntry, passingEntry], {
      endpoint, reportedModel: 'gpt-4o-2026-01-01', taskId: 'record-purpose', rubricVersion: 1, rubricDigest,
    })).toMatchObject({ status: 'unverified', reason: 'conflicting_manifest' });

    // P1 #4: Entries with passed: true but failing numeric thresholds or missing unaided transfer MUST stay 'unverified'!
    const forgedEntries: MistakeCalibrationManifestEntry[] = [
      { ...passingEntry, holdoutSampleCount: 1 },
      { ...passingEntry, ece: 0.12 },
      { ...passingEntry, brierScore: 0.24, baselineBrierScore: 0.24 },
      { ...passingEntry, nonAbstainedPrecision: 0.4 },
      { ...passingEntry, coverage: 0.2 },
      { ...passingEntry, unaidedTransferPassed: false },
      { ...passingEntry, unaidedAccuracyLift: 0 },
      { ...passingEntry, unaidedViolationCount: 1 },
    ];
    for (const forged of forgedEntries) {
      expect(verifyMistakeCalibrationManifest([forged], {
        endpoint, reportedModel: 'gpt-4o-2026-01-01', taskId: 'record-purpose', rubricVersion: 1, rubricDigest,
      })).toMatchObject({ status: 'unverified', reason: 'failed_gate' });
    }

    // A mutable alias never verifies: the manifest entry can only match a reply reporting the same string,
    // and an alias reply is refused as alias_only before any entry is consulted.
    expect(verifyMistakeCalibrationManifest([passingEntry], {
      endpoint, reportedModel: 'gpt-4o-latest', taskId: 'record-purpose', rubricVersion: 1, rubricDigest,
    })).toMatchObject({ status: 'unverified', reason: 'alias_only' });
    const aliasEntry: MistakeCalibrationManifestEntry = { ...passingEntry, reportedModel: 'example-latest' };
    expect(verifyMistakeCalibrationManifest([aliasEntry], {
      endpoint, reportedModel: 'example-latest', taskId: 'record-purpose', rubricVersion: 1, rubricDigest,
    })).toMatchObject({ status: 'unverified', reason: 'alias_only' });
    for (const alias of ['gpt-4o-preview', 'model:stable', 'claude-current']) {
      expect(verifyMistakeCalibrationManifest([{ ...passingEntry, reportedModel: alias }], {
        endpoint, reportedModel: alias, taskId: 'record-purpose', rubricVersion: 1, rubricDigest,
      })).toMatchObject({ status: 'unverified', reason: 'alias_only' });
    }
    // An entry missing its dataset binding is malformed.
    const { datasetDigest: _dropped, ...unbound } = passingEntry;
    expect(verifyMistakeCalibrationManifest([unbound as MistakeCalibrationManifestEntry], {
      endpoint, reportedModel: 'gpt-4o-2026-01-01', taskId: 'record-purpose', rubricVersion: 1, rubricDigest,
    })).toMatchObject({ status: 'unverified', reason: 'invalid_manifest' });
  });

  test('unaided-outcome study helper rejects duplicate trialIds, seen tasks, enabled assistance controls, and any hint/coach/classifier usage (P2 #7)', () => {
    expect(UNAIDED_EVALUATION_POLICY).toEqual({
      hintsAllowed: false,
      coachAllowed: false,
      classifierAllowed: false,
      solutionRevealAllowed: false,
    });
    expect(assertUnaidedEvaluationPolicy({ hintsUsed: 0, assisted: false }, { coachRequests: 0, classifierRequests: 0 }))
      .toEqual({ valid: true, violations: [] });
    expect(assertUnaidedEvaluationPolicy({ hintsUsed: 1, assisted: true }, { coachRequests: 1, classifierRequests: 1 }))
      .toEqual({ valid: false, violations: ['hints_used', 'solution_revealed', 'coach_used', 'classifier_used'] });

    const baseFlags = {
      unseenTask: true, hintsDisabled: true, coachingDisabled: true, classifierDisabled: true, solutionRevealDisabled: true,
      hintsUsed: 0, assisted: false, coachRequests: 0, classifierRequests: 0, solutionLeaks: 0,
    };
    const passingTrials: UnaidedOutcomeTrial[] = [
      { trialId: 'c1', arm: 'control', scenarioFamily: 'unseen-a', freshTaskId: 'task-x', passed: false, ...baseFlags },
      { trialId: 'c2', arm: 'control', scenarioFamily: 'unseen-b', freshTaskId: 'task-y', passed: true, ...baseFlags },
      { trialId: 't1', arm: 'classifier_trained', scenarioFamily: 'unseen-a', freshTaskId: 'task-x', passed: true, ...baseFlags },
      { trialId: 't2', arm: 'classifier_trained', scenarioFamily: 'unseen-b', freshTaskId: 'task-y', passed: true, ...baseFlags },
    ];
    expect(evaluateUnaidedOutcomeStudy(passingTrials)).toMatchObject({
      passed: true,
      controlAccuracy: 0.5,
      trainedAccuracy: 1,
      accuracyLift: 0.5,
      unaidedViolationCount: 0,
      solutionLeakCount: 0,
      reasons: [],
    });

    // Duplicate trialId across arms -> rejected.
    const dupTrial = passingTrials.map((trial, i) => (i === 2 ? { ...trial, trialId: 'c1' } : trial));
    expect(evaluateUnaidedOutcomeStudy(dupTrial)).toMatchObject({
      passed: false,
      reasons: expect.arrayContaining(['duplicate_trial_id']),
    });

    // Hints enabled or task not unseen -> rejected.
    const enabledHints = passingTrials.map((trial, i) => (i === 2 ? { ...trial, hintsDisabled: false } : trial));
    expect(evaluateUnaidedOutcomeStudy(enabledHints)).toMatchObject({
      passed: false,
      unaidedViolationCount: 1,
      reasons: expect.arrayContaining(['unaided_policy_violation']),
    });

    // Mismatched task sets across control vs trained arms -> rejected (P2 #5 Round 2).
    const mismatchedTasks = passingTrials.map((trial, i) => (i === 3 ? { ...trial, freshTaskId: 'easier-task-z' } : trial));
    expect(evaluateUnaidedOutcomeStudy(mismatchedTasks)).toMatchObject({
      passed: false,
      reasons: expect.arrayContaining(['mismatched_task_sets']),
    });

    // P2 #3 (Round 3): Same freshTaskId under DIFFERENT scenarioFamily across arms MUST also fail as mismatched_task_sets!
    const mismatchedFamilies = passingTrials.map((trial, i) => (i === 3 ? { ...trial, scenarioFamily: 'other-family-z' } : trial));
    expect(evaluateUnaidedOutcomeStudy(mismatchedFamilies)).toMatchObject({
      passed: false,
      reasons: expect.arrayContaining(['mismatched_task_sets']),
    });
  });
});
