// Minimal parent environment is supplied by the caller; the sentinel must not reach the worker.
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const originalEmit = Worker.prototype.emit;
let observedTrap = false;
Worker.prototype.emit = function (event, ...args) {
  if (event === 'error' && /^synthetic forbidden /.test(String(args[0]?.message))) observedTrap = true;
  return originalEmit.call(this, event, ...args);
};
process.env.P2C_SYNTHETIC_SECRET = 'SYNTHETIC-PRIVATE-SENTINEL';
require('ts-node/register/transpile-only');
const { ComputeRunner } = require(path.resolve('src/blueprint/workbench/compute.ts'));
const [operation, control, raw] = process.argv.slice(2);
const runner = new ComputeRunner({ entry: path.resolve('tests/fixtures/blueprint-workbench/never-ready.cjs') });
runner.run('synthetic', `${operation}:trap:${control}`, JSON.parse(raw)).then(
  result => process.stdout.write(JSON.stringify({ result })),
  error => process.stdout.write(JSON.stringify({ status: error.status, message: error.message, observedTrap })),
);
