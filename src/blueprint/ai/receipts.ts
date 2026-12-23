import { createHash, randomUUID } from 'node:crypto';
import {
  sameRoleBinding, snapshotPracticeBinding, snapshotRoleBinding,
  type AuthorityStore, type SessionBinding, type WorkbenchBinding, type WorkbenchFeature,
} from './authority';
import type { Destination, RoleBinding } from './destination';
import { serializeTurn } from './generator';
import {
  estimateAttempt, reserveAttempt, reserveManifest, settleAttempt, validateRequestLimits,
  type SpendCaps, type SpendLedger, type SpendReservation,
} from './spend';
import type { JsonObject, JsonValue, Turn, Usage } from './turn';

export type ProbeKind = 'tool_call' | 'structured_output' | 'decision_choice';
type ReceiptFields = Readonly<{
  role: Readonly<RoleBinding>;
  sha256: string;
  expiresAt: number;
  maxOutputTokens: number;
}>;
export type SingleCallReceipt = ReceiptFields & Readonly<
  | { kind: 'single'; feature: Exclude<WorkbenchFeature, 'discovery' | 'contradiction_screening'>; scope: WorkbenchBinding; consentId: string;
      exceptionCount?: number }
  | { kind: 'single'; feature: 'coach'; scope: Extract<SessionBinding, { app: 'practice' }>; acknowledgementId: string }
  | { kind: 'single'; feature: 'practice_mistake_classifier'; scope: Extract<SessionBinding, { app: 'practice' }>; acknowledgementId: string }
>;
export type RunTurnReceipt = ReceiptFields & Readonly<{
  kind: 'run';
  feature: 'discovery' | 'screening' | 'contradiction_screening';
  scope: WorkbenchBinding;
  consentId: string;
  runId: string;
  manifestDigest: string;
  ordinal: number;
  exceptionCount?: number;
}>;
export type ProbeReceipt = ReceiptFields & Readonly<
  | { kind: 'probe'; probeKind: ProbeKind; scope: Readonly<{ app: 'workbench'; launchId: string }> }
  | { kind: 'probe'; probeKind: Exclude<ProbeKind, 'decision_choice'>; scope: Readonly<{ app: 'practice'; sessionId: string }>;
      acknowledgementId: string }
>;
export type ReceiptBinding = SingleCallReceipt | RunTurnReceipt | ProbeReceipt;

export type PreviewHandle = Readonly<{ handle: string; body: string; sha256: string }>;
export type Claim = Readonly<{
  binding: Readonly<ReceiptBinding>;
  bytes: Buffer;
  turn: Turn | null;
  destination: Destination;
  attemptId: number;
  signal: AbortSignal;
  reservedTokens: number;
}>;

declare const claimStateBrand: unique symbol;
export type ClaimState = Readonly<{ [claimStateBrand]: true }>;
export type LiveDispatchInputs = Readonly<{
  current(binding: ReceiptBinding): boolean;
  rebuild(binding: ReceiptBinding): Buffer | null;
  turn(binding: ReceiptBinding): Turn | null;
  deadline(): number;
  disabled(): boolean;
}>;
export type ProviderBudget = Readonly<{ forRole(role: RoleBinding): SpendLedger }>;

export interface ReceiptStore {
  matchesContext(authority: AuthorityStore, now: () => number): boolean;
  mint(binding: ReceiptBinding, bytes: Buffer): PreviewHandle;
  discardPreview(handle: string): void;
  claim(handle: string, state: ClaimState): Claim;
  settle(claim: Claim, usage: Usage | null, couldHaveSent: boolean): void;
  isCurrent(claim: Claim, state: ClaimState): boolean;
  createClaimState(live: LiveDispatchInputs): ClaimState;
  admitRun(runId: string, caps: SpendCaps): boolean;
  releaseRun(runId: string): void;
  invalidateRole(old: RoleBinding): void;
  dispose(): void;
}

type Held = { binding: ReceiptBinding; bytes: Buffer; checking: boolean };
type Run = { ledger: SpendLedger; ordinals: Set<number> };
type Active = { state: ClaimState; cancel: AbortController; reservation: SpendReservation };

function refuse(): never {
  throw new Error('receipt_refused');
}

function digest(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function nonempty(value: string): boolean {
  return typeof value === 'string' && value.length > 0;
}

function counter(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function captureWorkbench(scope: WorkbenchBinding): WorkbenchBinding {
  const { app, sessionId, engagementId, epoch, replacementGeneration, revision } = scope;
  if (app !== 'workbench' || !nonempty(sessionId) || !nonempty(engagementId)
    || !counter(epoch) || !counter(replacementGeneration) || !counter(revision)) return refuse();
  return Object.freeze({ app, sessionId, engagementId, epoch, replacementGeneration, revision });
}

function captureBinding(binding: ReceiptBinding, bytes: Buffer): ReceiptBinding {
  const { kind, sha256, expiresAt, maxOutputTokens } = binding;
  if (!Buffer.isBuffer(bytes) || !bytes.length || !validateRequestLimits(bytes.length, maxOutputTokens, 0, 0)
    || !Number.isFinite(expiresAt) || sha256 !== digest(bytes)) return refuse();
  const role = snapshotRoleBinding(binding.role);
  if ((role.role === 'generator') !== (maxOutputTokens > 0)) return refuse();
  const common = { sha256, expiresAt, maxOutputTokens, role };

  switch (kind) {
    case 'single': {
      const { feature } = binding;
      if (feature !== 'link_ranking' && role.role !== 'generator') return refuse();
      if (binding.feature === 'coach' || binding.feature === 'practice_mistake_classifier') {
        if (!nonempty(binding.acknowledgementId)) return refuse();
        return Object.freeze({ ...common, kind, feature: binding.feature, scope: snapshotPracticeBinding(binding.scope),
          acknowledgementId: binding.acknowledgementId });
      }
      if ((feature !== 'mapping' && feature !== 'verification' && feature !== 'qa' && feature !== 'link_ranking'
        && feature !== 'external_sensitivity_triage') || !nonempty(binding.consentId)) return refuse();
      if (feature === 'external_sensitivity_triage' && role.destination.destinationClass !== 'local') return refuse();
      const exceptionCount = binding.exceptionCount ?? 0;
      if (!Number.isSafeInteger(exceptionCount) || exceptionCount < 0) return refuse();
      return Object.freeze({ ...common, kind, feature, scope: captureWorkbench(binding.scope), consentId: binding.consentId,
        ...(exceptionCount ? { exceptionCount } : {}) });
    }
    case 'run': {
      const { feature, scope, consentId, runId, manifestDigest, ordinal } = binding;
      const exceptionCount = binding.exceptionCount ?? 0;
      if ((feature !== 'discovery' && feature !== 'screening' && feature !== 'contradiction_screening')
        || (role.role === 'screener' && feature !== 'screening' && feature !== 'contradiction_screening')
        || !nonempty(consentId) || !nonempty(runId) || !/^[a-f0-9]{64}$/.test(manifestDigest) || !counter(ordinal)
        || !Number.isSafeInteger(exceptionCount) || exceptionCount < 0) return refuse();
      return Object.freeze({
        ...common, kind, feature, scope: captureWorkbench(scope), consentId, runId, manifestDigest, ordinal,
        ...(exceptionCount ? { exceptionCount } : {}),
      });
    }
    case 'probe': {
      const { probeKind, scope } = binding;
      if ((probeKind !== 'tool_call' && probeKind !== 'structured_output' && probeKind !== 'decision_choice')
        || (probeKind === 'decision_choice') !== (role.role === 'screener')) return refuse();
      if (scope.app === 'workbench' && nonempty(scope.launchId)) {
        return Object.freeze({ ...common, kind, probeKind, scope: Object.freeze({ app: 'workbench', launchId: scope.launchId }) });
      }
      if (scope.app === 'practice' && nonempty(scope.sessionId) && probeKind !== 'decision_choice'
        && 'acknowledgementId' in binding && nonempty(binding.acknowledgementId)) {
        const practice = Object.freeze({ app: 'practice', sessionId: scope.sessionId });
        return Object.freeze({ ...common, kind, probeKind, scope: practice, acknowledgementId: binding.acknowledgementId });
      }
      return refuse();
    }
    default: return refuse();
  }
}

function freezeJson(value: JsonValue): void {
  if (value === null || typeof value !== 'object') return;
  for (const child of Object.values(value)) freezeJson(child);
  Object.freeze(value);
}

function copySchema(schema: JsonObject): JsonObject {
  const copy = structuredClone(schema);
  freezeJson(copy);
  return copy;
}

function captureTurn(turn: Turn): Turn {
  const { system, maxOutputTokens } = turn;
  const messages = turn.messages.map(({ role, blocks }) => Object.freeze({
    role,
    blocks: Object.freeze(blocks.map(({ id, text }) => Object.freeze({ id, text, untrusted: true as const }))),
  }));
  const tools = turn.tools?.map(({ name, description, inputSchema, validateArguments }) => Object.freeze({
    name, description, inputSchema: copySchema(inputSchema), validateArguments,
  }));
  const response = turn.responseSchema;
  return Object.freeze({
    system, maxOutputTokens, messages: Object.freeze(messages),
    ...(tools === undefined ? {} : { tools: Object.freeze(tools) }),
    ...(response === undefined ? {} : { responseSchema: Object.freeze({
      name: response.name, schema: copySchema(response.schema), validate: response.validate,
    }) }),
  });
}

function matchesTurn(binding: ReceiptBinding, turn: Turn, body: Buffer): boolean {
  const destination = binding.role.destination;
  if (serializeTurn(destination, turn, 'json_schema').equals(body)) return true;
  return turn.responseSchema !== undefined
    && (destination.kind === 'openai' || destination.kind === 'openai_compatible')
    && serializeTurn(destination, turn, 'json_object').equals(body);
}

function scopeMatches(binding: ReceiptBinding, revoked: SessionBinding): boolean {
  const scope = binding.scope;
  if (scope.app !== revoked.app || !('sessionId' in scope) || scope.sessionId !== revoked.sessionId) return false;
  if (revoked.app === 'practice') return true;
  return scope.app === 'workbench' && 'engagementId' in scope && scope.engagementId === revoked.engagementId
    && scope.epoch === revoked.epoch && scope.replacementGeneration === revoked.replacementGeneration;
}

export function createReceiptStore(
  now: () => number, launch: SpendLedger, authority: AuthorityStore, providerBudget?: ProviderBudget,
  featureLedgers?: Partial<Record<WorkbenchFeature, SpendLedger>>,
): ReceiptStore {
  const previews = new Map<string, Held>();
  const states = new WeakMap<ClaimState, LiveDispatchInputs>();
  const active = new Map<Claim, Active>();
  const runs = new Map<string, Run | null>();
  let disposed = false;
  let nextAttempt = 1;

  function invalidate(matches: (binding: ReceiptBinding) => boolean): void {
    for (const [handle, { binding }] of previews) {
      if (matches(binding)) previews.delete(handle);
    }
    for (const [claim, attempt] of [...active]) {
      if (matches(claim.binding)) attempt.cancel.abort();
    }
  }

  const unsubscribe = authority.subscribe(scope => invalidate(binding => scopeMatches(binding, scope)));

  function authorize(binding: ReceiptBinding): boolean {
    if ('acknowledgementId' in binding) {
      const feature = binding.kind === 'single' ? binding.feature : 'coach';
      return authority.currentAck(binding.scope.sessionId, binding.role, feature)?.id === binding.acknowledgementId;
    }
    if (binding.kind === 'probe') return true;
    const consent = authority.requireConsent(binding.consentId, binding.role, binding.scope);
    const feature = binding.kind === 'run'
      ? (binding.feature === 'contradiction_screening' ? 'contradiction_screening' : 'discovery')
      : binding.feature;
    if (binding.kind === 'single' && binding.feature === 'external_sensitivity_triage') {
      const recipient = consent.recipients.find(candidate => sameRoleBinding(candidate.binding, binding.role));
      if (binding.role.destination.destinationClass !== 'local' || recipient?.nonForwardingConfirmed !== true) return false;
    }
    return consent.features.some(grant => grant.feature === feature && grant.roles.includes(binding.role.role));
  }

  function current(binding: ReceiptBinding, live: LiveDispatchInputs): boolean {
    const time = now();
    const deadline = live.deadline();
    return !disposed && !live.disabled() && Number.isFinite(time) && time < binding.expiresAt && time < deadline
      && live.current(binding) && authorize(binding);
  }

  return Object.freeze<ReceiptStore>({
    matchesContext(candidateAuthority, candidateNow) {
      return authority === candidateAuthority && now === candidateNow;
    },
    mint(binding, bytes) {
      try {
        if (disposed) return refuse();
        const captured = captureBinding(binding, bytes);
        const snapshot = Buffer.from(bytes);
        const body = snapshot.toString('utf8');
        if (!Buffer.from(body, 'utf8').equals(snapshot) || digest(snapshot) !== captured.sha256) return refuse();
        const handle = randomUUID();
        previews.set(handle, { binding: captured, bytes: snapshot, checking: false });
        return Object.freeze({ handle, body, sha256: captured.sha256 });
      } catch {
        return refuse();
      }
    },
    discardPreview(handle) { previews.delete(handle); },
    createClaimState(live) {
      const state = Object.freeze({}) as ClaimState;
      states.set(state, Object.freeze({ ...live }));
      return state;
    },
    claim(handle, state) {
      const live = states.get(state);
      const held = previews.get(handle);
      if (!live || !held || held.checking || disposed) return refuse();
      held.checking = true;
      try {
        const { binding, bytes } = held;
        if (!current(binding, live)) return refuse();
        const run = binding.kind === 'run' ? runs.get(binding.runId) : undefined;
        if (binding.kind === 'run') {
          if (!run || run.ordinals.has(binding.ordinal)) return refuse();
        } else {
          const rebuilt = live.rebuild(binding);
          if (!Buffer.isBuffer(rebuilt) || rebuilt.length !== bytes.length || digest(rebuilt) !== binding.sha256) return refuse();
        }
        const inputTurn = binding.role.role === 'generator' ? live.turn(binding) : null;
        if (binding.role.role === 'generator' && inputTurn?.maxOutputTokens !== binding.maxOutputTokens) return refuse();
        const turn = inputTurn ? captureTurn(inputTurn) : null;
        if (turn && !matchesTurn(binding, turn, bytes)) return refuse();
        const provider = providerBudget?.forRole(binding.role);
        if (providerBudget && !provider) return refuse();
        const reservedTokens = estimateAttempt(bytes.length, binding.maxOutputTokens, binding.role);
        if (!current(binding, live) || previews.get(handle) !== held || !Number.isSafeInteger(nextAttempt)
          || (binding.kind === 'run' && (runs.get(binding.runId) !== run || run?.ordinals.has(binding.ordinal)))) return refuse();

        const ledgers: SpendLedger[] = [launch];
        if (run) ledgers.push(run.ledger);
        if (binding.kind === 'single' && binding.scope.app === 'workbench'
          && binding.feature !== 'coach' && binding.feature !== 'practice_mistake_classifier') {
          const featureLedger = featureLedgers?.[binding.feature];
          if (featureLedger) ledgers.push(featureLedger);
        }
        const reservation = reserveAttempt(ledgers, bytes.length, reservedTokens, provider);
        if (!reservation) {
          previews.delete(handle);
          return refuse();
        }
        previews.delete(handle);
        if (binding.kind === 'run') run?.ordinals.add(binding.ordinal);
        const cancel = new AbortController();
        const claim = Object.freeze({
          binding, get bytes(): Buffer { return Buffer.from(bytes); }, turn, destination: binding.role.destination,
          attemptId: nextAttempt++, signal: cancel.signal, reservedTokens,
        });
        active.set(claim, { state, cancel, reservation });
        return claim;
      } catch {
        return refuse();
      } finally {
        held.checking = false;
      }
    },
    isCurrent(claim, state) {
      const entry = active.get(claim);
      const live = states.get(state);
      if (!entry || entry.state !== state || !live || claim.signal.aborted) return false;
      try {
        return current(claim.binding, live) && active.has(claim) && !claim.signal.aborted;
      } catch {
        return false;
      }
    },
    settle(claim, usage, couldHaveSent) {
      const attempt = active.get(claim);
      if (!attempt) return;
      active.delete(claim);
      settleAttempt(attempt.reservation, usage, couldHaveSent);
    },
    admitRun(runId, caps) {
      if (disposed || !nonempty(runId) || runs.has(runId)) return false;
      const ledger = reserveManifest(launch, caps);
      if (!ledger) return false;
      runs.set(runId, { ledger, ordinals: new Set() });
      return true;
    },
    releaseRun(runId) {
      if (disposed || !nonempty(runId)) return;
      runs.set(runId, null);
      invalidate(binding => binding.kind === 'run' && binding.runId === runId);
    },
    invalidateRole(old) {
      invalidate(binding => sameRoleBinding(binding.role, old));
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribe();
      previews.clear();
      runs.clear();
      for (const { cancel } of [...active.values()]) cancel.abort();
    },
  });
}
