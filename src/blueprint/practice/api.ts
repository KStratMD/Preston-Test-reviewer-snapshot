// Guided-practice C: the closed practice API. Composed only from allowlisted domain functions, the practice store and
// the practice runner; it never mounts or imports the ordinary workbench API, store or lifecycle. Every body is strict
// JSON; guarded routes compare expectedRevision/expectedEpoch with server state (client values are never authority).
// Prepare and commit are synchronous sections around compute; after every await the live session object, counters,
// revision/digest and operation ticket must still match, or nothing is committed.
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { applyEdit, type AuthoringDeps } from '../engagement/authoring';
import { ACCEPTANCE_LABEL, coveredDigest, createBaseline, recordAcceptance } from '../engagement/baselines';
import { projectTechnicalContract } from '../engagement/contract';
import { deriveReadiness, mappingDesignDigest, type ContractValidationResult, type TechnicalCheckResult } from '../engagement/readiness';
import { audienceProjectionDigest, projectBaseline, type Audience } from '../engagement/packages/projection';
import { QUESTIONNAIRE } from '../schema/questionnaire';
import { EMPTY_ANSWERS, Key, TaskAnswersSchema, type LessonDTO, type ParsePracticeResponse, type PracticeCommand, type Progress, type TaskAnswers, type TaskAssessment } from './contracts';
import { buildLearningReport, savePractice } from './practiceFile';
import { COMPUTE_MESSAGES, PracticeComputeError, type RunnerPort } from './runner';
import { catalogEntry, findTask, publicTaskFor, type Scenario, type ScenarioRepository } from './scenario';
import { technicalEvidenceDigest } from './curriculumCriteria';
import { courseResponse, exampleResponse, searchCurriculum, type Curriculum } from './curriculum';
import { LEGACY_ARTIFACT_NAMES, LEGACY_EXPORT_STATEMENT, type LegacyExportResult } from './legacyExports';
import { dScenarioMode, isCoreDScenario, policyForVersions, VERSION_POLICIES } from './versionPolicy';
import { isKnownChoice, isKnownEvent, SIMULATION_ACTIVITIES, SCENARIO_ACTIVITIES, type ActivityId, type SimulationResult } from './simulations';
import {
  BUDGET_ADVICE, PracticeStore, advanceCoachEvidence, attemptFrom, bump, classifyAttempt, initialState, proposeAnswers, proposeAttempts, proposeDocument, proposeHint,
  proposeResetCourse, proposeResetTask, proposeReveal, proposeSelectTask, taskProgress, type PracticeSession, type Transition,
} from './sessions';

export interface ApiRequest { method: string; path: string; sessionId?: string; body?: unknown; signal?: AbortSignal }
export interface ApiResponse { status: number; body: unknown }
export interface PracticeApiDeps {
  store: PracticeStore; runner: RunnerPort; repository: ScenarioRepository; authoring: AuthoringDeps; now(): string; curriculum?: Curriculum;
  allowsSave?(bytes: string): boolean;
  /** Only a launch with the mistake classifier on tells the learner which tasks it supports. */
  classifierEnabled?: boolean;
  /** Unaided outcome evaluation: hints and solution reveals are refused for every session. */
  unaidedEvaluation?: boolean;
}

export const ERROR_MESSAGES = {
  invalid_body: 'That request is not valid for this operation.',
  unknown_route: 'That practice operation does not exist.',
  session_mismatch: 'The practice session credential does not match this request.',
  unknown_session: 'This practice session no longer exists. It may have expired or been released; unsaved work in it is gone.',
  unknown_scenario: 'That scenario or path is not available in this practice launch.',
  session_capacity: 'This practice launch already holds four sessions. Save and close one, then try again. Your current work is unchanged.',
  command_unavailable: 'That operation is not part of this practice scenario.',
  unaided_evaluation: 'Hints and solution reveals are turned off for this unaided evaluation.',
  ungraded_mode: 'Playground drafts are ungraded and cannot earn completion credit or learning reports.',
  stale_revision: 'The practice draft changed before this request arrived. Review the current draft and try again.',
  stale_epoch: 'Your practice work changed while this request ran. Nothing was applied; try again.',
  stale_evidence: 'The baseline or technical evidence is no longer current. Recheck and create a current baseline before generating a package.',
  practice_budget_exceeded: BUDGET_ADVICE,
  confirmation_required: 'Resetting needs explicit confirmation.',
  unknown_task: 'That task is not part of this scenario.',
  restore_rejected: 'The practice file was not opened; your current work is unchanged.',
  verification_file_too_large: 'The package verification file exceeds the 512 KiB practice limit.',
  package_failed: 'The package could not be generated for that baseline.',
  stale_export: 'This export is missing or stale. Generate and inspect all five artifacts from the current document again.',
  export_refused: 'The current document cannot be exported losslessly to v1. Repair its contract and explicit v1 declarations first.',
} as const;
type ErrorCode = keyof typeof ERROR_MESSAGES;
export const EDIT_REASONS = {
  live_references: 'Other records still point at this record. Retire it with a reason instead of deleting it.',
  reason_required: 'This operation needs a reason, rationale or responsible role.',
  not_found: 'The record named by this edit does not exist.',
  invalid_fields: 'Some fields in this edit are missing or have values the record does not allow.',
  invalid_reference: 'This edit would reference a missing record or link record types that cannot be linked.',
  bounds: 'This edit would exceed the engagement size limits.',
  scenario_invariant: 'This edit would change a fixed record of the practice scenario. Fixed records keep the exercise gradable.',
  other: 'The engagement rules rejected this edit.',
} as const;
type EditReason = keyof typeof EDIT_REASONS;
/** Closed classification of domain rejection text into fixed reasons; the domain message itself is never returned. */
export function classifyEditRejection(message: string): EditReason {
  if (/live reference/.test(message)) return 'live_references';
  if (/requires (a |an )?(reason|rationale|statement)|disposition statement is required/.test(message)) return 'reason_required';
  if (/not found|is not a shareable record type|not retirable|already retired|is not an active, unsuperseded decision/.test(message)) return 'not_found';
  if (/references missing|cannot (start from|point to)|unknown record type|has no external alias|duplicate id/.test(message)) return 'invalid_reference';
  if (/exceeds|the limit is|limit is/.test(message)) return 'bounds';
  if (/invalid edit|patch rejected|cannot be cleared|: /.test(message)) return 'invalid_fields';
  return 'other';
}

const fail = (status: number, error: ErrorCode | 'edit_rejected' | 'check_failed' | string, extra: Record<string, unknown> = {}): ApiResponse => ({ status, body: { ok: false, error, message: (ERROR_MESSAGES as Record<string, string>)[error] ?? '', ...extra } });
const Guards = { expectedRevision: z.number().int().min(1), expectedEpoch: z.number().int().min(0) };
const BODIES = {
  start: z.object({ scenarioId: Key, path: z.string().max(40) }).strict(),
  startD: z.object({ scenarioId: Key, scenarioVersion: z.number().int().min(1), path: z.string().max(40), scenarioSchemaVersion: z.literal(2), practiceSchemaVersion: z.literal(2), curriculumVersion: z.literal(2), graderVersion: z.literal(2), mode: z.enum(['practice', 'simulation']).optional() }).strict(),
  restore: z.object({ restore: z.string() }).strict(),
  edit: z.object({ ...Guards, edit: z.record(z.string(), z.unknown()) }).strict(),
  guards: z.object(Guards).strict(),
  legacyExports: z.discriminatedUnion('mode', [
    z.object({ ...Guards, mode: z.literal('generate') }).strict(),
    z.object({ ...Guards, mode: z.literal('inspect'), exportId: z.string().regex(/^[a-f0-9]{32}$/), artifact: z.enum(LEGACY_ARTIFACT_NAMES) }).strict(),
    z.object({ ...Guards, mode: z.literal('download'), exportId: z.string().regex(/^[a-f0-9]{32}$/), artifact: z.enum(LEGACY_ARTIFACT_NAMES) }).strict(),
  ]),
  packages: z.object({ ...Guards, baselineId: z.string().regex(/^bl_[a-f0-9]{8,32}$/), audience: z.enum(['internal_full', 'external_review']) }).strict(),
  acceptance: z.object({ ...Guards, baselineId: z.string().regex(/^bl_[a-f0-9]{8,32}$/), audience: z.enum(['internal_full', 'external_review']), actorRole: z.string().trim().min(1).max(200), actorRef: z.string().trim().min(1).max(200), sourceRef: z.string().trim().min(1).max(200), disposition: z.enum(['accepted', 'accepted_with_conditions', 'rejected']), conditions: z.array(z.object({ statement: z.string().trim().min(1).max(2000) }).strict()).max(32), supersedes: z.string().regex(/^acc_[a-f0-9]{8,32}$/).optional(), packageVerification: z.union([z.object({ kind: z.literal('zip'), zipBase64: z.string() }).strict(), z.object({ kind: z.literal('manifest'), manifestJson: z.string() }).strict()]).optional() }).strict(),
  testMappings: z.object({ ...Guards, mappingIds: z.array(z.string().regex(/^map_[a-f0-9]{8,32}$/)).min(1).max(10) }).strict(),
  task: z.object({ ...Guards, taskId: Key }).strict(),
  answers: z.object({ ...Guards, taskId: Key, answers: TaskAnswersSchema }).strict(),
  simulation: z.object({ ...Guards, activityId: Key, eventId: Key, choiceId: Key }).strict(),
  reset: z.object({ ...Guards, mode: z.enum(['task', 'course']), confirm: z.literal(true) }).strict(),
  resetShape: z.object({ ...Guards, mode: z.enum(['task', 'course']), confirm: z.boolean() }).strict(),
  empty: z.object({}).strict(),
};
const TECHNICAL_TYPES = new Set(['mapping', 'object', 'system', 'ownership', 'transport']);
const MAX_PRACTICE_VERIFICATION_BYTES = 512 * 1024;
const MAX_PRACTICE_VERIFICATION_BASE64_CHARS = 4 * Math.ceil(MAX_PRACTICE_VERIFICATION_BYTES / 3);

function exceedsPracticeVerificationLimit(
  verification: { kind: 'zip'; zipBase64: string } | { kind: 'manifest'; manifestJson: string },
): boolean {
  if (verification.kind === 'manifest') {
    return Buffer.byteLength(verification.manifestJson, 'utf8') > MAX_PRACTICE_VERIFICATION_BYTES;
  }
  if (verification.zipBase64.length > MAX_PRACTICE_VERIFICATION_BASE64_CHARS) return true;
  return Buffer.from(verification.zipBase64, 'base64').length > MAX_PRACTICE_VERIFICATION_BYTES;
}

/** Only events actually assessed by this scenario are exposed; fixed labels never carry caller text. */
/** True if any task in a saved progress record used a hint or a reveal, or recorded an attempt that did. */
const UNAIDED_SAVE_MEMORY = 256;

/** SHA-256 of saved Practice file bytes, as the restore request carries them. */
function saveDigest(bytes: string): string {
  return createHash('sha256').update(bytes, 'utf8').digest('hex');
}

function carriesAidedHistory(progress: Progress): boolean {
  return Object.values(progress.tasks).some(task => task.hintsUsed > 0 || task.assisted
    || task.attempts.some(attempt => attempt.hintsUsed > 0 || attempt.assisted));
}

function activities(scenario: Scenario): NonNullable<LessonDTO['activities']> {
  const activityTasks = new Map<ActivityId, { taskId: string; eventIds: string[] }[]>();
  for (const task of scenario.tasks) for (const criterion of task.criteria) {
    if (criterion.kind !== 'simulation_outcome') continue;
    const { activityId, eventId } = criterion.args;
    if (!isKnownEvent(activityId, eventId) || !Object.prototype.hasOwnProperty.call(SCENARIO_ACTIVITIES, scenario.id) || !SCENARIO_ACTIVITIES[scenario.id].includes(activityId)) continue;
    const tasks = activityTasks.get(activityId) ?? []; const own = tasks.find(t => t.taskId === task.id);
    if (own) { if (!own.eventIds.includes(eventId)) own.eventIds.push(eventId); } else tasks.push({ taskId: task.id, eventIds: [eventId] });
    activityTasks.set(activityId, tasks);
  }
  return [...activityTasks].map(([activityId, tasks]) => {
    const definition = SIMULATION_ACTIVITIES[activityId]; const events = new Set(tasks.flatMap(t => t.eventIds));
    return { activityId, label: definition.label, tasks, events: definition.events.filter(id => events.has(id)).map(id => ({ id, label: definition.eventLabels[id] })), choices: definition.choices.map(id => ({ id, label: definition.choiceLabels[id] })) };
  });
}

export function createPracticeApi(deps: PracticeApiDeps) {
  const { store, runner, repository } = deps;
  // Digests of the files this unaided-evaluation launch saved; the oldest is forgotten past the cap.
  const unaidedSaves = new Set<string>();
  const rememberUnaidedSave = (bytes: string) => {
    unaidedSaves.add(saveDigest(bytes));
    if (unaidedSaves.size > UNAIDED_SAVE_MEMORY) unaidedSaves.delete(unaidedSaves.values().next().value as string);
  };

  function lesson(s: PracticeSession): LessonDTO {
    const { scenario, state } = s;
    return {
      scenarioId: scenario.id, scenarioVersion: scenario.version, title: scenario.title, synopsis: scenario.synopsis, path: scenario.path, currentTaskId: state.progress.currentTaskId,
      tasks: scenario.tasks.map(task => {
        // Inspection questions explicitly require the supplied workspace even without a graded edit.
        const conceptOnly = !task.criteria.length && task.questions.length > 0 && !task.id.startsWith('inspect-');
        const dto = { ...publicTaskFor(scenario, task), ...(conceptOnly ? { conceptOnly } : {}) };
        if (deps.classifierEnabled) return dto;
        const { classifierSupported: _omitted, ...rest } = dto;
        return rest;
      }), hasPackage: !!s.packageCache, visible: { sections: [...scenario.visible.sections], commands: [...scenario.visible.commands], capabilityIntentions: scenario.visible.capabilityIntentions },
      progress: scenario.tasks.map(task => { const t = taskProgress(state, task.id); const latest = t.attempts[t.attempts.length - 1]; return { taskId: task.id, answers: t.answers, hintsUsed: t.hintsUsed, hints: task.hints.slice(0, t.hintsUsed), assisted: t.assisted, totalAttempts: t.totalAttempts, attempts: t.attempts, current: classifyAttempt(latest, s) }; }),
      ...(scenario.scenarioSchemaVersion === 2 ? { mode: dScenarioMode(scenario.id, scenario.version, scenario.path), activities: activities(scenario) } : {}),
      ...(deps.unaidedEvaluation ? { unaidedEvaluation: true as const } : {}),
    };
  }
  const digestFor = (s: PracticeSession) => (baselineId: string, audience: Audience) => { const b = s.state.document.history.baselines.find(x => x.id === baselineId); return b ? audienceProjectionDigest(projectBaseline(b, audience)) : undefined; };
  /** The complete session DTO: envelope, document, readiness and lesson. */
  const respond = (s: PracticeSession, extra: Record<string, unknown> = {}): ApiResponse => {
    const e = s.legacyExport;
    const legacyExport = s.scenario.scenarioSchemaVersion === 2 ? { legacyExport: e ? { id: e.id, revision: e.revision, coveredDigest: e.coveredDigest, inspected: [...e.inspected], names: [...LEGACY_ARTIFACT_NAMES], current: e.revision === s.state.document.revision.number && e.coveredDigest === coveredDigest(s.state.document), statement: LEGACY_EXPORT_STATEMENT } : null } : {};
    return { status: 200, body: { ok: true, session: store.envelope(s), document: s.state.document, readiness: deriveReadiness(s.state.document, { technicalChecks: s.technicalChecks, contractValidation: s.contractValidation, audienceDigestFor: digestFor(s) }), lesson: lesson(s), ...legacyExport, ...extra } };
  };
  const commit = (s: PracticeSession, result: Transition, markDirty = true): ApiResponse | undefined => {
    if (result.ok === false) return result.code === 'unknown_task' ? fail(422, 'unknown_task') : result.code === 'invariant_violation' ? fail(422, 'edit_rejected', { reason: 'scenario_invariant', message: EDIT_REASONS.scenario_invariant }) : fail(422, 'practice_budget_exceeded');
    if (result.state !== s.state) { if (result.state.document !== s.state.document) s.simulations = {}; s.state = result.state; if (markDirty) s.dirty = true; store.touch(s); } // only an accepted change is activity: no-op and failed requests never renew
    return undefined;
  };
  const guarded = (s: PracticeSession, g: { expectedRevision: number; expectedEpoch: number }): ApiResponse | undefined =>
    g.expectedRevision !== s.state.document.revision.number ? fail(409, 'stale_revision', { currentRevision: s.state.document.revision.number }) : g.expectedEpoch !== s.state.epoch ? fail(409, 'stale_epoch', { currentEpoch: s.state.epoch }) : undefined;
  const requireCommand = (s: PracticeSession, name: PracticeCommand): ApiResponse | undefined => ((s.scenario.visible.commands as readonly string[]).includes(name) ? undefined : fail(403, 'command_unavailable'));
  const answersValid = (scenario: Scenario, taskId: string, answers: TaskAnswers): boolean => { const task = findTask(scenario, taskId); return !!task && Object.entries(answers.choices).every(([q, c]) => task.questions.some(x => x.id === q && x.choices.some(y => y.id === c))); };
  const scenarioRef = (s: PracticeSession) => ({ scenarioId: s.scenario.id, scenarioVersion: s.scenario.version });
  const computeFailure = (error: unknown, wrap?: 'check_failed'): ApiResponse => {
    if (!(error instanceof PracticeComputeError)) throw error;
    return wrap ? fail(error.status, 'check_failed', { reason: error.code, message: COMPUTE_MESSAGES[error.code] }) : fail(error.status, error.code, { message: COMPUTE_MESSAGES[error.code] });
  };
  /** Captured freshness for an operation that awaits compute. */
  const capture = (s: PracticeSession) => ({ epoch: s.state.epoch, evidenceGen: s.evidenceGen, revision: s.state.document.revision.number, digest: coveredDigest(s.state.document), document: s.state.document });
  const stillCurrent = (s: PracticeSession, c: ReturnType<typeof capture>, cls: 'check' | 'package' | 'mapping' | 'projection' | 'simulation', ticket: number) =>
    store.isCurrent(s) && s.state.epoch === c.epoch && s.evidenceGen === c.evidenceGen && s.state.document === c.document && s.state.document.revision.number === c.revision && s.latestTicket[cls] === ticket && coveredDigest(s.state.document) === c.digest;
  /** Reserve the slot synchronously, then advance the ticket; a busy slot changes nothing. */
  const startOperation = (s: PracticeSession, cls: 'check' | 'package' | 'mapping' | 'projection' | 'simulation') => {
    const slot = runner.acquire(s.id); if (!slot) return undefined;
    const ticket = bump(s.opTicket); if (ticket === undefined) { slot.release(); return 'overflow' as const; }
    s.opTicket = ticket; s.latestTicket = { ...s.latestTicket, [cls]: ticket }; s.onReclaim = () => runner.terminateFor(s.id);
    return { slot, ticket };
  };
  const invalidateEvidence = (s: PracticeSession): boolean => {
    const next = bump(s.evidenceGen);
    if (next === undefined) return false;
    s.evidenceGen = next;
    advanceCoachEvidence(s);
    return true;
  };

  const launchable = (scenario: Scenario) => scenario.scenarioSchemaVersion === 1 || (dScenarioMode(scenario.id, scenario.version, scenario.path) !== undefined
    && policyForVersions({ ...VERSION_POLICIES.d2, scenarioSchemaVersion: scenario.scenarioSchemaVersion, curriculumVersion: scenario.curriculumVersion, graderVersion: scenario.graderVersion }) === 'd2');
  async function startSession(body: unknown, signal?: AbortSignal, playground = false): Promise<ApiResponse> {
    const start = BODIES.start.safeParse(body); const restore = BODIES.restore.safeParse(body);
    const d = BODIES.startD.safeParse(body);
    const data = d.success ? d.data : start.success ? start.data : undefined;
    if (data) {
      const scenario = d.success ? repository.get(d.data.scenarioId, d.data.scenarioVersion) : repository.latest(data.scenarioId);
      if (!scenario || !launchable(scenario) || scenario.path !== data.path || (scenario.scenarioSchemaVersion === 2 ? !d.success || policyForVersions(d.data) !== 'd2' : !start.success)) return fail(422, 'unknown_scenario');
      if (scenario.scenarioSchemaVersion === 2 && d.success) {
        const mode = dScenarioMode(scenario.id, scenario.version, scenario.path);
        const core = isCoreDScenario(scenario.id, scenario.version, scenario.path);
        if ((!core && (playground || d.data.mode !== mode)) || (core && d.data.mode !== undefined && d.data.mode !== mode)) return fail(422, 'unknown_scenario');
      }
      const reservation = await store.reserve(); if (!reservation) return fail(429, 'session_capacity');
      if (signal?.aborted) { store.cancel(reservation); return { status: 499, body: { ok: false } }; }
      const session = store.adopt(reservation, scenario, { ...initialState(scenario), ...(playground ? { mode: 'playground' as const } : {}) }, false);
      return session ? respond(session) : fail(429, 'session_capacity');
    }
    if (!restore.success || playground) return fail(422, 'invalid_body');
    const reservation = await store.reserve(); if (!reservation) return fail(429, 'session_capacity');
    let adopted = false;
    try {
      if (signal?.aborted) return { status: 499, body: { ok: false } };
      const slot = runner.acquire(`restore-${reservation.token}`); if (!slot) return fail(409, 'compute_busy', { message: COMPUTE_MESSAGES.compute_busy });
      let result: { parsed: ParsePracticeResponse; assessment?: TaskAssessment; verification?: { checked: number; passed: number } };
      try { result = await slot.run('parse_practice_file', { raw: restore.data.restore }) as typeof result; } catch (error) { return computeFailure(error); } finally { slot.release(); }
      if (signal?.aborted) return { status: 499, body: { ok: false } };
      const parsed = result.parsed;
      if (!parsed) return fail(422, 'restore_rejected');
      if (parsed.ok === false) return fail(422, 'restore_rejected', { code: parsed.code, message: parsed.message });
      const scenario = repository.get(parsed.scenarioId, parsed.scenarioVersion); if (!scenario || !launchable(scenario)) return fail(422, 'restore_rejected', { code: 'unsupported_version' });
      if (scenario.scenarioSchemaVersion === 2 && !isCoreDScenario(scenario.id, scenario.version, scenario.path) && parsed.state.mode !== undefined) return fail(422, 'restore_rejected', { code: 'unsupported_version' });
      // An unaided evaluation reopens only files this launch saved, byte for byte (orientation's save-and-reopen
      // task needs that). A file saved elsewhere may carry guided work, whether from hints, reveals, the Coach or
      // the classifier, and the save records only some of that.
      if (deps.unaidedEvaluation && (!unaidedSaves.has(saveDigest(restore.data.restore)) || carriesAidedHistory(parsed.state.progress))) {
        return fail(403, 'unaided_evaluation');
      }
      const session = store.adopt(reservation, scenario, parsed.state, true); if (!session) return fail(429, 'session_capacity');
      adopted = true; session.latestAssessment = parsed.state.mode ? undefined : result.assessment;
      return respond(session, { assessment: session.latestAssessment ?? null, ...(!parsed.state.mode && !deps.unaidedEvaluation && result.verification ? { verification: result.verification } : {}) });
    } finally { if (!adopted) store.cancel(reservation); } // a failed candidate releases its reservation exactly once
  }

  async function handle(req: ApiRequest): Promise<ApiResponse> {
    if (req.signal?.aborted) return { status: 499, body: { ok: false } };
    if (req.method === 'GET' && req.path === '/api/practice/catalog') return { status: 200, body: { ok: true, scenarios: repository.list().filter(scenario => scenario.scenarioSchemaVersion === 1).map(catalogEntry) } };
    const example = /^\/api\/practice\/course\/examples\/([a-z0-9][a-z0-9-]{0,79})$/.exec(req.path);
    if (example && req.method === 'GET' && deps.curriculum) {
      const asset = deps.curriculum.examples.find(e => e.id === example[1]);
      return asset ? { status: 200, body: exampleResponse(asset) } : fail(404, 'unknown_route');
    }
    if (req.path === '/api/practice/course' || req.path === '/api/practice/course/search') {
      if (!deps.curriculum) return fail(404, 'unknown_route');
      if (req.method === 'GET' && req.path === '/api/practice/course') return { status: 200, body: courseResponse(deps.curriculum) };
      if (req.method === 'POST' && req.path === '/api/practice/course/search') {
        const body = z.object({ query: z.unknown() }).strict().safeParse(req.body);
        if (!body.success) return fail(422, 'invalid_body');
        const result = searchCurriculum(deps.curriculum, body.data.query);
        return result.ok ? { status: 200, body: result } : fail(422, 'invalid_query');
      }
      return fail(404, 'unknown_route');
    }
    if (req.path === '/api/practice/sessions') return req.method === 'POST' ? startSession(req.body, req.signal) : fail(404, 'unknown_route');
    if (req.path === '/api/practice/playground') return req.method === 'POST' ? startSession(req.body, req.signal, true) : fail(404, 'unknown_route');
    const match = /^\/api\/practice\/sessions\/([a-f0-9]{64})(?:\/([a-z-]+|v1-projection))?$/.exec(req.path);
    if (!match) return fail(404, 'unknown_route');
    const [, id, action = ''] = match;
    if (req.sessionId !== id) return fail(403, 'session_mismatch');
    const s = store.get(id); if (!s) return fail(404, 'unknown_session');
    if (req.method === 'GET') {
      if (action === '') return respond(s); // passive: no renewal
      if (action === 'question-bank') return requireCommand(s, 'questionBank') ?? { status: 200, body: { ok: true, questions: QUESTIONNAIRE.map(q => ({ ...q })) } };
      return fail(404, 'unknown_route');
    }
    if (req.method !== 'POST') return fail(404, 'unknown_route');
    const body = req.body;
    if (s.state.mode === 'playground' && ['check', 'check-all', 'report'].includes(action)) return fail(403, 'ungraded_mode');
    switch (action) {
      case 'simulation': {
        if (s.scenario.scenarioSchemaVersion !== 2) return fail(404, 'unknown_route');
        const b = BODIES.simulation.safeParse(body); if (!b.success) return fail(422, 'invalid_body');
        const { activityId, eventId, choiceId } = b.data;
        if (!isKnownEvent(activityId, eventId) || !isKnownChoice(activityId, choiceId)) return fail(422, 'invalid_body');
        if (!activities(s.scenario).some(a => a.activityId === activityId && a.events.some(e => e.id === eventId))) return fail(403, 'command_unavailable');
        const stale = guarded(s, b.data); if (stale) return stale;
        if (bump(s.evidenceGen) === undefined) return fail(422, 'practice_budget_exceeded');
        const captured = capture(s); const op = startOperation(s, 'simulation');
        if (!op) return fail(409, 'compute_busy', { message: COMPUTE_MESSAGES.compute_busy }); if (op === 'overflow') return fail(422, 'practice_budget_exceeded');
        let simulation: SimulationResult;
        try { simulation = await op.slot.run('simulation', { activityId, eventId }) as SimulationResult; }
        catch (error) { if (!store.isCurrent(s)) return fail(404, 'unknown_session'); return computeFailure(error); }
        finally { op.slot.release(); }
        if (req.signal?.aborted) return { status: 499, body: { ok: false } };
        if (!stillCurrent(s, captured, 'simulation', op.ticket)) return store.isCurrent(s) ? fail(409, 'stale_epoch') : fail(404, 'unknown_session');
        if (simulation.activityId !== activityId || simulation.eventId !== eventId || !Object.prototype.hasOwnProperty.call(SIMULATION_ACTIVITIES[activityId].verdicts, simulation.verdict)) return fail(422, 'compute_failed');
        s.simulations = { ...s.simulations, [`${activityId}:${eventId}`]: { activityId, eventId, outcomeId: choiceId, revision: captured.revision, coveredDigest: captured.digest } };
        invalidateEvidence(s); store.touch(s);
        return respond(s, { simulation: { ...simulation, choiceId } });
      }
      case 'edit': {
        const b = BODIES.edit.safeParse(body); if (!b.success) return fail(422, 'invalid_body');
        const denied = requireCommand(s, 'edit'); if (denied) return denied; // the central gate applies even when the op itself is allowed
        const stale = guarded(s, b.data); if (stale) return stale;
        const op = b.data.edit.op; if (typeof op !== 'string' || !(s.scenario.allowedEdits as readonly string[]).includes(op)) return fail(403, 'command_unavailable');
        const result = applyEdit(s.state.document, b.data.expectedRevision, b.data.edit, deps.authoring);
        if (result.ok === false) { if (result.code === 'stale_revision') return fail(409, 'stale_revision', { currentRevision: s.state.document.revision.number }); const reason = classifyEditRejection(result.message); return fail(422, 'edit_rejected', { reason, message: EDIT_REASONS[reason] }); }
        const type = b.data.edit.type;
        const technicalEdit = typeof type === 'string' && TECHNICAL_TYPES.has(type);
        if (technicalEdit && bump(s.evidenceGen) === undefined) return fail(422, 'practice_budget_exceeded');
        const failed = commit(s, proposeDocument(s.scenario, s.state, result.document)); if (failed) return failed;
        if (technicalEdit) { s.technicalChecks = {}; s.contractValidation = undefined; invalidateEvidence(s); }
        return respond(s);
      }
      case 'baseline': {
        const b = BODIES.guards.safeParse(body); if (!b.success) return fail(422, 'invalid_body');
        const denied = requireCommand(s, 'baseline'); if (denied) return denied;
        const stale = guarded(s, b.data); if (stale) return stale;
        const result = createBaseline(s.state.document, deps.authoring);
        if (result.ok === false) { const reason = classifyEditRejection(result.message); return fail(422, 'edit_rejected', { reason, message: EDIT_REASONS[reason] }); }
        const failed = commit(s, proposeDocument(s.scenario, s.state, result.document)); if (failed) return failed;
        return respond(s, { baseline: result.baseline });
      }
      case 'acceptance': {
        if (s.scenario.scenarioSchemaVersion !== 2) return fail(404, 'unknown_route');
        const b = BODIES.acceptance.safeParse(body); if (!b.success) return fail(422, 'invalid_body');
        const denied = requireCommand(s, 'acceptance'); if (denied) return denied;
        const stale = guarded(s, b.data); if (stale) return stale;
        const baseline = s.state.document.history.baselines.find(x => x.id === b.data.baselineId); if (!baseline) return fail(422, 'invalid_body');
        const { expectedRevision: _revision, expectedEpoch: _epoch, packageVerification, ...entry } = b.data;
        let verificationSummary: Record<string, unknown> | null = null;
        if (packageVerification) {
          if (exceedsPracticeVerificationLimit(packageVerification)) return fail(413, 'verification_file_too_large');
          const captured = capture(s); const op = startOperation(s, 'package');
          if (!op) return fail(409, 'compute_busy', { message: COMPUTE_MESSAGES.compute_busy });
          if (op === 'overflow') return fail(422, 'practice_budget_exceeded');
          let verified: { ok: true; audience: Audience; baselineRef: string; audienceDigest: string; unverifiedManifestFields: readonly string[] } | { ok: false; code: 'package_audience_mismatch' | 'package_integrity_mismatch'; actualAudience?: Audience; message: string };
          try {
            verified = await op.slot.run('verify_package_acceptance', { ...scenarioRef(s), document: captured.document, baselineId: entry.baselineId, audience: entry.audience, packageVerification }) as typeof verified;
          } catch (error) {
            if (!store.isCurrent(s)) return fail(404, 'unknown_session');
            return computeFailure(error);
          } finally {
            op.slot.release();
          }
          if (req.signal?.aborted) return { status: 499, body: { ok: false } };
          if (!store.isCurrent(s)) return fail(404, 'unknown_session');
          if (!stillCurrent(s, captured, 'package', op.ticket)) return fail(409, 'stale_epoch');
          const staleAfter = guarded(s, b.data); if (staleAfter) return staleAfter;
          if (verified.ok === false) return fail(422, verified.code, { ...(verified.actualAudience ? { actualAudience: verified.actualAudience } : {}), message: verified.message });
          verificationSummary = {
            verified: true,
            audience: verified.audience,
            baselineRef: verified.baselineRef,
            audienceDigest: verified.audienceDigest,
            unverifiedManifestFields: verified.unverifiedManifestFields,
          };
        }
        let audienceDigest: string; try { audienceDigest = audienceProjectionDigest(projectBaseline(baseline, entry.audience)); } catch { return fail(422, 'invalid_body'); }
        const result = recordAcceptance(s.state.document, { ...entry, audienceDigest }, deps.authoring);
        if (result.ok === false) { const reason = classifyEditRejection(result.message); return fail(422, 'edit_rejected', { reason, message: EDIT_REASONS[reason] }); }
        const failed = commit(s, proposeDocument(s.scenario, s.state, result.document)); if (failed) return failed;
        return respond(s, { label: ACCEPTANCE_LABEL, ...(verificationSummary ? { packageVerification: verificationSummary } : {}) });
      }
      case 'v1-projection': {
        if (s.scenario.scenarioSchemaVersion !== 2) return fail(404, 'unknown_route');
        const b = BODIES.guards.safeParse(body); if (!b.success) return fail(422, 'invalid_body');
        const denied = requireCommand(s, 'v1Projection'); if (denied) return denied;
        const stale = guarded(s, b.data); if (stale) return stale;
        const captured = capture(s); const op = startOperation(s, 'projection');
        if (!op) return fail(409, 'compute_busy', { message: COMPUTE_MESSAGES.compute_busy }); if (op === 'overflow') return fail(422, 'practice_budget_exceeded');
        let projection: unknown;
        try { projection = await op.slot.run('v1_projection', { ...scenarioRef(s), document: captured.document }); }
        catch (error) { if (!store.isCurrent(s)) return fail(404, 'unknown_session'); return computeFailure(error); }
        finally { op.slot.release(); }
        if (req.signal?.aborted) return { status: 499, body: { ok: false } };
        if (!stillCurrent(s, captured, 'projection', op.ticket)) return store.isCurrent(s) ? fail(409, 'stale_epoch') : fail(404, 'unknown_session');
        return { status: 200, body: { ok: true, ...(projection as object) } };
      }
      case 'legacy-exports': {
        if (s.scenario.scenarioSchemaVersion !== 2) return fail(404, 'unknown_route');
        const b = BODIES.legacyExports.safeParse(body); if (!b.success) return fail(422, 'invalid_body');
        const denied = requireCommand(s, 'legacyExports'); if (denied) return denied;
        const stale = guarded(s, b.data); if (stale) return stale;
        if (b.data.mode !== 'generate') {
          const e = s.legacyExport;
          if (!e || e.id !== b.data.exportId || e.revision !== s.state.document.revision.number || e.coveredDigest !== coveredDigest(s.state.document)) return fail(409, 'stale_export');
          const artifact = b.data.artifact;
          if (b.data.mode === 'download') return respond(s, { fileName: e.fileNames[artifact], bytes: e.artifacts[artifact] + '\n' });
          if (!e.inspected.includes(artifact)) {
            if (!invalidateEvidence(s)) return fail(422, 'practice_budget_exceeded');
            e.inspected = [...e.inspected, artifact]; store.touch(s);
          }
          return respond(s, { preview: { artifact, text: e.artifacts[artifact] } });
        }
        if (bump(s.evidenceGen) === undefined) return fail(422, 'practice_budget_exceeded');
        const captured = capture(s); const op = startOperation(s, 'projection');
        if (!op) return fail(409, 'compute_busy', { message: COMPUTE_MESSAGES.compute_busy }); if (op === 'overflow') return fail(422, 'practice_budget_exceeded');
        let exported: LegacyExportResult;
        try { exported = await op.slot.run('legacy_exports', { ...scenarioRef(s), document: captured.document, generatedAt: deps.now() }) as LegacyExportResult; }
        catch (error) { if (!store.isCurrent(s)) return fail(404, 'unknown_session'); return computeFailure(error); }
        finally { op.slot.release(); }
        if (req.signal?.aborted) return { status: 499, body: { ok: false } };
        if (!stillCurrent(s, captured, 'projection', op.ticket)) return store.isCurrent(s) ? fail(409, 'stale_epoch') : fail(404, 'unknown_session');
        if (!exported.ok) return fail(422, 'export_refused');
        s.legacyExport = { id: randomBytes(16).toString('hex'), revision: captured.revision, coveredDigest: captured.digest, inspected: [], artifacts: exported.artifacts,
          fileNames: Object.fromEntries(LEGACY_ARTIFACT_NAMES.map(name => [name, `practice-${randomBytes(16).toString('hex')}.${name.endsWith('.json') ? 'json' : 'md'}`])) as Record<typeof LEGACY_ARTIFACT_NAMES[number], string> };
        invalidateEvidence(s); store.touch(s);
        return respond(s);
      }
      case 'packages': {
        const b = BODIES.packages.safeParse(body); if (!b.success) return fail(422, 'invalid_body');
        const denied = requireCommand(s, 'packages'); if (denied) return denied;
        const stale = guarded(s, b.data); if (stale) return stale;
        const baseline = s.state.document.history.baselines.find(x => x.id === b.data.baselineId); if (!baseline) return fail(422, 'invalid_body');
        if (s.scenario.scenarioSchemaVersion === 2) {
          if (coveredDigest(s.state.document) !== baseline.digest || s.state.document.history.baselines.at(-1)?.id !== baseline.id) return fail(409, 'stale_evidence');
          const staleCheck = Object.entries(s.technicalChecks).some(([id, check]) => { const mapping = s.state.document.technical.mappings.find(m => m.id === id); return !mapping || mappingDesignDigest(mapping) !== check.coveredDesignDigest; });
          const contract = s.contractValidation && projectTechnicalContract(s.state.document);
          if (staleCheck || (s.contractValidation && (!contract || contract.ok === false || contract.digest !== s.contractValidation.coveredContractDigest))) return fail(409, 'stale_evidence');
        }
        if (bump(s.evidenceGen) === undefined) return fail(422, 'practice_budget_exceeded');
        const captured = capture(s); const op = startOperation(s, 'package');
        if (!op) return fail(409, 'compute_busy', { message: COMPUTE_MESSAGES.compute_busy }); if (op === 'overflow') return fail(422, 'practice_budget_exceeded');
        let pkg: { artifacts: Record<string, string>; manifest: unknown; audienceDigest: string };
        const technicalEvidence = { technicalChecks: structuredClone(s.technicalChecks), ...(s.contractValidation ? { contractValidation: structuredClone(s.contractValidation) } : {}) };
        try { pkg = await op.slot.run('generate_package', { ...scenarioRef(s), document: captured.document, baselineId: b.data.baselineId, audience: b.data.audience, generatedAt: deps.now(), packageId: `pkg_${randomBytes(8).toString('hex')}`, ...(s.scenario.scenarioSchemaVersion === 2 ? technicalEvidence : {}) }) as typeof pkg; }
        catch (error) { if (!store.isCurrent(s)) return fail(404, 'unknown_session'); return computeFailure(error); }
        finally { op.slot.release(); }
        if (req.signal?.aborted) return { status: 499, body: { ok: false } };
        if (!store.isCurrent(s)) return fail(404, 'unknown_session');
        if (!stillCurrent(s, captured, 'package', op.ticket)) return fail(409, 'stale_epoch');
        s.lastPackage = { baselineId: b.data.baselineId, audience: b.data.audience, audienceDigest: pkg.audienceDigest };
        if (s.scenario.scenarioSchemaVersion === 2) s.packages = { ...s.packages, [b.data.audience]: { ...s.lastPackage, technicalEvidenceDigest: technicalEvidenceDigest(technicalEvidence) } };
        s.packageCache = { baselineId: b.data.baselineId, audience: b.data.audience, audienceDigest: pkg.audienceDigest, artifacts: pkg.artifacts, manifest: pkg.manifest }; // replaces, never accumulates
        invalidateEvidence(s); store.touch(s);
        return { status: 200, body: { ok: true, session: store.envelope(s), artifacts: pkg.artifacts, manifest: pkg.manifest, audienceDigest: pkg.audienceDigest, lesson: lesson(s) } };
      }
      case 'test-mappings': {
        const b = BODIES.testMappings.safeParse(body); if (!b.success) return fail(422, 'invalid_body');
        const denied = requireCommand(s, 'testMappings'); if (denied) return denied;
        const stale = guarded(s, b.data); if (stale) return stale;
        const subset = s.state.document.technical.mappings.filter(m => b.data.mappingIds.includes(m.id)).map(m => ({ id: m.id, fieldMappings: m.fieldMappings, goldenCases: m.goldenCases }));
        if (!subset.length || (s.scenario.scenarioSchemaVersion === 2 && (new Set(b.data.mappingIds).size !== b.data.mappingIds.length || subset.length !== b.data.mappingIds.length))) return fail(422, 'invalid_body');
        if (bump(s.evidenceGen) === undefined) return fail(422, 'practice_budget_exceeded');
        const captured = capture(s); const op = startOperation(s, 'mapping');
        if (!op) return fail(409, 'compute_busy', { message: COMPUTE_MESSAGES.compute_busy }); if (op === 'overflow') return fail(422, 'practice_budget_exceeded');
        const contract = projectTechnicalContract(captured.document); // immutable inputs captured before any await
        let results: Record<string, TechnicalCheckResult>; let validation: ContractValidationResult | undefined;
        try {
          results = await op.slot.run('test_mappings', { mappings: subset }) as Record<string, TechnicalCheckResult>;
          if (req.signal?.aborted) return { status: 499, body: { ok: false } };
          if (!stillCurrent(s, captured, 'mapping', op.ticket)) return store.isCurrent(s) ? fail(409, 'stale_epoch') : fail(404, 'unknown_session');
          if (contract.ok === true) { const v = await op.slot.run('validate_contract', { contract: contract.contract }) as { ok: boolean; issues: string[]; reasons: string[] }; validation = { coveredContractDigest: contract.digest, ...v }; }
        } catch (error) { if (!store.isCurrent(s)) return fail(404, 'unknown_session'); return computeFailure(error); }
        finally { op.slot.release(); }
        if (req.signal?.aborted) return { status: 499, body: { ok: false } };
        if (!stillCurrent(s, captured, 'mapping', op.ticket)) return store.isCurrent(s) ? fail(409, 'stale_epoch') : fail(404, 'unknown_session');
        s.technicalChecks = { ...s.technicalChecks, ...results }; s.contractValidation = validation;
        invalidateEvidence(s); store.touch(s);
        return respond(s, { results, contractValidation: validation ?? null });
      }
      case 'task': {
        const b = BODIES.task.safeParse(body); if (!b.success) return fail(422, 'invalid_body');
        const stale = guarded(s, b.data); if (stale) return stale;
        const failed = commit(s, proposeSelectTask(s.scenario, s.state, b.data.taskId)); if (failed) return failed;
        return respond(s);
      }
      case 'answers': {
        const b = BODIES.answers.safeParse(body); if (!b.success) return fail(422, 'invalid_body');
        const stale = guarded(s, b.data); if (stale) return stale;
        if (!answersValid(s.scenario, b.data.taskId, b.data.answers)) return fail(422, findTask(s.scenario, b.data.taskId) ? 'invalid_body' : 'unknown_task');
        const failed = commit(s, proposeAnswers(s.scenario, s.state, b.data.taskId, b.data.answers)); if (failed) return failed;
        return respond(s);
      }
      case 'check': case 'check-all': {
        const all = action === 'check-all';
        const b = all ? BODIES.guards.safeParse(body) : BODIES.answers.safeParse(body); if (!b.success) return fail(422, 'invalid_body');
        const stale = guarded(s, b.data); if (stale) return stale;
        let taskIds: string[];
        if (!all) {
          const single = b.data as z.infer<typeof BODIES.answers>;
          if (!answersValid(s.scenario, single.taskId, single.answers)) return fail(422, findTask(s.scenario, single.taskId) ? 'invalid_body' : 'unknown_task');
          const failed = commit(s, proposeAnswers(s.scenario, s.state, single.taskId, single.answers)); if (failed) return failed; // validated answers commit first
          taskIds = [single.taskId];
        } else taskIds = s.scenario.tasks.map(t => t.id);
        const captured = capture(s); const op = startOperation(s, 'check');
        if (!op) return fail(409, 'check_failed', { reason: 'compute_busy', message: COMPUTE_MESSAGES.compute_busy }); if (op === 'overflow') return fail(422, 'practice_budget_exceeded');
        const answers = Object.fromEntries(taskIds.map(id => [id, taskProgress(s.state, id).answers ?? EMPTY_ANSWERS]));
        const evidence = s.scenario.scenarioSchemaVersion === 2 ? { ...(s.legacyExport ? { legacyExport: { revision: s.legacyExport.revision, coveredDigest: s.legacyExport.coveredDigest, inspected: [...s.legacyExport.inspected] } } : {}), packages: structuredClone(s.packages ?? {}), technicalChecks: structuredClone(s.technicalChecks), ...(s.contractValidation ? { contractValidation: structuredClone(s.contractValidation) } : {}), restoredSession: s.restoredEvidence === true, simulations: structuredClone(s.simulations) } : s.lastPackage ? { lastPackage: { ...s.lastPackage } } : {};
        let assessments: TaskAssessment[];
        try {
          assessments = all
            ? await op.slot.run('assess_all', { ...scenarioRef(s), document: captured.document, answers, evidence }) as TaskAssessment[]
            : [await op.slot.run('assess', { ...scenarioRef(s), document: captured.document, taskId: taskIds[0], answers: answers[taskIds[0]], evidence }) as TaskAssessment];
        } catch (error) { if (!store.isCurrent(s)) return fail(404, 'unknown_session'); return computeFailure(error, 'check_failed'); }
        finally { op.slot.release(); }
        if (req.signal?.aborted) return { status: 499, body: { ok: false } };
        if (!store.isCurrent(s)) return fail(404, 'unknown_session');
        if (!stillCurrent(s, captured, 'check', op.ticket)) return fail(409, 'check_failed', { reason: 'superseded', message: ERROR_MESSAGES.stale_epoch });
        const at = deps.now();
        const attempts = assessments.map(a => { const t = taskProgress(s.state, a.taskId); return attemptFrom(s.scenario, a, { at, epoch: captured.epoch, evidenceGen: captured.evidenceGen, answers: answers[a.taskId], hintsUsed: t.hintsUsed, assisted: t.assisted }); });
        const failed = commit(s, proposeAttempts(s.scenario, s.state, attempts)); if (failed) return failed; // one atomic batch
        advanceCoachEvidence(s);
        s.latestAssessment = assessments[assessments.length - 1];
        s.latestAssessments = {
          ...(s.latestAssessments ?? {}),
          ...Object.fromEntries(assessments.map(a => [a.taskId, {
            assessment: a,
            epoch: captured.epoch,
            evidenceGen: captured.evidenceGen,
          }])),
        };
        return respond(s, all ? { assessments } : { assessment: assessments[0] });
      }
      case 'hint': case 'reveal': {
        if (deps.unaidedEvaluation) return fail(403, 'unaided_evaluation');
        const b = BODIES.task.safeParse(body); if (!b.success) return fail(422, 'invalid_body');
        const stale = guarded(s, b.data); if (stale) return stale;
        const task = findTask(s.scenario, b.data.taskId); if (!task) return fail(422, 'unknown_task');
        if (action === 'hint') { const r = proposeHint(s.scenario, s.state, task.id); const failed = commit(s, r); if (failed) return failed; return respond(s, { hint: r.ok ? r.hint ?? null : null }); }
        const failed = commit(s, proposeReveal(s.scenario, s.state, task.id)); if (failed) return failed;
        return respond(s, { solution: { taskId: task.id, steps: [...task.solution], answers: Object.fromEntries(task.questions.map(q => [q.id, q.correctChoiceId])) } });
      }
      case 'reset': {
        const b = BODIES.reset.safeParse(body);
        if (!b.success) return fail(422, BODIES.resetShape.safeParse(body).success ? 'confirmation_required' : 'invalid_body');
        const stale = guarded(s, b.data); if (stale) return stale;
        if (bump(s.evidenceGen) === undefined) return fail(422, 'practice_budget_exceeded');
        const failed = commit(s, b.data.mode === 'task' ? proposeResetTask(s.scenario, s.state) : proposeResetCourse(s.scenario, s.state)); if (failed) return failed;
        s.legacyExport = undefined; s.lastPackage = undefined; s.packageCache = undefined; s.latestAssessment = undefined; s.latestAssessments = undefined; s.technicalChecks = {}; s.contractValidation = undefined; s.packages = {}; s.simulations = {}; s.restoredEvidence = false; s.latestTicket = {}; invalidateEvidence(s);
        return respond(s, { reset: b.data.mode });
      }
      case 'save': {
        const b = BODIES.guards.safeParse(body); if (!b.success) return fail(422, 'invalid_body');
        const stale = guarded(s, b.data); if (stale) return stale;
        const saved = savePractice(s, deps.now());
        if (deps.allowsSave && !deps.allowsSave(saved.bytes)) return fail(403, 'secret_detected');
        if (deps.unaidedEvaluation) rememberUnaidedSave(saved.bytes);
        s.dirty = false; store.touch(s);
        return { status: 200, body: { ok: true, session: store.envelope(s), fileName: saved.fileName, bytes: saved.bytes } };
      }
      case 'report': {
        const b = BODIES.guards.safeParse(body); if (!b.success) return fail(422, 'invalid_body');
        const stale = guarded(s, b.data); if (stale) return stale;
        const report = buildLearningReport(s, deps.now()); // no mutation, no renewal
        return { status: 200, body: { ok: true, session: store.envelope(s), fileName: report.fileName, bytes: report.bytes } };
      }
      case 'keep-working': { if (!BODIES.empty.safeParse(body).success) return fail(422, 'invalid_body'); store.touch(s); return respond(s); }
      case 'release': {
        if (!BODIES.empty.safeParse(body).success) return fail(422, 'invalid_body');
        try { await store.release(id); } catch { return fail(422, 'compute_crashed', { message: COMPUTE_MESSAGES.compute_crashed }); }
        return { status: 200, body: { ok: true, released: true } };
      }
      default: return fail(404, 'unknown_route');
    }
  }
  return { handle };
}
