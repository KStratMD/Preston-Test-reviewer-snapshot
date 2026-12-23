import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { createWorkbenchServer, isLoopbackAddress, LARGE_BODY } from '../../../../src/blueprint/workbench/server';
import { createWorkbenchApi } from '../../../../src/blueprint/workbench/api';
import { SessionStore } from '../../../../src/blueprint/workbench/sessions';
import { defaultAuthoringDeps } from '../../../../src/blueprint/engagement/authoring';
import { digestCanonical } from '../../../../src/blueprint/engagement/canonical';

const LIMIT = 1024 * 1024;
let server: http.Server; let port: number; let token = '';
const api = { handle: jest.fn(async (req: { sessionId?: string }) => req.sessionId === 'synthetic-session' ? { status: 200, body: { ok: true } } : { status: 403, body: { ok: false } }) };
const call = (route: string, method = 'GET', body = '', headers: Record<string, string> = {}) => new Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, path: route, method, headers: { 'X-Workbench-Token': token, 'X-Workbench-Session': 'synthetic-session', ...(method === 'POST' ? { Origin: `http://127.0.0.1:${port}`, 'Content-Type': 'application/json' } : {}), ...headers } }, res => { let text = ''; res.on('data', c => { text += c; }); res.on('error', reject); res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text, headers: res.headers })); }); req.on('error', reject); req.end(body);
});
const raw = (headers: string, body = '', timeoutMs = 3000) => new Promise<string>((resolve, reject) => {
  const socket = net.connect(port, '127.0.0.1'); let response = ''; const timer = setTimeout(() => { socket.destroy(); reject(new Error('connection not released')); }, timeoutMs);
  socket.on('error', () => undefined); socket.on('data', c => { response += c.toString(); }); socket.on('close', () => { clearTimeout(timer); resolve(response); });
  socket.on('connect', () => socket.write(headers + body));
});
const header = (route: string, extra = '') => `POST ${route} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\nContent-Type: application/json\r\nX-Workbench-Token: ${token}\r\nX-Workbench-Session: synthetic-session\r\n${extra}\r\n`;
beforeAll(async () => { jest.useRealTimers(); server = createWorkbenchServer({ api }); await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); port = (server.address() as AddressInfo).port; token = (await call('/')).body.match(/content="([a-f0-9]{64})"/)?.[1] ?? ''; });
afterAll(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); });

it('keeps the connection open for page files and bodyless GETs so browsers can reuse it', async () => {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const get = (route: string) => new Promise<{ status: number; connection?: string; reused: boolean }>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: route, agent }, res => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode ?? 0, connection: res.headers.connection, reused: req.reusedSocket }));
      res.on('error', reject);
    });
    req.on('error', reject); req.end();
  });
  try {
    const results = [];
    for (const route of ['/', '/app.js', '/view.js', '/lifecycle.js']) results.push(await get(route));
    expect(results.map(r => r.status)).toEqual([200, 200, 200, 200]);
    expect(results.map(r => r.connection)).toEqual(['keep-alive', 'keep-alive', 'keep-alive', 'keep-alive']);
    expect(results.slice(1).every(r => r.reused)).toBe(true);
  } finally { agent.destroy(); }
});

it('guards the read-only question bank with host and launch token checks', async () => {
  api.handle.mockClear();
  expect((await call('/api/workbench/question-bank','GET','',{Host:'evil'})).status).toBe(403);
  expect((await call('/api/workbench/question-bank','GET','',{'X-Workbench-Token':''})).status).toBe(403);
  expect((await call('/api/workbench/question-bank','GET','',{'Sec-Fetch-Site':'cross-site'})).status).toBe(403);
  expect((await call('/api/workbench/question-bank','POST','{}')).status).toBe(405);
  expect(api.handle).not.toHaveBeenCalled();
  expect((await call('/api/workbench/question-bank')).status).toBe(200);
});

it('rejects oversize and malformed edit bodies before a stale epoch reaches the API', async () => {
  api.handle.mockClear();
  const headers = {'X-Workbench-Epoch':'999'};
  expect((await call('/api/workbench/session/edit','POST',JSON.stringify({pad:'x'.repeat(LIMIT)}),headers)).status).toBe(413);
  expect((await call('/api/workbench/session/edit','POST','{',headers)).status).toBe(400);
  expect(api.handle).not.toHaveBeenCalled();
});

it('delivers complete 413 JSON for sequential declared 4 MiB edit uploads without resets', async () => {
  api.handle.mockClear();
  const body = ' '.repeat(4 * LIMIT);
  for (let round = 0; round < 4; round++) {
    const response = await call('/api/workbench/session/edit', 'POST', body, { 'Content-Length': String(body.length), 'X-Workbench-Epoch': '999' });
    expect(response.status).toBe(413);
    expect(JSON.parse(response.body)).toEqual({ ok: false, error: 'Body too large' });
  }
  expect(api.handle).not.toHaveBeenCalled();
});

it('delivers complete 413 JSON for sequential declared session uploads above LARGE_BODY without resets', async () => {
  api.handle.mockClear();
  const body = ' '.repeat(LARGE_BODY + 1);
  for (let round = 0; round < 4; round++) {
    const response = await call('/api/workbench/sessions', 'POST', body, { 'Content-Length': String(body.length) });
    expect(response.status).toBe(413);
    expect(JSON.parse(response.body)).toEqual({ ok: false, error: 'Body too large' });
  }
  expect(api.handle).not.toHaveBeenCalled();
});

it('delivers a length-delimited 413 and closes a stalled declared 4 MiB upload within 1.5 seconds', async () => {
  api.handle.mockClear();
  // Await close rather than sleeping. Six times the 250 ms drain grace allows
  // scheduler headroom while catching a drain that waits for EOF or the 30 s request timeout.
  const response = await raw(header('/api/workbench/session/edit', `Content-Length: ${4 * LIMIT}\r\n`), '{', 1500);
  expect(response).toMatch(/^HTTP\/1\.1 413/);
  expect(response).toMatch(/\r\nConnection: close\r\n/i);
  expect(response).toMatch(/\r\nContent-Length: 37\r\n/i);
  expect(response.split('\r\n\r\n')[1]).toBe('{"ok":false,"error":"Body too large"}');
  expect(api.handle).not.toHaveBeenCalled();
});

it('delivers only one complete 413 for a full oversize upload followed by a valid pipelined API request', async () => {
  api.handle.mockClear();
  const first = header('/api/workbench/session/edit', `Content-Length: ${4 * LIMIT}\r\n`);
  const second = `GET /api/workbench/session HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nX-Workbench-Token: ${token}\r\nX-Workbench-Session: synthetic-session\r\nConnection: close\r\n\r\n`;
  const response = await raw(first, ' '.repeat(4 * LIMIT) + second, 1500);
  expect(response.match(/HTTP\/1\.1 /g)).toHaveLength(1);
  expect(response).toMatch(/^HTTP\/1\.1 413/);
  expect(response).toMatch(/\r\nContent-Length: 37\r\n/i);
  expect(response.split('\r\n\r\n')[1]).toBe('{"ok":false,"error":"Body too large"}');
  expect(api.handle).not.toHaveBeenCalled();
});

it.each(['old','proposed'] as const)('does not disclose the launch token in a repair with a token-bearing %s value', async which => {
  const store = new SessionStore();
  const realApi = createWorkbenchApi({store,authoring:defaultAuthoringDeps,now:()=>new Date().toISOString(),runner:{run:async()=>{},terminateFor:async()=>{}}});
  const realServer = createWorkbenchServer({api:realApi});
  await new Promise<void>(resolve => realServer.listen(0,'127.0.0.1',resolve));
  const realPort = (realServer.address() as AddressInfo).port;
  const send = (route:string, method='GET', body='', headers:Record<string,string>={}) => new Promise<{status:number;body:string}>((resolve,reject) => {
    const req=http.request({host:'127.0.0.1',port:realPort,path:route,method,headers:{...(method==='POST'?{Origin:`http://127.0.0.1:${realPort}`,'Content-Type':'application/json'}:{}),...headers}},res=>{let text='';res.on('data',chunk=>{text+=chunk;});res.on('end',()=>resolve({status:res.statusCode ?? 0,body:text}));});
    req.on('error',reject);req.end(body);
  });
  try {
    const launchToken=(await send('/')).body.match(/content="([a-f0-9]{64})"/)?.[1];
    if (!launchToken) throw new Error('missing launch token');
    const opened=await realApi.handle({method:'POST',path:'/api/workbench/sessions',body:{create:{title:'Synthetic',customerRef:'Synthetic',profile:'business_only',responsibleStaffRole:'staff'}}});
    const id=(opened.body as {session:{sessionId:string}}).session.sessionId;
    const session=await store.get(id,false); if (!session) throw new Error('missing session');
    if (which==='old') session.document.context.title=`synthetic-${launchToken}`;
    const state=(await realApi.handle({method:'GET',path:'/api/workbench/session',sessionId:id})).body as {snapshot:unknown;releaseGuard:string;session:{revision:number}};
    const input={expectedRevision:state.session.revision,expectedSnapshot:state.snapshot,expectedRelease:state.releaseGuard,confirmRepair:true,expectedOldValueDigest:digestCanonical({path:'context.title',value:session.document.context.title}),edit:{op:'set_context',patch:{title:which==='proposed'?`synthetic-${launchToken}`:'Safe'}}};
    const result=await send('/api/workbench/session/edit','POST',JSON.stringify(input),{'X-Workbench-Token':launchToken,'X-Workbench-Session':id,'X-Workbench-Epoch':'0'});
    expect(result.status).toBe(422); expect(JSON.parse(result.body)).toMatchObject({error:'repair_credential_literal'}); expect(result.body).not.toContain(launchToken);
  } finally {realServer.closeAllConnections();await new Promise<void>(resolve=>realServer.close(()=>resolve()));}
});

it('enforces loopback, host, origin, token, session, method and security headers', async () => {
  expect(isLoopbackAddress('127.0.0.1')).toBe(true); expect(isLoopbackAddress('::ffff:127.0.0.1')).toBe(true); expect(isLoopbackAddress('::1')).toBe(false); expect(isLoopbackAddress('192.0.2.1')).toBe(false);
  expect(() => createWorkbenchServer({ api }).listen(0, '0.0.0.0')).toThrow();
  expect(() => createWorkbenchServer({ api }).listen({ host: '127.0.0.1', fd: 1 })).toThrow();
  const home = await call('/'); expect(token).toHaveLength(64); expect(home.status).toBe(200); expect(home.headers['cache-control']).toBe('no-store'); expect(home.headers['content-security-policy']).not.toContain('unsafe-inline'); expect(home.headers['x-content-type-options']).toBe('nosniff'); expect(home.headers['referrer-policy']).toBe('no-referrer'); expect(home.headers['access-control-allow-origin']).toBeUndefined();
  expect((await call('/api/workbench/session', 'GET', '', { Host:'evil' })).status).toBe(403);
  expect((await call('/api/workbench/session', 'GET', '', { 'X-Workbench-Token':'' })).status).toBe(403);
  expect((await call('/api/workbench/session', 'GET', '', { 'X-Workbench-Session':'' })).status).toBe(403);
  expect((await call('/api/workbench/session', 'GET', '', { 'Sec-Fetch-Site':'cross-site' })).status).toBe(403);
  expect((await call('/api/workbench/session/edit', 'POST', '{}', { Origin:'http://evil' })).status).toBe(403);
  expect((await call('/api/workbench/session/edit', 'POST', '{}', { 'Sec-Fetch-Site':'cross-site' })).status).toBe(403);
  expect((await call('/api/workbench/session/edit', 'POST', '{}', { 'Content-Type':'text/plain' })).status).toBe(403);
  expect((await call('/api/workbench/session', 'PUT')).status).toBe(405);
  expect((await call('/api/workbench/session/edit')).status).toBe(405);
  expect((await call('/api/workbench/session')).status).toBe(200);
  expect((await call('/api/workbench/session/edit', 'POST', '{}')).status).toBe(200);
});
it('authenticates the recovery fence and passes its epoch to the API',async()=>{
 api.handle.mockClear();expect((await call('/api/workbench/session/recovery-fence','POST','{}',{Origin:'http://evil','X-Workbench-Epoch':'5'})).status).toBe(403);expect(api.handle).not.toHaveBeenCalled();expect((await call('/api/workbench/session/recovery-fence','POST','{}',{'X-Workbench-Token':'','X-Workbench-Epoch':'5'})).status).toBe(403);expect(api.handle).not.toHaveBeenCalled();expect((await call('/api/workbench/session/recovery-fence','POST','{}',{'X-Workbench-Epoch':'5'})).status).toBe(200);expect(api.handle).toHaveBeenCalledWith(expect.objectContaining({sessionId:'synthetic-session',mutationEpoch:5,path:'/api/workbench/session/recovery-fence'}));
});
it('refuses token-bearing package DTOs even when an injected API returns them', async () => {
  api.handle.mockResolvedValueOnce({status:200,body:{text:`SYNTHETIC-${token}`}} as never);
  const result = await call('/api/workbench/session/packages','POST','{}');
  expect(result.status).toBe(422); expect(result.body.includes(token)).toBe(false); expect(JSON.stringify(result.headers).includes(token)).toBe(false);
});
it('independently refuses session-credential-bearing package DTOs from an injected API', async () => {
  api.handle.mockResolvedValueOnce({status:200,body:{text:'SYNTHETIC-synthetic-session'}} as never);
  const result = await call('/api/workbench/session/packages','POST','{}');
  expect(result.status).toBe(422); expect(result.body.includes('synthetic-session')).toBe(false); expect(JSON.stringify(result.headers).includes('synthetic-session')).toBe(false);
});
it.each(['issue', 'check', 'rebuild', 'client-brief', 'estimate'])('admits delivery/%s with the package limits and credential check', async action => {
  const route = `/api/workbench/session/delivery/${action}`;
  api.handle.mockClear();
  expect((await call(route)).status).toBe(405);
  expect((await call(route, 'POST', '{}', { 'X-Workbench-Token': '' })).status).toBe(403);
  expect((await call(route, 'POST', '{}', { Origin: 'http://evil.example' })).status).toBe(403);
  expect((await call(route, 'POST', '{}', { 'Content-Length': String(LARGE_BODY + 1) }).catch(() => ({ status: 413 }))).status).toBe(413);
  expect(api.handle).not.toHaveBeenCalled();
  expect((await call(route, 'POST', JSON.stringify({ pad: 'x'.repeat(LIMIT) }))).status).toBe(200);
  for (const secret of [token, 'synthetic-session']) {
    api.handle.mockResolvedValueOnce({ status: 200, body: { ok: true, issueReceipt: `note ${secret}` } } as never);
    const refused = await call(route, 'POST', '{}');
    expect(refused.status).toBe(422);
    expect(refused.body).not.toContain(secret);
  }
  expect((await call('/api/workbench/session/delivery/other', 'POST', '{}')).status).toBe(404);
});
it('rejects declared and streamed oversize without waiting for EOF and recovers', async () => {
  expect(await raw(header('/api/workbench/session/edit', `Content-Length: ${LIMIT + 1}\r\n`))).toMatch(/^HTTP\/1\.1 413/);
  const body = ' '.repeat(LIMIT + 1); const chunk = body.length.toString(16);
  expect(await raw(header('/api/workbench/session/edit', 'Transfer-Encoding: chunked\r\n'), `${chunk}\r\n${body}\r\n`)).toMatch(/^HTTP\/1\.1 413/);
  expect((await call('/api/workbench/session')).status).toBe(200);
});
it('enforces actual chunked bytes and rejects ambiguous or malformed framing', async () => {
  const data = JSON.stringify({ pad: 'x'.repeat(LIMIT - 10) });
  const chunks = `${data.length.toString(16)}\r\n${data}\r\n0\r\n\r\n`;
  expect(await raw(header('/api/workbench/session/edit', 'Transfer-Encoding: chunked\r\nConnection: close\r\n'), chunks)).toMatch(/^HTTP\/1\.1 200/);
  const both = header('/api/workbench/session/edit', 'Content-Length: 2\r\nTransfer-Encoding: chunked\r\n');
  const duplicate = header('/api/workbench/session/edit', 'Content-Length: 2\r\nContent-Length: 100\r\n');
  const badChunk = header('/api/workbench/session/edit', 'Transfer-Encoding: chunked\r\n');
  api.handle.mockClear();
  expect(await raw(both, '2\r\n{}\r\n0\r\n\r\n')).toMatch(/^HTTP\/1\.1 400/);
  expect(await raw(duplicate, '{}')).toMatch(/^HTTP\/1\.1 400/);
  expect(await raw(badChunk, 'not-hex\r\n')).toMatch(/^HTTP\/1\.1 400/);
  expect(api.handle).not.toHaveBeenCalled();
  expect((await call('/api/workbench/session')).status).toBe(200);
});
it('treats a valid request after a short declared body as a separate pipelined request', async () => {
  api.handle.mockClear();
  const first = header('/api/workbench/session/edit', 'Content-Length: 2\r\n');
  const second = `GET /health HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`;
  const response = await raw(first, '{}' + second);
  expect(response.match(/HTTP\/1\.1 200/g)).toHaveLength(2);
  expect(api.handle).toHaveBeenCalledTimes(1);
});
it('closes unfinished requests rejected before the body and never echoes private exceptions', async () => {
  expect(await raw(header('/unknown', 'Content-Length: 1000\r\n'))).toMatch(/^HTTP\/1\.1 404/);
  expect(await raw(header('/api/workbench/session/edit', 'Content-Length: 1000\r\n').replace(`127.0.0.1:${port}`, 'evil'))).toMatch(/^HTTP\/1\.1 403/);
  expect(await raw(header('/api/workbench/session/edit', 'Content-Length: 1000\r\n').replace(token, 'wrong'))).toMatch(/^HTTP\/1\.1 403/);
  api.handle.mockRejectedValueOnce(new Error('SYNTHETIC-PRIVATE-SENTINEL')); const result = await call('/api/workbench/session'); expect(result.status).toBe(500); expect(result.body).not.toContain('SYNTHETIC-PRIVATE-SENTINEL');
  api.handle.mockResolvedValueOnce({ status: 200, body: { value: 1n } } as never); expect((await call('/api/workbench/session')).status).toBe(500);
  api.handle.mockResolvedValueOnce({ status: 422, body: { error: 'SYNTHETIC-PRIVATE-SENTINEL' } } as never);
  const packageError = await call('/api/workbench/session/packages', 'POST', '{}'); expect(packageError.status).toBe(422); expect(packageError.body).not.toContain('SYNTHETIC-PRIVATE-SENTINEL');
});
it('does not process a pipelined API request after rejecting an earlier upload', async () => {
  api.handle.mockClear();
  const rejected = header('/unknown', 'Content-Length: 2\r\n');
  const second = `GET /api/workbench/session HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nX-Workbench-Token: ${token}\r\nX-Workbench-Session: synthetic-session\r\nConnection: close\r\n\r\n`;
  expect(await raw(rejected,'{}' + second)).toMatch(/^HTTP\/1\.1 404/);
  expect(api.handle).not.toHaveBeenCalled();
});
it('accepts exact body boundaries and bounds the import wrapper separately', async () => {
  const data = JSON.stringify({ pad: 'x'.repeat(LIMIT - 10) });
  expect(Buffer.byteLength(data)).toBe(LIMIT);
  expect((await call('/api/workbench/session/edit', 'POST', data)).status).toBe(200);
  expect(await raw(header('/api/workbench/session/edit', `Content-Length: ${LIMIT + 1}\r\n`))).toMatch(/^HTTP\/1\.1 413/);
  const large = 4 * Math.ceil(5 * 1024 * 1024 / 3) + 64 * 1024;
  expect(await raw(header('/api/workbench/session/import/analyze', `Content-Length: ${large + 1}\r\n`))).toMatch(/^HTTP\/1\.1 413/);
  const largeData = JSON.stringify({ pad:'x'.repeat(large - 10) });
  expect(Buffer.byteLength(largeData)).toBe(large);
  expect((await call('/api/workbench/session/import/analyze', 'POST', largeData)).status).toBe(200);
});
it('enforces the in-flight limit and promptly closes a rejected busy upload', async () => {
  for (let round = 0; round < 3; round++) {
    const sockets: net.Socket[] = [];
    try {
      for (let i = 0; i < 8; i++) {
        const socket = net.connect(port, '127.0.0.1'); sockets.push(socket);
        await new Promise<void>(resolve => socket.once('connect', () => { socket.write(header('/api/workbench/session/edit', 'Content-Length: 1000\r\n') + '{'); resolve(); }));
      }
      await new Promise(resolve => setTimeout(resolve, 100));
      const valid = header('/api/workbench/session/edit', 'Content-Length: 1000\r\n');
      expect(await raw(valid)).toMatch(/^HTTP\/1\.1 503/);
      expect(await raw(header('/unknown', 'Content-Length: 1000\r\n'))).toMatch(/^HTTP\/1\.1 404/);
      expect(await raw(valid.replace(`127.0.0.1:${port}`, 'evil'))).toMatch(/^HTTP\/1\.1 403/);
      expect(await raw(valid.replace(token, 'wrong'))).toMatch(/^HTTP\/1\.1 403/);
    } finally { sockets.forEach(s => s.destroy()); }
    await new Promise(resolve => setTimeout(resolve, 100));
    expect((await call('/api/workbench/session')).status).toBe(200);
  }
});
it('enforces real header and request deadlines on slow local sockets', async () => {
  const deadlineServer = createWorkbenchServer({ api, headerTimeoutMs: 250, requestTimeoutMs: 350 });
  await new Promise<void>(resolve => deadlineServer.listen(0, '127.0.0.1', resolve));
  const p = (deadlineServer.address() as AddressInfo).port;
  const observe = (request: string) => new Promise<{ response: string; elapsed: number }>((resolve, reject) => {
    const started = process.hrtime.bigint(); const socket = net.connect(p, '127.0.0.1'); let response = ''; const timer = setTimeout(() => { socket.destroy(); reject(new Error('deadline did not close socket')); }, 2500);
    const drip = setInterval(() => { if (socket.writable) socket.write(' '); }, 50);
    socket.on('error', error => { if ((error as NodeJS.ErrnoException).code !== 'ECONNRESET') reject(error); }); socket.on('data', c => { response += c.toString(); }); socket.on('close', () => { clearInterval(drip); clearTimeout(timer); resolve({ response, elapsed: Number(process.hrtime.bigint() - started) / 1e6 }); }); socket.on('connect', () => socket.write(request));
  });
  try {
    const incompleteHeader = await observe('POST / HTTP/1.1\r\nHost: 127.0.0.1');
    expect(incompleteHeader.elapsed).toBeGreaterThanOrEqual(200); expect(incompleteHeader.elapsed).toBeLessThan(1500);
    const root = await new Promise<string>((resolve, reject) => http.get(`http://127.0.0.1:${p}/`, res => { let s=''; res.on('data', c => { s += c; }); res.on('end', () => resolve(s)); }).on('error', reject));
    const t = root.match(/content="([a-f0-9]{64})"/)?.[1] ?? '';
    const incompleteBody = await observe(`POST /api/workbench/session/edit HTTP/1.1\r\nHost: 127.0.0.1:${p}\r\nOrigin: http://127.0.0.1:${p}\r\nContent-Type: application/json\r\nX-Workbench-Token: ${t}\r\nX-Workbench-Session: synthetic-session\r\nContent-Length: 1000\r\n\r\n{`);
    expect(incompleteBody.response).toMatch(/^HTTP\/1\.1 408/); expect(incompleteBody.elapsed).toBeGreaterThanOrEqual(300); expect(incompleteBody.elapsed).toBeLessThan(1500);
  } finally { deadlineServer.closeAllConnections(); await new Promise<void>(resolve => deadlineServer.close(() => resolve())); }
});
it('delivers a readable timeout and closes each actively writing slow upload', async () => {
  const limited = createWorkbenchServer({ api, headerTimeoutMs: 1000, requestTimeoutMs: 200 });
  await new Promise<void>(resolve => limited.listen(0,'127.0.0.1',resolve)); const p = (limited.address() as AddressInfo).port;
  const root = await new Promise<string>((resolve, reject) => http.get(`http://127.0.0.1:${p}/`, res => {let text=''; res.on('data', c => {text += c;}); res.on('end', () => resolve(text));}).on('error',reject));
  const t = root.match(/content="([a-f0-9]{64})"/)?.[1] ?? '';
  const probe = () => new Promise<string>((resolve, reject) => {
    const socket = net.connect(p,'127.0.0.1'); let text='';
    const limit = setTimeout(() => { socket.destroy(); reject(new Error('slow upload retained socket')); },2000);
    const drip = setInterval(() => { if (socket.writable) socket.write(' '); },25);
    socket.on('error', e => { if ((e as NodeJS.ErrnoException).code !== 'ECONNRESET') reject(e); });
    socket.on('data', c => {text += c;}); socket.on('close', () => {clearInterval(drip); clearTimeout(limit); resolve(text);});
    socket.on('connect', () => socket.write(`POST /api/workbench/session/edit HTTP/1.1\r\nHost: 127.0.0.1:${p}\r\nOrigin: http://127.0.0.1:${p}\r\nContent-Type: application/json\r\nX-Workbench-Token: ${t}\r\nX-Workbench-Session: synthetic-session\r\nContent-Length: 1000\r\n\r\n{`));
  });
  try { for (let i=0; i<8; i++) expect(await probe()).toMatch(/^HTTP\/1\.1 408/); }
  finally { limited.closeAllConnections(); await new Promise<void>(resolve => limited.close(() => resolve())); }
}, 20000);
it('bounds closure when an upload keeps its write side open after reading the timeout', async () => {
  const limited = createWorkbenchServer({ api, headerTimeoutMs: 1000, requestTimeoutMs: 200 });
  await new Promise<void>(resolve => limited.listen(0,'127.0.0.1',resolve)); const p = (limited.address() as AddressInfo).port;
  const root = await new Promise<string>((resolve, reject) => http.get(`http://127.0.0.1:${p}/`, res => {let text=''; res.on('data', c => {text += c;}); res.on('end', () => resolve(text));}).on('error',reject));
  const t = root.match(/content="([a-f0-9]{64})"/)?.[1] ?? '';
  try {
    const response = await new Promise<{text:string; elapsed:number}>((resolve,reject) => {
      const started = process.hrtime.bigint(); const socket = net.connect({host:'127.0.0.1',port:p,allowHalfOpen:true}); let text='';
      const limit = setTimeout(() => {socket.destroy(); reject(new Error('half-open upload retained socket'));},2000);
      const drip = setInterval(() => {if (socket.writable) socket.write(' ');},25);
      socket.on('error', e => {if (!['ECONNRESET','ECONNABORTED','EPIPE'].includes((e as NodeJS.ErrnoException).code ?? '')) reject(e);});
      socket.on('data',c => {text += c;}); socket.on('close',() => {clearInterval(drip); clearTimeout(limit); resolve({text,elapsed:Number(process.hrtime.bigint()-started)/1e6});});
      socket.on('connect',() => socket.write(`POST /api/workbench/session/edit HTTP/1.1\r\nHost: 127.0.0.1:${p}\r\nOrigin: http://127.0.0.1:${p}\r\nContent-Type: application/json\r\nX-Workbench-Token: ${t}\r\nX-Workbench-Session: synthetic-session\r\nContent-Length: 1000\r\n\r\n{`));
    });
    expect(response.text).toMatch(/^HTTP\/1\.1 408/); expect(response.elapsed).toBeLessThan(1500);
  } finally { limited.closeAllConnections(); await new Promise<void>(resolve => limited.close(() => resolve())); }
}, 10000);
it('rotates the token across restarts and configures the connection cap', async () => {
  const other = createWorkbenchServer({ api }); expect(other.maxConnections).toBe(20);
  await new Promise<void>(resolve => other.listen(0, '127.0.0.1', resolve));
  const p = (other.address() as AddressInfo).port;
  try {
    const status = await new Promise<number>((resolve, reject) => { const req = http.get({ host:'127.0.0.1', port:p, path:'/api/workbench/session', headers:{ 'X-Workbench-Token':token, 'X-Workbench-Session':'synthetic-session' } }, res => { res.resume(); res.on('end', () => resolve(res.statusCode ?? 0)); }); req.on('error', reject); });
    expect(status).toBe(403);
  } finally { other.closeAllConnections(); await new Promise<void>(resolve => other.close(() => resolve())); }
});
it('caps open TCP connections and accepts a new one after release', async () => {
  const limited = createWorkbenchServer({ api }); await new Promise<void>(resolve => limited.listen(0, '127.0.0.1', resolve));
  const p = (limited.address() as AddressInfo).port; const sockets: net.Socket[] = [];
  try {
    for (let i = 0; i < 20; i++) { const s = net.connect(p, '127.0.0.1'); sockets.push(s); await new Promise<void>((resolve, reject) => { s.once('connect', resolve); s.once('error', reject); }); }
    await new Promise(resolve => setTimeout(resolve, 100));
    const result = await new Promise<string>(resolve => { const s = net.connect(p, '127.0.0.1'); sockets.push(s); const t = setTimeout(() => { s.destroy(); resolve('timeout'); }, 1000); s.once('close', () => { clearTimeout(t); resolve('closed'); }); s.once('error', () => undefined); });
    expect(result).toBe('closed');
    sockets[0].destroy(); await new Promise(resolve => setTimeout(resolve, 100));
    const status = await new Promise<number>((resolve, reject) => http.get({ host:'127.0.0.1', port:p, path:'/health', agent:false }, res => { res.resume(); res.on('end', () => resolve(res.statusCode ?? 0)); }).on('error', reject));
    expect(status).toBe(200);
  } finally { sockets.forEach(s => s.destroy()); limited.closeAllConnections(); await new Promise<void>(resolve => limited.close(() => resolve())); }
});
it('close detection fails for a deliberately retained rejected connection', async () => {
  const bad = net.createServer(socket => { socket.once('data', () => socket.write('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n')); });
  await new Promise<void>(resolve => bad.listen(0, '127.0.0.1', resolve)); const p = (bad.address() as AddressInfo).port;
  const socket = net.connect(p, '127.0.0.1');
  try {
    const closed = await new Promise<boolean>(resolve => { socket.once('connect', () => socket.write('POST / HTTP/1.1\r\n\r\n')); socket.once('close', () => resolve(true)); setTimeout(() => resolve(false), 250); });
    expect(closed).toBe(false);
  } finally { socket.destroy(); await new Promise<void>(resolve => bad.close(() => resolve())); }
});
it('runs the server closure in a fresh minimal environment with synthetic forbidden-access controls', () => {
  const script = `
    require('ts-node/register/transpile-only');
    const path = require('node:path'); const fs = require('node:fs'); const Module = require('node:module');
    const control = process.argv[1]; const sentinel = 'SYNTHETIC-SERVER-PRIVATE-SENTINEL';
    if (Object.prototype.hasOwnProperty.call(process.env, 'P2C_TEST_SYNTHETIC_SECRET')) throw new Error('unexpected inherited value');
    process.env.P2C_TEST_SYNTHETIC_SECRET = sentinel;
    process.env = new Proxy(process.env, {
      get(t,k) { if (k === 'P2C_TEST_SYNTHETIC_SECRET') throw new Error('synthetic forbidden environment'); return Reflect.get(t,k); },
      has(t,k) { if (k === 'P2C_TEST_SYNTHETIC_SECRET') throw new Error('synthetic forbidden environment'); return Reflect.has(t,k); },
      getOwnPropertyDescriptor(t,k) { if (k === 'P2C_TEST_SYNTHETIC_SECRET') throw new Error('synthetic forbidden environment'); return Reflect.getOwnPropertyDescriptor(t,k); },
    });
    const read = fs.readFileSync;
    fs.readFileSync = function (p, ...args) { if (typeof p === 'string' && /(?:^|[\\\\/])\\.env(?:[\\\\/]|$)/i.test(p)) throw new Error('synthetic forbidden file'); return read.call(this,p,...args); };
    const load = Module._load; let injected = false;
    Module._load = function (name, ...args) {
      if (/^dotenv(?:\\/|$)/.test(name)) throw new Error('synthetic forbidden import');
      if (!injected && name === 'node:http') {
        injected = true;
        if (control === 'dotenv') require('dotenv');
        if (control === 'envfile') fs.readFileSync(path.join(path.resolve('tests/unit/blueprint/workbench/server.test.ts'), '.env'));
        if (control === 'environment') void process.env.P2C_TEST_SYNTHETIC_SECRET;
      }
      return load.call(this,name,...args);
    };
    try {
      const {createWorkbenchServer} = require('./src/blueprint/workbench/server.ts');
      const server = createWorkbenchServer({api:{handle:async()=>({status:200,body:{ok:true}})}});
      server.listen(0,'127.0.0.1', () => {
        const http = require('node:http');
        http.get({host:'127.0.0.1',port:server.address().port,path:'/health'}, res => { res.resume(); res.on('end', () => server.close(() => process.stdout.write(JSON.stringify({status:res.statusCode})))); }).on('error', () => {server.close(); process.exitCode=1});
      });
    } catch (e) { process.stdout.write(JSON.stringify({trap:String(e.message)})); }
  `;
  const run = (control: string) => {
    const child = spawnSync(process.execPath, ['-e', script, control], { env: { TS_NODE_PROJECT: path.resolve('tsconfig.dev.json'), DISABLE_V8_COMPILE_CACHE:'1' }, encoding:'utf8', timeout:15000 });
    expect(child.status).toBe(0); expect(child.stderr).toBe(''); expect(child.stdout).not.toContain('SYNTHETIC-SERVER-PRIVATE-SENTINEL');
    return JSON.parse(child.stdout);
  };
  expect(run('none')).toEqual({status:200});
  expect(run('dotenv')).toEqual({trap:'synthetic forbidden import'});
  expect(run('envfile')).toEqual({trap:'synthetic forbidden file'});
  expect(run('environment')).toEqual({trap:'synthetic forbidden environment'});
}, 30000);
it('serves only the fixed workbench UI assets with a token-bearing bootstrap', async () => {
  const home = await call('/'); expect(home.status).toBe(200); expect(home.body).toContain('<title>Blueprint workbench</title>'); expect(home.body.includes(token)).toBe(true); expect(home.body).toContain('id="context-form"'); expect(home.body).toContain('id="readiness-list"'); expect(home.body).not.toContain('<!-- WORKBENCH_VIEW -->');
  for (const [route,contentType] of [['/app.js','application/javascript'],['/lifecycle.js','application/javascript'],['/ordinary-adapter.js','application/javascript'],['/view.js','application/javascript'],['/review-worker.js','application/javascript'],['/workbench.css','text/css']]) {
    const asset = await call(route); expect(asset.status).toBe(200); expect(asset.headers['content-type']).toContain(contentType); expect(asset.headers['cache-control']).toBe('no-store'); expect(asset.body.includes(token)).toBe(false);
  }
  for (const route of ['/index.html','/view.html','/ui/view.html','/tests/fixtures/blueprint-workbench/test-adapter.js','/server.ts','/%2e%2e/server.ts','/app.js?x=1','/ui/app.js']) expect((await call(route)).status).toBe(404);
  expect((await call('/app.js','POST','{}')).status).toBe(404); expect((await call('/app.js','GET','',{Host:'evil'})).status).toBe(403);
});
it('does not dispatch a pipelined request before an earlier delayed rejection', async () => {
  let finish!:() => void; let firstStarted!:() => void; const waiting = new Promise<void>(r => {firstStarted = r;}); const gate = new Promise<void>(r => {finish = r;}); let secondDispatched = false;
  const controlled = {handle:jest.fn(async (req:{path:string}) => {if (req.path.endsWith('/edit')) {firstStarted(); await gate; return {status:422,body:{ok:false}};} secondDispatched = true; return {status:200,body:{ok:true}};})};
  const isolated = createWorkbenchServer({api:controlled}); await new Promise<void>(resolve => isolated.listen(0,'127.0.0.1',resolve)); const localPort = (isolated.address() as AddressInfo).port;
  const home = await new Promise<string>((resolve,reject) => http.get({host:'127.0.0.1',port:localPort,path:'/'},res => {let body = ''; res.on('data',c => {body += String(c);}); res.on('end',() => resolve(body));}).on('error',reject)); const localToken = home.match(/content="([a-f0-9]{64})"/)?.[1] ?? '';
  const socket = net.connect(localPort,'127.0.0.1'); socket.on('error',() => undefined); const closed = new Promise<void>(resolve => socket.once('close',() => resolve()));
  try {
    await new Promise<void>(resolve => socket.once('connect',() => resolve()));
    const auth = `Host: 127.0.0.1:${localPort}\r\nX-Workbench-Token: ${localToken}\r\nX-Workbench-Session: synthetic-session\r\n`;
    socket.write(`POST /api/workbench/session/edit HTTP/1.1\r\n${auth}Origin: http://127.0.0.1:${localPort}\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}GET /api/workbench/session HTTP/1.1\r\n${auth}Connection: close\r\n\r\n`);
    await waiting; await new Promise(resolve => setImmediate(resolve)); expect(secondDispatched).toBe(false);
    finish(); socket.resume(); await closed; expect(secondDispatched).toBe(false);
  } finally {finish(); socket.destroy(); isolated.closeAllConnections(); await new Promise<void>(resolve => isolated.close(() => resolve()));}
});
it('does not apply the idle-header timer to a running pipelined request', async () => {
  jest.useRealTimers(); let first = true; const controlled={handle:jest.fn(async () => {if (first) {first=false; return {status:200,body:{ok:true}};} await new Promise(resolve => setTimeout(resolve,350)); return {status:200,body:{ok:true}};})};
  const isolated=createWorkbenchServer({api:controlled,headerTimeoutMs:150,requestTimeoutMs:1500}); await new Promise<void>(resolve => isolated.listen(0,'127.0.0.1',resolve)); const localPort=(isolated.address() as AddressInfo).port;
  const home=await new Promise<string>((resolve,reject) => http.get({host:'127.0.0.1',port:localPort,path:'/'},res => {let text='';res.on('data',c=>{text+=String(c);});res.on('end',()=>resolve(text));}).on('error',reject)); const localToken=home.match(/content="([a-f0-9]{64})"/)?.[1] ?? '';
  const socket=net.connect(localPort,'127.0.0.1'); let received=''; socket.on('error',()=>undefined); socket.on('data',c=>{received+=String(c);});
  try {await new Promise<void>(resolve=>socket.once('connect',()=>resolve())); const headers=`Host: 127.0.0.1:${localPort}\r\nX-Workbench-Token: ${localToken}\r\nX-Workbench-Session: synthetic-session\r\n`; socket.write(`GET /api/workbench/session HTTP/1.1\r\n${headers}\r\nGET /api/workbench/session HTTP/1.1\r\n${headers}Connection: close\r\n\r\n`); await new Promise<void>(resolve=>socket.once('close',()=>resolve())); expect(received.match(/HTTP\/1\.1 200/g)).toHaveLength(2); expect(controlled.handle).toHaveBeenCalledTimes(2);}
  finally {socket.destroy();isolated.closeAllConnections();await new Promise<void>(resolve=>isolated.close(()=>resolve()));}
},5000);
it('bounds queued pipeline depth and aborts the active request on overflow', async () => {
  jest.useRealTimers(); let finish:()=>void=()=>undefined; let started:()=>void=()=>undefined; let aborted:()=>void=()=>undefined;
  const gate=new Promise<void>(resolve=>{finish=resolve;}); const waiting=new Promise<void>(resolve=>{started=resolve;}); const observed=new Promise<void>(resolve=>{aborted=resolve;});
  const controlled={handle:jest.fn(async (req:{signal?:AbortSignal}) => {req.signal?.addEventListener('abort',aborted,{once:true}); started(); await gate; return {status:200,body:{ok:true}};})};
  const isolated=createWorkbenchServer({api:controlled,requestTimeoutMs:2000}); await new Promise<void>(resolve=>isolated.listen(0,'127.0.0.1',resolve)); const localPort=(isolated.address() as AddressInfo).port;
  const home=await new Promise<string>((resolve,reject)=>http.get({host:'127.0.0.1',port:localPort,path:'/'},res=>{let text='';res.on('data',c=>{text+=String(c);});res.on('end',()=>resolve(text));}).on('error',reject)); const localToken=home.match(/content="([a-f0-9]{64})"/)?.[1] ?? '';
  const socket=net.connect(localPort,'127.0.0.1'); socket.on('error',()=>undefined); socket.resume(); const closed=new Promise<void>(resolve=>socket.once('close',()=>resolve()));
  try {await new Promise<void>(resolve=>socket.once('connect',()=>resolve())); const request=`GET /api/workbench/session HTTP/1.1\r\nHost: 127.0.0.1:${localPort}\r\nX-Workbench-Token: ${localToken}\r\nX-Workbench-Session: synthetic-session\r\n\r\n`; socket.write(request.repeat(10)); await waiting; await observed; await closed; expect(controlled.handle).toHaveBeenCalledTimes(1);}
  finally {finish();socket.destroy();isolated.closeAllConnections();await new Promise<void>(resolve=>isolated.close(()=>resolve()));}
},5000);
it('counts pipeline queue time toward the request deadline', async () => {
  jest.useRealTimers(); let first=true; const controlled={handle:jest.fn(async () => {const delay=first ? 250 : 400; first=false; await new Promise(resolve=>setTimeout(resolve,delay)); return {status:200,body:{ok:true}};})};
  const isolated=createWorkbenchServer({api:controlled,headerTimeoutMs:1000,requestTimeoutMs:500}); await new Promise<void>(resolve=>isolated.listen(0,'127.0.0.1',resolve)); const localPort=(isolated.address() as AddressInfo).port;
  const home=await new Promise<string>((resolve,reject)=>http.get({host:'127.0.0.1',port:localPort,path:'/'},res=>{let text='';res.on('data',c=>{text+=String(c);});res.on('end',()=>resolve(text));}).on('error',reject)); const localToken=home.match(/content="([a-f0-9]{64})"/)?.[1] ?? '';
  const socket=net.connect(localPort,'127.0.0.1'); let received=''; socket.on('error',()=>undefined); socket.on('data',c=>{received+=String(c);}); const closed=new Promise<void>(resolve=>socket.once('close',()=>resolve()));
  try {await new Promise<void>(resolve=>socket.once('connect',()=>resolve())); const headers=`Host: 127.0.0.1:${localPort}\r\nX-Workbench-Token: ${localToken}\r\nX-Workbench-Session: synthetic-session\r\n`; socket.write(`GET /api/workbench/session HTTP/1.1\r\n${headers}\r\nGET /api/workbench/session HTTP/1.1\r\n${headers}Connection: close\r\n\r\n`); await closed; expect(received).toMatch(/HTTP\/1\.1 200/); expect(received).toMatch(/HTTP\/1\.1 408/);}
  finally {socket.destroy();isolated.closeAllConnections();await new Promise<void>(resolve=>isolated.close(()=>resolve()));}
},5000);
it('routes authenticated evidence clearing and rejects unauthenticated requests', async () => {
  api.handle.mockClear(); expect((await call('/api/workbench/session/clear-evidence','POST','{}',{'X-Workbench-Token':''})).status).toBe(403); expect(api.handle).not.toHaveBeenCalled();
  expect((await call('/api/workbench/session/clear-evidence','POST','{}')).status).toBe(200); expect(api.handle).toHaveBeenCalledWith(expect.objectContaining({path:'/api/workbench/session/clear-evidence'}));
});

it('P3-1: launcher stop and other routes enforce authorization and require an explicit empty JSON object body', async () => {
  // Without launcher configured, both routes return 404.
  for (const route of ['/api/blueprint/stop', '/api/blueprint/other']) {
    expect((await call(route, 'POST', '{}')).status).toBe(404);
  }

  const actions: Array<'stop' | 'other'> = [];
  const managed = createWorkbenchServer({
    api: { handle: async () => ({ status: 200, body: { ok: true } }) },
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
    const localToken = home.body.match(/<meta name="workbench-token" content="([a-f0-9]{64})">/)?.[1] ?? '';
    expect(localToken).toMatch(/^[a-f0-9]{64}$/);
    const auth = { 'X-Workbench-Token': localToken };

    for (const [route, expectedAction] of [['/api/blueprint/stop', 'stop'], ['/api/blueprint/other', 'other']] as const) {
      actions.length = 0;
      // Authorization and method guards
      expect((await reqManaged(route, 'GET', '', auth)).status).toBe(405);
      expect((await reqManaged(route, 'POST', '{}', {})).status).toBe(403);
      expect((await reqManaged(route, 'POST', '{}', { 'X-Workbench-Token': '0'.repeat(64) })).status).toBe(403);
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
