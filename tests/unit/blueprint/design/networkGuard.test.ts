import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import dns from 'node:dns';
import { installNetworkGuard } from './networkGuard';

const targets = () => [globalThis.fetch, http.request, https.request, net.connect, net.Socket.prototype.connect, tls.connect, dns.lookup];
const forbidden: [string, () => unknown][] = [
  ['fetch string', () => fetch('https://example.invalid')],
  ['fetch URL', () => fetch(new URL('https://example.invalid'))],
  ['fetch Request', () => fetch(new Request('https://example.invalid'))],
  ['http URL', () => http.request('http://example.invalid')],
  ['http options', () => http.request({ hostname: 'example.invalid' })],
  ['https', () => https.request(new URL('https://example.invalid'))],
  ['net.connect', () => net.connect(443, 'example.invalid')],
  ['Socket.connect', () => { const socket = new net.Socket(); try { socket.connect({ port: 443, host: 'example.invalid' }); } finally { socket.destroy(); } }],
  ['tls.connect', () => tls.connect({ port: 443, host: 'example.invalid' })],
  ['dns.lookup', () => dns.lookup('example.invalid', () => undefined)],
];
it.each(forbidden)('each actual trap fires: %s', (_name, call) => {
  const originals = targets(); const restore = installNetworkGuard();
  try { expect(call).toThrow('NETWORK_DENIED'); } finally { restore(); }
  expect(targets()).toEqual(originals);
});
it.each([false, true])('denies nonliteral loopback and external overloads with allowLoopback=%s', allowLoopback => {
  const restore = installNetworkGuard({ allowLoopback });
  try {
    for (const [, call] of forbidden) expect(call).toThrow('NETWORK_DENIED');
    for (const host of ['localhost', '127.0.0.2', '0.0.0.0', '::ffff:127.0.0.1']) {
      expect(() => dns.lookup(host, () => undefined)).toThrow('NETWORK_DENIED');
      expect(() => net.connect({ port: 80, host })).toThrow('NETWORK_DENIED');
    }
    expect(() => net.connect('/tmp/synthetic.sock')).toThrow('NETWORK_DENIED');
    expect(() => net.connect(80)).toThrow('NETWORK_DENIED');
    expect(() => http.request('http://127.0.0.1', { hostname: 'example.invalid' })).toThrow('NETWORK_DENIED');
    expect(() => http.request({ hostname: '127.0.0.1', socketPath: '/tmp/synthetic.sock' })).toThrow('NETWORK_DENIED');
  } finally { restore(); }
});
it('denies literal loopback by default', () => {
  const restore = installNetworkGuard();
  try {
    expect(() => fetch('http://127.0.0.1')).toThrow('NETWORK_DENIED');
    expect(() => net.connect(80, '::1')).toThrow('NETWORK_DENIED');
    expect(() => dns.lookup('127.0.0.1', () => undefined)).toThrow('NETWORK_DENIED');
  } finally { restore(); }
});
it('allows actual IPv4 loopback HTTP and socket traffic only when requested', async () => {
  const server = http.createServer((_req, res) => res.end('synthetic-loopback'));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('no port');
  const restore = installNetworkGuard({ allowLoopback: true });
  try {
    const text = await new Promise<string>((resolve, reject) => {
      const request = http.request(`http://127.0.0.1:${address.port}`, response => {
        let body = ''; response.on('data', chunk => { body += chunk; }); response.on('end', () => resolve(body));
      }); request.on('error', reject); request.end();
    });
    expect(text).toBe('synthetic-loopback');
    const response = await fetch(`http://127.0.0.1:${address.port}`);
    expect(await response.text()).toBe('synthetic-loopback');
    for (const connect of [() => net.connect(address.port, '127.0.0.1'),
      () => new net.Socket().connect({ port: address.port, host: '127.0.0.1' }),
      () => tls.connect(address.port, '127.0.0.1')]) {
      const socket = connect(); socket.on('error', () => undefined); socket.destroy();
    }
    const secure = https.request({ hostname: '127.0.0.1', port: address.port });
    secure.on('error', () => undefined); secure.destroy();
    expect(await new Promise<string>((resolve, reject) => dns.lookup('127.0.0.1', (error, host) => error ? reject(error) : resolve(host)))).toBe('127.0.0.1');
  } finally {
    restore(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
it('allows HTTP options with a URL path and default port under loopback opt-in', () => {
  const restore = installNetworkGuard({ allowLoopback: true });
  let request: http.ClientRequest | undefined;
  try {
    request = http.request({ hostname: '127.0.0.1', path: '/synthetic' });
    request.on('error', () => undefined);
  } finally { request?.destroy(); restore(); }
});
it('allows literal IPv6 through the guard without requiring a listening service', () => {
  const restore = installNetworkGuard({ allowLoopback: true });
  let socket: net.Socket | undefined;
  try { socket = net.connect({ port: 1, host: '::1' }); socket.on('error', () => undefined); }
  finally { socket?.destroy(); restore(); }
});
it('restores every entry point on failure and supports idempotent cleanup', () => {
  const originals = targets();
  expect(() => {
    const restore = installNetworkGuard();
    try { http.request('https://example.invalid'); }
    finally { restore(); restore(); }
  }).toThrow('NETWORK_DENIED');
  expect(targets()).toEqual(originals);
});
