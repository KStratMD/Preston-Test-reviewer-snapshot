// Guided-practice C: the explicit practice save (`squire-practice` schema 1), strict restore validation and the local
// learning report (`squire-learning-report` schema 1). Every error carries a fixed code and fixed text: no submitted
// version string, key path, JSON/Zod/library message or document content is echoed.
import { z } from 'zod';
import { checkJsonBounds } from '../engagement/bounds';
import { coveredDigest } from '../engagement/baselines';
import { parseEngagementFile } from '../engagement/persistence';
import { sortKeys } from '../engagement/serialize';
import { CURRICULUM_VERSION, Counter, Timestamp, GRADER_VERSION, Key, LIMITS, PRACTICE_FORMAT, PRACTICE_SCHEMA_VERSION, PRACTICE_SUFFIX, ProgressSchema, REPORT_FORMAT, REPORT_SCHEMA_VERSION, REPORT_STATEMENT, REPORT_SUFFIX, type Attempt, type ParsePracticeResponse, type PracticeFileErrorCode, type PracticeState, type Progress } from './contracts';
import { findTask, validateScenarioInvariants, type Scenario, type ScenarioRepository } from './scenario';
import { checkBudgets, classifyAttempt, serializePracticeState, type PracticeSession } from './sessions';
import { C1_PATHS, D_PATHS, policyForVersions, REPORT_SCHEMA_VERSIONS } from './versionPolicy';

export const PRACTICE_FILE_MESSAGES: Record<PracticeFileErrorCode, string> = {
  too_large: 'This practice file is larger than 256 KiB. It was not opened; your current work is unchanged.',
  invalid_json: 'This file is not valid JSON. It was not opened; your current work is unchanged.',
  too_deep: 'This file is nested more deeply or holds longer text than a practice file allows. It was not opened.',
  wrong_format: 'This is not a practice file (.squire-practice.json). Engagement files, learning reports, verification envelopes and tutorial progress cannot be opened here.',
  unsupported_version: 'This practice file was saved by a different version of the practice course or scenario. Your file is unchanged; open it with the matching version, or start the scenario again here.',
  invalid_structure: 'This practice file does not have the expected structure. It was not opened; your current work is unchanged.',
  invalid_document: 'The engagement inside this practice file failed validation. It was not opened; your current work is unchanged.',
  scenario_mismatch: 'The engagement inside this practice file does not belong to this scenario or changes fixed scenario records. It was not opened.',
  invalid_progress: 'The progress inside this practice file names tasks, questions or results this scenario does not have. It was not opened.',
  budget_exceeded: 'This practice file exceeds the practice size or counter limits. It was not opened; your current work is unchanged.',
};
const failure = (code: PracticeFileErrorCode): ParsePracticeResponse => ({ ok: false, code, message: PRACTICE_FILE_MESSAGES[code] });
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

const PracticeFileSchema = z.object({
  mode: z.literal('playground').optional(),
  format: z.literal(PRACTICE_FORMAT), practiceSchemaVersion: z.union([z.literal(PRACTICE_SCHEMA_VERSION), z.literal(2)]),
  scenario: z.object({ id: Key, version: z.number().int().min(1).max(LIMITS.counter) }).strict(),
  curriculumVersion: z.union([z.literal(CURRICULUM_VERSION), z.literal(2)]), graderVersion: z.union([z.literal(GRADER_VERSION), z.literal(2)]), path: z.enum(D_PATHS),
  savedAt: Timestamp, epoch: Counter, document: z.unknown(), checkpoint: z.unknown(), progress: ProgressSchema,
}).strict();

/** Per-task identifiers inside progress must all belong to the scenario. */
function progressValid(scenario: Scenario, progress: Progress): boolean {
  if (!findTask(scenario, progress.currentTaskId)) return false;
  const anchors = new Set(scenario.anchors.map(a => a.id));
  for (const [taskId, t] of Object.entries(progress.tasks)) {
    const task = findTask(scenario, taskId); if (!task) return false;
    const choiceOk = (choices: Record<string, string>) => Object.entries(choices).every(([q, c]) => task.questions.some(x => x.id === q && x.choices.some(y => y.id === c)));
    if (!choiceOk(t.answers.choices) || t.hintsUsed > task.hints.length || t.totalAttempts < t.attempts.length) return false;
    for (const a of t.attempts) {
      if (a.taskId !== taskId || a.scenarioVersion !== scenario.version || a.curriculumVersion !== scenario.curriculumVersion || a.graderVersion !== scenario.graderVersion || !choiceOk(a.selectedChoices) || a.hintsUsed > task.hints.length) return false;
      if (!a.criteria.every(c => task.criteria.some(x => x.id === c.id)) || !a.questions.every(q => task.questions.some(x => x.id === q.id)) || !a.failedAnchors.every(id => anchors.has(id))) return false;
    }
  }
  return true;
}

/** Strict restore validation in the documented order. The accepted state is normalized for a new session: epoch 0 and every attempt stamped restored. */
export function parsePracticeFile(raw: unknown, repository: ScenarioRepository): ParsePracticeResponse {
  if (typeof raw !== 'string') return failure('invalid_structure');
  if (Buffer.byteLength(raw, 'utf8') > LIMITS.practiceFileBytes) return failure('too_large');
  let json: unknown; try { json = JSON.parse(raw); } catch { return failure('invalid_json'); }
  if (checkJsonBounds(json).length) return failure('too_deep');
  if (!isRecord(json) || json.format !== PRACTICE_FORMAT) return failure('wrong_format'); // engagement, report, envelope, legacy progress and unknown JSON alike
  const scenarioRef = isRecord(json.scenario) ? json.scenario : {};
  const scenario = typeof scenarioRef.id === 'string' && typeof scenarioRef.version === 'number' ? repository.get(scenarioRef.id, scenarioRef.version) : undefined;
  if (!scenario || scenario.curriculumVersion !== json.curriculumVersion || scenario.graderVersion !== json.graderVersion || !policyForVersions({ scenarioSchemaVersion: scenario.scenarioSchemaVersion, practiceSchemaVersion: json.practiceSchemaVersion, curriculumVersion: json.curriculumVersion, graderVersion: json.graderVersion })) return failure('unsupported_version');
  const parsed = PracticeFileSchema.safeParse(json); if (!parsed.success) return failure('invalid_structure');
  const file = parsed.data;
  if (file.mode === 'playground' && Object.values(file.progress.tasks).some(t => t.totalAttempts !== 0 || t.attempts.length !== 0)) return failure('invalid_progress');
  if (scenario.scenarioSchemaVersion === 1 && !(C1_PATHS as readonly string[]).includes(file.path)) return failure('invalid_structure');
  if (file.path !== scenario.path) return failure('scenario_mismatch');
  const documents = [file.document, file.checkpoint].map(d => parseEngagementFile(JSON.stringify(d)));
  const [document, checkpoint] = documents.map(d => (d.ok === true ? d.document : undefined));
  if (!document || !checkpoint) return failure('invalid_document');
  if (validateScenarioInvariants(scenario, document).length || validateScenarioInvariants(scenario, checkpoint).length) return failure('scenario_mismatch');
  if (!progressValid(scenario, file.progress)) return failure('invalid_progress');
  const progress: Progress = { currentTaskId: file.progress.currentTaskId, tasks: Object.fromEntries(Object.entries(file.progress.tasks).map(([id, t]) => [id, { ...t, attempts: t.attempts.map(a => ({ ...a, restored: true })) }])) };
  const state: PracticeState = { document, checkpoint, progress, epoch: 0, ...(file.mode ? { mode: file.mode } : {}) };
  if (checkBudgets(scenario, { ...state, epoch: file.epoch }).length) return failure('budget_exceeded');
  return { ok: true, scenarioId: scenario.id, scenarioVersion: scenario.version, state };
}

const shortId = (sessionId: string) => sessionId.replace(/[^a-f0-9]/g, '').slice(0, 12);
/** Opaque file names from the allowlisted scenario ID and session prefix; never typed titles. */
export const practiceFileName = (scenario: Scenario, sessionId: string): string => `${scenario.id}-${shortId(sessionId)}${PRACTICE_SUFFIX}`;
export const reportFileName = (scenario: Scenario, sessionId: string): string => `${scenario.id}-${shortId(sessionId)}${REPORT_SUFFIX}`;
export function savePractice(session: PracticeSession, savedAt: string): { fileName: string; bytes: string } {
  return { fileName: `${session.state.mode ? 'playground-' : ''}${practiceFileName(session.scenario, session.id)}`, bytes: serializePracticeState(session.scenario, session.state, savedAt) };
}

const historyEntry = (a: Attempt) => ({ attempt: a.attempt, at: a.at, outcome: a.outcome, restored: a.restored, revision: a.revision, coveredDigest: a.coveredDigest, epoch: a.epoch, evidenceGen: a.evidenceGen, scenarioVersion: a.scenarioVersion, curriculumVersion: a.curriculumVersion, graderVersion: a.graderVersion, assisted: a.assisted, hintsUsed: a.hintsUsed, criteria: a.criteria, questions: a.questions, failedAnchors: a.failedAnchors });
/** Local learning evidence: IDs, statuses, counts and associations only. No interview/response/reflection/mapping payload. */
export function buildLearningReport(session: PracticeSession, generatedAt: string): { fileName: string; bytes: string } {
  const { scenario, state } = session;
  const report = {
    format: REPORT_FORMAT, reportSchemaVersion: scenario.scenarioSchemaVersion === 2 ? REPORT_SCHEMA_VERSIONS.d2 : REPORT_SCHEMA_VERSION, statement: REPORT_STATEMENT, generatedAt,
    scenario: { id: scenario.id, version: scenario.version }, curriculumVersion: scenario.curriculumVersion, graderVersion: scenario.graderVersion, path: scenario.path, restoredSession: session.restored,
    current: { revision: state.document.revision.number, coveredDigest: coveredDigest(state.document), epoch: state.epoch, evidenceGen: session.evidenceGen },
    tasks: scenario.tasks.map(task => {
      const t = state.progress.tasks[task.id];
      const latest = t?.attempts[t.attempts.length - 1];
      return { taskId: task.id, status: classifyAttempt(latest, session), totalAttempts: t?.totalAttempts ?? 0, retainedAttempts: t?.attempts.length ?? 0, hintsUsed: t?.hintsUsed ?? 0, assisted: t?.assisted ?? false, history: (t?.attempts ?? []).map(historyEntry) };
    }),
  };
  return { fileName: reportFileName(scenario, session.id), bytes: JSON.stringify(sortKeys(report), null, 2) + '\n' };
}
