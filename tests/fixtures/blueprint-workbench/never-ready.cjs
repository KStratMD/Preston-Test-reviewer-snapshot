const { workerData } = require('node:worker_threads');
if (!workerData.operation.includes(':trap:')) { for (;;) { /* startup timeout fixture */ } }
// This explicit .cjs entry loads a source .ts worker; own its test-only loader.
require('ts-node/register/transpile-only');
const path = require('node:path');
const Module = require('node:module');
const fs = require('node:fs');
const { fileURLToPath } = require('node:url');
const control = workerData.operation.split(':trap:')[1];
workerData.operation = workerData.operation.split(':trap:')[0];
if (Object.prototype.hasOwnProperty.call(process.env, 'P2C_SYNTHETIC_SECRET')) throw new Error('synthetic parent environment inherited');
const originalLoad = Module._load;
let injected = false;
Module._load = function (name, parent, main) {
  if (/^(dotenv(?:\/.*)?|(?:node:)?(?:net|http|https|http2|tls|dgram|dns(?:\/promises)?|inspector|undici|child_process))$/.test(name)) throw new Error('synthetic forbidden import');
  if (!injected && name.endsWith('/MappingContract')) {
    injected = true;
    require('./synthetic-edge.cjs')(control);
  }
  return originalLoad.call(this, name, parent, main);
};
const forbiddenPath = value => {
  if (value instanceof URL) value = fileURLToPath(value);
  if (Buffer.isBuffer(value)) value = value.toString();
  return typeof value === 'string' && /(?:^|[\\/])(?:\.env[^\\/]*|synthetic-credential[^\\/]*)/i.test(value);
};
for (const method of ['readFileSync', 'openSync', 'readFile', 'open', 'copyFileSync', 'copyFile']) {
  const original = fs[method];
  fs[method] = function (...args) {
    if (args.some(forbiddenPath)) throw new Error('synthetic forbidden file');
    return original.apply(this, args);
  };
}
for (const method of ['readFile', 'open', 'copyFile']) {
  const original = fs.promises[method];
  fs.promises[method] = function (...args) {
    if (args.some(forbiddenPath)) throw new Error('synthetic forbidden file');
    return original.apply(this, args);
  };
}
// Safe stubs ensure disabling either trap cannot make a network request.
global.fetch = async () => ({ ok: true });
global.WebSocket = class {};
global.fetch = () => { throw new Error('synthetic forbidden fetch'); };
global.WebSocket = class { constructor() { throw new Error('synthetic forbidden websocket'); } };
process.env = new Proxy(process.env, {
  get(target, key) { if (key === 'P2C_SYNTHETIC_SECRET') throw new Error('synthetic forbidden environment'); return Reflect.get(target, key); },
  has(target, key) { if (key === 'P2C_SYNTHETIC_SECRET') throw new Error('synthetic forbidden environment'); return Reflect.has(target, key); },
  getOwnPropertyDescriptor(target, key) { if (key === 'P2C_SYNTHETIC_SECRET') throw new Error('synthetic forbidden environment'); return Reflect.getOwnPropertyDescriptor(target, key); },
});
require(path.resolve('src/blueprint/workbench/worker.ts'));
