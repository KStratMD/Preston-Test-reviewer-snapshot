import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { AddressInfo, Socket } from 'node:net';
import { registerListener } from '../ai/listeners';
import type { AuthenticatedRequest, WorkbenchAiHost } from './aiHost';
import { isConsistencyBlockCode } from './aiConsistency';

/** Session POST callers must supply the session's current mutationEpoch.
 * The loopback transport takes it from X-Workbench-Epoch. Session creation
 * remains launch-scoped and cannot be recovered by a session fence. */
export interface WorkbenchApi {
  handle(request: { method: 'GET' | 'POST'; path: string; sessionId?: string; mutationEpoch?: number; body?: unknown; signal?:AbortSignal }): Promise<{ status: number; body: unknown }>;
}
// Only the authenticated server path can brand the exact request object. The
// verifier exposes no way for a direct API caller to mint a transport brand.
const guardedRequests = new WeakMap<object,{ packageSafe?: (payload:string) => boolean; containsCredential?: (value:string) => boolean }>();
const guardedAiTransports = new WeakMap<http.IncomingMessage, WorkbenchAiHost>();
export function hasGuardedWorkbenchTransport(request:object):boolean { return guardedRequests.has(request); }
export function ownsGuardedAiTransport(request: http.IncomingMessage, host: WorkbenchAiHost): boolean {
  return guardedAiTransports.get(request) === host;
}
export function repairCredentialPredicate(request:object):((value:string)=>boolean)|undefined { return guardedRequests.get(request)?.containsCredential; }
export function isGuardedPackagePayload(request:object,payload:string):boolean { return guardedRequests.get(request)?.packageSafe?.(payload) === true; }
export const SMALL_BODY = 1024 * 1024;
export const LARGE_BODY = 4 * Math.ceil(5 * 1024 * 1024 / 3) + 64 * 1024;
export const CATALOG_BODY = 4 * Math.ceil(2 * 1024 * 1024 / 3) + 64 * 1024;
export const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
const securityHeaders = {
  'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': CSP,
  'X-DNS-Prefetch-Control': 'off',
};
const restartPage = '<!doctype html><html lang="en"><meta charset="utf-8"><title>Restart Blueprint Workbench</title><main><h1>Restart Blueprint Workbench</h1><p>Before opening files or configuring AI, close Workbench and restart Node with only --no-deprecation, --no-warnings, or --enable-source-maps as optional flags.</p></main></html>';
/** Private delivery files are read here. Their responses get the same credential check as packages. */
const DELIVERY_ACTIONS = ['delivery/issue', 'delivery/check', 'delivery/rebuild', 'delivery/client-brief', 'delivery/estimate', 'delivery/work-items', 'delivery/impact'];
const DELIVERY_ROUTES = new Set(DELIVERY_ACTIONS.map(action => `/api/workbench/session/${action}`));
const SESSION_ACTIONS = new Set(['edit', 'keep-working', 'release', 'clear-evidence', 'test-mappings', 'baseline', 'acceptance', 'packages', 'intake/preview', 'resume', 'agenda/queue', 'agenda/draft', ...DELIVERY_ACTIONS, 'v1-projection', 'save', 'import/analyze', 'import/apply', 'recovery-fence', 'catalog/import', 'catalog/clear', 'catalog/bind', 'design/diagnostics', 'design/test-drafts', 'design/test-review', 'design/suggest/preview', 'design/suggest/request', 'design/suggest/status', 'design/suggest/cancel', 'design/suggest/accept']);
const READINESS_DRY_RUN_ROUTE = /^\/api\/workbench\/sessions\/([a-f0-9]{64})\/readiness\/dry-run$/;
const isUploadRoute = (route: string) => /^\/api\/workbench\/sessions\/[a-f0-9]{64}\/ai\/uploads$/.test(route);
export function isLoopbackAddress(address: string | undefined): boolean { return address === '127.0.0.1' || address === '::ffff:127.0.0.1'; }

/** Isolated transport. Session authentication and document validation belong to the injected API. */
export function createWorkbenchServer(options: {
  launcher?: (action: 'stop' | 'other') => void;
  api: WorkbenchApi;
  clock?: () => number;
  headerTimeoutMs?: number;
  requestTimeoutMs?: number;
  diagnosticsSafe?: boolean;
  registerAppListener?: boolean;
  assetDirectory?: string;
  ai?: { host: WorkbenchAiHost; launchToken: string };
}): http.Server {
  const unsafe = options.diagnosticsSafe === false;
  const token = unsafe ? '' : options.ai?.launchToken ?? randomBytes(32).toString('hex');
  // Load only fixed, application-owned assets; request paths never reach the filesystem.
  const assetDir = options.assetDirectory ?? path.join(__dirname,'ui');
  const template = readFileSync(path.join(assetDir,'index.html'),'utf8');
  const view = readFileSync(path.join(assetDir,'view.html'),'utf8');
  if (template.split('<head>').length !== 2 || template.split('<!-- WORKBENCH_VIEW -->').length !== 2) throw new Error('Invalid workbench bootstrap');
  const managed = options.launcher ? '<meta name="blueprint-managed" content="rc8">' : '';
  const aiAvailable = options.ai?.host.aiAvailable ? '\n<meta name="workbench-ai" content="available">' : '';
  const triageTrial = options.ai?.host.discoveryTriageTrialEnabled ? '\n<meta name="workbench-ai-triage-trial" content="on">' : '';
  const contradictionScreenAvailable = options.ai?.host.contradictionScreenAvailable
    ? '\n<meta name="workbench-ai-contradiction-screen" content="available">' : '';
  const lexicalLinkRanker = options.ai?.host.lexicalLinkRankerEnabled ? '\n<meta name="workbench-lexical-link-ranker" content="on">' : '';
  const aiLinkRanker = options.ai?.host.aiLinkRankerEnabled ? '\n<meta name="workbench-ai-link-ranker" content="on">' : '';
  const localReleaseTriage = options.ai?.host.aiAvailable && options.ai?.host.localReleaseTriageEnabled
    ? '\n<meta name="workbench-local-release-triage" content="on">' : '';
  const home = unsafe ? restartPage : template.replace('<!-- WORKBENCH_VIEW -->',view).replace('<head>',`<head>\n<meta name="workbench-token" content="${token}">${managed}${aiAvailable}${triageTrial}${contradictionScreenAvailable}${lexicalLinkRanker}${aiLinkRanker}${localReleaseTriage}`);
  const assets = new Map([
    ['/app.js',{body:readFileSync(path.join(assetDir,'app.js'),'utf8'),type:'application/javascript; charset=utf-8'}],
    ['/lifecycle.js',{body:readFileSync(path.join(assetDir,'lifecycle.js'),'utf8'),type:'application/javascript; charset=utf-8'}],
    ['/ordinary-adapter.js',{body:readFileSync(path.join(assetDir,'ordinary-adapter.js'),'utf8'),type:'application/javascript; charset=utf-8'}],
    ['/view.js',{body:readFileSync(path.join(assetDir,'view.js'),'utf8'),type:'application/javascript; charset=utf-8'}],
    ['/package-reader.js',{body:readFileSync(path.join(assetDir,'package-reader.js'),'utf8'),type:'application/javascript; charset=utf-8'}],
    ['/delivery.js',{body:readFileSync(path.join(assetDir,'delivery.js'),'utf8'),type:'application/javascript; charset=utf-8'}],
    ['/materials.js',{body:readFileSync(path.join(assetDir,'materials.js'),'utf8'),type:'application/javascript; charset=utf-8'}],
    ['/resume.js',{body:readFileSync(path.join(assetDir,'resume.js'),'utf8'),type:'application/javascript; charset=utf-8'}],
    ['/agenda.js',{body:readFileSync(path.join(assetDir,'agenda.js'),'utf8'),type:'application/javascript; charset=utf-8'}],
    ['/intake.js',{body:readFileSync(path.join(assetDir,'intake.js'),'utf8'),type:'application/javascript; charset=utf-8'}],
    ['/ai.js',{body:readFileSync(path.join(assetDir,'ai.js'),'utf8'),type:'application/javascript; charset=utf-8'}],
    ['/review-worker.js',{body:readFileSync(path.join(assetDir,'review-worker.js'),'utf8'),type:'application/javascript; charset=utf-8'}],
    ['/workbench.css',{body:readFileSync(path.join(assetDir,'workbench.css'),'utf8'),type:'text/css; charset=utf-8'}],
  ]);
  const headerTimeout = options.headerTimeoutMs ?? 10000; const requestTimeout = options.requestTimeoutMs ?? 30000;
  let inFlight = 0;
  let listenerReady = !options.registerAppListener;
  let stopped = false;
  let unregister: (() => Promise<void>) | undefined;
  const headerTimers = new Map<Socket, NodeJS.Timeout>();
  const closing = new WeakSet<Socket>();
  const startHeaderTimer = (socket: Socket) => {
    const old = headerTimers.get(socket); if (old) clearTimeout(old);
    const timer = setTimeout(() => socket.destroy(), headerTimeout); timer.unref(); headerTimers.set(socket, timer);
  };
  const replyWithoutReading = (req: http.IncomingMessage, status: number,
    payload: string, contentType: string) => {
    closing.add(req.socket);
    req.pause();
    // ServerResponse's finish hook automatically drains an unread request.
    // End the socket with a length-delimited response on this headers-only path.
    const lines = [
      `HTTP/1.1 ${status} ${http.STATUS_CODES[status] ?? 'Response'}`,
      ...Object.entries(securityHeaders).map(([name, value]) => `${name}: ${value}`),
      `Content-Type: ${contentType}`,
      `Content-Length: ${Buffer.byteLength(payload)}`,
      'Connection: close', '', payload,
    ];
    req.socket.end(lines.join('\r\n'), () => req.socket.destroy());
  };
  const dispatch = (req:http.IncomingMessage, res:http.ServerResponse, timeoutMs:number) => {
    // A parser may emit pipelined requests before the rejected response has
    // flushed. Never dispatch work on a socket already committed to closing.
    if (closing.has(req.socket)) { req.pause(); return; }
    const headerTimer = headerTimers.get(req.socket); if (headerTimer) clearTimeout(headerTimer); headerTimers.delete(req.socket);
    const route = req.url ?? '';
    const uploadRoute = isUploadRoute(route);
    const address = server.address();
    const host = address && typeof address !== 'string' && address.address === '127.0.0.1'
      && isLoopbackAddress(req.socket.localAddress) && isLoopbackAddress(req.socket.remoteAddress)
      ? `127.0.0.1:${address.port}` : null;
    if (unsafe) {
      if (!host || req.headers.host !== host) {
        replyWithoutReading(req, 403, '{"ok":false}', 'application/json; charset=utf-8');
      } else if (req.method === 'GET' && route === '/') {
        replyWithoutReading(req, 200, home, 'text/html; charset=utf-8');
      } else {
        replyWithoutReading(req, 503, '{"ok":false,"error":"workbench_diagnostics_unsafe"}', 'application/json; charset=utf-8');
      }
      return;
    }
    for (const [name, value] of Object.entries(securityHeaders)) res.setHeader(name, value);
    let completed = false;
    const controller = new AbortController();
    const timer = setTimeout(() => { controller.abort(); reply(408, { ok: false, error: 'Request timeout' }); }, timeoutMs); timer.unref();
    req.once('aborted', () => controller.abort());
    res.once('finish', () => { clearTimeout(timer); if (!res.destroyed && !req.socket.destroyed && !res.shouldKeepAlive) return; if (!req.socket.destroyed) startHeaderTimer(req.socket); });
    res.once('close', () => { clearTimeout(timer); if (!res.writableFinished) controller.abort(); });
    const reply = (status: number, value: unknown, type = 'application/json; charset=utf-8') => {
      if (completed || res.destroyed) return;
      if (status >= 400 && options.ai && !options.ai.host.allowsWorkbenchSink({
        sink: 'browser_response', direction: 'outbound', content: value,
      })) value = { ok: false };
      let payload: string;
      try { payload = type.startsWith('application/json') ? JSON.stringify(value) : String(value); if (typeof payload !== 'string') throw new Error('Invalid response'); }
      catch { status = 500; payload = JSON.stringify({ ok: false, error: 'Workbench request failed' }); }
      if (route === '/api/workbench/session/packages' || DELIVERY_ROUTES.has(route)) {
        const session = req.headers['x-workbench-session'];
        const headers = JSON.stringify(res.getHeaders());
        if (payload.includes(token) || headers.includes(token) || (typeof session === 'string' && session.length > 0 && (payload.includes(session) || headers.includes(session)))) {
          status = 422; payload = JSON.stringify({ok:false,error:'Package request failed'}); type = 'application/json; charset=utf-8';
        }
      }
      completed = true;
      // A request without a body has nothing to drain. Node may not have marked it complete yet when a
      // page file is answered at once, and closing those connections made browsers hit resets on reuse.
      const contentLength = req.headers['content-length'];
      const mayHaveBody = req.headers['transfer-encoding'] !== undefined || (contentLength !== undefined && contentLength !== '0');
      const close = status >= 400 || (mayHaveBody && !req.complete);
      if (uploadRoute && close && !req.readableEnded) { replyWithoutReading(req, status, payload, type); return; }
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
    if (!host || req.headers.host !== host) { reply(403, { ok: false }); return; }
    if (req.method === 'GET' && route === '/') { reply(200, home, 'text/html; charset=utf-8'); return; }
    const asset = req.method === 'GET' ? assets.get(route) : undefined;
    if (asset) { reply(200,asset.body,asset.type); return; }
    if (req.method === 'GET' && route === '/health') { reply(200, { status: 'ready' }); return; }
    const readinessDryRunMatch = READINESS_DRY_RUN_ROUTE.exec(route);
    const linkRankLexicalRoute = route === '/api/workbench/session/link-rank/lexical' && options.ai?.host.lexicalLinkRankerEnabled === true;
    const linkRankApplyRoute = route === '/api/workbench/session/link-rank/apply' && (options.ai?.host.lexicalLinkRankerEnabled === true || options.ai?.host.aiLinkRankerEnabled === true);
    const keepPrivateRoute = options.ai?.host.localReleaseTriageEnabled === true && route === '/api/workbench/session/external-sensitivity/keep-private';
    const sessionRoute = route === '/api/workbench/session' || (route.startsWith('/api/workbench/session/') && SESSION_ACTIONS.has(route.slice('/api/workbench/session/'.length))) || linkRankLexicalRoute || linkRankApplyRoute || !!readinessDryRunMatch || keepPrivateRoute;
    const aiHost = options.ai?.host.hasRoute(route) ? options.ai.host : undefined;
    const control = options.launcher && (route === '/api/blueprint/stop' || route === '/api/blueprint/other');
    const known = control || aiHost || sessionRoute || route === '/api/workbench/sessions' || route === '/api/workbench/question-bank';
    if (!known) { reply(404, { ok: false }); return; }
    if (req.headers['x-workbench-token'] !== token) { reply(403, { ok: false }); return; }
    if (req.headers['sec-fetch-site'] !== undefined && req.headers['sec-fetch-site'] !== 'same-origin') { reply(403, { ok: false }); return; }
    if (req.method !== 'GET' && req.method !== 'POST') { reply(405, { ok: false }); return; }
    if ((req.method === 'GET' && route !== '/api/workbench/session' && route !== '/api/workbench/question-bank') ||
        (req.method === 'POST' && (route === '/api/workbench/session' || route === '/api/workbench/question-bank'))) { reply(405, { ok: false }); return; }
    const sessionId = req.headers['x-workbench-session'];
    if (sessionRoute && (typeof sessionId !== 'string' || !sessionId)) { reply(403, { ok: false }); return; }
    if (readinessDryRunMatch && readinessDryRunMatch[1] !== sessionId) { reply(403, { ok: false }); return; }
    const contentTypes = req.headersDistinct['content-type'];
    const allowedBody = uploadRoute
      ? contentTypes?.length === 1 && contentTypes[0].trim().toLowerCase() === 'application/octet-stream'
        && req.headers['sec-fetch-site'] === 'same-origin'
      : req.headers['content-type']?.split(';')[0].trim().toLowerCase() === 'application/json';
    if (req.method === 'POST' && (req.headers.origin !== `http://${host}` || !allowedBody)) { reply(403, { ok: false }); return; }
    if (inFlight >= 8) { reply(503, { ok: false }); return; }
    let authority: AuthenticatedRequest | undefined;
    if (aiHost) {
      guardedAiTransports.set(req, aiHost);
      try { authority = aiHost.guardAiRequest(req); }
      catch { reply(403, { ok: false, error: 'ai_request_refused' }); return; }
      finally { guardedAiTransports.delete(req); }
    }
    inFlight++;
    const run = async () => {
      try {
        if (uploadRoute && aiHost && authority) {
          const response = await aiHost.handleAiRequest(authority, req, controller.signal);
          reply(response.status, response.body);
          return;
        }
        let body: unknown;
        if (req.method === 'POST') {
          const limit = route === '/api/workbench/session/catalog/import' ? CATALOG_BODY : route === '/api/workbench/sessions' || route === '/api/workbench/session/import/analyze' || route === '/api/workbench/session/acceptance' || DELIVERY_ROUTES.has(route) ? LARGE_BODY : SMALL_BODY;
          if (Number(req.headers['content-length']) > limit) { reply(413, { ok: false, error: 'Body too large' }); return; }
          const chunks: Buffer[] = []; let size = 0;
          const read = await new Promise<boolean>(resolve => {
            req.on('data', (chunk: Buffer) => { if (completed) return; size += chunk.length; if (size > limit) { reply(413, { ok: false, error: 'Body too large' }); resolve(false); } else chunks.push(chunk); });
            req.once('end', () => resolve(true)); req.once('close', () => resolve(false)); req.once('error', () => resolve(false));
          });
          if (!read || completed) return;
          const rawBody = Buffer.concat(chunks).toString('utf8');
          if (control && !rawBody.trim()) { reply(400, { ok: false }); return; }
          try { body = JSON.parse(control ? rawBody : (rawBody || '{}')); } catch { reply(400, { ok: false }); return; }
        }
        if (completed) return;
        if (control) {
          if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) {
            reply(400, { ok: false }); return;
          }
          options.launcher?.(route === '/api/blueprint/stop' ? 'stop' : 'other');
          reply(200, { ok: true });
          return;
        }
        if (aiHost && authority) {
          const response = await aiHost.handleAiRequest(authority, body, controller.signal);
          reply(response.status, response.body);
          return;
        }
        const epochHeader=req.headers['x-workbench-epoch'];
        const mutationEpoch=typeof epochHeader==='string' && /^(0|[1-9][0-9]*)$/.test(epochHeader) && Number.isSafeInteger(Number(epochHeader)) ? Number(epochHeader) : undefined;
        const apiRequest = { method: req.method as 'GET' | 'POST', path: route, sessionId: typeof sessionId === 'string' ? sessionId : undefined, mutationEpoch, body, signal:controller.signal };
        if (route === '/api/workbench/session/packages') guardedRequests.set(apiRequest,{packageSafe:payload => !payload.includes(token) && !(typeof sessionId === 'string' && sessionId.length > 0 && payload.includes(sessionId))});
        if (route === '/api/workbench/session/edit' && req.method === 'POST') guardedRequests.set(apiRequest,{containsCredential:value => value.includes(token)});
        let result:Awaited<ReturnType<WorkbenchApi['handle']>>;
        try { result = await options.api.handle(apiRequest); } finally { guardedRequests.delete(apiRequest); }
        if (route === '/api/workbench/session/packages' && result.status >= 400) {
          const internal = body && typeof body === 'object' && 'audience' in body && body.audience === 'internal_full';
          const reason = result.body && typeof result.body === 'object' && 'error' in result.body ? result.body.error : undefined;
          // Named whatever the pilot flag says: a saved "Keep private" still needs a refreeze with the pilot off.
          const refreezeBlocked = !internal && reason === 'external_refreeze_required';
          reply(result.status, { ok: false, error: (internal && isConsistencyBlockCode(reason)) || refreezeBlocked ? reason : 'Package request failed' });
          return;
        }
        reply(result.status, result.body);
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
        if (next) {
          clearTimeout(next.timer);
          const remaining = next.deadline-performance.now();
          if (remaining <= 0) { socket.destroy(); return; }
          start(next.req,next.res,remaining);
          if (!closing.has(socket) && !isUploadRoute(next.req.url ?? '')) next.req.resume();
        }
      };
      outgoing.once('finish',advance); outgoing.once('close',advance);
    };
    start(req,res,requestTimeout);
  });
  server.maxConnections = 20; server.requestTimeout = requestTimeout; server.headersTimeout = headerTimeout;
  server.prependListener('connection', socket => { if (!listenerReady) socket.destroy(); });
  server.on('connection', socket => { startHeaderTimer(socket); socket.once('close', () => { const timer = headerTimers.get(socket); if (timer) clearTimeout(timer); headerTimers.delete(socket); }); });
  const listen = server.listen.bind(server);
  server.listen = ((...args: unknown[]) => {
    const first = args[0]; const host = typeof first === 'object' && first !== null ? (first as { host?: unknown }).host : args[1];
    const config = typeof first === 'object' && first !== null ? first as { port?: unknown; fd?: unknown; path?: unknown } : undefined;
    const port = config ? config.port : first;
    if (host !== '127.0.0.1' || !Number.isInteger(port) || Number(port) < 0 || Number(port) > 65535 || config?.fd !== undefined || config?.path !== undefined) throw new Error('Workbench must bind 127.0.0.1');
    return (listen as (...a: unknown[]) => http.Server)(...args);
  }) as typeof server.listen;
  server.once('listening', () => {
    const address = server.address() as AddressInfo | null;
    if (!address || address.address !== '127.0.0.1') { server.close(); return; }
    if (!options.registerAppListener) return;
    void registerListener(address.port).then(release => {
      if (stopped || !server.listening) return release();
      unregister = release;
      listenerReady = true;
      server.emit('workbench-ready');
    }).catch(() => {
      if (stopped) return;
      server.close();
      server.emit('error', new Error('listener_registration_failed'));
    });
  });
  server.once('close', () => {
    stopped = true;
    listenerReady = false;
    options.ai?.host.dispose();
    if (unregister) void unregister().catch((): undefined => undefined);
  });
  return server;
}
