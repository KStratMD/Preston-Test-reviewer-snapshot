import { createHash } from 'node:crypto';
import { types } from 'node:util';
import { canonicalDestination, registeredDecisionContract, type Destination, type RoleBinding } from './destination';

type LocalKind = 'launch' | 'cleanup' | 'session';

export interface SecretRegistry {
  registerLocal(kind: LocalKind, value: string, owner: string): void;
  revokeRole(old: RoleBinding): void;
  revokeLocal(owner: string): void;
  authKey(current: RoleBinding): string | null;
}

export type KeySubmission = Readonly<{ binding: RoleBinding; key: string }>;
export type Sink = 'key_submission' | 'provider_request' | 'provider_response' | 'home' | 'local_request'
  | 'session_created' | 'session_imported' | 'session_release' | 'browser_response'
  | 'save' | 'download' | 'export' | 'package' | 'trace' | 'activity' | 'settings' | 'evidence' | 'log' | 'static_asset';

export type SinkMessage = Readonly<{
  direction: 'inbound' | 'outbound' | 'internal';
  sink: Sink;
  role?: RoleBinding;
  localOwner?: string;
  app?: 'workbench' | 'practice';
  fieldPath?: readonly string[];
  content: unknown;
}>;

export type ScanResult = { action: 'allow' } | { action: 'redact'; safeText: string }
  | { action: 'refuse' | 'discard'; code: 'secret_detected' };

export type OriginField = { scope: string; origin: string; text: string };
export type PatternException = { scope: string; origin: string; category: 'pem_private_key' | 'credential_prefix'; digest: string };
export type PatternDecision = { action: 'allow' } | { action: 'confirm'; matches: readonly PatternException[] }
  | { action: 'refuse'; code: 'secret_detected'; match: {
    scope: string; origin: string; category: 'registered_credential'; digest: string;
  } };

type Secret = { value: string; variants: readonly string[]; provider: boolean; local: boolean };
type RoleState = { binding: RoleBinding; key: string | null; revoked: boolean };
type LocalState = { kind: LocalKind; owner: string; value: string; active: boolean };
type RegistryState = {
  onInvalidate: (old: RoleBinding) => void;
  roles: Map<RoleBinding['role'], RoleState>;
  local: LocalState[];
  history: Map<string, Secret>;
};

const registries = new WeakMap<SecretRegistry, RegistryState>();

function credential(value: string): Secret {
  const bytes = Buffer.from(value);
  const base64 = bytes.toString('base64');
  const base64url = base64.replace(/\+/g, '-').replace(/\//g, '_');
  return {
    value, provider: false, local: false,
    variants: [...new Set([
      value, base64, base64.replace(/=+$/, ''), base64url, base64url.replace(/=+$/, ''),
      encodeURIComponent(value), JSON.stringify(value).slice(1, -1),
    ])],
  };
}

function remember(state: RegistryState, value: string, kind: 'provider' | 'local'): void {
  const secret = state.history.get(value) ?? credential(value);
  secret[kind] = true;
  state.history.set(value, secret);
}

function sameBinding(a: RoleBinding, b: RoleBinding): boolean {
  return a.role === b.role && a.generation === b.generation && a.destination.kind === b.destination.kind
    && a.destination.canonicalBaseUrl === b.destination.canonicalBaseUrl
    && a.destination.requestedModel === b.destination.requestedModel
    && a.destination.versionLabel === b.destination.versionLabel
    && a.destination.destinationClass === b.destination.destinationClass && a.destination.role === b.destination.role;
}

export function createSecretRegistry(onInvalidate: (old: RoleBinding) => void): SecretRegistry {
  const state: RegistryState = { onInvalidate, roles: new Map(), local: [], history: new Map() };
  const registry: SecretRegistry = Object.freeze({
    registerLocal(kind: LocalKind, value: string, owner: string) {
      if (!value || !owner) throw new Error('invalid_local_credential');
      remember(state, value, 'local');
      for (const item of state.local) if (item.owner === owner && item.kind === kind) item.active = false;
      state.local.push({ kind, owner, value, active: true });
    },
    revokeLocal(owner: string) {
      for (const item of state.local) if (item.owner === owner) item.active = false;
    },
    revokeRole(old: RoleBinding) {
      const current = state.roles.get(old.role);
      if (current && (current.binding.generation > old.generation
          || (current.binding.generation === old.generation && (current.revoked || !sameBinding(current.binding, old))))) return;
      const binding = Object.freeze({ role: old.role, generation: old.generation,
        destination: Object.freeze({ ...old.destination }) });
      state.roles.set(old.role, { binding, revoked: true, key: null });
      state.onInvalidate(old);
    },
    authKey(current: RoleBinding) {
      const role = state.roles.get(current.role);
      return role && !role.revoked && role.key && !state.history.get(role.key)?.local
        && sameBinding(role.binding, current) ? role.key : null;
    },
  });
  registries.set(registry, state);
  return registry;
}

function currentDestination(state: RegistryState, current: RoleBinding): Destination | null {
  if (!current?.destination || !Number.isSafeInteger(current.generation) || current.generation < 0
      || current.generation >= Number.MAX_SAFE_INTEGER) return null;
  let destination: Destination;
  try {
    destination = canonicalDestination(current.destination);
  } catch {
    return null;
  }
  if (!sameBinding(current, { ...current, role: destination.role, destination })) return null;
  const previous = state.roles.get(current.role);
  if (previous?.revoked) {
    // The host advances once after revoking the previous configuration.
    if (current.generation !== previous.binding.generation + 1) return null;
  } else if (previous && !sameBinding(previous.binding, current)) return null;
  return destination;
}

function validKey(key: unknown, destination: Destination): key is string {
  return typeof key === 'string' && (key === '' ? destination.destinationClass === 'local'
    : key.length >= 12 && key.length <= 4096 && !/[^\x21-\x7e]/.test(key));
}

export function submitKey(form: KeySubmission, current: RoleBinding, registry: SecretRegistry): RoleBinding | null {
  const state = registries.get(registry);
  const destination = state && currentDestination(state, current);
  if (!destination || !form?.binding?.destination || !sameBinding(form.binding, current)) return null;
  const { key } = form;
  if (!validKey(key, destination)) return null;
  // Also check the pending key before registering it: a model, label or URL must not contain its new credential.
  const metadata = [destination.canonicalBaseUrl, destination.requestedModel, destination.versionLabel ?? ''];
  if (scanSink({ direction: 'internal', sink: 'settings', content: metadata }, registry).action !== 'allow') return null;
  if (key) {
    const pending = credential(key);
    const budget = new DecodeBudget();
    try {
      if (metadata.some(text => findSecret(text, [pending], budget) !== undefined)) return null;
    } catch (error) {
      if (error instanceof DecodeLimit) return null;
      throw error;
    }
    if (scanSink({ direction: 'inbound', sink: 'key_submission', role: current, content: { body: { key } } },
          registry).action !== 'allow') return null;
    remember(state, key, 'provider');
  }

  const next = Object.freeze({ role: current.role, destination, generation: current.generation + 1 });
  state.roles.set(current.role, { binding: next, key: key || null, revoked: false });
  state.onInvalidate(current);
  return next;
}

const URI_ESCAPES = /(?:%[0-7][\da-fA-F])+|(?:%[89a-fA-F][\da-fA-F])+/g;
const JSON_ESCAPES = /\\(?:u[\da-fA-F]{4}|["\\/bfnrt])/g;
const ESCAPES = new RegExp(`${URI_ESCAPES.source}|${JSON_ESCAPES.source}`, 'g');
const BASE64_WORD = /[a-zA-Z0-9+/_-]+={0,2}/g;
const BASE64_LINE_BREAK = /^[ \t]*\r?\n[ \t]*$/;

// Shared across fields in a message. The work ceiling covers raw and decoded UTF-16 units,
// plus fixed per-value overhead. A nested input cannot spend the ceiling again for each field.
const MAX_DECODE_DEPTH = 16;
class DecodeLimit extends Error {}
class DecodeBudget {
  private remaining = 64 * 1024 * 1024;

  charge(amount: number): void {
    this.remaining -= amount;
    if (this.remaining < 0) throw new DecodeLimit('secret_detected');
  }

  spend(text: string, depth: number): void {
    if (depth > MAX_DECODE_DEPTH) throw new DecodeLimit('secret_detected');
    this.charge(text.length + 16);
  }
}

type SourceOffset = (offset: number) => number;
type TextView = { text: string; depth: number; sourceOffset: SourceOffset };

function rootView(text: string): TextView {
  return { text, depth: 0, sourceOffset: offset => offset };
}

function decodeEscapes(view: TextView, budget: DecodeBudget, escapes = ESCAPES): TextView | undefined {
  // Keep a sparse map of changed spans so the same occurrence found in two views has one source coordinate.
  const spans: { start: number; end: number; source: number; removed: number; stride: number }[] = [];
  let removed = 0;
  const text = view.text.replace(escapes, (encoded: string, source: number) => {
    budget.charge(32);
    const decoded = encoded.startsWith('%') ? Buffer.from(encoded.replace(/%/g, ''), 'hex').toString('utf8')
      : JSON.parse(`"${encoded}"`) as string;
    const start = source - removed;
    removed += encoded.length - decoded.length;
    // ASCII byte escapes form a one-to-one run even when two credentials share that run.
    const stride = /^%[0-7]/.test(encoded) ? 3 : 0;
    spans.push({ start, end: start + decoded.length, source, removed, stride });
    return decoded;
  });
  if (spans.length === 0) return undefined;
  return {
    text, depth: view.depth + 1,
    sourceOffset(offset) {
      let low = 0;
      let high = spans.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (spans[middle].start <= offset) low = middle + 1;
        else high = middle;
      }
      const span = spans[low - 1];
      if (!span) return view.sourceOffset(offset);
      return view.sourceOffset(offset < span.end ? span.source + (offset - span.start) * span.stride : offset + span.removed);
    },
  };
}

function* base64Runs(text: string, budget: DecodeBudget): Iterable<{ encoded: string; start: number; joined: boolean }> {
  let previous: { encoded: string; start: number } | undefined;
  let wrapped: string[] = [];
  let wrapStart = 0;
  for (const part of text.matchAll(BASE64_WORD)) {
    const start = part.index;
    const encoded = part[0];
    if (encoded.length >= 16) yield { encoded, start, joined: false };
    if (previous && !previous.encoded.endsWith('=') && BASE64_LINE_BREAK.test(
      text.slice(previous.start + previous.encoded.length, start),
    )) {
      budget.charge(16);
      if (!wrapped.length) {
        wrapStart = previous.start;
        wrapped.push(previous.encoded);
      }
      wrapped.push(encoded);
    } else if (wrapped.length) {
      yield { encoded: wrapped.join(''), start: wrapStart, joined: true };
      wrapped = [];
    }
    previous = { encoded, start };
  }
  if (wrapped.length) yield { encoded: wrapped.join(''), start: wrapStart, joined: true };
}

function* representations(text: string, budget: DecodeBudget): Iterable<TextView> {
  const pending: TextView[] = [];
  const visited = new Set<string>();
  const enqueue = (view: TextView): void => {
    if (visited.has(view.text)) return;
    budget.spend(view.text, view.depth);
    visited.add(view.text);
    pending.push(view);
  };
  enqueue(rootView(text));
  while (pending.length) {
    const candidate = pending.pop();
    if (!candidate) break;
    yield candidate;
    // Interpret the encodings independently. A literal backslash or percent sequence
    // may form part of the credential revealed by the other decoder.
    for (const escapes of [URI_ESCAPES, JSON_ESCAPES]) {
      const escaped = decodeEscapes(candidate, budget, escapes);
      if (escaped) enqueue(escaped);
    }
    for (const { encoded, start, joined } of base64Runs(candidate.text, budget)) {
      // A path or wrapped line label can share its alphabet with Base64. Four alignments cover
      // every possible suffix without attempting a quadratic number of decodes.
      const alignments = joined || /[\/_-]/.test(encoded) ? 4 : 1;
      for (let shift = 0; shift < alignments && encoded.length - shift >= 16; shift++) {
        budget.charge(encoded.length - shift);
        enqueue({
          text: Buffer.from(encoded.slice(shift), 'base64').toString('utf8'), depth: candidate.depth + 1,
          sourceOffset: offset => candidate.sourceOffset(start + shift + Math.floor(offset / 3) * 4),
        });
      }
    }
  }
}

type SecretHit = { value: string; offset: number };
type Exemption = { providerKey: string } | { localValue: string };

function findSecret(text: string, secrets: Iterable<Secret>, budget: DecodeBudget, allowed?: Exemption): SecretHit | undefined {
  const blocked = [...secrets].filter(secret => {
    if (!allowed) return true;
    if ('providerKey' in allowed) return !secret.provider || secret.local || !allowed.providerKey.includes(secret.value);
    return secret.provider || secret.value !== allowed.localValue;
  });
  if (!blocked.length) return undefined;
  for (const candidate of representations(text, budget)) {
    for (const secret of blocked) {
      for (const variant of secret.variants) {
        const offset = candidate.text.indexOf(variant);
        if (offset >= 0) return { value: secret.value, offset: candidate.sourceOffset(offset) };
      }
    }
  }
  return undefined;
}

function at(path: readonly string[], ...expected: string[]): boolean {
  return path.length === expected.length && path.every((part, index) => part === expected[index]);
}

function header(path: readonly string[], expected: string): boolean {
  return path.length === 2 && path[0] === 'headers' && path[1].toLowerCase() === expected;
}

function allowedValue(message: SinkMessage, registry: SecretRegistry, state: RegistryState, path: readonly string[],
  text: string, budget: DecodeBudget): Exemption | undefined {
  const { role, localOwner, sink, direction } = message;
  if (role && sink === 'key_submission' && direction === 'inbound' && at(path, 'body', 'key')) {
    const destination = currentDestination(state, role);
    if (destination && validKey(text, destination)) return { providerKey: text };
  }
  if (role && sink === 'provider_request' && direction === 'outbound') {
    const key = registry.authKey(role);
    if (!key) return undefined;
    const kind = role.destination.kind;
    if (text === key && ((kind === 'anthropic' && header(path, 'x-api-key'))
      || (kind === 'gemini' && header(path, 'x-goog-api-key')))) return { providerKey: key };
    if ((kind === 'openai' || kind === 'openai_compatible' || registeredDecisionContract(kind)) && header(path, 'authorization')
      && text === `Bearer ${key}`) return { providerKey: key };
    return undefined;
  }
  const app = message.app ?? (localOwner === 'workbench' || localOwner === 'practice' ? localOwner : undefined);
  const localRequest = direction === 'inbound' && (sink === 'local_request' || sink === 'session_release' || sink === 'key_submission');
  const created = sink === 'session_created' || sink === 'session_imported';
  for (const { kind, owner, value, active } of state.local) {
    if (!active) continue;
    if (kind === 'launch' && app && owner === app && text === value) {
      if (sink === 'home' && direction === 'outbound' && at(path, 'meta', `${app}-token`)) return { localValue: value };
      if (localRequest && header(path, `x-${app}-token`)) return { localValue: value };
    }
    if (owner !== localOwner) continue;
    if (kind === 'cleanup' && text === value && at(path, 'body', 'cleanupToken')
        && ((created && direction === 'outbound') || (sink === 'session_release' && direction === 'inbound' && app !== 'practice'))) {
      return { localValue: value };
    }
    if (kind !== 'session') continue;
    if (localRequest) {
      if (text === value && ((!app || app === 'practice') && header(path, 'x-practice-session')
        || (!app || app === 'workbench') && header(path, 'x-workbench-session'))) return { localValue: value };
      if (at(path, 'path') && !/[?#\\]/.test(text)) {
        const segments = text.split('/');
        if (segments[0] === '' && segments[1] === 'api'
          && (app ? segments[2] === app : segments[2] === 'workbench' || segments[2] === 'practice')
          && segments[3] === 'sessions' && segments[4] === encodeURIComponent(value)
          && findSecret(segments.slice(5).join('/'), state.history.values(), budget) === undefined) return { localValue: value };
      }
    }
    if (text === value && direction === 'outbound' && (sink === 'browser_response' || created)
        && at(path, 'body', 'session', 'sessionId')) return { localValue: value };
  }
  return undefined;
}

const TYPED_ARRAY_PROTOTYPE: unknown = Object.getPrototypeOf(Uint8Array.prototype);

function byteText(content: ArrayBuffer | ArrayBufferView, budget: DecodeBudget): string | undefined {
  const prototype: object | null = Object.getPrototypeOf(content);
  if (!prototype || (prototype !== ArrayBuffer.prototype && prototype !== DataView.prototype && prototype !== Buffer.prototype
      && Object.getPrototypeOf(prototype) !== TYPED_ARRAY_PROTOTYPE)
      || ['buffer', 'byteOffset', 'byteLength', 'toJSON'].some(key => Object.prototype.hasOwnProperty.call(content, key))) return undefined;
  if (ArrayBuffer.isView(content) && types.isSharedArrayBuffer(content.buffer)) return undefined;
  try {
    budget.charge(content.byteLength);
    const bytes = ArrayBuffer.isView(content) ? Buffer.from(content.buffer, content.byteOffset, content.byteLength) : Buffer.from(content);
    return bytes.toString('utf8');
  } catch (error) {
    if (error instanceof DecodeLimit) throw error;
    return undefined;
  }
}

function containsSecret(content: unknown, path: readonly string[], message: SinkMessage, registry: SecretRegistry,
  state: RegistryState, budget: DecodeBudget, ancestors: Set<object>): boolean {
  if (typeof content === 'string') {
    const allowed = allowedValue(message, registry, state, path, content, budget);
    return findSecret(content, state.history.values(), budget, allowed) !== undefined;
  }
  if (types.isProxy(content)) return true;
  if (content instanceof URL) {
    if (Object.getPrototypeOf(content) !== URL.prototype || Object.getOwnPropertyNames(content).length !== 0) return true;
    return findSecret(content.href, state.history.values(), budget) !== undefined;
  }
  if (types.isArrayBuffer(content) || ArrayBuffer.isView(content)) {
    const text = byteText(content, budget);
    return text === undefined || findSecret(text, state.history.values(), budget) !== undefined;
  }
  if (typeof content === 'function' || typeof content === 'symbol' || typeof content === 'bigint') return true;
  if (content === null || typeof content !== 'object') return false;
  const array = Array.isArray(content);
  const prototype: unknown = Object.getPrototypeOf(content);
  if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) return true;
  if (ancestors.has(content) || ancestors.size >= 64) return true;
  ancestors.add(content);
  const headerNames = at(path, 'headers') ? new Set<string>() : undefined;
  for (const key of Reflect.ownKeys(content)) {
    budget.charge(16);
    const descriptor = Object.getOwnPropertyDescriptor(content, key);
    if (!descriptor || !('value' in descriptor) || typeof key !== 'string') return true;
    // JSON reads serialization hooks and array indices regardless of enumerability.
    if (key === 'toJSON' && typeof descriptor.value === 'function') return true;
    if (!descriptor.enumerable && !(array && key.length <= 10 && /^(?:0|[1-9]\d*)$/.test(key)
      && Number(key) < content.length)) continue;
    if (headerNames) {
      const folded = key.toLowerCase();
      if (headerNames.has(folded)) return true;
      headerNames.add(folded);
    }
    if (findSecret(key, state.history.values(), budget) !== undefined
      || containsSecret(descriptor.value, [...path, key], message, registry, state, budget, ancestors)) return true;
  }
  ancestors.delete(content);
  return false;
}

const REDACTED = '[redacted]';

function redactKnownText(text: string, secrets: Iterable<Secret>, budget: DecodeBudget): string {
  const spans: { start: number; end: number }[] = [];
  for (const secret of secrets) {
    for (const variant of secret.variants) {
      for (let start = text.indexOf(variant); start >= 0; start = text.indexOf(variant, start + 1)) {
        budget.charge(32);
        spans.push({ start, end: start + variant.length });
      }
    }
  }
  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  let safeText = '';
  let end = 0;
  for (const [index, span] of spans.entries()) {
    if (index === 0 || span.start > end) safeText += text.slice(end, span.start) + REDACTED;
    end = Math.max(end, span.end);
  }
  return safeText + text.slice(end);
}

export function scanSink(message: SinkMessage, registry: SecretRegistry): ScanResult {
  const state = registries.get(registry);
  if (message.sink === 'static_asset') return { action: 'allow' };
  try {
    if (state && !containsSecret(message.content, message.fieldPath ?? [], message, registry, state, new DecodeBudget(), new Set())) {
      return { action: 'allow' };
    }
    if (state && message.sink === 'log' && typeof message.content === 'string') {
      const budget = new DecodeBudget();
      const safeText = redactKnownText(message.content, state.history.values(), budget);
      if (!findSecret(safeText, state.history.values(), budget)) return { action: 'redact', safeText };
    }
  } catch (error) {
    if (!(error instanceof DecodeLimit)) throw error;
  }
  if (state && message.sink === 'log' && typeof message.content === 'string') {
    const safeText = findSecret(REDACTED, state.history.values(), new DecodeBudget()) ? '' : REDACTED;
    return { action: 'redact', safeText };
  }
  return { action: message.sink === 'provider_response' ? 'discard' : 'refuse', code: 'secret_detected' };
}

// High-confidence patterns only. These do not determine whether an apparent credential is valid.
const PEM = /-----BEGIN ((?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY)-----\r?\n(?:Proc-Type: 4,ENCRYPTED\r?\nDEK-Info: [\da-zA-Z-]+,[\da-fA-F]+\r?\n\r?\n)?([\da-zA-Z+/]+(?:\r?\n[\da-zA-Z+/]+)*(?:(?:\r?\n)?={1,2})?)\r?\n-----END \1-----/g;
const PREFIX = /(?<![\da-zA-Z_-])(?:sk-(?:ant-api\d{2}-|proj-)[\da-zA-Z_-]{32,}|sk-or-v1-[\da-fA-F]{64}|sk-(?!ant-|proj-|or-)[\da-zA-Z]{32,}|AIza[\da-zA-Z_-]{35}|(?:ghp|gho|ghu|ghs|ghr)_[\da-zA-Z]{36,}|github_pat_[\da-zA-Z_]{40,}|(?:AKIA|ASIA)[\dA-Z]{16}|xox[baprs]-[\da-zA-Z-]{16,})(?![\da-zA-Z_-])/g;

function digest(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function occurrence(field: OriginField, offset: number): string {
  return `${field.origin}#${offset}`;
}

function patternKey(entry: PatternException): string {
  return JSON.stringify([entry.scope, entry.origin, entry.category, entry.digest]);
}

function fieldMatches(field: OriginField, budget: DecodeBudget, exceptions: ReadonlySet<string>): PatternException[] {
  const matches = new Map<string, { offset: number; entry: PatternException }>();
  const add = (view: TextView, match: RegExpExecArray, category: PatternException['category']): void => {
    budget.charge(match[0].length + 64);
    const offset = view.sourceOffset(match.index);
    const entry = { scope: field.scope, origin: occurrence(field, offset), category, digest: digest(match[0]) };
    const key = patternKey(entry);
    if (!exceptions.has(key)) matches.set(key, { offset, entry });
  };
  for (let view: TextView | undefined = rootView(field.text); view; view = decodeEscapes(view, budget)) {
    budget.spend(view.text, view.depth);
    for (const match of view.text.matchAll(PEM)) {
      const body = match[2].replace(/\r?\n/g, '');
      const alphabetLength = body.replace(/=+$/, '').length;
      const hasInvalidPadding = body.endsWith('=') && body.length % 4 !== 0;
      if (alphabetLength >= 16 && alphabetLength % 4 !== 1 && !hasInvalidPadding) {
        add(view, match, 'pem_private_key');
      }
    }
    for (const match of view.text.matchAll(PREFIX)) add(view, match, 'credential_prefix');
  }
  return [...matches.values()].sort((a, b) => a.offset - b.offset).map(({ entry }) => entry);
}

export function scanPatterns(
  fields: readonly OriginField[], exceptions: readonly PatternException[], registry: SecretRegistry,
): PatternDecision {
  const state = registries.get(registry);
  if (!state) throw new Error('invalid_secret_registry');
  const budget = new DecodeBudget();
  for (const field of fields) {
    // Budget exhaustion throws a fixed refusal without fabricating a registered occurrence.
    const hit = findSecret(field.text, state.history.values(), budget);
    if (hit) return {
      action: 'refuse', code: 'secret_detected',
      match: { scope: field.scope, origin: occurrence(field, hit.offset), category: 'registered_credential', digest: digest(hit.value) },
    };
  }
  const known = new Set(exceptions.map(patternKey));
  const matches = fields.flatMap(field => fieldMatches(field, budget, known));
  return matches.length ? { action: 'confirm', matches } : { action: 'allow' };
}
