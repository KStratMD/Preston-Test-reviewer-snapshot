import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { LIVE_BILLING, REPLAY_BILLING, RunBudget, UsageLedger, type BudgetCounts, type LiveRunLimits, type RunBilling, type UsageSummary } from './budget';
import { CanonicalJsonError, canonicalCopy, contentDigest } from './canonical';
import { DISCOVERY_LIMITS } from './limits';
import {
  ATTEMPT_FAILURE_CODES,
  DISCOVERY_TOOL_NAMES,
  PairIdSchema,
  RunIdSchema,
  TraceLog,
  type AttemptFailureCode,
  type BudgetResource,
  type DiscoveryToolName,
  type RunStatus,
  type TerminalReason,
  type TraceEvent,
  type TraceEventInput,
} from './trace';
import type { DeepReadonly } from './limits';

export type { AttemptFailureCode, DiscoveryToolName, RunStatus, TerminalReason } from './trace';

/**
 * The run owner (specification sections 3 and 7): one per run, host-side only.
 * It owns the state machine, the run deadline, reserve-before-dispatch budget
 * counters, concurrency, the generation fence and the bounded trace.
 *
 * Every dispatch is fenced by the run generation. When the run leaves a
 * nonterminal state the owner aborts in-flight work and settles each pending
 * dispatch as `fenced` at once, whether or not the adapter honors its abort
 * signal; a result that arrives afterwards is discarded and counted, never
 * returned, traced or published.
 */

/** Monotonic milliseconds and a cancellable one-shot timer. Injected so tests are deterministic. */
export interface DiscoveryClock {
  now(): number;
  schedule(delayMs: number, callback: () => void): () => void;
}

/**
 * Timers stay referenced: while a run is active its deadline (and any call
 * timeout) keeps the process alive, so a pending adapter cannot let an offline
 * CLI exit without a terminal status. Ending the run cancels them.
 */
export const systemClock: DiscoveryClock = {
  now: () => performance.now(),
  schedule(delayMs, callback) {
    const timer = setTimeout(callback, delayMs);
    return () => clearTimeout(timer);
  },
};

export interface RunIdSource {
  nextRun(): { runId: string; generation: number };
}

let processGeneration = 0;
export const randomRunIds: RunIdSource = {
  nextRun() {
    processGeneration += 1;
    return { runId: `run-${randomUUID()}`, generation: processGeneration };
  },
};

export type RunStateErrorCode =
  | 'illegal_transition'
  | 'dispatch_in_flight'
  | 'invalid_run_identity'
  | 'invalid_packet_digest'
  | 'invalid_dispatch_request'
  | 'invalid_pair_ids'
  | 'invalid_grant'
  | 'not_running'
  | 'invalid_reason'
  | 'invalid_wall_time';

export class RunStateError extends Error {
  constructor(readonly code: RunStateErrorCode) {
    super(`discovery run: ${code}`);
    this.name = 'RunStateError';
  }
}

const TRANSITIONS: Readonly<Record<RunStatus, readonly RunStatus[]>> = Object.freeze({
  preparing: ['running', 'cancelled', 'expired', 'failed'],
  running: ['awaiting_user', 'ready', 'cancelled', 'expired', 'failed'],
  awaiting_user: ['running', 'cancelled', 'expired', 'failed'],
  ready: [],
  cancelled: [],
  expired: [],
  failed: [],
});

const TERMINAL_STATUSES: ReadonlySet<RunStatus> = new Set<RunStatus>(['ready', 'cancelled', 'expired', 'failed']);

export type FailureReason = Exclude<TerminalReason, 'bundle_ready' | 'cancelled' | 'deadline'>;
const FAILURE_REASONS: ReadonlySet<string> = new Set<FailureReason>([
  'no_progress', 'trace_limit', 'budget_exhausted', 'provider_failure', 'invalid_output', 'prerequisite_failed',
]);

const MAX_ATTEMPTS = 1 + DISCOVERY_LIMITS.retry.maxAdditionalAttempts;
const CALL_MS: Readonly<Record<BudgetResource, number | null>> = Object.freeze({
  model_turn: DISCOVERY_LIMITS.run.llmCallMs,
  screen: DISCOVERY_LIMITS.run.screenCallMs,
  tool_call: null,
});
/** LLM turns are serial and screens run two at a time; tool calls are bounded by count and the run deadline. */
const CONCURRENCY: Readonly<Record<BudgetResource, number>> = Object.freeze({
  model_turn: 1,
  screen: DISCOVERY_LIMITS.screening.concurrency,
  tool_call: Number.POSITIVE_INFINITY,
});
const FAILURE_CODES: ReadonlySet<string> = new Set(ATTEMPT_FAILURE_CODES);
const TOOL_NAMES: ReadonlySet<string> = new Set(DISCOVERY_TOOL_NAMES);
const SHA256 = /^[0-9a-f]{64}$/;
const BATCH_ID = /^batch-[0-9]{3}$/;

/** What an adapter reports for one attempt. `usage` is provider-reported and optional. */
export type AttemptResult<T> =
  | { kind: 'ok'; value: T; usage?: unknown }
  | { kind: 'transient_failure'; usage?: unknown }
  | { kind: 'failure'; code: Exclude<AttemptFailureCode, 'transient'>; usage?: unknown };

export interface AttemptContext {
  signal: AbortSignal;
  attempt: number;
}

export type AttemptOperation<T> = (context: AttemptContext) => Promise<AttemptResult<T>>;

export type DispatchOutcome<T> =
  | { status: 'ok'; value: T; outputSha256: string; attempts: number }
  | { status: 'failed'; code: AttemptFailureCode; attempts: number }
  | { status: 'denied'; reason: 'not_running' | 'budget_exhausted'; attempts: number }
  | { status: 'fenced'; attempts: number };

/** The run a prepared adapter call is bound to. */
export interface RunBinding {
  runId: string;
  packetSha256: string;
}

/**
 * An adapter's optional preparation of one logical request, made before the
 * owner dispatches it: the operation the owner will run for every attempt
 * (including its one transient retry), and a close that runs once after the
 * owner settles. A refusal dispatches nothing.
 */
export type PreparedDispatch<T> =
  | { ok: true; attempt: AttemptOperation<T>; close(): Promise<void> }
  | { ok: false; code: 'spend_denied' | 'policy' | 'unsupported_input' };

export type PreparedDispatchOutcome<T> =
  | DispatchOutcome<T>
  | { status: 'unprepared'; reason: 'spend_denied' | 'refused' }
  | { status: 'close_failed' };

/**
 * Run one owner dispatch between an adapter's optional prepare and close.
 * Without `prepare` this is exactly `dispatch(unprepared)`. A preparation
 * that refuses or throws dispatches nothing. Close runs once after the owner
 * settles, whatever the outcome; a close that throws discards the outcome, so
 * nothing it carried can be published. Whatever the adapter recorded (such
 * as a spend reservation) is left to the adapter and never undone here.
 */
export async function dispatchPrepared<T>(
  prepare: (() => Promise<PreparedDispatch<T>>) | undefined,
  unprepared: AttemptOperation<T>,
  dispatch: (operation: AttemptOperation<T>) => Promise<DispatchOutcome<T>>,
): Promise<PreparedDispatchOutcome<T>> {
  if (prepare === undefined) return dispatch(unprepared);
  let prepared: PreparedDispatch<T>;
  try {
    prepared = await prepare();
  } catch {
    return { status: 'unprepared', reason: 'refused' };
  }
  if (typeof prepared !== 'object' || prepared === null || prepared.ok !== true) {
    const code = (prepared as { code?: unknown } | null)?.code;
    return { status: 'unprepared', reason: code === 'spend_denied' ? 'spend_denied' : 'refused' };
  }
  return dispatchWithPrepared(prepared, dispatch);
}

/**
 * The dispatch-and-close half of `dispatchPrepared`, for a call prepared
 * earlier (a screen batch, prepared before any batch is sent). Close runs once
 * after the owner settles; a close that throws discards the outcome.
 */
export async function dispatchWithPrepared<T>(
  prepared: Extract<PreparedDispatch<T>, { ok: true }>,
  dispatch: (operation: AttemptOperation<T>) => Promise<DispatchOutcome<T>>,
): Promise<DispatchOutcome<T> | { status: 'close_failed' }> {
  let outcome: DispatchOutcome<T>;
  try {
    outcome = await dispatch(prepared.attempt);
  } catch (error) {
    await Promise.resolve().then(() => prepared.close()).catch((): void => undefined);
    throw error;
  }
  try {
    await prepared.close();
  } catch {
    return { status: 'close_failed' };
  }
  return outcome;
}

export interface DispatchRequest {
  resource: 'model_turn' | 'tool_call';
  toolName: DiscoveryToolName | null;
  /** Canonical JSON arguments; only their digest is traced. */
  input: unknown;
}

declare const toolGrantBrand: unique symbol;
export type ToolCallGrant = { readonly [toolGrantBrand]: true };

declare const screenGrantBrand: unique symbol;
/** One prepaid screen slot for one pair, usable once, only on the run that granted it. */
export interface ScreenGrant {
  readonly pairId: string;
  readonly [screenGrantBrand]: true;
}

export interface ScreenReservation {
  granted: ScreenGrant[];
  unscreened: { pairId: string; reason: 'screen_budget_exhausted' }[];
}

export interface RunSnapshot {
  runId: string;
  generation: number;
  packetSha256: string;
  status: RunStatus;
  reason: TerminalReason | null;
  elapsedMs: number;
  remainingMs: number;
  budget: { used: BudgetCounts; remaining: BudgetCounts };
  usage: UsageSummary;
  billing: RunBilling;
  inFlight: number;
  lateResultsDiscarded: number;
}

type Settlement<T> =
  | { kind: 'ok'; value: T; outputSha256: string }
  | { kind: 'transient_failure' }
  | { kind: 'failure'; code: AttemptFailureCode }
  | { kind: 'fenced' };

interface Trail {
  resource: BudgetResource;
  toolName: DiscoveryToolName | null;
  requestSeq: number;
  pairId: string | null;
  inputSha256: string;
  /** Present only on a screen batch; traced on its dispatch, settle and denied events. */
  batch?: { batchId: string; pairIds: string[]; bodySha256: string };
  /** Slots a retry reserves, all or nothing: the batch size, else one. */
  slots?: number;
}

export interface CreateRunOptions {
  clock: DiscoveryClock;
  ids: RunIdSource;
  packetSha256: string;
  liveLimits?: LiveRunLimits;
  /**
   * Shorten an explicitly approved live wall time, or set the existing
   * replay or synthetic-run deadline within the D5 wall-time range.
   */
  wallTimeMs?: number;
}

export class DiscoveryRunOwner {
  readonly runId: string;
  readonly generation: number;
  readonly packetSha256: string;
  readonly liveLimits: LiveRunLimits | undefined;

  private status: RunStatus = 'preparing';
  private reason: TerminalReason | null = null;
  private readonly startedAt: number;
  private readonly deadlineAt: number;
  private readonly cancelDeadline: () => void;
  private readonly controller = new AbortController();
  private readonly budget: RunBudget;
  private readonly usage = new UsageLedger();
  private readonly log = new TraceLog();
  private readonly terminalListeners = new Set<() => void>();
  private readonly active: Record<BudgetResource, number> = { model_turn: 0, tool_call: 0, screen: 0 };
  private readonly waiting: Record<BudgetResource, (() => void)[]> = { model_turn: [], tool_call: [], screen: [] };
  private readonly grants = new WeakMap<object, string>();
  private readonly toolGrants = new WeakSet<ToolCallGrant>();
  private readonly requestedPairs = new Set<string>();
  private readonly stepDigests = new Map<string, number>();
  private requestSeq = 0;
  private inFlight = 0;
  private lateResults = 0;

  private constructor(private readonly clock: DiscoveryClock, ids: RunIdSource, packetSha256: string, wallTimeMs: number, liveLimits?: LiveRunLimits) {
    this.liveLimits = liveLimits === undefined ? undefined : Object.freeze({ ...liveLimits });
    this.budget = new RunBudget(this.liveLimits);
    const identity = ids.nextRun();
    if (!RunIdSchema.safeParse(identity.runId).success
      || !Number.isSafeInteger(identity.generation) || identity.generation < 1) {
      throw new RunStateError('invalid_run_identity');
    }
    this.runId = identity.runId;
    this.generation = identity.generation;
    this.packetSha256 = packetSha256;
    this.startedAt = clock.now();
    this.deadlineAt = this.startedAt + wallTimeMs;
    this.cancelDeadline = clock.schedule(wallTimeMs, () => this.checkDeadline());
    this.log.append(this.stateEvent());
  }

  /** A new run in `preparing`, with a new ID, generation and deadline. */
  static create(options: CreateRunOptions): DiscoveryRunOwner {
    if (typeof options.packetSha256 !== 'string' || !SHA256.test(options.packetSha256)) throw new RunStateError('invalid_packet_digest');
    // Only an absent option takes the default; null and every other non-integer are refused.
    const limits = options.liveLimits;
    const wallTime = options.wallTimeMs === undefined ? limits?.wallTimeMs ?? DISCOVERY_LIMITS.run.wallTimeMs : options.wallTimeMs;
    if (limits === undefined ? !isWallTime(wallTime) : !limits || !isPositiveCount(wallTime) || wallTime > limits.wallTimeMs
      || ![limits.wallTimeMs, limits.modelTurnMs, limits.modelTurns, limits.toolCalls, limits.screeningCalls].every(isPositiveCount)) {
      throw new RunStateError('invalid_wall_time');
    }
    return new DiscoveryRunOwner(options.clock, options.ids, options.packetSha256, wallTime, limits);
  }

  /** Aborted when the run reaches a terminal state. */
  get signal(): AbortSignal {
    return this.controller.signal;
  }

  /** True only for this run's generation while it is nonterminal. */
  isActive(generation: number): boolean {
    this.checkDeadline();
    return generation === this.generation && !TERMINAL_STATUSES.has(this.status);
  }

  begin(): RunStatus {
    return this.transition('preparing', 'running');
  }

  /** Pause for a person. The original deadline keeps running; nothing may be in flight. */
  awaitUser(): RunStatus {
    return this.transition('running', 'awaiting_user', true);
  }

  /** The bounded host action that resumes a paused run before its deadline. */
  resume(): RunStatus {
    return this.transition('awaiting_user', 'running');
  }

  /** A validated review bundle exists. This is not approval of any requirement. */
  markReady(): RunStatus {
    this.checkDeadline();
    if (this.status !== 'running') throw new RunStateError('illegal_transition');
    if (this.inFlight > 0) throw new RunStateError('dispatch_in_flight');
    this.terminate('ready', 'bundle_ready');
    return this.status;
  }

  /** Idempotent stop. Returns false when the run had already ended. */
  cancel(): boolean {
    this.checkDeadline();
    if (TERMINAL_STATUSES.has(this.status)) return false;
    this.terminate('cancelled', 'cancelled');
    return true;
  }

  fail(reason: FailureReason): boolean {
    if (!FAILURE_REASONS.has(reason)) throw new RunStateError('invalid_reason');
    this.checkDeadline();
    if (TERMINAL_STATUSES.has(this.status)) return false;
    this.terminate('failed', reason);
    return true;
  }

  remainingMs(): number {
    this.checkDeadline();
    return TERMINAL_STATUSES.has(this.status) && this.reason === 'deadline'
      ? 0
      : Math.max(0, Math.round(this.deadlineAt - this.clock.now()));
  }

  snapshot(): RunSnapshot {
    this.checkDeadline();
    return {
      runId: this.runId,
      generation: this.generation,
      packetSha256: this.packetSha256,
      status: this.status,
      reason: this.reason,
      elapsedMs: this.elapsed(),
      remainingMs: this.remainingMs(),
      budget: { used: this.budget.used(), remaining: this.budget.remaining() },
      usage: this.usage.summary(),
      billing: this.liveLimits === undefined ? REPLAY_BILLING : LIVE_BILLING,
      inFlight: this.inFlight,
      lateResultsDiscarded: this.lateResults,
    };
  }

  trace(): { events: readonly DeepReadonly<TraceEvent>[]; closed: boolean; bytes: number; serialize(): string } {
    const log = this.log;
    return { events: log.events, closed: log.closed, bytes: log.bytes, serialize: () => log.serialize() };
  }

  /**
   * Record one action + argument + observed-state step. The second identical
   * digest in a run stops it with `no_progress`.
   */
  noteStep(step: unknown): 'continue' | 'no_progress' | 'not_running' {
    this.checkDeadline();
    if (this.status !== 'running') return 'not_running';
    const digest = contentDigest(step);
    const limits = this.liveLimits;
    const maxSteps = limits === undefined
      ? DISCOVERY_LIMITS.run.maxModelTurns + DISCOVERY_LIMITS.run.maxToolCalls + DISCOVERY_LIMITS.screening.maxPairsPerRun
      : limits.modelTurns + limits.toolCalls + limits.screeningCalls;
    if (!this.stepDigests.has(digest) && this.stepDigests.size >= maxSteps) {
      this.terminate('failed', 'budget_exhausted');
      return 'not_running';
    }
    const seen = (this.stepDigests.get(digest) ?? 0) + 1;
    this.stepDigests.set(digest, seen);
    if (seen < DISCOVERY_LIMITS.noProgress.maxIdenticalDigests) return 'continue';
    this.terminate('failed', 'no_progress');
    return 'no_progress';
  }

  /**
   * Reserve one screen slot per pair, in the given order, independently of
   * the tool-call slot of the request that asks for them. Pairs beyond the
   * remaining budget are returned as explicitly unscreened. A pair is granted
   * at most once per run (section 3: one request per pair); a batch naming a
   * pair granted earlier is rejected whole, before anything is charged. Only
   * the explicit transient retry inside `dispatchScreen` or
   * `dispatchScreenBatch` takes more slots.
   */
  reserveScreens(pairIds: readonly string[]): ScreenReservation {
    this.checkDeadline();
    if (!Array.isArray(pairIds) || pairIds.length < 1 || pairIds.length > DISCOVERY_LIMITS.screening.maxPairsPerRun
      || pairIds.some(id => !PairIdSchema.safeParse(id).success) || new Set(pairIds).size !== pairIds.length
      || pairIds.some(id => this.requestedPairs.has(id))) {
      throw new RunStateError('invalid_pair_ids');
    }
    if (this.status !== 'running') throw new RunStateError('not_running');
    const count = this.budget.reserveUpTo('screen', pairIds.length);
    const granted = pairIds.slice(0, count).map(pairId => {
      const grant = Object.freeze({ pairId }) as ScreenGrant;
      this.grants.set(grant, pairId);
      this.requestedPairs.add(pairId);
      return grant;
    });
    const unscreened = pairIds.slice(count).map(pairId => ({ pairId, reason: 'screen_budget_exhausted' as const }));
    return { granted, unscreened };
  }

  /** Dispatch a model turn or tool call: reserve a slot, then call the adapter, retrying one explicit transient failure. */
  async dispatch<T>(request: DispatchRequest, operation: AttemptOperation<T>): Promise<DispatchOutcome<T>> {
    const trail = this.requestTrail(request);
    return this.run(trail, operation, false);
  }

  /** Charge a live tool request before its name and arguments are parsed. */
  reserveLiveToolCall(): ToolCallGrant | null {
    this.checkDeadline();
    if (this.liveLimits === undefined || this.status !== 'running') return null;
    if (!this.budget.reserve('tool_call')) {
      this.fail('budget_exhausted');
      return null;
    }
    const grant = Object.freeze({}) as ToolCallGrant;
    this.toolGrants.add(grant);
    return grant;
  }

  async dispatchAdmittedTool<T>(grant: ToolCallGrant, request: DispatchRequest, operation: AttemptOperation<T>): Promise<DispatchOutcome<T>> {
    if (request.resource !== 'tool_call' || !this.toolGrants.delete(grant)) throw new RunStateError('invalid_grant');
    return this.run(this.requestTrail(request), operation, true);
  }

  /** Dispatch the first attempt of a granted pair on its prepaid slot; a retry reserves another screen slot. */
  async dispatchScreen<T>(grant: ScreenGrant, input: unknown, operation: AttemptOperation<T>): Promise<DispatchOutcome<T>> {
    const pairId = typeof grant === 'object' && grant !== null ? this.grants.get(grant) : undefined;
    if (pairId === undefined) throw new RunStateError('invalid_grant');
    const inputSha256 = this.inputDigest(input);
    this.grants.delete(grant);
    this.requestSeq += 1;
    return this.run({ resource: 'screen', toolName: null, requestSeq: this.requestSeq, pairId, inputSha256 }, operation, true);
  }

  /**
   * Dispatch one screen batch (design section 4.4): attempt 1 runs on the
   * batch's `N` prepaid grants, in batch order, and holds one concurrency
   * permit; a transient retry reserves `N` more slots all or nothing, else the
   * whole batch is denied. A refused call consumes no grant.
   */
  async dispatchScreenBatch<T>(
    grants: readonly ScreenGrant[],
    batch: { batchId: string; pairIds: readonly string[]; input: unknown; bodySha256: string },
    operation: AttemptOperation<T>,
  ): Promise<DispatchOutcome<T>> {
    if (typeof batch !== 'object' || batch === null) throw new RunStateError('invalid_dispatch_request');
    const resolved = Array.isArray(grants) && grants.length <= DISCOVERY_LIMITS.screening.hostedBatchMaxPairs
      ? grants.map(grant => (typeof grant === 'object' && grant !== null ? this.grants.get(grant) : undefined))
      : [];
    const pairIds = resolved.filter((pairId): pairId is string => pairId !== undefined);
    if (resolved.length < 1 || resolved.length > DISCOVERY_LIMITS.screening.hostedBatchMaxPairs
      || pairIds.length !== resolved.length || new Set(pairIds).size !== pairIds.length
      || !Array.isArray(batch.pairIds) || batch.pairIds.length !== pairIds.length
      || batch.pairIds.some((pairId, index) => pairId !== pairIds[index])) {
      throw new RunStateError('invalid_grant');
    }
    if (typeof batch.batchId !== 'string' || !BATCH_ID.test(batch.batchId)
      || typeof batch.bodySha256 !== 'string' || !SHA256.test(batch.bodySha256)) {
      throw new RunStateError('invalid_dispatch_request');
    }
    const inputSha256 = this.inputDigest(batch.input);
    for (const grant of grants) this.grants.delete(grant);
    this.requestSeq += 1;
    return this.run({
      resource: 'screen',
      toolName: null,
      requestSeq: this.requestSeq,
      pairId: null,
      inputSha256,
      batch: { batchId: batch.batchId, pairIds: [...pairIds], bodySha256: batch.bodySha256 },
      slots: pairIds.length,
    }, operation, true);
  }

  private requestTrail(request: DispatchRequest): Trail {
    const valid = typeof request === 'object' && request !== null
      && (request.resource === 'tool_call'
        ? typeof request.toolName === 'string' && TOOL_NAMES.has(request.toolName)
        : request.resource === 'model_turn' && request.toolName === null);
    if (!valid) throw new RunStateError('invalid_dispatch_request');
    const inputSha256 = this.inputDigest(request.input);
    this.requestSeq += 1;
    return { resource: request.resource, toolName: request.toolName, requestSeq: this.requestSeq, pairId: null, inputSha256 };
  }

  private inputDigest(input: unknown): string {
    try {
      return contentDigest(input);
    } catch (error) {
      if (error instanceof CanonicalJsonError) throw new RunStateError('invalid_dispatch_request');
      throw error;
    }
  }

  private async run<T>(trail: Trail, operation: AttemptOperation<T>, prepaid: boolean): Promise<DispatchOutcome<T>> {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      this.checkDeadline();
      if (this.status !== 'running') {
        return attempt === 1 && !prepaid ? { status: 'denied', reason: 'not_running', attempts: 0 } : { status: 'fenced', attempts: attempt - 1 };
      }
      if (!(attempt === 1 && prepaid) && !this.budget.reserve(trail.resource, trail.slots ?? 1)) {
        this.appendEvent({ ...this.trailEvent(trail, 'denied', attempt), outcome: 'budget_exhausted' });
        return { status: 'denied', reason: 'budget_exhausted', attempts: attempt - 1 };
      }
      this.inFlight += 1;
      let settlement: Settlement<T>;
      try {
        if (!(await this.acquire(trail.resource))) return { status: 'fenced', attempts: attempt - 1 };
        try {
          settlement = await this.attempt(trail, operation, attempt);
        } finally {
          this.release(trail.resource);
        }
      } finally {
        this.inFlight -= 1;
      }
      // Settlement resolves a promise: termination can run before this
      // continuation gets its turn, even when the attempt itself was active.
      if (!this.isActive(this.generation)) return { status: 'fenced', attempts: attempt };
      if (settlement.kind === 'fenced') return { status: 'fenced', attempts: attempt };
      if (settlement.kind === 'ok') return { status: 'ok', value: settlement.value, outputSha256: settlement.outputSha256, attempts: attempt };
      if (settlement.kind === 'failure') return { status: 'failed', code: settlement.code, attempts: attempt };
    }
    return { status: 'failed', code: 'transient', attempts: MAX_ATTEMPTS };
  }

  /** Wait for a concurrency permit; false when the run ends first. */
  private acquire(resource: BudgetResource): Promise<boolean> {
    if (TERMINAL_STATUSES.has(this.status)) return Promise.resolve(false);
    if (this.active[resource] < CONCURRENCY[resource]) {
      this.active[resource] += 1;
      return Promise.resolve(true);
    }
    return new Promise(resolve => {
      const onTerminal = () => {
        this.waiting[resource] = this.waiting[resource].filter(waiter => waiter !== grant);
        resolve(false);
      };
      const grant = () => {
        this.terminalListeners.delete(onTerminal);
        this.active[resource] += 1;
        resolve(true);
      };
      this.terminalListeners.add(onTerminal);
      this.waiting[resource].push(grant);
    });
  }

  private release(resource: BudgetResource): void {
    this.active[resource] -= 1;
    const next = this.waiting[resource].shift();
    if (next) next();
  }

  private attempt<T>(trail: Trail, operation: AttemptOperation<T>, attempt: number): Promise<Settlement<T>> {
    if (!this.appendEvent({ ...this.trailEvent(trail, 'dispatch', attempt) })) return Promise.resolve({ kind: 'fenced' });
    const started = this.clock.now();
    const controller = new AbortController();
    return new Promise<Settlement<T>>(resolve => {
      let settled = false;
      const finish = (settlement: Settlement<T>, usage: unknown): boolean => {
        if (settled) return false;
        settled = true;
        this.terminalListeners.delete(onTerminal);
        cancelTimer();
        this.usage.record(usage);
        if (settlement.kind !== 'fenced') {
          const traced = this.appendEvent({
            ...this.trailEvent(trail, 'settle', attempt),
            outputSha256: settlement.kind === 'ok' ? settlement.outputSha256 : null,
            durationMs: Math.max(0, Math.round(this.clock.now() - started)),
            outcome: settlement.kind === 'ok' ? 'ok'
              : settlement.kind === 'transient_failure' ? 'transient_failure'
                : settlement.code === 'timeout' ? 'timeout' : 'failure',
            code: settlement.kind === 'failure' ? settlement.code : settlement.kind === 'transient_failure' ? 'transient' : null,
          });
          if (!traced) settlement = { kind: 'fenced' };
        }
        resolve(settlement);
        return true;
      };
      const onTerminal = () => {
        controller.abort();
        finish({ kind: 'fenced' }, undefined);
      };
      this.terminalListeners.add(onTerminal);
      const callMs = trail.resource === 'model_turn' ? this.liveLimits?.modelTurnMs ?? CALL_MS.model_turn : CALL_MS[trail.resource];
      const cancelTimer: () => void = callMs === null ? () => undefined : this.clock.schedule(callMs, () => {
        controller.abort();
        finish({ kind: 'failure', code: 'timeout' }, undefined);
      });

      let pending: Promise<AttemptResult<T>>;
      try {
        pending = Promise.resolve(operation({ signal: controller.signal, attempt }));
      } catch {
        pending = Promise.resolve({ kind: 'failure', code: 'adapter_error' });
      }
      pending.then(result => result, () => ({ kind: 'failure', code: 'adapter_error' }) as AttemptResult<T>).then(result => {
        // The generation fence: nothing settles into a run that has ended or moved on.
        if (settled || !this.isActive(this.generation)) {
          this.lateResults += 1;
          finish({ kind: 'fenced' }, undefined);
          return;
        }
        const usage = typeof result === 'object' && result !== null ? (result as { usage?: unknown }).usage : undefined;
        finish(normalize(result), usage);
      });
    });
  }

  private trailEvent(trail: Trail, event: 'dispatch' | 'settle' | 'denied', attempt: number): TraceEventInput {
    return {
      ...this.baseEvent(event),
      resource: trail.resource,
      toolName: trail.toolName,
      requestSeq: trail.requestSeq,
      pairId: trail.pairId,
      attempt,
      inputSha256: trail.inputSha256,
      ...(trail.batch === undefined ? {} : { batchId: trail.batch.batchId, pairIds: [...trail.batch.pairIds], bodySha256: trail.batch.bodySha256 }),
    };
  }

  private baseEvent(event: TraceEventInput['event']): TraceEventInput {
    return {
      runId: this.runId,
      generation: this.generation,
      atMs: this.elapsed(),
      event,
      status: this.status,
      reason: this.reason,
      resource: null,
      toolName: null,
      requestSeq: null,
      pairId: null,
      attempt: null,
      inputSha256: null,
      outputSha256: null,
      durationMs: null,
      outcome: null,
      code: null,
      budget: this.budget.used(),
    };
  }

  private stateEvent(): TraceEventInput {
    return this.baseEvent('state');
  }

  /** Append a nonterminal event; a full trace stops the run with `trace_limit` instead. */
  private appendEvent(event: TraceEventInput): boolean {
    if (this.log.append(event)) return true;
    if (!TERMINAL_STATUSES.has(this.status)) this.terminate('failed', 'trace_limit');
    return false;
  }

  private transition(from: RunStatus, to: RunStatus, requireIdle = false): RunStatus {
    this.checkDeadline();
    if (this.status !== from || !TRANSITIONS[from].includes(to)) throw new RunStateError('illegal_transition');
    if (requireIdle && this.inFlight > 0) throw new RunStateError('dispatch_in_flight');
    this.status = to;
    this.appendEvent(this.stateEvent());
    return this.status;
  }

  private checkDeadline(): void {
    if (!TERMINAL_STATUSES.has(this.status) && this.clock.now() >= this.deadlineAt) this.terminate('expired', 'deadline');
  }

  private terminate(status: RunStatus, reason: TerminalReason): void {
    if (TERMINAL_STATUSES.has(this.status)) return;
    this.status = status;
    this.reason = reason;
    this.cancelDeadline();
    this.log.appendTerminal(this.baseEvent('terminal'));
    this.controller.abort();
    for (const listener of [...this.terminalListeners]) listener();
    this.terminalListeners.clear();
  }

  private elapsed(): number {
    return Math.max(0, Math.round(this.clock.now() - this.startedAt));
  }
}

/** A run wall time: a safe integer in `1..run.liveWallTimeMs`. */
export function isWallTime(value: unknown): value is number {
  return isPositiveCount(value) && value <= DISCOVERY_LIMITS.run.liveWallTimeMs;
}

function isPositiveCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function normalize<T>(result: AttemptResult<T>): Settlement<T> {
  if (typeof result !== 'object' || result === null) return { kind: 'failure', code: 'adapter_error' };
  if (result.kind === 'ok') {
    try {
      // Cleanup and later adapter callbacks still own result.value. Trace and
      // publish only our detached canonical snapshot.
      const value = canonicalCopy(result.value);
      return { kind: 'ok', value, outputSha256: contentDigest(value) };
    } catch (error) {
      if (error instanceof CanonicalJsonError) return { kind: 'failure', code: 'non_canonical_output' };
      throw error;
    }
  }
  if (result.kind === 'transient_failure') return { kind: 'transient_failure' };
  // Adapters are untyped at runtime: a failure may name any string, including `transient`.
  const code: unknown = result.kind === 'failure' ? result.code : undefined;
  if (typeof code === 'string' && code !== 'transient' && FAILURE_CODES.has(code)) {
    return { kind: 'failure', code: code as AttemptFailureCode };
  }
  return { kind: 'failure', code: 'adapter_error' };
}
