import { createHash } from 'node:crypto';
import { appendAttempt, markActivityUnavailable, type ActivityLog, type AttemptOutcome, type LogScope } from './activity';
import type { AuthorityStore } from './authority';
import { scanPatterns, scanSink, type SecretRegistry } from './credentials';
import { normalizeDecision, normalizeLabeledDecision, type DecisionBinding, type DecisionContract,
  type DecisionResult, type LabeledDecisionResult, type ServingIdentityMatch } from './decisionDistribution';
import type { Destination, RoleBinding } from './destination';
import { decodeReply, isJsonContentType } from './generator';
import type { ListenerOptions } from './listeners';
import { A7_LIMITS } from './limits';
import type { Claim, ClaimState, LiveDispatchInputs, ProbeKind, ReceiptBinding, ReceiptStore } from './receipts';
import { bindTransport, DirectError, sendDirect, type TestTransportHooks, type TransportAttempt, type WireResponse } from './transport';
import type { GatewayFailureCode, GatewayReply, MatchStatus, Turn, Usage } from './turn';

export type Capability = ProbeKind | 'mapping' | 'discovery' | 'verification' | 'qa' | 'link_ranking' | 'external_sensitivity_triage'
  | 'coach' | 'practice_mistake_classifier' | 'screening' | 'contradiction_screening';
export type SettledAttempt = Readonly<{
  attemptId: number;
  role: RoleBinding['role'];
  kind: Destination['kind'];
  endpoint: string;
  model: string;
  versionLabel: string | null;
  capability: Capability;
  receivedReply: boolean;
  matchStatus: MatchStatus | null;
  outcome: 'ok' | 'refused' | 'transient' | 'failed' | 'ambiguous';
  usage: Readonly<Usage> | null;
  bodyBytes: number;
  responseBytes: number;
  maxOutputTokens: number;
  elapsedMs: number;
  reservedTokens: number;
}>;

export type DispatchDeps = Readonly<{
  receipts: ReceiptStore;
  authority: AuthorityStore;
  activity: ActivityLog;
  registry: SecretRegistry;
  live: LiveDispatchInputs;
  now: () => number;
  logContext(binding: ReceiptBinding): { scope: LogScope; engagementHandle: string | null };
  listeners?: ListenerOptions;
  beforePhysicalSend?: (attemptId: number, binding?: ReceiptBinding, handle?: string) => void;
  observeSettlement?: (attempt: SettledAttempt) => void;
}>;

declare const dispatchBrand: unique symbol;
export type DispatchState = Readonly<{ [dispatchBrand]: true }>;

declare const decisionDispatchBrand: unique symbol;
export type DecisionDispatchState = DispatchState & Readonly<{ [decisionDispatchBrand]: true }>;

declare const labeledDecisionDispatchBrand: unique symbol;
export type LabeledDecisionDispatchState<L extends string> = DispatchState & Readonly<{ [labeledDecisionDispatchBrand]: L }>;

export type LabeledDecisionDispatchResult<L extends string> = LabeledDecisionResult<L>
  | { ok: false; reason: 'http_error'; matchStatus: MatchStatus; servingIdentityMatch: ServingIdentityMatch; usage: Usage | null }
  | { ok: false; reason: 'timeout' | 'transport_error' | 'late_reply' | 'receipt_refused'; matchStatus: null; servingIdentityMatch: null; usage: Usage | null };

export type DecisionDispatchResult = DecisionResult
  | { ok: false; reason: 'http_error'; matchStatus: MatchStatus; servingIdentityMatch: ServingIdentityMatch; usage: Usage | null }
  | { ok: false; reason: 'timeout' | 'transport_error' | 'late_reply' | 'receipt_refused'; matchStatus: null; servingIdentityMatch: null; usage: Usage | null };

type DecisionAttempt = Readonly<{
  contract: DecisionContract;
  expected: DecisionBinding;
  bodyDigest: string;
  labels?: readonly string[];
}>;

type DispatchOwner = {
  deps: DispatchDeps;
  claimState: ClaimState;
  hooks?: TestTransportHooks;
  decision?: DecisionAttempt;
  active: WeakMap<Claim, TransportAttempt>;
};
const states = new WeakMap<DispatchState, DispatchOwner>();

function createState(deps: DispatchDeps, hooks?: TestTransportHooks, decision?: DecisionAttempt): DispatchState {
  if (!deps.receipts.matchesContext(deps.authority, deps.now)) throw new Error('invalid_dispatch_context');
  const state = Object.freeze({}) as DispatchState;
  const active = new WeakMap<Claim, TransportAttempt>();
  const captured = Object.freeze({
    ...deps,
    live: Object.freeze({ ...deps.live }),
    listeners: deps.listeners && Object.freeze({ ...deps.listeners }),
  });
  states.set(state, { deps: captured, claimState: deps.receipts.createClaimState(captured.live), hooks, decision, active });
  bindTransport(state, claim => active.get(claim));
  return state;
}

export function createDispatchState(deps: DispatchDeps): DispatchState {
  return createState(deps);
}

export function createDispatchStateForTest(deps: DispatchDeps, hooks: TestTransportHooks): DispatchState {
  return createState(deps, Object.freeze({ ...hooks, ca: hooks.ca && Buffer.from(hooks.ca) }));
}

export function createDecisionDispatchState(state: DispatchState, contract: DecisionContract,
  expected: DecisionBinding, body: Buffer): DecisionDispatchState {
  const owner = states.get(state);
  if (!owner) throw new Error('invalid_dispatch_context');
  const decision: DecisionAttempt = Object.freeze({
    contract: Object.freeze({ ...contract, usage: contract.usage && Object.freeze({ ...contract.usage }) }),
    expected: Object.freeze({ ...expected }),
    bodyDigest: createHash('sha256').update(body).digest('hex'),
  });
  return createState(owner.deps, owner.hooks, decision) as DecisionDispatchState;
}

export function createLabeledDecisionDispatchState<L extends string>(
  state: DispatchState,
  contract: DecisionContract,
  expected: DecisionBinding,
  body: Buffer,
  labels: readonly L[],
): LabeledDecisionDispatchState<L> {
  const owner = states.get(state);
  if (!owner || labels.length < 2 || new Set(labels).size !== labels.length) throw new Error('invalid_dispatch_context');
  const decision: DecisionAttempt = Object.freeze({
    contract: Object.freeze({ ...contract, usage: contract.usage && Object.freeze({ ...contract.usage }) }),
    expected: Object.freeze({ ...expected }),
    bodyDigest: createHash('sha256').update(body).digest('hex'),
    labels: Object.freeze([...labels]),
  });
  return createState(owner.deps, owner.hooks, decision) as LabeledDecisionDispatchState<L>;
}

export function dispatchTime(state: DispatchState, receipts: ReceiptStore): number {
  const owner = states.get(state);
  return owner?.deps.receipts === receipts ? owner.deps.now() : NaN;
}

function failure(kind: 'refused' | 'failed', code: GatewayFailureCode, matchStatus: MatchStatus | null = null): GatewayReply {
  return { kind, code, matchStatus, usage: null };
}

function capabilityFor(binding: ReceiptBinding): Capability {
  return binding.kind === 'probe' ? binding.probeKind : binding.feature;
}

function decode(role: Readonly<RoleBinding>, turn: Turn, response: WireResponse, registry: SecretRegistry): GatewayReply {
  const { status, bytes, contentType } = response;
  if (status >= 300 && status < 400) return failure('failed', 'provider_error', 'unavailable');
  if (scanSink({ sink: 'provider_response', direction: 'inbound', role,
    content: { contentType, bytes } }, registry).action !== 'allow') {
    return failure('failed', 'invalid_reply', 'unavailable');
  }
  return decodeReply(role.destination, response, turn);
}

type DispatchReply = GatewayReply | LabeledDecisionDispatchResult<string>;

function noDecisionReply(reason: 'timeout' | 'transport_error' | 'late_reply' | 'receipt_refused'): LabeledDecisionDispatchResult<string> {
  return { ok: false, reason, matchStatus: null, servingIdentityMatch: null, usage: null };
}

function matchesDecisionClaim(claim: Claim, decision: DecisionAttempt): boolean {
  const { expected, contract, bodyDigest } = decision;
  const { destination, binding } = claim;
  const capability = capabilityFor(binding);
  if (claim.turn !== null || binding.role.role !== 'screener' || destination.kind !== contract.kind
    || destination.requestedModel !== expected.requestedModel || destination.versionLabel !== (expected.versionLabel ?? null)
    || binding.sha256 !== bodyDigest || binding.maxOutputTokens !== 0
    || (capability !== 'screening' && capability !== 'decision_choice' && capability !== 'contradiction_screening'
      && capability !== 'link_ranking')) return false;
  try {
    const { model, questions } = JSON.parse(claim.bytes.toString('utf8'));
    if (model !== expected.requestedModel) return false;
    return contract.framing === 'openai_decisions'
      ? Array.isArray(questions) && questions.length === 1 && questions[0]?.name === expected.pairId
      : !!questions && typeof questions === 'object' && !Array.isArray(questions)
        && Object.keys(questions).length === 1 && Object.hasOwn(questions, expected.pairId);
  } catch {
    return false;
  }
}

function decisionReply(claim: Claim, decision: DecisionAttempt, response: WireResponse, registry: SecretRegistry): LabeledDecisionDispatchResult<string> {
  const { status, bytes, contentType } = response;
  const httpError = status < 200 || status >= 300;
  const reason = httpError ? 'http_error' : 'invalid_answer';
  if ((status >= 300 && status < 400) || !isJsonContentType(contentType)
    || scanSink({ sink: 'provider_response', direction: 'inbound', role: claim.binding.role,
      content: { contentType, bytes } }, registry).action !== 'allow'
    // Link ranking also refuses unregistered credential shapes in its reply; other decision features keep their own checks.
    || (capabilityFor(claim.binding) === 'link_ranking'
      && scanPatterns([{ scope: decision.bodyDigest, origin: 'provider/decision', text: bytes.toString('utf8') }], [], registry).action !== 'allow')) {
    return { ok: false, reason, matchStatus: 'unavailable', servingIdentityMatch: 'missing', usage: null };
  }
  const decoded = decision.labels
    ? normalizeLabeledDecision(bytes, decision.contract, decision.expected, decision.labels)
    : normalizeDecision(bytes, decision.contract, decision.expected);
  return httpError
    ? { ok: false, reason: 'http_error', matchStatus: decoded.matchStatus, servingIdentityMatch: decoded.servingIdentityMatch, usage: decoded.usage }
    : decoded;
}

function report(deps: DispatchDeps, claim: Claim, context: ReturnType<DispatchDeps['logContext']>, attempt: SettledAttempt,
  started: number, reply: DispatchReply): void {
  const binding = claim.binding;
  const authorityId = 'consentId' in binding ? binding.consentId
    : 'acknowledgementId' in binding ? binding.acknowledgementId : null;
  const outcome: AttemptOutcome = attempt.outcome === 'ambiguous' ? 'ambiguous'
    : 'kind' in reply ? (reply.kind === 'ok' ? 'ok' : reply.code)
      : reply.ok === true ? 'ok' : reply.reason === 'http_error' ? 'provider_error' : 'invalid_reply';
  try {
    appendAttempt(deps.activity, context.scope, {
      time: new Date(started).toISOString(), feature: attempt.capability, role: attempt.role,
      engagementHandle: context.engagementHandle, authorityId, destination: claim.destination.canonicalBaseUrl,
      requestedModel: attempt.model, matchStatus: attempt.matchStatus, bodyDigest: binding.sha256,
      bodyBytes: attempt.bodyBytes, reservedTokens: attempt.reservedTokens, usage: attempt.usage,
      outcome, exceptionCount: 'exceptionCount' in binding ? binding.exceptionCount ?? 0 : 0,
    });
  } catch {
    markActivityUnavailable(deps.activity, context.scope);
  }
  if (!deps.observeSettlement) return;
  try {
    if (scanSink({ sink: 'evidence', direction: 'internal', content: attempt }, deps.registry).action === 'allow') {
      deps.observeSettlement(attempt);
      return;
    }
  } catch {
    // Preserve the settled result even if the observer failed.
  }
  markActivityUnavailable(deps.activity, context.scope);
}

export function dispatch<L extends string>(handle: string, state: LabeledDecisionDispatchState<L>, caller?: AbortSignal): Promise<LabeledDecisionDispatchResult<L>>;
export function dispatch(handle: string, state: DecisionDispatchState, caller?: AbortSignal): Promise<DecisionDispatchResult>;
export function dispatch(handle: string, state: DispatchState, caller?: AbortSignal): Promise<GatewayReply>;
export async function dispatch(handle: string, state: DispatchState, caller?: AbortSignal): Promise<DispatchReply> {
  const owner = states.get(state);
  if (!owner) return failure('refused', 'receipt_refused');
  const { deps, claimState, hooks, active, decision } = owner;
  if (caller?.aborted) return decision ? noDecisionReply('receipt_refused') : failure('refused', 'binding_revoked');
  const { receipts, registry, now } = deps;
  let claim: Claim;
  try {
    claim = receipts.claim(handle, claimState);
  } catch {
    return decision ? noDecisionReply('receipt_refused') : failure('refused', 'receipt_refused');
  }
  const { turn } = claim;
  const decodeCurrent = decision
    ? (matchesDecisionClaim(claim, decision) ? (response: WireResponse) => decisionReply(claim, decision, response, registry) : null)
    : (claim.binding.role.role === 'generator' && turn !== null
      && !(claim.binding.kind === 'single' && claim.binding.feature === 'external_sensitivity_triage'
        && claim.destination.destinationClass !== 'local')
      ? (response: WireResponse) => decode(claim.binding.role, turn, response, registry) : null);
  if (!decodeCurrent) {
    receipts.settle(claim, null, false);
    return decision ? noDecisionReply('receipt_refused') : failure('refused', 'provider_refused');
  }

  const timerAbort = new AbortController();
  const signals = caller ? [claim.signal, caller, timerAbort.signal] : [claim.signal, timerAbort.signal];
  const signal = AbortSignal.any(signals);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let endpoint: string | undefined;
  let context: ReturnType<DispatchDeps['logContext']> | undefined;
  let responseBytes = 0;
  let receivedReply = false;
  let started = 0;
  let reply: DispatchReply = decision ? noDecisionReply('transport_error') : failure('failed', 'transport_failed');
  try {
    started = now();
    const stop = Math.min(started + A7_LIMITS.request.wallTimeMs, claim.binding.expiresAt, deps.live.deadline());
    if (!Number.isFinite(stop)) throw new DirectError('binding_revoked');
    timer = setTimeout(() => { timerAbort.abort(); }, Math.max(0, stop - started));
    const current = (): boolean => !signal.aborted && now() < stop && receipts.isCurrent(claim, claimState);
    context = deps.logContext(claim.binding);
    active.set(claim, {
      registry, listeners: deps.listeners, hooks, current,
      onSend: target => {
        deps.beforePhysicalSend?.(claim.attemptId, claim.binding, handle);
        endpoint = target;
      },
      onRead: count => { responseBytes = count; },
    });
    const response = await sendDirect(claim, state, signal);
    if (!current()) throw new DirectError('binding_revoked');
    const result = decodeCurrent(response);
    if (!current()) throw new DirectError('binding_revoked');
    receivedReply = true;
    reply = result;
  } catch (error) {
    const revoked = claim.signal.aborted || caller?.aborted
      || (error instanceof DirectError && error.code === 'binding_revoked' && !timerAbort.signal.aborted);
    const refused = error instanceof DirectError && error.code === 'provider_refused';
    if (decision) {
      if (revoked) reply = noDecisionReply(endpoint === undefined ? 'receipt_refused' : 'late_reply');
      else if (timerAbort.signal.aborted) reply = noDecisionReply('timeout');
      else if (refused) reply = noDecisionReply('receipt_refused');
    } else if (revoked) {
      reply = failure('refused', 'binding_revoked');
    } else if (refused) {
      reply = failure('refused', 'provider_refused');
    }
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    active.delete(claim);
    // Token fields still describe the reply when request or option pricing applies.
    // Preserve the estimate if the registered operator can meter this model differently.
    const billing = decision?.contract.billing;
    const settledUsage = billing === 'request_or_option' || billing === 'variable' ? null : reply.usage;
    receipts.settle(claim, settledUsage, endpoint !== undefined);
  }

  if (endpoint !== undefined && context) {
    const usage = reply.usage && Object.freeze({ ...reply.usage });
    const elapsed = Math.max(0, now() - started);
    report(deps, claim, context, Object.freeze({
      attemptId: claim.attemptId, role: claim.binding.role.role, kind: claim.destination.kind, endpoint,
      model: claim.destination.requestedModel, versionLabel: claim.destination.versionLabel, capability: capabilityFor(claim.binding),
      receivedReply, matchStatus: receivedReply ? reply.matchStatus ?? 'unavailable' : null,
      outcome: !receivedReply ? 'ambiguous' : 'kind' in reply ? reply.kind : reply.ok ? 'ok' : 'failed', usage,
      bodyBytes: claim.bytes.length, responseBytes, maxOutputTokens: claim.binding.maxOutputTokens,
      elapsedMs: Number.isFinite(elapsed) ? Math.floor(elapsed) : A7_LIMITS.request.wallTimeMs,
      reservedTokens: claim.reservedTokens,
    }), started, reply);
  }
  return reply;
}
