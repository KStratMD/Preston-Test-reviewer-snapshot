import { Worker } from 'node:worker_threads';
import { canonicalize } from '../engagement/canonical';
import { resolveWorkerLaunch } from '../runtime/workerLaunch';
import { checkLaunchHeapPolicy } from '../runtime/workerHeapPolicy';

export const INPUT_LIMIT = 1024 * 1024;
export const OUTPUT_LIMIT = 1024 * 1024;
const SHUTDOWN_LIMIT_MS = 10000;
export class ComputeError extends Error {
  constructor(message: string, readonly status: 408 | 409 | 413 | 422) { super(message); this.name = 'ComputeError'; }
}
type Slot = { worker: Worker; sessionId: string; exited: boolean; shutdown?: Promise<void>; cancel?: () => void };
type ReservationOwner = { sessionId: string; cancelled: boolean };
export interface ComputeReservation {
  run(operation: string, payload: unknown): Promise<unknown>;
  release(): void;
}

/** Reserve across batches, and keep the worker slot occupied until exit is observed. */
export class ComputeRunner {
  private current?: Slot;
  private held?: ReservationOwner;
  constructor(private readonly options: { entry?: string; deadlineMs?: number; startupMs?: number; shutdownMs?: number; outputLimit?: number } = {}) {}
  get busy(): boolean { return this.held !== undefined || this.current !== undefined; }

  /** Synchronously admit a request before the API records any session activity. */
  reserve(sessionId: string): ComputeReservation | 409 | 422 {
    if (this.busy) return 409;
    if (checkLaunchHeapPolicy() !== 'ok') return 422;
    const holder = { sessionId, cancelled: false };
    this.held = holder;
    return Object.freeze({
      run: async (operation: string, payload: unknown) => {
        if (this.held !== holder || holder.cancelled) throw new ComputeError('Workbench compute reservation is inactive', 422);
        return this.runWorker(sessionId, operation, payload);
      },
      release: () => {
        if (this.held === holder) this.held = undefined;
      },
    });
  }

  private shutdown(slot: Slot): Promise<void> {
    if (slot.exited) return Promise.resolve();
    if (slot.shutdown) return slot.shutdown;
    slot.cancel?.();
    slot.shutdown = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new ComputeError('Worker termination was not confirmed', 422)), this.options.shutdownMs ?? SHUTDOWN_LIMIT_MS);
      Promise.resolve().then(() => slot.worker.terminate()).then(() => {
        clearTimeout(timer);
        if (slot.exited) resolve(); else reject(new ComputeError('Worker termination was not confirmed', 422));
      }, () => { clearTimeout(timer); reject(new ComputeError('Worker termination failed', 422)); });
    });
    return slot.shutdown;
  }
  async terminateFor(sessionId: string): Promise<void> {
    if (this.held?.sessionId === sessionId) this.held.cancelled = true;
    const slot = this.current;
    if (slot?.sessionId === sessionId) await this.shutdown(slot);
  }
  async run(sessionId: string, operation: string, payload: unknown): Promise<unknown> {
    const reservation = this.reserve(sessionId);
    if (reservation === 409) throw new ComputeError('Workbench compute is busy', 409);
    if (reservation === 422) throw new ComputeError('Compute worker configuration unsupported', 422);
    try { return await reservation.run(operation, payload); }
    finally { reservation.release(); }
  }

  private async runWorker(sessionId: string, operation: string, payload: unknown): Promise<unknown> {
    if (this.current) throw new ComputeError('Workbench compute is busy', 409);
    // A launch-wide heap option would override the worker's resourceLimits: refuse before serializing or creating a worker.
    if (checkLaunchHeapPolicy() !== 'ok') throw new ComputeError('Compute worker configuration unsupported', 422);
    let raw: string;
    try {
      const pending: { value: unknown; depth: number }[] = [{ value: payload, depth: 0 }];
      let visited = 0;
      while (pending.length) {
        const item = pending.pop();
        if (!item) break;
        if (++visited > INPUT_LIMIT || item.depth > 32) throw new Error();
        if (item.value === null || typeof item.value !== 'object') continue;
        if ('toJSON' in item.value || Object.getOwnPropertySymbols(item.value).length) throw new Error();
        for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(item.value))) {
          if (Array.isArray(item.value) && key === 'length') continue;
          if (Array.isArray(item.value) && (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= item.value.length)) throw new Error();
          if (!descriptor.enumerable || !('value' in descriptor)) throw new Error();
          pending.push({ value: descriptor.value, depth: item.depth + 1 });
        }
      }
      raw = canonicalize(payload);
    } catch { throw new ComputeError('Compute input is not serializable', 422); }
    if (Buffer.byteLength(raw, 'utf8') > INPUT_LIMIT) throw new ComputeError('Compute input limit exceeded', 413);
    if (this.options.outputLimit !== undefined && (!Number.isFinite(this.options.outputLimit) || this.options.outputLimit < 0)) throw new ComputeError('Invalid compute output limit', 422);
    let worker: Worker;
    try {
      const launch = resolveWorkerLaunch(__filename);
      const entry = this.options.entry ?? launch.entry;
      worker = new Worker(entry, {
        execArgv: entry.endsWith('.ts') ? (launch.execArgv ?? []) : [],
        env: { ...launch.env, NODE_ENV: 'development', DISABLE_V8_COMPILE_CACHE: '1' },
        workerData: { operation, raw, outputLimit: this.options.outputLimit ?? OUTPUT_LIMIT }, stdout: true, stderr: true,
        resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
      });
    } catch { throw new ComputeError('Compute worker failed', 422); }
    const slot: Slot = { worker, sessionId, exited: false };
    this.current = slot;
    worker.stdout.resume(); worker.stderr.resume();
    worker.once('exit', () => { slot.exited = true; if (this.current === slot) this.current = undefined; });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise((resolve, reject) => {
        slot.cancel = () => reject(new ComputeError('Compute worker terminated', 422));
        let ready = false;
        timer = setTimeout(() => reject(new ComputeError('Worker startup deadline exceeded', 408)), this.options.startupMs ?? 15000);
        worker.on('message', (message: { ready?: boolean; ok?: boolean; result?: unknown; raw?: string; status?: number }) => {
          if (slot.shutdown) return;
          if (message.ready === true && !ready) {
            ready = true; clearTimeout(timer);
            timer = setTimeout(() => reject(new ComputeError('Compute deadline exceeded', 408)), this.options.deadlineMs ?? 5000);
          } else if (ready && message.ok === false) reject(new ComputeError('Compute check failed', message.status === 413 ? 413 : 422));
          else if (ready && message.ok === true) {
            let result: unknown;
            try {
              const rawResult = message.raw ?? JSON.stringify(message.result);
              if (Buffer.byteLength(rawResult, 'utf8') > (this.options.outputLimit ?? OUTPUT_LIMIT)) throw new Error();
              result = JSON.parse(rawResult);
            }
            catch { reject(new ComputeError('Compute output limit exceeded', 413)); return; }
            resolve(result);
          }
        });
        worker.once('error', () => reject(new ComputeError('Compute worker failed', 422)));
        worker.once('exit', () => reject(new ComputeError('Compute worker terminated', 422)));
      });
    } finally {
      if (timer) clearTimeout(timer);
      await this.shutdown(slot);
    }
  }
}
