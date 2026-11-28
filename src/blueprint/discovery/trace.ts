import { z } from 'zod';
import { canonicalJson, canonicalJsonByteLength } from './canonical';
import { DISCOVERY_LIMITS, deepFreeze, type DeepReadonly } from './limits';

/**
 * Bounded run trace (specification sections 3 and 7). Events carry only
 * enumerated codes, counters, host-assigned IDs and SHA-256 digests: source
 * bodies stay in the immutable packet, and there is no free-text field that
 * could hold hidden reasoning, a secret or a filesystem path.
 *
 * The last event slot, and the bytes of the largest possible terminal event,
 * are reserved: a normal append that would consume them is refused, the run
 * owner stops the run, and the terminal event takes the reserved slot.
 */

/** The only tools a model can name in F3 (section 7). Nothing reaches a shell, path, URL or engagement edit. */
export const DISCOVERY_TOOL_NAMES = [
  'inventory', 'read_passage', 'read_cells', 'profile_columns', 'retrieve_pairs',
  'screen_pairs', 'propose', 'validate_scratch', 'review_bundle',
] as const;
export type DiscoveryToolName = typeof DISCOVERY_TOOL_NAMES[number];

export const RUN_STATUSES = ['preparing', 'running', 'awaiting_user', 'ready', 'cancelled', 'expired', 'failed'] as const;
export type RunStatus = typeof RUN_STATUSES[number];

export const TERMINAL_REASONS = [
  'bundle_ready', 'cancelled', 'deadline', 'no_progress', 'trace_limit',
  'budget_exhausted', 'provider_failure', 'invalid_output', 'prerequisite_failed',
] as const;
export type TerminalReason = typeof TERMINAL_REASONS[number];

export const BUDGET_RESOURCES = ['model_turn', 'tool_call', 'screen'] as const;
export type BudgetResource = typeof BUDGET_RESOURCES[number];

/** Why one dispatched attempt did not produce a value. Only `transient` is retried. */
export const ATTEMPT_FAILURE_CODES = [
  'transient', 'timeout', 'schema', 'auth', 'policy', 'unsupported_input', 'unavailable',
  'adapter_error', 'non_canonical_output', 'replay_entry_missing', 'replay_entry_reused', 'cancelled',
] as const;
export type AttemptFailureCode = typeof ATTEMPT_FAILURE_CODES[number];

/** Host-assigned opaque pair identifier: no separators, so never a path or URL. */
export const PairIdSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
export const RunIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);

const Sha256Schema = z.string().regex(/^[0-9a-f]{64}$/);
const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const nullableCount = count.nullable();

const TraceEventObjectSchema = z.strictObject({
  seq: z.number().int().min(1).max(DISCOVERY_LIMITS.trace.maxEvents),
  runId: RunIdSchema,
  generation: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  atMs: count,
  event: z.enum(['state', 'dispatch', 'settle', 'denied', 'terminal']),
  status: z.enum(RUN_STATUSES),
  reason: z.enum(TERMINAL_REASONS).nullable(),
  resource: z.enum(BUDGET_RESOURCES).nullable(),
  toolName: z.enum(DISCOVERY_TOOL_NAMES).nullable(),
  requestSeq: nullableCount,
  pairId: PairIdSchema.nullable(),
  attempt: z.number().int().min(1).max(1 + DISCOVERY_LIMITS.retry.maxAdditionalAttempts).nullable(),
  inputSha256: Sha256Schema.nullable(),
  outputSha256: Sha256Schema.nullable(),
  durationMs: nullableCount,
  outcome: z.enum(['ok', 'transient_failure', 'failure', 'timeout', 'budget_exhausted']).nullable(),
  code: z.enum(ATTEMPT_FAILURE_CODES).nullable(),
  budget: z.strictObject({ modelTurns: count, toolCalls: count, screens: count }),
  // Batch keys (design section 7): absent, never null, on every other event, so singleton traces keep their bytes.
  batchId: z.string().regex(/^batch-[0-9]{3}$/).optional(),
  pairIds: z.array(PairIdSchema).min(1).max(DISCOVERY_LIMITS.screening.hostedBatchMaxPairs).optional(),
  bodySha256: Sha256Schema.optional(),
}).superRefine((event, context) => {
  const present = [event.batchId, event.pairIds, event.bodySha256].filter(value => value !== undefined).length;
  if (present === 0) return;
  if (present !== 3) context.addIssue({ code: 'custom', path: ['batchId'], message: 'batch keys are all present or none' });
  if (!['dispatch', 'settle', 'denied'].includes(event.event) || event.resource !== 'screen' || event.pairId !== null) {
    context.addIssue({ code: 'custom', path: ['batchId'], message: 'batch keys only on screen dispatch, settle or denied events without a pairId' });
  }
});

export type TraceEvent = z.infer<typeof TraceEventObjectSchema>;
export type TraceEventInput = Omit<TraceEvent, 'seq'>;

/** Canonical byte length of the largest terminal event this schema admits. */
export const TERMINAL_EVENT_MAX_BYTES = canonicalJsonByteLength({
  seq: DISCOVERY_LIMITS.trace.maxEvents,
  runId: 'r'.repeat(64),
  generation: Number.MAX_SAFE_INTEGER,
  atMs: Number.MAX_SAFE_INTEGER,
  event: 'terminal',
  status: 'awaiting_user',
  reason: [...TERMINAL_REASONS].sort((left, right) => right.length - left.length)[0],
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
  budget: { modelTurns: Number.MAX_SAFE_INTEGER, toolCalls: Number.MAX_SAFE_INTEGER, screens: Number.MAX_SAFE_INTEGER },
});

export interface TraceLimits {
  maxEvents: number;
  maxBytes: number;
}

export class TraceLog {
  private readonly items: DeepReadonly<TraceEvent>[] = [];
  private serializedBytes = 2;
  private isClosed = false;

  private readonly limits: Readonly<TraceLimits>;
  constructor(limits: TraceLimits = DISCOVERY_LIMITS.trace) {
    this.limits = Object.freeze({ ...limits });
  }

  get events(): readonly DeepReadonly<TraceEvent>[] {
    return Object.freeze([...this.items]);
  }

  /** Exact UTF-8 length of serialize(). */
  get bytes(): number {
    return this.serializedBytes;
  }

  get closed(): boolean {
    return this.isClosed;
  }

  /**
   * Append a non-terminal event if it leaves the reserved terminal slot and
   * bytes free. Returns false, appending nothing, when it would not.
   */
  append(input: TraceEventInput): boolean {
    if (input.event === 'terminal') throw new TypeError('terminal events use appendTerminal');
    if (this.isClosed) return false;
    const event = this.validate(input);
    const next = this.sizeWith(event);
    if (this.items.length + 1 > this.limits.maxEvents - 1) return false;
    if (next + 1 + TERMINAL_EVENT_MAX_BYTES > this.limits.maxBytes) return false;
    this.push(event, next);
    return true;
  }

  /** Append the single terminal event into the reserved slot and close the log. */
  appendTerminal(input: TraceEventInput): void {
    if (input.event !== 'terminal') throw new TypeError('appendTerminal requires a terminal event');
    if (this.isClosed) throw new Error('trace already closed');
    const event = this.validate(input);
    this.push(event, this.sizeWith(event));
    this.isClosed = true;
  }

  serialize(): string {
    return '[' + this.items.map(event => canonicalJson(event)).join(',') + ']';
  }

  private validate(input: TraceEventInput): TraceEvent {
    const parsed = TraceEventObjectSchema.safeParse({ ...input, seq: this.items.length + 1 });
    if (!parsed.success) throw new TypeError(`invalid trace event: ${parsed.error.issues.map(issue => issue.path.join('.')).join(', ')}`);
    return parsed.data;
  }

  private sizeWith(event: TraceEvent): number {
    return this.serializedBytes + canonicalJsonByteLength(event) + (this.items.length > 0 ? 1 : 0);
  }

  private push(event: TraceEvent, bytes: number): void {
    this.items.push(deepFreeze(event));
    this.serializedBytes = bytes;
  }
}
