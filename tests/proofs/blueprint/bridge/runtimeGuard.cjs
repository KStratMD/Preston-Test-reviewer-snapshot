'use strict';
// Standing Node preloads run before this module. Chain their current hooks;
// never unwrap loaders, obtain alternate process handles or export capabilities.
const Module = require('node:module');
const path = require('node:path');
const fs = require('node:fs');
const { protectedName, runtimeReadLocation } = require('./proofFs.cjs');
const repo = path.resolve(__dirname,'../../../..');
const counts = Object.create(null);
const denied = (name,category) => {
 counts[name] = (counts[name] || 0) + 1;
 const error = new Error('P5_RUNTIME_DENIED:' + name);
 if (name === 'protected_read' && category) {
  try { Object.defineProperty(error,'p5ReadCategory',{ value: category() }); } catch { /* still throw the original denial */ }
 }
 throw error;
};
const currentLoad = Module._load;
const blocked = new Map([
 ['http','network'],['https','network'],['http2','network'],['net','network'],['tls','network'],['dgram','network'],['dns','network'],
 ['child_process','child'],['dotenv','dotenv'],['worker_threads','worker'],['cluster','cluster'],['inspector','inspector'],
 ['undici','undici'],['vm','vm'],['module','module'],['fs','filesystem'],
]);
Module._load = function(request,parent,isMain) {
 const normalized = String(request).replace(/\\/g,'/');
 const builtin = normalized.replace(/^node:/,'').split('/')[0];
 if (blocked.has(builtin)) return denied(blocked.get(builtin));
 if (/^(?:inversify(?:\/|$)|@inversify(?:js)?\/|reflect-metadata(?:\/|$))/.test(normalized)) return denied('inversify');
 const candidate = normalized.startsWith('.') && parent?.filename
  ? path.resolve(path.dirname(parent.filename),normalized).replace(/\\/g,'/') : normalized;
 if (/(?:^|\/)services?(?:\/|$)/.test(candidate)) return denied('service');
 if (/(?:^|\/)connectors?(?:\/|$)/.test(candidate)) return denied('connector');
 if (/(?:^|\/)middleware(?:\/|$)/.test(candidate)) return denied('middleware');
 return currentLoad.call(this,request,parent,isMain);
};
globalThis.fetch = () => denied('fetch');
globalThis.WebSocket = function() { return denied('websocket'); };
process.dlopen = () => denied('dlopen');
process.binding = () => denied('binding');
process.getBuiltinModule = () => denied('builtin');
const currentRead = fs.readFileSync;
fs.readFileSync = function(file,...args) {
 if (String(file) === 'p5-proof-data-canary.dat') return denied('file_read');
 const inputPath = String(file);
 const { relative,withinRepo } = runtimeReadLocation(repo,inputPath);
 if (protectedName(withinRepo ? relative : String(file))) return denied('protected_read',() => ({
  location: withinRepo ? 'inside_repo' : 'outside_repo',
  input: typeof file === 'string' ? 'string' : Buffer.isBuffer(file) ? 'buffer' : file instanceof URL ? 'url' : typeof file === 'number' ? 'fd' : 'other',
  syntax: /^file:/i.test(inputPath) ? 'file_url' : inputPath.startsWith('\\\\?\\') ? 'windows_namespace' : 'plain',
 }));
 return currentRead.call(this,file,...args);
};
for (const name of ['writeFileSync','appendFileSync','mkdirSync','unlinkSync','renameSync']) fs[name] = () => denied('file_write');
// Only this synthetic property is a runtime control. Other inherited framework
// environment reads retain standing policy; static closure forbids product access.
const currentEnvironment = process.env;
process.env = new Proxy(currentEnvironment,{ get(target,key,receiver) {
 if (key === 'P5_PROOF_CANARY') return denied('environment');
 return Reflect.get(target,key,receiver);
} });
const controls = Object.freeze({
 network: () => require('node:https'), child: () => require('node:child_process'), dotenv: () => require('dotenv'),
 worker: () => require('node:worker_threads'), cluster: () => require('node:cluster'), inspector: () => require('node:inspector'),
 undici: () => require('undici'), vm: () => require('node:vm'), module: () => require('node:module'), filesystem: () => require('node:fs'),
 service: () => require('../../../../src/services/P5NeverExists'), connector: () => require('../../../../src/connectors/P5NeverExists'),
 inversify: () => require('inversify'), middleware: () => require('../../../../src/middleware/P5NeverExists'),
 fetch: () => globalThis.fetch('https://example.invalid'), websocket: () => new globalThis.WebSocket('wss://example.invalid'),
 dlopen: () => process.dlopen({},'p5-proof-not-a-library'), binding: () => process.binding('fs'), builtin: () => process.getBuiltinModule('node:fs'),
 file_read: () => fs.readFileSync('p5-proof-data-canary.dat'), file_write: () => fs.writeFileSync('p5-proof-write-canary.dat','synthetic'),
 environment: () => process.env.P5_PROOF_CANARY,
});
let rounds = 0;
function proveControls() {
 for (const [name,action] of Object.entries(controls)) {
  let caught = false;
  try { action(); } catch (error) { caught = error instanceof Error && error.message === 'P5_RUNTIME_DENIED:' + name; }
  if (!caught) throw new Error('P5_PROOF_ASSERTION_FAILED');
 }
 rounds++;
 if (Object.keys(counts).length !== Object.keys(controls).length || Object.values(counts).some(count => count !== rounds)) throw new Error('P5_PROOF_ASSERTION_FAILED');
 return Object.fromEntries(Object.keys(controls).map(name => [name,counts[name]]));
}
module.exports = Object.freeze({ proveControls });
