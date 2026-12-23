import { createHash } from 'node:crypto';
import { canonicalDestination, type RoleBinding } from '../../../../src/blueprint/ai/destination';
import {
  createSecretRegistry, scanPatterns, scanSink, submitKey,
  type PatternException, type SecretRegistry, type Sink, type SinkMessage,
} from '../../../../src/blueprint/ai/credentials';

const sample = 'fixture-A_17+/B="\\';
const replacement = 'fixture-B_84+/C=';
const launch = 'launch-fixture-token-83';
const cleanup = 'cleanup-fixture-token-42';
const session = 'session-fixture-id-94';
const base = 'https://compatible-fixture.test/v1';

function binding(kind = 'openai_compatible', generation = 1, canonicalBaseUrl?: string): RoleBinding {
  return {
    role: 'generator', generation,
    destination: canonicalDestination({
      role: 'generator', kind, requestedModel: 'fixture-model',
      canonicalBaseUrl: kind === 'openai_compatible' ? canonicalBaseUrl ?? base : undefined,
    }),
  };
}

function register(registry: SecretRegistry, current = binding(), key = sample): RoleBinding {
  const next = submitKey({ binding: current, key }, current, registry);
  expect(next).not.toBeNull();
  return next as RoleBinding;
}

const check = (registry: SecretRegistry, sink: Sink, content: unknown, context: Partial<SinkMessage> = {}) =>
  scanSink({ sink, direction: 'outbound', content, ...context }, registry);

const refusal = { action: 'refuse', code: 'secret_detected' };
const allow = { action: 'allow' };

test('binds, replaces and revokes a key on the same canonical destination', () => {
  const invalidate = jest.fn();
  const registry = createSecretRegistry(invalidate);
  const initial = binding();
  const first = register(registry, initial);
  expect(first).toEqual({ ...initial, generation: 2 });
  expect(registry.authKey(first)).toBe(sample);
  expect(registry.authKey(initial)).toBeNull();
  expect(submitKey({ binding: initial, key: replacement }, first, registry)).toBeNull();
  expect(submitKey({ binding: initial, key: replacement }, initial, registry)).toBeNull();
  expect(submitKey({ binding: binding('openai_compatible', 2, 'https://other.test'), key: replacement }, first, registry)).toBeNull();
  expect(submitKey({ binding: { ...first, destination: { ...first.destination, requestedModel: 'other' } }, key: replacement },
    first, registry)).toBeNull();
  expect(invalidate.mock.calls).toEqual([[initial]]);

  const second = register(registry, first, replacement);
  expect(second.generation).toBe(3);
  expect(registry.authKey(second)).toBe(replacement);
  expect(registry.authKey(first)).toBeNull();
  expect(invalidate.mock.calls).toEqual([[initial], [first]]);
  const auth = (key: string, role: RoleBinding) =>
    check(registry, 'provider_request', { headers: { authorization: `Bearer ${key}` } }, { role });
  expect(auth(replacement, second)).toEqual(allow);
  expect(auth(replacement, binding('openai_compatible', 3, 'https://other.test'))).toEqual(refusal);
  expect(auth(sample, first)).toEqual(refusal);
  expect(auth(sample, second)).toEqual(refusal);
  registry.revokeRole(second);
  registry.revokeRole(second);
  expect(registry.authKey(second)).toBeNull();
  expect(auth(replacement, second)).toEqual(refusal);
  expect(invalidate.mock.calls).toEqual([[initial], [first], [second]]);
});

test('re-enters a revoked key in a new generation and rolls back an accepted replacement', () => {
  const invalidate = jest.fn();
  const registry = createSecretRegistry(invalidate);
  const first = register(registry);
  registry.revokeRole(first);
  expect(submitKey({ binding: first, key: sample }, first, registry)).toBeNull();
  const newModel = { ...first, generation: first.generation + 1, destination: canonicalDestination({
    ...first.destination, requestedModel: 'replacement-model',
  }) };
  const reentered = register(registry, newModel, sample);
  const replaced = register(registry, reentered, replacement);
  const rolledBack = register(registry, replaced, sample);
  expect(registry.authKey(reentered)).toBeNull();
  expect(registry.authKey(rolledBack)).toBe(sample);
  expect(invalidate.mock.calls).toEqual([[binding()], [first], [newModel], [reentered], [replaced]]);
});

test('rejects a replacement unless the supplied role binding is active', () => {
  const invalidate = jest.fn();
  const registry = createSecretRegistry(invalidate);
  const active = register(registry);
  const next = { ...active, generation: active.generation + 1 };
  expect(submitKey({ binding: next, key: replacement }, active, registry)).toBeNull();
  expect(submitKey({ binding: next, key: replacement }, next, registry)).toBeNull();
  expect(registry.authKey(active)).toBe(sample);
  expect(invalidate).toHaveBeenCalledTimes(1);
});

test('requires the next role generation after revocation', () => {
  const invalidate = jest.fn();
  const registry = createSecretRegistry(invalidate);
  const active = register(registry);
  const next = { ...active, generation: active.generation + 1 };
  const later = { ...active, generation: active.generation + 2 };
  registry.revokeRole(active);
  expect(submitKey({ binding: later, key: replacement }, later, registry)).toBeNull();
  expect(registry.authKey(later)).toBeNull();
  expect(invalidate).toHaveBeenCalledTimes(2);
  expect(registry.authKey(register(registry, next, replacement))).toBe(replacement);
});

test('registers an independently authenticated role and a corrected paste without widening auth exceptions', () => {
  const registry = createSecretRegistry(jest.fn());
  const first = register(registry);
  const screener: RoleBinding = { role: 'screener', generation: 1, destination: canonicalDestination({
    role: 'screener', kind: 'openai_decisions', canonicalBaseUrl: 'https://api.openai.com', requestedModel: 'fixture',
  }) };
  const registeredScreener = register(registry, screener, sample);
  expect(registry.authKey(registeredScreener)).toBe(sample);
  const screenerAuth = { authorization: `Bearer ${sample}` };
  expect(check(registry, 'provider_request', { headers: screenerAuth }, { role: registeredScreener })).toEqual(allow);
  expect(check(registry, 'provider_request', { headers: screenerAuth, body: { value: sample } },
    { role: registeredScreener })).toEqual(refusal);
  expect(check(registry, 'provider_request', { headers: { 'x-api-key': sample } },
    { role: registeredScreener })).toEqual(refusal);
  expect(registry.authKey(first)).toBe(sample);
  const corrected = sample + 'missing-suffix-fixture';
  const next = register(registry, first, corrected);
  const auth = { authorization: `Bearer ${corrected}` };
  expect(check(registry, 'provider_request', { headers: auth }, { role: next })).toEqual(allow);
  expect(check(registry, 'provider_request', { headers: auth }, { role: first })).toEqual(refusal);
  expect(check(registry, 'provider_request', { headers: auth, body: { value: sample } }, { role: next })).toEqual(refusal);
  expect(check(registry, 'provider_request', { headers: auth, body: { value: corrected } }, { role: next })).toEqual(refusal);
  expect(check(registry, 'key_submission', { body: { key: sample } }, { direction: 'inbound', role: first })).toEqual(refusal);
  expect(submitKey({ binding: next, key: Buffer.from(sample).toString('base64') }, next, registry)).toBeNull();
});

test('keeps local credentials separate even if their literal value overlaps provider history', () => {
  const registry = createSecretRegistry(jest.fn());
  const first = register(registry);
  for (const local of [launch, cleanup, session]) {
    registry.registerLocal(local === launch ? 'launch' : local === cleanup ? 'cleanup' : 'session', local, 'workbench');
    expect(submitKey({ binding: first, key: local }, first, registry)).toBeNull();
    expect(submitKey({ binding: first, key: `synthetic-prefix-${local}` }, first, registry)).toBeNull();
  }
  registry.registerLocal('cleanup', sample, 'overlap-owner');
  expect(check(registry, 'provider_request', { headers: { authorization: `Bearer ${sample}` } }, { role: first }))
    .toEqual(refusal);
  expect(submitKey({ binding: first, key: sample }, first, registry)).toBeNull();
  registry.revokeLocal('overlap-owner');
  expect(submitKey({ binding: first, key: sample }, first, registry)).toBeNull();
});

test.each(['', 'x'.repeat(11), 'x'.repeat(4097), 'fixture has spaces', 'fixture-has\t-tab', 'fixture-has\r\n-newline',
  'fixture-non-ascii-Ω', 'fixture-control-\u007f'])('rejects an invalid hosted key %j without state change', (key) => {
  const invalidate = jest.fn();
  const registry = createSecretRegistry(invalidate);
  const current = binding('openai');
  expect(submitKey({ binding: current, key }, current, registry)).toBeNull();
  expect(registry.authKey(current)).toBeNull();
  expect(invalidate).not.toHaveBeenCalled();
});

test('permits both key limits and registers keyless operation only for local loopback', () => {
  for (const length of [12, 4096]) {
    const key = 'x'.repeat(length);
    const registry = createSecretRegistry(jest.fn());
    expect(registry.authKey(register(registry, binding('openai'), key))).toBe(key);
  }
  const registry = createSecretRegistry(jest.fn());
  const current = binding('openai_compatible', 1, 'http://127.0.0.1:8765/v1');
  const next = register(registry, current);
  const cleared = register(registry, next, '');
  expect(cleared.generation).toBe(3);
  expect(registry.authKey(cleared)).toBeNull();
  expect(registry.authKey(next)).toBeNull();
  expect(check(registry, 'settings', { previouslyUsed: sample })).toEqual(refusal);
});

test.each([['anthropic', 'x-api-key'], ['openai', 'authorization'], ['openai_compatible', 'authorization'],
  ['gemini', 'x-goog-api-key']])('allows only the actual provider auth field and inbound key for %s', (kind, header) => {
  const registry = createSecretRegistry(jest.fn());
  const role = register(registry, binding(kind));
  const auth = header === 'authorization' ? `Bearer ${sample}` : sample;
  expect(check(registry, 'provider_request', { headers: { [header]: auth } }, { role })).toEqual(allow);
  expect(check(registry, 'provider_request', { headers: { [header.toUpperCase()]: auth } }, { role })).toEqual(allow);
  expect(check(registry, 'provider_request', { headers: { [header]: auth } }, { role, direction: 'inbound' })).toEqual(refusal);
  expect(check(registry, 'provider_request', { headers: { 'x-metadata': auth } }, { role })).toEqual(refusal);
  expect(check(registry, 'provider_request', { headers: { [header]: auth }, target: `https://fixture.test/${sample}` },
    { role })).toEqual(refusal);
  expect(check(registry, 'provider_request', { headers: { [header]: auth }, body: { prompt: sample } }, { role }))
    .toEqual(refusal);
  expect(check(registry, 'provider_request', { headers: { [header]: auth + ' extra' } }, { role })).toEqual(refusal);
  expect(check(registry, 'key_submission', { body: { key: sample, note: 'synthetic' } }, { role, direction: 'inbound' }))
    .toEqual(allow);
  expect(check(registry, 'key_submission', { body: { key: sample, note: sample } }, { role, direction: 'inbound' }))
    .toEqual(refusal);
  expect(check(registry, 'key_submission', { body: { key: sample } }, { role })).toEqual(refusal);
  expect(check(registry, 'key_submission', sample, { role, direction: 'inbound', fieldPath: ['body', 'key'] })).toEqual(allow);
});

test('refuses registered credentials in model labels and URLs at key entry, before invalidation', () => {
  const invalidate = jest.fn();
  const registry = createSecretRegistry(invalidate);
  registry.registerLocal('session', session, session);
  for (const overrides of [{ requestedModel: session }, { canonicalBaseUrl: `https://fixture.test/${session}` }]) {
    const current = { ...binding(), destination: canonicalDestination({ ...binding().destination, ...overrides }) };
    expect(submitKey({ binding: current, key: replacement }, current, registry)).toBeNull();
  }
  expect(invalidate).not.toHaveBeenCalled();
});

test('allows launch tokens, cleanup tokens and session IDs only in their app and live owner fields', () => {
  const registry = createSecretRegistry(jest.fn());
  registry.registerLocal('launch', launch, 'workbench');
  registry.registerLocal('launch', 'practice-fixture-token-95', 'practice');
  registry.registerLocal('session', session, session);
  registry.registerLocal('cleanup', cleanup, session);
  registry.registerLocal('session', 'unrelated-fixture-session', 'another');
  const wb = { localOwner: 'workbench' };
  const local = { localOwner: session };
  const inbound = { direction: 'inbound' } as const;

  expect(check(registry, 'home', { meta: { 'workbench-token': launch } }, wb)).toEqual(allow);
  expect(check(registry, 'home', { meta: { 'practice-token': 'practice-fixture-token-95' } }, { localOwner: 'practice' }))
    .toEqual(allow);
  expect(check(registry, 'home', { meta: { 'practice-token': launch } }, wb)).toEqual(refusal);
  expect(check(registry, 'home', { meta: { 'workbench-token': launch }, document: launch }, wb)).toEqual(refusal);
  expect(check(registry, 'local_request', { headers: { 'X-Workbench-Token': launch } }, { ...wb, ...inbound })).toEqual(allow);
  expect(check(registry, 'local_request', { headers: { 'X-Workbench-Token': launch } }, { ...wb, ...inbound, localOwner: 'practice' }))
    .toEqual(refusal);
  expect(check(registry, 'local_request', { path: `/api/practice/sessions/${session}/check`, headers: {
    'X-Practice-Session': session,
  } }, { ...local, ...inbound })).toEqual(allow);
  expect(check(registry, 'local_request', { path: `/api/practice/sessions/${session}/check` }, inbound)).toEqual(refusal);
  expect(check(registry, 'local_request', { path: `/api/practice/sessions/${session}extra/check` }, { ...local, ...inbound }))
    .toEqual(refusal);
  expect(check(registry, 'local_request', { path: `/unrelated/${session}` }, { ...local, ...inbound })).toEqual(refusal);
  expect(check(registry, 'browser_response', { body: { session: { sessionId: session } } }, local)).toEqual(allow);
  for (const sink of ['session_created', 'session_imported'] as const) {
    expect(check(registry, sink, { body: { session: { sessionId: session }, cleanupToken: cleanup, document: {} } }, local))
      .toEqual(allow);
    expect(check(registry, sink, { body: { cleanupToken: cleanup, document: { stray: cleanup } } }, local)).toEqual(refusal);
  }
  expect(check(registry, 'browser_response', { body: { cleanupToken: cleanup } }, local)).toEqual(refusal);
  expect(check(registry, 'session_release', { body: { cleanupToken: cleanup } }, { ...local, ...inbound })).toEqual(allow);
  expect(check(registry, 'session_release', { body: { cleanupToken: cleanup } }, { ...inbound, localOwner: 'another' }))
    .toEqual(refusal);
  expect(check(registry, 'browser_response', { body: { document: { sessionId: session } } }, local)).toEqual(refusal);
  registry.revokeLocal(session);
  expect(check(registry, 'session_release', { body: { cleanupToken: cleanup } }, { ...local, ...inbound })).toEqual(refusal);
  expect(check(registry, 'browser_response', { body: { session: { sessionId: session } } }, local)).toEqual(refusal);
  expect(check(registry, 'browser_response', { body: { session: { sessionId: 'unrelated-fixture-session' } } },
    { localOwner: 'another' })).toEqual(allow);
});

test('scans whole local request DTOs with the launch and session credentials in their legitimate fields', () => {
  const registry = createSecretRegistry(jest.fn());
  registry.registerLocal('launch', launch, 'workbench');
  registry.registerLocal('launch', 'practice-fixture-token-95', 'practice');
  registry.registerLocal('session', session, session);
  registry.registerLocal('cleanup', cleanup, session);
  const role = register(registry);
  const workbench = { app: 'workbench', localOwner: session, direction: 'inbound' } as const;
  const headers = { 'x-workbench-token': launch, 'x-workbench-session': session, 'x-workbench-epoch': '0' };
  const submission = { path: '/api/workbench/session/ai/key', headers, body: { key: sample } };
  expect(check(registry, 'key_submission', submission, { ...workbench, role })).toEqual(allow);
  expect(check(registry, 'key_submission', { ...submission, body: { ...submission.body, extra: launch } },
    { ...workbench, role })).toEqual(refusal);
  const release = { path: '/api/workbench/session/release', headers, body: { cleanupToken: cleanup } };
  expect(check(registry, 'session_release', release, workbench)).toEqual(allow);
  expect(check(registry, 'session_release', release, { ...workbench, localOwner: 'another' })).toEqual(refusal);
  expect(check(registry, 'local_request', release, workbench)).toEqual(refusal);
  expect(check(registry, 'session_release', { ...release, headers: { ...headers, 'X-Workbench-Token': launch } }, workbench))
    .toEqual(refusal);
  const practice = { app: 'practice', localOwner: session, direction: 'inbound' } as const;
  const practiceRequest = { path: `/api/practice/sessions/${session}/check`, headers: {
    'x-practice-token': 'practice-fixture-token-95', 'x-practice-session': session,
  }, body: { selected: 'synthetic' } };
  expect(check(registry, 'local_request', practiceRequest, practice)).toEqual(allow);
  expect(check(registry, 'local_request', { ...practiceRequest, path: `${practiceRequest.path}/${session}` }, practice))
    .toEqual(refusal);
});

const strictSinks = ['provider_request', 'browser_response', 'save', 'download', 'export', 'package',
  'trace', 'activity', 'settings', 'evidence'] as const;
test.each(strictSinks)('refuses registered values in dynamic %s data and field names', (sink) => {
  const registry = createSecretRegistry(jest.fn());
  register(registry);
  expect(check(registry, sink, { clean: 'fixture text' })).toEqual(allow);
  expect(check(registry, sink, { [sample]: 'synthetic' })).toEqual(refusal);
  expect(check(registry, sink, { body: ['clean', { note: `before ${sample} after` }] })).toEqual(refusal);
});

test('allows fixed assets, discards echoed provider responses, and redacts log text', () => {
  const registry = createSecretRegistry(jest.fn());
  register(registry);
  expect(check(registry, 'static_asset', sample)).toEqual(allow);
  expect(check(registry, 'provider_response', { error: sample }, { direction: 'inbound' }))
    .toEqual({ action: 'discard', code: 'secret_detected' });
  expect(check(registry, 'log', `before ${sample} after`, { direction: 'internal' }))
    .toEqual({ action: 'redact', safeText: 'before [redacted] after' });
  const encoded = Buffer.from(JSON.stringify({ hidden: sample })).toString('base64');
  const log = check(registry, 'log', encoded, { direction: 'internal' });
  expect(log).toEqual({ action: 'redact', safeText: '[redacted]' });
});

test('normalizes WHATWG targets and exact visible byte ranges and rejects unsupported object types', () => {
  const registry = createSecretRegistry(jest.fn());
  const key = 'fixture-visible-target';
  const role = register(registry, binding(), key);
  expect(check(registry, 'provider_request', { target: new URL(`https://fixture.test/${key}`),
    headers: { authorization: `Bearer ${key}` } }, { role })).toEqual(refusal);
  expect(check(registry, 'provider_request', { target: new URL('https://fixture.test/clean') }, { role })).toEqual(allow);
  const data = new TextEncoder().encode(`clean prefix:${key}`);
  for (const view of [data, data.buffer, new DataView(data.buffer, 13), data.subarray(13)]) {
    expect(check(registry, 'download', { data: view })).toEqual(refusal);
  }
  expect(check(registry, 'download', { data: new DataView(data.buffer, 0, 12) })).toEqual(allow);
  const getter = jest.fn(() => key);
  const opaque = Object.defineProperty({}, 'field', { enumerable: true, get: getter });
  for (const object of [new Map([['value', key]]), new Set([key]), new Headers({ 'x-fixture': key }), opaque,
    { toJSON: () => key }, new Date(0)]) {
    expect(check(registry, 'settings', object)).toEqual(refusal);
  }
  expect(getter).not.toHaveBeenCalled();
  const plainHeaders = Object.assign(Object.create(null), { authorization: `Bearer ${key}` });
  expect(check(registry, 'provider_request', { headers: plainHeaders }, { role })).toEqual(allow);
});

test.each([
  ['record', () => ({ label: 'display text' })],
  ['array', () => ['display text']],
] as const)('refuses a non-enumerable serialization hook on a %s without invoking it', (_shape, build) => {
  const registry = createSecretRegistry(jest.fn());
  const toJSON = jest.fn(() => 'display text');
  const content = Object.defineProperty(build(), 'toJSON', { value: toJSON });

  expect(check(registry, 'settings', { content })).toEqual(refusal);
  expect(toJSON).not.toHaveBeenCalled();
});

test('checks data in non-enumerable array slots and accepts ordinary hidden record data', () => {
  const registry = createSecretRegistry(jest.fn());
  const toJSON = jest.fn(() => 'display text');
  const item = Object.defineProperty({}, 'toJSON', { value: toJSON });
  const content = Object.defineProperty([], '0', { value: item });
  const ordinary = Object.defineProperty({ toJSON: 'display text' }, 'detail', { value: 'display text' });

  expect(check(registry, 'settings', ordinary)).toEqual(allow);
  expect(check(registry, 'settings', content)).toEqual(refusal);
  expect(toJSON).not.toHaveBeenCalled();
});

test('redacts overlapping historical values without leaving the tails of either match', () => {
  const registry = createSecretRegistry(jest.fn());
  const short = 'synthetic-key-prefix';
  const longer = short + '-full-suffix';
  const third = 'full-suffix-another-key';
  register(registry, register(registry, register(registry, binding(), short), longer), third);
  expect(check(registry, 'log', `before ${longer}-another-key after`, { direction: 'internal' }))
    .toEqual({ action: 'redact', safeText: 'before [redacted] after' });
});

const rawVariants = [
  sample, Buffer.from(sample).toString('base64'), Buffer.from(sample).toString('base64').replace(/=+$/, ''),
  Buffer.from(sample).toString('base64url'), Buffer.from(sample).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
  encodeURIComponent(sample), [...sample].map(c => '%' + c.charCodeAt(0).toString(16)).join(''),
  JSON.stringify(sample).slice(1, -1), [...sample].map(c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')).join(''),
  Buffer.from('document prefix: ' + sample + ' suffix').toString('base64'),
];

test.each(rawVariants)('blocks old keys in serialized nested downloads and encoded artifacts %#', (value) => {
  const registry = createSecretRegistry(jest.fn());
  register(registry, register(registry), replacement);
  const enclosed = Buffer.from(JSON.stringify({ artifact: JSON.stringify({ text: value }) })).toString('base64url');
  expect(check(registry, 'download', Buffer.from(JSON.stringify({ artifact: enclosed })))).toEqual(refusal);
  expect(check(registry, 'download', Buffer.from(JSON.stringify({ artifact: 'synthetic' })))).toEqual(allow);
});

test('bounds nested decoding and a normal nested session credential still refuses', () => {
  const registry = createSecretRegistry(jest.fn());
  registry.registerLocal('session', session, session);
  const adversarial = 'before %' + '25'.repeat(32) + '61 after';
  expect(check(registry, 'download', Buffer.from(adversarial))).toEqual(refusal);
  expect(check(registry, 'provider_response', adversarial, { direction: 'inbound' }))
    .toEqual({ action: 'discard', code: 'secret_detected' });
  expect(check(registry, 'log', adversarial, { direction: 'internal' }))
    .toEqual({ action: 'redact', safeText: '[redacted]' });
  const encoded = Buffer.from(JSON.stringify({ note: JSON.stringify({ value: session }) })).toString('base64');
  expect(check(registry, 'download', { artifact: encoded })).toEqual(refusal);
  expect(check(registry, 'download', { artifact: Buffer.from('fixture: %2561').toString('base64') })).toEqual(allow);
});

test('refuses a credential crossing Base64 lines or embedded after a path or label delimiter', () => {
  const registry = createSecretRegistry(jest.fn());
  register(registry);
  const envelope = Buffer.from(JSON.stringify({ body: 'fixture start ' + sample + ' end' }));
  const encoded = envelope.toString('base64url');
  const wrapped = encoded.match(/.{1,19}/g)?.join('\r\n  ');
  for (const artifact of [wrapped, '/api/files/' + encoded, '/api/q/' + encoded, 'document-' + encoded,
    'document_' + encoded, '/api/files/' + wrapped]) {
    expect(check(registry, 'download', { artifact })).toEqual(refusal);
  }
  const clean = Buffer.from('clean format fixture').toString('base64url');
  expect(check(registry, 'download', { artifact: '/api/files/' + clean })).toEqual(allow);
  expect(check(registry, 'download', ('plain ordinary prose without a credential.\n').repeat(2200))).toEqual(allow);
});

test('checks independent URI and JSON decode views before treating escaped bytes as clean', () => {
  const registry = createSecretRegistry(jest.fn());
  const first = register(registry, binding(), 'fixture-visible-target');
  register(registry, first, 'ab%41cd"efghij');
  const uri = 'C:\\fixture%2Dvisible-target';
  const json = 'ab%41cd\\u0022efghij';
  expect([uri, json].map(text => check(registry, 'download', text))).toEqual([refusal, refusal]);
  expect(check(registry, 'download', 'C:\\fixture%2Dordinary-target')).toEqual(allow);
});

test('checks a wrapped Base64 payload preceded by a bare text label', () => {
  const registry = createSecretRegistry(jest.fn());
  const key = 'fixture-visible-base64-secret';
  register(registry, binding(), key);
  const base64 = Buffer.from('heading ' + key + ' footer').toString('base64');
  expect(base64).not.toMatch(/[\/_-]/);
  const wrapped = base64.match(/.{1,16}/g)?.join('\n');
  expect(check(registry, 'download', 'payload\n' + wrapped)).toEqual(refusal);
  const clean = Buffer.from('heading ordinary data footer').toString('base64').match(/.{1,16}/g)?.join('\n');
  expect(check(registry, 'download', 'payload\n' + clean)).toEqual(allow);
});

function pemFixture(label: string, lines: string[], newline = '\n'): string {
  return [`-----BEGIN ${label}-----`, ...lines, `-----END ${label}-----`].join(newline);
}

const pem = pemFixture('TEST PRIVATE KEY', ['QUJD'.repeat(9)]);
const rsa = pemFixture('RSA PRIVATE KEY', ['QUJD'.repeat(9)]);
const patterns = [
  rsa, 'sk-proj-' + 'TestABC123'.repeat(4), 'sk-ant-api03-' + 'TestABC123'.repeat(4),
  'sk-or-v1-' + 'abc123def0'.repeat(6) + 'abcd', 'AIza' + 'Az_-123'.repeat(5),
  'ghp_' + 'TestABC123'.repeat(4), 'github_pat_' + 'TestABC123_'.repeat(5),
  'AKIA' + 'TESTABC123456789', 'xoxb-' + '12345678-test-12345678',
];
const field = (text: string, origin = 'row-4:note', scope = 'selection-1') => ({ text, origin, scope });
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

test.each(patterns)('confirms the exact decoded high-confidence pattern %# without returning text', (value) => {
  const registry = createSecretRegistry(jest.fn());
  const result = scanPatterns([field('fixture: ' + value.replace(/\n/g, '\\n'))], [], registry);
  expect(result).toMatchObject({
    action: 'confirm', matches: [{ scope: 'selection-1', category: value === rsa ? 'pem_private_key' : 'credential_prefix',
      digest: digest(value) }],
  });
  expect(JSON.stringify(result)).not.toContain(value);
});

test('confirms multiline private keys with a short final line and legacy encrypted PEM headers', () => {
  const pkcs8 = pemFixture('PRIVATE KEY', ['QUJD'.repeat(16), 'RA==']);
  const legacy = pemFixture('RSA PRIVATE KEY', [
    'Proc-Type: 4,ENCRYPTED',
    'DEK-Info: AES-128-CBC,00112233445566778899AABBCCDDEEFF',
    '',
    'QUJD'.repeat(16),
    'RA==',
  ], '\r\n');
  for (const text of [pkcs8, legacy]) {
    const registry = createSecretRegistry(jest.fn());
    expect(scanPatterns([field(text)], [], registry)).toMatchObject({
      action: 'confirm', matches: [{ category: 'pem_private_key', digest: digest(text) }],
    });
    expect(scanPatterns([field(text.replace('QUJD'.repeat(16), 'QUJD'))], [], registry)).toEqual(allow);
  }
});

test('confirms a PEM body with a padding-only final line and rejects malformed combined padding', () => {
  const registry = createSecretRegistry(jest.fn());
  const lines = Buffer.alloc(367, 0x41).toString('base64').match(/.{1,70}/g);
  expect(lines?.[7]).toBe('==');
  const pemWithPaddingLine = (padding: string) => pemFixture('OPENSSH PRIVATE KEY', [
    ...(lines ?? []).slice(0, 7), padding,
  ]);
  const text = pemWithPaddingLine('==');
  expect(scanPatterns([field(text)], [], registry)).toMatchObject({
    action: 'confirm', matches: [{ origin: 'row-4:note#0', category: 'pem_private_key', digest: digest(text) }],
  });
  expect(scanPatterns([field(pemWithPaddingLine('='))], [], registry)).toEqual(allow);
  expect(scanPatterns([field(pemWithPaddingLine('==='))], [], registry)).toEqual(allow);
});

test.each([367, 368])('confirms a complete OpenSSH PEM with an unpadded %i-byte body', (size) => {
  const registry = createSecretRegistry(jest.fn());
  const rows = Buffer.alloc(size, 0x41).toString('base64').replace(/=+$/, '').match(/.{1,70}/g) ?? [];
  const text = pemFixture('OPENSSH PRIVATE KEY', rows);
  expect(scanPatterns([field(text)], [], registry)).toMatchObject({
    action: 'confirm', matches: [{ origin: 'row-4:note#0', category: 'pem_private_key', digest: digest(text) }],
  });
  expect(scanPatterns([field(text.replace('END OPENSSH', 'END RSA'))], [], registry)).toEqual(allow);
});

test('finds patterns in raw and repeatedly escaped text and keeps occurrences distinct with stable offsets', () => {
  const registry = createSecretRegistry(jest.fn());
  const aws = patterns[7];
  const escapedPem = rsa.replace(/\n/g, '\\n').replace(/\\/g, '\\\\');
  const separator = '%20before ';
  const raw = `${separator}${aws}%41`;
  expect(scanPatterns([field(raw)], [], registry)).toMatchObject({
    action: 'confirm', matches: [{ origin: `row-4:note#${separator.length}`, digest: digest(aws) }],
  });
  const first = patterns[1];
  const text = `${separator}${first} \\\\n${escapedPem} \\\\n${first}`;
  const decision = scanPatterns([field(text)], [], registry);
  expect(decision).toMatchObject({
    action: 'confirm', matches: [
      { origin: `row-4:note#${text.indexOf(first)}`, digest: digest(first) },
      { origin: `row-4:note#${text.indexOf(escapedPem)}`, digest: digest(rsa) },
      { origin: `row-4:note#${text.lastIndexOf(first)}`, digest: digest(first) },
    ],
  });
  if (decision.action !== 'confirm') throw new Error('expected confirmation');
  expect(scanPatterns([field(text)], decision.matches, registry)).toEqual(allow);
  expect(scanPatterns([field(text)], decision.matches.slice(0, 2), registry)).toMatchObject({
    action: 'confirm', matches: [{ origin: `row-4:note#${text.lastIndexOf(first)}`, digest: digest(first) }],
  });
});

test.each([pem, pemFixture('PUBLIC KEY', ['QUJD'.repeat(9)]),
  rsa.replace('END RSA', 'END EC'), 'sk-proj-short', 'sk-ant-api03-short', 'sk-or-v1-short', 'AIza-short',
  'ghp_short', 'github_pat_short', 'AKIA1234', 'xoxb-short'])('allows a near miss %#', (value) => {
  expect(scanPatterns([field(value)], [], createSecretRegistry(jest.fn()))).toEqual(allow);
});

test('confirmation covers the exact scope, field, occurrence, category and text only', () => {
  const registry = createSecretRegistry(jest.fn());
  const one = patterns[1];
  const two = patterns[2];
  const input = field(`${one} ${two} ${one}`);
  const decision = scanPatterns([input], [], registry);
  expect(decision.action).toBe('confirm');
  if (decision.action !== 'confirm') throw new Error('expected confirmation');
  const [first, second, third] = decision.matches;
  expect(decision.matches).toHaveLength(3);
  expect(third.origin).not.toBe(first.origin);
  for (const change of [
    { scope: 'other' }, { origin: 'other' }, { category: 'pem_private_key' } as const, { digest: '0'.repeat(64) },
  ]) {
    const mismatched: PatternException = { ...first, ...change };
    expect(scanPatterns([input], [mismatched, second, third], registry)).toEqual({ action: 'confirm', matches: [first] });
  }
  expect(scanPatterns([input], decision.matches, registry)).toEqual(allow);
  expect(scanPatterns([field(input.text, 'new-model-turn')], decision.matches, registry)).toMatchObject({ action: 'confirm' });
  expect(scanPatterns([field(input.text, input.origin, 'later-run')], decision.matches, registry)).toMatchObject({ action: 'confirm' });
});

test('current and historical registered credentials take precedence over pattern confirmations', () => {
  const registry = createSecretRegistry(jest.fn());
  const role = register(registry, register(registry), replacement);
  const confirmable = field(patterns[1]);
  const confirmation = scanPatterns([confirmable], [], registry);
  if (confirmation.action !== 'confirm') throw new Error('expected confirmation');
  for (const value of [sample, replacement]) {
    for (const encoded of [value, Buffer.from(value).toString('base64url'), encodeURIComponent(value)]) {
      const registered = field('fixture ' + encoded, 'attached-note');
      const result = scanPatterns([confirmable, registered], confirmation.matches, registry);
      expect(result).toMatchObject({ action: 'refuse', code: 'secret_detected',
        match: { scope: 'selection-1', category: 'registered_credential', digest: digest(value) } });
      expect(JSON.stringify(result)).not.toContain(value);
    }
  }
  expect(registry.authKey(role)).toBe(replacement);
});
