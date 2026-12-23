import { z } from 'zod';
import { scanSink, type SecretRegistry } from './credentials';
import type { AppKind } from './preferences';

export type LogScope = Readonly<
  { kind: 'launch'; app: 'workbench'; launchId: string }
  | { kind: 'session'; app: AppKind; launchId: string; sessionId: string; lifetimeId: string }
>;

const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const rowSchema = z.strictObject({
  time: z.iso.datetime(),
  feature: z.enum(['mapping', 'discovery', 'verification', 'qa', 'link_ranking', 'external_sensitivity_triage', 'coach',
    'practice_mistake_classifier', 'screening', 'contradiction_screening',
    'tool_call', 'structured_output', 'decision_choice']),
  role: z.enum(['generator', 'screener']),
  engagementHandle: z.string().min(1).nullable(),
  authorityId: z.string().min(1).nullable(),
  destination: z.url({ protocol: /^https?$/ }),
  requestedModel: z.string().min(1),
  matchStatus: z.enum(['matched', 'version_label', 'unrecognized', 'unavailable']).nullable(),
  bodyDigest: z.string().regex(/^[a-f0-9]{64}$/),
  bodyBytes: count,
  reservedTokens: count,
  usage: z.strictObject({ inputTokens: count, outputTokens: count }).nullable(),
  outcome: z.enum(['ok', 'ambiguous', 'receipt_refused', 'binding_revoked', 'transport_failed', 'decision_unknown',
    'unsupported_schema', 'provider_refused', 'transient_http', 'provider_error', 'invalid_reply',
    'truncated_reply', 'invalid_tool_call', 'invalid_structured_output']),
  exceptionCount: count,
});
type ParsedRow = z.infer<typeof rowSchema>;
export type AttemptRow = Readonly<Required<ParsedRow> & { usage: Readonly<NonNullable<ParsedRow['usage']>> | null }>;
export type AttemptFeature = AttemptRow['feature'];
export type AttemptOutcome = AttemptRow['outcome'];

declare const activityBrand: unique symbol;
export type ActivityLog = Readonly<{ [activityBrand]: true }>;
const UNAVAILABLE = Symbol('activity unavailable');
type LogState = { registry: SecretRegistry; scopes: Map<string, AttemptRow[] | typeof UNAVAILABLE | null> };
const logs = new WeakMap<ActivityLog, LogState>();

export function createActivityLog(registry: SecretRegistry): ActivityLog {
  const log = Object.freeze({}) as ActivityLog;
  logs.set(log, { registry, scopes: new Map() });
  return log;
}

function stateOf(log: ActivityLog): LogState {
  const state = logs.get(log);
  if (!state) throw new Error('invalid_activity_log');
  return state;
}

function keyOf(scope: LogScope): string {
  return scope.kind === 'launch'
    ? JSON.stringify([scope.kind, scope.app, scope.launchId])
    : JSON.stringify([scope.kind, scope.app, scope.launchId, scope.sessionId, scope.lifetimeId]);
}

function scannedRow(registry: SecretRegistry, row: ParsedRow, error: string): AttemptRow {
  const properties = Object.entries(row).map(([key, value]) => {
    if (typeof value !== 'string') return [key, value];
    const decision = scanSink({ sink: 'log', direction: 'internal', content: value }, registry);
    if (decision.action === 'redact') return [key, decision.safeText];
    if (decision.action === 'allow') return [key, value];
    throw new Error(error);
  });
  const normalized = rowSchema.safeParse(Object.fromEntries(properties));
  if (!normalized.success
    || scanSink({ sink: 'download', direction: 'internal', content: normalized.data }, registry).action !== 'allow') {
    throw new Error(error);
  }
  if (normalized.data.usage) Object.freeze(normalized.data.usage);
  // The schema requires even its nullable columns. Inference with strictNullChecks off marks some optional.
  return Object.freeze(normalized.data) as AttemptRow;
}

export function appendAttempt(log: ActivityLog, scope: LogScope, row: AttemptRow): void {
  const { scopes, registry } = stateOf(log);
  const key = keyOf(scope);
  const rows = scopes.get(key);
  // A final settlement can arrive after the host drops its session lifetime.
  if (rows === null || rows === UNAVAILABLE) return;
  const parsed = rowSchema.safeParse(row);
  if (!parsed.success) throw new Error('invalid_activity_row');
  const safe = scannedRow(registry, parsed.data, 'invalid_activity_row');
  if (rows) rows.push(safe);
  else scopes.set(key, [safe]);
}

export function readRows(log: ActivityLog, scope: LogScope): readonly AttemptRow[] {
  const { scopes, registry } = stateOf(log);
  const rows = scopes.get(keyOf(scope)) ?? [];
  if (rows === UNAVAILABLE) throw new Error('activity_download_refused');
  return Object.freeze(rows.map(row => scannedRow(registry, row, 'activity_download_refused')));
}

export function markActivityUnavailable(log: ActivityLog, scope: LogScope): void {
  const { scopes } = stateOf(log);
  const key = keyOf(scope);
  if (scopes.get(key) !== null) scopes.set(key, UNAVAILABLE);
}

export function downloadActivity(log: ActivityLog, scope: LogScope): Buffer {
  const { registry } = stateOf(log);
  const rows = readRows(log, scope);
  const bytes = Buffer.from(JSON.stringify(rows), 'utf8');
  for (const content of [rows, bytes]) {
    if (scanSink({ sink: 'download', direction: 'outbound', content }, registry).action !== 'allow') {
      throw new Error('activity_download_refused');
    }
  }
  return bytes;
}

export function dropSessionLog(log: ActivityLog, scope: LogScope): void {
  if (scope.kind === 'session') stateOf(log).scopes.set(keyOf(scope), null);
}
