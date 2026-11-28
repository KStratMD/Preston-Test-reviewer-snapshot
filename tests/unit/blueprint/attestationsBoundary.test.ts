import { expectSubprocessStderr } from '../../helpers/expectSubprocessStderr';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

function runProbe(probe: string) {
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_OPTIONS: '', NODE_ENV: 'test', TS_NODE_PROJECT: path.resolve('tsconfig.dev.json') };
  delete env.DOTENV_CONFIG_QUIET; delete env.FORCE_COLOR; delete env.NO_COLOR;
  return spawnSync(process.execPath, ['-r', require.resolve('ts-node/register/transpile-only'), '-e', probe], {
    cwd: process.cwd(), encoding: 'utf8', timeout: 60000, env,
  });
}

it('practice server, validate and freshness load without githubReviews', () => {
  const result = runProbe(`
    require('./src/blueprint/practice/server.ts');
    require('./src/blueprint/validate.ts');
    require('./src/blueprint/freshness.ts');
    process.stdout.write(JSON.stringify(Object.keys(require.cache)));
  `);
  expect(result.status).toBe(0);
  expectSubprocessStderr(result.stderr);
  const cache: string[] = JSON.parse(result.stdout);
  expect(cache).toEqual(expect.arrayContaining([
    path.resolve('src/blueprint/practice/server.ts'), path.resolve('src/blueprint/validate.ts'), path.resolve('src/blueprint/freshness.ts'),
  ]));
  expect(cache.filter(file => /githubReviews\.ts$/.test(file))).toEqual([]);
}, 90000);

it('practice worker loads without githubReviews', async () => {
  jest.useRealTimers();
  const entry = path.resolve('src/blueprint/practice/worker.ts');
  const worker = new Worker(`
    const { parentPort, threadId } = require('node:worker_threads');
    require(${JSON.stringify(entry)});
    parentPort.postMessage({ tag: 'attestations_boundary_probe', threadId, cache: Object.keys(require.cache) });
  `, {
    eval: true, execArgv: ['-r', require.resolve('ts-node/register/transpile-only')],
    env: { TS_NODE_PROJECT: path.resolve('tsconfig.dev.json'), DOTENV_CONFIG_QUIET: 'true', NODE_ENV: 'development', DISABLE_V8_COMPILE_CACHE: '1' },
    workerData: { operation: 'probe_unknown', raw: '{}', scenarioDir: path.resolve('src/blueprint/practice/scenarios'), outputLimit: 1024, includeD2: true },
    stdout: true, stderr: true,
    resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
  });
  let stdout = ''; let stderr = '';
  worker.stdout.on('data', chunk => { stdout += chunk; }); worker.stderr.on('data', chunk => { stderr += chunk; });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await new Promise<{ ready: boolean; report: { threadId: number; cache: string[] }; outcome: unknown }>((resolve, reject) => {
      let ready = false; let report: { threadId: number; cache: string[] } | undefined; let outcome: unknown;
      timer = setTimeout(() => reject(new Error('worker probe startup timed out')), 15000);
      worker.on('message', message => {
        const m = message as { ready?: boolean; tag?: string; threadId: number; cache: string[]; ok?: boolean };
        if (m.ready === true) {
          ready = true; clearTimeout(timer); timer = setTimeout(() => reject(new Error('worker probe timed out')), 5000);
        } else if (m.tag === 'attestations_boundary_probe') report = m;
        else if (typeof m.ok === 'boolean') outcome = message;
        if (ready && report && outcome !== undefined) resolve({ ready, report, outcome });
      });
      worker.once('error', reject);
      worker.once('exit', code => reject(new Error(`worker probe exited before completing (${code})`)));
    });
    expect(result.ready).toBe(true);
    expect(result.report.threadId).toBeGreaterThan(0);
    expect(result.outcome).toEqual({ ok: false, code: 'failed' });
    expect({ stdout, stderr }).toEqual({ stdout: '', stderr: '' });
    expect(result.report.cache).toContain(entry);
    expect(result.report.cache.filter(file => /githubReviews\.ts$/.test(file))).toEqual([]);
  } finally {
    if (timer) clearTimeout(timer);
    await worker.terminate();
  }
}, 30000);

it('legacy maintainer simulation never touches the network or GitHub env', () => {
  const expected = {
    clean: 'fresh', author: 'not_executable', role: 'not_executable', 'old-review': 'not_executable',
    'two-approvers': 'fresh', withdrawn: 'verification_stale', 'stale-head': 'verification_stale',
    'stale-content': 'verification_stale', missing: 'blueprint_not_in_pull', removed: 'blueprint_not_in_pull',
    'renamed-out': 'blueprint_not_in_pull', unavailable: 'verification_unavailable', 'invalid-path': 'usage_error',
    fork: 'verification_stale', 'merged-content': 'verification_stale', 'merged-revocation': 'not_executable',
    'open-base-tip-revocation': 'fresh',
  };
  const result = runProbe(`
    const reads = []; let fetchCalls = 0;
    globalThis.fetch = () => { fetchCalls++; throw new Error('fetch'); };
    process.env = new Proxy(process.env, { get(t, k) {
      if (['GITHUB_API_URL', 'GITHUB_TOKEN', 'GH_TOKEN'].includes(String(k))) reads.push(k);
      return t[k];
    } });
    const { runLegacyEventOutcome } = require('./src/blueprint/practice/legacySimulation.ts');
    (async () => {
      const outcomes = {};
      for (const event of ${JSON.stringify(Object.keys(expected))}) outcomes[event] = await runLegacyEventOutcome(event);
      process.stdout.write(JSON.stringify({ outcomes, reads, fetchCalls }));
    })().catch(error => { process.stderr.write(String(error)); process.exitCode = 1; });
  `);
  expect(result.status).toBe(0);
  expectSubprocessStderr(result.stderr);
  const { outcomes, reads, fetchCalls } = JSON.parse(result.stdout);
  // GP-D slice S1: outcomes also carry the pre-event eligibility, and an invalid path reports its reason.
  const initiallyIneligible = ['author', 'role', 'old-review'];
  const reasonsFor = (event: string, freshness: string): string[] => {
    if (freshness === 'not_executable') return ['requires 1 distinct verified attestation(s), found 0'];
    if (event === 'invalid-path') return ['specPath must be under docs/blueprints/ and end in .json'];
    return [];
  };
  expect(outcomes).toEqual(Object.fromEntries(Object.entries(expected).map(([event, freshness]) => [event, {
    freshness, executable: freshness === 'fresh', initialEligibility: !initiallyIneligible.includes(event),
    reasons: reasonsFor(event, freshness),
  }])));
  expect(reads).toEqual([]);
  expect(fetchCalls).toBe(0);
}, 90000);
