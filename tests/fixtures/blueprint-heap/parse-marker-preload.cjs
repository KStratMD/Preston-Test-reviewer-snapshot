// Worker preload for tests/unit/blueprint/runtime/workerHeapEntry.test.ts. Records, in the file named by
// BP_PARSE_MARKER, every JSON.parse of the submitted payload (workerData.raw), so the test can show whether a worker
// entry read its input before refusing. The entries read the payload only through JSON.parse.
const fs = require('node:fs');
const { workerData } = require('node:worker_threads');
const marker = process.env.BP_PARSE_MARKER;
const parse = JSON.parse;
JSON.parse = function markedParse(text, ...rest) {
  if (marker && workerData && text === workerData.raw) fs.appendFileSync(marker, 'payload parsed\n');
  return parse.call(this, text, ...rest);
};
