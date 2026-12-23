import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { assertWorkerHeapBudget, checkLaunchHeapPolicy, findHeapOverride, WORKER_HEAP_BUDGET_BYTES } from '../../../../src/blueprint/runtime/workerHeapPolicy';
import { ComputeRunner } from '../../../../src/blueprint/workbench/compute';
import { PracticeRunner, PracticeComputeError } from '../../../../src/blueprint/practice/runner';

type Case = { execArgv: string[]; nodeOptions?: string };
const cases = require('../../../fixtures/blueprint-heap/heap-option-cases.json') as { override: Case[]; none: Case[]; refused: Case[] };

jest.mock('node:worker_threads',() => ({ ...jest.requireActual('node:worker_threads'), Worker: jest.fn() }));
const MockWorker = Worker as jest.MockedClass<typeof Worker>;

beforeEach(() => {
  MockWorker.mockReset();
  MockWorker.mockImplementation(() => {
    const worker = Object.assign(new EventEmitter(), {
      stdout: { resume: jest.fn() }, stderr: { resume: jest.fn() },
      terminate: async () => { worker.emit('exit', 0); return 0; },
    });
    queueMicrotask(() => { worker.emit('message', { ready: true }); worker.emit('message', { ok: true, raw: '{"completed":true}' }); });
    return worker as unknown as Worker;
  });
});

/** Runs `body` with NODE_OPTIONS temporarily set in this test process only, restoring the exact prior state. */
async function withNodeOptions<T>(value: string, body: () => Promise<T> | T): Promise<T> {
  const had = Object.prototype.hasOwnProperty.call(process.env, 'NODE_OPTIONS'), prior = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = value;
  try { return await body(); } finally { if (had) process.env.NODE_OPTIONS = prior; else delete process.env.NODE_OPTIONS; }
}

describe('findHeapOverride', () => {
  // One case table, shared with the CI orchestrator's copy of the parser. Its 'override' spellings were observed applied
  // by real Node (22.23.1 Windows, 24.22.3 Linux) on 2026-11-17; 'refused' forms are ones Node will not apply cleanly.
  it.each(cases.override)('refuses the applied spelling %j', c => {
    expect(findHeapOverride(c.execArgv, c.nodeOptions)).toBe('override');
  });
  it.each(cases.none)('accepts the ordinary launch %j', c => {
    expect(findHeapOverride(c.execArgv, c.nodeOptions)).toBe('none');
  });
  it.each(cases.refused)('refuses the malformed or separated form %j', c => {
    expect(findHeapOverride(c.execArgv, c.nodeOptions)).not.toBe('none');
  });
  it('leaves case-mismatched names to Node, which rejects them at startup', () => {
    expect(findHeapOverride([], '--MAX-OLD-SPACE-SIZE=512')).toBe('none');
  });
  it('does not mutate its inputs or echo them', () => {
    const execArgv = Object.freeze(['--max-old-space-size=4321']);
    const result = findHeapOverride(execArgv, '--max-semi-space-size=9876');
    expect(execArgv).toEqual(['--max-old-space-size=4321']);
    expect(JSON.stringify(result)).not.toMatch(/4321|9876/);
  });
});

it.each([NaN, Infinity, -Infinity, 0, -1, 1.5])('rejects an invalid worker heap budget %s', budgetBytes => {
  expect(() => assertWorkerHeapBudget(budgetBytes)).toThrow('Worker heap budget unsupported');
});

describe('checkLaunchHeapPolicy', () => {
  it('reads the live NODE_OPTIONS without changing it', async () => {
    expect(checkLaunchHeapPolicy()).toBe('ok');
    await withNodeOptions('--max-old-space-size=512', () => {
      expect(checkLaunchHeapPolicy()).toBe('refused');
      expect(process.env.NODE_OPTIONS).toBe('--max-old-space-size=512');
    });
    expect(checkLaunchHeapPolicy()).toBe('ok');
  });
  it('agrees with what real Node applies for each applied spelling', () => {
    const probe = "const{Worker}=require('node:worker_threads');new Worker(\"require('node:worker_threads').parentPort.postMessage(require('node:v8').getHeapStatistics().heap_size_limit)\",{eval:true,resourceLimits:{maxOldGenerationSizeMb:128,maxYoungGenerationSizeMb:32,stackSizeMb:4}}).once('message',n=>{console.log(n);process.exit(0)})";
    const cases: { argv: string[]; env?: string }[] = [
      { argv: [] }, { argv: ['--max-old-space-size=512'] }, { argv: ['-max-old-space-size=512'] }, { argv: ['--max-heap-size=1024'] },
      { argv: [], env: '--max_old_space_size=512' }, { argv: [], env: '--max-semi-space-size=64' }, { argv: [], env: '"--max-old-space-size=512"' },
    ];
    for (const c of cases) {
      const env = { ...process.env }; delete env.NODE_OPTIONS; if (c.env) env.NODE_OPTIONS = c.env;
      const child = spawnSync(process.execPath, [...c.argv, '-e', probe], { env, encoding: 'utf8' });
      expect(child.status).toBe(0);
      const applied = Number(child.stdout.trim()) > WORKER_HEAP_BUDGET_BYTES;
      expect([c, findHeapOverride(c.argv, c.env) === 'override']).toEqual([c, applied]);
    }
  });
});

describe('runner refusal', () => {
  const override = '--max-old-space-size=512';
  it('ComputeRunner refuses with 422 before creating a worker or taking the slot', async () => {
    const runner = new ComputeRunner();
    await withNodeOptions(override, async () => {
      await expect(runner.run('s', 'test_mappings', { mappings: [] })).rejects.toMatchObject({ status: 422, message: 'Compute worker configuration unsupported' });
    });
    expect(MockWorker).not.toHaveBeenCalled();
    expect(runner.busy).toBe(false);
    await expect(runner.run('s', 'test_mappings', { mappings: [] })).resolves.toEqual({ completed: true });
  });
  it('ComputeRunner still answers 409 first while busy', async () => {
    let release!: () => void;
    MockWorker.mockImplementationOnce(() => {
      const worker = Object.assign(new EventEmitter(), { stdout: { resume: jest.fn() }, stderr: { resume: jest.fn() }, terminate: async () => { worker.emit('exit', 0); return 0; } });
      release = () => { worker.emit('message', { ready: true }); worker.emit('message', { ok: true, raw: '{}' }); };
      return worker as unknown as Worker;
    });
    const runner = new ComputeRunner();
    const first = runner.run('a', 'test_mappings', {});
    await withNodeOptions(override, async () => {
      await expect(runner.run('b', 'test_mappings', {})).rejects.toMatchObject({ status: 409 });
    });
    release(); await first;
  });
  it('PracticeRunner refuses with compute_failed, spawns nothing and keeps the slot until release', async () => {
    const events: string[] = [];
    const runner = new PracticeRunner({ entry: path.resolve('unused-entry.js'), onEvent: e => events.push(e) });
    const slot = runner.acquire('s')!;
    await withNodeOptions(override, async () => {
      const error = await slot.run('assess', {}).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(PracticeComputeError);
      expect(error).toMatchObject({ code: 'compute_failed', status: 422 });
    });
    expect(MockWorker).not.toHaveBeenCalled();
    expect(events).toEqual([]);
    expect(runner.busy).toBe(true);
    slot.release();
    expect(runner.busy).toBe(false);
    expect(events).toEqual(['released']);
    const next = runner.acquire('s')!;
    await expect(next.run('assess', {})).resolves.toEqual({ completed: true });
    next.release();
  });
  it('PracticeRunner leaves injected test workers to their own role', async () => {
    const createWorker = jest.fn(() => {
      const worker = Object.assign(new EventEmitter(), { terminate: async () => { worker.emit('exit', 0); return 0; } });
      queueMicrotask(() => { worker.emit('message', { ready: true }); worker.emit('message', { ok: true, raw: '1' }); });
      return worker;
    });
    const runner = new PracticeRunner({ createWorker });
    const slot = runner.acquire('s')!;
    await withNodeOptions(override, async () => { await expect(slot.run('assess', {})).resolves.toBe(1); });
    expect(createWorker).toHaveBeenCalledTimes(1);
    slot.release();
  });
});
