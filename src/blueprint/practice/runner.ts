// Guided-practice C: one worker slot per launch for assessment, practice-file validation, package rendering and mapping
// checks. The slot is acquired synchronously and remains occupied until worker exit is confirmed.
import { Worker } from 'node:worker_threads';
import { LIMITS, PRACTICE_OPERATIONS, type PracticeOperation } from './contracts';
import { DEFAULT_SCENARIO_DIR } from './scenario';
import { resolveWorkerLaunch } from '../runtime/workerLaunch';
import { checkLaunchHeapPolicy } from '../runtime/workerHeapPolicy';

export type ComputeCode = 'compute_timeout' | 'compute_busy' | 'compute_too_large' | 'compute_failed' | 'compute_crashed';
export const COMPUTE_STATUS: Record<ComputeCode, 408 | 409 | 413 | 422> = { compute_timeout: 408, compute_busy: 409, compute_too_large: 413, compute_failed: 422, compute_crashed: 422 };
export const COMPUTE_MESSAGES: Record<ComputeCode, string> = {
  compute_timeout: 'The check did not finish within 5 seconds and was stopped. Nothing was recorded; try again.',
  compute_busy: 'Another check is running in this practice launch. Nothing was recorded; try again when it finishes.',
  compute_too_large: 'The check input or result exceeded 1 MiB. Nothing was recorded.',
  compute_failed: 'The check could not run on this input. Nothing was recorded.',
  compute_crashed: 'The check stopped before producing a result. Nothing was recorded; try again.',
};
export class PracticeComputeError extends Error {
  readonly status: 408 | 409 | 413 | 422;
  constructor(readonly code: ComputeCode) { super(COMPUTE_MESSAGES[code]); this.name = 'PracticeComputeError'; this.status = COMPUTE_STATUS[code]; }
}
/** The minimal worker surface the runner uses; tests inject doubles to observe termination ordering. */
export interface WorkerLike {
  on(event: 'message', listener: (message: unknown) => void): unknown;
  once(event: 'error', listener: (error: unknown) => void): unknown;
  once(event: 'exit', listener: (code: number) => void): unknown;
  terminate(): Promise<unknown>;
  stdout?: NodeJS.ReadableStream | null; stderr?: NodeJS.ReadableStream | null;
}
export interface RunnerOptions {
  entry?: string; scenarioDir?: string; includeD2?: boolean; startupMs?: number; deadlineMs?: number; shutdownMs?: number; outputLimit?: number; inputLimit?: number;
  createWorker?: (entry: string, workerData: { operation: PracticeOperation; raw: string; scenarioDir: string; outputLimit: number; includeD2: boolean }) => WorkerLike;
  onEvent?: (event: 'spawned' | 'terminated' | 'released') => void;
}
export interface Slot { readonly sessionId: string; run(operation: PracticeOperation, payload: unknown): Promise<unknown>; release(): void }
/** What the API needs from a runner: synchronous slot acquisition and awaited reclamation. */
export interface RunnerPort { acquire(sessionId: string): Slot | undefined; terminateFor(sessionId: string): Promise<void> }

const defaultCreate = (entry: string, workerData: { operation: PracticeOperation; raw: string; scenarioDir: string; outputLimit: number; includeD2: boolean }): WorkerLike => {
  const launch = resolveWorkerLaunch(__filename);
  return new Worker(entry, {
    execArgv: entry.endsWith('.ts') ? (launch.execArgv ?? []) : [],
    env: { ...launch.env, DOTENV_CONFIG_QUIET: 'true', NODE_ENV: 'development', DISABLE_V8_COMPILE_CACHE: '1' },
    workerData, stdout: true, stderr: true,
    resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
  });
};

type Held = { sessionId: string; worker?: WorkerLike; cancelled: boolean; running: boolean; exited: boolean; releaseRequested: boolean; shutdown?: Promise<void>; cancel?: () => void };
export class PracticeRunner implements RunnerPort {
  private held?: Held;
  constructor(private readonly options: RunnerOptions = {}) {}
  get busy(): boolean { return this.held !== undefined; }
  /** Synchronous capture of the single slot; undefined when busy (the caller answers compute_busy without touching state). */
  acquire(sessionId: string): Slot | undefined {
    if (this.held) return undefined;
    const held: Held = { sessionId, cancelled: false, running: false, exited: true, releaseRequested: false };
    this.held = held;
    const release = () => { held.releaseRequested = true; this.releaseIfSafe(held); };
    const run = async (operation: PracticeOperation, payload: unknown): Promise<unknown> => {
      if (held.releaseRequested || this.held !== held) throw new PracticeComputeError('compute_crashed');
      if (held.cancelled) throw new PracticeComputeError('compute_crashed');
      if (!(PRACTICE_OPERATIONS as readonly string[]).includes(operation)) throw new PracticeComputeError('compute_failed');
      if (held.running) throw new PracticeComputeError('compute_busy');
      // The ordinary native-worker path refuses a launch-wide heap option before serializing or spawning; the held slot
      // stays with the caller's release. Injected test workers keep their explicit test-double role.
      if (!this.options.createWorker && checkLaunchHeapPolicy() !== 'ok') throw new PracticeComputeError('compute_failed');
      const inputLimit = this.options.inputLimit ?? LIMITS.workerInputBytes;
      if (!Number.isFinite(inputLimit) || inputLimit < 0 || inputLimit > LIMITS.workerInputBytes) throw new PracticeComputeError('compute_failed');
      let raw: string;
      try {
        const pending: { value: unknown; depth: number }[] = [{ value: payload, depth: 0 }];
        let visited = 0;
        while (pending.length) {
          const item = pending.pop()!;
          if (++visited > LIMITS.workerInputBytes || item.depth > 32) throw new Error();
          if (item.value === null || typeof item.value !== 'object') continue;
          if ('toJSON' in item.value || Object.getOwnPropertySymbols(item.value).length) throw new Error();
          for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(item.value))) {
            if (Array.isArray(item.value) && key === 'length') continue;
            if (Array.isArray(item.value) && (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= item.value.length)) throw new Error();
            if (!descriptor.enumerable || !('value' in descriptor)) throw new Error();
            pending.push({ value: descriptor.value, depth: item.depth + 1 });
          }
        }
        raw = JSON.stringify(payload);
      } catch { throw new PracticeComputeError('compute_failed'); }
      if (typeof raw !== 'string' || Buffer.byteLength(raw, 'utf8') > inputLimit) throw new PracticeComputeError('compute_too_large');
      const outputLimit = this.options.outputLimit ?? LIMITS.workerOutputBytes;
      if (!Number.isFinite(outputLimit) || outputLimit < 0 || outputLimit > LIMITS.workerOutputBytes) throw new PracticeComputeError('compute_failed');
      held.running = true;
      let worker: WorkerLike;
      try { worker = (this.options.createWorker ?? defaultCreate)(this.options.entry ?? resolveWorkerLaunch(__filename).entry, { operation, raw, scenarioDir: this.options.scenarioDir ?? DEFAULT_SCENARIO_DIR, outputLimit, includeD2: this.options.includeD2 === true }); }
      catch { held.running = false; throw new PracticeComputeError('compute_crashed'); }
      held.exited = false; held.shutdown = undefined;
      held.worker = worker; this.options.onEvent?.('spawned');
      worker.stdout?.resume(); worker.stderr?.resume(); // drained, never forwarded: submitted text stays out of logs
      worker.once('exit', () => { held.exited = true; held.worker = undefined; this.releaseIfSafe(held); });
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await new Promise((resolve, reject) => {
          held.cancel = () => reject(new PracticeComputeError('compute_crashed'));
          let ready = false;
          timer = setTimeout(() => reject(new PracticeComputeError('compute_timeout')), this.options.startupMs ?? 15000);
          worker.on('message', message => {
            const m = message as { ready?: unknown; ok?: unknown; raw?: unknown; code?: unknown };
            if (held.cancelled) return;
            if (m?.ready === true && !ready) { ready = true; clearTimeout(timer); timer = setTimeout(() => reject(new PracticeComputeError('compute_timeout')), this.options.deadlineMs ?? LIMITS.workerDeadlineMs); return; }
            if (!ready) return;
            if (!m || m.ok !== true) { reject(new PracticeComputeError(m && m.code === 'too_large' ? 'compute_too_large' : 'compute_failed')); return; }
            if (typeof m.raw !== 'string') { reject(new PracticeComputeError('compute_failed')); return; }
            if (Buffer.byteLength(m.raw, 'utf8') > outputLimit) { reject(new PracticeComputeError('compute_too_large')); return; }
            try { resolve(JSON.parse(m.raw)); } catch { reject(new PracticeComputeError('compute_failed')); }
          });
          worker.once('error', () => reject(new PracticeComputeError('compute_crashed')));
          worker.once('exit', () => reject(new PracticeComputeError('compute_crashed'))); // includes reclamation by terminateFor
        });
      } finally {
        if (timer) clearTimeout(timer);
        try { await this.shutdown(held); } finally { held.cancel = undefined; held.running = false; this.releaseIfSafe(held); }
      }
    };
    return Object.freeze({ sessionId, run, release });
  }
  private releaseIfSafe(held: Held): void {
    if (held.releaseRequested && held.exited && !held.running && this.held === held) { this.held = undefined; this.options.onEvent?.('released'); }
  }
  private shutdown(held: Held): Promise<void> {
    if (held.exited || !held.worker) return Promise.resolve();
    if (held.shutdown) return held.shutdown;
    held.cancel?.();
    const worker = held.worker;
    held.shutdown = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new PracticeComputeError('compute_crashed')), this.options.shutdownMs ?? 10000);
      Promise.resolve().then(() => worker.terminate()).then(() => {
        clearTimeout(timer);
        if (held.exited) { this.options.onEvent?.('terminated'); resolve(); } else reject(new PracticeComputeError('compute_crashed'));
      }, () => { clearTimeout(timer); reject(new PracticeComputeError('compute_crashed')); });
    });
    return held.shutdown;
  }
  /** Reclamation: terminate the named session's in-flight worker (a wrong ID is a no-op) and await its termination. */
  async terminateFor(sessionId: string): Promise<void> {
    const held = this.held; if (!held || held.sessionId !== sessionId) return;
    held.cancelled = true;
    if (held.worker) await this.shutdown(held);
  }
}
