import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// The in-worker backstop, exercised on both real production entries. A child Node carries the heap option on its own
// command line (never in Worker.execArgv) and starts the entry directly with the production resourceLimits, so the
// parent-side refusal is bypassed and only the entry's own check stands between the payload and the work. A preload
// marks every JSON.parse of the submitted payload, which is how the entries read it, so the test can tell a refusal
// that came first from one that came after the payload was read.
const entries = [
  ['workbench', 'src/blueprint/workbench/worker.ts'],
  ['practice', 'src/blueprint/practice/worker.ts'],
] as const;
const preload = path.resolve('tests/fixtures/blueprint-heap/parse-marker-preload.cjs');

function startEntry(entry: string, heapArgs: string[]): { ready: boolean; error?: string; message?: unknown; parsed: boolean } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'heap-entry-'));
  const marker = path.join(dir, 'marker');
  try {
    const script = `
      const { Worker } = require('node:worker_threads');
      const worker = new Worker(${JSON.stringify(path.resolve(entry))}, {
        execArgv: ['-r', ${JSON.stringify(preload)}, '-r', require.resolve('ts-node/register/transpile-only')],
        env: { TS_NODE_PROJECT: ${JSON.stringify(path.resolve('tsconfig.dev.json'))}, NODE_ENV: 'development', DISABLE_V8_COMPILE_CACHE: '1', DOTENV_CONFIG_QUIET: 'true', BP_PARSE_MARKER: ${JSON.stringify(marker)} },
        workerData: { operation: 'test_mappings', raw: '{"mappings":[]}', outputLimit: 1024, scenarioDir: '.', includeD2: false },
        stdout: true, stderr: true,
        resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
      });
      worker.stdout.resume(); worker.stderr.resume();
      const result = { ready: false };
      worker.on('message', m => { if (m && m.ready === true) result.ready = true; else result.message = m; });
      worker.once('error', e => { result.error = e && e.message; });
      worker.once('exit', () => { process.stdout.write(JSON.stringify(result)); });
    `;
    const env = { ...process.env, TS_NODE_PROJECT: path.resolve('tsconfig.dev.json') }; delete env.NODE_OPTIONS;
    const child = spawnSync(process.execPath, [...heapArgs, '-e', script], { env, encoding: 'utf8', timeout: 60000 });
    expect(child.status).toBe(0);
    return { ...JSON.parse(child.stdout), parsed: fs.existsSync(marker) };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

describe.each(entries)('%s worker entry', (_name, entry) => {
  it('refuses an enlarged heap before announcing readiness or reading the payload', () => {
    expect(startEntry(entry, ['--max-old-space-size=512'])).toEqual({ ready: false, error: 'Worker heap budget unsupported', parsed: false });
  }, 65000);
  it('reads the payload after readiness under the ordinary budget (control for the marker)', () => {
    const result = startEntry(entry, []);
    expect(result.ready).toBe(true);
    expect(result.error).toBeUndefined();
    expect(result.parsed).toBe(true);
  }, 65000);
});
