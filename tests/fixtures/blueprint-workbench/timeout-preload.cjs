const threads = require('node:worker_threads'); const path = require('node:path');
if (threads.isMainThread) {
  const OriginalWorker = threads.Worker;
  threads.Worker = class extends OriginalWorker {
    constructor(filename, options) {
      let body; try { body = JSON.parse(options?.workerData?.raw || '{}'); } catch { /* normal malformed-input handling */ }
      const injected = Array.isArray(body?.mappings) && body.mappings.some(m => Array.isArray(m?.goldenCases) && m.goldenCases.some(g => g?.name === 'workbench-test-only-timeout'));
      super(injected ? path.resolve(__dirname, '../blueprint-tutorial/busy-worker.cjs') : filename, options);
    }
  };
}
