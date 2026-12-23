import { lookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net, { type Socket, type TcpNetConnectOpts } from 'node:net';
import tls from 'node:tls';
import { scanSink, type SecretRegistry } from './credentials';
import { isPublicAddress, requestTarget } from './destination';
import type { DispatchState } from './dispatch';
import { wireHeaders } from './generator';
import { isListener, type ListenerOptions } from './listeners';
import { A7_LIMITS } from './limits';
import type { Claim } from './receipts';

export type WireResponse = Readonly<{ status: number; contentType: string | null; bytes: Buffer }>;
export type TestTransportHooks = Readonly<{
  lookup(host: string): Promise<readonly { address: string; family: 4 | 6 }[]>;
  connect(options: TcpNetConnectOpts): Socket;
  ca?: Buffer;
}>;

type Answer = Awaited<ReturnType<TestTransportHooks['lookup']>>[number];
export type TransportAttempt = Readonly<{
  registry: SecretRegistry;
  listeners?: ListenerOptions;
  hooks?: TestTransportHooks;
  current(): boolean;
  onSend(endpoint: string): void;
  onRead(bytes: number): void;
}>;

const attempts = new WeakMap<DispatchState, (claim: Claim) => TransportAttempt | undefined>();

export function bindTransport(state: DispatchState, context: (claim: Claim) => TransportAttempt | undefined): void {
  if (attempts.has(state)) throw new Error('transport_already_bound');
  attempts.set(state, context);
}

export class DirectError extends Error {
  constructor(readonly code: 'binding_revoked' | 'provider_refused' | 'transport_failed') { super(code); }
}

function requireCurrent(context: TransportAttempt, signal: AbortSignal): void {
  if (signal.aborted || !context.current()) throw new DirectError('binding_revoked');
}

function abortable<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = (): void => { reject(new DirectError('binding_revoked')); };
    signal.addEventListener('abort', stop, { once: true });
    pending.then(
      value => { signal.removeEventListener('abort', stop); resolve(value); },
      (error: unknown) => { signal.removeEventListener('abort', stop); reject(error); },
    );
    if (signal.aborted) stop();
  });
}

async function resolveAll(host: string): Promise<readonly Answer[]> {
  const answers = await lookup(host, { all: true, verbatim: true });
  return answers.map(({ address, family }) => {
    if (family !== 4 && family !== 6) throw new DirectError('provider_refused');
    return { address, family };
  });
}

function validAddress(answer: Answer, local: boolean): boolean {
  if (!answer || (answer.family !== 4 && answer.family !== 6) || net.isIP(answer.address) !== answer.family) return false;
  if (!local) return isPublicAddress(answer.address);
  if (answer.family === 4) return answer.address === '127.0.0.1';
  return !answer.address.includes('%') && new URL(`http://[${answer.address}]`).hostname === '[::1]';
}

function rejectInsecureMode(local: boolean): void {
  if (!local && process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw new DirectError('provider_refused');
}

function verifiedHeaders(claim: Claim, target: URL, body: Buffer, registry: SecretRegistry): Record<string, string> {
  const role = claim.binding.role;
  let standard: Readonly<Record<string, string>>;
  try {
    standard = wireHeaders(claim.destination, registry.authKey(role));
  } catch {
    throw new DirectError('provider_refused');
  }
  const headers = {
    ...standard, host: target.host, 'content-length': String(body.length), connection: 'close',
  };
  const content = {
    target: target.href, model: claim.destination.requestedModel, versionLabel: claim.destination.versionLabel, headers, body,
  };
  if (scanSink({ sink: 'provider_request', direction: 'outbound', role, content }, registry).action !== 'allow') {
    throw new DirectError('provider_refused');
  }
  return headers;
}

function connected(socket: Socket, event: 'connect' | 'secureConnect', signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const finish = (error?: Error): void => {
      socket.off(event, success);
      socket.off('error', failure);
      socket.off('close', failure);
      signal.removeEventListener('abort', cancelled);
      if (error) reject(error);
      else resolve();
    };
    const success = (): void => { finish(); };
    const failure = (): void => { finish(new DirectError('transport_failed')); };
    const cancelled = (): void => { finish(new DirectError('binding_revoked')); };
    socket.once(event, success);
    socket.once('error', failure);
    socket.once('close', failure);
    signal.addEventListener('abort', cancelled, { once: true });
    if (signal.aborted) cancelled();
    else if (socket.destroyed) failure();
  });
}

function readReply(res: http.IncomingMessage, context: TransportAttempt, signal: AbortSignal,
  resolve: (value: WireResponse) => void, reject: (error: Error) => void): void {
  const fail = (): void => {
    reject(new DirectError('transport_failed'));
    res.destroy();
  };
  res.on('error', fail);
  res.on('aborted', fail);
  const { responseBytes } = A7_LIMITS.request;
  const encoding = res.headers['content-encoding'];
  const length = res.headers['content-length'];
  if ((encoding !== undefined && encoding.toLowerCase() !== 'identity')
    || (length !== undefined && (!/^\d+$/.test(length) || Number(length) > responseBytes))) {
    fail();
    return;
  }
  const chunks: Buffer[] = [];
  let count = 0;
  res.on('data', (chunk: Buffer) => {
    if (signal.aborted || count + chunk.length > responseBytes) {
      fail();
      return;
    }
    count += chunk.length;
    context.onRead(count);
    chunks.push(chunk);
  });
  res.on('end', () => {
    if (!res.complete || res.statusCode === undefined) { fail(); return; }
    resolve({ status: res.statusCode, contentType: res.headers['content-type'] ?? null, bytes: Buffer.concat(chunks, count) });
  });
}

function exchange(target: URL, body: Buffer, headers: Record<string, string>, socket: Socket,
  context: TransportAttempt, signal: AbortSignal): Promise<WireResponse> {
  const secure = target.protocol === 'https:';
  const agent = secure ? new https.Agent({ keepAlive: false }) : new http.Agent({ keepAlive: false });
  // The only socket this request can acquire is the address-pinned connection above.
  agent.createConnection = () => socket;
  return new Promise<WireResponse>((resolve, reject) => {
    requireCurrent(context, signal);
    if (socket.destroyed) throw new DirectError('transport_failed');
    const request = (secure ? https : http).request(target, { agent, method: 'POST', headers, signal });
    request.once('error', reject);
    request.once('upgrade', (_res, upgraded) => {
      upgraded.destroy();
      reject(new DirectError('transport_failed'));
    });
    request.once('response', res => { readReply(res, context, signal, resolve, reject); });
    try {
      requireCurrent(context, signal);
      context.onSend(target.href);
      request.end(body);
    } catch (error) {
      request.destroy();
      reject(error);
    }
  }).finally(() => { agent.destroy(); });
}

async function assertPort(port: number, context: TransportAttempt, signal: AbortSignal): Promise<void> {
  if (await abortable(isListener(port, context.listeners), signal)) throw new DirectError('provider_refused');
}

export async function sendDirect(claim: Claim, state: DispatchState, signal: AbortSignal): Promise<WireResponse> {
  const context = attempts.get(state)?.(claim);
  if (!context) throw new DirectError('binding_revoked');
  requireCurrent(context, signal);
  const target = requestTarget(claim.destination);
  const host = target.hostname.replace(/^\[|\]$/g, '');
  const secure = target.protocol === 'https:';
  const port = target.port ? Number(target.port) : secure ? 443 : 80;
  const local = claim.destination.destinationClass === 'local';
  const body = claim.bytes;
  rejectInsecureMode(local);
  if (local) await assertPort(port, context, signal);
  requireCurrent(context, signal);
  verifiedHeaders(claim, target, body, context.registry);

  const literal = net.isIP(host);
  const answers: readonly Answer[] = literal === 4 || literal === 6
    ? [{ address: host, family: literal }]
    : await abortable((context.hooks?.lookup ?? resolveAll)(host), signal);
  requireCurrent(context, signal);
  if (!answers.length || !answers.every(answer => validAddress(answer, local))) throw new DirectError('provider_refused');
  const { address, family } = answers[0];
  if (local) await assertPort(port, context, signal);
  requireCurrent(context, signal);
  rejectInsecureMode(local);
  verifiedHeaders(claim, target, body, context.registry);

  const tcp = (context.hooks?.connect ?? net.connect)({ host: address, port, family, autoSelectFamily: false });
  // Errors can arrive between async phases, before the next phase attaches its own listener.
  tcp.on('error', () => undefined);
  let socket: Socket = tcp;
  const destroySocket = (): void => { socket.destroy(); tcp.destroy(); };
  signal.addEventListener('abort', destroySocket, { once: true });
  try {
    await connected(tcp, 'connect', signal);
    requireCurrent(context, signal);
    if (secure) {
      const encrypted = tls.connect({
        socket: tcp, ...(literal ? {} : { servername: host }), rejectUnauthorized: true,
        checkServerIdentity: (_name, cert) => tls.checkServerIdentity(host, cert),
        ALPNProtocols: ['http/1.1'], ...(context.hooks?.ca ? { ca: context.hooks.ca } : {}),
      });
      encrypted.on('error', () => undefined);
      socket = encrypted;
      await connected(encrypted, 'secureConnect', signal);
    }
    // The registration can appear while a socket is opening. Check again before writing.
    if (local) await assertPort(port, context, signal);
    requireCurrent(context, signal);
    rejectInsecureMode(local);
    const headers = verifiedHeaders(claim, target, body, context.registry);
    const reply = await exchange(target, body, headers, socket, context, signal);
    requireCurrent(context, signal);
    return reply;
  } finally {
    signal.removeEventListener('abort', destroySocket);
    destroySocket();
  }
}
