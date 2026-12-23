import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, createPrivateKey, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createActivityLog, downloadActivity, readRows, type LogScope } from '../../../../src/blueprint/ai/activity';
import { createAuthorityStore } from '../../../../src/blueprint/ai/authority';
import { createSecretRegistry, submitKey } from '../../../../src/blueprint/ai/credentials';
import { decisionContract } from '../../../../src/blueprint/ai/decisionClients';
import { canonicalDestination, type RoleBinding } from '../../../../src/blueprint/ai/destination';
import {
  createDecisionDispatchState, createDispatchState, createDispatchStateForTest, dispatch, type DispatchDeps, type SettledAttempt,
} from '../../../../src/blueprint/ai/dispatch';
import { serializeTurn } from '../../../../src/blueprint/ai/generator';
import { A7_LIMITS } from '../../../../src/blueprint/ai/limits';
import { isListener, registerListener } from '../../../../src/blueprint/ai/listeners';
import { createReceiptStore, type LiveDispatchInputs, type ProbeReceipt } from '../../../../src/blueprint/ai/receipts';
import { createLedger, remainingSpend } from '../../../../src/blueprint/ai/spend';
import type { TestTransportHooks } from '../../../../src/blueprint/ai/transport';
import type { Turn } from '../../../../src/blueprint/ai/turn';

import decisionFixtures from './decisionFixtures.testdata.json';

const scope: LogScope = { kind: 'launch', app: 'workbench', launchId: 'test-launch' };
const generatorModel = 'fixture-requested-model';
const confirmedKey = 'fixture-provider-auth-263';
const payloadSentinel = 'fixture-private-prompt-f9c1a';
const turn: Turn = {
  system: 'Synthetic transport control.',
  messages: [{ role: 'user', blocks: [{ id: 'one', text: payloadSentinel, untrusted: true }] }],
  maxOutputTokens: 29,
};
const successReply = {
  model: generatorModel, choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'received' } }],
  usage: { prompt_tokens: 15, completion_tokens: 4 },
};

const cleanup: (() => Promise<void>)[] = [];
let registryDir: string;
beforeEach(async () => { registryDir = await fs.mkdtemp(join(tmpdir(), 'bp-transport-')); });
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
  await fs.rm(registryDir, { recursive: true, force: true });
});

function deferred<T>() {
  let resolveValue!: (value: T) => void;
  const promise = new Promise<T>(resolve => { resolveValue = resolve; });
  return { promise, resolve: resolveValue };
}

async function peer(server: net.Server): Promise<number> {
  const sockets = new Set<net.Socket>();
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => { sockets.delete(socket); });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  cleanup.push(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('fixture_has_no_port');
  return address.port;
}

function capture<T extends http.Server | https.Server>(server: T) {
  const requests: { body: Buffer; headers: http.IncomingHttpHeaders; url: string | undefined }[] = [];
  return {
    server, requests,
    collect(request: http.IncomingMessage, done: () => void): void {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        requests.push({ body: Buffer.concat(chunks), headers: request.headers, url: request.url });
        done();
      });
    },
  };
}

function json(res: http.ServerResponse, body: object, status = 200): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

function localPeer(reply: (res: http.ServerResponse, index: number) => void = res => json(res, successReply)) {
  const fixture = capture(http.createServer((req, res) => {
    fixture.collect(req, () => reply(res, fixture.requests.length - 1));
  }));
  return fixture;
}

function setup(base: string, options: {
  hooks?: Partial<TestTransportHooks>;
  requestTurn?: Turn;
  deadlineMs?: number;
  native?: boolean;
  key?: string;
} = {}) {
  const initial: RoleBinding = {
    role: 'generator', generation: 0,
    destination: canonicalDestination({
      kind: 'openai_compatible', role: 'generator', requestedModel: generatorModel, canonicalBaseUrl: base,
    }),
  };
  const authority = createAuthorityStore();
  const launch = createLedger(A7_LIMITS.launch);
  const receipts = createReceiptStore(Date.now, launch, authority);
  const registry = createSecretRegistry(old => { receipts.invalidateRole(old); authority.invalidateRole(old); });
  const role = submitKey({ binding: initial, key: options.key ?? (initial.destination.destinationClass === 'local' ? '' : confirmedKey) }, initial, registry);
  if (!role) throw new Error('test_fixture_key_refused');
  const activity = createActivityLog(registry);
  const observed: SettledAttempt[] = [];
  const requestTurn = options.requestTurn ?? turn;
  const approved = serializeTurn(role.destination, requestTurn, 'json_schema');
  const inputs = { enabled: true, current: true, deadline: Date.now() + (options.deadlineMs ?? 10_000) };
  const live: LiveDispatchInputs = {
    current: () => inputs.current, rebuild: () => approved, turn: () => requestTurn,
    deadline: () => inputs.deadline, disabled: () => !inputs.enabled,
  };
  const deps: DispatchDeps = {
    receipts, authority, activity, registry, live, now: Date.now, listeners: { registryDir },
    logContext: () => ({ scope, engagementHandle: null }),
    observeSettlement: attempt => { observed.push(attempt); },
  };
  const lookup = jest.fn(options.hooks?.lookup ?? (async () => [{ address: '127.0.0.1', family: 4 as const }]));
  const connect = jest.fn(options.hooks?.connect ?? (parameters => net.connect(parameters)));
  const state = options.native ? createDispatchState(deps) : createDispatchStateForTest(deps, { lookup, connect, ca: options.hooks?.ca });
  const binding: ProbeReceipt = {
    kind: 'probe', probeKind: 'tool_call', scope, role,
    sha256: createHash('sha256').update(approved).digest('hex'),
    expiresAt: Date.now() + 15_000, maxOutputTokens: requestTurn.maxOutputTokens,
  };
  return {
    registry, receipts, role, state, lookup, connect, inputs, activity, observed, approved, launch, deps,
    mint: () => receipts.mint(binding, approved),
  };
}

test('sends the displayed bytes once with a direct non-keepalive agent and ignores proxy variables', async () => {
  const target = localPeer();
  const port = await peer(target.server);
  const previous = process.env.HTTP_PROXY;
  const previousAll = process.env.ALL_PROXY;
  process.env.HTTP_PROXY = 'http://127.0.0.1:1';
  process.env.ALL_PROXY = 'http://127.0.0.1:1';
  try {
    const ctx = setup(`http://127.0.0.1:${port}/v1`, { native: true });
    const preview = ctx.mint();
    expect(await dispatch(preview.handle, ctx.state)).toMatchObject({ kind: 'ok', text: 'received', matchStatus: 'matched' });
    expect(await dispatch(preview.handle, ctx.state)).toMatchObject({ kind: 'refused', code: 'receipt_refused' });
    expect(target.requests).toHaveLength(1);
    expect(target.requests[0]).toMatchObject({
      body: Buffer.from(preview.body), url: '/v1/chat/completions',
      headers: { host: `127.0.0.1:${port}`, connection: 'close', 'accept-encoding': 'identity' },
    });
    expect(target.requests[0].headers.authorization).toBeUndefined();
    expect(createHash('sha256').update(target.requests[0].body).digest('hex')).toBe(preview.sha256);
  } finally {
    if (previous === undefined) delete process.env.HTTP_PROXY;
    else process.env.HTTP_PROXY = previous;
    if (previousAll === undefined) delete process.env.ALL_PROXY;
    else process.env.ALL_PROXY = previousAll;
  }
});

test('emits one closed settlement and activity row for success, an HTTP error and an ambiguous drop', async () => {
  const target = localPeer((res, index) => {
    switch (index) {
      case 0: json(res, successReply); break;
      case 1: json(res, { error: { message: 'fixture-vendor-message' } }, 503); break;
      default:
        res.writeHead(200, { 'content-type': 'application/json' });
        res.write('{"model":');
        res.socket?.destroy();
    }
  });
  const port = await peer(target.server);
  const ctx = setup(`http://localhost:${port}`);
  const replies = [];
  for (let index = 0; index < 3; index++) replies.push(await dispatch(ctx.mint().handle, ctx.state));
  expect(replies.map(reply => reply.kind)).toEqual(['ok', 'transient', 'failed']);
  expect(ctx.lookup).toHaveBeenCalledTimes(3);
  expect(ctx.connect).toHaveBeenCalledTimes(3);
  expect(ctx.connect.mock.calls[0][0]).toMatchObject({ host: '127.0.0.1', family: 4, autoSelectFamily: false });
  expect(ctx.observed).toMatchObject([
    { attemptId: 1, outcome: 'ok', receivedReply: true, matchStatus: 'matched', usage: { inputTokens: 15, outputTokens: 4 } },
    { attemptId: 2, outcome: 'transient', receivedReply: true, matchStatus: 'unavailable', usage: null },
    { attemptId: 3, outcome: 'ambiguous', receivedReply: false, matchStatus: null, usage: null },
  ]);
  const rows = readRows(ctx.activity, scope);
  expect(rows).toHaveLength(3);
  expect(Object.keys(rows[0]).sort()).toEqual([
    'time', 'feature', 'role', 'engagementHandle', 'authorityId', 'destination', 'requestedModel', 'matchStatus', 'bodyDigest',
    'bodyBytes', 'reservedTokens', 'usage', 'outcome', 'exceptionCount',
  ].sort());
  expect(Object.keys(ctx.observed[0]).sort()).toEqual([
    'attemptId', 'role', 'kind', 'endpoint', 'model', 'versionLabel', 'capability', 'receivedReply', 'matchStatus', 'outcome',
    'usage', 'bodyBytes', 'responseBytes', 'maxOutputTokens', 'elapsedMs', 'reservedTokens',
  ].sort());
  expect(ctx.observed[0]).toMatchObject({
    capability: 'tool_call', endpoint: `http://localhost:${port}/chat/completions`, model: generatorModel,
    role: 'generator', kind: 'openai_compatible', versionLabel: null,
    bodyBytes: ctx.approved.length, maxOutputTokens: turn.maxOutputTokens,
  });
  expect(ctx.observed[0].responseBytes).toBeGreaterThan(0);
  expect(ctx.observed[0].reservedTokens).toBeGreaterThan(ctx.approved.length);
  expect(JSON.stringify({ rows, observed: ctx.observed })).not.toMatch(/fixture-private-prompt|fixture-vendor-message|authorization|choices|headers/);
});

test.each(['role', 'abort', 'off', 'deadline'] as const)('checks %s again after delayed lookup before connecting', async change => {
  const started = deferred<void>();
  const pending = deferred<readonly { address: string; family: 4 }[]>();
  const ctx = setup('http://localhost:39869', { hooks: { lookup: async () => {
    started.resolve();
    return pending.promise;
  } } });
  const caller = new AbortController();
  const dispatching = dispatch(ctx.mint().handle, ctx.state, caller.signal);
  await Promise.race([started.promise, dispatching.then(() => { throw new Error('settled_before_lookup'); })]);
  if (change === 'role') {
    ctx.receipts.invalidateRole({ ...ctx.role, generation: ctx.role.generation + 1 });
    const replacement = submitKey({ binding: ctx.role, key: '' }, ctx.role, ctx.registry);
    expect(replacement).toMatchObject({ generation: ctx.role.generation + 1, destination: ctx.role.destination });
  } else if (change === 'abort') caller.abort();
  else if (change === 'deadline') ctx.inputs.deadline = Date.now();
  else ctx.inputs.enabled = false;
  if (change === 'abort' || change === 'role') {
    expect(await dispatching).toMatchObject({ kind: 'refused', code: 'binding_revoked' });
    pending.resolve([{ address: '127.0.0.1', family: 4 }]);
  } else {
    pending.resolve([{ address: '127.0.0.1', family: 4 }]);
    expect(await dispatching).toMatchObject({ kind: 'refused', code: 'binding_revoked' });
  }
  expect(ctx.connect).not.toHaveBeenCalled();
  expect(ctx.observed).toHaveLength(0);
  expect(readRows(ctx.activity, scope)).toEqual([]);
  expect(remainingSpend(ctx.launch)).toEqual(A7_LIMITS.launch);
});

test('requires receipt, enabled live state and caller approval before lookup', async () => {
  const ctx = setup('http://localhost:39869');
  expect(await dispatch('unminted', ctx.state)).toMatchObject({ code: 'receipt_refused' });
  ctx.inputs.enabled = false;
  expect(await dispatch(ctx.mint().handle, ctx.state)).toMatchObject({ code: 'receipt_refused' });
  ctx.inputs.enabled = true;
  const cancellation = new AbortController();
  cancellation.abort();
  expect(await dispatch(ctx.mint().handle, ctx.state, cancellation.signal)).toMatchObject({ code: 'binding_revoked' });
  expect(ctx.lookup).not.toHaveBeenCalled();
  expect(ctx.connect).not.toHaveBeenCalled();
  expect(ctx.observed).toHaveLength(0);
  expect(remainingSpend(ctx.launch)).toEqual(A7_LIMITS.launch);
});

test('declines a decision receipt before generator transport and releases its unsent reservation', async () => {
  const ctx = setup('http://localhost:39869');
  const destination = canonicalDestination({
    kind: 'local_decisions', role: 'screener', canonicalBaseUrl: 'http://localhost:39869', requestedModel: 'fixture-choice',
  });
  const bytes = Buffer.from('{"choices":["alpha","beta","gamma","delta"]}');
  const preview = ctx.receipts.mint({
    kind: 'probe', probeKind: 'decision_choice', scope,
    role: { destination, role: 'screener', generation: 0 },
    maxOutputTokens: 0, sha256: createHash('sha256').update(bytes).digest('hex'), expiresAt: Date.now() + 10_000,
  }, bytes);
  const state = createDispatchStateForTest({
    ...ctx.deps, live: { ...ctx.deps.live, rebuild: () => bytes, turn: () => null },
  }, { lookup: ctx.lookup, connect: ctx.connect });
  expect(await dispatch(preview.handle, state)).toMatchObject({ kind: 'refused', code: 'provider_refused' });
  expect(ctx.lookup).not.toHaveBeenCalled();
  expect(ctx.connect).not.toHaveBeenCalled();
  expect(ctx.observed).toEqual([]);
  expect(readRows(ctx.activity, scope)).toEqual([]);
  expect(remainingSpend(ctx.launch)).toEqual(A7_LIMITS.launch);
});

test('requires dispatch and receipts to share the same authority and clock', () => {
  const ctx = setup('http://127.0.0.1:39869');
  expect(() => createDispatchState({ ...ctx.deps, authority: createAuthorityStore() })).toThrow(/^invalid_dispatch_context$/);
  expect(() => createDispatchState({ ...ctx.deps, now: () => Date.now() })).toThrow(/^invalid_dispatch_context$/);
  expect(() => createDispatchState(ctx.deps)).not.toThrow();
});

test('refuses a partial activity download when a completed attempt cannot be stored safely', async () => {
  let markSensitive: () => void = () => undefined;
  const target = localPeer((res, index) => {
    if (index === 1) markSensitive();
    json(res, successReply);
  });
  const port = await peer(target.server);
  const ctx = setup(`http://127.0.0.1:${port}`);
  expect((await dispatch(ctx.mint().handle, ctx.state)).kind).toBe('ok');
  expect(readRows(ctx.activity, scope)).toHaveLength(1);
  // This closed telemetry field is made sensitive only after the second send.
  markSensitive = () => { ctx.registry.registerLocal('launch', 'receivedReply', 'synthetic'); };
  expect((await dispatch(ctx.mint().handle, ctx.state)).kind).toBe('ok');
  expect(remainingSpend(ctx.launch).requests).toBe(A7_LIMITS.launch.requests - 2);
  expect(ctx.observed).toHaveLength(1);
  expect(() => downloadActivity(ctx.activity, scope)).toThrow(/^activity_download_refused$/);
});

test.each(['target', 'wire header', 'final body'] as const)('scans %s before DNS', async member => {
  const token = 'fixture-registered-string-bf939';
  const endpoint = member === 'target' ? `https://fixture.example/${token}` : 'https://fixture.example';
  const requestTurn = member === 'final body' ? { ...turn, system: token } : turn;
  const ctx = setup(endpoint, { requestTurn });
  const preview = ctx.mint();
  ctx.registry.registerLocal('launch', member === 'wire header' ? 'content-length' : token, 'synthetic');
  expect(await dispatch(preview.handle, ctx.state)).toMatchObject({ kind: 'refused' });
  expect(ctx.lookup).not.toHaveBeenCalled();
  expect(ctx.connect).not.toHaveBeenCalled();
  expect(ctx.observed).toHaveLength(0);
  expect(remainingSpend(ctx.launch)).toEqual(A7_LIMITS.launch);
});

const forbidden = [
  ['0.42.0.1', 4], ['127.0.0.1', 4], ['10.0.0.1', 4], ['172.16.12.34', 4], ['192.168.0.1', 4], ['100.64.0.1', 4],
  ['169.254.169.254', 4], ['198.18.0.1', 4], ['240.0.0.1', 4], ['224.0.0.2', 4], ['255.255.255.255', 4],
  ['192.0.2.1', 4], ['198.51.100.1', 4], ['203.0.113.1', 4],
  ['::', 6], ['::1', 6], ['fe80::1', 6], ['fc00::1', 6], ['ff02::1', 6], ['::ffff:127.0.0.1', 6],
  ['64:ff9b::a00:1', 6], ['2002:7f00:1::1', 6], ['2001::1', 6], ['2001:db8::1', 6],
] as const;

test.each(forbidden)('refuses mixed remote DNS responses with %s before the connector', async (address, family) => {
  const ctx = setup('https://fixture.example', { hooks: { lookup: async () => [
    { address: '93.184.216.34', family: 4 }, { address, family },
  ] } });
  expect(await dispatch(ctx.mint().handle, ctx.state)).toMatchObject({ kind: 'refused' });
  expect(ctx.lookup).toHaveBeenCalledWith('fixture.example');
  expect(ctx.connect).not.toHaveBeenCalled();
  expect(ctx.observed).toHaveLength(0);
});

test('remote host resolving only to loopback and localhost resolving outside loopback both refuse', async () => {
  const remote = setup('https://fixture.example');
  const local = setup('http://localhost:39869', { hooks: { lookup: async () => [{ address: '93.184.216.34', family: 4 }] } });
  for (const ctx of [remote, local]) {
    expect(await dispatch(ctx.mint().handle, ctx.state)).toMatchObject({ kind: 'refused' });
    expect(ctx.connect).not.toHaveBeenCalled();
  }
  expect(() => setup('https://192.168.1.1')).toThrow(/^invalid_destination$/);
  expect(() => setup('https://[::ffff:127.0.0.1]')).toThrow(/^invalid_destination$/);
});

test('refuses remote dispatch before DNS if certificate validation was disabled in the environment', async () => {
  const prior = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  try {
    const ctx = setup('https://fixture.example');
    expect(await dispatch(ctx.mint().handle, ctx.state)).toMatchObject({ kind: 'refused' });
    expect(ctx.lookup).not.toHaveBeenCalled();
    expect(ctx.connect).not.toHaveBeenCalled();
  } finally {
    if (prior === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    else process.env.NODE_TLS_REJECT_UNAUTHORIZED = prior;
  }
});

test.each(['redirect', 'encoded', 'large-declared', 'large-stream', 'trickle', 'secret'] as const)(
  'bounds or discards a %s reply without retries', async shape => {
    const marker = 'fixture-reply-credential-ffebca';
    const sawHeaders = deferred<void>();
    const target = localPeer(res => {
      switch (shape) {
        case 'redirect': res.writeHead(302, { location: '/different-target' }); res.end(); break;
        case 'encoded': res.writeHead(200, { 'content-encoding': 'gzip' }); res.end('not-opened'); break;
        case 'large-declared': res.writeHead(200, { 'content-length': A7_LIMITS.request.responseBytes + 1 }); res.flushHeaders(); break;
        case 'large-stream': res.end(Buffer.alloc(A7_LIMITS.request.responseBytes + 1, 65)); break;
        case 'trickle': res.write('{"never":'); sawHeaders.resolve(); break;
        case 'secret': json(res, { ...successReply, choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: marker } }] }); break;
      }
    });
    const port = await peer(target.server);
    const ctx = setup(`http://127.0.0.1:${port}`, { deadlineMs: shape === 'trickle' ? 650 : undefined });
    if (shape === 'secret') ctx.registry.registerLocal('launch', marker, 'synthetic');
    const request = dispatch(ctx.mint().handle, ctx.state);
    if (shape === 'trickle') await Promise.race([sawHeaders.promise, request.then(() => { throw new Error('settled_before_reply'); })]);
    const reply = await request;
    expect(reply.kind).not.toBe('ok');
    expect(target.requests).toHaveLength(1);
    expect(ctx.observed).toHaveLength(1);
    expect(ctx.observed[0].responseBytes).toBeLessThanOrEqual(A7_LIMITS.request.responseBytes);
    expect(JSON.stringify({ reply, observed: ctx.observed })).not.toContain(marker);
  },
);

// Loopback-only fixture certificate and synthetic EC key. Valid 2020–2126 for fixture.example.
const tlsKey = createPrivateKey({ type: 'pkcs8', format: 'der', key: Buffer.from(
  'MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgFNl31PovzwjjdO3xckTcM8SA1X0N8AAOK6QJTpBeukShRANCAARDTY6ATsh4oDAXY68HfRjnBnsSW0Itaeon/p8RdjbJIaHUUfceP1E5GFZa8TQFRuK69gAXEc4sVcurVu7fIhpK',
  'base64',
) }).export({ type: 'pkcs8', format: 'pem' });
const tlsCertificate = new X509Certificate(Buffer.from(
  'MIIBhjCCASygAwIBAgIUSYNGdFEOpyi1TMmlvTa8oGfZ0sQwCgYIKoZIzj0EAwIwGjEYMBYGA1UEAwwPZml4dHVyZS5leGFtcGxlMCAXDTIwMDEwMTAwMDAwMFoYDzIxMjYwMTAxMDAwMDAwWjAaMRgwFgYDVQQDDA9maXh0dXJlLmV4YW1wbGUwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAARDTY6ATsh4oDAXY68HfRjnBnsSW0Itaeon/p8RdjbJIaHUUfceP1E5GFZa8TQFRuK69gAXEc4sVcurVu7fIhpKo04wTDAPBgNVHRMBAf8EBTADAQH/MBoGA1UdEQQTMBGCD2ZpeHR1cmUuZXhhbXBsZTAdBgNVHQ4EFgQUOBCyYeIDHJJjAOJY1gJZvuCVnkYwCgYIKoZIzj0EAwIDSAAwRQIhAPVsKh7p6dCiXgtn8w/vstA5JzAyiBYNp8o2mxwVYbtgAiB2c80f+WHZ6QHUFZ27NpgkiGuaSFLmMs/FUnVsemhoAQ==',
  'base64',
)).toString();

test('uses one validated address, original Host and SNI, and authenticates the original TLS hostname', async () => {
  const sni: string[] = [];
  const fixture = capture(https.createServer({ key: tlsKey, cert: tlsCertificate }, (req, res) => {
    fixture.collect(req, () => json(res, successReply));
  }));
  fixture.server.on('secureConnection', socket => { if (socket.servername) sni.push(socket.servername); });
  const port = await peer(fixture.server);
  const hooks: TestTransportHooks = {
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    connect: () => net.connect({ host: '127.0.0.1', port }),
    ca: Buffer.from(tlsCertificate),
  };
  const correct = setup('https://fixture.example', { hooks });
  const preview = correct.mint();
  expect(await dispatch(preview.handle, correct.state)).toMatchObject({ kind: 'ok' });
  expect(correct.lookup).toHaveBeenCalledTimes(1);
  expect(correct.connect.mock.calls[0][0]).toMatchObject({ host: '93.184.216.34', port: 443, family: 4, autoSelectFamily: false });
  expect(fixture.requests).toMatchObject([{
    headers: { host: 'fixture.example', authorization: `Bearer ${confirmedKey}` }, body: Buffer.from(preview.body),
  }]);
  expect(sni[0]).toBe('fixture.example');
  expect(JSON.stringify(correct.observed)).not.toContain(confirmedKey);
  for (const failure of [
    setup('https://mismatch.example', { hooks }),
    setup('https://fixture.example', { hooks: { ...hooks, ca: undefined } }),
  ]) {
    expect((await dispatch(failure.mint().handle, failure.state)).kind).not.toBe('ok');
    expect(failure.observed).toHaveLength(0);
    expect(remainingSpend(failure.launch)).toEqual(A7_LIMITS.launch);
  }
  expect(fixture.requests).toHaveLength(1);
});

async function childListener(): Promise<{ child: ChildProcess; port: number }> {
  const source = `
    const http = require('node:http');
    const { registerListener } = require('./src/blueprint/ai/listeners');
    const server = http.createServer((_req, res) => { process.stdout.write('unexpected-request\\n'); res.end(); });
    server.listen(0, '127.0.0.1', async () => {
      const port = server.address().port;
      await registerListener(port, { registryDir: process.argv[1] });
      process.stdout.write(String(port) + '\\n');
    });
  `;
  const child = spawn(process.execPath, ['-r', 'ts-node/register/transpile-only', '-e', source, registryDir],
    { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  cleanup.push(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const stopped = once(child, 'exit');
    child.kill();
    await stopped;
  });
  let data = '';
  const line = new Promise<string>(resolve => child.stdout?.on('data', (chunk: Buffer) => {
    data += chunk.toString('utf8');
    if (data.includes('\n')) resolve(data.split('\n')[0]);
  }));
  const port = Number(await Promise.race([line, once(child, 'exit').then(() => { throw new Error('listener_fixture_exited'); })]));
  if (!Number.isSafeInteger(port) || port < 1) throw new Error('invalid_listener_fixture');
  return { child, port };
}

test('excludes two independently bound UI ports before connecting and ignores a stale process registration', async () => {
  const first = await childListener();
  const second = await childListener();
  expect(first.port).not.toBe(second.port);
  for (const { port } of [first, second]) {
    expect(await isListener(port, { registryDir })).toBe(true);
    for (const hostname of ['127.0.0.1', '[::1]']) {
      const ctx = setup(`http://${hostname}:${port}`, { key: confirmedKey });
      expect(await dispatch(ctx.mint().handle, ctx.state)).toMatchObject({ kind: 'refused' });
      expect(ctx.lookup).not.toHaveBeenCalled();
      expect(ctx.connect).not.toHaveBeenCalled();
      expect(ctx.observed).toHaveLength(0);
    }
  }
  const stopped = once(first.child, 'exit');
  first.child.kill();
  await stopped;
  expect(await isListener(first.port, { registryDir })).toBe(false);
  expect(await isListener(second.port, { registryDir })).toBe(true);
});

test('releases only its registration and treats an unavailable registry as unsafe for local dispatch', async () => {
  const release = await registerListener(39869, { registryDir });
  const second = await registerListener(39869, { registryDir });
  await release();
  await release();
  expect(await isListener(39869, { registryDir })).toBe(true);
  await second();
  expect(await isListener(39869, { registryDir })).toBe(false);
  const path = join(registryDir, 'unavailable');
  await fs.writeFile(path, 'fixture');
  const container = registryDir;
  registryDir = path;
  try {
    const ctx = setup('http://127.0.0.1:39869');
    expect(await dispatch(ctx.mint().handle, ctx.state)).toMatchObject({ kind: 'refused' });
    expect(ctx.connect).not.toHaveBeenCalled();
  } finally {
    registryDir = container;
  }
});

test('rechecks the listener registry after lookup and refuses a newly registered port', async () => {
  const target = localPeer();
  const port = await peer(target.server);
  const ctx = setup(`http://localhost:${port}`, { hooks: { lookup: async () => {
    cleanup.push(await registerListener(port, { registryDir }));
    return [{ address: '127.0.0.1', family: 4 }];
  } } });
  expect(await dispatch(ctx.mint().handle, ctx.state)).toMatchObject({ kind: 'refused' });
  expect(ctx.connect).not.toHaveBeenCalled();
  expect(target.requests).toHaveLength(0);
  expect(ctx.observed).toHaveLength(0);
});

test('revokes an in-flight body and keeps the reservation for its possible send', async () => {
  const sent = deferred<http.ServerResponse>();
  const target = localPeer(res => { sent.resolve(res); });
  const port = await peer(target.server);
  const ctx = setup(`http://127.0.0.1:${port}`);
  const request = dispatch(ctx.mint().handle, ctx.state);
  const response = await Promise.race([sent.promise, request.then(() => { throw new Error('settled_before_send'); })]);
  const closed = once(response, 'close');
  ctx.receipts.invalidateRole(ctx.role);
  expect(await request).toMatchObject({ kind: 'refused', code: 'binding_revoked', matchStatus: null, usage: null });
  await closed;
  expect(ctx.observed).toMatchObject([{ receivedReply: false, outcome: 'ambiguous' }]);
  expect(remainingSpend(ctx.launch).requests).toBe(A7_LIMITS.launch.requests - 1);
});

const decisionFixture = decisionFixtures.vendor.local_decisions;

function setupDecision(port: number) {
  const { state, deps, receipts, launch, registry, inputs, observed, activity } = setup('http://127.0.0.1:' + port, { native: true });
  const destination = canonicalDestination({ ...decisionFixture.destination, canonicalBaseUrl: 'http://127.0.0.1:' + port });
  const initial = { role: 'screener', destination, generation: 0 } as const;
  const role = submitKey({ binding: initial, key: '' }, initial, registry);
  if (!role) throw new Error('test_fixture_key_refused');
  const contract = decisionContract('local_decisions');
  if (!contract) throw new Error('missing local decision contract');
  const body = Buffer.from(decisionFixture.requestBytes);
  const expected = { pairId: 'pair-1', requestedModel: destination.requestedModel };
  const baseState = createDispatchState({ ...deps, live: { ...deps.live, rebuild: () => body, turn: () => null } });
  const decisionState = createDecisionDispatchState(baseState, contract, expected, body);
  const mint = () => receipts.mint({
    kind: 'probe', probeKind: 'decision_choice', scope, role,
    sha256: createHash('sha256').update(body).digest('hex'),
    expiresAt: Date.now() + 15_000, maxOutputTokens: 0,
  }, body);
  return { state, baseState, decisionState, contract, expected, mint, receipts, role, inputs, observed, launch, activity, body };
}

test('decision dispatch claims each approved body once and settles actual reported usage', async () => {
  const target = localPeer((res, index) => {
    const fixture = JSON.parse(decisionFixture.responseBytes);
    if (index === 1) fixture.model = 'wrong-model';
    json(res, fixture);
  });
  const ctx = setupDecision(await peer(target.server));
  const first = ctx.mint();
  expect(await dispatch(first.handle, ctx.decisionState)).toEqual({
    ...decisionFixture.expectedAnswer,
    servingIdentityMatch: 'alias_only',
  });
  expect(await dispatch(first.handle, ctx.decisionState)).toEqual({
    ok: false, reason: 'receipt_refused', matchStatus: null, servingIdentityMatch: null, usage: null,
  });
  expect(await dispatch(ctx.mint().handle, ctx.decisionState)).toEqual({
    ok: false, reason: 'wrong_model', matchStatus: 'unrecognized', servingIdentityMatch: 'mismatch', usage: { inputTokens: 20, outputTokens: 12 },
  });
  expect(target.requests).toHaveLength(2);
  for (const request of target.requests) {
    expect(request).toMatchObject({ body: ctx.body, url: '/v1/systemone' });
    expect(request.headers.authorization).toBeUndefined();
  }
  expect(ctx.observed).toMatchObject([
    { role: 'screener', capability: 'decision_choice', matchStatus: 'matched', receivedReply: true,
      outcome: 'ok', reservedTokens: ctx.body.length + 1024, usage: { inputTokens: 20, outputTokens: 12 } },
    { role: 'screener', capability: 'decision_choice', matchStatus: 'unrecognized', receivedReply: true,
      outcome: 'failed', reservedTokens: ctx.body.length + 1024, usage: { inputTokens: 20, outputTokens: 12 } },
  ]);
  expect(readRows(ctx.activity, scope).map(row => row.outcome)).toEqual(['ok', 'invalid_reply']);
  expect(remainingSpend(ctx.launch).estimatedTokens).toBe(A7_LIMITS.launch.estimatedTokens - 64);
});

test('the link-rank reply pattern scan does not apply to other decision features', async () => {
  // PR 3C scans link-rank decision replies for unregistered credential shapes. Discovery and contradiction
  // decisions keep their own checks: an ignored field that merely looks like a key must not cost them the pair.
  const target = localPeer(res => json(res, { ...JSON.parse(decisionFixture.responseBytes), note: 'sk-SyntheticUnregisteredSecretKeyValue123456' }));
  const ctx = setupDecision(await peer(target.server));
  expect(await dispatch(ctx.mint().handle, ctx.decisionState)).toMatchObject({ ok: true, usage: { inputTokens: 20, outputTokens: 12 } });
});

test.each(['request_or_option', 'variable'] as const)('keeps the full decision reservation for %s billing and records usage', async billing => {
  const target = localPeer(res => json(res, JSON.parse(decisionFixture.responseBytes)));
  const ctx = setupDecision(await peer(target.server));
  const state = createDecisionDispatchState(ctx.baseState, { ...ctx.contract, billing }, ctx.expected, ctx.body);
  expect(await dispatch(ctx.mint().handle, state)).toMatchObject({
    ok: true, usage: { inputTokens: 20, outputTokens: 12 },
  });
  expect(ctx.observed).toMatchObject([{ receivedReply: true, usage: { inputTokens: 20, outputTokens: 12 } }]);
  expect(remainingSpend(ctx.launch).estimatedTokens).toBe(A7_LIMITS.launch.estimatedTokens - ctx.body.length - 1024);
});

test('rejects cross-role and wrong-body decision claims before transport', async () => {
  const target = localPeer();
  const ctx = setupDecision(await peer(target.server));
  expect(await dispatch(ctx.mint().handle, ctx.baseState)).toMatchObject({ kind: 'refused', code: 'provider_refused' });
  const wrong = createDecisionDispatchState(ctx.baseState, ctx.contract, ctx.expected, Buffer.from('wrong-body'));
  expect(await dispatch(ctx.mint().handle, wrong)).toEqual({
    ok: false, reason: 'receipt_refused', matchStatus: null, servingIdentityMatch: null, usage: null,
  });
  expect(target.requests).toHaveLength(0);
  expect(ctx.observed).toHaveLength(0);
  expect(remainingSpend(ctx.launch)).toEqual(A7_LIMITS.launch);
});

test('a received decision HTTP error without identity records unavailable and retains its reservation', async () => {
  const target = localPeer(res => json(res, { error: 'fixture-error' }, 503));
  const ctx = setupDecision(await peer(target.server));
  expect(await dispatch(ctx.mint().handle, ctx.decisionState)).toEqual({
    ok: false, reason: 'http_error', matchStatus: 'unavailable', servingIdentityMatch: 'missing', usage: null,
  });
  expect(target.requests).toHaveLength(1);
  expect(ctx.observed).toMatchObject([{ receivedReply: true, matchStatus: 'unavailable', outcome: 'failed' }]);
  expect(remainingSpend(ctx.launch).estimatedTokens).toBe(A7_LIMITS.launch.estimatedTokens - ctx.body.length - 1024);
});

test('a decision timeout records the send without reply status', async () => {
  const target = localPeer(() => undefined);
  const ctx = setupDecision(await peer(target.server));
  ctx.inputs.deadline = Date.now() + 600;
  expect(await dispatch(ctx.mint().handle, ctx.decisionState)).toEqual({
    ok: false, reason: 'timeout', matchStatus: null, servingIdentityMatch: null, usage: null,
  });
  expect(target.requests).toHaveLength(1);
  expect(ctx.observed).toMatchObject([{ receivedReply: false, matchStatus: null, outcome: 'ambiguous' }]);
});

test('declines a decision reply after revocation without awarding it reply status or usage', async () => {
  const waiting = deferred<http.ServerResponse>();
  const target = localPeer(res => waiting.resolve(res));
  const ctx = setupDecision(await peer(target.server));
  const pending = dispatch(ctx.mint().handle, ctx.decisionState);
  const response = await waiting.promise;
  ctx.receipts.invalidateRole(ctx.role);
  json(response, JSON.parse(decisionFixture.responseBytes));
  expect(await pending).toEqual({ ok: false, reason: 'late_reply', matchStatus: null, servingIdentityMatch: null, usage: null });
  expect(target.requests).toHaveLength(1);
  expect(ctx.observed).toMatchObject([{ receivedReply: false, matchStatus: null, usage: null, outcome: 'ambiguous' }]);
});
