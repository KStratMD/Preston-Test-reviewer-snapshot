import { Worker } from 'node:worker_threads';
import { ParserWorkerHost } from '../../../../../src/blueprint/discovery/extraction/workerHost';

jest.mock('node:worker_threads', () => ({
  ...jest.requireActual<typeof import('node:worker_threads')>('node:worker_threads'),
  Worker: jest.fn(),
}));

describe('parser worker admission', () => {
  it('refuses accessor and proxy job envelopes before reading either field or spawning a worker', async () => {
    const trap = jest.fn(() => { throw new Error('unexpected job field read'); });
    const plain = { format: 'txt', bytes: Buffer.from('synthetic') } as const;
    const accessor = Object.defineProperty({ ...plain }, 'format', { get: trap, enumerable: true });
    const proxy = new Proxy(plain, { get: trap, getOwnPropertyDescriptor: trap });
    const host = new ParserWorkerHost();

    for (const job of [accessor, proxy]) {
      await expect(host.run(job)).resolves.toEqual({ status: 'failed', reason: 'invalid_job', exitCode: -1 });
    }
    expect(trap).not.toHaveBeenCalled();
    expect(Worker).not.toHaveBeenCalled();
    expect(host.diagnostics().active).toBe(0);
  });
});
