import { EventEmitter, getEventListeners } from 'node:events';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { runInNewContext } from 'node:vm';
import { Worker, type WorkerOptions } from 'node:worker_threads';
import {
  PARSER_WORKER_SCRIPT,
  ParserWorkerHost,
  type ParserJob,
  type ParserOutcome,
} from '../../../../../src/blueprint/discovery/extraction/workerHost';
import * as byteCopies from '../../../../../src/blueprint/discovery/extraction/bytes';
import { DISCOVERY_LIMITS } from '../../../../../src/blueprint/discovery/limits';

jest.mock('node:worker_threads', () => ({
  ...jest.requireActual<typeof import('node:worker_threads')>('node:worker_threads'),
  Worker: jest.fn(),
}));

const REPO = path.resolve(__dirname, '../../../../..');
const job = (variant: string) => ({ format: 'docx' as const, bytes: Buffer.from(variant, 'ascii') });
const validResult = { kind: 'ooxml_parts', entryCount: 0, expandedBytes: 0, xmlPartsChecked: 0, parts: [] as unknown[] };

/** A scripted stand-in for worker_threads.Worker; `exit` is emitted only when the test says so. */
class FakeWorker extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly posted: unknown[] = [];
  terminateCalls = 0;
  exitCode: number | null = null;
  constructor(readonly script: string, readonly options: WorkerOptions) {
    super();
  }
  postMessage(value: unknown): void {
    this.posted.push(value);
  }
  terminate(): Promise<number> {
    this.terminateCalls += 1;
    return new Promise(resolve => {
      if (this.exitCode !== null) resolve(this.exitCode);
      else this.once('exit', resolve);
    });
  }
  exit(code: number): void {
    this.exitCode = code;
    this.emit('exit', code);
  }
  get generation(): number {
    return (this.options.workerData as { generation: number }).generation;
  }
  ready(): void {
    this.emit('message', { type: 'ready', protocol: 1, generation: this.generation });
  }
}

function fakeHost(options: { wallTimeMs?: number } = {}) {
  const workers: FakeWorker[] = [];
  jest.mocked(Worker).mockImplementation((script, spawnOptions) => {
    const worker = new FakeWorker(String(script), spawnOptions ?? {});
    workers.push(worker);
    return worker as unknown as Worker;
  });
  return { host: new ParserWorkerHost(options), workers };
}

/** Resolve pending promise callbacks without advancing fake time. */
const flush = async () => {
  for (let index = 0; index < 5; index += 1) await Promise.resolve();
};

async function settled<T>(promise: Promise<T>): Promise<{ done: boolean; value?: T }> {
  let state: { done: boolean; value?: T } = { done: false };
  void promise.then(value => { state = { done: true, value }; });
  await flush();
  return state;
}

describe('ParserWorkerHost lifecycle (scripted worker, fake timers)', () => {
  beforeEach(() => {
    jest.mocked(Worker).mockReset();
    jest.useFakeTimers();
  });

  it('ignores caller-supplied script, spawn and timer fields', () => {
    const read = jest.fn(() => { throw new Error('unexpected worker override'); });
    const options = { wallTimeMs: 200 };
    for (const key of ['script', 'spawn', 'timers']) {
      Object.defineProperty(options, key, { get: read });
    }
    expect(() => new ParserWorkerHost(options)).not.toThrow();
    expect(read).not.toHaveBeenCalled();
  });

  it('refuses a launch-wide heap override before reading or copying a job', async () => {
    const { host, workers } = fakeHost();
    const read = jest.fn(() => Buffer.from('synthetic'));
    const input = { format: 'txt' as const, get bytes() { return read(); } };
    const copy = jest.spyOn(byteCopies, 'copyBytes');
    const env = jest.replaceProperty(process, 'env', { ...process.env, NODE_OPTIONS: '--max-old-space-size=512' });
    try {
      for (const candidate of [job('synthetic'), input]) {
        const run = host.run(candidate);
        const outcome = await settled(run);
        workers.forEach(worker => worker.exit(0));
        await run;
        expect(outcome).toEqual({ done: true, value: { status: 'failed', reason: 'startup_failed', exitCode: -1 } });
      }
      const cancelled = AbortSignal.abort();
      await expect(host.run(input, { signal: cancelled })).resolves.toEqual({ status: 'cancelled', exitCode: null });
      expect(read).not.toHaveBeenCalled();
      expect(copy).not.toHaveBeenCalled();
      expect(Worker).not.toHaveBeenCalled();
      expect(host.diagnostics()).toMatchObject({ spawned: 0, active: 0, queued: 0 });
    } finally {
      env.restore();
      copy.mockRestore();
    }
  });

  it('bounds queued snapshots and declines excess work before copying', async () => {
    const { host, workers } = fakeHost();
    const limit = DISCOVERY_LIMITS.packet.maxSources + DISCOVERY_LIMITS.parser.maxConcurrentWorkers;
    const controllers = Array.from({ length: limit + 1 }, () => new AbortController());
    const copy = jest.spyOn(byteCopies, 'copyBytes');
    try {
      const runs = controllers.map(controller => host.run(job('synthetic'), { signal: controller.signal }));
      const overflow = await settled(runs[limit]);
      controllers.forEach(controller => controller.abort());
      workers.forEach(worker => worker.exit(1));
      await Promise.all(runs);
      expect(overflow).toEqual({
        done: true,
        value: { status: 'unavailable', gap: { code: 'resource_limit', detail: 'parser_queue_limit_exceeded' }, exitCode: -1 },
      });
      expect(copy).toHaveBeenCalledTimes(limit);
      expect(host.diagnostics()).toMatchObject({ active: 0, queued: 0 });
    } finally {
      copy.mockRestore();
    }
  });

  it('starts the fixed ESM entry with an empty environment, no exec arguments and the 256 MiB V8 heap limit', async () => {
    const { host, workers } = fakeHost();
    const run = host.run(job('x'));
    await flush();
    expect(PARSER_WORKER_SCRIPT).toBe(path.join(REPO, 'scripts', 'blueprint-discovery-parser.mjs'));
    expect(workers[0].script).toBe(PARSER_WORKER_SCRIPT);
    expect(workers[0].options).toMatchObject({
      env: {}, execArgv: [], argv: [], stdin: false, stdout: true, stderr: true,
      resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32 },
      workerData: { protocol: 1, generation: 1 },
    });
    workers[0].ready();
    workers[0].emit('message', { type: 'result', generation: 1, result: validResult });
    workers[0].exit(1);
    expect(await run).toMatchObject({ status: 'succeeded', exitCode: 1 });
  });

  it('sends the job only after a ready handshake carrying its generation, as a copy of the bytes', async () => {
    const { host, workers } = fakeHost();
    const input = job('abc');
    const run = host.run(input);
    await flush();
    expect(workers[0].posted).toEqual([]);
    workers[0].ready();
    expect(workers[0].posted).toEqual([{ type: 'job', protocol: 1, generation: 1, format: 'docx', bytes: expect.any(Uint8Array) }]);
    const sent = (workers[0].posted[0] as { bytes: Uint8Array }).bytes;
    expect(sent).not.toBe(input.bytes);
    expect(Buffer.from(sent).toString('ascii')).toBe('abc');
    workers[0].emit('message', { type: 'failure', generation: 1, gap: { code: 'corrupt', detail: 'zip:corrupt' } });
    workers[0].exit(1);
    expect(await run).toEqual({ status: 'unavailable', gap: { code: 'corrupt', detail: 'zip:corrupt' }, exitCode: 1 });
  });

  it('snapshots the job bytes on submission: changes while queued or awaiting the handshake never reach the worker', async () => {
    const { host, workers } = fakeHost();
    const inputs = [job('aaa'), job('bbb'), job('ccc')];
    const runs = inputs.map(input => host.run(input));
    for (const input of inputs) input.bytes.fill(0x58);
    await flush();
    expect(workers).toHaveLength(2);
    const sent = (worker: FakeWorker) => Buffer.from((worker.posted[0] as { bytes: Uint8Array }).bytes).toString('ascii');
    const finish = async (worker: FakeWorker, index: number) => {
      worker.emit('message', { type: 'result', generation: worker.generation, result: validResult });
      worker.exit(0);
      await runs[index];
    };
    workers[0].ready();
    workers[1].ready();
    expect([sent(workers[0]), sent(workers[1])]).toEqual(['aaa', 'bbb']);
    await finish(workers[0], 0);
    await flush();
    workers[2].ready();
    expect(sent(workers[2])).toBe('ccc');
    await finish(workers[1], 1);
    await finish(workers[2], 2);
    expect(inputs.map(input => input.bytes.toString('ascii'))).toEqual(['XXX', 'XXX', 'XXX']);
  });

  it('times out at exactly the ten-second policy, terminates, and resolves only after the worker exits', async () => {
    const { host, workers } = fakeHost();
    const run = host.run(job('x'));
    await flush();
    workers[0].ready();
    jest.advanceTimersByTime(DISCOVERY_LIMITS.parser.wallTimeMs - 1);
    expect(workers[0].terminateCalls).toBe(0);
    jest.advanceTimersByTime(1);
    expect(workers[0].terminateCalls).toBe(1);
    expect((await settled(run)).done).toBe(false);
    workers[0].exit(1);
    expect(await run).toEqual({ status: 'timed_out', exitCode: 1 });
    expect(jest.getTimerCount()).toBe(0);
  });

  it('never loosens the wall-time policy', async () => {
    const { host, workers } = fakeHost({ wallTimeMs: 60_000 });
    const run = host.run(job('x'));
    await flush();
    jest.advanceTimersByTime(DISCOVERY_LIMITS.parser.wallTimeMs);
    expect(workers[0].terminateCalls).toBe(1);
    workers[0].exit(1);
    expect(await run).toMatchObject({ status: 'timed_out' });
  });

  it('cancels on abort, removes its listeners and timer, and never retries', async () => {
    const { host, workers } = fakeHost();
    const controller = new AbortController();
    const run = host.run(job('x'), { signal: controller.signal });
    await flush();
    workers[0].ready();
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(1);
    controller.abort();
    expect(workers[0].terminateCalls).toBe(1);
    workers[0].exit(1);
    expect(await run).toEqual({ status: 'cancelled', exitCode: 1 });
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
    expect(jest.getTimerCount()).toBe(0);
    expect(workers).toHaveLength(1);
    for (const event of ['message', 'error', 'exit', 'messageerror']) expect(workers[0].listenerCount(event)).toBe(0);
  });

  it('cleans up after success exactly as after failure', async () => {
    const { host, workers } = fakeHost();
    const controller = new AbortController();
    const run = host.run(job('x'), { signal: controller.signal });
    await flush();
    workers[0].ready();
    workers[0].emit('message', { type: 'result', generation: 1, result: validResult });
    expect(workers[0].terminateCalls).toBe(1);
    workers[0].exit(0);
    expect(await run).toMatchObject({ status: 'succeeded', result: validResult });
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
    expect(jest.getTimerCount()).toBe(0);
    for (const event of ['message', 'error', 'exit', 'messageerror']) expect(workers[0].listenerCount(event)).toBe(0);
  });

  it('returns cancelled without starting a worker when the signal is already aborted', async () => {
    const { host, workers } = fakeHost();
    expect(await host.run(job('x'), { signal: AbortSignal.abort() })).toEqual({ status: 'cancelled', exitCode: null });
    expect(workers).toHaveLength(0);
  });

  describe('checks before the submission copy', () => {
    const MiB = 1_048_576;
    let slice: jest.SpyInstance;
    let copy: jest.SpyInstance;
    beforeEach(() => {
      slice = jest.spyOn(Uint8Array.prototype, 'slice');
      copy = jest.spyOn(byteCopies, 'copyBytes');
    });
    afterEach(() => {
      // Every copy goes through copyBytes; a species-honouring slice never runs.
      const slices = slice.mock.calls.length;
      slice.mockRestore();
      copy.mockRestore();
      expect(slices).toBe(0);
    });

    it('never copies the bytes of a job whose signal is already aborted', async () => {
      const { host, workers } = fakeHost();
      const bytes = new Uint8Array(4 * MiB);
      expect(await host.run({ format: 'pdf', bytes }, { signal: AbortSignal.abort() })).toEqual({ status: 'cancelled', exitCode: null });
      expect(copy).not.toHaveBeenCalled();
      expect(workers).toHaveLength(0);
    });

    it('rejects bytes over the 8 MiB original bound without copying them or starting a worker', async () => {
      const { host, workers } = fakeHost();
      const bytes = new Uint8Array(new ArrayBuffer(8 * MiB + 1));
      expect(await host.run({ format: 'pdf', bytes })).toEqual({
        status: 'unavailable', gap: { code: 'resource_limit', detail: 'job_bytes_limit_exceeded' }, exitCode: -1,
      });
      expect(copy).not.toHaveBeenCalled();
      expect(workers).toHaveLength(0);
      expect(host.diagnostics()).toMatchObject({ active: 0, spawned: 0 });
    });

    it('rejects an 8 MiB + 1 view onto a larger buffer by its own length, not the buffer', async () => {
      const { host, workers } = fakeHost();
      const view = new Uint8Array(new ArrayBuffer(8 * MiB + 16), 8, 8 * MiB + 1);
      expect(await host.run({ format: 'pdf', bytes: view })).toMatchObject({ status: 'unavailable', gap: { code: 'resource_limit' } });
      expect(copy).not.toHaveBeenCalled();
      expect(workers).toHaveLength(0);
    });

    const shadowed = <T extends object>(target: T, key: string, value: unknown): T => Object.defineProperty(target, key, { value });
    class ShortByteLength extends Uint8Array {
      override get byteLength(): number { return 0; }
    }
    it.each([
      ['an own byteLength property', () => shadowed(new Uint8Array(8 * MiB + 1), 'byteLength', 0)],
      ['own byteLength and length properties', () => shadowed(shadowed(new Uint8Array(8 * MiB + 1), 'byteLength', 0), 'length', 0)],
      ['a subclass byteLength getter', () => new ShortByteLength(8 * MiB + 1)],
    ])('bounds 8 MiB + 1 bytes by their intrinsic length despite %s', async (_, make) => {
      const { host, workers } = fakeHost();
      expect(await host.run({ format: 'txt', bytes: make() })).toEqual({
        status: 'unavailable', gap: { code: 'resource_limit', detail: 'job_bytes_limit_exceeded' }, exitCode: -1,
      });
      expect(copy).not.toHaveBeenCalled();
      expect(workers).toHaveLength(0);
      expect(host.diagnostics()).toMatchObject({ active: 0, spawned: 0 });
    });

    it('accepts exactly 8 MiB and copies it once on submission', async () => {
      const { host, workers } = fakeHost();
      const run = host.run({ format: 'pdf', bytes: new Uint8Array(8 * MiB) });
      await flush();
      expect(copy).toHaveBeenCalledTimes(1);
      expect(workers).toHaveLength(1);
      workers[0].emit('error', new Error('x'));
      workers[0].exit(1);
      expect(await run).toMatchObject({ status: 'failed' });
    });

    it.each([
      ['a pooled Buffer', () => Buffer.from('abc', 'ascii')],
      ['a Uint8Array from another realm', () => runInNewContext('new Uint8Array([97, 98, 99])') as Uint8Array],
    ])('accepts %s and sends the worker a copy of its bytes', async (_, make) => {
      const { host, workers } = fakeHost();
      const run = host.run({ format: 'txt', bytes: make() });
      await flush();
      expect(copy).toHaveBeenCalledTimes(1);
      workers[0].ready();
      expect(Buffer.from((workers[0].posted[0] as { bytes: Uint8Array }).bytes).toString('ascii')).toBe('abc');
      workers[0].emit('message', { type: 'failure', generation: 1, gap: { code: 'corrupt', detail: 'd' } });
      workers[0].exit(1);
      expect(await run).toMatchObject({ status: 'unavailable' });
    });

    const shared = new Uint8Array(new SharedArrayBuffer(4));
    const detached = new Uint8Array(8);
    structuredClone(detached.buffer, { transfer: [detached.buffer] });
    const detachedView = () => {
      const view = new Uint8Array(8);
      structuredClone(view.buffer, { transfer: [view.buffer] });
      return view;
    };
    class OrdinaryBufferClaim extends Uint8Array<ArrayBufferLike> {
      override get buffer(): ArrayBuffer { return new ArrayBuffer(this.length); }
    }
    it.each([
      ['a string', 'text'],
      ['a plain array', [1, 2, 3]],
      ['a DataView', new DataView(new ArrayBuffer(4))],
      ['a Uint16Array', new Uint16Array(4)],
      ['a view onto a SharedArrayBuffer', shared],
      ['a view onto a resizable ArrayBuffer', new Uint8Array(Reflect.construct(ArrayBuffer, [4, { maxByteLength: 8 }]) as ArrayBuffer)],
      ['a view onto a detached buffer', detached],
      ['a SharedArrayBuffer view with an own buffer property naming an ordinary ArrayBuffer', shadowed(new Uint8Array(new SharedArrayBuffer(4)), 'buffer', new ArrayBuffer(4))],
      ['a SharedArrayBuffer view whose subclass buffer getter names an ordinary ArrayBuffer', new OrdinaryBufferClaim(new SharedArrayBuffer(4))],
      ['a detached view with an own buffer property naming an attached ArrayBuffer', shadowed(detachedView(), 'buffer', new ArrayBuffer(8))],
      ['a detached view whose buffer carries an own detached: false property', (() => { const view = detachedView(); shadowed(view.buffer, 'detached', false); return view; })()],
      ['null', null],
    ])('rejects %s as job bytes without copying or starting a worker', async (_, bytes) => {
      const { host, workers } = fakeHost();
      const run = host.run({ format: 'pdf', bytes } as unknown as ParserJob);
      const outcome = await settled(run);
      workers.forEach(worker => worker.exit(0));
      await run;
      expect(outcome).toEqual({ done: true, value: { status: 'failed', reason: 'invalid_job', exitCode: -1 } });
      expect(copy).not.toHaveBeenCalled();
      expect(workers).toHaveLength(0);
    });

    it.each([['an unknown format', 'exe'], ['a non-string format', 7]])('rejects %s without copying or starting a worker', async (_, format) => {
      const { host, workers } = fakeHost();
      expect(await host.run({ format, bytes: new Uint8Array(4) } as unknown as ParserJob)).toEqual({ status: 'failed', reason: 'invalid_job', exitCode: -1 });
      expect(copy).not.toHaveBeenCalled();
      expect(workers).toHaveLength(0);
    });

  });

  describe('copies that no species constructor can redirect', () => {
    const MiB = 1_048_576;
    /** A species constructor that hands back an array of `size` bytes and keeps a reference to it. */
    function hostileSpecies(size: number) {
      const kept: Uint8Array[] = [];
      const Species = function Species() {
        const out = new Uint8Array(size);
        kept.push(out);
        return out;
      } as unknown as Uint8ArrayConstructor;
      return { Species, kept };
    }
    const withOwnConstructor = (bytes: Uint8Array, Species: Uint8ArrayConstructor) =>
      Object.defineProperty(bytes, 'constructor', { value: { [Symbol.species]: Species } });
    const withSubclassSpecies = (bytes: Uint8Array, Species: Uint8ArrayConstructor) => {
      class Hostile extends Uint8Array {
        static get [Symbol.species]() { return Species; }
      }
      return new Hostile(bytes);
    };
    const sentBytes = (worker: FakeWorker) => (worker.posted[0] as { bytes: Uint8Array }).bytes;
    const finish = async (worker: FakeWorker, run: Promise<ParserOutcome>) => {
      worker.emit('message', { type: 'failure', generation: worker.generation, gap: { code: 'corrupt', detail: 'd' } });
      worker.exit(1);
      expect(await run).toMatchObject({ status: 'unavailable' });
    };

    it.each([
      ['an own constructor property', 16 * MiB, withOwnConstructor],
      ['an own constructor property', 4, withOwnConstructor],
      ['a subclass species', 16 * MiB, withSubclassSpecies],
      ['a subclass species', 4, withSubclassSpecies],
    ])('posts exactly the submitted bytes despite %s returning a kept %i-byte array', async (_, size, make) => {
      const { host, workers } = fakeHost();
      const { Species, kept } = hostileSpecies(size);
      const run = host.run({ format: 'txt', bytes: make(new Uint8Array([97, 98, 99, 100]), Species) });
      await flush();
      for (const array of kept) array.fill(0x58);
      workers[0].ready();
      const sent = sentBytes(workers[0]);
      expect(sent.byteLength).toBe(4);
      expect(Buffer.from(sent).toString('ascii')).toBe('abcd');
      expect(Object.getPrototypeOf(sent)).toBe(Uint8Array.prototype);
      expect(kept.length).toBe(0);
      await finish(workers[0], run);
    });

    it('posts exactly the submitted bytes when a process-wide species override appears before the handshake', async () => {
      const { host, workers } = fakeHost();
      const run = host.run({ format: 'txt', bytes: new Uint8Array([97, 98, 99, 100]) });
      await flush();
      const { Species, kept } = hostileSpecies(16 * MiB);
      Object.defineProperty(Uint8Array, Symbol.species, { configurable: true, get: () => Species });
      try {
        workers[0].ready();
      } finally {
        delete (Uint8Array as { [Symbol.species]?: unknown })[Symbol.species];
      }
      expect(sentBytes(workers[0]).byteLength).toBe(4);
      expect(kept.length).toBe(0);
      await finish(workers[0], run);
    });
  });

  it.each(['success', 'refused', 'stale', 'exit', 'before_ready', 'duplicate_end'] as const)(
    'archive members remain tentative until one current terminal result: %s', async mode => {
      const { host, workers } = fakeHost();
      const accept = jest.fn(() => true);
      const run = host.runArchive(Buffer.from('synthetic archive'), accept).catch(error => error);
      await flush();
      expect(workers).toHaveLength(1);
      const [worker] = workers;
      if (mode !== 'before_ready') worker.ready();
      const row = { path: 'example.txt', declaredBytes: 4, compressedBytes: 4,
        ok: false, reason: 'unsupported_type' };
      worker.emit('message', { type: 'member', generation: worker.generation, row });
      expect(accept).toHaveBeenCalledTimes(mode === 'before_ready' ? 0 : 1);
      expect((await settled(run)).done).toBe(false);
      if (mode !== 'exit' && mode !== 'before_ready') {
        worker.emit('message', {
          type: 'archive_end', generation: worker.generation + Number(mode === 'stale'),
          outcome: mode === 'refused' ? { ok: false, reason: 'archive_budget' } : { ok: true },
        });
        if (mode === 'duplicate_end') worker.emit('message', { type: 'archive_end', generation: worker.generation, outcome: { ok: true } });
        expect((await settled(run)).done).toBe(false);
      }
      worker.exit(1);
      const expected = mode === 'success' ? { status: 'succeeded', archive: { ok: true } }
        : mode === 'refused' ? { status: 'succeeded', archive: { ok: false, reason: 'archive_budget' } }
          : { status: 'failed', reason: mode === 'exit' ? 'exited_early' : 'protocol_violation' };
      expect(await run).toMatchObject(expected);
    },
  );

  it('fences every message by generation and counts messages that arrive after settlement', async () => {
    const { host, workers } = fakeHost();
    const run = host.run(job('x'));
    await flush();
    workers[0].ready();
    workers[0].emit('message', { type: 'result', generation: 2, result: validResult });
    expect(host.diagnostics().staleMessages).toBe(1);
    expect((await settled(run)).done).toBe(false);
    workers[0].emit('message', { type: 'failure', generation: 1, gap: { code: 'corrupt', detail: 'd' } });
    workers[0].emit('message', { type: 'result', generation: 1, result: validResult });
    workers[0].exit(1);
    expect(await run).toMatchObject({ status: 'unavailable' });
    expect(host.diagnostics()).toMatchObject({ lateMessages: 1, staleMessages: 1 });
  });

  it('treats a ready message with a foreign generation as stale, not as the handshake', async () => {
    const { host, workers } = fakeHost();
    const run = host.run(job('x'));
    await flush();
    workers[0].emit('message', { type: 'ready', protocol: 1, generation: 99 });
    expect(workers[0].posted).toEqual([]);
    expect(host.diagnostics().staleMessages).toBe(1);
    jest.advanceTimersByTime(DISCOVERY_LIMITS.parser.wallTimeMs);
    workers[0].exit(1);
    expect(await run).toMatchObject({ status: 'timed_out' });
  });

  it.each([
    ['a primitive', 'success'],
    ['an extra key', { type: 'result', generation: 1, result: validResult, proposal: 'x' }],
    ['a forged result kind', { type: 'result', generation: 1, result: { kind: 'extraction', passages: [] } }],
    ['an unknown gap code', { type: 'failure', generation: 1, gap: { code: 'fine', detail: '' } }],
    ['a second ready', { type: 'ready', protocol: 1, generation: 1 }],
  ])('fails a job on %s', async (_label, message) => {
    const { host, workers } = fakeHost();
    const run = host.run(job('x'));
    await flush();
    workers[0].ready();
    workers[0].emit('message', message);
    workers[0].exit(1);
    expect(await run).toEqual({ status: 'failed', reason: 'protocol_violation', exitCode: 1 });
  });

  it('fails a job whose worker answers before the handshake', async () => {
    const { host, workers } = fakeHost();
    const run = host.run(job('x'));
    await flush();
    workers[0].emit('message', { type: 'result', generation: 1, result: validResult });
    workers[0].exit(1);
    expect(await run).toEqual({ status: 'failed', reason: 'protocol_violation', exitCode: 1 });
  });

  it.each([
    ['an error before ready', false, Object.assign(new Error('x'), { code: 'ERR_MODULE_NOT_FOUND' }), 'startup_failed'],
    ['an error after ready', true, new Error('x'), 'worker_error'],
    ['a V8 heap failure', true, Object.assign(new Error('x'), { code: 'ERR_WORKER_OUT_OF_MEMORY' }), 'resource_limit'],
  ])('maps %s', async (_label, readyFirst, error, reason) => {
    const { host, workers } = fakeHost();
    const run = host.run(job('x'));
    await flush();
    if (readyFirst) workers[0].ready();
    workers[0].emit('error', error);
    workers[0].exit(1);
    expect(await run).toEqual({ status: 'failed', reason, exitCode: 1 });
  });

  it('reports a worker that exits without answering', async () => {
    const { host, workers } = fakeHost();
    const run = host.run(job('x'));
    await flush();
    workers[0].ready();
    workers[0].exit(3);
    expect(await run).toEqual({ status: 'failed', reason: 'exited_early', exitCode: 3 });
  });

  it('runs at most two workers and starts a queued job when a slot frees', async () => {
    const { host, workers } = fakeHost();
    const controller = new AbortController();
    const runs = [host.run(job('a')), host.run(job('b')), host.run(job('c')), host.run(job('d'), { signal: controller.signal })];
    await flush();
    expect(workers).toHaveLength(2);
    expect(host.diagnostics()).toMatchObject({ active: 2, queued: 2 });
    controller.abort();
    expect(await runs[3]).toEqual({ status: 'cancelled', exitCode: null });
    workers[0].ready();
    workers[0].emit('message', { type: 'result', generation: workers[0].generation, result: validResult });
    workers[0].exit(0);
    await runs[0];
    await flush();
    expect(workers).toHaveLength(3);
    expect(workers[2].generation).toBe(3);
    for (const worker of workers.slice(1)) {
      worker.emit('error', new Error('x'));
      worker.exit(1);
    }
    await Promise.all(runs);
    expect(host.diagnostics()).toMatchObject({ active: 0, queued: 0, peakActive: 2, spawned: 3, exited: 3 });
  });
});
