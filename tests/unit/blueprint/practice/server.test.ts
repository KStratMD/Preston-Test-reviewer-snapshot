import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createPracticeServer } from '../../../../src/blueprint/practice/server';
import { LIMITS } from '../../../../src/blueprint/practice/contracts';

let server: http.Server; let port: number; let token: string; let dir: string;
const handle = jest.fn(async () => ({ status: 200, body: { ok: true } }));
const call = (route: string, method = 'GET', body = '', headers: Record<string, string> = {}) => new Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, path: route, method, headers: { ...(method === 'POST' ? { Origin: `http://127.0.0.1:${port}`, 'Content-Type': 'application/json' } : {}), ...headers } }, res => { let text = ''; res.on('data', chunk => { text += chunk; }); res.on('error', reject); res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text, headers: res.headers })); });
  req.on('error', reject); req.end(body);
});
const raw = (data: string, timeoutMs = 4000) => new Promise<string>((resolve, reject) => {
  const socket = net.connect(port, '127.0.0.1'); let response = '';
  const timer = setTimeout(() => { socket.destroy(); reject(new Error('socket did not close')); }, timeoutMs);
  socket.on('error', () => undefined); socket.on('data', chunk => { response += chunk.toString(); });
  socket.on('close', () => { clearTimeout(timer); resolve(response); }); socket.on('connect', () => socket.write(data));
});
const upload = (extra: string, body = '') => `POST /api/practice/sessions HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\nContent-Type: application/json\r\nX-Practice-Token: ${token}\r\n${extra}\r\n${body}`;
beforeAll(async () => {
  jest.useRealTimers(); dir = fs.mkdtempSync(path.join(os.tmpdir(), 'practice-host-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<meta name="practice-token" content="__PRACTICE_TOKEN__">');
  server = createPracticeServer({ assetDir: dir, sharedAssetDir: dir, api: { handle }, headerTimeoutMs: 250, requestTimeoutMs: 700 });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); port = (server.address() as AddressInfo).port;
  token = (await call('/')).body.match(/content="([a-f0-9]{64})"/)?.[1] ?? '';
});
beforeEach(() => { jest.useRealTimers(); handle.mockClear(); });
afterAll(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); fs.rmSync(dir, { recursive: true, force: true }); });

it('keeps the connection open for page files and bodyless GETs so browsers can reuse it', async () => {
  const assets = fs.mkdtempSync(path.join(os.tmpdir(), 'practice-reuse-'));
  for (const name of ['practice.js', 'coach.js', 'view.js']) fs.writeFileSync(path.join(assets, name), '// synthetic');
  fs.writeFileSync(path.join(assets, 'index.html'), '<meta name="practice-token" content="__PRACTICE_TOKEN__">');
  const reuse = createPracticeServer({ assetDir: assets, sharedAssetDir: assets, api: { handle } });
  await new Promise<void>(resolve => reuse.listen(0, '127.0.0.1', resolve));
  const reusePort = (reuse.address() as AddressInfo).port;
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const get = (route: string) => new Promise<{ status: number; connection?: string; reused: boolean }>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: reusePort, path: route, agent }, res => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode ?? 0, connection: res.headers.connection, reused: req.reusedSocket }));
      res.on('error', reject);
    });
    req.on('error', reject); req.end();
  });
  try {
    const results = [];
    for (const route of ['/', '/practice.js', '/coach.js', '/view.js']) results.push(await get(route));
    expect(results.map(r => r.status)).toEqual([200, 200, 200, 200]);
    expect(results.map(r => r.connection)).toEqual(['keep-alive', 'keep-alive', 'keep-alive', 'keep-alive']);
    expect(results.slice(1).every(r => r.reused)).toBe(true);
  } finally {
    agent.destroy(); reuse.closeAllConnections();
    await new Promise<void>(resolve => reuse.close(() => resolve()));
    fs.rmSync(assets, { recursive: true, force: true });
  }
});

it('restricts binding, host, token, origin, methods, sessions, assets and routes', async () => {
  expect(() => createPracticeServer({ api: { handle } }).listen(0, '0.0.0.0')).toThrow();
  expect(() => createPracticeServer({ api: { handle } }).listen({ host: '127.0.0.1', fd: 1 })).toThrow();
  expect(token).toMatch(/^[a-f0-9]{64}$/);
  const home = await call('/'); expect(home.headers).toMatchObject({ 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' });
  expect(home.headers['content-security-policy']).not.toContain('unsafe-inline'); expect(home.headers['access-control-allow-origin']).toBeUndefined();
  expect((await call('/practice.js')).status).toBe(404); expect((await call('/ordinary-adapter.js')).status).toBe(404); expect((await call('/lifecycle.js')).status).toBe(404); expect((await call('/api/workbench/session')).status).toBe(404);
  const index = path.join(dir, 'index.html'); const template = fs.readFileSync(index, 'utf8');
  fs.unlinkSync(index); try { expect((await call('/')).status).toBe(404); } finally { fs.writeFileSync(index, template); }
  fs.writeFileSync(path.join(dir, 'practice.js'), 'asset'); expect((await call('/practice.js')).body).toBe('asset');
  fs.writeFileSync(path.join(dir, 'practice-shell-state.js'), 'state asset'); expect((await call('/practice-shell-state.js')).body).toBe('state asset');
  expect((await call('/api/practice/catalog', 'GET', '', { Host: `localhost:${port}`, 'X-Practice-Token': token })).status).toBe(403);
  expect((await call('/api/practice/catalog')).status).toBe(403);
  expect((await call('/api/practice/catalog', 'GET', '', { 'X-Practice-Token': token, 'Sec-Fetch-Site': 'cross-site' })).status).toBe(403);
  expect((await call('/api/practice/catalog', 'POST', '{}', { 'X-Practice-Token': token })).status).toBe(405);
  expect((await call('/api/practice/sessions', 'POST', '{}', { 'X-Practice-Token': token, Origin: 'http://example.invalid' })).status).toBe(403);
  const session = 'a'.repeat(64); const route = `/api/practice/sessions/${session}`;
  expect((await call(route, 'GET', '', { 'X-Practice-Token': token, 'X-Practice-Session': 'b'.repeat(64) })).status).toBe(403);
  expect((await call(route, 'GET', '', { 'X-Practice-Token': token, 'X-Practice-Session': session })).status).toBe(200);
  expect((await call(`${route}/not-real`, 'POST', '{}', { 'X-Practice-Token': token, 'X-Practice-Session': session })).status).toBe(404);
  expect((await call('/api/practice/catalog?x=1', 'GET', '', { 'X-Practice-Token': token })).status).toBe(404);
});

it('assembles the shared view and serves only explicitly named shared assets', async () => {
  const index = path.join(dir, 'index.html');
  const original = fs.readFileSync(index, 'utf8');
  fs.writeFileSync(path.join(dir, 'view.html'), '<section id="shared-view">Shared view</section>');
  fs.writeFileSync(path.join(dir, 'view.js'), 'shared view script');
  fs.writeFileSync(path.join(dir, 'workbench.css'), 'shared style');
  try {
    fs.writeFileSync(index, `${original}<!-- practice:view -->`);
    const home = await call('/');
    expect(home.status).toBe(200);
    expect(home.body).toContain('<section id="shared-view">Shared view</section>');
    expect(home.body).toContain(token);
    expect((await call('/view.js')).body).toBe('shared view script');
    expect((await call('/workbench.css')).body).toBe('shared style');
    expect((await call('/view.html')).status).toBe(404);
    expect((await call('/ordinary-adapter.js')).status).toBe(404);
    fs.writeFileSync(index, `${original}<!-- practice:view --><!-- practice:view -->`);
    expect((await call('/')).status).toBe(500);
  } finally { fs.writeFileSync(index, original); }
});

it('protects playground and D operation routes with the existing host transaction guards', async () => {
  const id = 'a'.repeat(64); const auth = { 'X-Practice-Token': token, 'X-Practice-Session': id };
  expect((await call('/api/practice/playground', 'POST', '{}')).status).toBe(403);
  expect((await call('/api/practice/playground', 'GET', '', auth)).status).toBe(405);
  expect((await call('/api/practice/playground', 'POST', '{}', auth)).status).toBe(200);
  for (const action of ['acceptance', 'v1-projection', 'legacy-exports']) {
    const route = `/api/practice/sessions/${id}/${action}`;
    expect((await call(route, 'POST', '{}', { 'X-Practice-Token': token })).status).toBe(403);
    expect((await call(route, 'GET', '', auth)).status).toBe(405);
    expect((await call(route, 'POST', '{}', auth)).status).toBe(200);
  }
});

it('default host starts core D and restores its save through the D-enabled worker', async () => {
  const host = createPracticeServer(); await new Promise<void>(resolve => host.listen(0, '127.0.0.1', resolve));
  const hostPort = (host.address() as AddressInfo).port;
  let launch = '';
  const request = (route: string, body?: unknown, id?: string) => new Promise<{ status: number; text: string; body: any }>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: hostPort, path: route, method: body === undefined ? 'GET' : 'POST', headers: { 'X-Practice-Token': launch, ...(id ? { 'X-Practice-Session': id } : {}), ...(body === undefined ? {} : { Origin: `http://127.0.0.1:${hostPort}`, 'Content-Type': 'application/json' }) } }, res => {
      let text = ''; res.on('data', chunk => { text += chunk; }); res.on('end', () => { let json; try { json = JSON.parse(text); } catch { json = null; } resolve({ status: res.statusCode ?? 0, text, body: json }); });
    }); req.on('error', reject); req.end(body === undefined ? undefined : JSON.stringify(body));
  });
  try {
    launch = (await request('/')).text.match(/[a-f0-9]{64}/)![0];
    const tuple = { scenarioId: 'd-mappings', scenarioVersion: 1, path: 'technical', scenarioSchemaVersion: 2, practiceSchemaVersion: 2, curriculumVersion: 2, graderVersion: 2 };
    expect((await request('/api/practice/sessions', { ...tuple, scenarioVersion: 2 })).status).toBe(422);
    const start = await request('/api/practice/sessions', tuple); expect(start.status).toBe(200);
    const s = start.body.session; const guards = { expectedRevision: s.revision, expectedEpoch: s.epoch };
    const checks = await request(`/api/practice/sessions/${s.sessionId}/test-mappings`, { ...guards, mappingIds: start.body.document.technical.mappings.map((m: { id: string }) => m.id) }, s.sessionId);
    expect(checks.status).toBe(200); expect(checks.body.session.evidenceGen).toBeGreaterThan(s.evidenceGen);
    const checked = await request(`/api/practice/sessions/${s.sessionId}/check`, { ...guards, taskId: start.body.lesson.currentTaskId, answers: { choices: {} } }, s.sessionId);
    expect(checked.status).toBe(200); expect(checked.body.assessment.taskId).toBe(start.body.lesson.currentTaskId);
    const saved = await request(`/api/practice/sessions/${s.sessionId}/save`, guards, s.sessionId); expect(saved.status).toBe(200);
    const tampered = JSON.parse(saved.body.bytes); tampered.graderVersion = 1;
    expect((await request('/api/practice/sessions', { restore: JSON.stringify(tampered) })).status).toBe(422);
    for (const scenario of [{ id: 'd-unknown', version: 1 }, { id: 'd-mappings', version: 999 }]) {
      expect((await request('/api/practice/sessions', { restore: JSON.stringify({ ...JSON.parse(saved.body.bytes), scenario }) })).status).toBe(422);
    }
    const gradedAsPlayground = { ...JSON.parse(saved.body.bytes), mode: 'playground' };
    expect((await request('/api/practice/sessions', { restore: JSON.stringify(gradedAsPlayground) })).status).toBe(422);
    const restored = await request('/api/practice/sessions', { restore: saved.body.bytes }); expect(restored.status).toBe(200);
    expect(restored.body.session).toMatchObject({ scenarioId: 'd-mappings', practiceSchemaVersion: 2, restored: true });
    expect(restored.body.assessment.taskId).toBe(restored.body.lesson.currentTaskId);
    const playground = await request('/api/practice/playground', tuple); expect(playground.status).toBe(200);
    const p = playground.body.session;
    const pSaved = await request(`/api/practice/sessions/${p.sessionId}/save`, { expectedRevision: p.revision, expectedEpoch: p.epoch }, p.sessionId);
    const pRestored = await request('/api/practice/sessions', { restore: pSaved.body.bytes }); expect(pRestored.status).toBe(200);
    expect(pRestored.body.session.mode).toBe('playground'); expect(pRestored.body.assessment).toBeNull();
    expect((await request(`/api/practice/sessions/${pRestored.body.session.sessionId}/check-all`, { expectedRevision: pRestored.body.session.revision, expectedEpoch: pRestored.body.session.epoch }, pRestored.body.session.sessionId)).status).toBe(403);
  } finally { host.closeAllConnections(); await new Promise<void>(resolve => host.close(() => resolve())); }
}, 30000);

it.each([LIMITS.bodyBytes + 1, 4 * LIMITS.bodyBytes])('delivers complete 413 JSON for sequential %i-byte uploads without resets', async size => {
  const body = 'x'.repeat(size);
  for (let round = 0; round < 4; round++) {
    const response = await call('/api/practice/sessions', 'POST', body, { 'X-Practice-Token': token });
    expect(response.status).toBe(413);
    expect(JSON.parse(response.body)).toEqual({ ok: false, error: 'body_too_large' });
  }
  expect(handle).not.toHaveBeenCalled();
});

it('delivers a length-delimited 413 and closes a stalled oversize upload within 1.5 seconds', async () => {
  const response = await raw(upload(`Content-Length: ${4 * LIMITS.bodyBytes}\r\n`, '{'), 1500);
  expect(response).toMatch(/^HTTP\/1\.1 413/);
  expect(response).toMatch(/\r\nConnection: close\r\n/i);
  expect(response).toMatch(/\r\nContent-Length: 37\r\n/i);
  expect(response.split('\r\n\r\n')[1]).toBe('{"ok":false,"error":"body_too_large"}');
  expect(handle).not.toHaveBeenCalled();
});

it('delivers only one complete 413 when a full oversize upload precedes a valid pipelined request', async () => {
  const next = `GET /api/practice/catalog HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nX-Practice-Token: ${token}\r\n\r\n`;
  const response = await raw(upload(`Content-Length: ${4 * LIMITS.bodyBytes}\r\n`, 'x'.repeat(4 * LIMITS.bodyBytes)) + next, 1500);
  expect(response.match(/HTTP\/1\.1 /g)).toHaveLength(1);
  expect(response).toMatch(/^HTTP\/1\.1 413/);
  expect(response).toMatch(/\r\nContent-Length: 37\r\n/i);
  expect(response.split('\r\n\r\n')[1]).toBe('{"ok":false,"error":"body_too_large"}');
  expect(handle).not.toHaveBeenCalled();
});

it('rejects declared, streamed and unauthenticated uploads without EOF and never dispatches a pipelined request after rejection', async () => {
  const next = `GET /api/practice/catalog HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nX-Practice-Token: ${token}\r\n\r\n`;
  expect(await raw(upload(`Content-Length: ${LIMITS.bodyBytes + 1}\r\n`, '{'))).toMatch(/^HTTP\/1\.1 413/);
  const chunk = 'x'.repeat(256 * 1024); const chunks = Array(5).fill(`${chunk.length.toString(16)}\r\n${chunk}\r\n`).join('');
  expect(await raw(upload('Transfer-Encoding: chunked\r\n', chunks))).toMatch(/^HTTP\/1\.1 413/);
  expect(await raw(upload('Content-Length: 100000\r\nX-Practice-Token: wrong\r\n', '{'))).toMatch(/^HTTP\/1\.1 (400|403)/);
  const result = await raw(upload('Content-Length: 1\r\n', '{') + next);
  expect(result).toMatch(/^HTTP\/1\.1 400/); expect(result).not.toMatch(/HTTP\/1\.1 200/); expect(handle).not.toHaveBeenCalled();
  const streamedPipeline = await raw(upload('Transfer-Encoding: chunked\r\n', `${chunks}0\r\n\r\n${next}`));
  expect(streamedPipeline).toMatch(/^HTTP\/1\.1 413/); expect(streamedPipeline).not.toMatch(/HTTP\/1\.1 200/); expect(handle).not.toHaveBeenCalled();
});

it('recovers after header and request deadlines and after in-flight saturation', async () => {
  expect(await raw('GET / HTTP/1.1\r\n')).toBe('');
  expect(await raw(upload('Content-Length: 10\r\n', '{'))).toMatch(/^HTTP\/1\.1 408/);
  const sockets: net.Socket[] = [];
  try {
    for (let i = 0; i < LIMITS.inFlight; i++) {
      const socket = net.connect(port, '127.0.0.1'); sockets.push(socket); socket.on('error', () => undefined);
      await new Promise<void>(resolve => socket.once('connect', () => { socket.write(upload('Content-Length: 100\r\n', '{')); resolve(); }));
    }
    expect(await raw(upload('Content-Length: 100\r\n', '{'))).toMatch(/^HTTP\/1\.1 503/);
  } finally { for (const socket of sockets) socket.destroy(); }
  await new Promise(resolve => setTimeout(resolve, 100));
  expect((await call('/api/practice/catalog', 'GET', '', { 'X-Practice-Token': token })).status).toBe(200);
});

it('does not dispatch a pipelined request behind a delayed API rejection', async () => {
  let release!: () => void; let started!: () => void;
  const began = new Promise<void>(resolve => { started = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  handle.mockImplementationOnce(async () => { started(); await gate; return { status: 422, body: { ok: false } }; });
  const next = `GET /api/practice/catalog HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nX-Practice-Token: ${token}\r\n\r\n`;
  const result = raw(upload('Content-Length: 2\r\n', '{}') + next);
  await began; expect(handle).toHaveBeenCalledTimes(1); release();
  expect(await result).toMatch(/^HTTP\/1\.1 422/); expect(handle).toHaveBeenCalledTimes(1);
});

it('sets a connection cap and recovers after a held connection closes', async () => {
  expect(server.maxConnections).toBe(LIMITS.connections);
  const sockets: net.Socket[] = [];
  try {
    for (let i = 0; i < LIMITS.connections; i++) {
      const socket = net.connect(port, '127.0.0.1'); sockets.push(socket); socket.on('error', () => undefined);
      await new Promise<void>(resolve => socket.once('connect', resolve));
    }
    const overflow = await new Promise<string>(resolve => {
      const socket = net.connect(port, '127.0.0.1'); socket.on('error', () => resolve('closed')); socket.on('close', () => resolve('closed'));
      setTimeout(() => { socket.destroy(); resolve('timeout'); }, 1000).unref();
    });
    expect(overflow).toBe('closed');
  } finally { for (const socket of sockets) socket.destroy(); }
  await new Promise(resolve => setTimeout(resolve, 100));
  expect((await call('/health')).status).toBe(200);
});

it('P3-1: launcher stop and other routes enforce authorization and require an explicit empty JSON object body', async () => {
  // Without launcher configured, both routes return 404.
  for (const route of ['/api/blueprint/stop', '/api/blueprint/other']) {
    expect((await call(route, 'POST', '{}', { 'X-Practice-Token': token })).status).toBe(404);
  }

  const actions: Array<'stop' | 'other'> = [];
  const managed = createPracticeServer({
    assetDir: dir,
    sharedAssetDir: dir,
    api: { handle },
    launcher: action => { actions.push(action); },
  });
  await new Promise<void>(resolve => managed.listen(0, '127.0.0.1', resolve));
  const localPort = (managed.address() as AddressInfo).port;
  const reqManaged = (
    route: string,
    method = 'POST',
    body = '{}',
    headers: Record<string, string> = {},
  ) => new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port: localPort,
      path: route,
      method,
      headers: {
        Host: `127.0.0.1:${localPort}`,
        ...(method === 'POST' ? { Origin: `http://127.0.0.1:${localPort}`, 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
    }, res => {
      let text = '';
      res.on('data', chunk => { text += String(chunk); });
      res.on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text }));
    });
    req.on('error', reject);
    req.end(body);
  });

  try {
    const home = await reqManaged('/', 'GET', '');
    const localToken = home.body.match(/content="([a-f0-9]{64})"/)?.[1] ?? '';
    expect(localToken).toMatch(/^[a-f0-9]{64}$/);
    const auth = { 'X-Practice-Token': localToken };

    for (const [route, expectedAction] of [['/api/blueprint/stop', 'stop'], ['/api/blueprint/other', 'other']] as const) {
      actions.length = 0;
      // Authorization and method guards
      expect((await reqManaged(route, 'GET', '', auth)).status).toBe(405);
      expect((await reqManaged(route, 'POST', '{}', {})).status).toBe(403);
      expect((await reqManaged(route, 'POST', '{}', { 'X-Practice-Token': '0'.repeat(64) })).status).toBe(403);
      expect((await reqManaged(route, 'POST', '{}', { ...auth, Host: `localhost:${localPort}` })).status).toBe(403);
      expect((await reqManaged(route, 'POST', '{}', { ...auth, Origin: 'http://example.invalid' })).status).toBe(403);
      expect((await reqManaged(route, 'POST', '{}', { ...auth, 'Sec-Fetch-Site': 'cross-site' })).status).toBe(403);
      expect((await reqManaged(route, 'POST', '{}', { ...auth, 'Content-Type': 'text/plain' })).status).toBe(403);

      // Empty, whitespace, malformed, non-object, and populated JSON bodies must all be rejected with 400
      for (const badBody of ['', '   ', '{', '[]', 'null', '123', '{"extra":true}']) {
        expect((await reqManaged(route, 'POST', badBody, auth)).status).toBe(400);
      }
      expect(actions).toEqual([]);

      // Explicit empty JSON object succeeds
      const ok = await reqManaged(route, 'POST', '{}', auth);
      expect(ok.status).toBe(200);
      expect(JSON.parse(ok.body)).toEqual({ ok: true });
      expect(actions).toEqual([expectedAction]);
    }
  } finally {
    managed.closeAllConnections();
    await new Promise<void>(resolve => managed.close(() => resolve()));
  }
});
