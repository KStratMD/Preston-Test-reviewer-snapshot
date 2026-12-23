import {
  AdmissionReportSchema,
  checkDeclaredFormat,
  declaredExtension,
  type AdmissionReport,
  type AdmissionRejection,
  type SourceFormat,
} from '../contracts';
import { sha256Hex } from '../canonical';
import { DISCOVERY_LIMITS, deepFreeze, type DeepReadonly } from '../limits';
import { copyBytes, intrinsicByteLength, isFixedUint8Array } from './bytes';

/**
 * Packet admission (specification section 3, first row): at most 12 sources,
 * 8 MiB each and 24 MiB in total; each original must carry an admitted
 * extension whose leading bytes agree with it; and in F1-F3 its SHA-256 must
 * be on the bundled synthetic allowlist. Admission happens on the host before
 * any parser worker sees a byte.
 *
 * Bounds are enforced before allocation: the source count comes from the
 * array length and the byte bounds from each listed original's intrinsic
 * typed-array length, so an oversize original, or any original in a packet
 * over its bounds, is never copied or hashed and reports no digest. Entries
 * past the first 12 are counted, never read. Each in-policy original is
 * copied once, at its listed length and without consulting any species
 * constructor, and that copy is hashed and checked, so the admitted bytes are
 * exactly the hashed bytes; the copy stays private and every read of
 * `AdmittedOriginal.bytes` returns a fresh copy of it. Each original must
 * retain an attached, fixed ArrayBuffer from listing through copying.
 * Structural ZIP, XML
 * and PDF checks happen later, inside the terminable parser worker.
 */
export interface OriginalFile {
  fileName: string;
  bytes: Uint8Array;
}

export interface AdmittedOriginal {
  readonly sourceId: string;
  readonly displayName: string;
  readonly format: SourceFormat;
  readonly originalExtension: string;
  readonly originalSha256: string;
  readonly originalBytes: number;
  /** A fresh copy of the admitted bytes on every read; mutating it cannot change the admitted original. */
  readonly bytes: Uint8Array;
}

export interface PacketAdmission {
  report: DeepReadonly<AdmissionReport>;
  admitted: readonly AdmittedOriginal[];
}

const L = DISCOVERY_LIMITS;

/** A display name is a bare, printable file name: never a path. */
export function assertDisplayName(name: unknown): asserts name is string {
  const valid = typeof name === 'string'
    && name.length > 0
    && name.length <= L.structural.maxLabelChars
    && name !== '.' && name !== '..'
    && !/[/\\]/.test(name)
    && [...name].every(character => {
      const code = character.codePointAt(0) ?? 0;
      return code > 31 && code !== 127;
    });
  if (!valid) throw new TypeError('admission requires a bare, printable file name');
}

export function assertBytes(bytes: unknown): asserts bytes is Uint8Array {
  if (!isFixedUint8Array(bytes)) throw new TypeError('admission requires fixed Uint8Array bytes');
}

/** One listed file, read exactly once so a getter cannot change it between the bound check and the copy. */
interface ListedFile {
  fileName: string;
  bytes: Uint8Array;
  byteLength: number;
}

/** Each admission producer holds its own seal. Minting a separate seal cannot
 * create an original accepted by either production packet builder. */
export function createOriginalSeal() {
  const sealed = new WeakSet<object>();
  return Object.freeze({
    seal(fields: Omit<AdmittedOriginal, 'bytes'>, copy: Uint8Array): AdmittedOriginal {
      const admitted = Object.freeze({
        ...fields,
        get bytes(): Uint8Array { return copyBytes(copy); },
      });
      sealed.add(admitted);
      return admitted;
    },
    owns(value: unknown): value is AdmittedOriginal {
      return typeof value === 'object' && value !== null && sealed.has(value);
    },
  });
}

const syntheticSeal = createOriginalSeal();

/** True only for an original sealed by the synthetic allowlist path. */
export function isAdmittedOriginal(value: unknown): value is AdmittedOriginal {
  return syntheticSeal.owns(value);
}

export function admitOriginals(
  fixtureId: string,
  files: readonly OriginalFile[],
  allowlist: ReadonlySet<string>,
): PacketAdmission {
  if (!Array.isArray(files)) throw new TypeError('admission requires an array of files');
  const fileCount = files.length;
  const listed: ListedFile[] = [];
  for (let index = 0; index < Math.min(fileCount, L.packet.maxSources); index += 1) {
    const file: unknown = files[index];
    const fileName: unknown = (file as Partial<OriginalFile> | null | undefined)?.fileName;
    assertDisplayName(fileName);
    const bytes: unknown = (file as Partial<OriginalFile>).bytes;
    assertBytes(bytes);
    listed.push({ fileName, bytes, byteLength: intrinsicByteLength.call(bytes) });
  }

  const listedBytes = listed.reduce((sum, file) => sum + file.byteLength, 0);
  const packetRejection = fileCount > L.packet.maxSources ? 'too_many_sources' as const
    : listedBytes > L.packet.maxOriginalBytesPerPacket ? 'packet_original_bytes_exceeded' as const
      : null;

  const admitted: AdmittedOriginal[] = [];
  const entries = listed.map(file => {
    const { format: extensionFormat, originalExtension } = declaredExtension(file.fileName);
    const bounded = { displayName: file.fileName, originalExtension, originalBytes: file.byteLength };
    const refuse = (reason: AdmissionRejection, originalSha256: string | null = null) =>
      ({ status: 'rejected' as const, ...bounded, originalSha256, reason });
    const oversize = file.byteLength > L.packet.maxOriginalBytesPerSource;
    if (oversize || packetRejection !== null) {
      return refuse(extensionFormat === undefined ? 'unsupported_extension' : oversize ? 'original_too_large' : 'packet_limit_exceeded');
    }

    // A later file getter could detach an earlier buffer after its length was recorded.
    assertBytes(file.bytes);
    const copy = copyBytes(file.bytes);
    const originalSha256 = sha256Hex(copy);
    const declared = checkDeclaredFormat(file.fileName, copy);
    if (declared.consistent === false) return refuse(declared.reason, originalSha256);
    if (!allowlist.has(originalSha256)) return refuse('not_allowlisted', originalSha256);
    const sourceId = `s${String(admitted.length + 1).padStart(2, '0')}`;
    const common = { ...bounded, originalSha256 };
    admitted.push(syntheticSeal.seal({ sourceId, format: declared.format, ...common }, copy));
    return { status: 'admitted' as const, sourceId, format: declared.format, ...common };
  });

  const report = AdmissionReportSchema.parse({
    format: 'blueprint-discovery-admission',
    schemaVersion: 1,
    fixtureId,
    packetRejection,
    entries,
    unlistedEntries: fileCount - listed.length,
  });
  return { report: deepFreeze(report), admitted: Object.freeze(admitted) };
}
