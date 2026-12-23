import { isLiveConsent, type ConsentRecord } from '../../ai/authority';
import { sha256Hex } from '../canonical';
import {
  AdmissionReportSchema, checkDeclaredFormat, declaredExtension, parseDiscoveryPacket,
  type AdmissionRejection, type ContractIssue, type Extraction, type PacketParseResult, type PacketSource, type SourceFormat,
} from '../contracts';
import { deepFreeze, DISCOVERY_LIMITS } from '../limits';
import { assertBytes, assertDisplayName, createOriginalSeal, type AdmittedOriginal, type PacketAdmission } from './admission';
import { copyBytes, intrinsicByteLength } from './bytes';
import { boundOriginals } from './packetBuilder';

export interface OperatorSource {
  occurrenceId: string;
  displayName: string;
  bytes: Uint8Array;
  format: SourceFormat;
  extraction: Extraction;
  archive?: Readonly<{ sha256: string; memberPath: string }>;
}

const operatorSeal = createOriginalSeal();
const limits = DISCOVERY_LIMITS.packet;

function checkOperatorSignature(fileName: string, bytes: Uint8Array, format: SourceFormat, archived: boolean): boolean {
  if (format === 'xml') {
    if (declaredExtension(fileName).originalExtension !== 'xml' || !checkDeclaredFormat('source.txt', bytes).consistent) return false;
    let cursor = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
    while (bytes[cursor] === 0x20 || bytes[cursor] === 0x09 || bytes[cursor] === 0x0a || bytes[cursor] === 0x0d) cursor += 1;
    return bytes[cursor] === 0x3c;
  }
  // The archive worker learns binary formats from signatures and the OOXML
  // main part. Preserve the actual label and extension separately.
  const declared = checkDeclaredFormat(archived && ['pdf', 'docx', 'xlsx'].includes(format) ? 'source.' + format : fileName, bytes);
  return declared.consistent && declared.format === format;
}

export function admitOperatorOriginals(input: readonly OperatorSource[], consent: ConsentRecord): PacketAdmission {
  if (!isLiveConsent(consent) || !consent.features.some(grant => grant.feature === 'discovery'
    && grant.roles.includes('generator') && grant.dataClasses.includes('D3'))) throw new Error('operator_consent_required');
  if (!Array.isArray(input)) throw new TypeError('operator_sources_required');
  const count = input.length;
  const listed = [];
  for (let i = 0; i < Math.min(count, limits.maxSources); i += 1) {
    const source: OperatorSource = input[i];
    const displayName = source.displayName;
    assertDisplayName(displayName);
    const { bytes, format, archive } = source;
    assertBytes(bytes);
    listed.push({ displayName, bytes, format, archived: archive !== undefined, originalBytes: intrinsicByteLength.call(bytes),
      originalExtension: declaredExtension(displayName).originalExtension });
  }
  const packetRejection = count > limits.maxSources ? 'too_many_sources'
    : listed.reduce((total, source) => total + source.originalBytes, 0) > limits.maxOriginalBytesPerPacket
      ? 'packet_original_bytes_exceeded' : null;
  const admitted: AdmittedOriginal[] = [];
  const entries = listed.map(({ bytes, archived, format, ...label }) => {
    const reject = (reason: AdmissionRejection, originalSha256: string | null = null) =>
      ({ status: 'rejected' as const, ...label, reason, originalSha256 });
    if (label.originalBytes > limits.maxOriginalBytesPerSource) return reject('original_too_large');
    if (packetRejection !== null) return reject('packet_limit_exceeded');
    assertBytes(bytes);
    if (intrinsicByteLength.call(bytes) !== label.originalBytes) throw new Error('operator_source_changed');
    const copy = copyBytes(bytes);
    const originalSha256 = sha256Hex(copy);
    if (!checkOperatorSignature(label.displayName, copy, format, archived)) return reject('signature_mismatch', originalSha256);
    const sourceId = 's' + String(admitted.length + 1).padStart(2, '0');
    const fields = { ...label, sourceId, originalSha256, format };
    admitted.push(operatorSeal.seal(fields, copy));
    return { status: 'admitted' as const, ...fields };
  });
  const report = AdmissionReportSchema.parse({
    format: 'blueprint-discovery-admission', schemaVersion: 1, fixtureId: 'operator-discovery',
    packetRejection, entries, unlistedEntries: count - listed.length,
  });
  return { report: deepFreeze(report), admitted: Object.freeze(admitted) };
}

/** Preserve exactly the worker-owned snapshots shown to the operator. */
export function buildStagedDiscoveryPacket(
  admission: PacketAdmission,
  snapshots: readonly Pick<PacketSource, 'originalSha256' | 'extractionSha256' | 'extraction' | 'declared'>[],
): PacketParseResult {
  const originals = boundOriginals(admission, operatorSeal.owns);
  if (!Array.isArray(originals)) return { ok: false, issues: [originals as ContractIssue] };
  const mismatch = (): PacketParseResult => ({ ok: false, issues: [{ path: 'sources', code: 'staged_sources_mismatch' }] });
  if (originals.length !== snapshots.length) return mismatch();
  const sources: PacketSource[] = [];
  for (const [index, original] of originals.entries()) {
    const snapshot = snapshots[index];
    if (snapshot.originalSha256 !== original.originalSha256) return mismatch();
    const { sourceId, displayName, format, originalBytes } = original;
    sources.push({ ...snapshot, sourceId, displayName, format, originalBytes });
  }
  return parseDiscoveryPacket({
    format: 'blueprint-discovery-packet', schemaVersion: 1, fixtureId: admission.report.fixtureId, sources, requiredTopics: [],
  });
}
