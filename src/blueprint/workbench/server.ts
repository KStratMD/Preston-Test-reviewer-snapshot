import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { AddressInfo, Socket } from 'node:net';

/** Session POST callers must supply the session's current mutationEpoch.
 * The loopback transport takes it from X-Workbench-Epoch. Session creation
 * remains launch-scoped and cannot be recovered by a session fence. */
export interface WorkbenchApi {
  handle(request: { method: 'GET' | 'POST'; path: string; sessionId?: string; mutationEpoch?: number; body?: unknown; signal?:AbortSignal }): Promise<{ status: number; body: unknown }>;
}
// Only the authenticated server path can brand the exact request object. The
// verifier exposes no way for a direct API caller to mint a transport brand.
const guardedRequests = new WeakMap<object,{ packageSafe?: (payload:string) => boolean; containsCredential?: (value:string) => boolean }>();
export function hasGuardedWorkbenchTransport(request:object):boolean { return guardedRequests.has(request); }
export function repairCredentialPredicate(request:object):((value:string)=>boolean)|undefined { return guardedRequests.get(request)?.containsCredential; }
export function isGuardedPackagePayload(request:object,payload:string):boolean { return guardedRequests.get(request)?.packageSafe?.(payload) === true; }
export const SMALL_BODY = 1024 * 1024;
export const LARGE_BODY = 4 * Math.ceil(5 * 1024 * 1024 / 3) + 64 * 1024;
export const CATALOG_BODY = 4 * Math.ceil(2 * 1024 * 1024 / 3) + 64 * 1024;
export const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
const SESSION_ACTIONS = new Set(['edit', 'keep-working', 'release', 'clear-evidence', 'test-mappings', 'baseline', 'acceptance', 'packages', 'v1-projection', 'save', 'import/analyze', 'import/apply', 'recovery-fence', 'catalog/import', 'catalog/clear', 'catalog/bind', 'design/diagnostics', 'design/test-drafts', 'design/test-review', 'design/suggest/preview', 'design/suggest/request', 'design/suggest/status', 'design/suggest/cancel', 'design/suggest/accept']);
export function isLoopbackAddress(address: string | undefined): boolean { return address === '127.0.0.1' || address === '::ffff:127.0.0.1'; }

/** Isolated transport. Session authentication and document validation belong to the injected API. */
export function createWorkbenchServer(options: { api: WorkbenchApi; clock?: () => number; headerTimeoutMs?: number; requestTimeoutMs?: number }): http.Server {
  const token = randomBytes(32).toString('hex');
  // Load only fixed, application-owned assets; request paths never reach the filesystem.
  const assetDir = path.join(__dirname,'ui');
  const template = readFileSync(path.join(assetDir,'index.html'),'utf8');
  const view = readFileSync(path.join(assetDir,'view.html'),'utf8');
  if (template.split('<head>').length !== 2 || template.split('<!-- WORKBENCH_VIEW -->').length !== 2) throw new Error('Invalid workbench bootstrap');
  const home = template.replace('<!-- WORKBENCH_VIEW -->',view).replace('<head>',`<head>\n<meta name="workbench-token" content="${token}">`);
  const assets = new Map([
    ['/app.js',{body:readFileSync(path.join(assetDir,'app.js'),'utf8'),type:'application/javascript; charset=utf-8'}],
    ['/lifecycle.js',{body:readFileSync(path.join(assetDir,'lifecycle.js'),'utf8'),type:'application/javascript; charset=utf-8'}],
    ['/ordinary-adapter.js',{body:readFileSync(path.join(assetDir,'ordinary-adapter.js'),'utf8'),type:'application/javascript; charset=utf-8'}],
    ['/view.js',{body:readFileSync(path.join(assetDir,'view.js'),'utf8'),type:'application/javascript; charset=utf-8'}],
    ['/review-worker.js',{body:readFileSync(path.join(assetDir,'review-worker.js'),'utf8'),type:'application/javascript; charset=utf-8'}],
    ['/workbench.css',{body:readFileSync(path.join(assetDir,'workbench.css'),'utf8'),type:'text/css; charset=utf-8'}],
  ]);
  const headerTimeout = options.headerTimeoutMs ?? 10000; const requestTimeout = options.requestTimeoutMs ?? 30000;
  let inFlight = 0;
  const headerTimers = new Map<Socket, NodeJS.Timeout>();
  const closing = new WeakSet<Socket>();
  const startHeaderTimer = (socket: Socket) => {
    const old = headerTimers.get(socket); if (old) clearTimeout(old);
    const timer = setTimeout(() => socket.destroy(), headerTimeout); timer.unref(); headerTimers.set(socket, timer);
  };
  const dispatch = (req:http.IncomingMessage, res:http.ServerResponse, timeoutMs:number) => {
    // A parser may emit pipelined requests before the rejected response has
    // flushed. Never dispatch work on a socket already committed to closing.
    if (closing.has(req.socket)) { req.pause(); return; }
    const headerTimer = headerTimers.get(req.socket); if (headerTimer) clearTimeout(headerTimer); headerTimers.delete(req.socket);
    const route = req.url ?? '';
    res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'no-referrer'); res.setHeader('Content-Security-Policy', CSP);
    let completed = false;
    const controller = new AbortController();
    const timer = setTimeout(() => { controller.abort(); reply(408, { ok: false, error: 'Request timeout' }); }, timeoutMs); timer.unref();
    req.once('aborted', () => controller.abort());
    res.once('finish', () => { clearTimeout(timer); if (!res.destroyed && !req.socket.destroyed && !res.shouldKeepAlive) return; if (!req.socket.destroyed) startHeaderTimer(req.socket); });
    res.once('close', () => { clearTimeout(timer); if (!res.writableFinished) controller.abort(); });
    const reply = (status: number, value: unknown, type = 'application/json; charset=utf-8') => {
      if (completed || res.destroyed) return;
      let payload: string;
      try { payload = type.startsWith('application/json') ? JSON.stringify(value) : String(value); if (typeof payload !== 'string') throw new Error('Invalid response'); }
      catch { status = 500; payload = JSON.stringify({ ok: false, error: 'Workbench request failed' }); }
      if (route === '/api/workbench/session/packages') {
        const session = req.headers['x-workbench-session'];
        const headers = JSON.stringify(res.getHeaders());
        if (payload.includes(token) || headers.includes(token) || (typeof session === 'string' && session.length > 0 && (payload.includes(session) || headers.includes(session)))) {
          status = 422; payload = JSON.stringify({ok:false,error:'Package request failed'}); type = 'application/json; charset=utf-8';
        }
      }
      completed = true;
      const close = status >= 400 || !req.complete;
      if (close) { closing.add(req.socket); res.setHeader('Connection', 'close'); req.pause(); }
      res.writeHead(status, { 'Content-Type': type, ...(close && !req.complete ? { 'Content-Length': Buffer.byteLength(payload) } : {}) });
      if (close && !req.complete) {
        // Finishing a Connection: close response makes Node destroySoon() the
        // socket before an end callback can drain an in-progress upload. Send
        // a complete, length-delimited rejection now, then finish after draining
        // the request (or the bounded grace period). Never dispatch more work.
        const finish = () => { clearTimeout(drainTimer); if (!res.writableEnded) res.end(); };
        const drainTimer = setTimeout(finish, 250); drainTimer.unref();
        req.once('end', finish);
        res.once('close', () => { clearTimeout(drainTimer); req.off('end', finish); });
        res.write(payload);
        req.resume();
        return;
      }
      res.end(payload, () => {
        if (!close || req.socket.destroyed) return;
        // Completed requests can close after flushing the response, with a
        // bounded fallback for a peer that leaves its side open.
        req.resume(); req.socket.end();
        const forceClose = setTimeout(() => req.socket.destroy(), 250); forceClose.unref();
        req.socket.once('close', () => clearTimeout(forceClose));
      });
    };
    const address = server.address();
    if (!address || typeof address === 'string' || address.address !== '127.0.0.1' || !isLoopbackAddress(req.socket.localAddress) || !isLoopbackAddress(req.socket.remoteAddress)) { reply(403, { ok: false }); return; }
    const host = `127.0.0.1:${address.port}`;
    if (req.headers.host !== host) { reply(403, { ok: false }); return; }
    if (req.method === 'GET' && route === '/') { reply(200, home, 'text/html; charset=utf-8'); return; }
    const asset = req.method === 'GET' ? assets.get(route) : undefined;
    if (asset) { reply(200,asset.body,asset.type); return; }
    if (req.method === 'GET' && route === '/health') { reply(200, { status: 'ready' }); return; }
    const sessionRoute = route === '/api/workbench/session' || (route.startsWith('/api/workbench/session/') && SESSION_ACTIONS.has(route.slice('/api/workbench/session/'.length)));
    const known = sessionRoute || route === '/api/workbench/sessions' || route === '/api/workbench/question-bank';
    if (!known) { reply(404, { ok: false }); return; }
    if (req.headers['x-workbench-token'] !== token) { reply(403, { ok: false }); return; }
    if (req.headers['sec-fetch-site'] !== undefined && req.headers['sec-fetch-site'] !== 'same-origin') { reply(403, { ok: false }); return; }
    if (req.method !== 'GET' && req.method !== 'POST') { reply(405, { ok: false }); return; }
    if ((req.method === 'GET' && route !== '/api/workbench/session' && route !== '/api/workbench/question-bank') ||
        (req.method === 'POST' && (route === '/api/workbench/session' || route === '/api/workbench/question-bank'))) { reply(405, { ok: false }); return; }
    const sessionId = req.headers['x-workbench-session'];
    if (sessionRoute && (typeof sessionId !== 'string' || !sessionId)) { reply(403, { ok: false }); return; }
    if (req.method === 'POST' && (req.headers.origin !== `http://${host}` || (req.headers['sec-fetch-site'] !== undefined && req.headers['sec-fetch-site'] !== 'same-origin') || req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json')) { reply(403, { ok: false }); return; }
    if (inFlight >= 8) { reply(503, { ok: false }); return; }
    inFlight++;
    const run = async () => {
      try {
        let body: unknown;
        if (req.method === 'POST') {
          const limit = route === '/api/workbench/session/catalog/import' ? CATALOG_BODY : route === '/api/workbench/sessions' || route === '/api/workbench/session/import/analyze' ? LARGE_BODY : SMALL_BODY;
          if (Number(req.headers['content-length']) > limit) { reply(413, { ok: false, error: 'Body too large' }); return; }
          const chunks: Buffer[] = []; let size = 0;
          const read = await new Promise<boolean>(resolve => {
            req.on('data', (chunk: Buffer) => { if (completed) return; size += chunk.length; if (size > limit) { reply(413, { ok: false, error: 'Body too large' }); resolve(false); } else chunks.push(chunk); });
            req.once('end', () => resolve(true)); req.once('close', () => resolve(false)); req.once('error', () => resolve(false));
          });
          if (!read || completed) return;
          try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { reply(400, { ok: false }); return; }
        }
        if (completed) return;
        const epochHeader=req.headers['x-workbench-epoch'];
        const mutationEpoch=typeof epochHeader==='string' && /^(0|[1-9][0-9]*)$/.test(epochHeader) && Number.isSafeInteger(Number(epochHeader)) ? Number(epochHeader) : undefined;
        const apiRequest = { method: req.method as 'GET' | 'POST', path: route, sessionId: typeof sessionId === 'string' ? sessionId : undefined, mutationEpoch, body, signal:controller.signal };
        if (route === '/api/workbench/session/packages') guardedRequests.set(apiRequest,{packageSafe:payload => !payload.includes(token) && !(typeof sessionId === 'string' && sessionId.length > 0 && payload.includes(sessionId))});
        if (route === '/api/workbench/session/edit' && req.method === 'POST') guardedRequests.set(apiRequest,{containsCredential:value => value.includes(token)});
        let result:Awaited<ReturnType<WorkbenchApi['handle']>>;
        try { result = await options.api.handle(apiRequest); } finally { guardedRequests.delete(apiRequest); }
        reply(result.status, route === '/api/workbench/session/packages' && result.status >= 400 ? { ok: false, error: 'Package request failed' } : result.body);
      } catch { reply(500, { ok: false, error: 'Workbench request failed' }); }
      finally { inFlight--; }
    };
    void run();
  };
  // Node can emit multiple requests on a pipelined connection before the first
  // asynchronous handler rejects. Keep at most eight waiting per socket and
  // dispatch each only after the preceding response finishes successfully.
  const pipelines = new WeakMap<Socket,{active:boolean; waiting:{req:http.IncomingMessage; res:http.ServerResponse; timer:NodeJS.Timeout; deadline:number}[]}>();
  const server = http.createServer({ connectionsCheckingInterval: 1000 }, (req, res) => {
    const socket = req.socket;
    const existing = pipelines.get(socket);
    const state = existing ?? {active:false,waiting:[]};
    if (!existing) { pipelines.set(socket,state); socket.once('close',() => { for (const entry of state.waiting) clearTimeout(entry.timer); state.waiting.length = 0; }); }
    if (state.active) {
      req.pause();
      if (state.waiting.length >= 8) { socket.destroy(); return; }
      const timer = setTimeout(() => socket.destroy(),requestTimeout); timer.unref();
      state.waiting.push({req,res,timer,deadline:performance.now()+requestTimeout}); return;
    }
    const start = (incoming:http.IncomingMessage, outgoing:http.ServerResponse, timeoutMs:number) => {
      state.active = true;
      dispatch(incoming,outgoing,timeoutMs);
      let done = false;
      const advance = () => {
        if (done) return; done = true; state.active = false;
        if (socket.destroyed || closing.has(socket)) return;
        const next = state.waiting.shift();
        if (next) { clearTimeout(next.timer); const remaining = next.deadline-performance.now(); if (remaining <= 0) { socket.destroy(); return; } start(next.req,next.res,remaining); if (!closing.has(socket)) next.req.resume(); }
      };
      outgoing.once('finish',advance); outgoing.once('close',advance);
    };
    start(req,res,requestTimeout);
  });
  server.maxConnections = 20; server.requestTimeout = requestTimeout; server.headersTimeout = headerTimeout;
  server.on('connection', socket => { startHeaderTimer(socket); socket.once('close', () => { const timer = headerTimers.get(socket); if (timer) clearTimeout(timer); headerTimers.delete(socket); }); });
  const listen = server.listen.bind(server);
  server.listen = ((...args: unknown[]) => {
    const first = args[0]; const host = typeof first === 'object' && first !== null ? (first as { host?: unknown }).host : args[1];
    const config = typeof first === 'object' && first !== null ? first as { port?: unknown; fd?: unknown; path?: unknown } : undefined;
    const port = config ? config.port : first;
    if (host !== '127.0.0.1' || !Number.isInteger(port) || Number(port) < 0 || Number(port) > 65535 || config?.fd !== undefined || config?.path !== undefined) throw new Error('Workbench must bind 127.0.0.1');
    return (listen as (...a: unknown[]) => http.Server)(...args);
  }) as typeof server.listen;
  server.once('listening', () => { const address = server.address() as AddressInfo | null; if (!address || address.address !== '127.0.0.1') server.close(); });
  return server;
}
