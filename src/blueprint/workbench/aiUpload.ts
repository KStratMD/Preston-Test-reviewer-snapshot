import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { posix } from 'node:path';
import { canonicalJsonByteLength, contentDigest, sha256Hex } from '../discovery/canonical';
import { checkDeclaredFormat, checkPacketSource, declaredExtension, type Extraction, type SourceFormat } from '../discovery/contracts';
import type { MemberOutcome, MemberRefusal } from '../discovery/extraction/liveArchive';
import type { ArchiveWorkerOutcome, ParserJob, ParserOutcome, ParserWorkerHost } from '../discovery/extraction/workerHost';
import { DISCOVERY_LIMITS } from '../discovery/limits';
import type { Session } from './sessions';

export const MAX_STAGED_UPLOADS = 32;
export const MAX_STAGED_MANIFEST_BYTES = 256 * 1024;

export interface StagedSource {
  occurrenceId: string;
  format: SourceFormat;
  bytes: Uint8Array;
  originalSha256: string;
  extraction?: Extraction;
  extractionSha256?: string;
}

interface StagedMemberMetadata {
  path: string;
  declaredBytes: number;
  compressedBytes?: number;
}

export type StagedMember = StagedMemberMetadata & (
  | { ok: true; source: StagedSource }
  | { ok: false; reason: MemberRefusal }
);

export interface StagedUpload {
  uploadId: string;
  generation: number;
  fileName: string;
  originalBytes: number;
  originalSha256: string;
  archive: boolean;
  members: readonly StagedMember[];
}

export interface StageState {
  readonly generation: number;
  readonly uploads: Map<string, StagedUpload>;
}

export interface UploadLease {
  readonly uploadId: string;
  readonly generation: number;
  readonly signal: AbortSignal;
  release(): void;
}

interface Reservation {
  uploadBytes: number;
  manifestBytes: number;
  extractionBytes: number;
  textChars: number;
  controller: AbortController;
}

interface StageAccounting {
  reservations: Map<string, Reservation>;
  uploadBytes: number;
  manifestBytes: number;
  manifestCount: number;
  extractionBytes: number;
  textChars: number;
}

interface UploadContext {
  generation: number;
  signal: AbortSignal;
  isLive(): boolean;
  transition<T>(apply: (session: Session) => T): Promise<T>;
  parser: Pick<ParserWorkerHost, 'run' | 'runArchive'>;
}

export class UploadRefusal extends Error {
  constructor(readonly status: 400 | 403 | 413 | 503) {
    super('upload_refused');
  }
}

const accounting = new WeakMap<StageState, StageAccounting>();
const stages = new WeakMap<Session, StageState>();
const contexts = new WeakMap<IncomingMessage, { session: Session; context: UploadContext }>();
const packet = DISCOVERY_LIMITS.packet;

export function createStageState(generation: number): StageState {
  const state: StageState = { generation, uploads: new Map() };
  accounting.set(state, { reservations: new Map(), uploadBytes: 0, manifestBytes: 2, manifestCount: 0, extractionBytes: 0, textChars: 0 });
  return state;
}

function stageAccounting(state: StageState): StageAccounting {
  const charges = accounting.get(state);
  if (!charges) throw new UploadRefusal(403);
  return charges;
}

export function readStageState(session: Session): StageState | undefined {
  return stages.get(session);
}

export function orderedStagedUploads(state: StageState): StagedUpload[] {
  const ordered: StagedUpload[] = [];
  for (const id of stageAccounting(state).reservations.keys()) {
    const upload = state.uploads.get(id);
    if (upload) ordered.push(upload);
  }
  return ordered;
}

export function stagedManifestBytes(state: StageState): number {
  return stageAccounting(state).manifestBytes;
}

function releaseReservation(state: StageState, id: string): void {
  const charges = stageAccounting(state);
  const reservation = charges.reservations.get(id);
  if (!reservation) return;
  state.uploads.delete(id);
  charges.reservations.delete(id);
  charges.uploadBytes -= reservation.uploadBytes;
  if (reservation.manifestBytes > 0) {
    charges.manifestCount -= 1;
    charges.manifestBytes -= reservation.manifestBytes + Number(charges.manifestCount > 0);
  }
  charges.extractionBytes -= reservation.extractionBytes;
  charges.textChars -= reservation.textChars;
  reservation.controller.abort();
}

export function reserveUpload(state: StageState, declaredBytes: number): UploadLease {
  const charges = stageAccounting(state);
  if (!Number.isSafeInteger(declaredBytes) || declaredBytes < 0) throw new UploadRefusal(400);
  if (declaredBytes > packet.maxOriginalBytesPerSource || declaredBytes > packet.maxOriginalBytesPerPacket - charges.uploadBytes
    || charges.reservations.size >= MAX_STAGED_UPLOADS) throw new UploadRefusal(413);
  let uploadId: string;
  do { uploadId = randomUUID(); } while (charges.reservations.has(uploadId));
  const controller = new AbortController();
  charges.reservations.set(uploadId, { controller, uploadBytes: declaredBytes, manifestBytes: 0, extractionBytes: 0, textChars: 0 });
  charges.uploadBytes += declaredBytes;
  return { uploadId, generation: state.generation, signal: controller.signal, release: () => releaseReservation(state, uploadId) };
}

export function removeStagedUpload(state: StageState, uploadId: string): boolean {
  if (!state.uploads.has(uploadId)) return false;
  releaseReservation(state, uploadId);
  return true;
}

export function discardStage(session: Session): void {
  const state = stages.get(session);
  if (!state) return;
  stages.delete(session);
  for (const id of stageAccounting(state).reservations.keys()) releaseReservation(state, id);
}

export function stageGuardedUpload(request: IncomingMessage, session: Session, context: UploadContext): Promise<StagedUpload> {
  contexts.set(request, { session, context });
  return admitUpload(request, session);
}

function uploadHeaders(request: IncomingMessage): { fileName: string; declaredBytes: number } {
  const names = request.headersDistinct['x-blueprint-filename'];
  const sizes = request.headersDistinct['x-blueprint-size'];
  const lengths = request.headersDistinct['content-length'];
  const isInteger = (value: string) => /^(0|[1-9][0-9]*)$/.test(value) && Number.isSafeInteger(Number(value));
  if (names?.length !== 1 || sizes?.length !== 1 || !isInteger(sizes[0])) throw new UploadRefusal(400);
  const declaredBytes = Number(sizes[0]);
  if (lengths && (lengths.length !== 1 || !isInteger(lengths[0]) || Number(lengths[0]) !== declaredBytes)) {
    throw new UploadRefusal(400);
  }
  let fileName: string;
  try { fileName = decodeURIComponent(names[0]); }
  catch { throw new UploadRefusal(400); }
  if (!fileName.trim() || fileName.length > DISCOVERY_LIMITS.structural.maxLabelChars || fileName === '.' || fileName === '..'
    || /[/\\\p{Cc}\p{Cf}]/u.test(fileName)) throw new UploadRefusal(400);
  return { fileName, declaredBytes };
}

function readUpload(request: IncomingMessage, length: number, signal: AbortSignal): Promise<Buffer> {
  if (signal.aborted || request.destroyed) return Promise.reject(new UploadRefusal(403));
  return new Promise((resolve, reject) => {
    const bytes = Buffer.alloc(length);
    let total = 0;
    const finish = (failure?: UploadRefusal) => {
      request.off('data', onData);
      request.off('end', onEnd);
      request.off('aborted', onAbort);
      request.off('error', onAbort);
      request.off('close', onAbort);
      signal.removeEventListener('abort', onAbort);
      if (failure) { request.pause(); reject(failure); }
      else resolve(bytes);
    };
    const onData = (chunk: Buffer) => {
      if (signal.aborted) return onAbort();
      if (chunk.length > length - total) return finish(new UploadRefusal(400));
      chunk.copy(bytes, total);
      total += chunk.length;
    };
    const onEnd = () => finish(total === length ? undefined : new UploadRefusal(400));
    const onAbort = () => finish(new UploadRefusal(403));
    request.once('end', onEnd);
    request.once('aborted', onAbort);
    request.once('error', onAbort);
    request.once('close', onAbort);
    signal.addEventListener('abort', onAbort, { once: true });
    request.on('data', onData);
    request.resume();
  });
}

function chargeManifest(charges: StageAccounting, reservation: Reservation, bytes: number): void {
  const start = reservation.manifestBytes === 0;
  const separator = Number(start && charges.manifestCount > 0);
  if (bytes + separator > MAX_STAGED_MANIFEST_BYTES - charges.manifestBytes) throw new UploadRefusal(413);
  reservation.manifestBytes += bytes;
  charges.manifestBytes += bytes + separator;
  if (start) charges.manifestCount += 1;
}

function memberManifest(member: StagedMember): unknown {
  if (member.ok === false) return member;
  const { bytes, extraction, ...counts } = member.source;
  return { path: member.path, declaredBytes: member.declaredBytes,
    ...(member.compressedBytes === undefined ? {} : { compressedBytes: member.compressedBytes }),
    ok: true, source: counts };
}

function prepareExtraction(
  charges: StageAccounting, reservation: Reservation, source: StagedSource, extraction: Extraction, fileName: string,
): StagedSource | undefined {
  const result = checkPacketSource({
    sourceId: 's01', displayName: fileName, originalBytes: source.bytes.byteLength, format: source.format,
    originalSha256: source.originalSha256, extractionSha256: source.originalSha256, extraction,
    declared: { origin: 'operator upload', version: null, date: null, environment: null },
  });
  if (result.ok === false) return undefined;
  if (result.textChars > DISCOVERY_LIMITS.text.maxCharsPerPacket - charges.textChars) throw new UploadRefusal(413);
  let extractionBytes: number;
  try {
    extractionBytes = canonicalJsonByteLength(extraction, packet.maxSerializedBytes - charges.extractionBytes);
  } catch {
    throw new UploadRefusal(413);
  }
  charges.textChars += result.textChars;
  reservation.textChars += result.textChars;
  charges.extractionBytes += extractionBytes;
  reservation.extractionBytes += extractionBytes;
  return { ...source, extraction, extractionSha256: contentDigest(extraction) };
}

function chargeExpandedBytes(charges: StageAccounting, reservation: Reservation, bytes: number): void {
  if (bytes > packet.maxOriginalBytesPerSource || bytes > packet.maxOriginalBytesPerPacket - charges.uploadBytes) {
    throw new UploadRefusal(413);
  }
  charges.uploadBytes += bytes;
  reservation.uploadBytes += bytes;
}

function stagedMember(charges: StageAccounting, reservation: Reservation, row: MemberOutcome): StagedMember {
  const metadata = { path: row.path, declaredBytes: row.declaredBytes, compressedBytes: row.compressedBytes };
  if (row.ok === false) return { ...metadata, ok: false, reason: row.reason };
  chargeExpandedBytes(charges, reservation, row.bytes.byteLength);
  const source = { occurrenceId: randomUUID(), bytes: row.bytes, format: row.format, originalSha256: row.sha256 };
  const extracted = row.extraction ? prepareExtraction(charges, reservation, source, row.extraction, posix.basename(row.path)) : source;
  if (extracted) return { ...metadata, ok: true, source: extracted };
  charges.uploadBytes -= row.bytes.byteLength;
  reservation.uploadBytes -= row.bytes.byteLength;
  return { ...metadata, ok: false, reason: 'invalid_source' };
}

function isZip(bytes: Buffer): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b
    && ((bytes[2] === 3 && bytes[3] === 4) || (bytes[2] === 5 && bytes[3] === 6) || (bytes[2] === 7 && bytes[3] === 8));
}

function parserJob(fileName: string, bytes: Buffer): ParserJob | undefined {
  const declared = checkDeclaredFormat(fileName, bytes);
  if (declared.consistent) {
    const { format } = declared;
    return { format, bytes, ...(format === 'docx' || format === 'xlsx' ? { action: 'live_ooxml' } : {}) };
  }
  return declaredExtension(fileName).originalExtension === 'xml' && !isZip(bytes)
    ? { bytes, format: 'xml', action: 'live_xml' } : undefined;
}

type WorkerOutcome = ParserOutcome | ArchiveWorkerOutcome;

function requireWorkerSuccess(result: WorkerOutcome): asserts result is Extract<WorkerOutcome, { status: 'succeeded' }> {
  if (result.status === 'succeeded') return;
  if (result.status === 'cancelled') throw new UploadRefusal(403);
  if (result.status === 'failed' && result.reason === 'invalid_job') throw new UploadRefusal(400);
  throw new UploadRefusal(503);
}

async function stageSingle(
  fileName: string, bytes: Buffer, digest: string, parser: UploadContext['parser'], signal: AbortSignal,
  charges: StageAccounting, reservation: Reservation,
): Promise<StagedMember> {
  const metadata = { path: fileName, declaredBytes: bytes.byteLength };
  const job = parserJob(fileName, bytes);
  if (!job) return { ...metadata, ok: false, reason: 'unsupported_type' };
  const result = await parser.run(job, { signal });
  requireWorkerSuccess(result);
  if (result.result.kind !== 'extraction') {
    return { ...metadata, ok: false, reason: 'invalid_source' };
  }
  const source = prepareExtraction(charges, reservation, {
    occurrenceId: randomUUID(), format: job.format, bytes, originalSha256: digest,
  }, result.result.extraction, fileName);
  return source ? { ...metadata, ok: true, source } : { ...metadata, ok: false, reason: 'invalid_source' };
}

export async function admitUpload(request: IncomingMessage, session: Session): Promise<StagedUpload> {
  const admitted = contexts.get(request);
  contexts.delete(request);
  if (!admitted || admitted.session !== session || !admitted.context.isLive()) throw new UploadRefusal(403);
  const { context } = admitted;
  const { fileName, declaredBytes } = uploadHeaders(request);
  const { state, lease } = await context.transition(live => {
    let state = stages.get(live);
    if (state?.generation !== context.generation) {
      discardStage(live);
      state = createStageState(context.generation);
      stages.set(live, state);
    }
    return { state, lease: reserveUpload(state, declaredBytes) };
  });
  const signal = AbortSignal.any([context.signal, lease.signal]);
  const charges = stageAccounting(state);
  const reservation = charges.reservations.get(lease.uploadId);
  let installed = false;
  try {
    if (!reservation) throw new UploadRefusal(403);
    const bytes = await readUpload(request, declaredBytes, signal);
    if (signal.aborted || !context.isLive()) throw new UploadRefusal(403);
    const originalSha256 = sha256Hex(bytes);
    const members: StagedMember[] = [];
    const extension = declaredExtension(fileName).originalExtension;
    const archive = isZip(bytes) && extension !== 'docx' && extension !== 'xlsx';
    const staged = { uploadId: lease.uploadId, generation: lease.generation, fileName, originalBytes: declaredBytes, originalSha256, archive, members };
    chargeManifest(charges, reservation, canonicalJsonByteLength(staged));
    const accept = (member: StagedMember) => {
      chargeManifest(charges, reservation, canonicalJsonByteLength(memberManifest(member)) + Number(members.length > 0));
      members.push(member);
    };
    if (archive) {
      let refused: unknown;
      const result = await context.parser.runArchive(bytes, row => {
        if (signal.aborted || !context.isLive()) return false;
        try { accept(stagedMember(charges, reservation, row)); return true; }
        catch (error) { refused = error; return false; }
      }, { signal });
      if (signal.aborted || !context.isLive()) throw new UploadRefusal(403);
      if (refused) throw refused;
      requireWorkerSuccess(result);
      if (result.archive.ok === false) throw new UploadRefusal(result.archive.reason === 'archive_budget' ? 413 : 400);
      // The archive worker recognizes PDF by signature. Extract it through the
      // same bounded queue before any staged occurrence becomes visible.
      for (const [index, member] of members.entries()) {
        if (!member.ok || member.source.extraction) continue;
        if (signal.aborted || !context.isLive()) throw new UploadRefusal(403);
        const parsed = await context.parser.run({ format: member.source.format, bytes: member.source.bytes }, { signal });
        if (signal.aborted || !context.isLive()) throw new UploadRefusal(403);
        requireWorkerSuccess(parsed);
        const source = parsed.result.kind === 'extraction'
          ? prepareExtraction(charges, reservation, member.source, parsed.result.extraction, posix.basename(member.path))
          : undefined;
        const updated: StagedMember = source ? { ...member, source }
          : { path: member.path, declaredBytes: member.declaredBytes,
            ...(member.compressedBytes === undefined ? {} : { compressedBytes: member.compressedBytes }),
            ok: false, reason: 'invalid_source' };
        chargeManifest(charges, reservation, canonicalJsonByteLength(memberManifest(updated)) - canonicalJsonByteLength(memberManifest(member)));
        if (!source) {
          charges.uploadBytes -= member.source.bytes.byteLength;
          reservation.uploadBytes -= member.source.bytes.byteLength;
        }
        members[index] = updated;
      }
    } else {
      accept(await stageSingle(fileName, bytes, originalSha256, context.parser, signal, charges, reservation));
    }
    return await context.transition(live => {
      if (signal.aborted || stages.get(live) !== state || !charges.reservations.has(lease.uploadId)) throw new UploadRefusal(403);
      state.uploads.set(staged.uploadId, staged);
      installed = true;
      return staged;
    });
  } finally {
    if (!installed) lease.release();
  }
}
