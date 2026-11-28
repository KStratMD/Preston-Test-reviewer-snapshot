import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import dns from 'node:dns';

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}
function loopback(host: unknown): boolean {
  return host === '127.0.0.1' || host === '::1' || host === '[::1]';
}
function optionsAllowed(options: unknown): boolean {
  if (!record(options) || options.socketPath || options.socket) return false;
  const hosts = [options.hostname, options.host].filter(host => host !== undefined);
  return hosts.length > 0 && hosts.every(loopback);
}
function socketAllowed(args: unknown[]): boolean {
  // Node normalizes net.connect arguments into [options, callback] before
  // forwarding them to Socket.connect. Check that form as well as public ones.
  if (Array.isArray(args[0])) return socketAllowed(args[0]);
  return record(args[0]) ? !args[0].path && optionsAllowed(args[0]) : typeof args[0] === 'number' && loopback(args[1]);
}
function requestAllowed(args: unknown[]): boolean {
  const first = args[0];
  if (typeof first === 'string' || first instanceof URL) {
    let url: URL;
    try { url = new URL(first); } catch { return false; }
    if (!loopback(url.hostname)) return false;
    if (record(args[1])) {
      if (args[1].socketPath || args[1].socket) return false;
      const overrides = [args[1].host, args[1].hostname].filter(host => host !== undefined);
      if (!overrides.every(loopback)) return false;
    }
    return true;
  }
  return optionsAllowed(first);
}

/** Runtime denial for offline tests. Call cleanup in afterEach/finally. */
export function installNetworkGuard(options: { allowLoopback?: boolean } = {}): () => void {
  const restores: (() => void)[] = [];
  const patch = (target: object, key: string, allowed: (args: unknown[]) => boolean) => {
    const descriptor = Object.getOwnPropertyDescriptor(target, key);
    const original = Reflect.get(target, key) as ((...args: unknown[]) => unknown) | undefined;
    Object.defineProperty(target, key, { configurable: true, writable: true, value: function(this: unknown, ...args: unknown[]) {
      if (!options.allowLoopback || !allowed(args) || !original) throw new Error('NETWORK_DENIED');
      return original.apply(this, args);
    } });
    restores.push(() => { if (descriptor) Object.defineProperty(target, key, descriptor); else Reflect.deleteProperty(target, key); });
  };
  const restore = () => { for (const undo of restores.splice(0).reverse()) undo(); };
  try {
    patch(globalThis, 'fetch', args => {
      const input = args[0];
      return requestAllowed([typeof Request !== 'undefined' && input instanceof Request ? input.url : input]);
    });
    patch(http, 'request', requestAllowed);
    patch(https, 'request', requestAllowed);
    patch(net, 'connect', socketAllowed);
    patch(net.Socket.prototype, 'connect', socketAllowed);
    patch(tls, 'connect', socketAllowed);
    patch(dns, 'lookup', args => loopback(args[0]));
    return restore;
  } catch (error) { restore(); throw error; }
}
