import './isolatedListenerHome';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import * as diagnostics from '../../../../src/blueprint/ai/diagnostics';
import {
  CALIBRATION_MANIFEST_FORMAT,
  createCalibrationRegistry,
  SERVING_IDENTITY_ATTESTATION_NOTICE,
  type CalibrationRegistry,
  type TrustedCalibrationEntry,
} from '../../../../src/blueprint/ai/calibrationRegistry';
import * as credentials from '../../../../src/blueprint/ai/credentials';
import type { SettledAttempt } from '../../../../src/blueprint/ai/dispatch';
import {
  CALIBRATION_TASK,
  MEASURED_CALIBRATION_QUALITY_EVIDENCE,
  MEASURED_CALIBRATION_RECORD_FORMAT,
} from '../../../../src/blueprint/discovery/calibration';
import { SCREEN_RUBRIC, SCREEN_RUBRIC_DIGEST } from '../../../../src/blueprint/discovery/screening';
import * as listeners from '../../../../src/blueprint/ai/listeners';
import { A7_LIMITS } from '../../../../src/blueprint/ai/limits';
import type { ProbePreview } from '../../../../src/blueprint/ai/probes';
import type { PreviewHandle } from '../../../../src/blueprint/ai/receipts';
import { createEngagement, defaultAuthoringDeps, revisionContentDigest } from '../../../../src/blueprint/engagement/authoring';
import { createBaseline } from '../../../../src/blueprint/engagement/baselines';
import type { EngagementDocument } from '../../../../src/blueprint/engagement/document';
import { serializeEngagement } from '../../../../src/blueprint/engagement/serialize';
import { createLoopbackServer, createLoopbackServerForTest } from '../../../../src/blueprint/standalone/launch';
import { createWorkbenchAiHost, createWorkbenchAiHostForTest, type SessionAction, type ValidatedCapability } from '../../../../src/blueprint/workbench/aiHost';
import { createWorkbenchApi } from '../../../../src/blueprint/workbench/api';
import { encodeAttribution, substantiveDigest } from '../../../../src/blueprint/workbench/aiEvidence';
import { runParserJob } from '../../../../src/blueprint/discovery/extraction/workerJob';
import { ParserWorkerHost } from '../../../../src/blueprint/discovery/extraction/workerHost';
import * as statementChecks from '../../../../src/blueprint/workbench/aiStatementChecks';
import { createWorkbenchServer } from '../../../../src/blueprint/workbench/server';
import { SessionStore } from '../../../../src/blueprint/workbench/sessions';

const settings = '/api/workbench/ai/settings';
const syntheticKey = 'BLUEPRINT-TEST-SENTINEL-ONLY-123';
const preset = {
  BLUEPRINT_AI_PROVIDER: 'openai_compatible',
  BLUEPRINT_AI_BASE_URL: 'http://127.0.0.1:9/v1',
  BLUEPRINT_AI_MODEL: 'synthetic-model',
};

function portOf(server: http.Server): number {
  return (server.address() as AddressInfo).port;
}

async function listen(server: http.Server): Promise<number> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return portOf(server);
}

async function close(server: http.Server): Promise<void> {
  if (!server.listening) return;
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function call(
  port: number, route: string, method = 'GET', body?: unknown, token?: string, headers: Record<string, string> = {},
): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
  const payload = body === undefined ? '' : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, path: route, method, agent: false,
      headers: {
        ...(method === 'POST' ? {
          Origin: 'http://127.0.0.1:' + port, 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(payload)),
        } : {}),
        ...(token ? { 'X-Workbench-Token': token } : {}),
        ...headers,
      },
    }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text, headers: res.headers }));
    });
    req.setTimeout(3_000, () => req.destroy(new Error('Workbench fixture timed out')));
    req.on('error', reject);
    req.end(payload);
  });
}

function launchToken(home: string): string {
  const token = home.match(/<meta name="workbench-token" content="([a-f0-9]{64})">/)?.[1];
  if (!token) throw new Error('missing guarded page bootstrap');
  return token;
}

function headerOnly(port: number, route: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    let response = '';
    socket.setEncoding('utf8');
    socket.setTimeout(3_000, () => socket.destroy(new Error('Workbench did not close incomplete request')));
    socket.on('connect', () => socket.write([
      'POST ' + route + ' HTTP/1.1', 'Host: 127.0.0.1:' + port, 'Origin: http://127.0.0.1:' + port,
      'Content-Type: application/json', 'Content-Length: 4096', '', '',
    ].join('\r\n')));
    socket.on('data', chunk => { response += chunk; });
    socket.on('error', error => {
      if ((error as NodeJS.ErrnoException).code !== 'ECONNRESET') reject(error);
    });
    socket.on('close', () => resolve(response));
  });
}

const originalHome = homedir();
beforeEach(() => jest.useRealTimers());
afterEach(() => jest.restoreAllMocks());

test('synthetic peers use a private listener registry with real refusal and release', async () => {
  const home = homedir();
  expect(home === originalHome).toBe(false);
  expect(path.dirname(home)).toBe(path.resolve(tmpdir()));
  const peer = http.createServer();
  const port = await listen(peer);
  try {
    expect(await listeners.isListener(port)).toBe(false);
    const release = await listeners.registerListener(port, { registryDir: path.join(home, '.blueprint-ai', 'listeners') });
    try {
      expect(await listeners.isListener(port)).toBe(true);
    } finally {
      await release();
    }
    expect(await listeners.isListener(port)).toBe(false);
  } finally {
    await close(peer);
  }
});

test.each([
  ['New', '/api/workbench/sessions'],
  ['Open', '/api/workbench/sessions'],
  ['Import', '/api/workbench/session/import/analyze'],
])('unsafe %s refuses from the headers without reading or draining', async (_operation, route) => {
  jest.spyOn(diagnostics, 'diagnosticsSafe').mockReturnValue(false);
  jest.spyOn(listeners, 'registerListener').mockResolvedValue(async () => undefined);
  const server = createLoopbackServer('workbench');
  const reads = jest.fn();
  const drains = jest.fn();
  server.prependListener('request', req => {
    const on = req.on.bind(req);
    const resume = req.resume.bind(req);
    jest.spyOn(req, 'on').mockImplementation((event, listener) => {
      if (event === 'data') reads();
      return on(event, listener);
    });
    jest.spyOn(req, 'resume').mockImplementation(() => { drains(); return resume(); });
  });

  try {
    const port = await listen(server);
    const home = await call(port, '/');
    expect(home.status).toBe(200);
    expect(home.body).toMatch(/restart/i);
    expect(home.body).not.toMatch(/workbench-token|type="password"|type="file"/i);
    reads.mockClear();
    drains.mockClear();
    const reply = await headerOnly(port, route);
    expect(reply).toMatch(/^HTTP\/1\.1 503/);
    expect(reply).toMatch(/\r\nConnection: close\r\n/i);
    expect(reads).not.toHaveBeenCalled();
    expect(drains).not.toHaveBeenCalled();
  } finally {
    await close(server);
  }
});

test('the actual bound port registers before HTTP requests are served and releases after stop', async () => {
  const release = jest.fn(async () => undefined);
  const registration = deferred<() => Promise<void>>();
  const register = jest.spyOn(listeners, 'registerListener').mockReturnValue(registration.promise);
  const server = createLoopbackServer('workbench');
  const request = jest.fn();
  server.prependListener('request', request);
  try {
    const port = await listen(server);
    expect(register).toHaveBeenCalledTimes(1);
    expect(register.mock.calls[0][0]).toBe(port);
    expect(await headerOnly(port, '/api/workbench/sessions')).toBe('');
    expect(request).not.toHaveBeenCalled();

    registration.resolve(release);
    await registration.promise;
    await new Promise<void>(resolve => setImmediate(resolve));
    expect((await call(port, '/health')).status).toBe(200);
    expect(request).toHaveBeenCalledTimes(1);
  } finally {
    registration.resolve(release);
    await close(server);
  }
  expect(release).toHaveBeenCalledTimes(1);
});

async function sourceLauncher<T>(
  env: NodeJS.ProcessEnv,
  verify: (port: number) => Promise<T>,
): Promise<{ result: T; output: string; errors: string }> {
  const child = spawn(process.execPath, [path.resolve('scripts/blueprint-workbench.cjs')], {
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...preset, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = once(child, 'exit');
  let output = '';
  let errors = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { errors += chunk; });
  let timer: NodeJS.Timeout | undefined;
  let result: T;
  try {
    const port = await new Promise<number>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Source launcher did not become ready')), 15_000);
      child.stdout.on('data', () => {
        const match = /^Workbench: http:\/\/127\.0\.0\.1:(\d+)\//m.exec(output);
        if (match) resolve(Number(match[1]));
      });
      child.once('error', reject);
      child.once('exit', () => reject(new Error('Source launcher exited before ready')));
    });
    result = await verify(port);
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    const force = setTimeout(() => child.kill('SIGKILL'), 2_500);
    try { await exited; } finally { clearTimeout(force); }
  }
  return { result, output, errors };
}

test('the source launcher starts off and only serves guarded POST settings', async () => {
  const { result, output, errors } = await sourceLauncher({}, async port => {
    const home = await call(port, '/');
    const token = launchToken(home.body);
    const read = await call(port, settings, 'POST', { action: 'read' }, token);
    expect(read.status).toBe(200);
    expect(JSON.parse(read.body)).toMatchObject({ ok: true, settings: { enabled: false } });
    for (const [method, overrides, status] of [
      ['GET', {}, 405], ['POST', { Host: 'localhost:' + port }, 403],
      ['POST', { Origin: 'http://example.invalid' }, 403], ['POST', { 'Sec-Fetch-Site': 'cross-site' }, 403],
      ['POST', { 'X-Workbench-Token': 'foreign-token' }, 403], ['POST', { 'Content-Type': 'text/plain' }, 403],
    ] as const) {
      const command = method === 'POST' ? { action: 'read' } : undefined;
      expect((await call(port, settings, method, command, token, overrides)).status).toBe(status);
    }
    return token;
  });
  expect(output).not.toContain(result);
  expect(errors).not.toContain(result);
}, 22_000);

test.each([
  { setting: undefined, available: true },
  { setting: 'off', available: false },
  { setting: 'off ', available: false },
  { setting: ' OFF ', available: false },
])('the source launch switch ($setting) sets AI availability to $available and keeps evidence checks', async ({ setting, available }) => {
  const home = await fs.mkdtemp(path.join(tmpdir(), 'blueprint-ai-kill-switch-'));
  try {
    const preferenceDir = path.join(home, '.blueprint-ai');
    await fs.mkdir(preferenceDir, { mode: 0o700 });
    const preferences = config('http://127.0.0.1:9/v1', 'synthetic-remembered').preferences;
    const savedPath = path.join(preferenceDir, 'workbench.json');
    const saved = JSON.stringify(preferences);
    await fs.writeFile(savedPath, saved, { mode: 0o600 });

    await sourceLauncher({ BLUEPRINT_AI: setting, HOME: home, USERPROFILE: home }, async port => {
      const front = await call(port, '/');
      expect(front.status).toBe(200);
      expect(front.body.includes('name="workbench-ai"')).toBe(available);
      const token = launchToken(front.body);
      expect((await call(port, settings, 'POST', { action: 'read' }, token)).status).toBe(available ? 200 : 404);
      if (!available) {
        expect((await call(port, settings, 'POST', config('http://127.0.0.1:9/v1'), token)).status).toBe(404);
        expect((await call(port, '/api/workbench/ai/probes/dispatch', 'POST', {}, token)).status).toBe(404);
      }

      const ordinary = await call(port, '/api/workbench/sessions', 'POST', {
        create: { title: 'Synthetic offline draft', customerRef: 'synthetic', profile: 'business_only', responsibleStaffRole: 'staff' },
      }, token);
      expect(ordinary.status).toBe(200);
      const draft = JSON.parse(ordinary.body) as { session: { sessionId: string }; mutationEpoch: number };
      expect(draft).toMatchObject({ aiIdentifiersEligible: true, aiEvidenceWarnings: [] });
      const id = draft.session.sessionId;
      const consent = await call(port, '/api/workbench/sessions/' + id + '/ai/consent', 'POST', { action: 'revoke' }, token, {
        'X-Workbench-Session': id, 'X-Workbench-Epoch': String(draft.mutationEpoch),
      });
      expect(consent.status).toBe(available ? 200 : 404);
    });
    expect(await fs.readFile(savedPath, 'utf8')).toBe(saved);
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
}, 22_000);

test('the source launcher discards a deprecated key and shows only key presence', async () => {
  const { result, output, errors } = await sourceLauncher({ BLUEPRINT_AI_API_KEY: syntheticKey }, async port => {
    const home = await call(port, '/');
    const token = launchToken(home.body);
    const reply = await call(port, settings, 'POST', { action: 'read' }, token);
    expect(reply.status).toBe(200);
    expect(JSON.parse(reply.body)).toMatchObject({
      ok: true,
      settings: { enabled: false, generator: { keyPresent: false } },
    });
    return { home: home.body, reply: reply.body };
  });
  expect(result.home + result.reply + output).toMatch(/keys must be entered/i);
  expect(JSON.stringify(result) + output + errors).not.toContain(syntheticKey);
}, 22_000);

test('the unsafe source launcher refuses keyless local probes and key submission', async () => {
  const { result, output, errors } = await sourceLauncher({ NODE_DEBUG_NATIVE: 'blueprint-fixture' }, async port => {
    const home = await call(port, '/');
    expect(home.body).toMatch(/restart/i);
    expect(home.body).not.toContain('workbench-token');
    const probe = await call(port, '/api/workbench/ai/probes/preview', 'POST', {});
    const key = await call(port, '/api/workbench/ai/key', 'POST', { key: syntheticKey });
    expect([probe.status, key.status]).toEqual([503, 503]);
    return home.body + probe.body + key.body;
  });
  expect(result + output + errors).not.toContain(syntheticKey);
}, 22_000);

type GeneratorView = {
  kind: string; requestedModel: string; canonicalBaseUrl: string; generation: number; keyPresent: boolean;
};
type SettingsView = { enabled: boolean; generator: GeneratorView; screener?: GeneratorView };
type HostContext = Awaited<ReturnType<typeof guardedHost>>;

async function guardedHost(options: {
  throwAtSink?: string;
  diagnosticsSafe?: boolean;
  calibrationRegistry?: CalibrationRegistry;
  beforePhysicalSend?: (attemptId: number) => void;
} = {}) {
  const folder = await fs.mkdtemp(path.join(tmpdir(), 'blueprint-workbench-ai-'));
  const store = new SessionStore();
  const token = randomBytes(32).toString('hex');
  const observeSettlement = jest.fn<void, [SettledAttempt]>();
  const observeValidation = jest.fn<void, [ValidatedCapability]>();
  const diagnosticsSafe = options.diagnosticsSafe ?? true;
  const baseLaunch = {
    store, launchToken: token, diagnosticsSafe, preferencesDirectory: folder, environment: {},
    observeSettlement, observeValidation,
    ...(options.beforePhysicalSend ? { beforePhysicalSend: options.beforePhysicalSend } : {}),
  };
  const host = options.calibrationRegistry
    ? createWorkbenchAiHostForTest({ ...baseLaunch, calibrationRegistry: options.calibrationRegistry })
    : createWorkbenchAiHost(baseLaunch);
  const onCheckFailure = jest.fn();
  const api = createWorkbenchApi({
    onCheckFailure, store, aiHost: options.throwAtSink ? { ...host, allowsWorkbenchSink(message) {
      if (message.sink === options.throwAtSink) throw new Error('private exception text');
      return host.allowsWorkbenchSink(message);
    } } : host, authoring: defaultAuthoringDeps, now: () => new Date().toISOString(),
    runner: { run: async () => { throw new Error('Unexpected compute'); }, terminateFor: async () => undefined },
  });
  const server = createWorkbenchServer({ api, diagnosticsSafe, ai: { launchToken: token, host } });
  try {
    const port = await listen(server);
    return {
      host, api, store, onCheckFailure, observeValidation, observeSettlement, folder,
      get: (route: string, headers?: Record<string, string>) => call(port, route, 'GET', undefined, token, headers),
      post: (route: string, body: unknown, overrides?: Record<string, string>) => call(port, route, 'POST', body, token, overrides),
      upload: (route: string, name: string, bytes: Buffer, overrides: Record<string, string> = {}) => new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = http.request({
          host: '127.0.0.1', port, path: route, method: 'POST', agent: false,
          headers: {
            Origin: 'http://127.0.0.1:' + port, 'Sec-Fetch-Site': 'same-origin', 'X-Workbench-Token': token,
            'Content-Type': 'application/octet-stream', 'Content-Length': String(bytes.length),
            'X-Blueprint-Size': String(bytes.length), 'X-Blueprint-Filename': encodeURIComponent(name), ...overrides,
          },
        }, res => {
          let text = '';
          res.setEncoding('utf8');
          res.on('data', chunk => { text += chunk; });
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text }));
        });
        req.setTimeout(3_000, () => req.destroy(new Error('Workbench upload timed out')));
        req.on('error', reject);
        req.end(bytes);
      }),
      async dispose() { await close(server); await fs.rm(folder, { recursive: true, force: true }); },
    };
  } catch (error) {
    await close(server);
    await fs.rm(folder, { recursive: true, force: true });
    throw error;
  }
}

async function openSession(context: HostContext, document?: EngagementDocument) {
  const opened = await context.post('/api/workbench/sessions', document ? {
    fileBase64: Buffer.from(serializeEngagement(document, '2026-11-30T12:00:00.000Z')).toString('base64'),
  } : {
    create: { title: 'Synthetic', customerRef: 'synthetic', profile: 'business_only', responsibleStaffRole: 'staff' },
  });
  expect(opened.status).toBe(200);
  const body = JSON.parse(opened.body) as {
    session: { sessionId: string }; document: EngagementDocument; snapshot: unknown; mutationEpoch: number;
    cleanupToken: string; releaseGuard: string;
  };
  const id = body.session.sessionId;
  const headers = { 'X-Workbench-Session': id, 'X-Workbench-Epoch': String(body.mutationEpoch) };
  return { ...body, id, headers, ai: '/api/workbench/sessions/' + id + '/ai/' };
}

test('repairs AI notes and visibility in reviewed steps, while checking each exact internal export snapshot', async () => {
  const context = await guardedHost();
  const layout = jest.spyOn(statementChecks, 'lookupStatementCheck').mockReturnValue(() => []);
  try {
    const doc = createEngagement(defaultAuthoringDeps, {
      title: 'Synthetic evidence', customerRef: 'synthetic', profile: 'business_only', responsibleStaffRole: 'staff',
    });
    const target = { type: 'follow_up', id: 'fu_1234567890abcdef' } as const;
    const attribution = { type: 'evidence', id: 'ev_9876543210abcdef' } as const;
    doc.discovery.followUps.push({
      id: target.id, status: 'active', text: 'Private synthetic follow-up', ownerRole: 'staff', state: 'open', condition: 'Next review',
    });
    doc.scope.requirements.push({
      id: 'req_1234567890abcdef', status: 'active', shareable: true, externalAlias: 'x-000000000001',
      statement: 'Shareable fixture requirement', kind: 'business', sourceResponseIds: [],
    });
    const acceptedDigest = substantiveDigest(doc, target);
    if (!acceptedDigest) throw new Error('invalid synthetic fixture');
    doc.evidence.push({
      id: attribution.id, status: 'retired', retiredReason: 'Retired using an earlier Workbench',
      ...encodeAttribution({
        feature: 'verification', statementVersion: 1, usedD3: false, label: 'inferred', target, acceptedDigest,
        statement: 'blueprint-ai-verification:v1:false:Private%20synthetic%20attribution',
        generator: { kind: 'openai_compatible', canonicalBaseUrl: 'http://127.0.0.1:9/v1', requestedModel: 'synthetic', match: 'matched' },
        screener: null, requestDigest: 'a'.repeat(64), consentId: 'missing-synthetic-consent',
      }),
    });
    const old = createBaseline(doc, defaultAuthoringDeps);
    if (!old.ok) throw new Error('invalid old baseline fixture: ' + old.message);
    const opened = await openSession(context, old.document);
    const revision = () => context.store.getLive(opened.id)?.document.revision.number;
    const current = async () => {
      const result = await context.get('/api/workbench/session', opened.headers);
      expect(result.status).toBe(200);
      const body = JSON.parse(result.body) as {
        document: EngagementDocument; snapshot: unknown; aiEvidenceWarnings: { label: string }[];
      };
      return { ...body, expectedRevision: body.document.revision.number, expectedSnapshot: body.snapshot };
    };
    const internal = async (baselineId: string) => {
      const { expectedRevision, expectedSnapshot } = await current();
      return context.post('/api/workbench/session/packages', {
        expectedRevision, expectedSnapshot, baselineId, audience: 'internal_full',
      }, opened.headers);
    };
    const freeze = async () => {
      const { expectedRevision, expectedSnapshot } = await current();
      return context.post('/api/workbench/session/baseline', { expectedRevision, expectedSnapshot }, opened.headers);
    };
    const repair = async (mode: 'repair_notes' | 'restore_visibility') => {
      const { expectedRevision } = await current();
      const shown = await context.post(opened.ai + 'repairs/preview', {
        mode, attributions: [attribution], revision: expectedRevision,
      }, opened.headers);
      expect(shown.status).toBe(200);
      const { handle, changes } = JSON.parse(shown.body) as { handle: string; changes: unknown[] };
      expect(changes).toHaveLength(1);
      expect(revision()).toBe(expectedRevision);
      const commit = opened.ai + 'repairs/commit';
      expect((await context.post(commit, { handle, status: 'active' }, opened.headers)).status).toBe(422);
      expect((await context.post(commit, { handle }, opened.headers)).status).toBe(200);
      expect((await context.post(commit, { handle }, opened.headers)).status).toBe(403);
      expect(revision()).toBe(expectedRevision + 1);
    };

    expect((await current()).aiEvidenceWarnings).toContainEqual(expect.objectContaining({ label: 'Saved AI consent is missing' }));
    const blockedFreeze = await freeze();
    expect(blockedFreeze.status).toBe(422);
    expect(JSON.parse(blockedFreeze.body)).toMatchObject({ ok: false, error: 'ai_evidence_visibility_required' });
    expect(await internal(old.baseline.id)).toMatchObject({ status: 422, body: JSON.stringify({ ok: false, error: 'ai_evidence_visibility_required' }) });
    const { expectedRevision, expectedSnapshot } = await current();
    const external = await context.post('/api/workbench/session/packages', {
      expectedRevision, expectedSnapshot, audience: 'external_review', baselineId: old.baseline.id,
    }, opened.headers);
    expect(external.status).toBe(200);
    expect(external.body).toContain('Shareable fixture requirement');
    for (const privateText of ['Private synthetic', 'Private%20synthetic', 'missing-synthetic-consent', attribution.id]) {
      expect(external.body).not.toContain(privateText);
    }
    expect(await context.post('/api/workbench/session/packages', {
      expectedRevision, expectedSnapshot, audience: 'external_review', baselineId: 'bl_0000000000000000',
    }, opened.headers)).toMatchObject({ status: 422, body: JSON.stringify({ ok: false, error: 'Package request failed' }) });

    await repair('repair_notes');
    expect((await current()).document.evidence[0]).toMatchObject({
      status: 'retired', limitations: 'Saved AI consent is missing',
    });
    expect((await freeze()).status).toBe(422);
    await repair('restore_visibility');
    const repaired = await current();
    expect(repaired.document.evidence[0]).toMatchObject({
      id: attribution.id, status: 'active', sourceRef: doc.evidence[0].sourceRef, limitations: 'Saved AI consent is missing',
    });
    expect(repaired.document.evidence[0].retiredReason).toBeUndefined();
    expect(repaired.document.history.baselines[0]).toEqual(old.baseline);
    const newBaseline = await freeze();
    expect(newBaseline.status).toBe(200);
    const result = JSON.parse(newBaseline.body) as { baseline: { id: string }; document: EngagementDocument };
    expect(result.document.revision.parentDigest).toBe(revisionContentDigest(repaired.document));
    expect((await internal(old.baseline.id)).status).toBe(422);
    const ready = await internal(result.baseline.id);
    expect(ready.status).toBe(200);
    expect(ready.body).toContain('Private%20synthetic%20attribution');
    expect(ready.body).toContain('Saved AI consent is missing');
    const beforeEdit = await current();
    const editor = { expectedRevision: beforeEdit.expectedRevision, expectedSnapshot: beforeEdit.expectedSnapshot };
    const forbidden = await context.post('/api/workbench/session/edit', {
      ...editor, edit: { op: 'update_record', type: 'evidence', id: attribution.id, patch: { limitations: 'False operator note' } },
    }, opened.headers);
    expect(forbidden.status).toBe(422);
    expect((await current()).document).toEqual(beforeEdit.document);
    const changed = await context.post('/api/workbench/session/edit', {
      ...editor, edit: { op: 'update_record', type: target.type, id: target.id, patch: { text: 'Edited synthetic follow-up' } },
    }, opened.headers);
    expect(changed.status).toBe(200);
    const edited = await current();
    expect(edited.document.revision.number).toBe(beforeEdit.expectedRevision + 1);
    expect(edited.document.revision.parentDigest).toBe(revisionContentDigest(beforeEdit.document));
    expect(edited.document.evidence[0].limitations).toContain('Supports an earlier version of the target record');
    expect(edited.document.history).toEqual(beforeEdit.document.history);
    expect((await internal(result.baseline.id)).body).not.toContain('Supports an earlier version of the target record');
    const reopened = await openSession(context, result.document);
    const read = await context.get('/api/workbench/session', reopened.headers);
    expect(read.body).toContain('Saved AI consent is missing');
    expect((await context.post(settings, config('http://127.0.0.1:9/v1'))).status).toBe(200);
    const grant = consent(keyBinding(await settingsView(context)));
    expect((await context.post(reopened.ai + 'consent', {
      ...grant, features: [{ feature: 'verification', roles: ['generator'], dataClasses: ['D2'], optIns: [] }],
    }, reopened.headers)).status).toBe(200);
    const rebuild = () => ({
      system: 'Synthetic verification', maxOutputTokens: 64,
      messages: [{ role: 'user' as const, blocks: [{ id: 'fixture', text: 'Synthetic projection', untrusted: true as const }] }],
    });
    context.host.registerSessionAction('verification/affected', async (_req, _session, _command, gate) =>
      gate.previewSingleCall('verification', rebuild, [target]));
    context.host.registerSessionAction('verification/control', async (_req, _session, _command, gate) =>
      gate.previewSingleCall('verification', rebuild, [{ type: 'requirement', id: 'req_1234567890abcdef' }]));
    expect((await context.post(reopened.ai + 'verification/affected', {}, reopened.headers)).status).toBe(403);
    expect((await context.post(reopened.ai + 'verification/control', {}, reopened.headers)).status).toBe(200);
    expect(context.observeSettlement).not.toHaveBeenCalled();
  } finally {
    layout.mockRestore();
    await context.dispose();
  }
});

test('RF2 refuses a decoded save download containing a replaced key before staging the save', async () => {
  const context = await guardedHost();
  try {
    const session = await openSession(context);
    const nested = Buffer.from(Buffer.from(syntheticKey, 'utf8').toString('base64'), 'utf8').toString('base64');
    const edited = await context.post('/api/workbench/session/edit', {
      expectedRevision: session.document.revision.number, expectedSnapshot: session.snapshot,
      edit: { op: 'set_context', patch: { purpose: 'Synthetic archived note ' + nested } },
    }, session.headers);
    expect(edited.status).toBe(200);
    const { snapshot } = JSON.parse(edited.body) as { snapshot: unknown };
    expect((await context.post(settings, config('http://127.0.0.1:9/v1'))).status).toBe(200);
    const keyPath = '/api/workbench/ai/key';
    for (const key of [syntheticKey, 'BLUEPRINT-ROTATED-TEST-KEY-ONLY-987']) {
      expect((await context.post(keyPath, { action: 'set', binding: keyBinding(await settingsView(context)), key })).status).toBe(200);
    }
    const live = context.store.getLive(session.id);
    const original = live?.document;
    for (let attempt = 0; attempt < 2; attempt++) {
      const refused = await context.post('/api/workbench/session/save', { expectedSnapshot: snapshot }, session.headers);
      expect(refused.status).toBe(422);
      expect(refused.body).not.toMatch(/file|pending|base64/);
      expect(refused.body).not.toContain(syntheticKey);
      expect(refused.body).not.toContain(nested);
      expect(live?.document).toBe(original);
    }
    const clean = await openSession(context);
    expect((await context.post('/api/workbench/session/save', { expectedSnapshot: clean.snapshot }, clean.headers)).status).toBe(200);
  } finally {
    await context.dispose();
  }
});

test('the creation envelope and matching release may carry local credentials only in their authorized fields', async () => {
  const context = await guardedHost();
  try {
    const session = await openSession(context);
    expect(session.cleanupToken).toMatch(/^[a-f0-9]{64}$/);
    for (const purpose of [session.id, session.cleanupToken]) {
      const edit = await context.post('/api/workbench/session/edit', {
        expectedRevision: session.document.revision.number, expectedSnapshot: session.snapshot,
        edit: { op: 'set_context', patch: { purpose } },
      }, session.headers);
      expect(edit.status).toBe(422);
      expect(edit.body).not.toContain(purpose);
      expect(context.store.getLive(session.id)?.document).toEqual(session.document);
    }
    const other = await openSession(context);
    const wrongRelease = await context.post('/api/workbench/session/release', { cleanupToken: other.cleanupToken }, session.headers);
    expect(wrongRelease.status).toBeGreaterThanOrEqual(400);
    expect(wrongRelease.body).not.toContain(other.cleanupToken);
    expect((await context.post('/api/workbench/session/release', { cleanupToken: other.cleanupToken }, other.headers)).status).toBe(200);
  } finally {
    await context.dispose();
  }
});

test('a registered key matching a fixed HTTP error code is withheld at the reply boundary', async () => {
  const context = await guardedHost();
  try {
    const session = await openSession(context);
    expect((await context.post(settings, config('http://127.0.0.1:9/v1'))).status).toBe(200);
    for (const key of ['ai_request_refused', 'secret_detected']) {
      expect((await context.post('/api/workbench/ai/key', {
        action: 'set', binding: keyBinding(await settingsView(context)), key,
      })).status).toBe(200);
    }
    const obsolete = await context.post(session.ai + 'consent', { action: 'revoke' }, {
      ...session.headers, 'X-Workbench-Epoch': '99',
    });
    expect(obsolete).toMatchObject({ status: 403, body: '{"ok":false}' });
    const rejected = await context.post('/api/workbench/session/edit', { text: 'secret_detected' }, session.headers);
    expect(rejected).toMatchObject({ status: 422, body: '{"ok":false}' });
  } finally { await context.dispose(); }
});

test('routes only canonical registered actions through the launch and session guards', async () => {
  const context = await guardedHost();
  const second = await guardedHost();
  try {
    const opened = await openSession(context);
    const action = jest.fn<ReturnType<SessionAction>, Parameters<SessionAction>>(async (_request, session, command, gate) => {
      if (JSON.stringify(command) !== '{}') throw new Error('invalid command');
      return gate.transition(live => ({ revision: live.document.revision.number, same: live === session }));
    });
    context.host.registerSessionAction('fixture/selection/preview', action);
    second.host.registerSessionAction('fixture/selection/preview', action);
    for (const name of ['fixture/selection/preview', 'mapping/selection/preview', 'activity/download', 'uploads', 'Mapping/send', '/mapping', 'mapping/%2f', 'mapping//send']) {
      expect(() => context.host.registerSessionAction(name, action)).toThrow();
    }
    const route = opened.ai + 'fixture/selection/preview';
    const rejectedHeaders: Record<string, string>[] = [
      { Host: 'invalid.test' }, { Origin: 'http://invalid.test' }, { 'Sec-Fetch-Site': 'cross-site' },
      { 'X-Workbench-Token': 'other-launch' }, { 'X-Workbench-Session': '0'.repeat(64) },
      { 'X-Workbench-Epoch': '999' }, { 'X-Workbench-Epoch': '' }, { 'Content-Type': 'text/plain' },
    ];
    for (const bad of rejectedHeaders) {
      expect((await context.post(route, {}, { ...opened.headers, ...bad })).status).toBeGreaterThanOrEqual(400);
    }
    expect((await context.get(route, opened.headers)).status).toBe(405);
    for (const suffix of ['fixture/selection%2fpreview', 'fixture/selection/preview/', 'fixture/Selection/preview', 'report-validation']) {
      expect((await context.post(opened.ai + suffix, {}, opened.headers)).status).toBe(404);
    }
    expect((await second.post(route, {}, opened.headers)).status).toBe(403);
    expect((await context.api.handle({
      method: 'POST', path: route, sessionId: opened.id, mutationEpoch: 0, body: { approved: true },
    })).status).toBe(403);
    expect(action).not.toHaveBeenCalled();
    expect((await context.post(route, { validation: 'valid_feature', attemptIds: [1] }, opened.headers)).status).toBe(403);
    expect(context.observeValidation).not.toHaveBeenCalled();
    expect(await context.post(route, {}, opened.headers)).toMatchObject({
      status: 200, body: JSON.stringify({ revision: opened.document.revision.number, same: true }),
    });
  } finally {
    await Promise.all([context.dispose(), second.dispose()]);
  }
});

test('same engagement replacement succeeds during a pending session action and refuses its late mutation', async () => {
  const context = await guardedHost();
  const arrived = deferred<void>();
  const reply = deferred<void>();
  try {
    const opened = await openSession(context);
    const installed = jest.fn();
    context.host.registerSessionAction('mapping/run', async (_request, _session, _command, gate) => {
      arrived.resolve();
      await reply.promise;
      return gate.transition(live => { installed(live); return { ok: true }; });
    });
    const pending = context.post(opened.ai + 'mapping/run', {}, opened.headers);
    try {
      await Promise.race([arrived.promise, pending.then(() => { throw new Error('action was not admitted'); })]);
      const replacement = structuredClone(opened.document);
      replacement.context.title = 'Replacement';
      const native = serializeEngagement(replacement, '2026-11-30T12:00:00.000Z');
      const analyzed = await context.post('/api/workbench/session/import/analyze', {
        fileBase64: Buffer.from(native).toString('base64'), expectedSnapshot: opened.snapshot,
      }, opened.headers);
      expect(analyzed.status).toBe(200);
      const { analysisId, snapshot, releaseGuard } = JSON.parse(analyzed.body) as {
        analysisId: string; snapshot: unknown; releaseGuard: string;
      };
      const replaced = await context.post('/api/workbench/session/import/apply', {
        mode: 'replace', confirmUnsaved: true, analysisId, expectedSnapshot: snapshot, expectedRelease: releaseGuard,
      }, opened.headers);
      expect(replaced.status).toBe(200);
      expect(context.store.getLive(opened.id)?.document).toMatchObject({
        engagementId: opened.document.engagementId, context: { title: 'Replacement' },
      });
    } finally {
      reply.resolve();
      expect((await pending).status).toBe(403);
    }
    expect(installed).not.toHaveBeenCalled();
    expect(context.observeValidation).not.toHaveBeenCalled();
  } finally {
    await context.dispose();
  }
});

function generatorPreference(base: string, model = 'synthetic-model') {
  return { kind: 'openai_compatible', requestedModel: model, canonicalBaseUrl: base };
}

function config(base: string, model?: string) {
  return { action: 'apply', enabled: true, preferences: { generator: generatorPreference(base, model), caps: A7_LIMITS.launch } };
}

async function settingsView(context: HostContext): Promise<SettingsView> {
  const response = await context.post(settings, { action: 'read' });
  expect(response.status).toBe(200);
  return (JSON.parse(response.body) as { settings: SettingsView }).settings;
}

function keyBinding(view: SettingsView) {
  const { kind, generation, canonicalBaseUrl } = view.generator;
  return { role: 'generator', kind, generation, canonicalBaseUrl };
}

test('binds keys to the displayed generation, rejects credential-bearing config and saves only preferences', async () => {
  const context = await guardedHost();
  const keyPath = '/api/workbench/ai/key';
  const base = 'http://127.0.0.1:3211/v1';
  const firstKey = 'synthetic-only-key-one-456';
  const staleKey = 'synthetic-only-key-two-789';
  try {
    expect((await context.post(settings, config(base))).status).toBe(200);
    const old = await settingsView(context);
    const bound = await context.post(keyPath, { action: 'set', binding: keyBinding(old), key: firstKey });
    expect(bound.status).toBe(200);
    expect(bound.body).not.toContain(firstKey);
    const withKey = await settingsView(context);
    expect(withKey.generator).toMatchObject({ generation: old.generator.generation + 1, keyPresent: true });
    expect(JSON.stringify(withKey)).not.toContain(firstKey);

    const sensitiveConfig = await context.post(settings, config(base, firstKey));
    expect(sensitiveConfig.status).toBe(422);
    expect(sensitiveConfig.body).not.toContain(firstKey);
    expect(await settingsView(context)).toEqual(withKey);

    expect((await context.post(settings, { action: 'save' })).status).toBe(200);
    const saved = await fs.readFile(path.join(context.folder, 'workbench.json'), 'utf8');
    expect(JSON.parse(saved)).toEqual({ generator: generatorPreference(base), caps: A7_LIMITS.launch });
    expect(saved).not.toContain(firstKey);

    expect((await context.post(settings, config(base, 'replacement-model'))).status).toBe(200);
    const replacement = await settingsView(context);
    expect(replacement.generator.keyPresent).toBe(false);
    const stale = await context.post(keyPath, { action: 'set', binding: keyBinding(withKey), key: staleKey });
    expect(stale.status).toBe(409);
    expect(stale.body).not.toContain(staleKey);
    expect(await settingsView(context)).toEqual(replacement);
  } finally {
    await context.dispose();
  }
});

async function syntheticProbePeer() {
  const received: string[] = [];
  const server = http.createServer((req, res) => {
    let text = '';
    req.setEncoding('utf8');
    req.on('data', chunk => { text += chunk; });
    req.on('end', () => {
      received.push(text);
      const request = JSON.parse(text) as { model: string; questions?: Record<string, unknown> };
      if (req.url === '/v1/systemone' && request.questions) {
        const [pair] = Object.keys(request.questions);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          model: request.model, answers: { [pair]: { type: 'choice', choice: 'supports_text',
            probabilities: { supports_text: 0.7, contradicts_text: 0.1, does_not_address: 0.05, insufficient_context: 0.15 } } },
          usage: { input_tokens: 12, output_tokens: 5 },
        }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        model: request.model,
        choices: [{
          finish_reason: 'tool_calls',
          message: {
            role: 'assistant', content: null,
            tool_calls: [{
              id: 'synthetic-probe', type: 'function',
              function: { name: 'blueprint_probe', arguments: JSON.stringify({ marker: 'blueprint_probe_ok' }) },
            }],
          },
        }],
        usage: { prompt_tokens: 12, completion_tokens: 5 },
      }));
    });
  });
  const port = await listen(server);
  return { received, base: 'http://127.0.0.1:' + port + '/v1', dispose: () => close(server) };
}

test('a successful decision probe identifies its validated decision attempt for acceptance evidence', async () => {
  const context = await guardedHost();
  const peer = await syntheticProbePeer();
  try {
    const input = config(peer.base);
    expect((await context.post(settings, {
      ...input, preferences: { ...input.preferences,
        screener: { kind: 'local_decisions', canonicalBaseUrl: peer.base, requestedModel: 'synthetic-decision' } },
    })).status).toBe(200);
    const prepared = await context.post('/api/workbench/ai/probes/preview', {});
    const decision = (JSON.parse(prepared.body) as { previews: ProbePreview[] }).previews.find(value => value.probeKind === 'decision_choice');
    if (!decision) throw new Error('Missing decision probe');
    const approved = await context.post('/api/workbench/ai/probes/dispatch', { handle: decision.handle, sha256: decision.sha256 });
    expect(JSON.parse(approved.body)).toMatchObject({ status: 'ok', probeKind: 'decision_choice' });
    const [attempt] = context.observeSettlement.mock.calls[0];
    expect(attempt).toMatchObject({ role: 'screener', capability: 'decision_choice', outcome: 'ok' });
    expect(context.observeValidation.mock.calls).toEqual([[{
      capability: 'decision_choice', attemptIds: [attempt.attemptId], validation: 'valid_decision',
    }]]);
  } finally {
    await context.dispose();
    await peer.dispose();
  }
});

test('approved launch probe sends exactly the previewed body, settles once and writes launch-only activity', async () => {
  const context = await guardedHost();
  const peer = await syntheticProbePeer();
  try {
    expect((await context.post(settings, config(peer.base))).status).toBe(200);
    const prepared = await context.post('/api/workbench/ai/probes/preview', {});
    expect(prepared.status).toBe(200);
    const previews = (JSON.parse(prepared.body) as { previews: ProbePreview[] }).previews;
    const tool = previews.find(value => value.probeKind === 'tool_call');
    if (!tool) throw new Error('Missing tool probe preview');
    expect(createHash('sha256').update(tool.body, 'utf8').digest('hex')).toBe(tool.sha256);
    expect(peer.received).toEqual([]);

    const approve = '/api/workbench/ai/probes/dispatch';
    expect((await context.post(approve, { handle: tool.handle, sha256: 'a'.repeat(64) })).status).toBe(403);
    expect((await context.post(approve, { handle: tool.handle, sha256: tool.sha256, attemptIds: [1] })).status).toBe(422);
    expect(peer.received).toEqual([]);
    expect(context.observeSettlement).not.toHaveBeenCalled();
    expect(context.observeValidation).not.toHaveBeenCalled();

    expect((await context.post(approve, { handle: tool.handle, sha256: tool.sha256 })).status).toBe(200);
    expect(peer.received).toEqual([tool.body]);
    expect(context.observeSettlement).toHaveBeenCalledTimes(1);
    const attempt = context.observeSettlement.mock.calls[0][0];
    expect(attempt).toMatchObject({ capability: 'tool_call', outcome: 'ok' });
    expect(context.observeValidation).toHaveBeenCalledWith({
      capability: 'tool_call', attemptIds: [attempt.attemptId], validation: 'valid_probe',
    });
    expect(context.observeValidation).toHaveBeenCalledTimes(1);
    expect((await context.post(approve, { handle: tool.handle, sha256: tool.sha256 })).status).toBe(403);
    expect(peer.received).toHaveLength(1);

    const download = await context.post('/api/workbench/ai/activity/download', {});
    expect(download.status).toBe(200);
    const encoded = (JSON.parse(download.body) as { data: string }).data;
    const log = Buffer.from(encoded, 'base64').toString('utf8');
    expect(log).toContain(tool.sha256);
    expect(log).not.toContain(tool.body);
    expect(log).not.toContain('synthetic-probe');

    const lowerCaps = config(peer.base);
    expect((await context.post(settings, {
      ...lowerCaps, preferences: { ...lowerCaps.preferences, caps: { ...A7_LIMITS.launch, requests: 1 } },
    })).status).toBe(200);
    const capped = await context.post('/api/workbench/ai/probes/preview', {});
    expect(capped.status).toBe(200);
    const next = (JSON.parse(capped.body) as { previews: ProbePreview[] }).previews[0];
    expect((await context.post(approve, { handle: next.handle, sha256: next.sha256 })).status).toBe(403);
    expect(peer.received).toHaveLength(1);
    expect(context.observeValidation).toHaveBeenCalledTimes(1);
  } finally {
    await context.dispose();
    await peer.dispose();
  }
});

function consent(binding: ReturnType<typeof keyBinding>) {
  return {
    action: 'grant', authorizer: 'Synthetic operator', basis: 'Synthetic fixture',
    features: ['mapping', 'qa'].map(feature => ({
      feature, roles: ['generator'], dataClasses: ['D2'], optIns: [],
    })),
    recipients: [{
      binding, nonForwardingConfirmed: true,
      restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' },
    }],
  };
}

test.each([
  ['openai_decisions', 'https://api.openai.com'],
  ['typesafe_jev', 'https://api.typesafe.ai'],
  ['openrouter_decisions', 'https://openrouter.ai'],
  ['local_decisions', 'http://127.0.0.1:9'],
])('keeps %s preferences and grants consent only for a ready screener', async (kind, canonicalBaseUrl) => {
  const context = await guardedHost();
  try {
    const session = await openSession(context);
    const settingsInput = config('http://127.0.0.1:9/v1');
    expect((await context.post(settings, {
      ...settingsInput, preferences: { ...settingsInput.preferences, screener: { kind, canonicalBaseUrl, requestedModel: 'synthetic' } },
    })).status).toBe(200);
    const view = await settingsView(context);
    expect(view.screener).toMatchObject({ kind, canonicalBaseUrl });
    const generator = consent(keyBinding(view));
    const forScreener = {
      ...generator,
      features: [{ feature: 'discovery', roles: ['generator', 'screener'], dataClasses: ['D2'], optIns: [] }],
      recipients: [...generator.recipients, {
        ...generator.recipients[0], binding: { role: 'screener', kind, canonicalBaseUrl, generation: view.screener?.generation },
      }],
    };
    expect((await context.post(session.ai + 'consent', forScreener, session.headers)).status).toBe(kind === 'local_decisions' ? 200 : 403);
    expect((await context.post(session.ai + 'consent', generator, session.headers)).status).toBe(200);
    expect(context.observeSettlement).not.toHaveBeenCalled();
  } finally {
    await context.dispose();
  }
});

test('session grants are explicit, scoped to the displayed roles and revoked on a key replacement', async () => {
  const context = await guardedHost();
  try {
    const session = await openSession(context);
    const grant = session.ai + 'consent';
    const base = generatorPreference('http://127.0.0.1:9/v1').canonicalBaseUrl;
    expect((await context.post(settings, config(base))).status).toBe(200);
    const binding = keyBinding(await settingsView(context));
    const valid = consent(binding);
    expect((await context.post(grant, { ...valid, authorizer: '' }, session.headers)).status).toBe(422);
    expect((await context.post(grant, { ...valid, engagementId: session.document.engagementId }, session.headers)).status).toBe(422);
    expect((await context.post(grant, {
      ...valid, recipients: [{ ...valid.recipients[0], nonForwardingConfirmed: false }],
    }, session.headers)).status).toBe(403);
    expect((await context.post(grant, valid, session.headers)).status).toBe(200);
    context.host.registerSessionAction('qa/preview', async (_request, _session, _command, gate) =>
      gate.previewSingleCall('qa', () => ({
        system: 'Synthetic key replacement fixture', maxOutputTokens: 64,
        messages: [{ role: 'user', blocks: [{ id: 'fixture', text: 'Synthetic text', untrusted: true }] }],
      }), []));
    const preview = session.ai + 'qa/preview';
    expect((await context.post(preview, {}, session.headers)).status).toBe(200);
    expect((await context.post('/api/workbench/ai/key', { action: 'set', binding, key: syntheticKey })).status).toBe(200);
    expect((await context.post(preview, {}, session.headers)).status).toBe(403);
    expect((await context.post(grant, valid, session.headers)).status).toBe(403);
    expect((await context.post(grant, { action: 'revoke' }, session.headers)).status).toBe(200);
  } finally {
    await context.dispose();
  }
});

test('a legacy engagement identifier disables AI while ordinary editing remains available', async () => {
  const context = await guardedHost();
  try {
    const doc = createEngagement(defaultAuthoringDeps, {
      title: 'Synthetic legacy ID', customerRef: 'synthetic', profile: 'business_only', responsibleStaffRole: 'staff',
    });
    const opened = await openSession(context, { ...doc, engagementId: 'eng_80ba3341' });
    expect(opened).toMatchObject({ aiIdentifiersEligible: false });
    expect((await context.post(settings, config('http://127.0.0.1:9/v1'))).status).toBe(200);
    expect((await context.post(opened.ai + 'consent', consent(keyBinding(await settingsView(context))), opened.headers)).status).toBe(403);
    const rebuild = jest.fn((): never => { throw new Error('Legacy identifiers must not enter a request'); });
    context.host.registerSessionAction('qa/preview', async (_request, _session, _command, gate) =>
      gate.previewSingleCall('qa', rebuild, []));
    expect((await context.post(opened.ai + 'qa/preview', {}, opened.headers)).status).toBe(403);
    expect(rebuild).not.toHaveBeenCalled();
    const edited = await context.post('/api/workbench/session/edit', {
      expectedRevision: opened.document.revision.number, expectedSnapshot: opened.snapshot,
      edit: { op: 'set_context', patch: { title: 'Synthetic offline edit' } },
    }, opened.headers);
    expect(edited.status).toBe(200);
    expect(JSON.parse(edited.body)).toMatchObject({ document: { engagementId: 'eng_80ba3341', context: { title: 'Synthetic offline edit' } } });
    expect(context.observeSettlement).not.toHaveBeenCalled();
  } finally {
    await context.dispose();
  }
});

async function delayedFeaturePeer() {
  const received: string[] = [];
  const arrivals = Array.from({ length: 3 }, () => deferred<void>());
  const releases = Array.from({ length: 3 }, () => deferred<void>());
  const server = http.createServer((req, res) => {
    let text = '';
    req.setEncoding('utf8');
    req.on('data', chunk => { text += chunk; });
    req.on('end', () => {
      const index = received.push(text) - 1;
      if (index >= arrivals.length) { res.writeHead(500).end(); return; }
      arrivals[index].resolve();
      void releases[index].promise.then(() => {
        const { model } = JSON.parse(text) as { model: string };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          model, choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'synthetic-ok' } }],
          usage: { prompt_tokens: 12, completion_tokens: 5 },
        }));
      });
    });
  });
  const port = await listen(server);
  return {
    received, base: 'http://127.0.0.1:' + port + '/v1', arrivals, releases,
    async dispose() { for (const release of releases) release.resolve(); await close(server); },
  };
}

test('overlapping session calls validate only their own settled attempt and retain separate activity scopes', async () => {
  const context = await guardedHost();
  const peer = await delayedFeaturePeer();
  try {
    const opened = await openSession(context);
    const other = await openSession(context);
    const { headers, ai } = opened;
    expect((await context.post(settings, config(peer.base))).status).toBe(200);
    expect((await context.post(ai + 'consent', consent(keyBinding(await settingsView(context))), headers)).status).toBe(200);
    for (const feature of ['mapping', 'qa'] as const) {
      context.host.registerSessionAction('fixture/' + feature + '/preview', async (_req, _session, command, gate) => {
        if (JSON.stringify(command) !== '{}') throw new Error('invalid command');
        return gate.previewSingleCall(feature, () => ({
          system: 'Synthetic fixture ' + feature, maxOutputTokens: 64,
          messages: [{ role: 'user', blocks: [{ id: 'fixture', text: 'Synthetic text', untrusted: true }] }],
        }), []);
      });
      context.host.registerSessionAction('fixture/' + feature + '/dispatch', async (_req, _session, command, gate) => {
        const approval = command as { handle: string; sha256: string };
        if (Object.keys(approval).sort().join(',') !== 'handle,sha256') throw new Error('invalid command');
        const reply = await gate.sendSingleCall(feature, approval.handle, approval.sha256);
        if (reply.kind !== 'ok' || reply.text !== 'synthetic-ok') throw new Error('invalid reply');
        expect(() => gate.reportValidation('screening', 'valid_decision')).toThrow();
        gate.reportValidation(feature, 'valid_feature');
        expect(() => gate.reportValidation(feature, 'valid_feature')).toThrow();
        return { ok: true };
      });
    }
    const mapping = await context.post(ai + 'fixture/mapping/preview', {}, headers);
    const qa = await context.post(ai + 'fixture/qa/preview', {}, headers);
    expect([mapping.status, qa.status]).toEqual([200, 200]);
    const first = JSON.parse(mapping.body) as PreviewHandle;
    const second = JSON.parse(qa.body) as PreviewHandle;
    const approval = (preview: PreviewHandle) => ({ handle: preview.handle, sha256: preview.sha256 });
    expect((await context.post(other.ai + 'fixture/mapping/dispatch', approval(first), other.headers)).status).toBe(403);
    expect((await context.post(ai + 'fixture/qa/dispatch', approval(first), headers)).status).toBe(403);
    expect((await context.post(ai + 'fixture/mapping/dispatch', { ...approval(first), attemptIds: [1] }, headers)).status).toBe(403);
    expect(peer.received).toEqual([]);
    const callOne = context.post(ai + 'fixture/mapping/dispatch', approval(first), headers);
    const pending: Promise<{ status: number }>[] = [callOne];
    try {
      await Promise.race([peer.arrivals[0].promise, callOne.then(() => { throw new Error('mapping did not send'); })]);
      const callTwo = context.post(ai + 'fixture/qa/dispatch', approval(second), headers);
      pending.push(callTwo);
      await Promise.race([peer.arrivals[1].promise, callTwo.then(() => { throw new Error('qa did not send'); })]);
      peer.releases[1].resolve();
      expect((await callTwo).status).toBe(200);
      expect(context.observeValidation.mock.calls).toEqual([[{ capability: 'qa', attemptIds: [2], validation: 'valid_feature' }]]);
      peer.releases[0].resolve();
      const result = await callOne;
      expect(result.status).toBe(200);
      expect(JSON.parse(result.body)).toEqual({ ok: true });
      expect(peer.received).toEqual([first.body, second.body]);
      expect(context.observeValidation.mock.calls).toEqual([
        [{ capability: 'qa', attemptIds: [2], validation: 'valid_feature' }],
        [{ capability: 'mapping', attemptIds: [1], validation: 'valid_feature' }],
      ]);
    } finally {
      for (const release of peer.releases.slice(0, 2)) release.resolve();
      await Promise.allSettled(pending);
    }
    const parseLog = (body: string) => Buffer.from((JSON.parse(body) as { data: string }).data, 'base64').toString('utf8');
    const log = parseLog((await context.post(ai + 'activity/download', {}, headers)).body);
    expect(JSON.parse(log)).toEqual([
      expect.objectContaining({ feature: 'qa', bodyDigest: second.sha256, engagementHandle: expect.any(String) }),
      expect.objectContaining({ feature: 'mapping', bodyDigest: first.sha256, engagementHandle: expect.any(String) }),
    ]);
    expect(log).not.toContain(opened.document.engagementId);
    expect(log).not.toContain(opened.id);
    expect(parseLog((await context.post(other.ai + 'activity/download', {}, other.headers)).body)).toBe('[]');
    expect(parseLog((await context.post('/api/workbench/ai/activity/download', {})).body)).toBe('[]');
    const prepared = await context.post(ai + 'fixture/qa/preview', {}, headers);
    expect(prepared.status).toBe(200);
    const late = context.post(ai + 'fixture/qa/dispatch', approval(JSON.parse(prepared.body) as PreviewHandle), headers);
    try {
      await Promise.race([peer.arrivals[2].promise, late.then(() => { throw new Error('revocation control did not send'); })]);
      expect((await context.post(ai + 'consent', { action: 'revoke' }, headers)).status).toBe(200);
      expect(await late).toMatchObject({ status: 403, body: JSON.stringify({ ok: false, error: 'ai_request_refused' }) });
    } finally {
      peer.releases[2].resolve();
      await late;
    }
    expect(context.observeSettlement).toHaveBeenLastCalledWith(expect.objectContaining({ capability: 'qa', outcome: 'ambiguous' }));
    expect(context.observeValidation).toHaveBeenCalledTimes(2);
  } finally {
    await context.dispose();
    await peer.dispose();
  }
});

async function discoveryPeer(options: {
  withScreenTool?: boolean;
  holdAfterFirstTurn?: boolean;
  screenerModels?: readonly (string | null)[];
} = {}) {
  const requests: { url: string | undefined; auth: string | undefined; body: string }[] = [];
  const screenerRequests: { url: string | undefined; auth: string | undefined; body: string }[] = [];
  const firstTurnArrived = deferred<void>();
  const releaseFirstTurn = deferred<void>();
  const server = http.createServer((req, res) => {
    let text = '';
    req.setEncoding('utf8');
    req.on('data', chunk => { text += chunk; });
    req.on('end', () => {
      if (req.url === '/v1/systemone') {
        const screenerOrdinal = screenerRequests.push({ url: req.url, auth: req.headers.authorization, body: text });
        const { model, questions } = JSON.parse(text) as { model: string; questions: Record<string, unknown> };
        const [pair] = Object.keys(questions);
        const reportedModel = options.screenerModels
          ? options.screenerModels[Math.min(screenerOrdinal - 1, options.screenerModels.length - 1)]
          : model;
        const payload: Record<string, unknown> = {
          answers: { [pair]: { type: 'choice', choice: 'supports_text', probabilities: { supports_text: 0.7, contradicts_text: 0.1, does_not_address: 0.1, insufficient_context: 0.1 } } },
          usage: { input_tokens: 6, output_tokens: 4 },
        };
        if (reportedModel !== null) payload.model = reportedModel;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(payload));
        return;
      }
      const parsedReq = JSON.parse(text) as {
        model: string;
        response_format?: { json_schema?: { name?: string } };
        messages?: { content?: string }[];
      };
      if (parsedReq.response_format?.json_schema?.name === 'blueprint_screen_choice') {
        const pairMatch = /pair-\d+/.exec(JSON.stringify(parsedReq.messages ?? []));
        const pairId = pairMatch?.[0] ?? 'pair-001';
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          model: parsedReq.model,
          choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ pairId, label: 'supports_text' }) } }],
          usage: { prompt_tokens: 10, completion_tokens: 4 },
        }));
        return;
      }
      const ordinal = requests.push({ url: req.url, auth: req.headers.authorization, body: text });
      const { model } = parsedReq;
      const tool = (name: string, args: unknown) => ({
        finish_reason: 'tool_calls',
        message: { role: 'assistant', content: null, tool_calls: [{ id: 'synthetic-' + ordinal, type: 'function', function: { name, arguments: JSON.stringify(args) } }] },
      });
      const finish = () => {
        let choice: unknown = tool('propose', {
          proposals: [{ proposalId: 'p01', kind: 'question', text: 'Synthetic keyless discovery question?', sourceRefs: [] }],
        });
        if (options.withScreenTool && ordinal === 1) {
          choice = tool('retrieve_pairs', { candidates: [{ candidateId: 'c01', text: 'Synthetic claim.', sourceRefs: [] }] });
        } else if (options.withScreenTool && ordinal === 2) {
          choice = tool('screen_pairs', { pairIds: ['pair-001', 'pair-002'] });
        } else if (ordinal > (options.withScreenTool ? 3 : 1)) {
          choice = { finish_reason: 'stop', message: { role: 'assistant', content: '' } };
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ model, choices: [choice], usage: { prompt_tokens: 10, completion_tokens: 4 } }));
      };
      if (ordinal === 1 && options.holdAfterFirstTurn) {
        firstTurnArrived.resolve();
        void releaseFirstTurn.promise.then(finish);
      } else {
        finish();
      }
    });
  });
  const port = await listen(server);
  return {
    requests,
    screenerRequests,
    base: 'http://127.0.0.1:' + port + '/v1',
    screenerBase: 'http://127.0.0.1:' + port,
    firstTurnArrived: firstTurnArrived.promise,
    releaseFirstTurn: () => releaseFirstTurn.resolve(),
    async dispose() { releaseFirstTurn.resolve(); await close(server); },
  };
}

function discoveryConsent(
  view: SettingsView,
  options: { roles?: ('generator' | 'screener')[]; nonForwardingConfirmed?: boolean } = {},
) {
  const roles = options.roles ?? ['generator'];
  const nonForwardingConfirmed = options.nonForwardingConfirmed ?? true;
  const recipients = roles.map(role => {
    const entry = role === 'generator' ? view.generator : view.screener;
    if (!entry) throw new Error('Missing settings entry for ' + role);
    return {
      binding: { role, kind: entry.kind, generation: entry.generation, canonicalBaseUrl: entry.canonicalBaseUrl },
      nonForwardingConfirmed,
      restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' },
    };
  });
  return {
    action: 'grant',
    authorizer: 'Synthetic operator',
    basis: 'Synthetic keyless discovery test',
    features: [{ feature: 'discovery', roles, dataClasses: ['D2', 'D3'], optIns: [] }],
    recipients,
  };
}

async function stageAndApproveDiscovery(
  context: HostContext,
  session: Awaited<ReturnType<typeof openSession>>,
  files: readonly [string, Buffer][] = [['synthetic.txt', Buffer.from('Synthetic source passage.')]],
) {
  const runSpy = jest.spyOn(ParserWorkerHost.prototype, 'run').mockImplementation(async job => {
    if ('action' in job && job.action !== undefined) {
      return { status: 'failed', reason: 'invalid_job', exitCode: 0 };
    }
    const reply = await runParserJob(job.format, job.bytes);
    return reply.type === 'result'
      ? { status: 'succeeded', result: reply.result, exitCode: 0 }
      : { status: 'unavailable', gap: reply.gap, exitCode: 0 };
  });
  try {
    for (const [name, bytes] of files) {
      expect((await context.upload(session.ai + 'uploads', name, bytes, session.headers)).status).toBe(200);
    }
  } finally {
    runSpy.mockRestore();
  }
  const listed = await context.post(session.ai + 'uploads/list', {}, session.headers);
  expect(listed.status).toBe(200);
  const uploads = (JSON.parse(listed.body) as { uploads: { members: { occurrenceId?: string }[] }[] }).uploads;
  const occurrenceIds = uploads.flatMap(upload => upload.members.flatMap(member => member.occurrenceId ? [member.occurrenceId] : []));
  const preview = await context.post(session.ai + 'manifest/preview', { selection: { occurrenceIds, questionIds: [] } }, session.headers);
  expect(preview.status).toBe(200);
  const previewBody = JSON.parse(preview.body) as { ok: boolean; handle: string; digest: string; display: { recipients: { role: string }[]; separateScreening?: boolean; approvalCopy?: string } };
  expect(previewBody.ok).toBe(true);
  const approve = await context.post(session.ai + 'manifest/approve', { handle: previewBody.handle, digest: previewBody.digest }, session.headers);
  expect(approve.status).toBe(200);
  const approveBody = JSON.parse(approve.body) as { ok: boolean; startHandle: string; digest: string; display: typeof previewBody.display };
  expect(approveBody.ok).toBe(true);
  return approveBody;
}

async function pollDiscoveryReady(
  context: HostContext,
  session: Awaited<ReturnType<typeof openSession>>,
  runId: string,
) {
  for (let i = 0; i < 200; i++) {
    const view = await context.post(session.ai + 'run/review', { runId }, session.headers);
    expect(view.status).toBe(200);
    const body = JSON.parse(view.body) as {
      ok: boolean;
      status: string;
      calibrationStatus?: 'verified' | 'unverified';
      calibrationReason?: string | null;
      calibration?: { calibrationStatus: 'verified' | 'unverified'; reason: string | null; attestationNotice: string; matchedEntry?: Record<string, unknown> };
      bundle?: { proposals: { proposalId: string; text: string }[]; screens: { pairId: string; availability: string }[] };
    };
    if (body.status === 'ready') return body;
    if (body.status === 'failed' || body.status === 'cancelled') throw new Error('Unexpected discovery run status: ' + body.status);
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error('Timed out waiting for discovery run completion');
}

test('keyless local Discovery generator succeeds after manifest approval, D2/D3 consent, and nonForwardingConfirmed attestation', async () => {
  const context = await guardedHost();
  const peer = await discoveryPeer();
  try {
    const session = await openSession(context);
    expect((await context.post(settings, config(peer.base))).status).toBe(200);
    const view = await settingsView(context);
    expect(view.generator.keyPresent).toBe(false);
    expect((await context.post(session.ai + 'consent', discoveryConsent(view), session.headers)).status).toBe(200);
    const approved = await stageAndApproveDiscovery(context, session, [
      ['first.txt', Buffer.from('First synthetic passage.')],
      ['second.txt', Buffer.from('Second synthetic passage.')],
    ]);
    expect(approved.display.recipients.map(r => r.role)).toEqual(['generator']);

    const started = await context.post(session.ai + 'run/start', { handle: approved.startHandle, digest: approved.digest }, session.headers);
    expect(started.status).toBe(200);
    const { runId } = JSON.parse(started.body) as { ok: boolean; runId: string };
    const review = await pollDiscoveryReady(context, session, runId);
    expect(review.bundle?.proposals[0]?.text).toBe('Synthetic keyless discovery question?');
    expect(peer.requests.length).toBeGreaterThanOrEqual(1);
    expect(peer.requests.every(req => req.auth === undefined)).toBe(true);
  } finally {
    await context.dispose();
    await peer.dispose();
  }
});

test('keyless remote Discovery generator is refused (403) before run admission and dispatch', async () => {
  const context = await guardedHost();
  try {
    const session = await openSession(context);
    expect((await context.post(settings, {
      action: 'apply',
      enabled: true,
      preferences: {
        generator: { kind: 'openai', requestedModel: 'gpt-synthetic', canonicalBaseUrl: 'https://api.openai.com' },
        caps: A7_LIMITS.launch,
      },
    })).status).toBe(200);
    const view = await settingsView(context);
    expect(view.generator.keyPresent).toBe(false);
    expect((await context.post(session.ai + 'consent', discoveryConsent(view, { nonForwardingConfirmed: false }), session.headers)).status).toBe(200);
    const approved = await stageAndApproveDiscovery(context, session, [
      ['first.txt', Buffer.from('First synthetic passage.')],
      ['second.txt', Buffer.from('Second synthetic passage.')],
    ]);

    const started = await context.post(session.ai + 'run/start', { handle: approved.startHandle, digest: approved.digest }, session.headers);
    expect(started.status).toBe(403);
    expect(JSON.parse(started.body)).toEqual({ ok: false, error: 'ai_request_refused' });
    expect(context.observeSettlement).not.toHaveBeenCalled();
  } finally {
    await context.dispose();
  }
});

test('local keyless generator + keyless remote screener runs generator-only manifest with zero screener requests and unavailable pairs', async () => {
  const context = await guardedHost();
  const peer = await discoveryPeer({ withScreenTool: true });
  try {
    const session = await openSession(context);
    expect((await context.post(settings, {
      action: 'apply',
      enabled: true,
      preferences: {
        generator: generatorPreference(peer.base),
        screener: { kind: 'openrouter_decisions', requestedModel: 'synthetic-remote-screener', canonicalBaseUrl: 'https://openrouter.ai' },
        caps: A7_LIMITS.launch,
      },
    })).status).toBe(200);
    const view = await settingsView(context);
    expect(view.generator.keyPresent).toBe(false);
    expect(view.screener).toMatchObject({ kind: 'openrouter_decisions', keyPresent: false });
    expect((await context.post(session.ai + 'consent', discoveryConsent(view, { roles: ['generator', 'screener'] }), session.headers)).status).toBe(403);
    expect((await context.post(session.ai + 'consent', discoveryConsent(view, { roles: ['generator'] }), session.headers)).status).toBe(200);

    const approved = await stageAndApproveDiscovery(context, session, [
      ['first.txt', Buffer.from('First synthetic passage.')],
      ['second.txt', Buffer.from('Second synthetic passage.')],
    ]);
    expect(approved.display.recipients.map(r => r.role)).toEqual(['generator']);
    expect(approved.display.separateScreening).toBe(true);
    expect(approved.display.approvalCopy).toMatch(/unavailable/i);

    const started = await context.post(session.ai + 'run/start', { handle: approved.startHandle, digest: approved.digest }, session.headers);
    expect(started.status).toBe(200);
    const { runId } = JSON.parse(started.body) as { ok: boolean; runId: string };
    const review = await pollDiscoveryReady(context, session, runId);
    expect(review.bundle?.screens).toEqual([
      expect.objectContaining({ pairId: 'pair-001', availability: 'unavailable' }),
      expect.objectContaining({ pairId: 'pair-002', availability: 'unavailable' }),
    ]);
    expect(context.observeSettlement.mock.calls.every(([attempt]) => attempt.role === 'generator')).toBe(true);
    expect(context.observeValidation.mock.calls.every(([val]) => val.capability !== 'screening')).toBe(true);
  } finally {
    await context.dispose();
    await peer.dispose();
  }
});

test('approved remote screener whose key is removed after approval or mid-run is refused before admission or screening dispatch', async () => {
  const context = await guardedHost();
  const peer = await discoveryPeer({ withScreenTool: true, holdAfterFirstTurn: true });
  try {
    const session = await openSession(context);
    expect((await context.post(settings, {
      action: 'apply',
      enabled: true,
      preferences: {
        generator: generatorPreference(peer.base),
        screener: { kind: 'openrouter_decisions', requestedModel: 'synthetic-remote-screener', canonicalBaseUrl: 'https://openrouter.ai' },
        caps: A7_LIMITS.launch,
      },
    })).status).toBe(200);
    const initialView = await settingsView(context);
    const initialScreener = initialView.screener!;
    expect((await context.post('/api/workbench/ai/key', {
      action: 'set',
      binding: { role: 'screener', kind: initialScreener.kind, generation: initialScreener.generation, canonicalBaseUrl: initialScreener.canonicalBaseUrl },
      key: syntheticKey,
    })).status).toBe(200);
    const keyedView = await settingsView(context);
    expect(keyedView.screener?.keyPresent).toBe(true);
    expect((await context.post(session.ai + 'consent', discoveryConsent(keyedView, { roles: ['generator', 'screener'] }), session.headers)).status).toBe(200);
    const approvedBeforeClear = await stageAndApproveDiscovery(context, session);
    expect(approvedBeforeClear.display.recipients.map(r => r.role)).toEqual(['generator', 'screener']);

    // Clear remote screener key after manifest approval -> refused (403) before run admission / dispatch
    const keyedScreener = keyedView.screener!;
    expect((await context.post('/api/workbench/ai/key', {
      action: 'clear',
      binding: { role: 'screener', kind: keyedScreener.kind, generation: keyedScreener.generation, canonicalBaseUrl: keyedScreener.canonicalBaseUrl },
    })).status).toBe(200);
    const deniedStart = await context.post(session.ai + 'run/start', { handle: approvedBeforeClear.startHandle, digest: approvedBeforeClear.digest }, session.headers);
    expect(deniedStart.status).toBe(403);
    expect(peer.requests).toHaveLength(0);
    expect(context.observeSettlement).not.toHaveBeenCalled();

    // Re-key remote screener, re-grant consent, start run, then remove screener key mid-run before screen_pairs dispatch
    const postClearView = await settingsView(context);
    const postClearScreener = postClearView.screener!;
    expect((await context.post('/api/workbench/ai/key', {
      action: 'set',
      binding: { role: 'screener', kind: postClearScreener.kind, generation: postClearScreener.generation, canonicalBaseUrl: postClearScreener.canonicalBaseUrl },
      key: syntheticKey,
    })).status).toBe(200);
    const rekeyedView = await settingsView(context);
    expect((await context.post(session.ai + 'consent', discoveryConsent(rekeyedView, { roles: ['generator', 'screener'] }), session.headers)).status).toBe(200);
    const approvedMidRun = await stageAndApproveDiscovery(context, session);
    const started = await context.post(session.ai + 'run/start', { handle: approvedMidRun.startHandle, digest: approvedMidRun.digest }, session.headers);
    expect(started.status).toBe(200);
    const { runId } = JSON.parse(started.body) as { ok: boolean; runId: string };
    await peer.firstTurnArrived;
    const activeScreener = rekeyedView.screener!;
    expect((await context.post('/api/workbench/ai/key', {
      action: 'clear',
      binding: { role: 'screener', kind: activeScreener.kind, generation: activeScreener.generation, canonicalBaseUrl: activeScreener.canonicalBaseUrl },
    })).status).toBe(200);
    peer.releaseFirstTurn();
    await new Promise(resolve => setTimeout(resolve, 50));
    expect((await context.post(session.ai + 'run/review', { runId }, session.headers)).status).toBe(403);
    expect(context.observeSettlement.mock.calls.every(([attempt]) => attempt.role !== 'screener')).toBe(true);
  } finally {
    await context.dispose();
    await peer.dispose();
  }
});

test('consent revocation, destination change, and unsafe launch refuse keyless local Discovery runs', async () => {
  const peer = await discoveryPeer();
  const context = await guardedHost();
  const unsafeContext = await guardedHost({ diagnosticsSafe: false });
  try {
    const session = await openSession(context);
    expect((await context.post(settings, config(peer.base))).status).toBe(200);
    const view = await settingsView(context);
    expect((await context.post(session.ai + 'consent', discoveryConsent(view), session.headers)).status).toBe(200);

    // 1. Consent revocation refuses start
    const approvedRevoke = await stageAndApproveDiscovery(context, session);
    expect((await context.post(session.ai + 'consent', { action: 'revoke' }, session.headers)).status).toBe(200);
    expect((await context.post(session.ai + 'run/start', { handle: approvedRevoke.startHandle, digest: approvedRevoke.digest }, session.headers)).status).toBe(403);

    // 2. Destination change refuses start
    expect((await context.post(session.ai + 'consent', discoveryConsent(view), session.headers)).status).toBe(200);
    const approvedDestChange = await stageAndApproveDiscovery(context, session);
    expect((await context.post(settings, config(peer.base, 'synthetic-changed-model'))).status).toBe(200);
    expect((await context.post(session.ai + 'run/start', { handle: approvedDestChange.startHandle, digest: approvedDestChange.digest }, session.headers)).status).toBe(403);

    // 3. Missing nonForwardingConfirmed for local generator refuses consent
    const updatedView = await settingsView(context);
    expect((await context.post(session.ai + 'consent', discoveryConsent(updatedView, { nonForwardingConfirmed: false }), session.headers)).status).toBe(403);

    // 4. Unsafe launch refuses keyless local Discovery routes
    expect((await unsafeContext.post(settings, config(peer.base))).status).toBe(503);
    expect((await unsafeContext.post('/api/workbench/sessions', {
      create: { title: 'Synthetic', customerRef: 'synthetic', profile: 'business_only', responsibleStaffRole: 'staff' },
    })).status).toBe(503);

    expect(peer.requests).toHaveLength(0);
    expect(peer.screenerRequests).toHaveLength(0);
    expect(context.observeSettlement).not.toHaveBeenCalled();
    expect(unsafeContext.observeSettlement).not.toHaveBeenCalled();
  } finally {
    await context.dispose();
    await unsafeContext.dispose();
    await peer.dispose();
  }
});

test('keyless local generator + keyless local screener both succeed without keys when consented', async () => {
  const context = await guardedHost();
  const peer = await discoveryPeer({ withScreenTool: true });
  try {
    const session = await openSession(context);
    expect((await context.post(settings, {
      action: 'apply',
      enabled: true,
      preferences: {
        generator: generatorPreference(peer.base),
        screener: { kind: 'local_decisions', requestedModel: 'synthetic-local-screener', canonicalBaseUrl: peer.screenerBase },
        caps: A7_LIMITS.launch,
      },
    })).status).toBe(200);
    const view = await settingsView(context);
    expect(view.generator.keyPresent).toBe(false);
    expect(view.screener).toMatchObject({ kind: 'local_decisions', keyPresent: false });
    expect((await context.post(session.ai + 'consent', discoveryConsent(view, { roles: ['generator', 'screener'] }), session.headers)).status).toBe(200);

    const approved = await stageAndApproveDiscovery(context, session, [
      ['first.txt', Buffer.from('First synthetic passage.')],
      ['second.txt', Buffer.from('Second synthetic passage.')],
    ]);
    expect(approved.display.recipients.map(r => r.role)).toEqual(['generator', 'screener']);
    const started = await context.post(session.ai + 'run/start', { handle: approved.startHandle, digest: approved.digest }, session.headers);
    expect(started.status).toBe(200);
    const { runId } = JSON.parse(started.body) as { ok: boolean; runId: string };
    const review = await pollDiscoveryReady(context, session, runId);
    expect(review.bundle?.screens).toEqual([
      { pairId: 'pair-001', availability: 'available', modelId: 'synthetic-local-screener', reason: null },
      { pairId: 'pair-002', availability: 'available', modelId: 'synthetic-local-screener', reason: null },
    ]);
    expect(peer.requests.every(req => req.auth === undefined)).toBe(true);
    expect(peer.screenerRequests).toHaveLength(2);
    expect(peer.screenerRequests.every(req => req.auth === undefined)).toBe(true);
    expect(review.calibrationStatus).toBe('unverified');
    expect(review.calibrationReason).toBe('unmeasured');
  } finally {
    await context.dispose();
    await peer.dispose();
  }
});

function trustedManifestRegistry(entries: TrustedCalibrationEntry[], tamper = false): CalibrationRegistry {
  const manifest = {
    format: CALIBRATION_MANIFEST_FORMAT,
    schemaVersion: 1 as const,
    attestationNotice: SERVING_IDENTITY_ATTESTATION_NOTICE,
    entries,
  };
  const rawBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  const expectedSha256 = createHash('sha256').update(rawBytes).digest('hex');
  const finalBytes = tamper
    ? Buffer.from(rawBytes.toString('utf8').replace('owner-approved', 'tampered-owner'), 'utf8')
    : rawBytes;
  return createCalibrationRegistry({ kind: 'verified_bytes', rawBytes: finalBytes, expectedSha256 });
}

function passingEntry(endpoint: string, expectedServingModel: string): TrustedCalibrationEntry {
  return {
    format: MEASURED_CALIBRATION_RECORD_FORMAT,
    schemaVersion: 1,
    qualityEvidence: MEASURED_CALIBRATION_QUALITY_EVIDENCE,
    verdict: 'pass',
    gateFailures: [],
    datasetDigest: 'a'.repeat(64),
    protocolDigest: 'b'.repeat(64),
    reportDigest: 'c'.repeat(64),
    endpoint,
    expectedServingModel,
    task: CALIBRATION_TASK,
    rubricVersion: SCREEN_RUBRIC.rubricVersion,
    rubricDigest: SCREEN_RUBRIC_DIGEST,
    approvedBy: 'owner-approved',
    approvedAt: '2026-12-08T12:00:00Z',
  };
}

test('PR 2B: exact endpoint + immutable servingIdentityMatch + rubric digest unlocks verified and never persists raw body.model', async () => {
  const peer = await discoveryPeer({ withScreenTool: true, screenerModels: ['kev-4b-2026-11-01', 'kev-4b-2026-11-01'] });
  const registry = trustedManifestRegistry([passingEntry(peer.screenerBase, 'kev-4b-2026-11-01')]);
  const context = await guardedHost({ calibrationRegistry: registry });
  try {
    const session = await openSession(context);
    expect((await context.post(settings, {
      action: 'apply',
      enabled: true,
      preferences: {
        generator: generatorPreference(peer.base),
        screener: { kind: 'local_decisions', requestedModel: 'kev-4b-2026-11-01', canonicalBaseUrl: peer.screenerBase },
        caps: A7_LIMITS.launch,
      },
    })).status).toBe(200);
    const view = await settingsView(context);
    expect((await context.post(session.ai + 'consent', discoveryConsent(view, { roles: ['generator', 'screener'] }), session.headers)).status).toBe(200);
    const approved = await stageAndApproveDiscovery(context, session, [
      ['first.txt', Buffer.from('First synthetic passage.')],
      ['second.txt', Buffer.from('Second synthetic passage.')],
    ]);
    const started = await context.post(session.ai + 'run/start', { handle: approved.startHandle, digest: approved.digest }, session.headers);
    expect(started.status).toBe(200);
    const { runId } = JSON.parse(started.body) as { ok: boolean; runId: string };
    const review = await pollDiscoveryReady(context, session, runId);
    expect(review.calibrationStatus).toBe('verified');
    expect(review.calibrationReason).toBeNull();
    expect(review.calibration?.attestationNotice).toBe(SERVING_IDENTITY_ATTESTATION_NOTICE);
    expect(review.calibration?.matchedEntry).toMatchObject({
      endpoint: peer.screenerBase,
      expectedServingModel: 'kev-4b-2026-11-01',
      rubricVersion: 1,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
    });
  } finally {
    await context.dispose();
    await peer.dispose();
  }
});

test('PR 2B: alias_only, mixed_models, model_drift, endpoint_mismatch, generator_fallback, and tampered manifest all force unverified and discard raw body.model', async () => {
  const runScenario = async (scenario: {
    requestedModel: string;
    versionLabel?: string;
    screenerModels?: readonly (string | null)[];
    manifestForPeer?: (screenerBase: string) => CalibrationRegistry;
    useDedicatedScreener?: boolean;
    withScreenTool?: boolean;
  }) => {
    const useScreener = scenario.useDedicatedScreener ?? true;
    const peer = await discoveryPeer({
      withScreenTool: scenario.withScreenTool ?? true,
      ...(scenario.screenerModels ? { screenerModels: scenario.screenerModels } : {}),
    });
    const registry = scenario.manifestForPeer
      ? scenario.manifestForPeer(peer.screenerBase)
      : trustedManifestRegistry([passingEntry(peer.screenerBase, 'kev-4b-2026-11-01')]);
    const context = await guardedHost({ calibrationRegistry: registry });
    try {
      const session = await openSession(context);
      expect((await context.post(settings, {
        action: 'apply',
        enabled: true,
        preferences: {
          generator: generatorPreference(peer.base),
          ...(useScreener ? {
            screener: {
              kind: 'local_decisions',
              requestedModel: scenario.requestedModel,
              ...(scenario.versionLabel ? { versionLabel: scenario.versionLabel } : {}),
              canonicalBaseUrl: peer.screenerBase,
            },
          } : {}),
          caps: A7_LIMITS.launch,
        },
      })).status).toBe(200);
      const view = await settingsView(context);
      expect((await context.post(
        session.ai + 'consent',
        discoveryConsent(view, { roles: useScreener ? ['generator', 'screener'] : ['generator'] }),
        session.headers,
      )).status).toBe(200);
      const approved = await stageAndApproveDiscovery(context, session, [
        ['first.txt', Buffer.from('First synthetic passage.')],
        ['second.txt', Buffer.from('Second synthetic passage.')],
      ]);
      const started = await context.post(session.ai + 'run/start', { handle: approved.startHandle, digest: approved.digest }, session.headers);
      expect(started.status).toBe(200);
      const { runId } = JSON.parse(started.body) as { ok: boolean; runId: string };
      const review = await pollDiscoveryReady(context, session, runId);

      // Commit proposal to verify raw body.model never reaches saved engagement JSON or activity logs.
      const selPreview = await context.post(session.ai + 'selection/preview', {
        runId,
        edits: { reviewerRole: 'staff', items: [{ proposalId: 'p01', sourceRefs: [] }] },
      }, session.headers);
      expect(selPreview.status).toBe(200);
      const { handle } = JSON.parse(selPreview.body) as { handle: string };
      expect((await context.post(session.ai + 'selection/commit', { handle }, session.headers)).status).toBe(200);

      const logDownload = await context.post(session.ai + 'activity/download', {}, session.headers);
      expect(logDownload.status).toBe(200);
      const activityJson = Buffer.from((JSON.parse(logDownload.body) as { data: string }).data, 'base64').toString('utf8');
      const liveSession = context.store.getLive(session.id);
      const engagementJson = liveSession ? serializeEngagement(liveSession.document) : '';
      return { review, activityJson, engagementJson };
    } finally {
      await context.dispose();
      await peer.dispose();
    }
  };

  // 1. Routed-alias reply (echoing requestedModel alias instead of pinned manifest versionLabel) -> unverified (alias_only)
  const routedAlias = 'kev-routed-alias-888';
  const aliasRes = await runScenario({
    requestedModel: routedAlias,
    versionLabel: 'kev-4b-2026-11-01',
    screenerModels: [routedAlias, routedAlias],
  });
  expect(aliasRes.review.calibrationStatus).toBe('unverified');
  expect(aliasRes.review.calibrationReason).toBe('alias_only');

  // 1b. Explicitly pinned unmeasured versionLabel NEVER falls back to a passing requestedModel entry -> unverified (unmeasured)
  const unmeasuredPinRes = await runScenario({
    requestedModel: 'kev-4b-2026-11-01',
    versionLabel: 'kev-4b-unmeasured-pin-999',
    screenerModels: ['kev-4b-2026-11-01', 'kev-4b-2026-11-01'],
  });
  expect(unmeasuredPinRes.review.calibrationStatus).toBe('unverified');
  expect(unmeasuredPinRes.review.calibrationReason).toBe('unmeasured');

  // 2. Mixed screenerReplies (exact + routed alias, and exact + unconfigured drifted model) -> unverified (mixed_models)
  const mixedRes = await runScenario({
    requestedModel: routedAlias,
    versionLabel: 'kev-4b-2026-11-01',
    screenerModels: ['kev-4b-2026-11-01', routedAlias],
  });
  expect(mixedRes.review.calibrationStatus).toBe('unverified');
  expect(mixedRes.review.calibrationReason).toBe('mixed_models');

  const mixedRawSentinel = 'kev-mixed-raw-sentinel-777';
  const mixedRawRes = await runScenario({
    requestedModel: 'kev-4b-2026-11-01',
    screenerModels: ['kev-4b-2026-11-01', mixedRawSentinel],
  });
  expect(mixedRawRes.review.calibrationStatus).toBe('unverified');
  expect(mixedRawRes.review.calibrationReason).toBe('mixed_models');
  expect(JSON.stringify(mixedRawRes.review)).not.toContain(mixedRawSentinel);
  expect(mixedRawRes.activityJson).not.toContain(mixedRawSentinel);
  expect(mixedRawRes.engagementJson).not.toContain(mixedRawSentinel);

  // 3. Drifted model ID -> unverified (model_drift) and raw drifted sentinel never persisted anywhere
  const driftSentinel = 'kev-drifted-raw-sentinel-999';
  const driftRes = await runScenario({
    requestedModel: 'kev-4b-2026-11-01',
    screenerModels: [driftSentinel, driftSentinel],
  });
  expect(driftRes.review.calibrationStatus).toBe('unverified');
  expect(driftRes.review.calibrationReason).toBe('model_drift');
  expect(JSON.stringify(driftRes.review)).not.toContain(driftSentinel);
  expect(driftRes.activityJson).not.toContain(driftSentinel);
  expect(driftRes.engagementJson).not.toContain(driftSentinel);

  // 4. Two different endpoints returning the same model ID do not cross-certify -> endpoint_mismatch
  const otherEndpointRes = await runScenario({
    requestedModel: 'kev-4b-2026-11-01',
    screenerModels: ['kev-4b-2026-11-01', 'kev-4b-2026-11-01'],
    manifestForPeer: () => trustedManifestRegistry([passingEntry('http://127.0.0.1:65432', 'kev-4b-2026-11-01')]),
  });
  expect(otherEndpointRes.review.calibrationStatus).toBe('unverified');
  expect(otherEndpointRes.review.calibrationReason).toBe('endpoint_mismatch');

  // 5. Real generator self-screening fallback (withScreenTool: true, no dedicated screener) -> generator_fallback
  const fallbackRes = await runScenario({
    requestedModel: 'kev-4b-2026-11-01',
    useDedicatedScreener: false,
    withScreenTool: true,
  });
  expect(fallbackRes.review.bundle?.screens.length).toBeGreaterThan(0);
  expect(fallbackRes.review.bundle?.screens.every(s => s.availability === 'available')).toBe(true);
  expect(fallbackRes.review.calibrationStatus).toBe('unverified');
  expect(fallbackRes.review.calibrationReason).toBe('generator_fallback');

  // 5b. Generator-only run that never invokes screen_pairs -> unmeasured (not generator_fallback)
  const noScreenRes = await runScenario({
    requestedModel: 'kev-4b-2026-11-01',
    useDedicatedScreener: false,
    withScreenTool: false,
  });
  expect(noScreenRes.review.bundle?.screens).toHaveLength(0);
  expect(noScreenRes.review.calibrationStatus).toBe('unverified');
  expect(noScreenRes.review.calibrationReason).toBe('unmeasured');

  // 6. Tampered manifest -> unverified (untrusted_manifest)
  const tamperedRes = await runScenario({
    requestedModel: 'kev-4b-2026-11-01',
    screenerModels: ['kev-4b-2026-11-01', 'kev-4b-2026-11-01'],
    manifestForPeer: base => trustedManifestRegistry([passingEntry(base, 'kev-4b-2026-11-01')], true),
  });
  expect(tamperedRes.review.calibrationStatus).toBe('unverified');
  expect(tamperedRes.review.calibrationReason).toBe('untrusted_manifest');
});

test('PR 2B: filtered settlement telemetry cannot drop a drifted screener reply and falsely yield verified', async () => {
  const driftSentinel = 'kev-filtered-drift-sentinel-555';
  const peer = await discoveryPeer({
    withScreenTool: true,
    screenerModels: ['kev-4b-2026-11-01', driftSentinel],
  });
  const registry = trustedManifestRegistry([passingEntry(peer.screenerBase, 'kev-4b-2026-11-01')]);
  const context = await guardedHost({ calibrationRegistry: registry });
  const originalScanSink = credentials.scanSink;
  let suppressedScreenerAttempts = 0;
  const scanSpy = jest.spyOn(credentials, 'scanSink').mockImplementation((message, secretRegistry) => {
    if (
      message.sink === 'evidence'
      && message.direction === 'internal'
      && typeof message.content === 'object'
      && message.content !== null
      && (message.content as { role?: string; matchStatus?: string }).role === 'screener'
      && (message.content as { matchStatus?: string }).matchStatus === 'unrecognized'
    ) {
      suppressedScreenerAttempts++;
      return { action: 'refuse', code: 'secret_detected' };
    }
    return originalScanSink(message, secretRegistry);
  });
  try {
    const session = await openSession(context);
    expect((await context.post(settings, {
      action: 'apply',
      enabled: true,
      preferences: {
        generator: generatorPreference(peer.base),
        screener: { kind: 'local_decisions', requestedModel: 'kev-4b-2026-11-01', canonicalBaseUrl: peer.screenerBase },
        caps: A7_LIMITS.launch,
      },
    })).status).toBe(200);
    const view = await settingsView(context);
    expect((await context.post(session.ai + 'consent', discoveryConsent(view, { roles: ['generator', 'screener'] }), session.headers)).status).toBe(200);
    const approved = await stageAndApproveDiscovery(context, session, [
      ['first.txt', Buffer.from('First synthetic passage.')],
      ['second.txt', Buffer.from('Second synthetic passage.')],
    ]);
    const started = await context.post(session.ai + 'run/start', { handle: approved.startHandle, digest: approved.digest }, session.headers);
    expect(started.status).toBe(200);
    const { runId } = JSON.parse(started.body) as { ok: boolean; runId: string };
    const review = await pollDiscoveryReady(context, session, runId);
    expect(suppressedScreenerAttempts).toBe(1);
    expect(review.calibrationStatus).toBe('unverified');
    expect(review.calibrationReason).toBe('mixed_models');
    expect(JSON.stringify(review)).not.toContain(driftSentinel);
  } finally {
    scanSpy.mockRestore();
    await context.dispose();
    await peer.dispose();
  }
});

test('PR 2B: standalone createLoopbackServer uses shipped packaged manifest (unmeasured) by default and honors verified/tampered manifests', async () => {
  const prevHome = process.env.HOME;
  const prevUserProfile = process.env.USERPROFILE;
  const regSpy = jest.spyOn(listeners, 'registerListener').mockResolvedValue(async () => undefined);

  const runViaLoopback = async (
    makeRegistry?: (screenerBase: string) => CalibrationRegistry,
    forceProductionSignature = false,
  ) => {
    const peer = await discoveryPeer({ withScreenTool: true, screenerModels: ['kev-4b-2026-11-01', 'kev-4b-2026-11-01'] });
    const isolatedHome = await fs.mkdtemp(path.join(tmpdir(), 'bp-pr2b-launch-home-'));
    process.env.HOME = isolatedHome;
    process.env.USERPROFILE = isolatedHome;
    const calibrationRegistry = makeRegistry?.(peer.screenerBase);
    const server = forceProductionSignature
      ? (createLoopbackServer as unknown as (k: 'workbench', o: unknown) => http.Server)('workbench', { calibrationRegistry })
      : (calibrationRegistry
        ? createLoopbackServerForTest('workbench', { calibrationRegistry })
        : createLoopbackServer('workbench'));
    try {
      const port = await listen(server);
      const home = await call(port, '/');
      expect(home.status).toBe(200);
      const token = launchToken(home.body);
      const post = (route: string, body: unknown, overrides?: Record<string, string>) => call(port, route, 'POST', body, token, overrides);
      const upload = (route: string, name: string, bytes: Buffer, overrides: Record<string, string> = {}) => new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = http.request({
          host: '127.0.0.1', port, path: route, method: 'POST', agent: false,
          headers: {
            Origin: 'http://127.0.0.1:' + port, 'Sec-Fetch-Site': 'same-origin', 'X-Workbench-Token': token,
            'Content-Type': 'application/octet-stream', 'Content-Length': String(bytes.length),
            'X-Blueprint-Size': String(bytes.length), 'X-Blueprint-Filename': encodeURIComponent(name), ...overrides,
          },
        }, res => {
          let text = '';
          res.setEncoding('utf8');
          res.on('data', chunk => { text += chunk; });
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text }));
        });
        req.setTimeout(3_000, () => req.destroy(new Error('Upload timed out')));
        req.on('error', reject);
        req.end(bytes);
      });
      const fakeCtx = { post, upload } as unknown as HostContext;
      const session = await openSession(fakeCtx);
      expect((await post(settings, {
        action: 'apply',
        enabled: true,
        preferences: {
          generator: generatorPreference(peer.base),
          screener: { kind: 'local_decisions', requestedModel: 'kev-4b-2026-11-01', canonicalBaseUrl: peer.screenerBase },
          caps: A7_LIMITS.launch,
        },
      })).status).toBe(200);
      const view = await settingsView(fakeCtx);
      expect((await post(session.ai + 'consent', discoveryConsent(view, { roles: ['generator', 'screener'] }), session.headers)).status).toBe(200);
      const approved = await stageAndApproveDiscovery(fakeCtx, session, [
        ['first.txt', Buffer.from('First synthetic passage.')],
        ['second.txt', Buffer.from('Second synthetic passage.')],
      ]);
      const started = await post(session.ai + 'run/start', { handle: approved.startHandle, digest: approved.digest }, session.headers);
      expect(started.status).toBe(200);
      const { runId } = JSON.parse(started.body) as { ok: boolean; runId: string };
      return await pollDiscoveryReady(fakeCtx, session, runId);
    } finally {
      await close(server);
      await peer.dispose();
      await fs.rm(isolatedHome, { recursive: true, force: true });
    }
  };

  try {
    // 1. Default shipped packaged manifest starts empty -> unmeasured
    const shippedDefault = await runViaLoopback();
    expect(shippedDefault.calibrationStatus).toBe('unverified');
    expect(shippedDefault.calibrationReason).toBe('unmeasured');

    // 2. Approved verified manifest -> verified
    const verified = await runViaLoopback(base => trustedManifestRegistry([passingEntry(base, 'kev-4b-2026-11-01')]));
    expect(verified.calibrationStatus).toBe('verified');
    expect(verified.calibrationReason).toBeNull();

    // 3. Tampered manifest -> untrusted_manifest
    const untrusted = await runViaLoopback(base => trustedManifestRegistry([passingEntry(base, 'kev-4b-2026-11-01')], true));
    expect(untrusted.calibrationStatus).toBe('unverified');
    expect(untrusted.calibrationReason).toBe('untrusted_manifest');

    // 4. Production createLoopbackServer ignores any untyped runtime calibrationRegistry override
    const prodBypassIgnored = await runViaLoopback(base => trustedManifestRegistry([passingEntry(base, 'kev-4b-2026-11-01')]), true);
    expect(prodBypassIgnored.calibrationStatus).toBe('unverified');
    expect(prodBypassIgnored.calibrationReason).toBe('unmeasured');
  } finally {
    regSpy.mockRestore();
    if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
    if (prevUserProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = prevUserProfile;
  }
});

test('PR 2B: pre-send beforePhysicalSend veto is not counted as a physical screener send and does not poison verified calibration', async () => {
  const peer = await discoveryPeer({ withScreenTool: true, screenerModels: ['kev-4b-2026-11-01', 'kev-4b-2026-11-01'] });
  const registry = trustedManifestRegistry([passingEntry(peer.screenerBase, 'kev-4b-2026-11-01')]);
  let sendAttempts = 0;
  let vetoedSecondScreener = false;
  const context = await guardedHost({
    calibrationRegistry: registry,
    beforePhysicalSend: () => {
      sendAttempts++;
      // Generator turns 1 (retrieve_pairs) & 2 (screen_pairs) are attempts 1-2;
      // screener pair-001 is attempt 3; veto screener pair-002 (attempt 4) before physical send.
      if (sendAttempts === 4) {
        vetoedSecondScreener = true;
        throw new Error('pre_send_veto');
      }
    },
  });
  try {
    const session = await openSession(context);
    expect((await context.post(settings, {
      action: 'apply',
      enabled: true,
      preferences: {
        generator: generatorPreference(peer.base),
        screener: { kind: 'local_decisions', requestedModel: 'kev-4b-2026-11-01', canonicalBaseUrl: peer.screenerBase },
        caps: A7_LIMITS.launch,
      },
    })).status).toBe(200);
    const view = await settingsView(context);
    expect((await context.post(session.ai + 'consent', discoveryConsent(view, { roles: ['generator', 'screener'] }), session.headers)).status).toBe(200);
    const approved = await stageAndApproveDiscovery(context, session, [
      ['first.txt', Buffer.from('First synthetic passage.')],
      ['second.txt', Buffer.from('Second synthetic passage.')],
    ]);
    const started = await context.post(session.ai + 'run/start', { handle: approved.startHandle, digest: approved.digest }, session.headers);
    expect(started.status).toBe(200);
    const { runId } = JSON.parse(started.body) as { ok: boolean; runId: string };
    const review = await pollDiscoveryReady(context, session, runId);
    expect(vetoedSecondScreener).toBe(true);
    expect(peer.screenerRequests).toHaveLength(1);
    expect(review.calibrationStatus).toBe('verified');
    expect(review.calibrationReason).toBeNull();
  } finally {
    await context.dispose();
    await peer.dispose();
  }
});

test('PR 2B: createLoopbackServer skips shipped calibration manifest verification when BLUEPRINT_AI=off or diagnostics are unsafe', async () => {
  const prevAi = process.env.BLUEPRINT_AI;
  const loaderSpy = jest.spyOn(await import('../../../../src/blueprint/ai/calibrationRegistry'), 'createShippedCalibrationRegistry');
  const regSpy = jest.spyOn(listeners, 'registerListener').mockResolvedValue(async () => undefined);
  try {
    // 1. BLUEPRINT_AI=off skips manifest verification
    process.env.BLUEPRINT_AI = 'off';
    const offServer = createLoopbackServer('workbench');
    await close(offServer);
    expect(loaderSpy).not.toHaveBeenCalled();

    // 2. diagnosticsSafe=false skips manifest verification
    delete process.env.BLUEPRINT_AI;
    const diagSpy = jest.spyOn(diagnostics, 'diagnosticsSafe').mockReturnValue(false);
    try {
      const unsafeServer = createLoopbackServer('workbench');
      await close(unsafeServer);
      expect(loaderSpy).not.toHaveBeenCalled();
    } finally {
      diagSpy.mockRestore();
    }
  } finally {
    loaderSpy.mockRestore();
    regSpy.mockRestore();
    if (prevAi === undefined) delete process.env.BLUEPRINT_AI; else process.env.BLUEPRINT_AI = prevAi;
  }
});

test.each(['local_request', 'evidence', 'session_created'])('credential check failure at %s is distinct from a match', async sink => {
  const context = await guardedHost();
  const original = credentials.scanSink;
  const spy = jest.spyOn(credentials, 'scanSink').mockImplementation((message, registry) => {
    if (message.sink === sink) throw new Error('private exception detail');
    return original(message, registry);
  });
  const create = { title: 'Synthetic', customerRef: 'synthetic', profile: 'business_only', responsibleStaffRole: 'staff' };
  try {
    const failed = await context.post('/api/workbench/sessions', { create });
    expect(failed.status).toBe(422);
    expect(JSON.parse(failed.body)).toEqual({ok:false, error:'credential_check_failed'});
    expect(context.onCheckFailure.mock.calls).toEqual([['scanner_exception']]);
    spy.mockRestore();
    const key = 'synthetic-registered-credential';
    expect((await context.post(settings, config('http://127.0.0.1:9/v1'))).status).toBe(200);
    expect((await context.post('/api/workbench/ai/key', {
      action: 'set', binding: keyBinding(await settingsView(context)), key,
    })).status).toBe(200);
    const match = await context.post('/api/workbench/sessions', { create: {...create, title: key} });
    expect(match.status).toBe(422);
    expect(JSON.parse(match.body)).toEqual({ok:false, error:'secret_detected'});
  } finally { spy.mockRestore(); await context.dispose(); }
});

test('session_imported check failure releases only the unreported new session', async () => {
  const context = await guardedHost();
  const original = credentials.scanSink;
  const spy = jest.spyOn(credentials, 'scanSink').mockImplementation((message, registry) => {
    if (message.sink === 'session_imported') throw new Error('private import detail');
    return original(message, registry);
  });
  try {
    const source = await openSession(context);
    const analyzed = await context.post('/api/workbench/session/import/analyze', {
      fileBase64: Buffer.from(JSON.stringify(source.document)).toString('base64'),
      expectedSnapshot: source.snapshot,
    }, source.headers);
    expect(analyzed.status).toBe(200);
    const analysis = JSON.parse(analyzed.body);
    const applied = await context.post('/api/workbench/session/import/apply', {
      mode: 'new_session', analysisId: analysis.releaseReview.pendingImport.analysisId,
      expectedSnapshot: analysis.snapshot, expectedRelease: analysis.releaseGuard,
    }, { ...source.headers, 'X-Workbench-Epoch': String(analysis.mutationEpoch) });
    expect(applied.status).toBe(422);
    expect(JSON.parse(applied.body)).toEqual({ ok: false, error: 'credential_check_failed' });
    expect(context.onCheckFailure.mock.calls).toEqual([['scanner_exception']]);
    expect(context.store.size).toBe(1);
    expect(context.store.getLive(source.id)).toBeDefined();
  } finally { spy.mockRestore(); await context.dispose(); }
});

test('concurrent checks isolate a scanner failure from a clean request', async () => {
  const context = await guardedHost();
  const original = credentials.scanSink;
  const spy = jest.spyOn(credentials, 'scanSink').mockImplementation((message, registry) => {
    if (message.sink === 'evidence' && JSON.stringify(message.content).includes('Synthetic throw')) {
      throw new Error('private scanner exception');
    }
    return original(message, registry);
  });
  const create = (title: string) => context.api.handle({
    method: 'POST', path: '/api/workbench/sessions',
    body: { create: { title, customerRef: 'synthetic', profile: 'business_only', responsibleStaffRole: 'staff' } },
  });
  try {
    const [failed, clean] = await Promise.all([create('Synthetic throw'), create('Synthetic clean')]);
    expect(failed).toMatchObject({ status: 422, body: { ok: false, error: 'credential_check_failed' } });
    expect(clean).toMatchObject({ status: 200, body: { ok: true } });
    expect(context.store.size).toBe(1);
    expect(context.onCheckFailure.mock.calls).toEqual([['scanner_exception']]);
  } finally { spy.mockRestore(); await context.dispose(); }
});

test.each([
  ['local_request', 'request_check'],
  ['evidence', 'internal_check'],
  ['session_created', 'response_check'],
  ['unavailable', 'host_unavailable'],
])('reports only a fixed diagnostic for %s', async (sink, label) => {
  const context = await guardedHost({ diagnosticsSafe: sink !== 'unavailable', throwAtSink: sink });
  const { api, onCheckFailure } = context;
  try {
    const result = await api.handle({ method: 'POST', path: '/api/workbench/sessions',
      body: { create: { title: 'Synthetic', customerRef: 'synthetic', profile: 'business_only', responsibleStaffRole: 'staff' } } });
    expect(result.body).toEqual({ ok: false, error: 'credential_check_failed' });
    expect(onCheckFailure.mock.calls).toEqual([[label]]);
  } finally { await context.dispose(); }
});

test('P2-1: outbound scanner failure during save preparation rolls back pending save so retry succeeds without 409 save_pending', async () => {
  const { createLifecycle } = require('../../../../src/blueprint/workbench/ui/lifecycle.js') as {
    createLifecycle: (
      token: string,
      fetcher: (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{
        ok: boolean;
        status: number;
        json: () => Promise<unknown>;
      }>,
    ) => {
      activate: (payload: unknown) => void;
      prepareSave: () => Promise<{ ok: boolean; status?: number; file?: { saveId: string; name: string; bytes: string; digest: string; revision: number } }>;
      state: () => { pendingSave: unknown; saveUncertain: boolean };
    };
  };
  const context = await guardedHost();
  const original = credentials.scanSink;
  let failOutboundSave = false;
  const spy = jest.spyOn(credentials, 'scanSink').mockImplementation((message, registry) => {
    if (failOutboundSave && message.sink === 'browser_response' && message.direction === 'outbound') {
      throw new Error('synthetic outbound scanner failure');
    }
    return original(message, registry);
  });
  try {
    const session = await openSession(context);
    const fetcher = async (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => {
      const parsedBody = init?.body ? (JSON.parse(init.body) as unknown) : undefined;
      const res = await context.post(url, parsedBody, {
        ...(init?.headers?.['X-Workbench-Session'] ? { 'X-Workbench-Session': init.headers['X-Workbench-Session'] } : {}),
        ...(init?.headers?.['X-Workbench-Epoch'] ? { 'X-Workbench-Epoch': init.headers['X-Workbench-Epoch'] } : {}),
      });
      return {
        ok: res.status >= 200 && res.status < 300,
        status: res.status,
        json: async () => JSON.parse(res.body) as unknown,
      };
    };
    const life = createLifecycle('synthetic-launch-key', fetcher);
    life.activate(session);

    failOutboundSave = true;
    const failed = await life.prepareSave();
    expect(failed.ok).toBe(false);
    expect(failed.status).toBe(422);
    expect(context.onCheckFailure.mock.calls).toEqual([['scanner_exception']]);
    expect(life.state().pendingSave).toBe(false);

    // Once the transient scanner fault clears, retrying save preparation must succeed rather than hit 409 save_pending.
    failOutboundSave = false;
    const retried = await life.prepareSave();
    expect(retried.status).not.toBe(409);
    expect(retried.ok).toBe(true);
    expect(retried.file?.saveId).toMatch(/^[a-f0-9]{64}$/);
    expect(life.state().pendingSave).toBe(true);
  } finally {
    spy.mockRestore();
    await context.dispose();
  }
});
