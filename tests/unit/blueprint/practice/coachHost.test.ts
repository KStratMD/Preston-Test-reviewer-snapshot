import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { createActivityLog } from '../../../../src/blueprint/ai/activity';
import { createAuthorityStore } from '../../../../src/blueprint/ai/authority';
import { createSecretRegistry } from '../../../../src/blueprint/ai/credentials';
import { canonicalDestination, type RoleBinding } from '../../../../src/blueprint/ai/destination';
import { createDispatchState } from '../../../../src/blueprint/ai/dispatch';
import * as listenerRegistry from '../../../../src/blueprint/ai/listeners';
import { A7_LIMITS } from '../../../../src/blueprint/ai/limits';
import { createPreferences } from '../../../../src/blueprint/ai/preferences';
import { createProbeController } from '../../../../src/blueprint/ai/probes';
import { createReceiptStore, type PreviewHandle } from '../../../../src/blueprint/ai/receipts';
import { createLedger } from '../../../../src/blueprint/ai/spend';
import { createPracticeCoachHost } from '../../../../src/blueprint/practice/coachHost';
import { loadScenarioRepository } from '../../../../src/blueprint/practice/scenario';
import { createPracticeServer } from '../../../../src/blueprint/practice/server';
import { initialState, PracticeStore } from '../../../../src/blueprint/practice/sessions';
import { createLoopbackServer } from '../../../../src/blueprint/standalone/launch';

const model = 'practice-fixture';
const answer = '<strong>Inspect the current criterion.</strong>';
const key = 'TEST-ONLY-practice-secret-63d137';
const question = 'Why did this check fail?';
const ai = '/api/practice/ai/';

function portOf(server: http.Server): number {
  return (server.address() as AddressInfo).port;
}

async function listen(server: http.Server, event = 'listening'): Promise<number> {
  const ready = once(server, event);
  server.listen(0, '127.0.0.1');
  await ready;
  return portOf(server);
}

async function stop(server: http.Server): Promise<void> {
  if (!server.listening) return;
  server.closeAllConnections();
  await new Promise<void>(done => server.close(() => done()));
}

async function eventually(assertion: () => Promise<boolean>): Promise<void> {
  for (let tick = 0; tick < 100; tick++) {
    if (await assertion()) return;
    await new Promise(done => setTimeout(done, 25));
  }
  throw new Error('bounded fixture condition was not reached');
}

type Body = {
  ok?: boolean; error?: string; lesson?: unknown; bytes?: string; generator?: RoleBinding;
  session?: { sessionId: string; epoch: number; revision: number };
  preview?: PreviewHandle; probes?: readonly PreviewHandle[];
  proposal?: { visible: boolean; text: string; provider: string; model: string; handle: string };
};

async function httpCall(port: number, route: string, body?: unknown, extra: Record<string, string | undefined> = {}) {
  const outgoing = body === undefined ? '' : JSON.stringify(body);
  const headers: Record<string, string> = {
    Host: '127.0.0.1:' + port,
    ...(body === undefined ? {} : {
      Origin: 'http://127.0.0.1:' + port, 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(outgoing)),
      'Sec-Fetch-Site': 'same-origin',
    }),
  };
  for (const [name, value] of Object.entries(extra)) {
    if (value === undefined) delete headers[name];
    else headers[name] = value;
  }
  const result = await new Promise<{ status: number; text: string }>((accept, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: route, method: body === undefined ? 'GET' : 'POST', headers, agent: false }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => accept({ status: res.statusCode ?? 0, text }));
    });
    req.setTimeout(5_000, () => req.destroy(new Error('Practice fixture request timed out')));
    req.on('error', reject);
    req.end(outgoing);
  });
  return { ...result, get body(): Body { return JSON.parse(result.text) as Body; } };
}

async function learner(port: number) {
  const home = await httpCall(port, '/');
  const token = home.text.match(/<meta name="practice-token" content="([a-f0-9]{64})">/)?.[1];
  if (!token) throw new Error('expected Practice launch token');
  const headers = { 'X-Practice-Token': token };
  const created = await httpCall(port, '/api/practice/sessions', { scenarioId: 'order-to-cash-discovery', path: 'discovery' }, headers);
  if (created.status !== 200 || !created.body.session) throw new Error('ordinary lesson failed: ' + created.text);
  const opened = created.body.session;
  const authorized = { ...headers, 'X-Practice-Session': opened.sessionId };
  const call = (route: string, body: unknown, more: Record<string, string | undefined> = {}) =>
    httpCall(port, ai + route, body, { ...authorized, ...more });
  const conventional = (route: string, body?: unknown) => httpCall(port,
    '/api/practice/sessions/' + opened.sessionId + (route ? '/' + route : ''), body, authorized);
  return { call, conventional, opened, authorized, startingLesson: created.body.lesson };
}

function createPeer() {
  const received: { text: string; auth: string | undefined; send(): void }[] = [];
  let hold = false;
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const text = Buffer.concat(chunks).toString('utf8');
    const body = JSON.parse(text) as { tools?: unknown; response_format?: unknown };
    const content = body.response_format ? JSON.stringify({ marker: 'blueprint_probe_ok' }) : answer;
    const toolCalls = body.tools ? [{ id: 'fixture', type: 'function', function: { name: 'blueprint_probe', arguments: '{"marker":"blueprint_probe_ok"}' } }] : undefined;
    const send = () => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({
        model,
        choices: [{ index: 0, message: { role: 'assistant', content: toolCalls ? null : content, tool_calls: toolCalls }, finish_reason: toolCalls ? 'tool_calls' : 'stop' }],
        usage: { prompt_tokens: 11, completion_tokens: 7 },
      }));
    };
    received.push({ text, auth: req.headers.authorization, send });
    if (!hold) send();
  });
  return { server, received, hold: () => { hold = true; }, unhold: () => { hold = false; } };
}

let preferencesDirectory: string;
let server: http.Server;
let port: number;
let peer: ReturnType<typeof createPeer>;
let peerPort: number;

beforeEach(async () => {
  preferencesDirectory = await fs.mkdtemp(join(tmpdir(), 'bp-practice-coach-'));
  peer = createPeer();
  peerPort = await listen(peer.server);
  server = createPracticeServer({ coach: { preferencesDirectory, environment: {}, listeners: { registryDir: join(preferencesDirectory, 'listeners') } } });
  port = await listen(server, 'practice-ready');
});

afterEach(async () => {
  await Promise.all([stop(server), stop(peer.server)]);
  await fs.rm(preferencesDirectory, { recursive: true, force: true });
});

function destination(target: number) {
  return { kind: 'openai_compatible', canonicalBaseUrl: 'http://127.0.0.1:' + target + '/v1', requestedModel: model };
}

async function configure(view: Awaited<ReturnType<typeof learner>>, target = peerPort): Promise<RoleBinding> {
  const settings = await view.call('settings', { enabled: true, generator: destination(target) });
  expect(settings.status).toBe(200);
  if (!settings.body.generator) throw new Error('missing configured role');
  return settings.body.generator;
}

async function acknowledge(view: Awaited<ReturnType<typeof learner>>, role: RoleBinding): Promise<void> {
  expect(await view.call('acknowledge', { generation: role.generation, accepted: true })).toMatchObject({ status: 200 });
}

async function preview(view: Awaited<ReturnType<typeof learner>>): Promise<PreviewHandle> {
  const result = await view.call('coach/preview', { question });
  expect(result.status).toBe(200);
  if (!result.body.preview) throw new Error('missing coach preview');
  return result.body.preview;
}

async function recheck(view: Awaited<ReturnType<typeof learner>>): Promise<void> {
  const result = await view.conventional('check', {
    expectedEpoch: view.opened.epoch, expectedRevision: view.opened.revision, taskId: 'record-purpose', answers: { choices: {} },
  });
  expect(result).toMatchObject({ status: 200, body: { session: { epoch: view.opened.epoch } } });
}

test.each<[string, Record<string, string | undefined>]>([
  ['origin', { Origin: 'https://example.invalid' }],
  ['site', { 'Sec-Fetch-Site': 'cross-site' }],
  ['host', { Host: 'example.invalid' }],
  ['session', { 'X-Practice-Session': 'd'.repeat(64) }],
  ['missing session', { 'X-Practice-Session': undefined }],
  ['token', { 'X-Practice-Token': 'a'.repeat(64) }],
  ['missing token', { 'X-Practice-Token': undefined }],
])('the actual Practice guard refuses an invalid %s', async (_label, headers) => {
  const view = await learner(port);
  expect(await view.call('settings', {}, headers)).toMatchObject({ status: 403, body: { ok: false, error: 'practice_ai_refused' } });
  expect((await view.conventional('')).body.lesson).toEqual(view.startingLesson);
  expect(peer.received).toHaveLength(0);
});

test('applies the disabled setting without a destination or a preference write', async () => {
  const view = await learner(port);
  expect(await view.call('settings', { enabled: true })).toMatchObject({ status: 422, body: { error: 'invalid_body' } });
  expect(await view.call('settings', { enabled: false, caps: A7_LIMITS.launch })).toMatchObject({ status: 422, body: { error: 'invalid_body' } });
  for (const remember of [false, true]) {
    expect(await view.call('settings', { enabled: false, remember })).toMatchObject({
      status: 200,
      body: { enabled: false, generator: null, destination: null, keyPresent: false, acknowledged: false, caps: A7_LIMITS.launch },
    });
  }
  await expect(fs.stat(join(preferencesDirectory, 'practice.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await view.call('probes/preview', {})).toMatchObject({ status: 403 });
  expect(peer.received).toHaveLength(0);
});

test('coach and probes require a current learner acknowledgement for the actual destination', async () => {
  const view = await learner(port);
  const role = await configure(view);
  for (const [route, body] of [['coach/preview', { question }], ['probes/preview', {}], ['probes/dispatch', { handle: 'a', sha256: 'f'.repeat(64) }]] as const) {
    expect(await view.call(route, body)).toMatchObject({ status: 403, body: { error: 'acknowledgement_required' } });
  }
  expect(await view.call('acknowledge', { generation: role.generation + 1, accepted: true })).toMatchObject({ status: 403, body: { error: 'acknowledgement_required' } });
  expect(peer.received).toHaveLength(0);
  await acknowledge(view, role);
  const probes = await view.call('probes/preview', {});
  expect(probes).toMatchObject({ status: 200 });
  expect(probes.body.probes).toHaveLength(2);
  expect(peer.received).toHaveLength(0);
  for (const probe of probes.body.probes ?? []) {
    expect(await view.call('probes/dispatch', { handle: probe.handle, sha256: probe.sha256 })).toMatchObject({ status: 200 });
  }
  expect(peer.received.map(entry => entry.text)).toEqual(probes.body.probes?.map(entry => entry.body));
  const pending = await preview(view);
  await configure(view, peerPort === 65535 ? 65534 : peerPort + 1);
  expect(await view.call('coach/dispatch', { handle: pending.handle, sha256: pending.sha256 })).toMatchObject({ status: 403, body: { error: 'acknowledgement_required' } });
  expect(await view.call('probes/preview', {})).toMatchObject({ status: 403, body: { error: 'acknowledgement_required' } });
  expect(peer.received).toHaveLength(2);
});

test('checks the serialized course and search responses even with the Practice host enabled', async () => {
  const view = await learner(port);
  const readCourse = () => httpCall(port, '/api/practice/course', undefined, view.authorized);
  const search = () => httpCall(port, '/api/practice/course/search', { query: 'metadata.evidenceLevel' }, view.authorized);
  expect((await readCourse()).status).toBe(200);
  expect(await search()).toMatchObject({ status: 200, body: { results: [{ id: 'blueprint-schema-fields' }] } });
  const role = await configure(view);
  // Deliberately register a public fixture string also found inside the dynamic course response.
  const collision = 'blueprint-schema-fields';
  expect((await view.call('key', { generation: role.generation, key: collision })).status).toBe(200);
  const refused = await readCourse();
  expect(refused).toMatchObject({ status: 403, body: { error: 'secret_detected' } });
  expect(refused.text).not.toContain(collision);
  expect(await search()).toMatchObject({ status: 403, body: { error: 'secret_detected' } });
  expect(peer.received).toHaveLength(0);
});

test('a direct host caller cannot forge a Practice acknowledgement', async () => {
  const scenario = loadScenarioRepository().latest('order-to-cash-discovery');
  if (!scenario) throw new Error('missing scenario control');
  const store = new PracticeStore();
  const reservation = await store.reserve();
  if (!reservation) throw new Error('missing session reservation');
  const session = store.adopt(reservation, scenario, initialState(scenario), false);
  if (!session) throw new Error('missing live session');
  const now = Date.now;
  const authority = createAuthorityStore();
  const registry = createSecretRegistry(() => undefined);
  const role: RoleBinding = { role: 'generator', destination: canonicalDestination({ ...destination(peerPort), role: 'generator' }), generation: 1 };
  const receipts = createReceiptStore(now, createLedger(A7_LIMITS.launch), authority);
  const activity = createActivityLog(registry);
  const preferences = createPreferences(preferencesDirectory, {}, registry);
  const state = createDispatchState({
    receipts, authority, activity, registry, now,
    live: { current: () => true, rebuild: () => null, turn: () => null, deadline: () => Infinity, disabled: () => false },
    logContext: () => ({ scope: { kind: 'session', app: 'practice', launchId: 'fixture', lifetimeId: 'fixture', sessionId: session.id }, engagementHandle: null }),
  });
  try {
    const probes = createProbeController(state, receipts, { current: () => true, currentAck: authority.currentAck });
    const host = createPracticeCoachHost({ authority, registry, activity, preferences, receipts, state, probes, currentRole: () => role, liveSession: () => session, scenario: () => scenario });
    expect(() => host.previewCoach(session, question, { id: 'forged', sessionId: session.id, role })).toThrow('acknowledgement_required');
    const ack = authority.acknowledge({
      app: 'practice', sessionId: session.id, taskId: session.state.progress.currentTaskId, epoch: 0, evidenceGeneration: 0, inputDigest: '0'.repeat(64),
    }, role);
    expect(() => host.previewCoach(session, question, { ...ack })).toThrow('acknowledgement_required');
    expect(host.previewCoach(session, question, ack)).toHaveProperty('body');
    expect(peer.received).toHaveLength(0);
  } finally { receipts.dispose(); }
});

test('a same-epoch re-check disqualifies both an unsent preview and a reply already in flight', async () => {
  const view = await learner(port);
  await acknowledge(view, await configure(view));
  await recheck(view);
  const stale = await preview(view);
  await recheck(view);
  expect(await view.call('coach/dispatch', { handle: stale.handle, sha256: stale.sha256 })).toMatchObject({ status: 409, body: { error: 'stale_preview' } });
  expect(peer.received).toHaveLength(0);

  const now = await preview(view);
  peer.hold();
  const flight = view.call('coach/dispatch', { handle: now.handle, sha256: now.sha256 });
  await eventually(async () => peer.received.length === 1);
  await recheck(view);
  peer.received[0].send();
  expect(await flight).toMatchObject({ status: 409, body: { error: 'stale_preview' } });
  peer.unhold();

  const fresh = await preview(view);
  const reply = await view.call('coach/dispatch', { handle: fresh.handle, sha256: fresh.sha256 });
  expect(reply).toMatchObject({ status: 200, body: { proposal: { visible: true, text: answer, provider: 'openai_compatible', model, handle: fresh.handle } } });
  expect(peer.received).toHaveLength(2);
  expect(peer.received[1].text).toBe(fresh.body);
  expect(createHash('sha256').update(peer.received[1].text).digest('hex')).toBe(fresh.sha256);
  expect(JSON.parse(peer.received[1].text)).not.toHaveProperty('tools');
  expect(await view.call('keep', { handle: fresh.handle })).toMatchObject({ status: 200 });
  const saved = await view.conventional('save', { expectedEpoch: view.opened.epoch, expectedRevision: view.opened.revision });
  expect(saved.status).toBe(200);
  for (const sentinel of [answer, fresh.handle, fresh.sha256, model, view.opened.sessionId, key]) expect(saved.body.bytes).not.toContain(sentinel);
  expect(await view.call('dismiss', { handle: fresh.handle })).toMatchObject({ status: 200 });
  expect(await view.call('coach/dispatch', { handle: fresh.handle, sha256: fresh.sha256 })).toMatchObject({ status: 409 });
  expect(await view.conventional('release', {})).toMatchObject({ status: 200 });
  expect(await view.call('coach/preview', { question })).toMatchObject({ status: 403 });
  const replacement = await learner(port);
  expect(await replacement.call('coach/preview', { question })).toMatchObject({ status: 403, body: { error: 'acknowledgement_required' } });
});

test('both actual launcher ports are registered and never receive a keyed probe', async () => {
  await stop(server);
  server = createPracticeServer({ coach: { preferencesDirectory, environment: {} } });
  port = await listen(server, 'practice-ready');
  const workbench = createLoopbackServer('workbench');
  const workbenchPort = await listen(workbench, 'workbench-ready');
  const targeted: string[] = [];
  for (const candidate of [server, workbench]) {
    candidate.prependListener('request', req => { if (req.url === '/v1/chat/completions') targeted.push(req.headers.authorization ?? 'missing'); });
  }
  try {
    const view = await learner(port);
    expect(await listenerRegistry.isListener(workbenchPort)).toBe(true);
    expect(await listenerRegistry.isListener(port)).toBe(true);
    for (const target of [port, workbenchPort]) {
      const role = await configure(view, target);
      const keyed = await view.call('key', { generation: role.generation, key });
      expect(keyed.status).toBe(200);
      if (!keyed.body.generator) throw new Error('key update did not return binding');
      await acknowledge(view, keyed.body.generator);
      const test = await view.call('probes/preview', {});
      expect(test.status).toBe(200);
      const probe = test.body.probes?.[0];
      if (!probe) throw new Error('probe fixture missing');
      expect(await view.call('probes/dispatch', { handle: probe.handle, sha256: probe.sha256 })).toMatchObject({ status: 403, body: { error: 'probe_refused' } });
    }
    expect(targeted).toEqual([]);
    expect(peer.received).toHaveLength(0);
    expect((await view.conventional('')).status).toBe(200);
  } finally { await stop(workbench); }
  await eventually(async () => !(await listenerRegistry.isListener(workbenchPort)));
});

test('a Practice launcher serves health only after its listener is registered', async () => {
  jest.useRealTimers();
  const listeners = { registryDir: join(preferencesDirectory, 'pending-listener') };
  const candidate = createPracticeServer({ coach: { preferencesDirectory, environment: {}, listeners } });
  const original = listenerRegistry.registerListener;
  let allowRegistration = () => {};
  const pending = new Promise<void>(resolve => { allowRegistration = resolve; });
  const registration = jest.spyOn(listenerRegistry, 'registerListener').mockImplementationOnce(async (port, options) => {
    await pending;
    return original(port, options);
  });
  const received = jest.fn();
  candidate.on('request', received);
  const ready = once(candidate, 'practice-ready');
  try {
    const candidatePort = await listen(candidate);
    const before = await httpCall(candidatePort, '/health').then(
      response => ({ status: response.status }),
      (error: NodeJS.ErrnoException) => ({ code: error.code }),
    );
    const requestsBeforeRegistration = received.mock.calls.length;
    allowRegistration();
    await ready;
    expect(registration).toHaveBeenCalledWith(candidatePort, listeners);
    expect(await listenerRegistry.isListener(candidatePort, listeners)).toBe(true);
    expect(await httpCall(candidatePort, '/health')).toMatchObject({ status: 200 });
    expect(before).toEqual({ code: 'ECONNRESET' });
    expect(requestsBeforeRegistration).toBe(0);
  } finally {
    allowRegistration();
    await stop(candidate);
    registration.mockRestore();
  }
});

test.each<[string, NodeJS.ProcessEnv]>([
  ['default', {}], ['disabled', { BLUEPRINT_AI: 'off' }], ['unsafe', { NODE_DEBUG_NATIVE: 'fixture' }],
])('an unregistered %s Practice launcher never announces a usable port', async (_state, environment) => {
  const blocked = join(preferencesDirectory, 'not-a-directory');
  await fs.writeFile(blocked, 'synthetic registry failure fixture');
  const candidate = createPracticeServer({ coach: { preferencesDirectory, environment, listeners: { registryDir: blocked } } });
  const ready = jest.fn();
  candidate.on('practice-ready', ready);
  const error = once(candidate, 'error');
  candidate.listen(0, '127.0.0.1');
  try {
    const [cause] = await Promise.race([
      error,
      new Promise<never>((_resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('expected listener refusal')), 900);
        timer.unref();
      }),
    ]);
    expect(cause).toMatchObject({ message: 'listener_registration_failed' });
    expect(candidate.listening).toBe(false);
    expect(ready).not.toHaveBeenCalled();
  } finally { await stop(candidate); }
});

async function incomplete(port: number, route: string, headers: Record<string, string>): Promise<string> {
  return new Promise((accept, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    let response = '';
    socket.setEncoding('utf8');
    socket.setTimeout(4_000, () => socket.destroy(new Error('unsafe Practice did not refuse from headers')));
    socket.on('connect', () => socket.write([
      'POST ' + ai + route + ' HTTP/1.1', 'Host: 127.0.0.1:' + port, 'Origin: http://127.0.0.1:' + port,
      'Content-Type: application/json', 'Transfer-Encoding: chunked', 'Sec-Fetch-Site: same-origin',
      ...Object.entries(headers).map(([name, value]) => name + ': ' + value), '', '4', '{"x',
    ].join('\r\n')));
    socket.on('data', chunk => { response += chunk; });
    socket.on('error', error => { if ((error as NodeJS.ErrnoException).code !== 'ECONNRESET') reject(error); });
    socket.on('close', () => accept(response));
  });
}

test.each(['openai', 'openai_compatible'])('diagnostics-enabled %s launch refuses an unfinished body without consuming it', async kind => {
  const fixture = [
    'require(' + JSON.stringify(require.resolve('ts-node')) + ').register({transpileOnly:true,project:' + JSON.stringify(resolve('tsconfig.dev.json')) + '});',
    'const {createPracticeServer}=require(' + JSON.stringify(resolve('src/blueprint/practice/server.ts')) + ');',
    'const server=createPracticeServer({coach:{preferencesDirectory:' + JSON.stringify(preferencesDirectory)
      + ', listeners:{registryDir:' + JSON.stringify(join(preferencesDirectory, 'diagnostic-listeners')) + '}}});',
    'server.prependListener("request", req=>{if(!req.url.startsWith("/api/practice/ai/"))return;',
    'let reads=0,drains=0;const on=req.on.bind(req),resume=req.resume.bind(req);',
    'req.on=(event,fn)=>{if(event==="data")reads++;return on(event,fn)};',
    'req.resume=()=>{drains++;return resume()};',
    'req.socket.once("close",()=>console.log(JSON.stringify({reads,drains})));});',
    'server.once("practice-ready",()=>console.log(server.address().port));',
    'server.listen(0,"127.0.0.1");',
  ].join('\n');
  const child = spawn(process.execPath, ['--report-on-fatalerror', '-e', fixture], {
    env: { ...process.env, BLUEPRINT_AI_PROVIDER: kind, BLUEPRINT_AI_MODEL: model, BLUEPRINT_AI_BASE_URL: kind === 'openai' ? 'https://api.openai.com' : destination(peerPort).canonicalBaseUrl },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const done = once(child, 'exit');
  const lines = createInterface({ input: child.stdout });
  const output = lines[Symbol.asyncIterator]();
  try {
    const diagnosticPort = Number((await output.next()).value);
    expect(diagnosticPort).toBeGreaterThan(0);
    const view = await learner(diagnosticPort);
    for (const route of ['key', 'probes/dispatch', 'coach/dispatch']) {
      const reply = await incomplete(diagnosticPort, route, view.authorized);
      expect(reply).toMatch(/^HTTP\/1\.1 503/);
      expect(reply).toMatch(/\r\nConnection: close\r\n/i);
      expect(reply).toContain('"unsafe_launch"');
      expect(JSON.parse((await output.next()).value as string)).toEqual({ reads: 0, drains: 0 });
    }
    expect((await view.conventional('')).body.lesson).toEqual(view.startingLesson);
    expect(peer.received).toHaveLength(0);
  } finally {
    lines.close();
    child.kill();
    await done;
  }
}, 25_000);

test('PR 1C coach/preview binds strictly to active task failed criterion, attemptIndex, epoch, and evidenceGeneration, and rejects cross-task or stale attempts', async () => {
  const view = await learner(port);
  const role = await configure(view);
  await acknowledge(view, role);

  const checkAll = await view.conventional('check-all', {
    expectedEpoch: view.opened.epoch,
    expectedRevision: view.opened.revision,
  });
  expect(checkAll.status).toBe(200);
  const body = checkAll.body as {
    session: { epoch: number; coachEvidenceGen: number };
    assessments: Array<{ taskId: string; criteria: Array<{ id: string; status: string }> }>;
  };
  expect(typeof body.session.coachEvidenceGen).toBe('number');
  const activeTaskId = (view.startingLesson as { currentTaskId: string }).currentTaskId;
  const currentAssessment = body.assessments.find(a => a.taskId === activeTaskId)!;
  const otherAssessment = body.assessments.find(a => a.taskId !== activeTaskId)!;
  const failedCriteria = currentAssessment.criteria.filter(c => c.status === 'not_met');
  const failedCriterion = failedCriteria[0]!;
  const otherFailed = otherAssessment.criteria.find(c => c.status === 'not_met')!;
  expect(failedCriterion).toBeTruthy();
  expect(failedCriteria.length).toBeGreaterThanOrEqual(2);
  expect(otherFailed).toBeTruthy();

  const validBinding = {
    taskId: activeTaskId,
    criterionId: failedCriterion.id,
    attemptIndex: 1,
    epoch: body.session.epoch,
    evidenceGeneration: body.session.coachEvidenceGen,
  };
  const okPreview = await view.call('coach/preview', { question, criterion: validBinding });
  expect(okPreview.status).toBe(200);
  const okBody = okPreview.body as { preview: { body: string; sha256: string } };
  expect(okBody.preview.body).toContain('focusCriterionId');
  expect(okBody.preview.body).toContain(failedCriteria[0].id);

  const secondPreview = await view.call('coach/preview', {
    question,
    criterion: { ...validBinding, criterionId: failedCriteria[1].id },
  });
  expect(secondPreview.status).toBe(200);
  const secondBody = secondPreview.body as { preview: { body: string; sha256: string } };
  expect(secondBody.preview.body).toContain(failedCriteria[1].id);
  expect(secondBody.preview.sha256).not.toBe(okBody.preview.sha256);

  // Rejects cross-task Check all criterion, unknown criterion, stale attemptIndex, stale epoch, and stale evidenceGeneration.
  expect((await view.call('coach/preview', {
    question,
    criterion: { ...validBinding, taskId: otherAssessment.taskId, criterionId: otherFailed.id },
  })).status).toBe(403);
  expect((await view.call('coach/preview', {
    question,
    criterion: { ...validBinding, criterionId: 'nonexistent-criterion' },
  })).status).toBe(403);
  expect((await view.call('coach/preview', {
    question,
    criterion: { ...validBinding, attemptIndex: 2 },
  })).status).toBe(409);
  expect((await view.call('coach/preview', {
    question,
    criterion: { ...validBinding, epoch: validBinding.epoch + 1 },
  })).status).toBe(409);
  expect((await view.call('coach/preview', {
    question,
    criterion: { ...validBinding, evidenceGeneration: validBinding.evidenceGeneration + 1 },
  })).status).toBe(409);

  // Re-checking invalidates old evidenceGeneration and requires new attemptIndex + evidenceGeneration.
  const recheckRes = await view.conventional('check', {
    expectedEpoch: body.session.epoch,
    expectedRevision: view.opened.revision,
    taskId: activeTaskId,
    answers: { choices: {} },
  });
  expect(recheckRes.status).toBe(200);
  const afterRecheck = recheckRes.body as typeof body & { session: { revision: number } };
  expect((await view.call('coach/preview', { question, criterion: validBinding })).status).toBe(409);
  expect((await view.call('coach/preview', {
    question,
    criterion: { ...validBinding, attemptIndex: 2, evidenceGeneration: afterRecheck.session.coachEvidenceGen },
  })).status).toBe(200);

  // Stale binding returns 409 even when paired with another criterionId, editing answers marks the latest attempt stale (409), and course reset returns 409.
  expect((await view.call('coach/preview', {
    question,
    criterion: { ...validBinding, criterionId: 'nonexistent-criterion' },
  })).status).toBe(409);

  const firstQuestion = (view.startingLesson as { tasks: Array<{ id: string; questions?: Array<{ id: string; choices?: Array<{ id: string }> }> }> }).tasks.find(t => t.id === activeTaskId)?.questions?.[0];
  expect(firstQuestion?.choices?.[0]?.id).toBeTruthy();
  const edited = await view.conventional('answers', {
    expectedEpoch: afterRecheck.session.epoch,
    expectedRevision: afterRecheck.session.revision,
    taskId: activeTaskId,
    answers: { choices: { [firstQuestion!.id]: firstQuestion!.choices![0].id } },
  });
  expect(edited.status).toBe(200);
  const afterEdit = edited.body as typeof body & { session: { revision: number } };
  expect((await view.call('coach/preview', {
    question,
    criterion: {
      taskId: activeTaskId,
      criterionId: failedCriterion.id,
      attemptIndex: 2,
      epoch: afterEdit.session.epoch,
      evidenceGeneration: afterEdit.session.coachEvidenceGen,
    },
  })).status).toBe(409);

  const resetRes = await view.conventional('reset', {
    expectedEpoch: afterEdit.session.epoch,
    expectedRevision: afterEdit.session.revision,
    mode: 'course',
    confirm: true,
  });
  expect(resetRes.status).toBe(200);
  expect((await view.call('coach/preview', { question, criterion: validBinding })).status).toBe(409);
});
