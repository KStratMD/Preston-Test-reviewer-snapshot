import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';
import { performance } from 'node:perf_hooks';
import type { AddressInfo, Socket } from 'node:net';
import { diagnosticsSafe, discardDeprecatedKeyVariables } from '../ai/diagnostics';
import { registerListener } from '../ai/listeners';
import { defaultAuthoringDeps } from '../engagement/authoring';
import { LIMITS } from './contracts';
import { createPracticeApi, type ApiRequest, type ApiResponse } from './api';
import { PracticeRunner, type RunnerOptions } from './runner';
import { DEFAULT_SCENARIO_DIR, loadScenarioRepository } from './scenario';
import { PracticeStore, type PracticeSession } from './sessions';
import { loadCurriculum } from './curriculum';
import { createPracticeAiLaunch, isPracticeMistakeClassifierEnabled, practiceAiAction, type PracticeCoachOptions } from './coachHost';
import {
  PRACTICE_CLASSIFIER_CALIBRATION_MANIFEST_ENV, PRACTICE_CLASSIFIER_CALIBRATION_MANIFEST_SHA256_ENV,
  isPracticeUnaidedEvaluationEnabled, loadTrustedCalibrationManifest,
} from './mistakeCalibration';

export const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
const ACTIONS = new Set(['edit', 'baseline', 'packages', 'test-mappings', 'acceptance', 'v1-projection', 'legacy-exports', 'simulation', 'task', 'answers', 'check', 'check-all', 'hint', 'reveal', 'reset', 'save', 'report', 'keep-working', 'release']);
const ASSETS = new Map<string, [string, string]>([
  ['/practice-adapter.js', ['practice-adapter.js', 'application/javascript; charset=utf-8']],
  ['/practice-shell-state.js', ['practice-shell-state.js', 'application/javascript; charset=utf-8']],
  ['/course.js', ['course.js', 'application/javascript; charset=utf-8']],
  ['/coach.js', ['coach.js', 'application/javascript; charset=utf-8']],
  ['/practice.js', ['practice.js', 'application/javascript; charset=utf-8']],
  ['/practice.css', ['practice.css', 'text/css; charset=utf-8']],
]);
const SHARED_ASSETS = new Map<string, [string, string]>([
  ['/view.js', ['view.js', 'application/javascript; charset=utf-8']],
  ['/workbench.css', ['workbench.css', 'text/css; charset=utf-8']],
]);
const CLASSIFIER_CONTROLS_HTML = [
  '<section id="classifier-controls" aria-labelledby="classifier-title" hidden>',
  '  <h4 id="classifier-title">Practice mistake classification (experimental)</h4>',
  '  <p id="classifier-scope">Sends the solution-screened task objective, approved per-criterion check IDs/kinds/statuses/structured feedback, and authored mistake category labels and descriptions (never hints, solutions, or learner answers). Never alters grading credit.</p>',
  '  <button id="classifier-acknowledge" type="button" disabled>Acknowledge mistake classification</button>',
  '  <button id="classifier-preview" type="button" disabled>Preview mistake classification</button>',
  '  <p id="classifier-recheck" class="bp-hint" hidden>Check this task again before previewing a classification.</p>',
  '  <div id="classifier-send-panel" hidden>',
  '    <p id="classifier-manifest-summary"></p>',
  '    <details class="bp-tech-details" open>',
  '      <summary>Exact classifier request &amp; SHA-256 digest</summary>',
  '      <pre id="classifier-preview-body"></pre><pre id="classifier-preview-digest"></pre>',
  '    </details>',
  '    <button id="classifier-send" type="button">Send classification request</button>',
  '  </div>',
  '  <div id="classifier-result" role="status" aria-live="polite" tabindex="-1" hidden>',
  '    <p id="classifier-attribution"></p>',
  '    <p id="classifier-bucket"></p>',
  '    <p id="classifier-hint"></p>',
  '    <button id="classifier-dismiss" type="button">Dismiss classification</button>',
  '  </div>',
  '</section>',
].join('\n');
const loopback = (address: string | undefined) => address === '127.0.0.1' || address === '::ffff:127.0.0.1';

export interface PracticeServerOptions {
  launcher?: (action: 'stop' | 'other') => void;
  /** The standalone launcher opts into AI and shared listener registration here. */
  coach?: PracticeCoachOptions;
  clock?: () => number;
  runner?: RunnerOptions;
  scenarioDir?: string;
  headerTimeoutMs?: number;
  requestTimeoutMs?: number;
  /** Explicit seams for isolated host tests. */
  assetDir?: string;
  sharedAssetDir?: string;
  api?: { handle(request: ApiRequest): Promise<ApiResponse> };
}

export function createPracticeServer(options: PracticeServerOptions = {}): http.Server {
  const token = randomBytes(32).toString('hex');
  const scenarioDir = options.scenarioDir ?? DEFAULT_SCENARIO_DIR;
  const now = options.clock ?? Date.now;
  const environment = options.coach?.environment ?? process.env;
  const safe = diagnosticsSafe(process.execArgv, environment, process.report);
  // Unaided outcome evaluation refuses every form of assistance for the whole launch: no AI at all, no hints, no reveals.
  const unaidedEvaluation = isPracticeUnaidedEvaluationEnabled(environment);
  const disabled = unaidedEvaluation || environment.BLUEPRINT_AI?.trim().toLowerCase() === 'off';
  const classifierEnabled = !unaidedEvaluation && isPracticeMistakeClassifierEnabled(environment);
  if (options.coach && !options.coach.environment) discardDeprecatedKeyVariables(process.env);
  let coach: ReturnType<typeof createPracticeAiLaunch> | undefined;
  const store = new PracticeStore(now, {
    adopted: session => coach?.adopted(session),
    released: session => coach?.released(session),
  });
  const api = options.api ?? (() => {
    const repository = loadScenarioRepository(scenarioDir, { includeD2: true });
    if (options.coach && safe && !disabled) {
      const classifierCalibration = options.coach.classifierCalibration
        ?? (classifierEnabled
          ? loadTrustedCalibrationManifest(
            environment[PRACTICE_CLASSIFIER_CALIBRATION_MANIFEST_ENV],
            environment[PRACTICE_CLASSIFIER_CALIBRATION_MANIFEST_SHA256_ENV],
          )
          : undefined);
      coach = createPracticeAiLaunch({
        token, now, environment, preferencesDirectory: options.coach?.preferencesDirectory ?? path.join(homedir(), '.blueprint-ai'),
        listeners: options.coach.listeners,
        classifierCalibration,
        classifierBudget: options.coach.classifierBudget,
        liveSession: id => store.get(id) ?? null,
        scenario: session => {
          const installed = repository.get(session.scenario.id, session.scenario.version);
          if (!installed) throw new Error('unknown_scenario');
          return installed;
        },
      });
    }
    return createPracticeApi({
      store, runner: new PracticeRunner({ ...options.runner, scenarioDir, includeD2: true }), repository,
      authoring: defaultAuthoringDeps, now: () => new Date(now()).toISOString(), curriculum: loadCurriculum(undefined, repository),
      allowsSave: bytes => coach?.allowsBody({ bytes }, 'outbound') ?? true,
      classifierEnabled: Boolean(coach) && classifierEnabled,
      unaidedEvaluation,
    });
  })();
  const assetDir = options.assetDir ?? path.join(__dirname, 'ui');
  const sharedAssetDir = options.sharedAssetDir ?? path.join(__dirname, '../workbench/ui');
  const headerTimeout = options.headerTimeoutMs ?? LIMITS.headersTimeoutMs;
  const requestTimeout = options.requestTimeoutMs ?? LIMITS.requestTimeoutMs;
  const headerTimers = new Map<Socket, NodeJS.Timeout>();
  const closing = new WeakSet<Socket>();
  const registrationOptions = options.api ? undefined : options.coach;
  let unregister: (() => Promise<void>) | undefined;
  let stopped = false;
  let inFlight = 0;
  const startHeaderTimer = (socket: Socket) => {
    const old = headerTimers.get(socket); if (old) clearTimeout(old);
    const timer = setTimeout(() => socket.destroy(), headerTimeout); timer.unref(); headerTimers.set(socket, timer);
  };
  const dispatch = (req: http.IncomingMessage, res: http.ServerResponse, timeoutMs: number) => {
    if (closing.has(req.socket)) { req.pause(); return; }
    const old = headerTimers.get(req.socket); if (old) clearTimeout(old); headerTimers.delete(req.socket);
    const route = req.url ?? '';
    const aiAction = practiceAiAction(route, { classifierEnabled });
    const address = server.address();
    const host = address && typeof address !== 'string' && address.address === '127.0.0.1'
      && loopback(req.socket.localAddress) && loopback(req.socket.remoteAddress) ? '127.0.0.1:' + address.port : null;
    const sessionId = req.headers['x-practice-session'];
    let learner: PracticeSession | undefined;
    const rejectFromHeaders = (status: number, error: string) => {
      const body = JSON.stringify({ ok: false, error });
      closing.add(req.socket);
      req.pause();
      // The normal ServerResponse finish handler drains unread requests.
      const headers = [
        'HTTP/1.1 ' + status + ' ' + (http.STATUS_CODES[status] ?? 'Response'),
        'Content-Type: application/json; charset=utf-8', 'Content-Length: ' + Buffer.byteLength(body),
        'Cache-Control: no-store', 'X-Content-Type-Options: nosniff', 'Referrer-Policy: no-referrer', 'Content-Security-Policy: ' + CSP,
        'Connection: close', '', body,
      ];
      req.socket.end(headers.join('\r\n'), () => req.socket.destroy());
    };
    if (aiAction) {
      if (!host || req.headers.host !== host || req.headersDistinct.host?.length !== 1
        || req.headers['x-practice-token'] !== token || req.headersDistinct['x-practice-token']?.length !== 1
        || (req.headers['sec-fetch-site'] !== undefined && req.headers['sec-fetch-site'] !== 'same-origin')
        || typeof sessionId !== 'string' || !/^[a-f0-9]{64}$/.test(sessionId)
        || req.headersDistinct['x-practice-session']?.length !== 1 || !(learner = store.get(sessionId))) {
        rejectFromHeaders(403, 'practice_ai_refused'); return;
      }
      if (req.method !== 'POST') { rejectFromHeaders(405, 'practice_ai_refused'); return; }
      if (req.headers.origin !== 'http://' + host || req.headersDistinct.origin?.length !== 1
        || req.headersDistinct['content-type']?.length !== 1
        || req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
        rejectFromHeaders(403, 'practice_ai_refused'); return;
      }
      if (!safe) { rejectFromHeaders(503, 'unsafe_launch'); return; }
      if (!coach) { rejectFromHeaders(403, 'practice_ai_disabled'); return; }
      if (Number(req.headers['content-length']) > 1024 * 1024) { rejectFromHeaders(413, 'body_too_large'); return; }
      if (inFlight >= LIMITS.inFlight) { rejectFromHeaders(503, 'too_many_requests'); return; }
    }
    res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'no-referrer'); res.setHeader('Content-Security-Policy', CSP);
    let completed = false;
    const controller = new AbortController();
    const timer = setTimeout(() => { controller.abort(); reply(408, { ok: false, error: 'request_timeout' }); }, timeoutMs); timer.unref();
    req.once('aborted', () => controller.abort());
    res.once('finish', () => { clearTimeout(timer); if (!req.socket.destroyed && res.shouldKeepAlive) startHeaderTimer(req.socket); });
    res.once('close', () => { clearTimeout(timer); if (!res.writableFinished) controller.abort(); });
    const reply = (status: number, value: unknown, type = 'application/json; charset=utf-8') => {
      if (completed || res.destroyed) return;
      let payload: string;
      try {
        payload = type.startsWith('application/json') ? JSON.stringify(value) : String(value);
        if (typeof payload !== 'string') throw new Error('Invalid response');
        if (coach && route.startsWith('/api/practice/') && type.startsWith('application/json')) {
          // Scan the actual data values from the wire representation. Host objects can
          // include native structured clones created outside this JavaScript realm.
          const wire: unknown = JSON.parse(payload);
          const envelope = wire as { session?: { sessionId?: unknown } } | null;
          const issued = route === '/api/practice/sessions' || route === '/api/practice/playground' ? envelope?.session?.sessionId : undefined;
          const owner = typeof issued === 'string' && store.get(issued) ? issued : typeof sessionId === 'string' ? sessionId : undefined;
          if (!coach.allowsBody(wire, 'outbound', owner)) {
            status = 403;
            payload = '{"ok":false,"error":"secret_detected"}';
          }
        }
      }
      catch { status = 500; payload = '{"ok":false,"error":"request_failed"}'; type = 'application/json; charset=utf-8'; }
      completed = true;
      // A request without a body has nothing to drain. Node may not have marked it complete yet when a
      // page file is answered at once, and closing those connections made browsers hit resets on reuse.
      const contentLength = req.headers['content-length'];
      const mayHaveBody = req.headers['transfer-encoding'] !== undefined || (contentLength !== undefined && contentLength !== '0');
      const close = status >= 400 || (mayHaveBody && !req.complete);
      if (close) { closing.add(req.socket); res.setHeader('Connection', 'close'); req.pause(); }
      res.writeHead(status, { 'Content-Type': type, ...(close && !req.complete ? { 'Content-Length': Buffer.byteLength(payload) } : {}) });
      if (close && !req.complete) {
        // Ending a Connection: close response can reset an in-progress upload
        // before the peer reads the rejection. Send its complete framed body,
        // then finish after draining the request or the bounded grace period.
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
        req.resume(); req.socket.end();
        const force = setTimeout(() => req.socket.destroy(), 250); force.unref();
        req.socket.once('close', () => clearTimeout(force));
      });
    };
    if (!host || req.headers.host !== host) { reply(403, { ok: false }); return; }
    if (req.method === 'GET' && route === '/health') { reply(200, { status: 'ready' }); return; }
    if (req.method === 'GET' && route === '/') {
      try {
        const template = readFileSync(path.join(assetDir, 'index.html'), 'utf8');
        if (template.split('__PRACTICE_TOKEN__').length !== 2) throw new Error('Invalid bootstrap');
        const marker = '<!-- practice:view -->';
        const parts = template.split(marker);
        if (parts.length > 2) throw new Error('Invalid workbench placeholder');
        const assembled = parts.length === 2 ? parts[0] + readFileSync(path.join(sharedAssetDir, 'view.html'), 'utf8') + parts[1] : template;
        const classifierReadyHtml = safe && coach && classifierEnabled ? CLASSIFIER_CONTROLS_HTML : '';
        reply(200, assembled.replace('__PRACTICE_TOKEN__', () => token)
          .replace('<head>', options.launcher ? '<head><meta name="blueprint-managed" content="rc8">' : '<head>')
          .replace('__PRACTICE_AI_STATE__', !safe ? 'unsafe' : coach ? 'available' : 'off')
          .replace('__PRACTICE_AI_ENABLED__', coach?.isEnabled?.() ? 'true' : 'false')
          .replace('__PRACTICE_CLASSIFIER_STATE__', !safe ? 'unsafe' : coach && classifierEnabled ? 'available' : 'off')
          .replace('<!-- practice:classifier -->', () => classifierReadyHtml), 'text/html; charset=utf-8');
      } catch (error) { reply((error as NodeJS.ErrnoException).code === 'ENOENT' ? 404 : 500, { ok: false }); }
      return;
    }
    const asset = req.method === 'GET' ? ASSETS.get(route) : undefined;
    if (asset) { try { reply(200, readFileSync(path.join(assetDir, asset[0]), 'utf8'), asset[1]); } catch (error) { reply((error as NodeJS.ErrnoException).code === 'ENOENT' ? 404 : 500, { ok: false }); } return; }
    const sharedAsset = req.method === 'GET' ? SHARED_ASSETS.get(route) : undefined;
    if (sharedAsset) { try { reply(200, readFileSync(path.join(sharedAssetDir, sharedAsset[0]), 'utf8'), sharedAsset[1]); } catch (error) { reply((error as NodeJS.ErrnoException).code === 'ENOENT' ? 404 : 500, { ok: false }); } return; }
    const match = /^\/api\/practice\/sessions\/([a-f0-9]{64})(?:\/([a-z-]+|v1-projection))?$/.exec(route);
    const action = match?.[2];
    const courseExample = /^\/api\/practice\/course\/examples\/[a-z0-9][a-z0-9-]{0,79}$/.test(route);
    const control = options.launcher && (route === '/api/blueprint/stop' || route === '/api/blueprint/other');
    const known = control || aiAction || courseExample || route === '/api/practice/catalog' || route === '/api/practice/course' || route === '/api/practice/course/search' || route === '/api/practice/sessions' || route === '/api/practice/playground' || (!!match && (action === undefined || action === 'question-bank' || ACTIONS.has(action)));
    if (!known) { reply(404, { ok: false }); return; }
    if (req.headers['x-practice-token'] !== token || (req.headers['sec-fetch-site'] !== undefined && req.headers['sec-fetch-site'] !== 'same-origin')) { reply(403, { ok: false }); return; }
    if (req.method !== 'GET' && req.method !== 'POST') { reply(405, { ok: false }); return; }
    const getRoute = courseExample || route === '/api/practice/catalog' || route === '/api/practice/course' || (!!match && (action === undefined || action === 'question-bank'));
    const postRoute = control || aiAction || route === '/api/practice/sessions' || route === '/api/practice/playground' || route === '/api/practice/course/search' || (!!match && action !== undefined && ACTIONS.has(action));
    if ((req.method === 'GET' && !getRoute) || (req.method === 'POST' && !postRoute)) { reply(405, { ok: false }); return; }
    if (match && sessionId !== match[1]) { reply(403, { ok: false, error: 'session_mismatch' }); return; }
    if (req.method === 'POST' && (req.headers.origin !== `http://${host}` || req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json')) { reply(403, { ok: false }); return; }
    if (Number(req.headers['content-length']) > LIMITS.bodyBytes) { reply(413, { ok: false, error: 'body_too_large' }); return; }
    if (inFlight >= LIMITS.inFlight) { reply(503, { ok: false, error: 'too_many_requests' }); return; }
    inFlight++;
    const run = async () => {
      try {
        let body: unknown;
        if (req.method === 'POST') {
          const chunks: Buffer[] = []; let size = 0;
          const limit = aiAction ? 1024 * 1024 : LIMITS.bodyBytes;
          const read = await new Promise<boolean>(resolve => {
            req.on('data', (chunk: Buffer) => { if (completed) return; size += chunk.length; if (size > limit) { reply(413, { ok: false, error: 'body_too_large' }); resolve(false); } else chunks.push(chunk); });
            req.once('end', () => resolve(true)); req.once('close', () => resolve(false)); req.once('error', () => resolve(false));
          });
          if (!read || completed) return;
          const rawBody = Buffer.concat(chunks).toString('utf8');
          if (control && !rawBody.trim()) { reply(400, { ok: false, error: 'malformed_json' }); return; }
          try { body = JSON.parse(control ? rawBody : (rawBody || '{}')); } catch { reply(400, { ok: false, error: 'malformed_json' }); return; }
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
        if (aiAction && coach && learner) {
          const result = await coach.handle(aiAction, learner, body, controller.signal);
          reply(result.status, result.body);
          return;
        }
        if (coach && body !== undefined && !coach.allowsBody(body, 'inbound')) { reply(403, { ok: false, error: 'secret_detected' }); return; }
        const result = await api.handle({ method: req.method ?? '', path: route, sessionId: typeof sessionId === 'string' ? sessionId : undefined, body, signal: controller.signal });
        reply(result.status, result.body);
      } catch { reply(500, { ok: false, error: 'request_failed' }); }
      finally { inFlight--; }
    };
    void run();
  };
  const pipelines = new WeakMap<Socket, { active: boolean; waiting: { req: http.IncomingMessage; res: http.ServerResponse; timer: NodeJS.Timeout; deadline: number }[] }>();
  const server = http.createServer({ connectionsCheckingInterval: 1000 }, (req, res) => {
    const socket = req.socket; const existing = pipelines.get(socket); const state = existing ?? { active: false, waiting: [] };
    if (!existing) { pipelines.set(socket, state); socket.once('close', () => { for (const entry of state.waiting) clearTimeout(entry.timer); state.waiting.length = 0; }); }
    if (state.active) {
      req.pause(); if (state.waiting.length >= 8) { socket.destroy(); return; }
      const timer = setTimeout(() => socket.destroy(), requestTimeout); timer.unref(); state.waiting.push({ req, res, timer, deadline: performance.now() + requestTimeout }); return;
    }
    const start = (incoming: http.IncomingMessage, outgoing: http.ServerResponse, timeoutMs: number) => {
      state.active = true; dispatch(incoming, outgoing, timeoutMs); let done = false;
      const advance = () => {
        if (done) return; done = true; state.active = false;
        if (socket.destroyed || closing.has(socket)) return;
        const next = state.waiting.shift();
        if (next) { clearTimeout(next.timer); const remaining = next.deadline - performance.now(); if (remaining <= 0) { socket.destroy(); return; } start(next.req, next.res, remaining); if (!closing.has(socket)) next.req.resume(); }
      };
      outgoing.once('finish', advance); outgoing.once('close', advance);
    };
    start(req, res, requestTimeout);
  });
  server.maxConnections = LIMITS.connections; server.requestTimeout = requestTimeout; server.headersTimeout = headerTimeout;
  server.prependListener('connection', socket => {
    if (registrationOptions && !unregister) { socket.destroy(); return; }
    startHeaderTimer(socket);
    socket.once('close', () => {
      const timer = headerTimers.get(socket);
      if (timer) clearTimeout(timer);
      headerTimers.delete(socket);
    });
  });
  const listen = server.listen.bind(server);
  server.listen = ((...args: unknown[]) => {
    const first = args[0]; const host = typeof first === 'object' && first !== null ? (first as { host?: unknown }).host : args[1];
    const config = typeof first === 'object' && first !== null ? first as { port?: unknown; fd?: unknown; path?: unknown } : undefined;
    const port = config ? config.port : first;
    if (host !== '127.0.0.1' || !Number.isInteger(port) || Number(port) < 0 || Number(port) > 65535 || config?.fd !== undefined || config?.path !== undefined) throw new Error('Practice must bind 127.0.0.1');
    return (listen as (...a: unknown[]) => http.Server)(...args);
  }) as typeof server.listen;
  server.once('listening', () => {
    const address = server.address() as AddressInfo | null;
    if (!address || address.address !== '127.0.0.1') { server.close(); return; }
    if (!registrationOptions) { server.emit('practice-ready'); return; }
    void registerListener(address.port, registrationOptions.listeners).then(release => {
      if (stopped || !server.listening) return release();
      unregister = release;
      server.emit('practice-ready');
    }).catch(() => {
      if (stopped) return;
      server.close();
      server.emit('error', new Error('listener_registration_failed'));
    });
  });
  const sweep = setInterval(() => { void store.sweep(); }, LIMITS.sweepMs); sweep.unref();
  server.once('close', () => {
    stopped = true;
    clearInterval(sweep);
    coach?.dispose();
    const release = unregister;
    unregister = undefined;
    if (release) void release().catch((): void => {});
  });
  return server;
}
