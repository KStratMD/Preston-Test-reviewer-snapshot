import { sha256Hex } from '../canonical';
import type { Extraction, GapCode, SourceFormat } from '../contracts';
import { DISCOVERY_LIMITS } from '../limits';
import { extractCsv } from './csv';
import { extractDocxPackage, WORD_MAIN_TYPES } from './docx';
import { OoxmlPackage, OoxmlRejection } from './ooxml';
import { decodeSourceText, extractText, gapExtraction } from './text';
import { extractXlsxPackage, SPREADSHEET_MAIN_TYPES } from './xlsx';
import { extractXml } from './xml';
import { LIVE_XML_LIMITS, preflightLiveXml, XML_FAILURE_GAPS } from './xmlBounds';
import { openLiveZip, readLiveParts, ZipRejection, type ZipFailureCode } from './zipBounds';

export interface ArchiveBudget {
  outerEntries: number;
  totalEntries: number;
  declaredBytes: number;
  inflatedBytes: number;
}

export const createArchiveBudget = (): ArchiveBudget => ({ outerEntries: 0, totalEntries: 0, declaredBytes: 0, inflatedBytes: 0 });

export type ArchiveRefusal = 'archive_budget' | 'unsafe_name' | 'duplicate_name' | 'corrupt';
export type MemberRefusal = 'encrypted' | 'symlink' | 'nested_archive' | 'unsupported_type' | 'invalid_source' | 'directory';

interface MemberMetadata {
  path: string;
  declaredBytes: number;
  compressedBytes: number;
}

export type MemberOutcome = MemberMetadata & (
  | { ok: true; format: SourceFormat; bytes: Uint8Array; sha256: string; extraction?: Extraction }
  | { ok: false; reason: MemberRefusal }
);
export type ArchiveOutcome = { ok: true } | { ok: false; reason: ArchiveRefusal };

type MemberSource = Extract<MemberOutcome, { ok: true }>;
type MemberResult = Omit<MemberSource, keyof MemberMetadata> | { ok: false; reason: MemberRefusal };
type OfficeFormat = Extract<SourceFormat, 'docx' | 'xlsx'>;
type OfficeResult =
  | { ok: true; format: OfficeFormat; extraction: Extraction }
  | { ok: false; reason: 'archive_budget' | Exclude<MemberRefusal, 'directory'>; code: GapCode; detail: string };

const sourceBytes = DISCOVERY_LIMITS.packet.maxOriginalBytesPerSource;
const isPackagePart = (name: string) => /\.(xml|rels)$/i.test(name);
const pdfMagic = Buffer.from('%PDF-');
const zipMagic = [Buffer.from([0x50, 0x4b, 3, 4]), Buffer.from([0x50, 0x4b, 5, 6]), Buffer.from([0x50, 0x4b, 7, 8])];
const hasZipSignature = (bytes: Buffer) => zipMagic.some(magic => bytes.subarray(0, magic.length).equals(magic));
const hasPdfSignature = (bytes: Buffer) => bytes.subarray(0, pdfMagic.length).equals(pdfMagic);

function archiveBudgetFailure(code: ZipFailureCode): boolean {
  return code === 'too_many_entries' || code === 'archive_too_large' || code === 'entry_too_large';
}

function officeBudgetFailure(code: ZipFailureCode): OfficeResult {
  return { ok: false, reason: 'archive_budget', code: 'resource_limit', detail: 'zip:' + code };
}

async function readOffice(bytes: Uint8Array, budget: ArchiveBudget): Promise<OfficeResult> {
  if (bytes.byteLength > sourceBytes) return officeBudgetFailure('entry_too_large');
  const zip = await readLiveParts(bytes, budget, isPackagePart);
  if (zip.ok === false) {
    if (archiveBudgetFailure(zip.code)) return officeBudgetFailure(zip.code);
    if (zip.code === 'encrypted') {
      return { ok: false, reason: 'encrypted', code: 'encrypted', detail: 'zip:encrypted' };
    }
    if (zip.code === 'symlink' || zip.code === 'unsupported_compression') {
      return { ok: false, reason: zip.code === 'symlink' ? 'symlink' : 'unsupported_type',
        code: 'unsupported_content', detail: 'zip:' + zip.code };
    }
    return { ok: false, reason: 'nested_archive', code: 'unsupported_format', detail: 'zip:' + zip.code };
  }
  for (const part of zip.parts.values()) {
    const preflight = preflightLiveXml(part, LIVE_XML_LIMITS);
    if (preflight.ok === false) {
      return { ok: false, reason: 'invalid_source', code: XML_FAILURE_GAPS[preflight.code], detail: 'xml:' + preflight.code };
    }
  }
  try {
    const office = new OoxmlPackage(zip.parts, 'ooxml');
    await office.readRelationships();
    const type = await office.mainContentType(office.mainPart());
    const format = type !== undefined && WORD_MAIN_TYPES.has(type) ? 'docx'
      : type !== undefined && SPREADSHEET_MAIN_TYPES.has(type) ? 'xlsx' : null;
    if (format === null) return { ok: false, reason: 'nested_archive', code: 'unsupported_format', detail: 'ooxml:main_content_type_unsupported' };
    const extract = format === 'docx' ? extractDocxPackage : extractXlsxPackage;
    const extraction = await extract(zip.parts, zip.entries.map(entry => entry.name));
    if (!extraction.passages.length && !extraction.cells.length && extraction.gaps.length) {
      const { code, detail } = extraction.gaps[0];
      return { ok: false, reason: 'invalid_source', code, detail };
    }
    return { ok: true, format, extraction };
  } catch (error) {
    if (error instanceof OoxmlRejection) return { ok: false, reason: 'nested_archive', code: error.code, detail: error.detail };
    throw error;
  }
}

function textFormat(name: string): Extract<SourceFormat, 'txt' | 'md' | 'csv' | 'xml'> | null {
  const extension = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  return name.includes('.') && (extension === 'txt' || extension === 'md' || extension === 'csv' || extension === 'xml')
    ? extension : null;
}

function sourceMember(format: SourceFormat, bytes: Buffer, extraction?: Extraction): MemberResult {
  return {
    ok: true, format, bytes: Uint8Array.from(bytes), sha256: sha256Hex(bytes),
    ...(extraction === undefined ? {} : { extraction }),
  };
}

async function inspectMember(bytes: Buffer, format: ReturnType<typeof textFormat>, budget: ArchiveBudget): Promise<MemberResult> {
  if (hasPdfSignature(bytes)) return sourceMember('pdf', bytes);
  if (hasZipSignature(bytes)) {
    const result = await readOffice(bytes, budget);
    if (result.ok === true) return sourceMember(result.format, bytes, result.extraction);
    if (result.reason === 'archive_budget') throw new ZipRejection('archive_too_large');
    return { ok: false, reason: result.reason };
  }
  const decoded = decodeSourceText(bytes);
  const prefix = bytes.subarray(0, 6).toString('ascii');
  if (!format || !decoded.ok || decoded.text.includes('\0') || prefix === 'GIF87a' || prefix === 'GIF89a') {
    return { ok: false, reason: 'unsupported_type' };
  }
  const extraction = format === 'xml' ? extractXml(bytes, LIVE_XML_LIMITS)
    : format === 'csv' ? extractCsv(bytes) : extractText(format, bytes);
  if (!extraction.passages.length && !extraction.cells.length && extraction.gaps.length) {
    return { ok: false, reason: 'invalid_source' };
  }
  return sourceMember(format, bytes, extraction);
}

function metadataRefusal(directory: boolean, problem: ZipFailureCode | null): MemberRefusal | null {
  if (problem === 'encrypted' || problem === 'symlink') return problem;
  if (problem !== null) return 'unsupported_type';
  return directory ? 'directory' : null;
}

export async function readLiveArchive(
  bytes: Uint8Array, budget: ArchiveBudget, emit: (row: MemberOutcome) => void,
): Promise<ArchiveOutcome> {
  let zip: Awaited<ReturnType<typeof openLiveZip>> | undefined;
  try {
    zip = await openLiveZip(bytes, budget, true);
    for (const entry of zip.entries) {
      const metadata = { path: entry.name, declaredBytes: entry.declaredBytes, compressedBytes: entry.compressedBytes };
      const reason = metadataRefusal(entry.directory, entry.problem);
      if (reason !== null) {
        emit({ ...metadata, ok: false, reason });
        continue;
      }
      const format = textFormat(entry.name);
      const { data } = await entry.read(true, format === null ? prefix => hasZipSignature(prefix) || hasPdfSignature(prefix) : undefined);
      let result: MemberResult;
      try {
        result = data === null ? { ok: false, reason: 'unsupported_type' } : await inspectMember(data, format, budget);
      } catch (error) {
        if (error instanceof ZipRejection) throw error;
        result = { ok: false, reason: 'invalid_source' };
      }
      emit({ ...metadata, ...result });
    }
    return { ok: true };
  } catch (error) {
    if (error instanceof ZipRejection) {
      if (archiveBudgetFailure(error.code)) return { ok: false, reason: 'archive_budget' };
      if (error.code === 'unsafe_name' || error.code === 'duplicate_name') return { ok: false, reason: error.code };
    }
    return { ok: false, reason: 'corrupt' };
  } finally {
    zip?.close();
  }
}

export async function readLiveOoxml(bytes: Uint8Array, budget: ArchiveBudget): Promise<Extraction> {
  const source = await readOffice(bytes, budget);
  if (source.ok === true) return source.extraction;
  return gapExtraction('docx', 'blueprint-ooxml', '1.0.0', { code: source.code, detail: source.detail });
}
