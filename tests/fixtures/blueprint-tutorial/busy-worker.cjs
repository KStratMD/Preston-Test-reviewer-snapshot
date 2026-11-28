// Derived from 0a205b21f71f70335ce3ff061f81332cbb8796e7: announce
// readiness before blocking so the execution deadline is measured separately.
const { parentPort, workerData, resourceLimits } = require('node:worker_threads');
const data = JSON.parse(workerData.raw);
function run() {
  parentPort.postMessage({ ready: true });
  if (data.recover) parentPort.postMessage({ ok: true, result: { recovered: true } });
  else if (data.limits) parentPort.postMessage({ ok: true, result: { ...resourceLimits, heapSizeLimit: require('node:v8').getHeapStatistics().heap_size_limit } });
  else if (data.exhaust) { const blocks = []; for (;;) blocks.push(new Array(500000).fill(123)); }
  else for (;;) { /* synthetic CPU-bound work */ }
}
if (data.delay) setTimeout(run, data.delay); else run();
