import { z } from 'zod';
import { REPLAY_BILLING, type RunBilling } from './budget';
import { CanonicalJsonError, canonicalCopy, canonicalJsonByteLength, contentDigest } from './canonical';
import { boundedArray, toIssues, whenClean, type ContractIssue } from './contracts';
import { DISCOVERY_LIMITS, deepFreeze, type DeepReadonly } from './limits';
import type { AttemptContext, AttemptResult, DiscoveryClock } from './runState';
import { ATTEMPT_FAILURE_CODES } from './trace';

/**
 * Offline replay adapter (specification sections 3 and 7). It serves scripted
 * provider responses through the same attempt boundary a live adapter will
 * use, with explicitly named mock provenance. It does not validate any live
 * wire protocol, never invents a response for an unscripted request, never
 * replays an entry twice, and reports no usage: replay billing is
 * `actualCost: null`, never a fabricated zero-dollar call.
 *
 * Request payloads (claims, excerpts, context) are not part of this contract;
 * a script is keyed by a caller-chosen request key and attempt number.
 */
const KiB = 1_024;
/** Every dispatched model or screen attempt, retries included, fits the run's model-turn plus screen budget. */
const MAX_ENTRIES = DISCOVERY_LIMITS.run.maxModelTurns + DISCOVERY_LIMITS.screening.maxPairsPerRun;
/** The final review bundle cap (section 7) also bounds one scripted body. */
const MAX_BODY_BYTES = 256 * KiB;

const BodySchema = z.unknown().superRefine((body, ctx) => {
  try {
    canonicalJsonByteLength(body, MAX_BODY_BYTES);
  } catch (error) {
    if (!(error instanceof CanonicalJsonError)) throw error;
    ctx.addIssue({ code: 'custom', message: `body_${error.code}` });
  }
});

const OutcomeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('response'), body: BodySchema }),
  z.strictObject({ kind: z.literal('transient_failure') }),
  z.strictObject({ kind: z.literal('failure'), code: z.enum(ATTEMPT_FAILURE_CODES).exclude(['transient']) }),
  /** Never settles and ignores abort: exercises the owner's generation fence and call deadline. */
  z.strictObject({ kind: z.literal('hang') }),
]);

const ReplayEntrySchema = z.strictObject({
  channel: z.enum(['model', 'screen']),
  requestKey: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,127}$/),
  attempt: z.number().int().min(1).max(1 + DISCOVERY_LIMITS.retry.maxAdditionalAttempts),
  delayMs: z.number().int().min(0).max(DISCOVERY_LIMITS.run.wallTimeMs),
  /** Deliver the scripted outcome even after abort: a late callback from an adapter that ignores cancellation. */
  ignoreAbort: z.boolean(),
  outcome: OutcomeSchema,
});

export const ReplayScriptSchema = z.strictObject({
  format: z.literal('blueprint-discovery-replay'),
  schemaVersion: z.literal(1),
  scriptId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
  provenance: z.literal('scripted_mock'),
  entries: boundedArray(ReplayEntrySchema, MAX_ENTRIES),
}).superRefine((script, ctx) => {
  const keys = new Set<string>();
  script.entries.forEach((entry, index) => {
    const key = `${entry.channel}\u0000${entry.requestKey}\u0000${entry.attempt}`;
    if (keys.has(key)) ctx.addIssue({ code: 'custom', message: 'duplicate_replay_entry', path: ['entries', index] });
    keys.add(key);
  });
}, whenClean);

export type ReplayScript = z.input<typeof ReplayScriptSchema>;
export type ReplayChannel = 'model' | 'screen';
type ParsedScript = z.output<typeof ReplayScriptSchema>;
type Entry = ParsedScript['entries'][number];

export type ReplayParseResult =
  | { ok: true; script: DeepReadonly<ParsedScript>; scriptSha256: string }
  | { ok: false; issues: ContractIssue[] };

export function parseReplayScript(input: unknown): ReplayParseResult {
  const parsed = ReplayScriptSchema.safeParse(input);
  if (!parsed.success) return { ok: false, issues: toIssues(parsed.error) };
  try {
    // z.unknown() preserves caller-owned bodies, including shallow-frozen objects.
    // Canonicalization bounds the whole script and detaches every descendant before freezing.
    const script = deepFreeze(canonicalCopy(parsed.data));
    return { ok: true, script, scriptSha256: contentDigest(script) };
  } catch (error) {
    if (!(error instanceof CanonicalJsonError)) throw error;
    return { ok: false, issues: [{ path: '', code: `script_${error.code}` }] };
  }
}

export interface ReplayProvenance {
  mode: 'replay';
  provenance: 'scripted_mock';
  scriptId: string;
  scriptSha256: string;
}

export class ReplayAdapter {
  readonly provenance: Readonly<ReplayProvenance>;
  readonly billing: RunBilling = REPLAY_BILLING;
  private readonly entries = new Map<string, DeepReadonly<Entry>>();
  private readonly used = new Set<string>();

  constructor(parsed: Extract<ReplayParseResult, { ok: true }>, private readonly clock: DiscoveryClock) {
    this.provenance = Object.freeze({ mode: 'replay', provenance: 'scripted_mock', scriptId: parsed.script.scriptId, scriptSha256: parsed.scriptSha256 });
    for (const entry of parsed.script.entries) this.entries.set(keyOf(entry.channel, entry.requestKey, entry.attempt), entry);
  }

  respond(channel: ReplayChannel, requestKey: string, context: AttemptContext): Promise<AttemptResult<unknown>> {
    const key = keyOf(channel, requestKey, context.attempt);
    const entry = this.entries.get(key);
    if (!entry) return Promise.resolve({ kind: 'failure', code: 'replay_entry_missing' });
    if (this.used.has(key)) return Promise.resolve({ kind: 'failure', code: 'replay_entry_reused' });
    this.used.add(key);
    const { outcome } = entry;
    if (outcome.kind === 'hang') return new Promise(() => undefined);
    const result: AttemptResult<unknown> = outcome.kind === 'response'
      ? { kind: 'ok', value: deepFreeze(canonicalCopy(outcome.body)) }
      : outcome.kind === 'transient_failure' ? { kind: 'transient_failure' } : { kind: 'failure', code: outcome.code };
    const { signal } = context;
    if (!entry.ignoreAbort && signal.aborted) return Promise.resolve({ kind: 'failure', code: 'cancelled' });
    if (entry.delayMs === 0) return Promise.resolve(result);
    return new Promise(resolve => {
      const onAbort = () => {
        cancelTimer();
        resolve({ kind: 'failure', code: 'cancelled' });
      };
      const cancelTimer = this.clock.schedule(entry.delayMs, () => {
        signal.removeEventListener('abort', onAbort);
        resolve(result);
      });
      if (!entry.ignoreAbort) signal.addEventListener('abort', onAbort, { once: true });
    });
  }
}

const keyOf = (channel: ReplayChannel, requestKey: string, attempt: number) => `${channel}\u0000${requestKey}\u0000${attempt}`;
