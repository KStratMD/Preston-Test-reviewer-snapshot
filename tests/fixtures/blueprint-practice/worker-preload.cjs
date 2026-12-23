// Test-only NODE_OPTIONS preload for spawned practice servers (guided-practice C). Outside src and never imported by it:
// it intercepts ONLY practice assess/assess_all worker launches whose structured answers carry an explicit test
// sentinel reflection, and swaps in the blocking or crashing test worker. Every other launch is untouched.
const threads = require('node:worker_threads'); const path = require('node:path');
const SENTINELS = { 'practice-test-only-timeout': 'timeout', 'practice-test-only-crash': 'crash' };
if (threads.isMainThread) {
  const OriginalWorker = threads.Worker;
  threads.Worker = class extends OriginalWorker {
    constructor(filename, options) {
      const data = options && options.workerData; let mode;
      if (data && (data.operation === 'assess' || data.operation === 'assess_all')) {
        let body; try { body = JSON.parse(data.raw || '{}'); } catch { /* normal malformed-input handling */ }
        const answers = body && (data.operation === 'assess' ? [body.answers] : Object.values(body.answers || {}));
        for (const a of answers || []) if (a && Object.prototype.hasOwnProperty.call(SENTINELS, a.reflection)) mode = SENTINELS[a.reflection];
      }
      if (!mode) { super(filename, options); return; }
      super(path.resolve(__dirname, 'busy-worker.cjs'), { ...options, execArgv: [], workerData: { ...data, practiceTestMode: mode } });
    }
  };
}
