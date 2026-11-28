import { z } from 'zod';
import { deepFreeze, type DeepReadonly } from '../../discovery/limits';
import { boundedArray, type ContractIssue } from '../../discovery/contracts';
import { canonicalize, digestCanonical } from '../../engagement/canonical';
import { DESIGN_LIMITS, type DesignClock } from '../limits';
import type { DesignSuggestionAdapter } from './adapter';
import type { SuggestionAttempt, SuggestionRequest } from './types';

const L = DESIGN_LIMITS.suggestions;
// Engineering resource bounds for D0 fixtures, not provider policy. Each of the
// ten host attempts can carry one maximum response plus bounded entry metadata.
const MAX_SCRIPT_BYTES = L.maxAttempts * (L.maxResponseBytes + 1024) + 1024;
const MAX_DEPTH = 32;
const refused = Symbol('invalid replay JSON');

/** Own-data-only detached JSON. Refuse before traversing huge sparse arrays or
 * encoding oversized strings. Never call getters/toJSON or reflect error text. */
function copyJson(input: unknown, maxBytes: number): unknown {
  let bytes = 0, nodes = 0;
  const ancestors = new Set<object>();
  const charge = (count: number) => { bytes += count; if (bytes > maxBytes) throw refused; };
  const string = (value: string): string => {
    if (value.length > maxBytes - bytes) throw refused;
    charge(Buffer.byteLength(JSON.stringify(value), 'utf8')); return value;
  };
  const visit = (value: unknown, depth: number): unknown => {
    if (++nodes > maxBytes || depth > MAX_DEPTH) throw refused;
    if (value === null) { charge(4); return null; }
    if (typeof value === 'string') return string(value);
    if (typeof value === 'boolean') { charge(value ? 4 : 5); return value; }
    if (typeof value === 'number' && Number.isFinite(value)) { charge(JSON.stringify(value).length); return value; }
    if (!value || typeof value !== 'object' || ancestors.has(value)) throw refused;
    const array = Array.isArray(value);
    if (array && (value.length > maxBytes - nodes || value.length > Math.floor((maxBytes - bytes) / 2))) throw refused;
    const proto = Object.getPrototypeOf(value);
    if (!array && proto !== null && Object.getPrototypeOf(proto) !== null) throw refused;
    const keys = Object.getOwnPropertyNames(value);
    if (Object.getOwnPropertySymbols(value).length || keys.length > maxBytes - nodes) throw refused;
    ancestors.add(value);
    charge(2);
    if (array) {
      if (keys.length !== value.length + 1) throw refused;
      const result: unknown[] = [];
      for (let i = 0; i < value.length; i++) {
        const member = Object.getOwnPropertyDescriptor(value, String(i));
        if (!member || !member.enumerable || !('value' in member)) throw refused;
        if (i) charge(1);
        result.push(visit(member.value, depth + 1));
      }
      ancestors.delete(value); return result;
    }
    const result: Record<string, unknown> = Object.create(null);
    for (const [i, key] of keys.entries()) {
      if (['__proto__', 'constructor', 'prototype'].includes(key)) throw refused;
      const member = Object.getOwnPropertyDescriptor(value, key);
      if (!member || !member.enumerable || !('value' in member)) throw refused;
      if (i) charge(1);
      string(key); charge(1); result[key] = visit(member.value, depth + 1);
    }
    ancestors.delete(value); return result;
  };
  return visit(input, 0);
}

const OutcomeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('response'), body: z.unknown().refine(body => body !== undefined) }),
  z.strictObject({ kind: z.literal('failure') }),
  z.strictObject({ kind: z.literal('hang') }),
]);
const EntrySchema = z.strictObject({
  requestDigest: z.string().regex(/^[a-f0-9]{64}$/),
  attempt: z.number().int().min(1).max(L.maxAttempts),
  // Twice the host deadline permits intentionally late, abort-ignoring fixtures.
  delayMs: z.number().int().min(0).max(2 * L.deadlineMs),
  ignoreAbort: z.boolean(),
  outcome: OutcomeSchema,
});
const ScriptSchema = z.strictObject({
  format: z.literal('blueprint-design-replay'),
  schemaVersion: z.literal(1),
  scriptId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
  provenance: z.literal('scripted_mock'),
  entries: boundedArray(EntrySchema, L.maxAttempts),
});
type Script = z.infer<typeof ScriptSchema>;
type ReplayParse = { ok: true; script: DeepReadonly<Script>; scriptSha256: string } | { ok: false; issues: ContractIssue[] };
const keyOf = (digest: string, attempt: number) => `${digest}\u0000${attempt}`;

export function parseDesignReplayScript(input: unknown): ReplayParse {
  try {
    const parsed = ScriptSchema.safeParse(copyJson(input, MAX_SCRIPT_BYTES));
    if (!parsed.success) throw refused;
    const seen = new Set<string>();
    for (const entry of parsed.data.entries) {
      const key = keyOf(entry.requestDigest, entry.attempt);
      if (seen.has(key)) throw refused;
      seen.add(key);
      if (entry.outcome.kind === 'response') copyJson(entry.outcome.body, L.maxResponseBytes);
    }
    // All descendants have already been detached, validated and bounded.
    const script = deepFreeze(parsed.data);
    return { ok: true, script, scriptSha256: digestCanonical(script) };
  } catch {
    return { ok: false, issues: [{ path: '', code: 'invalid_replay_script' }] };
  }
}

/** Internal factory; only the closed adapter factory is used by callers. */
export function createReplayAdapter(input: unknown, clock: DesignClock): DesignSuggestionAdapter {
  const parsed = parseDesignReplayScript(input);
  if (!parsed.ok) throw new TypeError('Invalid design replay script');
  const entries = new Map(parsed.script.entries.map(entry => [keyOf(entry.requestDigest, entry.attempt), entry]));
  const used = new Set<string>();
  return Object.freeze({
    descriptor: Object.freeze({ adapterId: 'design-replay-v1', mode: 'replay', egress: 'none', dataUseRow: 'A5', provenance: 'scripted_mock', scriptId: parsed.script.scriptId, scriptSha256: parsed.scriptSha256 }),
    suggest(_request: DeepReadonly<SuggestionRequest>, digest: string, attempt: number, signal: AbortSignal): Promise<SuggestionAttempt> {
      const key = keyOf(digest, attempt), entry = entries.get(key);
      if (!entry) return Promise.resolve({ kind: 'unavailable', reason: 'replay_entry_missing' });
      if (used.has(key)) return Promise.resolve({ kind: 'unavailable', reason: 'replay_entry_reused' });
      used.add(key);
      if (entry.outcome.kind === 'hang') return new Promise(() => undefined);
      const result: SuggestionAttempt = entry.outcome.kind === 'response'
        ? Object.freeze({ kind: 'ok', body: deepFreeze(JSON.parse(canonicalize(entry.outcome.body))) })
        : Object.freeze({ kind: 'unavailable', reason: 'adapter_failure' });
      if (!entry.ignoreAbort && signal.aborted) return Promise.resolve({ kind: 'unavailable', reason: 'cancelled' });
      if (entry.delayMs === 0) return Promise.resolve(result);
      return new Promise(resolve => {
        let settled = false;
        let cancelTimer: (() => void) | undefined;
        const finish = (value: SuggestionAttempt) => {
          if (settled) return;
          settled = true;
          if (!entry.ignoreAbort) signal.removeEventListener('abort', onAbort);
          cancelTimer?.();
          resolve(value);
        };
        const onAbort = () => finish({ kind: 'unavailable', reason: 'cancelled' });
        if (!entry.ignoreAbort) signal.addEventListener('abort', onAbort, { once: true });
        try {
          cancelTimer = clock.schedule(entry.delayMs, () => finish(result));
          // A synchronous injected scheduler/abort cannot leak its cancellation.
          if (settled) cancelTimer();
          else if (!entry.ignoreAbort && signal.aborted) onAbort();
        } catch {
          finish({ kind: 'unavailable', reason: 'adapter_failure' });
        }
      });
    },
  });
}
