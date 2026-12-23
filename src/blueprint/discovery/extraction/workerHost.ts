import path from 'node:path';
import { types } from 'node:util';
import { Worker } from 'node:worker_threads';
import { z } from 'zod';
import { checkLaunchHeapPolicy } from '../../runtime/workerHeapPolicy';
import { ExtractionSchema, GapCodeSchema, SourceFormatSchema, type GapCode, type SourceFormat } from '../contracts';
import { DISCOVERY_LIMITS } from '../limits';
import { copyBytes, intrinsicByteLength, isFixedUint8Array } from './bytes';
import type { ArchiveOutcome, MemberOutcome } from './liveArchive';
import { checkEntryName, MAX_ENTRY_NAME_CHARS } from './zipBounds';

/**
 * Parent side of the parser worker boundary (specification sections 3 and 5).
 *
 * - One fresh worker per file, started from one fixed ESM entry. A job carries
 *   bytes and a format only; no job field can name a script or module. A job
 *   that is already cancelled, names no admitted format, lacks a fixed
 *   Uint8Array view, or exceeds the 8 MiB original bound is refused
 *   before anything is copied. Otherwise the bytes are copied when the job is
 *   submitted, so the worker parses them as they were then, however long the
 *   job waits for a slot or a handshake. Neither that copy nor the one posted
 *   to the worker consults a species constructor, so the worker never gets
 *   more bytes than were checked, or bytes the caller still holds.
 * - The worker gets an empty environment, no exec arguments and a 256 MiB V8
 *   old-generation limit. That is a heap limit, not an OS memory quota, and a
 *   worker thread is a resource/lifecycle boundary, not a security sandbox.
 * - A ten-second parent timer runs from spawn. Timeout and cancellation call
 *   worker.terminate() and the job resolves only after the worker has
 *   actually exited; a settled promise is never mistaken for termination.
 * - Every message is parsed into a fresh local DTO and fenced by the job's
 *   generation token. The first terminal message wins; anything after it is
 *   counted and dropped, never delivered. There is no retry.
 * - At most two workers run at once; further jobs wait in FIFO order.
 * - Listeners and timers are removed on every path: success, failure,
 *   timeout, cancellation and exit.
 */
export const PARSER_WORKER_SCRIPT = path.resolve(__dirname, '../../../../scripts/blueprint-discovery-parser.mjs');
export const PARSER_PROTOCOL_VERSION = 1 as const;

const L = DISCOVERY_LIMITS;
const int = (min: number, max: number) => z.number().int().min(min).max(max);
const generationSchema = int(1, Number.MAX_SAFE_INTEGER);

const OoxmlPartSchema = z.strictObject({
  name: z.string().min(1).max(MAX_ENTRY_NAME_CHARS),
  expandedBytes: int(0, L.zip.maxEntryExpandedBytes),
  kept: z.boolean(),
});

/**
 * Worker results admitted by this host: an extraction from a format adapter
 * (TXT, MD, CSV, PDF and DOCX so far), parsed into a fresh local DTO through the strict
 * extraction schema, or, for OOXML formats whose adapters arrive later, the
 * OOXML admission summary (bounded ZIP plus XML preflight of every retained
 * part).
 */
export const WorkerResultSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('ooxml_parts'),
    entryCount: int(0, L.zip.maxEntries),
    expandedBytes: int(0, L.zip.maxArchiveExpandedBytes),
    xmlPartsChecked: int(0, L.zip.maxEntries),
    parts: z.array(z.unknown()).max(L.zip.maxEntries).pipe(z.array(OoxmlPartSchema)),
  }),
  z.strictObject({ kind: z.literal('extraction'), extraction: ExtractionSchema }),
]);
export type WorkerResult = z.infer<typeof WorkerResultSchema>;

const WorkerGapSchema = z.strictObject({ code: GapCodeSchema, detail: z.string().max(L.structural.maxGapDetailChars) });

const MaxSourceBytes = L.packet.maxOriginalBytesPerSource;
const LiveActionSchema = z.enum(['live_xml', 'live_ooxml']);
const MemberMetadata = {
  path: z.string().min(1).max(MAX_ENTRY_NAME_CHARS),
  declaredBytes: int(0, MaxSourceBytes),
  compressedBytes: int(0, L.zip.maxArchiveExpandedBytes),
};
const ArchiveMemberSchema = z.discriminatedUnion('ok', [
  z.strictObject({
    ...MemberMetadata, ok: z.literal(true), format: SourceFormatSchema,
    bytes: z.custom<Uint8Array>(isFixedUint8Array),
    sha256: z.string().regex(/^[a-f0-9]{64}$/), extraction: ExtractionSchema.optional(),
  }),
  z.strictObject({
    ...MemberMetadata, ok: z.literal(false),
    reason: z.enum(['encrypted', 'symlink', 'nested_archive', 'unsupported_type', 'invalid_source', 'directory']),
  }),
]);
const ArchiveOutcomeSchema = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true) }),
  z.strictObject({ ok: z.literal(false), reason: z.enum(['archive_budget', 'unsafe_name', 'duplicate_name', 'corrupt']) }),
]);

const WorkerMessageSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('ready'), protocol: z.literal(PARSER_PROTOCOL_VERSION), generation: generationSchema }),
  z.strictObject({ type: z.literal('result'), generation: generationSchema, result: WorkerResultSchema }),
  z.strictObject({ type: z.literal('failure'), generation: generationSchema, gap: WorkerGapSchema }),
  z.strictObject({ type: z.literal('member'), generation: generationSchema, row: ArchiveMemberSchema }),
  z.strictObject({ type: z.literal('archive_end'), generation: generationSchema, outcome: ArchiveOutcomeSchema }),
]);

export interface ParserJob {
  format: SourceFormat;
  bytes: Uint8Array;
  action?: z.infer<typeof LiveActionSchema>;
}

export type ParserFailureReason = 'invalid_job' | 'startup_failed' | 'worker_error' | 'resource_limit' | 'protocol_violation' | 'exited_early';

export type ParserOutcome =
  | { status: 'succeeded'; result: WorkerResult; exitCode: number }
  | { status: 'unavailable'; gap: { code: GapCode; detail: string }; exitCode: number }
  | { status: 'failed'; reason: ParserFailureReason; exitCode: number }
  | { status: 'timed_out'; exitCode: number }
  | { status: 'cancelled'; exitCode: number | null };

export type ArchiveWorkerOutcome =
  | { status: 'succeeded'; archive: ArchiveOutcome; exitCode: number }
  | Exclude<ParserOutcome, { status: 'succeeded' }>;

type ArchiveJob = { action: 'live_archive'; bytes: Uint8Array; accept(row: MemberOutcome): boolean };
type WorkerJob = ParserJob | ArchiveJob;
type WorkerOutcome = ParserOutcome | ArchiveWorkerOutcome;
type Settlement = WorkerOutcome extends infer O ? (O extends WorkerOutcome ? Omit<O, 'exitCode'> : never) : never;

export interface ParserWorkerHostOptions {
  /** May only tighten the ten-second policy. */
  wallTimeMs?: number;
  /** May only tighten the 256 MiB V8 heap policy. */
  maxOldGenerationSizeMb?: number;
}

export interface ParserHostDiagnostics {
  active: number;
  queued: number;
  peakActive: number;
  spawned: number;
  exited: number;
  lateMessages: number;
  staleMessages: number;
}

export class ParserWorkerHost {
  private readonly wallTimeMs: number;
  private readonly heapMb: number;
  private generation = 0;
  private readonly waiting: (() => void)[] = [];
  private readonly stats: ParserHostDiagnostics = { active: 0, queued: 0, peakActive: 0, spawned: 0, exited: 0, lateMessages: 0, staleMessages: 0 };

  constructor(options: ParserWorkerHostOptions = {}) {
    const tighten = (value: number | undefined, limit: number) => {
      if (value === undefined) return limit;
      if (!Number.isInteger(value) || value <= 0) throw new TypeError('parser limits must be positive integers');
      return Math.min(value, limit);
    };
    this.wallTimeMs = tighten(options.wallTimeMs, L.parser.wallTimeMs);
    this.heapMb = tighten(options.maxOldGenerationSizeMb, L.parser.maxOldGenerationSizeMb);
  }

  diagnostics(): ParserHostDiagnostics {
    return { ...this.stats, queued: this.waiting.length };
  }

  async runArchive(
    bytes: Uint8Array, accept: (row: MemberOutcome) => boolean, options: { signal?: AbortSignal } = {},
  ): Promise<ArchiveWorkerOutcome> {
    if (options.signal?.aborted) return { status: 'cancelled', exitCode: null };
    if (checkLaunchHeapPolicy() !== 'ok') return { status: 'failed', reason: 'startup_failed', exitCode: -1 };
    if (!isFixedUint8Array(bytes)) return { status: 'failed', reason: 'invalid_job', exitCode: -1 };
    return this.submit({ action: 'live_archive', bytes, accept }, options.signal);
  }

  async run(job: ParserJob, options: { signal?: AbortSignal } = {}): Promise<ParserOutcome> {
    const { signal } = options;
    if (signal?.aborted) return { status: 'cancelled', exitCode: null };
    if (checkLaunchHeapPolicy() !== 'ok') return { status: 'failed', reason: 'startup_failed', exitCode: -1 };
    // Admit only own data fields without invoking getters or proxy traps.
    if (job === null || typeof job !== 'object' || types.isProxy(job)) {
      return { status: 'failed', reason: 'invalid_job', exitCode: -1 };
    }
    const formatField = Object.getOwnPropertyDescriptor(job, 'format');
    const bytesField = Object.getOwnPropertyDescriptor(job, 'bytes');
    const actionField = Object.getOwnPropertyDescriptor(job, 'action');
    const format = SourceFormatSchema.safeParse(formatField?.value as unknown);
    const bytes: unknown = bytesField?.value;
    if (!format.success || !isFixedUint8Array(bytes)) {
      return { status: 'failed', reason: 'invalid_job', exitCode: -1 };
    }
    const action = LiveActionSchema.optional().safeParse(actionField?.value as unknown);
    if (!action.success || (actionField && !('value' in actionField))
      || (action.data === 'live_xml' && format.data !== 'xml')
      || (action.data === 'live_ooxml' && format.data !== 'docx' && format.data !== 'xlsx')) {
      return { status: 'failed', reason: 'invalid_job', exitCode: -1 };
    }
    return this.submit({ format: format.data, bytes, action: action.data }, signal);
  }

  private submit(job: ParserJob, signal: AbortSignal | undefined): Promise<ParserOutcome>;
  private submit(job: ArchiveJob, signal: AbortSignal | undefined): Promise<ArchiveWorkerOutcome>;
  private async submit(job: WorkerJob, signal: AbortSignal | undefined): Promise<WorkerOutcome> {
    // Every check that can refuse the job runs before retaining a copy.
    if (intrinsicByteLength.call(job.bytes) > MaxSourceBytes) {
      return { status: 'unavailable', gap: { code: 'resource_limit', detail: 'job_bytes_limit_exceeded' }, exitCode: -1 };
    }
    // One full packet may wait behind the active workers. Refuse before retaining another byte snapshot.
    if (this.waiting.length >= L.packet.maxSources) {
      return { status: 'unavailable', gap: { code: 'resource_limit', detail: 'parser_queue_limit_exceeded' }, exitCode: -1 };
    }
    // Copied on submission, before any await: changes the caller makes while the job is queued or awaiting the handshake never reach the worker.
    const submitted: WorkerJob = { ...job, bytes: copyBytes(job.bytes) };
    if (!(await this.acquire(signal))) return { status: 'cancelled', exitCode: null };
    try {
      return await this.runOne(submitted, signal, ++this.generation);
    } finally {
      this.release();
    }
  }

  /** FIFO slot for one of the two workers; false when cancelled while waiting. */
  private acquire(signal: AbortSignal | undefined): Promise<boolean> {
    if (this.stats.active < L.parser.maxConcurrentWorkers && this.waiting.length === 0) {
      this.take();
      return Promise.resolve(true);
    }
    return new Promise(resolve => {
      const onAbort = () => {
        const index = this.waiting.indexOf(start);
        if (index !== -1) this.waiting.splice(index, 1);
        resolve(false);
      };
      const start = () => {
        signal?.removeEventListener('abort', onAbort);
        this.take();
        resolve(true);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.waiting.push(start);
    });
  }

  private take(): void {
    this.stats.active += 1;
    this.stats.peakActive = Math.max(this.stats.peakActive, this.stats.active);
  }

  private release(): void {
    this.stats.active -= 1;
    const next = this.waiting.shift();
    if (next) next();
  }

  private runOne(job: WorkerJob, signal: AbortSignal | undefined, generation: number): Promise<WorkerOutcome> {
    return new Promise(resolve => {
      if (signal?.aborted) {
        resolve({ status: 'cancelled', exitCode: null });
        return;
      }
      let worker: Worker;
      try {
        worker = new Worker(PARSER_WORKER_SCRIPT, {
          workerData: { protocol: PARSER_PROTOCOL_VERSION, generation },
          env: {},
          execArgv: [],
          argv: [],
          stdin: false,
          stdout: true,
          stderr: true,
          resourceLimits: { maxOldGenerationSizeMb: this.heapMb, maxYoungGenerationSizeMb: L.parser.maxYoungGenerationSizeMb },
          name: `blueprint-discovery-parser-${generation}`,
        });
      } catch {
        resolve({ status: 'failed', reason: 'startup_failed', exitCode: -1 });
        return;
      }
      this.stats.spawned += 1;
      // Worker output is discarded: a parser library must not echo document text into host logs.
      worker.stdout?.resume();
      worker.stderr?.resume();

      let phase: 'starting' | 'running' | 'settling' = 'starting';
      let exitCode: number | null = null;
      let terminal: Settlement | undefined;
      const archiveJob = job.action === 'live_archive' ? job : undefined;
      const archiveNames = new Set<string>();
      let archiveDeclaredBytes = 0;
      // The wall-time bound runs from spawn and covers startup, handshake and parsing.
      const timer = setTimeout(() => settle({ status: 'timed_out' }), this.wallTimeMs);
      let exited!: () => void;
      const exitedPromise = new Promise<void>(done => { exited = done; });

      const settle = (settlement: Settlement) => {
        if (phase === 'settling') return;
        terminal = settlement;
        phase = 'settling';
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        const terminated = worker.terminate().catch((): undefined => undefined);
        void Promise.all([terminated, exitedPromise]).then(() => {
          worker.off('message', onMessage);
          worker.off('messageerror', onMessageError);
          worker.off('error', onError);
          worker.off('exit', onExit);
          resolve({ ...terminal, exitCode: exitCode ?? -1 } as WorkerOutcome);
        });
      };

      const onMessage = (raw: unknown) => {
        if (phase === 'settling') {
          this.stats.lateMessages += 1;
          if (archiveJob && terminal?.status === 'succeeded') terminal = { status: 'failed', reason: 'protocol_violation' };
          return;
        }
        const parsed = WorkerMessageSchema.safeParse(raw);
        if (!parsed.success) {
          settle({ status: 'failed', reason: 'protocol_violation' });
          return;
        }
        const message = parsed.data;
        if (message.generation !== generation) {
          this.stats.staleMessages += 1;
          if (archiveJob) settle({ status: 'failed', reason: 'protocol_violation' });
          return;
        }
        if (message.type === 'ready') {
          if (phase !== 'starting') {
            settle({ status: 'failed', reason: 'protocol_violation' });
            return;
          }
          phase = 'running';
          worker.postMessage({
            type: 'job', protocol: PARSER_PROTOCOL_VERSION, generation,
            ...('format' in job ? { format: job.format } : {}),
            ...(job.action ? { action: job.action } : {}), bytes: copyBytes(job.bytes),
          });
          return;
        }
        if (phase !== 'running') {
          settle({ status: 'failed', reason: 'protocol_violation' });
        } else if (archiveJob && message.type === 'member') {
          const named = checkEntryName(Buffer.from(message.row.path), true);
          if (!named.ok || named.name !== message.row.path || named.name !== named.name.normalize('NFC')
            || archiveNames.size >= L.zip.maxEntries || message.row.declaredBytes > L.zip.maxArchiveExpandedBytes - archiveDeclaredBytes
            || (message.row.ok && intrinsicByteLength.call(message.row.bytes) !== message.row.declaredBytes)) {
            settle({ status: 'failed', reason: 'protocol_violation' });
            return;
          }
          const key = (named.directory ? named.name.slice(0, -1) : named.name).toLowerCase();
          if (archiveNames.has(key)) {
            settle({ status: 'failed', reason: 'protocol_violation' });
            return;
          }
          archiveNames.add(key);
          archiveDeclaredBytes += message.row.declaredBytes;
          try {
            if (!archiveJob.accept(message.row)) {
              settle({ status: 'unavailable', gap: { code: 'resource_limit', detail: 'staged_member_limit_exceeded' } });
            }
          } catch {
            settle({ status: 'failed', reason: 'protocol_violation' });
          }
        } else if (archiveJob && message.type === 'archive_end') {
          settle({ status: 'succeeded', archive: message.outcome });
        } else if (!archiveJob && message.type === 'result') {
          settle({ status: 'succeeded', result: message.result });
        } else if (!archiveJob && message.type === 'failure') {
          settle({ status: 'unavailable', gap: message.gap });
        } else {
          settle({ status: 'failed', reason: 'protocol_violation' });
        }
      };
      const onMessageError = () => settle({ status: 'failed', reason: 'protocol_violation' });
      const onError = (error: unknown) => {
        const code = (error as { code?: unknown } | null)?.code;
        settle({
          status: 'failed',
          reason: phase === 'starting' ? 'startup_failed' : code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'resource_limit' : 'worker_error',
        });
      };
      const onExit = (code: unknown) => {
        exitCode = typeof code === 'number' ? code : -1;
        this.stats.exited += 1;
        settle({ status: 'failed', reason: 'exited_early' });
        exited();
      };
      const onAbort = () => settle({ status: 'cancelled' });

      worker.on('message', onMessage);
      worker.on('messageerror', onMessageError);
      worker.on('error', onError);
      worker.on('exit', onExit);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }
}
