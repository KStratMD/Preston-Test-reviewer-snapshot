import { EventEmitter } from 'node:events';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { resolveWorkerLaunch } from '../../../../src/blueprint/runtime/workerLaunch';
import * as workerLaunchModule from '../../../../src/blueprint/runtime/workerLaunch';
import { ComputeRunner } from '../../../../src/blueprint/workbench/compute';
import { PracticeRunner } from '../../../../src/blueprint/practice/runner';

jest.mock('node:worker_threads');

const MockWorker = Worker as jest.MockedClass<typeof Worker>;

beforeEach(() => {
  MockWorker.mockReset();
  MockWorker.mockImplementation(() => {
    const worker = Object.assign(new EventEmitter(), {
      stdout: { resume: jest.fn() }, stderr: { resume: jest.fn() },
      terminate: async () => { worker.emit('exit', 0); return 0; },
    });
    queueMicrotask(() => {
      worker.emit('message', { ready: true });
      worker.emit('message', { ok: true, raw: '{"completed":true}' });
    });
    return worker as unknown as Worker;
  });
});

it('resolves the ts entry with ts-node for a .ts caller', () => {
  const result = resolveWorkerLaunch('/x/blueprint/workbench/compute.ts', () => '/r/tn.js');
  expect(result).toEqual({
    entry: path.join('/x/blueprint/workbench', 'worker.ts'),
    execArgv: ['-r', '/r/tn.js'],
    env: { TS_NODE_PROJECT: path.resolve('/x/blueprint/workbench', '../../../tsconfig.dev.json') },
  });
  expect(Object.isFrozen(result)).toBe(true);
});

it('resolves the js entry without ts-node for a .js caller', () => {
  const result = resolveWorkerLaunch('/i/lib/blueprint/practice/runner.js', () => { throw new Error('ts-node is unavailable'); });
  expect(result).toEqual({ entry: path.join('/i/lib/blueprint/practice', 'worker.js'), env: {} });
  expect('execArgv' in result).toBe(false);
  expect(Object.isFrozen(result)).toBe(true);
});

it('rejects other extensions', () => {
  expect(() => resolveWorkerLaunch('/x/a.mjs')).toThrow(new Error('Unsupported worker caller: .mjs'));
});

describe.each(['compute', 'runner'] as const)('%s worker launch options', caller => {
  async function run(entry?: string): Promise<void> {
    if (caller === 'compute') {
      await expect(new ComputeRunner({ entry }).run('session', 'test_mappings', {})).resolves.toEqual({ completed: true });
    } else {
      const slot = new PracticeRunner({ entry }).acquire('session');
      expect(slot).toBeDefined();
      if (!slot) throw new Error('Expected an available worker slot');
      try { await expect(slot.run('assess', {})).resolves.toEqual({ completed: true }); }
      finally { slot.release(); }
    }
  }

  it('keeps its other worker options', async () => {
    await run();
    expect(MockWorker).toHaveBeenCalledTimes(1);
    const [entry, options] = MockWorker.mock.calls[0];
    expect(entry).toBe(path.resolve('src/blueprint', caller === 'compute' ? 'workbench' : 'practice', 'worker.ts'));
    expect(options?.execArgv).toEqual(['-r', require.resolve('ts-node/register/transpile-only')]);
    expect(options?.env).toEqual({
      TS_NODE_PROJECT: path.resolve('tsconfig.dev.json'),
      NODE_ENV: 'development', DISABLE_V8_COMPILE_CACHE: '1',
      ...(caller === 'runner' ? { DOTENV_CONFIG_QUIET: 'true' } : {}),
    });
    expect(options?.resourceLimits).toEqual({ maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 });
    expect(options?.stdout).toBe(true);
    expect(options?.stderr).toBe(true);
    expect(options?.workerData).toMatchObject({ operation: caller === 'compute' ? 'test_mappings' : 'assess', raw: '{}', outputLimit: 1024 * 1024 });
  });

  it('does not inherit parent execArgv for a TypeScript entry from a compiled caller', async () => {
    const resolver = jest.spyOn(workerLaunchModule, 'resolveWorkerLaunch').mockReturnValue({ entry: '/compiled/worker.js', env: {} });
    try {
      await run(path.resolve('custom', 'worker.ts'));
      expect(MockWorker.mock.calls[0][1]?.execArgv).toEqual([]);
    } finally {
      resolver.mockRestore();
    }
  });

  it.each(['js', 'cjs', 'ts'])('uses an explicit .%s entry with the matching preload', async extension => {
    const entry = path.resolve('custom', `worker.${extension}`);
    await run(entry);
    expect(MockWorker.mock.calls[0][0]).toBe(entry);
    expect(MockWorker.mock.calls[0][1]?.execArgv).toEqual(extension === 'ts' ? ['-r', require.resolve('ts-node/register/transpile-only')] : []);
  });
});
