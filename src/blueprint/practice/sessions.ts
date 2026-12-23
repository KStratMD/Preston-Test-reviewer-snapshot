// Guided-practice C: the practice runtime store and its pure state transitions. Every persisted change is built as a
// complete proposed state, checked against all budgets and counters, then committed atomically; a rejected change
// leaves the old state untouched. Sessions live only in this process; nothing is written automatically.
import { randomBytes } from 'node:crypto';
import type { EngagementDocument } from '../engagement/document';
import { coveredDigest } from '../engagement/baselines';
import { sortKeys } from '../engagement/serialize';
import type { Audience } from '../engagement/packages/projection';
import type { ContractValidationResult, TechnicalCheckResult } from '../engagement/readiness';
import { CURRICULUM_VERSION, GRADER_VERSION, LIMITS, PRACTICE_FORMAT, PRACTICE_SCHEMA_VERSION, SAVED_AT_PROBE, type Attempt, type LastPackage, type PracticeEnvelope, type PracticeState, type Progress, type TaskAnswers, type TaskAssessment, type TaskProgress, type SimulationMarker } from './contracts';
import { findTask, validateScenarioInvariants, type Scenario } from './scenario';
import { VERSION_POLICIES } from './versionPolicy';
import type { LegacyArtifactName, LegacyExportMarker } from './legacyExports';

export type { PracticeState } from './contracts';
export type OpClass = 'check' | 'package' | 'mapping' | 'projection' | 'simulation';
export interface PackageCache { baselineId: string; audience: Audience; audienceDigest: string; artifacts: Record<string, string>; manifest: unknown }
export interface RecordedAssessment { readonly assessment: TaskAssessment; readonly epoch: number; readonly evidenceGen: number }
export interface PracticeSession {
  legacyExport?: LegacyExportMarker & { id: string; artifacts: Record<LegacyArtifactName, string>; fileNames: Record<LegacyArtifactName, string> };
  readonly id: string; readonly scenario: Scenario; readonly restored: boolean;
  state: PracticeState; evidenceGen: number; dirty: boolean; lastActivity: number;
  lastPackage?: LastPackage; packageCache?: PackageCache; latestAssessment?: TaskAssessment;
  latestAssessments?: Partial<Record<string, RecordedAssessment>>;
  technicalChecks: Record<string, TechnicalCheckResult>; contractValidation?: ContractValidationResult;
  packages?: Partial<Record<Audience, LastPackage>>; restoredEvidence?: boolean;
  simulations: Partial<Record<string, SimulationMarker>>;
  opTicket: number; latestTicket: Partial<Record<OpClass, number>>;
  released: boolean; onReclaim?: () => Promise<void>;
}
// Coach previews must become stale even when a repeated check leaves the persisted Practice epoch unchanged.
const coachGenerations = new WeakMap<PracticeSession, number>();
export const coachEvidenceGeneration = (session: PracticeSession): number => coachGenerations.get(session) ?? 0;
export function advanceCoachEvidence(session: PracticeSession): void {
  coachGenerations.set(session, coachEvidenceGeneration(session) + 1);
}
export type BudgetCode = 'document_too_large' | 'checkpoint_too_large' | 'progress_too_large' | 'file_too_large' | 'counter_overflow' | 'invariant_violation';
export const BUDGET_ADVICE = 'This change would exceed the practice limits. Save your practice file, then reset the task or course to continue.';

const pretty = (value: unknown): string => JSON.stringify(sortKeys(value), null, 2) + '\n';
const bytes = (text: string): number => Buffer.byteLength(text, 'utf8');
const withProbe = (doc: EngagementDocument): EngagementDocument => ({ ...doc, revision: { ...doc.revision, savedAt: SAVED_AT_PROBE } });

/** The practice file object for a state (canonical key order is applied at serialization). */
export function practiceFileObject(scenario: Scenario, state: PracticeState, savedAt: string): Record<string, unknown> {
  const policy = scenario.scenarioSchemaVersion === 2 ? VERSION_POLICIES.d2 : VERSION_POLICIES.c1;
  return {
    ...(state.mode ? { mode: state.mode } : {}),
    format: PRACTICE_FORMAT, practiceSchemaVersion: policy.practiceSchemaVersion, scenario: { id: scenario.id, version: scenario.version },
    curriculumVersion: policy.curriculumVersion, graderVersion: policy.graderVersion, path: scenario.path, savedAt, epoch: state.epoch,
    document: state.document, checkpoint: state.checkpoint, progress: state.progress,
  };
}
export const serializePracticeState = (scenario: Scenario, state: PracticeState, savedAt: string): string => pretty(practiceFileObject(scenario, state, savedAt));

/** Worst-case progress for measurement: every counter at its maximum width, every timestamp at probe width. */
function widestProgress(progress: Progress): Progress {
  const tasks: Record<string, TaskProgress> = {};
  for (const [id, t] of Object.entries(progress.tasks)) tasks[id] = { ...t, totalAttempts: LIMITS.counter, attempts: t.attempts.map(a => ({ ...a, attempt: LIMITS.counter, epoch: LIMITS.counter, evidenceGen: LIMITS.counter, revision: LIMITS.counter, at: SAVED_AT_PROBE })) };
  return { ...progress, tasks };
}
/** All budgets for a proposed state, measured with maximum counter/timestamp widths so every accepted state stays saveable. */
export function checkBudgets(scenario: Scenario, state: PracticeState): BudgetCode[] {
  const issues: BudgetCode[] = [];
  const widest = { ...state, epoch: LIMITS.counter, progress: widestProgress(state.progress) };
  if (bytes(pretty(withProbe(state.document))) > LIMITS.documentBytes) issues.push('document_too_large');
  if (bytes(pretty(withProbe(state.checkpoint))) > LIMITS.documentBytes) issues.push('checkpoint_too_large');
  if (bytes(pretty(widest.progress)) > LIMITS.progressBytes) issues.push('progress_too_large');
  if (bytes(serializePracticeState(scenario, { ...widest, document: withProbe(state.document), checkpoint: withProbe(state.checkpoint) }, SAVED_AT_PROBE)) > LIMITS.practiceFileBytes - LIMITS.headerReserveBytes) issues.push('file_too_large');
  if (state.epoch > LIMITS.counter || Object.values(state.progress.tasks).some(t => t.totalAttempts > LIMITS.counter)) issues.push('counter_overflow');
  return issues;
}
/** Safe increment: undefined when the result would pass the counter maximum. */
export const bump = (value: number): number | undefined => (Number.isSafeInteger(value) && value < LIMITS.counter ? value + 1 : undefined);

export type Transition = { ok: true; state: PracticeState } | { ok: false; code: BudgetCode | 'unknown_task' };
const fail = (code: BudgetCode | 'unknown_task'): Transition => ({ ok: false, code });
const emptyTask = (): TaskProgress => ({ answers: { choices: {} }, hintsUsed: 0, assisted: false, attempts: [], totalAttempts: 0 });
export const taskProgress = (state: PracticeState, taskId: string): TaskProgress => state.progress.tasks[taskId] ?? emptyTask();
const withTask = (state: PracticeState, taskId: string, next: TaskProgress): Progress => ({ ...state.progress, tasks: { ...state.progress.tasks, [taskId]: next } });
/** Final gate for every proposed state: counters, budgets and (for document-bearing changes) scenario invariants on both documents. */
export function finalize(scenario: Scenario, next: PracticeState, checkInvariants: boolean): Transition {
  if (checkInvariants && (validateScenarioInvariants(scenario, next.document).length || validateScenarioInvariants(scenario, next.checkpoint).length)) return fail('invariant_violation');
  const issues = checkBudgets(scenario, next);
  return issues.length ? fail(issues[0]) : { ok: true, state: next };
}
const advance = (state: PracticeState): number | undefined => bump(state.epoch);

export function initialState(scenario: Scenario): PracticeState {
  const first = scenario.tasks[0].id;
  return { document: scenario.startDocument, checkpoint: scenario.startDocument, progress: { currentTaskId: first, tasks: {} }, epoch: 0 };
}
/** A document change that the domain already committed; epoch advances. */
export function proposeDocument(scenario: Scenario, state: PracticeState, document: EngagementDocument): Transition {
  const epoch = advance(state); if (epoch === undefined) return fail('counter_overflow');
  return finalize(scenario, { ...state, document, epoch }, true);
}

function isChoiceRecord(value: unknown): value is Record<string, string> {
  if (typeof value !== 'object' || value === null) return false;
  const prototype = Object.getPrototypeOf(value);
  return (prototype === Object.prototype || prototype === null)
    && Object.values(value).every(choice => typeof choice === 'string');
}

export function sameChoices(a: Record<string, string> | undefined, b: Record<string, string> | undefined): boolean {
  if (!isChoiceRecord(a) || !isChoiceRecord(b)) return false;
  const aKeys = Object.keys(a).sort();
  const bKeys = Object.keys(b).sort();
  return aKeys.length === bKeys.length && aKeys.every((key, index) => key === bKeys[index] && a[key] === b[key]);
}
/** Stores answers for one task; the epoch changes only if the content changed. */
export function proposeAnswers(scenario: Scenario, state: PracticeState, taskId: string, answers: TaskAnswers): Transition & { changed?: boolean } {
  if (!findTask(scenario, taskId)) return fail('unknown_task');
  const current = taskProgress(state, taskId);
  const normalized: TaskAnswers = { choices: { ...answers.choices }, ...(answers.reflection ? { reflection: answers.reflection } : {}) };
  if (sameChoices(current.answers.choices, normalized.choices) && current.answers.reflection === normalized.reflection) return { ok: true, state, changed: false };
  const epoch = advance(state); if (epoch === undefined) return fail('counter_overflow');
  const result = finalize(scenario, { ...state, epoch, progress: withTask(state, taskId, { ...current, answers: normalized }) }, false);
  return result.ok ? { ...result, changed: true } : result;
}
/** Navigation: same task is a no-op; a different task replaces the single checkpoint with the then-current document. */
export function proposeSelectTask(scenario: Scenario, state: PracticeState, taskId: string): Transition & { changed?: boolean } {
  if (!findTask(scenario, taskId)) return fail('unknown_task');
  if (state.progress.currentTaskId === taskId) return { ok: true, state, changed: false };
  const epoch = advance(state); if (epoch === undefined) return fail('counter_overflow');
  const result = finalize(scenario, { ...state, epoch, checkpoint: state.document, progress: { ...state.progress, currentTaskId: taskId } }, true);
  return result.ok ? { ...result, changed: true } : result;
}
export function proposeHint(scenario: Scenario, state: PracticeState, taskId: string): Transition & { hint?: string } {
  const task = findTask(scenario, taskId); if (!task) return fail('unknown_task');
  const current = taskProgress(state, taskId);
  if (current.hintsUsed >= task.hints.length) return { ok: true, state }; // capped: no further hint, no state change
  const epoch = advance(state); if (epoch === undefined) return fail('counter_overflow');
  const result = finalize(scenario, { ...state, epoch, progress: withTask(state, taskId, { ...current, hintsUsed: current.hintsUsed + 1 }) }, false);
  return result.ok ? { ...result, hint: task.hints[current.hintsUsed] } : result;
}
export function proposeReveal(scenario: Scenario, state: PracticeState, taskId: string): Transition {
  if (!findTask(scenario, taskId)) return fail('unknown_task');
  const current = taskProgress(state, taskId); if (current.assisted) return { ok: true, state };
  const epoch = advance(state); if (epoch === undefined) return fail('counter_overflow');
  return finalize(scenario, { ...state, epoch, progress: withTask(state, taskId, { ...current, assisted: true }) }, false);
}
/** Task reset: restore the checkpoint (revalidated), clear that task's answers; keep hints, assistance and history. */
export function proposeResetTask(scenario: Scenario, state: PracticeState): Transition {
  const taskId = state.progress.currentTaskId; const current = taskProgress(state, taskId);
  const epoch = advance(state); if (epoch === undefined) return fail('counter_overflow');
  return finalize(scenario, { ...state, epoch, document: state.checkpoint, progress: withTask(state, taskId, { ...current, answers: { choices: {} } }) }, true);
}
/** Course reset: fixture start, all progress cleared, first task and its checkpoint; the epoch still advances. */
export function proposeResetCourse(scenario: Scenario, state: PracticeState): Transition {
  const epoch = advance(state); if (epoch === undefined) return fail('counter_overflow');
  return finalize(scenario, { ...initialState(scenario), ...(state.mode ? { mode: state.mode } : {}), epoch }, true);
}
/** Appends one atomic batch of attempts; trims oldest-first beyond five per task and keeps bounded total counts. Does not change the artifact, answers or epoch. */
export function proposeAttempts(scenario: Scenario, state: PracticeState, attempts: Attempt[]): Transition {
  let progress = state.progress;
  for (const attempt of attempts) {
    const current = progress.tasks[attempt.taskId] ?? emptyTask();
    const total = bump(current.totalAttempts); if (total === undefined) return fail('counter_overflow');
    const retained = [...current.attempts, { ...attempt, attempt: total }].slice(-LIMITS.attemptsPerTask);
    progress = { ...progress, tasks: { ...progress.tasks, [attempt.taskId]: { ...current, attempts: retained, totalAttempts: total } } };
  }
  return finalize(scenario, { ...state, progress }, false);
}
/** Builds a non-persisted attempt record from a fresh assessment (IDs and statuses only). */
export function attemptFrom(scenario: Scenario, assessment: TaskAssessment, context: { at: string; epoch: number; evidenceGen: number; answers: TaskAnswers; hintsUsed: number; assisted: boolean }): Attempt {
  return {
    taskId: assessment.taskId, attempt: 1, at: context.at, scenarioVersion: scenario.version, curriculumVersion: scenario.scenarioSchemaVersion === 2 ? VERSION_POLICIES.d2.curriculumVersion : CURRICULUM_VERSION, graderVersion: scenario.scenarioSchemaVersion === 2 ? VERSION_POLICIES.d2.graderVersion : GRADER_VERSION,
    revision: assessment.revision, coveredDigest: assessment.coveredDigest, epoch: context.epoch, evidenceGen: context.evidenceGen,
    outcome: assessment.passed ? 'passed' : 'not_met', criteria: assessment.criteria.map(c => ({ id: c.id, status: c.status })), failedAnchors: [...assessment.failedAnchors],
    questions: assessment.questions.map(q => ({ id: q.id, status: q.status })), selectedChoices: { ...context.answers.choices }, assisted: context.assisted, hintsUsed: context.hintsUsed, restored: false,
  };
}
/** A check is current when it has never been restored and the revision, covered digest, evidence generation and task choices still match. */
export function classifyAttempt(attempt: Attempt | undefined, session: Pick<PracticeSession, 'state' | 'evidenceGen'>): 'passed' | 'not_met' | 'stale' | 'none' {
  if (!attempt) return 'none';
  const fresh = !attempt.restored
    && attempt.revision === session.state.document.revision.number
    && attempt.evidenceGen === session.evidenceGen
    && attempt.coveredDigest === coveredDigest(session.state.document)
    && sameChoices(attempt.selectedChoices, taskProgress(session.state, attempt.taskId).answers.choices);
  return fresh ? attempt.outcome : 'stale';
}

export interface Reservation { readonly token: number }
export interface SweepResult { reclaimedIds: string[]; failedIds: string[] }
/** At most four sessions per launch, counting replacement candidates until adoption. Release and expiry make a session unreadable at once and free capacity only after its worker is terminated. */
export class PracticeStore {
  private readonly sessions = new Map<string, PracticeSession>();
  private readonly reclaiming = new Map<string, Promise<void>>();
  private readonly reservations = new Set<number>(); private nextReservation = 1;
  constructor(private readonly clock: () => number = Date.now, private readonly lifecycle?: {
    adopted(session: PracticeSession): void;
    released(session: PracticeSession): void;
  }) {}
  get size(): number { return this.sessions.size + this.reservations.size; }
  get liveSessions(): number { return this.sessions.size; }
  /** Reserves capacity for a candidate before any validation work; undefined at capacity (nothing changes). */
  async reserve(): Promise<Reservation | undefined> {
    await this.sweep(); if (this.size >= LIMITS.sessions) return undefined;
    const token = this.nextReservation++; this.reservations.add(token); return Object.freeze({ token });
  }
  cancel(reservation: Reservation): void { this.reservations.delete(reservation.token); }
  /** Converts a reservation into a live session; a cancelled or unknown reservation adopts nothing. */
  adopt(reservation: Reservation, scenario: Scenario, state: PracticeState, restored: boolean): PracticeSession | undefined {
    if (!this.reservations.delete(reservation.token)) return undefined;
    const session: PracticeSession = { id: randomBytes(32).toString('hex'), scenario, restored, restoredEvidence: restored, state, evidenceGen: 0, dirty: false, lastActivity: this.clock(), opTicket: 0, latestTicket: {}, technicalChecks: {}, packages: {}, simulations: {}, released: false };
    this.sessions.set(session.id, session);
    this.lifecycle?.adopted(session);
    return session;
  }
  private async reclaim(id: string, session: PracticeSession): Promise<void> {
    const pending = this.reclaiming.get(id); if (pending) { await pending; return; }
    session.released = true; session.latestTicket = {}; // unreadable and every captured ticket invalid immediately
    advanceCoachEvidence(session);
    this.lifecycle?.released(session);
    const work = (async () => {
      try {
        await Promise.resolve().then(() => session.onReclaim?.());
        clearSession(session); this.sessions.delete(id);
      } finally { this.reclaiming.delete(id); }
    })();
    this.reclaiming.set(id, work); await work;
  }
  async sweep(): Promise<SweepResult> {
    const now = this.clock(); const expired = [...this.sessions].filter(([id, s]) => !this.reclaiming.has(id) && now - s.lastActivity > LIMITS.idleMs);
    const results = await Promise.allSettled(expired.map(([id, s]) => this.reclaim(id, s)));
    const outcome: SweepResult = { reclaimedIds: [], failedIds: [] };
    results.forEach((result, index) => (result.status === 'fulfilled' ? outcome.reclaimedIds : outcome.failedIds).push(expired[index][0]));
    return outcome;
  }
  /** Passive reads never renew; accepted activity renews. Expired sessions are unreadable at once. */
  get(id: string): PracticeSession | undefined {
    const session = this.sessions.get(id);
    if (!session || session.released || this.reclaiming.has(id)) return undefined;
    if (this.clock() - session.lastActivity > LIMITS.idleMs) { void this.reclaim(id, session).catch((): void => {}); return undefined; }
    return session;
  }
  isCurrent(session: PracticeSession): boolean {
    if (session.released || this.sessions.get(session.id) !== session || this.reclaiming.has(session.id)) return false;
    if (this.clock() - session.lastActivity > LIMITS.idleMs) { void this.reclaim(session.id, session).catch((): void => {}); return false; }
    return true;
  }
  touch(session: PracticeSession): void { if (this.isCurrent(session)) session.lastActivity = this.clock(); }
  async release(id: string): Promise<boolean> { const session = this.sessions.get(id); if (!session || this.reclaiming.has(id)) return false; await this.reclaim(id, session); return true; }
  envelope(session: PracticeSession): PracticeEnvelope {
    const now = this.clock();
    return { ...(session.state.mode ? { mode: session.state.mode } : {}), ...(session.scenario.scenarioSchemaVersion === 2 ? VERSION_POLICIES.d2 : {}), sessionId: session.id, scenarioId: session.scenario.id, scenarioVersion: session.scenario.version, path: session.scenario.path, revision: session.state.document.revision.number, epoch: session.state.epoch, evidenceGen: session.evidenceGen, coachEvidenceGen: coachEvidenceGeneration(session), dirty: session.dirty, restored: session.restored,
      warnAt: new Date(session.lastActivity + LIMITS.warnMs).toISOString(), expiresAt: new Date(session.lastActivity + LIMITS.idleMs).toISOString(), serverNow: new Date(now).toISOString(),
      warnInMs: Math.max(0, session.lastActivity + LIMITS.warnMs - now), expiresInMs: Math.max(0, session.lastActivity + LIMITS.idleMs - now) };
  }
}
/** Drops drafts, checkpoint, answers, evidence, package bytes and cached feedback from a released session object. */
function clearSession(session: PracticeSession): void {
  const empty = initialState(session.scenario);
  session.state = { ...empty, progress: { currentTaskId: empty.progress.currentTaskId, tasks: {} } };
  session.legacyExport = undefined; session.lastPackage = undefined; session.packageCache = undefined; session.latestAssessment = undefined; session.latestAssessments = undefined; session.technicalChecks = {}; session.contractValidation = undefined; session.packages = {}; session.restoredEvidence = false; session.onReclaim = undefined; session.dirty = false;
}
