// Test-only practice worker double (never shipped or imported by src): blocks until terminated, throws an uncaught
// error, or answers a recovery probe. The mode comes from workerData set by the test preload or a runner test.
const { parentPort, workerData } = require('node:worker_threads');
const mode = workerData && workerData.practiceTestMode;
let body = {}; try { body = JSON.parse((workerData && workerData.raw) || '{}'); } catch { /* ignored */ }
if (mode === 'crash') throw new Error('practice test-only crash');
parentPort.postMessage({ ready: true });
if (body && body.recover) parentPort.postMessage({ ok: true, raw: JSON.stringify({ recovered: true }) });
else for (;;) { /* Deliberately blocks until the parent terminates this test-only worker. */ }
