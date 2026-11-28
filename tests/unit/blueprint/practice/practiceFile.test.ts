import fs from 'node:fs';
import { createBaseline } from '../../../../src/blueprint/engagement/baselines';
import { parseEngagementFile, serializeEngagement } from '../../../../src/blueprint/engagement/persistence';
import { generatePackage } from '../../../../src/blueprint/engagement/packages/generate';
import { sortKeys } from '../../../../src/blueprint/engagement/serialize';
import { LIMITS, REPORT_STATEMENT, SAVED_AT_PROBE, type AssessAllRequest, type AssessRequest, type GeneratePackageRequest, type PracticeState, type Progress, type TaskAnswers } from '../../../../src/blueprint/practice/contracts';
import { assessAll, assessTask } from '../../../../src/blueprint/practice/grader';
import { PRACTICE_FILE_MESSAGES, buildLearningReport, parsePracticeFile, practiceFileName, savePractice } from '../../../../src/blueprint/practice/practiceFile';
import { loadScenarioRepository, type Scenario, type ScenarioRepository } from '../../../../src/blueprint/practice/scenario';
import { attemptFrom, checkBudgets, classifyAttempt, initialState, serializePracticeState, type PracticeSession } from '../../../../src/blueprint/practice/sessions';
import { correctAnswers, counterDeps, FIXTURE_PRIVATE, solveThrough, T_LEARNER } from './support';

let repository: ScenarioRepository; let scenario: Scenario;
beforeAll(() => { repository = loadScenarioRepository(); scenario = repository.get('order-to-cash-discovery', 1) as Scenario; });
const SID = 'ab12cd34ef56'.padEnd(64, '0');
const sessionOf = (state: PracticeState, evidenceGen = 0, restored = false): PracticeSession => ({ id: SID, scenario, restored, state, evidenceGen, dirty: false, lastActivity: 0, opTicket: 0, latestTicket: {}, technicalChecks: {}, released: false });
const bytes = (value: unknown) => Buffer.byteLength(typeof value === 'string' ? value : JSON.stringify(value), 'utf8');
const WORST_REFLECTION = String.fromCharCode(1).repeat(LIMITS.reflectionChars); // six escaped bytes per character in JSON

async function progressWithAttempts(document: PracticeState['document'], tasks: string[], reflection?: string): Promise<Progress> {
  const progress: Progress = { currentTaskId: tasks[tasks.length - 1] ?? scenario.tasks[0].id, tasks: {} };
  for (const taskId of tasks) {
    const answers: TaskAnswers = { ...correctAnswers(scenario, taskId), ...(reflection ? { reflection } : {}) };
    const assessment = await assessTask(scenario, document, taskId, answers, {});
    progress.tasks[taskId] = { answers, hintsUsed: 1, assisted: false, totalAttempts: 1, attempts: [attemptFrom(scenario, assessment, { at: T_LEARNER, epoch: 3, evidenceGen: 1, answers, hintsUsed: 1, assisted: false })] };
  }
  return progress;
}
async function validState(): Promise<PracticeState> {
  const solved = solveThrough(scenario, 'resolve-ownership');
  return { document: solved.document, checkpoint: solveThrough(scenario, 'capture-third-response').document, progress: await progressWithAttempts(solved.document, ['record-purpose', 'resolve-ownership'], 'Reflection <b>inert</b> "quoted"'), epoch: 7 };
}

describe('practice file round trip', () => {
  it('saves canonical pretty JSON under an opaque name and restores normalized state (epoch 0, every attempt restored)', async () => {
    const state = await validState(); const saved = savePractice(sessionOf(state), '2026-09-16T11:00:00.000Z');
    expect(saved.fileName).toBe(practiceFileName(scenario, SID)); expect(saved.fileName).toBe('order-to-cash-discovery-ab12cd34ef56.squire-practice.json');
    expect(saved.bytes.endsWith('}\n')).toBe(true); expect(saved.bytes).toBe(JSON.stringify(sortKeys(JSON.parse(saved.bytes)), null, 2) + '\n');
    expect(saved.bytes).toContain('Reflection <b>inert</b>'); // the save includes learner-entered text, as the shell warns
    const restored = parsePracticeFile(saved.bytes, repository);
    if (restored.ok === false) throw new Error(restored.code);
    const expected: PracticeState = { ...state, epoch: 0, progress: { ...state.progress, tasks: Object.fromEntries(Object.entries(state.progress.tasks).map(([id, t]) => [id, { ...t, attempts: t.attempts.map(a => ({ ...a, restored: true })) }])) } };
    expect(JSON.stringify(sortKeys(restored.state))).toBe(JSON.stringify(sortKeys(expected)));
    expect(restored.state.progress.tasks['record-purpose'].answers.reflection).toBe('Reflection <b>inert</b> "quoted"'); // HTML-like text stays inert data
  });
  it('accepts exactly 256 KiB and rejects one byte more', async () => {
    const text = serializePracticeState(scenario, await validState(), T_LEARNER);
    expect(parsePracticeFile(text + ' '.repeat(LIMITS.practiceFileBytes - bytes(text)), repository)).toMatchObject({ ok: true });
    expect(parsePracticeFile(text + ' '.repeat(LIMITS.practiceFileBytes - bytes(text) + 1), repository)).toEqual({ ok: false, code: 'too_large', message: PRACTICE_FILE_MESSAGES.too_large });
  });
});

describe('strict restore validation (fixed codes, fixed text, nothing echoed)', () => {
  const SENTINEL = 'EVIL-SENTINEL-7f3a';
  const mutate = async (change: (file: Record<string, any>) => void | string) => {
    const file = JSON.parse(serializePracticeState(scenario, await validState(), T_LEARNER)) as Record<string, any>;
    const replaced = change(file); return typeof replaced === 'string' ? replaced : JSON.stringify(file);
  };
  const deep = (n: number): unknown => (n === 0 ? 'x' : { [SENTINEL]: deep(n - 1) });
  const cases: [string, (f: Record<string, any>) => void | string, string | string[]][] = [
    ['malformed JSON', () => `{"format": "squire-practice", "${SENTINEL}"`, 'invalid_json'],
    ['depth 33', () => JSON.stringify({ format: 'squire-practice', nested: deep(33) }), 'too_deep'],
    ['ordinary engagement file', () => serializeEngagement(scenario.startDocument, T_LEARNER), 'wrong_format'],
    ['verification envelope', () => JSON.stringify({ exportSchemaVersion: 1, validation: { executable: true } }), 'wrong_format'],
    ['legacy tutorial progress', () => JSON.stringify({ version: 1, drafts: [], completed: [] }), 'wrong_format'],
    ['learning report', () => buildLearningReport(sessionOf(initialState(scenario)), T_LEARNER).bytes, 'wrong_format'],
    ['practice envelope without format', f => { delete f.format; }, 'wrong_format'],
    ['unknown practice schema version', f => { f.practiceSchemaVersion = 2; }, 'unsupported_version'],
    ['unknown curriculum version', f => { f.curriculumVersion = SENTINEL; }, 'unsupported_version'],
    ['unknown grader version', f => { f.graderVersion = 99; }, 'unsupported_version'],
    ['unknown scenario version', f => { f.scenario.version = 2; }, 'unsupported_version'],
    ['unknown scenario id', f => { f.scenario.id = SENTINEL.toLowerCase(); }, 'unsupported_version'],
    ['unknown top-level key', f => { f[SENTINEL] = 1; }, 'invalid_structure'],
    ['unsupported path', f => { f.path = 'technical'; }, 'invalid_structure'],
    ['mismatched identity in the document', f => { f.document.engagementId = 'eng_ffffffff'; }, 'scenario_mismatch'],
    ['mismatched identity in the checkpoint', f => { f.checkpoint.engagementId = 'eng_ffffffff'; }, 'scenario_mismatch'],
    ['invalid checkpoint references', f => { f.checkpoint.links.push({ id: 'link_ffffffff', kind: 'satisfied_by', from: { type: 'requirement', id: 'req_ffffffff' }, to: { type: 'deliverable', id: f.checkpoint.delivery.deliverables[0].id } }); }, 'invalid_document'],
    ['checkpoint document schema', f => { f.checkpoint.context.profile = SENTINEL; }, 'invalid_document'],
    ['attachment in the document', f => { f.document.attachments.push({ id: 'att_ffffffff', kind: 'raw_v1_import', importedAt: T_LEARNER, sha256: 'f'.repeat(64), document: {}, findings: [] }); }, 'invalid_document'],
    ['changed original response provenance', f => { f.document.discovery.responses[0].respondentRef = SENTINEL; }, 'scenario_mismatch'],
    ['changed golden canon in the checkpoint', f => { f.checkpoint.technical.mappings[0].goldenCases[0].expected.fields.orderStatus = SENTINEL; }, 'scenario_mismatch'],
    ['unknown task key', f => { f.progress.tasks['ghost-task'] = f.progress.tasks['record-purpose']; }, 'invalid_progress'],
    ['unknown current task', f => { f.progress.currentTaskId = 'ghost-task'; }, 'invalid_progress'],
    ['unknown criterion id in an attempt', f => { f.progress.tasks['record-purpose'].attempts[0].criteria.push({ id: 'ghost-criterion', status: 'met' }); }, 'invalid_progress'],
    ['unknown failed anchor id', f => { f.progress.tasks['record-purpose'].attempts[0].failedAnchors.push('ghost-anchor'); }, 'invalid_progress'],
    ['unknown choice id', f => { f.progress.tasks['record-purpose'].answers.choices['purpose-effect'] = 'ghost-choice'; }, 'invalid_progress'],
    ['attempt for another task', f => { f.progress.tasks['record-purpose'].attempts[0].taskId = 'resolve-ownership'; }, 'invalid_progress'],
    ['six retained attempts', f => { const t = f.progress.tasks['record-purpose']; t.attempts = Array(6).fill(t.attempts[0]); t.totalAttempts = 6; }, 'invalid_structure'],
    ['unknown message field in a stored attempt', f => { f.progress.tasks['record-purpose'].attempts[0].message = SENTINEL; }, 'invalid_structure'],
    ['reflection over 500 characters', f => { f.progress.tasks['record-purpose'].answers.reflection = 'r'.repeat(LIMITS.reflectionChars + 1); }, 'invalid_structure'],
    ['counter overflow', f => { f.progress.tasks['record-purpose'].totalAttempts = LIMITS.counter + 1; }, 'invalid_structure'],
    ['epoch overflow', f => { f.epoch = LIMITS.counter + 1; }, 'invalid_structure'],
    ['key outside the closed grammar', f => { f.progress.tasks[`${SENTINEL} <script>`] = f.progress.tasks['record-purpose']; }, 'invalid_structure'],
    ['over-long key', f => { f.progress.tasks['k'.repeat(65)] = f.progress.tasks['record-purpose']; }, 'invalid_structure'],
    ['free-text attempt timestamp (Codex checkpoint P2)', f => { f.progress.tasks['record-purpose'].attempts[0].at = 'PRIVATE-RESTORED-TIMESTAMP-SENTINEL'; }, 'invalid_structure'],
    ['non-canonical attempt timestamp', f => { f.progress.tasks['record-purpose'].attempts[0].at = '2026-09-16 10:00'; }, 'invalid_structure'],
    ['impossible attempt date', f => { f.progress.tasks['record-purpose'].attempts[0].at = '2026-02-30T10:00:00.000Z'; }, 'invalid_structure'],
    ['free-text savedAt', f => { f.savedAt = 'PRIVATE-RESTORED-TIMESTAMP-SENTINEL'; }, 'invalid_structure'],
    ['non-string restore input', () => undefined, 'invalid_structure'],
  ];
  it.each(cases)('rejects %s', async (name, change, code) => {
    const raw = name === 'non-string restore input' ? { raw: 1 } : await mutate(change);
    const result = parsePracticeFile(raw, repository);
    expect(result.ok).toBe(false); if (result.ok) return;
    expect(Array.isArray(code) ? code : [code]).toContain(result.code);
    expect(result.message).toBe(PRACTICE_FILE_MESSAGES[result.code]);
    expect(JSON.stringify(result)).not.toMatch(/EVIL-SENTINEL|PRIVATE-RESTORED|ghost|<script>|kkkk/i);
  });
  it('ordinary engagement import rejects practice and report bytes', async () => {
    const state = await validState();
    for (const text of [savePractice(sessionOf(state), T_LEARNER).bytes, buildLearningReport(sessionOf(state), T_LEARNER).bytes]) expect(parseEngagementFile(text)).toMatchObject({ ok: false, format: 'unknown' });
  });
});

describe('restored progress is untrusted history; the current artifact is re-graded', () => {
  it('an editable failing anchor state restores and then fails fresh grading', async () => {
    const state = await validState(); const doc = structuredClone(state.document); doc.technical.mappings[0].selectedForDelivery = false;
    const restored = parsePracticeFile(serializePracticeState(scenario, { ...state, document: doc }, T_LEARNER), repository);
    if (restored.ok === false) throw new Error(restored.code);
    const fresh = await assessTask(scenario, restored.state.document, 'record-purpose', correctAnswers(scenario, 'record-purpose'), {});
    expect(fresh).toMatchObject({ passed: false, failedAnchors: ['mapping-difficult-delivery'] });
  });
  it('a spoofed all-passed history over the unsolved start gives no current pass', async () => {
    const start = scenario.startDocument; const progress: Progress = { currentTaskId: 'baseline-and-export', tasks: {} };
    for (const task of scenario.tasks) {
      const answers = correctAnswers(scenario, task.id); const real = await assessTask(scenario, start, task.id, answers, {});
      const spoof = { ...attemptFrom(scenario, real, { at: T_LEARNER, epoch: 0, evidenceGen: 0, answers, hintsUsed: 0, assisted: false }), outcome: 'passed' as const, failedAnchors: [], criteria: real.criteria.map(c => ({ id: c.id, status: 'met' as const })) };
      progress.tasks[task.id] = { answers, hintsUsed: 0, assisted: false, totalAttempts: 1, attempts: [spoof] };
    }
    const restored = parsePracticeFile(serializePracticeState(scenario, { document: start, checkpoint: start, progress, epoch: 0 }, T_LEARNER), repository);
    if (restored.ok === false) throw new Error(restored.code);
    const session = sessionOf(restored.state, 0, true);
    for (const task of scenario.tasks) {
      const attempt = restored.state.progress.tasks[task.id].attempts[0];
      expect(attempt.restored).toBe(true); expect(classifyAttempt(attempt, session)).toBe('stale'); // same revision/digest/epoch 0 still never current
      expect((await assessTask(scenario, restored.state.document, task.id, restored.state.progress.tasks[task.id].answers, {})).passed).toBe(false);
    }
  });
  it('a solved final artifact still needs package regeneration after restore (evidence is never saved)', async () => {
    const solved = solveThrough(scenario); const answers = correctAnswers(scenario, 'baseline-and-export');
    const saved = serializePracticeState(scenario, { ...initialState(scenario), document: solved.document }, T_LEARNER);
    expect(saved).not.toContain(solved.evidence.lastPackage!.audienceDigest);
    const restored = parsePracticeFile(saved, repository); if (restored.ok === false) throw new Error(restored.code);
    const fresh = await assessTask(scenario, restored.state.document, 'baseline-and-export', answers, {});
    expect(fresh.criteria.find(c => c.id === 'external-package-generated')).toMatchObject({ status: 'not_met', feedback: { reason: 'package_missing' } });
    expect((await assessTask(scenario, restored.state.document, 'baseline-and-export', answers, solved.evidence)).passed).toBe(true);
  });
});

describe('learning report', () => {
  it('cannot forward arbitrary restored history text: a free-text attempt timestamp is rejected before adoption, and accepted history timestamps are canonical (Codex checkpoint P2 repro)', async () => {
    const state = await validState();
    const tampered = structuredClone(state); tampered.progress.tasks['record-purpose'].attempts[0].at = 'PRIVATE-RESTORED-TIMESTAMP-SENTINEL';
    const rejected = parsePracticeFile(serializePracticeState(scenario, tampered, T_LEARNER), repository);
    expect(rejected).toEqual({ ok: false, code: 'invalid_structure', message: PRACTICE_FILE_MESSAGES.invalid_structure });
    const accepted = parsePracticeFile(serializePracticeState(scenario, state, T_LEARNER), repository); if (accepted.ok === false) throw new Error(accepted.code);
    const report = buildLearningReport(sessionOf(accepted.state, 0, true), T_LEARNER);
    expect(report.bytes).not.toContain('PRIVATE-RESTORED');
    const history = JSON.parse(report.bytes).tasks.flatMap((t: { history: { at: string }[] }) => t.history);
    expect(history.length).toBeGreaterThan(0);
    for (const entry of history) { expect(entry.at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/); expect(new Date(entry.at).toISOString()).toBe(entry.at); }
  });
  it('states its limits and carries IDs, statuses and counts only — no interview, response, reflection, prompt or private text', async () => {
    const solved = solveThrough(scenario, 'record-purpose');
    const state: PracticeState = { ...initialState(scenario), document: solved.document, progress: await progressWithAttempts(solved.document, ['record-purpose'], 'MY-PRIVATE-REFLECTION-SENTINEL <img src=x onerror=alert(1)>'), epoch: 3 };
    const report = buildLearningReport(sessionOf(state, 1), '2026-09-16T12:00:00.000Z');
    const parsed = JSON.parse(report.bytes);
    expect(report.fileName).toBe('order-to-cash-discovery-ab12cd34ef56.squire-learning-report.json');
    expect(parsed).toMatchObject({ format: 'squire-learning-report', reportSchemaVersion: 1, statement: REPORT_STATEMENT, scenario: { id: 'order-to-cash-discovery', version: 1 }, restoredSession: false, current: { revision: solved.document.revision.number, epoch: 3, evidenceGen: 1 } });
    expect(parsed.statement).toContain('not identity verification, customer acceptance or execution permission');
    expect(parsed.tasks.map((t: { taskId: string }) => t.taskId)).toEqual(scenario.tasks.map(t => t.id));
    expect(parsed.tasks[0]).toMatchObject({ taskId: 'record-purpose', status: 'passed', totalAttempts: 1, hintsUsed: 1, history: [{ outcome: 'passed', restored: false }] });
    expect(parsed.tasks[1]).toMatchObject({ status: 'none', totalAttempts: 0, history: [] });
    const later = JSON.parse(buildLearningReport(sessionOf({ ...state, epoch: 4 }, 1), '2026-09-16T12:00:00.000Z').bytes); // any accepted change after the check
    expect(later.tasks[0]).toMatchObject({ status: 'stale', history: [{ outcome: 'passed' }] }); // history keeps the pass; the report never presents it as current
    expect(JSON.parse(buildLearningReport(sessionOf(state, 1, true), T_LEARNER).bytes).restoredSession).toBe(true);
    const forbidden = ['MY-PRIVATE-REFLECTION-SENTINEL', 'onerror', FIXTURE_PRIVATE.interview, FIXTURE_PRIVATE.margin, FIXTURE_PRIVATE.customerRef, ...scenario.startDocument.discovery.responses.map(r => r.text), solved.document.context.purpose, ...scenario.tasks.flatMap(t => [t.title, ...t.questions.flatMap(q => [q.prompt, ...q.choices.map(c => c.text)])]), 'selectedChoices', 'clears-finding'];
    for (const text of forbidden) expect(report.bytes).not.toContain(text);
  });
});

describe('empirical fit gate (plan C §3) — stop if this fails; limits are not widened silently', () => {
  it('the complete six-task solution with two baselines, a checkpoint, five attempts per task and maximum reflections fits every budget and worker form', async () => {
    const deps = counterDeps(0xb0000001, T_LEARNER);
    const solved = solveThrough(scenario);
    const second = createBaseline(solved.document, deps); if (second.ok === false) throw new Error(second.message);
    const document = second.document; const baselineId = second.baseline.id;
    const external = generatePackage(document, baselineId, 'external_review', { generatedAt: T_LEARNER, packageId: 'pkg_b0000001', training: true });
    const evidence = { lastPackage: { baselineId, audience: 'external_review' as const, audienceDigest: external.audienceDigest } };
    const checkpoint = solveThrough(scenario, 'commercial-disposition').document;
    const answers: Record<string, TaskAnswers> = Object.fromEntries(scenario.tasks.map(t => [t.id, { ...correctAnswers(scenario, t.id), reflection: WORST_REFLECTION }]));
    const assessments = await assessAll(scenario, document, id => answers[id], evidence);
    expect(assessments.every(a => a.passed)).toBe(true);
    const progress: Progress = { currentTaskId: 'baseline-and-export', tasks: Object.fromEntries(scenario.tasks.map((t, i) => [t.id, {
      answers: answers[t.id], hintsUsed: t.hints.length, assisted: true, totalAttempts: LIMITS.counter,
      attempts: Array.from({ length: LIMITS.attemptsPerTask }, (_, n) => ({ ...attemptFrom(scenario, assessments[i], { at: SAVED_AT_PROBE, epoch: LIMITS.counter, evidenceGen: LIMITS.counter, answers: answers[t.id], hintsUsed: t.hints.length, assisted: true }), attempt: LIMITS.counter - n })),
    }])) };
    const state: PracticeState = { document, checkpoint, progress, epoch: LIMITS.counter };
    expect(document.history.baselines).toHaveLength(2);
    const file = serializePracticeState(scenario, state, SAVED_AT_PROBE);
    const pretty = (v: unknown) => JSON.stringify(sortKeys(v), null, 2) + '\n';
    const withProbe = (d: typeof document) => ({ ...d, revision: { ...d.revision, savedAt: SAVED_AT_PROBE } });
    const internal = generatePackage(document, baselineId, 'internal_full', { generatedAt: T_LEARNER, packageId: 'pkg_b0000002', training: true });
    const assessRequest: AssessRequest = { scenarioId: scenario.id, scenarioVersion: scenario.version, document, taskId: 'baseline-and-export', answers: answers['baseline-and-export'], evidence };
    const assessAllRequest: AssessAllRequest = { scenarioId: scenario.id, scenarioVersion: scenario.version, document, answers, evidence };
    const packageRequest: GeneratePackageRequest = { scenarioId: scenario.id, scenarioVersion: scenario.version, document, baselineId, audience: 'internal_full', generatedAt: T_LEARNER, packageId: 'pkg_b0000002' };
    const parsed = parsePracticeFile(file, repository); expect(parsed.ok).toBe(true);
    const measured = {
      documentBytes: bytes(pretty(withProbe(document))), checkpointBytes: bytes(pretty(withProbe(checkpoint))), progressBytes: bytes(pretty(progress)), fileBytes: bytes(file),
      parseRequestBytes: bytes({ raw: file }), parseResponseBytes: bytes(parsed), assessRequestBytes: bytes(assessRequest), assessResponseBytes: bytes(assessments[5]),
      assessAllRequestBytes: bytes(assessAllRequest), assessAllResponseBytes: bytes(assessments), packageRequestBytes: bytes(packageRequest),
      internalPackageResponseBytes: bytes({ artifacts: internal.artifacts, manifest: internal.manifest, audienceDigest: internal.audienceDigest }), externalPackageResponseBytes: bytes({ artifacts: external.artifacts, manifest: external.manifest, audienceDigest: external.audienceDigest }),
    };
    if (process.env.PRACTICE_FIT_REPORT) fs.writeFileSync(process.env.PRACTICE_FIT_REPORT, JSON.stringify({ limits: LIMITS, measured }, null, 2));
    expect(checkBudgets(scenario, state)).toEqual([]);
    expect(measured.documentBytes).toBeLessThanOrEqual(LIMITS.documentBytes); expect(measured.checkpointBytes).toBeLessThanOrEqual(LIMITS.documentBytes);
    expect(measured.progressBytes).toBeLessThanOrEqual(LIMITS.progressBytes); expect(measured.fileBytes).toBeLessThanOrEqual(LIMITS.practiceFileBytes);
    for (const key of ['parseRequestBytes', 'assessRequestBytes', 'assessAllRequestBytes', 'packageRequestBytes'] as const) expect({ [key]: measured[key] <= LIMITS.workerInputBytes }).toEqual({ [key]: true });
    for (const key of ['parseResponseBytes', 'assessResponseBytes', 'assessAllResponseBytes', 'internalPackageResponseBytes', 'externalPackageResponseBytes'] as const) expect({ [key]: measured[key] <= LIMITS.workerOutputBytes }).toEqual({ [key]: true });
  });
});
