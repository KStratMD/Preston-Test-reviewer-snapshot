import { CanonicalJsonError, canonicalJsonByteLength, contentDigest, sha256Hex } from '../canonical';
import {
  DeclaredSchema,
  ExtractionSchema,
  RequiredTopicsSchema,
  checkPacketSource,
  parseDiscoveryPacket,
  type ContractIssue,
  type Extraction,
  type GapCode,
  type PacketParseResult,
  type PacketSource,
} from '../contracts';
import { DISCOVERY_LIMITS } from '../limits';
import { isAdmittedOriginal, type AdmittedOriginal, type PacketAdmission } from './admission';
import { gapExtraction } from './text';
import type { ParserJob, ParserOutcome } from './workerHost';

/**
 * Immutable discovery packet construction (specification sections 3 and 4).
 *
 * - Input is a successful Task 5 admission. Each original must be one that
 *   admitOriginals sealed and must agree with its admitted report entry; the
 *   bytes handed to the extractor are one fresh copy of the sealed admitted
 *   bytes, re-hashed against the admitted digest first and again when the
 *   extractor returns. An outcome from an extractor that changed or detached
 *   those bytes is refused (extraction_bytes_mismatch), so no source is built
 *   from bytes other than the admitted ones. That re-hash cannot see an
 *   in-process extractor that changes and then restores the bytes; the worker
 *   host closes that window for worker extraction by copying the job bytes
 *   when the job is submitted, in the same turn as the pre-dispatch hash.
 * - Declared metadata and required topics are validated, bounds first, before
 *   any extractor runs.
 * - Sources are extracted one at a time in admitted order (s01, s02, ...), so
 *   the packet, its budgets and its digest do not depend on timing.
 * - Each extraction is parsed into a fresh local DTO. Before it is digested,
 *   its exact serialized size is measured, without building it, against
 *   what is left of the 32 MiB packet cap; then the source is validated with
 *   the packet's own per-source rules and its text charge is checked against
 *   what is left of the 1,500,000-character packet budget. A source that
 *   does not fit, or whose extraction is invalid, keeps its inventory entry
 *   with zero passages and an explicit gap: never a truncated extraction.
 * - The finished packet is validated, digest-bound and deeply frozen by
 *   parseDiscoveryPacket. The same originals, metadata and parser policy
 *   rebuild the same packet digest; changed bytes or parser version change it.
 */
const L = DISCOVERY_LIMITS;

export const UNAVAILABLE_PARSER_ID = 'blueprint-unavailable';
export const UNAVAILABLE_PARSER_VERSION = '1.0.0';

export type ExtractionOutcome =
  | { status: 'extracted'; extraction: unknown }
  | { status: 'unavailable'; gap: { code: GapCode; detail: string } }
  | { status: 'cancelled' };

export interface ExtractOptions {
  /** Cancels a queued or running extraction; the extractor reports `cancelled`. */
  signal?: AbortSignal;
}

export type SourceExtractor = (job: ParserJob, options?: ExtractOptions) => Promise<ExtractionOutcome>;

export interface BuildPacketRequest {
  admission: PacketAdmission;
  /** Declared metadata keyed by admitted source ID. */
  declared: ReadonlyMap<string, unknown>;
  requiredTopics: unknown;
  extract: SourceExtractor;
  /**
   * Supplied by the run owner, never deserialized. Once it aborts, the build
   * returns `extraction_cancelled` and no packet, even if an extractor ignores
   * the signal and still resolves with an extraction.
   */
  signal?: AbortSignal;
}

const failure = (path: string, code: string): PacketParseResult => ({ ok: false, issues: [{ path, code }] });

/** A parser outcome from the worker host, as an extraction outcome. */
export function outcomeFromParser(outcome: ParserOutcome): ExtractionOutcome {
  switch (outcome.status) {
    case 'succeeded':
      return outcome.result.kind === 'extraction'
        ? { status: 'extracted', extraction: outcome.result.extraction }
        : { status: 'unavailable', gap: { code: 'unsupported_format', detail: 'adapter_not_implemented' } };
    case 'unavailable':
      return { status: 'unavailable', gap: outcome.gap };
    case 'timed_out':
      return { status: 'unavailable', gap: { code: 'resource_limit', detail: 'parser_timed_out' } };
    case 'failed':
      return { status: 'unavailable', gap: { code: outcome.reason === 'resource_limit' ? 'resource_limit' : 'corrupt', detail: `parser_${outcome.reason}` } };
    case 'cancelled':
      return { status: 'cancelled' };
  }
}

/**
 * Extract through the bounded parser worker host. The build's signal reaches
 * ParserWorkerHost.run, which drops a queued job and terminates an active
 * worker (awaiting its exit) when it aborts.
 */
export function workerExtractor(host: { run(job: ParserJob, options?: { signal?: AbortSignal }): Promise<ParserOutcome> }): SourceExtractor {
  return async (job, options = {}) => outcomeFromParser(await host.run(job, { signal: options.signal }));
}

/** The admitted originals, checked against the admission that produced them. */
export function boundOriginals(admission: PacketAdmission, ownsOriginal: (value: unknown) => value is AdmittedOriginal): readonly AdmittedOriginal[] | ContractIssue {
  const { report, admitted } = admission;
  if (report.packetRejection !== null) return { path: 'admission', code: 'admission_rejected' };
  if (!Array.isArray(admitted) || admitted.length === 0 || admitted.length > L.packet.maxSources) {
    return { path: 'admission.admitted', code: 'no_admitted_sources' };
  }
  const entries = report.entries.filter(entry => entry.status === 'admitted');
  if (entries.length !== admitted.length) return { path: 'admission.admitted', code: 'admission_binding_mismatch' };
  for (const [index, original] of admitted.entries()) {
    const entry = entries[index];
    if (!ownsOriginal(original)) return { path: `admission.admitted.${index}`, code: 'not_admitted_original' };
    if (original.sourceId !== `s${String(index + 1).padStart(2, '0')}`
      || entry.sourceId !== original.sourceId
      || entry.format !== original.format
      || entry.displayName !== original.displayName
      || entry.originalSha256 !== original.originalSha256
      || entry.originalBytes !== original.originalBytes) {
      return { path: `admission.admitted.${index}`, code: 'admission_binding_mismatch' };
    }
  }
  return admitted;
}

type Placement = { ok: true; source: PacketSource; bytes: number; chars: number } | { ok: false; gap: GapCode; detail: string };

export async function buildDiscoveryPacket(request: BuildPacketRequest): Promise<PacketParseResult> {
  const { signal } = request;
  if (signal !== undefined && !(signal instanceof AbortSignal)) return failure('signal', 'invalid_signal');
  if (signal?.aborted) return failure('sources', 'extraction_cancelled');
  const originals = boundOriginals(request.admission, isAdmittedOriginal);
  if (!Array.isArray(originals)) return { ok: false, issues: [originals as ContractIssue] };

  const topics = RequiredTopicsSchema.safeParse(request.requiredTopics);
  if (!topics.success) return failure('requiredTopics', 'invalid_required_topics');
  if (!(request.declared instanceof Map) || request.declared.size !== originals.length) return failure('declared', 'declared_sources_mismatch');
  const declared = new Map<string, PacketSource['declared']>();
  for (const original of originals) {
    const parsed = DeclaredSchema.safeParse(request.declared.get(original.sourceId));
    if (!parsed.success) return failure(`declared.${original.sourceId}`, 'invalid_declared_metadata');
    declared.set(original.sourceId, parsed.data);
  }

  const skeleton = {
    format: 'blueprint-discovery-packet' as const,
    schemaVersion: 1 as const,
    fixtureId: request.admission.report.fixtureId,
    sources: [] as PacketSource[],
    requiredTopics: topics.data,
  };
  let usedBytes = canonicalJsonByteLength(skeleton);
  let usedChars = 0;

  for (const [index, original] of originals.entries()) {
    const bytes = original.bytes;
    if (bytes.byteLength !== original.originalBytes || sha256Hex(bytes) !== original.originalSha256) {
      return failure(`sources.${index}`, 'admitted_bytes_mismatch');
    }
    if (signal?.aborted) return failure(`sources.${index}`, 'extraction_cancelled');
    const outcome = await request.extract({ format: original.format, bytes }, { signal });
    // The extractor held the only reference to these bytes; if they changed, its outcome may describe other bytes.
    if (bytes.byteLength !== original.originalBytes || sha256Hex(bytes) !== original.originalSha256) {
      return failure(`sources.${index}`, 'extraction_bytes_mismatch');
    }
    // A late extraction after cancellation is dropped: nothing is placed and no packet is built.
    if (outcome.status === 'cancelled' || signal?.aborted) return failure(`sources.${index}`, 'extraction_cancelled');

    const shell = {
      sourceId: original.sourceId,
      displayName: original.displayName,
      format: original.format,
      originalSha256: original.originalSha256,
      originalBytes: original.originalBytes,
      declared: declared.get(original.sourceId)!,
    };
    const comma = skeleton.sources.length === 0 ? 0 : 1;
    const place = (extraction: Extraction): Placement => {
      let bytesNeeded: number;
      try {
        // A placeholder digest of the real length makes this the exact size of the finished source.
        bytesNeeded = comma + canonicalJsonByteLength({ ...shell, extractionSha256: '0'.repeat(64), extraction }, L.packet.maxSerializedBytes - usedBytes - comma);
      } catch (error) {
        if (error instanceof CanonicalJsonError && error.code === 'too_large') return { ok: false, gap: 'resource_limit', detail: 'packet_serialized_bytes_exceeded' };
        throw error;
      }
      const source: PacketSource = { ...shell, extractionSha256: contentDigest(extraction), extraction };
      const check = checkPacketSource(source);
      if (check.ok === false) {
        const overText = check.issues.some(issue => issue.code === 'file_text_limit_exceeded');
        return { ok: false, gap: overText ? 'resource_limit' : 'corrupt', detail: overText ? 'file_text_limit_exceeded' : 'extraction_invalid' };
      }
      if (usedChars + check.textChars > L.text.maxCharsPerPacket) return { ok: false, gap: 'resource_limit', detail: 'packet_text_limit_exceeded' };
      return { ok: true, source, bytes: bytesNeeded, chars: check.textChars };
    };
    const unavailable = (code: GapCode, detail: string) =>
      gapExtraction(original.format, UNAVAILABLE_PARSER_ID, UNAVAILABLE_PARSER_VERSION, { code, detail });

    let placed: Placement;
    if (outcome.status === 'unavailable') {
      placed = place(unavailable(outcome.gap.code, outcome.gap.detail));
    } else {
      const parsed = ExtractionSchema.safeParse(outcome.extraction);
      placed = parsed.success ? place(parsed.data) : { ok: false, gap: 'corrupt', detail: 'extraction_invalid' };
    }
    if (placed.ok === false) placed = place(unavailable(placed.gap, placed.detail));
    if (placed.ok === false) return failure(`sources.${index}`, placed.detail);
    skeleton.sources.push(placed.source);
    usedBytes += placed.bytes;
    usedChars += placed.chars;
  }
  return parseDiscoveryPacket(skeleton);
}
