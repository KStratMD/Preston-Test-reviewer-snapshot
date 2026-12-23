import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { createActivityLog, dropSessionLog, type ActivityLog } from '../ai/activity';
import { createAuthorityStore, sameRoleBinding, type Acknowledgement, type AuthorityStore, type SessionBinding } from '../ai/authority';
import { createSecretRegistry, scanPatterns, scanSink, submitKey, type SecretRegistry } from '../ai/credentials';
import { isMutableModelAlias } from '../ai/calibrationRegistry';
import { canonicalDestination, requestTarget, type Destination, type RoleBinding } from '../ai/destination';
import { createDispatchState, dispatch, dispatchTime, type DispatchState } from '../ai/dispatch';
import { serializeTurn } from '../ai/generator';
import { A7_LIMITS } from '../ai/limits';
import type { ListenerOptions } from '../ai/listeners';
import { createPreferences, type PreferenceStore, type RolePreference } from '../ai/preferences';
import { createProbeController, getProbeRequest, type ProbeController, type ProbeScope } from '../ai/probes';
import { createReceiptStore, type PreviewHandle, type ReceiptBinding, type ReceiptStore, type SingleCallReceipt } from '../ai/receipts';
import { createLedger, estimateAttempt, reserveAttempt, setSpendCaps, settleAttempt, type SpendCaps } from '../ai/spend';
import type { GatewayReply, Turn } from '../ai/turn';
import type { ApiResponse } from './api';
import {
  buildCoachTurn, buildMistakeClassifierTurn, checkSolution, projectCoach, projectMistakeClassifier,
  validateCoach, validateMistakeClassifierOutput, validateMistakeClassifierProjection,
  type CoachProjection, type CoachQuestion, type MistakeClassificationView, type MistakeClassifierProjection,
} from './coach';
import {
  verifyMistakeCalibrationManifest, type MistakeCalibrationManifestEntry,
} from './mistakeCalibration';
import { MISTAKE_UNCLASSIFIED, NEUTRAL_GENERIC_LESSON_HINT, findTask, genericLessonHint, type Scenario, type ScenarioTask } from './scenario';
import { classifyAttempt, coachEvidenceGeneration, type PracticeSession } from './sessions';

export const PRACTICE_MISTAKE_CLASSIFIER_FLAG = 'BLUEPRINT_PRACTICE_MISTAKE_CLASSIFIER' as const;
export const DEFAULT_CLASSIFIER_BUDGET: SpendCaps = Object.freeze({
  requests: 20,
  bodyBytes: 256 * 1024,
  estimatedTokens: 120_000,
});

/** Phase 3A kill switch: strictly off by default unless `BLUEPRINT_PRACTICE_MISTAKE_CLASSIFIER === 'on'` (exact match). */
/**
 * The model string a classifier reply proves it was served by, bound like the Discovery calibration
 * registry: an explicit `versionLabel` pins the revision and the reply must report exactly that label;
 * without one the reply must echo `requestedModel`. Anything else, or a target that is a mutable alias
 * (`*-latest`, `preview`, ...), returns null and the classification stays unverified.
 *
 * The alias denylist is defense in depth only. Self-reported serving identity is not attestation
 * (AI automation plan, principle 5): a gateway can report a stable deployment name such as
 * `classifier-production` across a backend swap, and no runtime check can tell. Immutability rests on
 * the owner-trusted calibration manifest, pinned by raw-byte SHA-256, whose entry must name an
 * immutable serving revision; an entry naming a deployment alias is an owner error the manifest
 * review must catch, exactly as for the Discovery screener manifest (PR 2B).
 */
export function verifiedServingModel(
  destination: Pick<Destination, 'requestedModel' | 'versionLabel'>,
  matchStatus: GatewayReply['matchStatus'],
): string | null {
  const target = destination.versionLabel ?? destination.requestedModel;
  if (isMutableModelAlias(target)) return null;
  const reportedTarget = destination.versionLabel === null
    ? matchStatus === 'matched'
    : matchStatus === 'version_label' || (matchStatus === 'matched' && destination.requestedModel === destination.versionLabel);
  return reportedTarget ? target : null;
}

export function isPracticeMistakeClassifierEnabled(environment: Readonly<NodeJS.ProcessEnv> = process.env): boolean {
  return environment[PRACTICE_MISTAKE_CLASSIFIER_FLAG] === 'on';
}

export type CoachView = Readonly<{ visible: true; question: CoachQuestion; text: string }>;

export interface ClassifierPreviewManifest {
  readonly feature: 'practice_mistake_classifier';
  readonly dataClasses: readonly ['D1'];
  readonly destination: string;
  readonly provider: Destination['kind'];
  readonly model: string;
  readonly taskId: string;
  readonly rubricVersion: number;
  readonly rubricDigest: string;
  readonly failedCriterionIds: readonly string[];
  readonly bucketIds: readonly string[];
  readonly abstentionId: typeof MISTAKE_UNCLASSIFIED;
  readonly maxOutputTokens: number;
  readonly sha256: string;
}

export interface ClassifierPreviewResult {
  readonly preview: PreviewHandle;
  readonly manifest: ClassifierPreviewManifest;
}

export interface PracticeCoachDeps {
  authority: AuthorityStore;
  registry: SecretRegistry;
  preferences: PreferenceStore;
  activity: ActivityLog;
  receipts: ReceiptStore;
  state: DispatchState;
  probes: ProbeController;
  environment?: Readonly<NodeJS.ProcessEnv>;
  classifierCalibration?: readonly MistakeCalibrationManifestEntry[];
  classifierBudget?: SpendCaps;
  /** Per-attempt physical send observer bound strictly to the exact single-use receipt handle. */
  observeClassifierPhysicalSend?(handle: string, onSend: () => void): () => void;
  currentRole(): RoleBinding | null;
  liveSession(id: string): PracticeSession | null;
  scenario(session: PracticeSession): Scenario;
}

type PracticeBinding = Extract<SessionBinding, { app: 'practice' }>;
type CoachReceipt = Extract<SingleCallReceipt, { feature: 'coach' }>;
type ClassifierReceipt = Extract<SingleCallReceipt, { feature: 'practice_mistake_classifier' }>;
export interface CriterionBinding {
  taskId: string;
  criterionId: string;
  attemptIndex: number;
  epoch: number;
  evidenceGeneration: number;
}
type Pending = { preview: PreviewHandle; binding: CoachReceipt; question: CoachQuestion; sending: boolean; criterion?: CriterionBinding };
type PendingClassifier = {
  preview: PreviewHandle;
  manifest: ClassifierPreviewManifest;
  binding: ClassifierReceipt;
  projection: MistakeClassifierProjection;
  sending: boolean;
  criterion?: CriterionBinding;
};
type Reply = { preview: Pending; view: CoachView; kept: boolean };

export interface PracticeCoachHost {
  previewCoach(session: PracticeSession, question: CoachQuestion, ack: Acknowledgement, criterion?: CriterionBinding): PreviewHandle;
  acceptCoachReply(session: PracticeSession, handle: string, reply: GatewayReply): CoachView | null;
  previewClassifier(session: PracticeSession, ack: Acknowledgement, criterion?: CriterionBinding): ClassifierPreviewResult;
  acceptClassifierReply(session: PracticeSession, handle: string, reply: GatewayReply): MistakeClassificationView | null;
  liveRequest(binding: ReceiptBinding): { turn: Turn; bytes: Buffer } | null;
  approve(session: PracticeSession, handle: string, sha256: string, signal: AbortSignal): Promise<ApiResponse>;
  approveClassifier(session: PracticeSession, handle: string, sha256: string, signal: AbortSignal): Promise<ApiResponse>;
  retain(session: PracticeSession, handle: string, keep: boolean): ApiResponse;
  release(session: PracticeSession): void;
}

export interface PracticeCoachOptions {
  preferencesDirectory?: string;
  environment?: Readonly<NodeJS.ProcessEnv>;
  listeners?: ListenerOptions;
  classifierCalibration?: readonly MistakeCalibrationManifestEntry[];
  classifierBudget?: SpendCaps;
}

const questionSchema = z.enum(['Why did this check fail?', 'Explain this step', 'Give me a hint']);
const roleSchema = z.strictObject({
  kind: z.enum(['anthropic', 'openai', 'gemini', 'openai_compatible']),
  canonicalBaseUrl: z.string().max(2048),
  requestedModel: z.string().min(1).max(128),
  versionLabel: z.string().min(1).max(128).optional(),
});
const capsSchema = z.strictObject({
  requests: z.number().int().min(1).max(A7_LIMITS.launch.requests),
  bodyBytes: z.number().int().min(1).max(A7_LIMITS.launch.bodyBytes),
  estimatedTokens: z.number().int().min(1).max(A7_LIMITS.launch.estimatedTokens),
});
const handleSchema = z.strictObject({ handle: z.uuid(), sha256: z.string().regex(/^[a-f0-9]{64}$/) });
const criterionBindingSchema = z.strictObject({
  taskId: z.string().min(1).max(64),
  criterionId: z.string().min(1).max(64),
  attemptIndex: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  epoch: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  evidenceGeneration: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
});
const coachActions = [
  'settings', 'key', 'acknowledge', 'probes/preview', 'probes/dispatch', 'coach/preview', 'coach/dispatch', 'keep', 'dismiss',
] as const;
const classifierActions = [
  'classifier/acknowledge', 'classifier/preview', 'classifier/dispatch',
] as const;
type Action = typeof coachActions[number] | typeof classifierActions[number];

export function practiceAiAction(path: string, options?: Readonly<{ classifierEnabled?: boolean }>): Action | undefined {
  const matchedCoach = coachActions.find(action => path === '/api/practice/ai/' + action);
  if (matchedCoach) return matchedCoach;
  if (options?.classifierEnabled === true) {
    return classifierActions.find(action => path === '/api/practice/ai/' + action);
  }
  return undefined;
}

const invalid = { status: 422, body: { ok: false, error: 'invalid_body' } };
const stale = { status: 409, body: { ok: false, error: 'stale_preview' } };
const noAck = { status: 403, body: { ok: false, error: 'acknowledgement_required' } };
const denied = { status: 403, body: { ok: false, error: 'practice_ai_refused' } };
const classifierDisabled = { status: 403, body: { ok: false, error: 'mistake_classifier_disabled' } };
const classifierBudgetExceeded = { status: 429, body: { ok: false, error: 'classifier_budget_exceeded' } };
const probeRefused = { status: 403, body: { ok: false, error: 'probe_refused' } };
const okay = (result: object = {}): ApiResponse => ({ status: 200, body: { ok: true, ...result } });
const digest = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

function scopeOf(session: PracticeSession, projection?: Pick<CoachProjection | MistakeClassifierProjection, 'projectionDigest'>): PracticeBinding {
  return {
    app: 'practice', sessionId: session.id, taskId: session.state.progress.currentTaskId, epoch: session.state.epoch,
    evidenceGeneration: coachEvidenceGeneration(session), inputDigest: projection?.projectionDigest ?? '0'.repeat(64),
  };
}

function safeFallbackHint(task: ScenarioTask): string | undefined {
  const hint = genericLessonHint(task);
  try {
    checkSolution(task, [hint]);
    return hint;
  } catch {
    try {
      checkSolution(task, [NEUTRAL_GENERIC_LESSON_HINT]);
      return NEUTRAL_GENERIC_LESSON_HINT;
    } catch {
      return undefined;
    }
  }
}

function canCoach(session: PracticeSession): boolean {
  return !session.released && session.state.mode !== 'playground' && session.scenario.id !== 'd-optional-ai';
}

export function createPracticeCoachHost(deps: PracticeCoachDeps): PracticeCoachHost {
  const pending = new WeakMap<PracticeSession, Pending>();
  const pendingClassifier = new WeakMap<PracticeSession, PendingClassifier>();
  const replies = new WeakMap<PracticeSession, Reply>();
  const { authority, registry, receipts, state } = deps;
  const classifierLedger = createLedger(deps.classifierBudget ?? DEFAULT_CLASSIFIER_BUDGET);
  const classifierEnabled = (): boolean => isPracticeMistakeClassifierEnabled(deps.environment ?? {});

  function prepare(session: PracticeSession, question: CoachQuestion, role: RoleBinding, criterion?: CriterionBinding) {
    const scenario = deps.scenario(session);
    const projection = projectCoach(session, question, scenario, coachEvidenceGeneration(session), criterion?.criterionId);
    validateCoach(projection, scenario, registry);
    const turn = buildCoachTurn(projection);
    const bytes = serializeTurn(role.destination, turn, 'json_schema');
    if (scanSink({ sink: 'provider_request', direction: 'outbound', role, content: bytes }, registry).action !== 'allow') {
      throw new Error('secret_detected');
    }
    return { projection, turn, bytes };
  }

  function prepareClassifier(session: PracticeSession, role: RoleBinding, criterion?: CriterionBinding) {
    const scenario = deps.scenario(session);
    const projection = projectMistakeClassifier(session, scenario, coachEvidenceGeneration(session), criterion?.criterionId);
    validateMistakeClassifierProjection(projection, scenario, registry);
    const turn = buildMistakeClassifierTurn(projection);
    const bytes = serializeTurn(role.destination, turn, 'json_schema');
    if (scanSink({ sink: 'provider_request', direction: 'outbound', role, content: bytes }, registry).action !== 'allow') {
      throw new Error('secret_detected');
    }
    return { projection, turn, bytes };
  }

  function verifyCriterion(session: PracticeSession, criterion: CriterionBinding): 'ok' | 'stale' | 'denied' {
    if (criterion.epoch !== session.state.epoch || criterion.evidenceGeneration !== coachEvidenceGeneration(session)) {
      return 'stale';
    }
    if (criterion.taskId !== session.state.progress.currentTaskId) return 'denied';
    const taskState = session.state.progress.tasks[criterion.taskId];
    const latest = taskState?.attempts.at(-1);
    if (!taskState || !latest) return 'denied';
    if (taskState.totalAttempts !== criterion.attemptIndex || classifyAttempt(latest, session) === 'stale') {
      return 'stale';
    }
    if (!latest.criteria.some(item => item.id === criterion.criterionId && item.status === 'not_met')) {
      return 'denied';
    }
    return 'ok';
  }

  function rebuild(session: PracticeSession, saved: Pending) {
    const { scope, role, sha256, acknowledgementId } = saved.binding;
    const roleNow = deps.currentRole();
    if (!roleNow || !sameRoleBinding(roleNow, role) || deps.liveSession(session.id) !== session || !canCoach(session)
      || authority.currentAck(session.id, role)?.id !== acknowledgementId || scope.taskId !== session.state.progress.currentTaskId
      || scope.epoch !== session.state.epoch || scope.evidenceGeneration !== coachEvidenceGeneration(session)
      || (saved.criterion && verifyCriterion(session, saved.criterion) !== 'ok')) return null;
    try {
      const rebuilt = prepare(session, saved.question, role, saved.criterion);
      return rebuilt.projection.projectionDigest === scope.inputDigest && digest(rebuilt.bytes) === sha256 ? rebuilt : null;
    } catch { return null; }
  }

  function clearPreview(session: PracticeSession): void {
    const old = pending.get(session);
    if (old) receipts.discardPreview(old.preview.handle);
    pending.delete(session);
  }

  function clearClassifierPreview(session: PracticeSession): void {
    const old = pendingClassifier.get(session);
    if (old) receipts.discardPreview(old.preview.handle);
    pendingClassifier.delete(session);
  }

  function rebuildClassifier(session: PracticeSession, saved: PendingClassifier) {
    if (!classifierEnabled()) return null;
    const { scope, role, sha256, acknowledgementId } = saved.binding;
    const roleNow = deps.currentRole();
    if (!roleNow || !sameRoleBinding(roleNow, role) || deps.liveSession(session.id) !== session || !canCoach(session)
      || authority.currentAck(session.id, role, 'practice_mistake_classifier')?.id !== acknowledgementId
      || scope.taskId !== session.state.progress.currentTaskId
      || scope.epoch !== session.state.epoch || scope.evidenceGeneration !== coachEvidenceGeneration(session)
      || (saved.criterion && verifyCriterion(session, saved.criterion) !== 'ok')) return null;
    try {
      const rebuilt = prepareClassifier(session, role, saved.criterion);
      return rebuilt.projection.projectionDigest === scope.inputDigest && digest(rebuilt.bytes) === sha256 ? rebuilt : null;
    } catch { return null; }
  }

  function acceptCoachReply(session: PracticeSession, handle: string, reply: GatewayReply): CoachView | null {
    const saved = pending.get(session);
    if (!saved?.sending || saved.preview.handle !== handle || dispatchTime(state, receipts) >= saved.binding.expiresAt
      || !rebuild(session, saved) || reply.kind !== 'ok' || reply.stopReason !== 'stop' || reply.toolCalls.length || !reply.text.trim()
      || scanSink({ sink: 'provider_response', direction: 'inbound', content: reply.text }, registry).action !== 'allow') return null;
    const view = Object.freeze({ visible: true, question: saved.question, text: reply.text }) as CoachView;
    replies.set(session, { preview: saved, view, kept: false });
    return view;
  }

  function acceptClassifierReply(session: PracticeSession, handle: string, reply: GatewayReply): MistakeClassificationView | null {
    if (!classifierEnabled()) return null;
    const saved = pendingClassifier.get(session);
    if (!saved?.sending || saved.preview.handle !== handle || dispatchTime(state, receipts) >= saved.binding.expiresAt
      || !rebuildClassifier(session, saved) || reply.kind !== 'ok' || reply.stopReason !== 'stop'
      || reply.toolCalls.length || !reply.text.trim()
      || scanSink({ sink: 'provider_response', direction: 'inbound', content: reply.text }, registry).action !== 'allow') return null;
    const scenario = deps.scenario(session);
    const endpoint = requestTarget(saved.binding.role.destination).href;
    const reportedModel = verifiedServingModel(saved.binding.role.destination, reply.matchStatus);
    const calibration = verifyMistakeCalibrationManifest(deps.classifierCalibration, {
      endpoint,
      reportedModel,
      taskId: saved.projection.taskId,
      rubricVersion: saved.projection.rubricVersion,
      rubricDigest: saved.projection.rubricDigest,
    });
    return validateMistakeClassifierOutput(reply.text, saved.projection, scenario, {
      registry,
      calibrationStatus: calibration.status,
      minConfidence: calibration.minConfidence,
    });
  }

  return {
    previewCoach(session, question, ack, criterion) {
      const role = deps.currentRole();
      if (!role || !canCoach(session) || deps.liveSession(session.id) !== session || !ack
        || ack !== authority.currentAck(session.id, role)) throw new Error('acknowledgement_required');
      if (criterion) {
        const check = verifyCriterion(session, criterion);
        if (check === 'stale') throw new Error('stale_preview');
        if (check === 'denied') throw new Error('practice_ai_refused');
      }
      const { projection, turn, bytes } = prepare(session, question, role, criterion);
      const binding: CoachReceipt = {
        kind: 'single', feature: 'coach', role, scope: scopeOf(session, projection), acknowledgementId: ack.id,
        sha256: digest(bytes), maxOutputTokens: turn.maxOutputTokens, expiresAt: dispatchTime(state, receipts) + A7_LIMITS.request.wallTimeMs,
      };
      clearPreview(session);
      if (!replies.get(session)?.kept) replies.delete(session);
      const preview = receipts.mint(binding, bytes);
      pending.set(session, { preview, binding, question, sending: false, ...(criterion ? { criterion } : {}) });
      return preview;
    },
    acceptCoachReply,
    previewClassifier(session, ack, criterion) {
      if (!classifierEnabled()) throw new Error('mistake_classifier_disabled');
      const role = deps.currentRole();
      if (!role || !canCoach(session) || deps.liveSession(session.id) !== session || !ack
        || ack !== authority.currentAck(session.id, role, 'practice_mistake_classifier')) {
        throw new Error('acknowledgement_required');
      }
      if (criterion) {
        const check = verifyCriterion(session, criterion);
        if (check === 'stale') throw new Error('stale_preview');
        if (check === 'denied') throw new Error('practice_ai_refused');
      }
      const { projection, turn, bytes } = prepareClassifier(session, role, criterion);
      const sha256 = digest(bytes);
      const binding: ClassifierReceipt = {
        kind: 'single', feature: 'practice_mistake_classifier', role, scope: scopeOf(session, projection),
        acknowledgementId: ack.id, sha256, maxOutputTokens: turn.maxOutputTokens,
        expiresAt: dispatchTime(state, receipts) + A7_LIMITS.request.wallTimeMs,
      };
      clearClassifierPreview(session);
      const preview = receipts.mint(binding, bytes);
      const manifest: ClassifierPreviewManifest = Object.freeze({
        feature: 'practice_mistake_classifier',
        dataClasses: Object.freeze(['D1'] as const),
        destination: requestTarget(role.destination).href,
        provider: role.destination.kind,
        model: role.destination.requestedModel,
        taskId: projection.taskId,
        rubricVersion: projection.rubricVersion,
        rubricDigest: projection.rubricDigest,
        failedCriterionIds: Object.freeze(projection.criterionResults.filter(c => c.status === 'not_met').map(c => c.id)),
        bucketIds: Object.freeze(projection.buckets.map(b => b.id)),
        abstentionId: MISTAKE_UNCLASSIFIED,
        maxOutputTokens: turn.maxOutputTokens,
        sha256: preview.sha256,
      });
      pendingClassifier.set(session, {
        preview, manifest, binding, projection, sending: false, ...(criterion ? { criterion } : {}),
      });
      return Object.freeze({ preview, manifest });
    },
    acceptClassifierReply,
    liveRequest(binding) {
      if (binding.kind !== 'single') return null;
      if (binding.feature === 'coach') {
        const session = deps.liveSession(binding.scope.sessionId);
        const saved = session && pending.get(session);
        if (!session || !saved?.sending || saved.binding.sha256 !== binding.sha256 || saved.binding.acknowledgementId !== binding.acknowledgementId
          || !sameRoleBinding(saved.binding.role, binding.role)
          || saved.binding.scope.epoch !== binding.scope.epoch || saved.binding.scope.taskId !== binding.scope.taskId
          || saved.binding.scope.evidenceGeneration !== binding.scope.evidenceGeneration || saved.binding.scope.inputDigest !== binding.scope.inputDigest) return null;
        return rebuild(session, saved);
      }
      if (binding.feature === 'practice_mistake_classifier') {
        if (!classifierEnabled()) return null;
        const session = deps.liveSession(binding.scope.sessionId);
        const saved = session && pendingClassifier.get(session);
        if (!session || !saved?.sending || saved.binding.sha256 !== binding.sha256 || saved.binding.acknowledgementId !== binding.acknowledgementId
          || !sameRoleBinding(saved.binding.role, binding.role)
          || saved.binding.scope.epoch !== binding.scope.epoch || saved.binding.scope.taskId !== binding.scope.taskId
          || saved.binding.scope.evidenceGeneration !== binding.scope.evidenceGeneration || saved.binding.scope.inputDigest !== binding.scope.inputDigest) return null;
        return rebuildClassifier(session, saved);
      }
      return null;
    },
    async approve(session, handle, sha256, signal) {
      const saved = pending.get(session);
      if (!saved || saved.sending || saved.preview.handle !== handle || saved.preview.sha256 !== sha256) return stale;
      if (!rebuild(session, saved) || dispatchTime(state, receipts) >= saved.binding.expiresAt) {
        clearPreview(session);
        return stale;
      }
      saved.sending = true;
      try {
        const result = await dispatch(handle, state, signal);
        if (signal.aborted || pending.get(session) !== saved || !rebuild(session, saved)) return stale;
        const accepted = acceptCoachReply(session, handle, result);
        if (!accepted) return { status: 422, body: { ok: false, error: 'coach_reply_unavailable' } };
        const { kind, requestedModel } = saved.binding.role.destination;
        return okay({ proposal: { ...accepted, handle, provider: kind, model: requestedModel } });
      } finally {
        if (pending.get(session) === saved) clearPreview(session);
      }
    },
    async approveClassifier(session, handle, sha256, signal) {
      if (!classifierEnabled()) return classifierDisabled;
      const saved = pendingClassifier.get(session);
      if (!saved || saved.sending || saved.preview.handle !== handle || saved.preview.sha256 !== sha256) return stale;
      const rebuilt = rebuildClassifier(session, saved);
      if (!rebuilt || dispatchTime(state, receipts) >= saved.binding.expiresAt) {
        clearClassifierPreview(session);
        return stale;
      }
      const estimated = estimateAttempt(rebuilt.bytes.length, rebuilt.turn.maxOutputTokens, saved.binding.role);
      const budgetReservation = reserveAttempt([classifierLedger], rebuilt.bytes.length, estimated);
      if (!budgetReservation) return classifierBudgetExceeded;
      saved.sending = true;
      let settled = false;
      let physicallySent = false;
      const stopObserving = deps.observeClassifierPhysicalSend?.(handle, () => { physicallySent = true; });
      try {
        const result = await dispatch(handle, state, signal);
        // Match shared ledger settlement per exact attempt handle: never refund after a physical send, and never let
        // unrelated concurrent coach, probe, or replaced-preview sends burn this attempt's budget.
        const couldHaveSent = stopObserving !== undefined
          ? physicallySent
          : result.kind !== 'refused' || result.code === 'provider_refused' || result.code === 'binding_revoked';
        settleAttempt(budgetReservation, result.usage, couldHaveSent);
        settled = true;
        if (signal.aborted || pendingClassifier.get(session) !== saved || !rebuildClassifier(session, saved)) return stale;
        let accepted: MistakeClassificationView | null;
        try {
          accepted = acceptClassifierReply(session, handle, result);
        } catch (error) {
          if (error instanceof Error && (error.message === 'solution_disclosure' || error.message === 'secret_detected')) {
            return { status: 403, body: { ok: false, error: error.message } };
          }
          accepted = null;
        }
        if (!accepted) {
          const scenario = deps.scenario(session);
          const task = findTask(scenario, saved.projection.taskId);
          const fallbackHint = task ? safeFallbackHint(task) : undefined;
          return {
            status: 422,
            body: {
              ok: false,
              error: 'classifier_reply_unavailable',
              ...(fallbackHint !== undefined ? { fallbackHint } : {}),
            },
          };
        }
        const { kind, requestedModel } = saved.binding.role.destination;
        return okay({ classification: { ...accepted, handle, provider: kind, model: requestedModel } });
      } finally {
        stopObserving?.();
        if (!settled) {
          settleAttempt(budgetReservation, null, stopObserving !== undefined ? physicallySent : true);
        }
        if (pendingClassifier.get(session) === saved) clearClassifierPreview(session);
      }
    },
    retain(session, handle, keep) {
      const record = replies.get(session);
      if (!record || record.preview.preview.handle !== handle) return stale;
      if (!keep) {
        replies.delete(session);
        return okay();
      }
      if (!rebuild(session, record.preview)) return stale;
      record.kept = true;
      return okay({ kept: record.view.visible });
    },
    release(session) {
      clearPreview(session);
      clearClassifierPreview(session);
      replies.delete(session);
    },
  };
}

interface PracticeAiLaunchOptions {
  token: string;
  environment: Readonly<NodeJS.ProcessEnv>;
  preferencesDirectory: string;
  listeners?: ListenerOptions;
  classifierCalibration?: readonly MistakeCalibrationManifestEntry[];
  classifierBudget?: SpendCaps;
  now(): number;
  liveSession(id: string): PracticeSession | null;
  scenario(session: PracticeSession): Scenario;
}

function preference(destination: Destination): RolePreference {
  const { kind, canonicalBaseUrl, requestedModel, versionLabel } = destination;
  return { kind, canonicalBaseUrl, requestedModel, ...(versionLabel === null ? {} : { versionLabel }) };
}

export function createPracticeAiLaunch(options: PracticeAiLaunchOptions) {
  const owner = randomUUID();
  const { now, liveSession } = options;
  const authority = createAuthorityStore();
  const ledger = createLedger(A7_LIMITS.launch);
  const receipts = createReceiptStore(now, ledger, authority);
  const registry = createSecretRegistry(old => {
    receipts.invalidateRole(old);
    authority.invalidateRole(old);
  });
  registry.registerLocal('launch', options.token, 'practice');
  const activity = createActivityLog(registry);
  const preferences = createPreferences(options.preferencesDirectory, options.environment, registry);
  let role: RoleBinding | null = null;
  let enabled = false;
  let disposed = false;
  let caps = A7_LIMITS.launch;
  const currentRole = () => enabled && !disposed ? role : null;
  const currentProbe = (binding: RoleBinding, scope: ProbeScope): boolean => !!currentRole() && role !== null
    && sameRoleBinding(role, binding) && scope.app === 'practice' && !!liveSession(scope.sessionId);
  const logScope = (sessionId: string) =>
    ({ kind: 'session', app: 'practice', launchId: owner, sessionId, lifetimeId: sessionId }) as const;
  const classifierSendListeners = new Map<string, () => void>();
  const state = createDispatchState({
    receipts, registry, authority, activity, now,
    listeners: options.listeners,
    beforePhysicalSend: (_attemptId, binding, handle) => {
      if (binding?.kind !== 'single' || binding.feature !== 'practice_mistake_classifier' || !handle) return;
      classifierSendListeners.get(handle)?.();
    },
    live: {
      current: binding => binding.kind === 'probe' ? currentProbe(binding.role, binding.scope) : !!coach.liveRequest(binding),
      rebuild: binding => binding.kind === 'probe' ? getProbeRequest(binding)?.bytes ?? null : coach.liveRequest(binding)?.bytes ?? null,
      turn: binding => binding.kind === 'probe' ? getProbeRequest(binding)?.turn ?? null : coach.liveRequest(binding)?.turn ?? null,
      deadline: () => Number.MAX_SAFE_INTEGER,
      disabled: () => !currentRole(),
    },
    logContext: binding => ({ scope: logScope(binding.scope.app === 'practice' ? binding.scope.sessionId : owner), engagementHandle: null }),
  });
  const classifierFlagOn = (): boolean => isPracticeMistakeClassifierEnabled(options.environment);
  const probes = createProbeController(state, receipts, { current: currentProbe, currentAck: authority.currentAck });
  const coach = createPracticeCoachHost({
    ...options, authority, registry, activity, preferences, receipts, probes, state, currentRole,
    observeClassifierPhysicalSend: (handle, onSend) => {
      classifierSendListeners.set(handle, onSend);
      return () => {
        if (classifierSendListeners.get(handle) === onSend) classifierSendListeners.delete(handle);
      };
    },
  });

  function install(destination: Destination, nextEnabled: boolean, nextCaps: typeof caps): void {
    if (!role || (enabled && !nextEnabled) || !sameRoleBinding(role, { ...role, destination })) {
      const old = role;
      if (old) registry.revokeRole(old);
      role = Object.freeze({ role: 'generator', destination, generation: old ? old.generation + 1 : 0 });
    }
    setSpendCaps(ledger, nextCaps);
    caps = nextCaps;
    enabled = nextEnabled;
  }

  function safeMetadata(destination: Destination): boolean {
    const inspected = [destination.canonicalBaseUrl, destination.requestedModel, destination.versionLabel ?? ''];
    return scanPatterns(inspected.map((text, i) => ({ scope: 'practice-settings', origin: String(i), text })), [], registry).action === 'allow';
  }

  const initial = preferences.loadPreferences('practice').then(saved => {
    if (disposed || !saved) return;
    const parsed = roleSchema.safeParse(saved.generator);
    if (!parsed.success) return;
    const destination = canonicalDestination({ ...parsed.data, role: 'generator' });
    if (safeMetadata(destination)) install(destination, false, saved.caps);
  }).catch((): void => {});
  let settingQueue = initial;

  function settingsView(session: PracticeSession): ApiResponse {
    const classifierOn = classifierFlagOn();
    return okay({
      enabled, caps, generator: role, keyPresent: !!role && !!registry.authKey(role), destination: role ? requestTarget(role.destination).href : null,
      acknowledged: !!currentRole() && !!role && !!authority.currentAck(session.id, role),
      ...(classifierOn ? {
        classifierEnabled: true,
        classifierAcknowledged: !!currentRole() && !!role && !!authority.currentAck(session.id, role, 'practice_mistake_classifier'),
      } : {}),
    });
  }

  function settings(session: PracticeSession, body: unknown, signal: AbortSignal): Promise<ApiResponse> {
    const next = settingQueue.then(async () => {
      if (!canCoach(session) || signal.aborted || disposed || liveSession(session.id) !== session) return denied;
      if (z.strictObject({}).safeParse(body).success) return settingsView(session);
      const value = z.strictObject({
        enabled: z.boolean(), generator: roleSchema.optional(), caps: capsSchema.optional(), remember: z.boolean().optional(),
      }).safeParse(body);
      if (!value.success) return invalid;
      const input = value.data;
      if (scanSink({ sink: 'settings', direction: 'inbound', content: input }, registry).action !== 'allow') return denied;
      const destination = input.generator ? canonicalDestination({ ...input.generator, role: 'generator' }) : role?.destination;
      if (!destination) return input.enabled || input.caps !== undefined ? invalid : settingsView(session);
      if (!safeMetadata(destination)) return invalid;
      const chosenCaps = input.caps ?? caps;
      if (input.remember) await preferences.savePreferences('practice', { generator: preference(destination), caps: chosenCaps });
      if (disposed || signal.aborted || liveSession(session.id) !== session) return denied;
      install(destination, input.enabled, chosenCaps);
      return settingsView(session);
    });
    settingQueue = next.then((): void => {}, (): void => {});
    return next;
  }

  async function route(action: Action, session: PracticeSession, body: unknown, signal: AbortSignal): Promise<ApiResponse> {
    await initial;
    if (disposed || signal.aborted || liveSession(session.id) !== session || !canCoach(session)) return denied;
    if (action === 'settings') return settings(session, body, signal);
    const recipient = currentRole();
    if (!recipient) return denied;
    if (action === 'key') {
      const command = z.strictObject({ generation: z.number().int().nonnegative(), key: z.string().max(4096) }).safeParse(body);
      if (!command.success || command.data.generation !== recipient.generation) return denied;
      const replacement = submitKey({ binding: recipient, key: command.data.key }, recipient, registry);
      if (!replacement) return denied;
      role = replacement;
      return settingsView(session);
    }
    if (action === 'acknowledge') {
      const command = z.strictObject({ generation: z.number().int().nonnegative(), accepted: z.literal(true) }).safeParse(body);
      if (!command.success || command.data.generation !== recipient.generation) return noAck;
      authority.acknowledge(scopeOf(session), recipient);
      return settingsView(session);
    }
    if (action === 'classifier/acknowledge' || action === 'classifier/preview' || action === 'classifier/dispatch') {
      if (!classifierFlagOn()) return classifierDisabled;
      if (action === 'classifier/acknowledge') {
        const command = z.strictObject({
          generation: z.number().int().nonnegative(),
          accepted: z.literal(true),
          feature: z.literal('practice_mistake_classifier'),
        }).safeParse(body);
        if (!command.success || command.data.generation !== recipient.generation) return noAck;
        authority.acknowledge(scopeOf(session), recipient, 'practice_mistake_classifier');
        return settingsView(session);
      }
      const classifierAck = authority.currentAck(session.id, recipient, 'practice_mistake_classifier');
      if (!classifierAck) return noAck;
      if (action === 'classifier/preview') {
        const command = z.strictObject({ criterion: criterionBindingSchema.optional() }).safeParse(body);
        if (!command.success) return invalid;
        const result = coach.previewClassifier(session, classifierAck, command.data.criterion);
        return okay({ preview: result.preview, manifest: result.manifest });
      }
      const command = handleSchema.safeParse(body);
      return command.success ? coach.approveClassifier(session, command.data.handle, command.data.sha256, signal) : invalid;
    }
    const ack = authority.currentAck(session.id, recipient);
    if (!ack) return noAck;
    const scope = { app: 'practice', sessionId: session.id } as const;
    switch (action) {
      case 'probes/preview':
        if (!z.strictObject({}).safeParse(body).success) return invalid;
        return okay({ probes: probes.prepareProbes(recipient, scope) });
      case 'probes/dispatch': {
        const command = handleSchema.safeParse(body);
        if (!command.success) return invalid;
        const result = await probes.runApprovedProbe(command.data.handle, command.data.sha256, scope);
        if (signal.aborted || !currentProbe(recipient, scope) || authority.currentAck(session.id, recipient) !== ack || result.status === 'refused') return probeRefused;
        const alternate = result.status === 'unsupported_schema' ? probes.prepareAlternateSchemaProbe(recipient, result, scope) : null;
        return okay({ outcome: { status: result.status, probeKind: result.probeKind }, alternate });
      }
      case 'coach/preview': {
        const command = z.strictObject({ question: questionSchema, criterion: criterionBindingSchema.optional() }).safeParse(body);
        if (!command.success) return invalid;
        return okay({ preview: coach.previewCoach(session, command.data.question, ack, command.data.criterion) });
      }
      case 'coach/dispatch': {
        const command = handleSchema.safeParse(body);
        return command.success ? coach.approve(session, command.data.handle, command.data.sha256, signal) : invalid;
      }
      case 'keep':
      case 'dismiss': {
        const command = z.strictObject({ handle: z.uuid() }).safeParse(body);
        return command.success ? coach.retain(session, command.data.handle, action === 'keep') : invalid;
      }
    }
  }

  return {
    async handle(action: Action, session: PracticeSession, body: unknown, signal: AbortSignal): Promise<ApiResponse> {
      try {
        const response = await route(action, session, body, signal);
        return scanSink({ sink: 'browser_response', direction: 'outbound', content: response.body }, registry).action === 'allow'
          ? response : denied;
      } catch (error) {
        if (error instanceof Error) {
          if (error.message === 'probe_refused') return probeRefused;
          if (error.message === 'acknowledgement_required') return noAck;
          if (error.message === 'stale_preview') return stale;
          if (error.message === 'practice_ai_refused') return denied;
          if (error.message === 'mistake_classifier_disabled') return classifierDisabled;
          if (error.message === 'classifier_budget_exceeded') return classifierBudgetExceeded;
          if (error.message === 'classifier_unsupported_task' || error.message === 'no_failed_criteria') {
            let fallbackHint: string | undefined;
            try {
              const scenario = options.scenario(session);
              const task = findTask(scenario, session.state.progress.currentTaskId);
              if (task) fallbackHint = safeFallbackHint(task);
            } catch { /* fallback hint optional */ }
            return {
              status: 422,
              body: { ok: false, error: error.message, ...(fallbackHint ? { fallbackHint } : {}) },
            };
          }
          if (error.message === 'secret_detected' || error.message === 'solution_disclosure') {
            return { status: 403, body: { ok: false, error: error.message } };
          }
        }
        return invalid;
      }
    },
    adopted(session: PracticeSession): void { registry.registerLocal('session', session.id, session.id); },
    released(session: PracticeSession): void {
      authority.revokeConsent(scopeOf(session));
      coach.release(session);
      dropSessionLog(activity, logScope(session.id));
      registry.revokeLocal(session.id);
    },
    allowsBody(body: unknown, direction: 'inbound' | 'outbound', sessionId?: string): boolean {
      return scanSink({
        sink: direction === 'inbound' ? 'local_request' : 'browser_response', direction,
        app: 'practice', localOwner: sessionId, content: { body },
      }, registry).action === 'allow';
    },
    isEnabled(): boolean {
      return enabled && !disposed && role !== null;
    },
    dispose(): void {
      disposed = true;
      if (role) registry.revokeRole(role);
      registry.revokeLocal('practice');
      receipts.dispose();
    },
  };
}
