import yauzl from 'yauzl';
import type { ArchiveBudget } from './liveArchive';
import { DISCOVERY_LIMITS, tightenParserLimit } from '../limits';

/**
 * Bounded, in-memory ZIP reading for OOXML originals (specification sections
 * 3 and 5). Entries are enumerated lazily; every name, flag, method and
 * declared size is checked before an entry is opened; and actual
 * decompressed bytes are counted as they stream, for excluded parts too.
 * Nothing is extracted to disk. A failure reports only a fixed code, never an
 * archive name or content.
 *
 * Yauzl runs with decodeStrings off (names are decoded and validated here,
 * so a backslash is rejected rather than silently rewritten) and with its own
 * size validation off (the counters below enforce the same equality with a
 * specific failure code).
 */
export const ZIP_FAILURE_CODES = [
  'too_many_entries', 'entry_too_large', 'archive_too_large', 'inflation_ratio', 'invalid_size',
  'unsafe_name', 'duplicate_name', 'encrypted', 'symlink', 'unsupported_compression', 'corrupt',
] as const;
export type ZipFailureCode = typeof ZIP_FAILURE_CODES[number];

export interface ZipLimits {
  maxEntries: number;
  maxEntryExpandedBytes: number;
  maxArchiveExpandedBytes: number;
  maxInflationRatio: number;
}

export interface ZipEntrySummary {
  name: string;
  expandedBytes: number;
  kept: boolean;
}

export type ZipReadResult =
  | { ok: true; parts: ReadonlyMap<string, Buffer>; entries: ZipEntrySummary[]; expandedBytes: number }
  | { ok: false; code: ZipFailureCode };

export type EntryNameCheck =
  | { ok: true; name: string; key: string; directory: boolean }
  | { ok: false; code: 'unsafe_name' };

/** Longest accepted entry name, in UTF-16 code units (structural bound; OOXML part names are short). */
export const MAX_ENTRY_NAME_CHARS = 512;

const FLAG_ENCRYPTED = 0x0001;
const FLAG_UTF8 = 0x0800;
const HOST_UNIX = 3;
const S_IFMT = 0o170000;
const S_IFLNK = 0o120000;

const utf8Decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/**
 * Decode and validate one raw entry name. Without the UTF-8 flag only ASCII is
 * accepted (CP437 and ASCII agree there). Rejects absolute, drive and UNC
 * names, backslashes, control characters, and empty, `.` or `..` segments. A
 * trailing slash marks a directory. The duplicate key folds NFC and ASCII case,
 * because OPC part names compare case-insensitively.
 */
export function checkEntryName(raw: Buffer, utf8Flag: boolean): EntryNameCheck {
  const unsafe = { ok: false, code: 'unsafe_name' } as const;
  let name: string;
  if (utf8Flag) {
    try {
      name = utf8Decoder.decode(raw);
    } catch {
      return unsafe;
    }
  } else {
    if (raw.some(byte => byte > 0x7e)) return unsafe;
    name = raw.toString('latin1');
  }
  if (name.length === 0 || name.length > MAX_ENTRY_NAME_CHARS) return unsafe;
  for (let index = 0; index < name.length; index += 1) {
    const code = name.charCodeAt(index);
    if (code < 0x20 || code === 0x7f || code === 0x5c) return unsafe;
  }
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) return unsafe;
  const directory = name.endsWith('/');
  const segments = (directory ? name.slice(0, -1) : name).split('/');
  if (segments.some(segment => segment === '' || segment === '.' || segment === '..')) return unsafe;
  return { ok: true, name, key: name.normalize('NFC').replace(/[A-Z]/g, letter => letter.toLowerCase()), directory };
}

/** Tests may tighten a limit; nothing can loosen the policy. */
function effectiveLimits(overrides: Partial<ZipLimits>): ZipLimits {
  const policy = DISCOVERY_LIMITS.zip;
  return {
    maxEntries: tightenParserLimit(overrides.maxEntries, policy.maxEntries),
    maxEntryExpandedBytes: tightenParserLimit(overrides.maxEntryExpandedBytes, policy.maxEntryExpandedBytes),
    maxArchiveExpandedBytes: tightenParserLimit(overrides.maxArchiveExpandedBytes, policy.maxArchiveExpandedBytes),
    maxInflationRatio: tightenParserLimit(overrides.maxInflationRatio, policy.maxInflationRatio),
  };
}

export class ZipRejection extends Error {
  constructor(readonly code: ZipFailureCode) {
    super(code);
  }
}

interface StreamedZipEntry {
  bytes: number;
  data: Buffer | null;
}

function openZip(buffer: Buffer): Promise<yauzl.ZipFile> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true, autoClose: false, decodeStrings: false, validateEntrySizes: false, strictFileNames: false }, (error, zipfile) => {
      if (error || !zipfile) reject(new ZipRejection('corrupt'));
      else resolve(zipfile);
    });
  });
}

/** Metadata checks for one entry, before it is opened. */
function checkEntryMetadata(entry: yauzl.Entry, directory: boolean, limits: ZipLimits): ZipFailureCode | null {
  if ((entry.generalPurposeBitFlag & FLAG_ENCRYPTED) !== 0) return 'encrypted';
  if ((entry.versionMadeBy >> 8) === HOST_UNIX && ((entry.externalFileAttributes >>> 16) & S_IFMT) === S_IFLNK) return 'symlink';
  if (entry.compressionMethod !== 0 && entry.compressionMethod !== 8) return 'unsupported_compression';
  const { compressedSize, uncompressedSize } = entry;
  if (directory) return uncompressedSize === 0 && compressedSize <= 2 ? null : 'invalid_size';
  if (uncompressedSize > limits.maxEntryExpandedBytes) return 'entry_too_large';
  if (entry.compressionMethod === 0 && compressedSize !== uncompressedSize) return 'invalid_size';
  if (compressedSize === 0) return uncompressedSize === 0 ? null : 'invalid_size';
  if (uncompressedSize / compressedSize > limits.maxInflationRatio) return 'inflation_ratio';
  return null;
}

/** Stream one entry, counting actual decompressed bytes against its declared size and the archive budget. */
function readEntry(
  zipfile: yauzl.ZipFile,
  entry: yauzl.Entry,
  keep: boolean,
  limits: ZipLimits,
  archiveBytesBefore: number,
  live?: { budget: ArchiveBudget; acceptPrefix?: (prefix: Buffer) => boolean },
): Promise<StreamedZipEntry> {
  return new Promise((resolve, reject) => {
    zipfile.openReadStream(entry, (error, stream) => {
      if (error || !stream) {
        reject(new ZipRejection('corrupt'));
        return;
      }
      const chunks: Buffer[] = [];
      const acceptPrefix = live?.acceptPrefix;
      const prefix = acceptPrefix ? Buffer.alloc(5) : undefined;
      let prefixBytes = 0;
      let actual = 0;
      let settled = false;
      const fail = (code: ZipFailureCode) => {
        if (settled) return;
        settled = true;
        stream.destroy();
        reject(new ZipRejection(code));
      };
      stream.on('data', (chunk: Buffer) => {
        if (settled) return;
        if (live) {
          if (chunk.length > limits.maxArchiveExpandedBytes - live.budget.inflatedBytes) return fail('archive_too_large');
          live.budget.inflatedBytes += chunk.length;
        }
        actual += chunk.length;
        if (actual > entry.uncompressedSize) return fail('invalid_size');
        if (actual > limits.maxEntryExpandedBytes) return fail('entry_too_large');
        if (archiveBytesBefore + actual > limits.maxArchiveExpandedBytes) return fail('archive_too_large');
        if (entry.compressedSize > 0 && actual / entry.compressedSize > limits.maxInflationRatio) return fail('inflation_ratio');
        if (prefix && acceptPrefix && prefixBytes < prefix.length) {
          prefixBytes += chunk.copy(prefix, prefixBytes, 0, prefix.length - prefixBytes);
          if (prefixBytes === prefix.length && !acceptPrefix(prefix)) {
            settled = true;
            stream.destroy();
            resolve({ bytes: actual, data: null });
            return;
          }
        }
        if (keep) chunks.push(chunk);
      });
      stream.on('error', () => fail('corrupt'));
      stream.on('end', () => {
        if (settled) return;
        settled = true;
        if (actual !== entry.uncompressedSize) reject(new ZipRejection('invalid_size'));
        else {
          const accepted = !prefix || !acceptPrefix || prefixBytes === prefix.length || acceptPrefix(prefix.subarray(0, prefixBytes));
          resolve({ bytes: actual, data: keep && accepted ? Buffer.concat(chunks, actual) : null });
        }
      });
    });
  });
}

function enumerateZip<T>(zipfile: yauzl.ZipFile, admit: (entry: yauzl.Entry) => T): Promise<T[]> {
  return new Promise((resolve, reject) => {
    const listed: T[] = [];
    zipfile.on('error', () => reject(new ZipRejection('corrupt')));
    zipfile.on('end', () => resolve(listed));
    zipfile.on('entry', (entry: yauzl.Entry) => {
      try {
        listed.push(admit(entry));
        zipfile.readEntry();
      } catch (error) {
        reject(error);
      }
    });
    zipfile.readEntry();
  });
}

/** Enumerate the whole central directory, checking every entry before any is opened. */
function enumerateEntries(zipfile: yauzl.ZipFile, limits: ZipLimits): Promise<{ entry: yauzl.Entry; name: string; directory: boolean }[]> {
  const keys = new Set<string>();
  let declaredTotal = 0;
  return enumerateZip(zipfile, entry => {
    const checked = checkEntryName(entry.fileName as unknown as Buffer, (entry.generalPurposeBitFlag & FLAG_UTF8) !== 0);
    if (!checked.ok) throw new ZipRejection('unsafe_name');
    if (keys.has(checked.key)) throw new ZipRejection('duplicate_name');
    keys.add(checked.key);
    const problem = checkEntryMetadata(entry, checked.directory, limits);
    if (problem) throw new ZipRejection(problem);
    declaredTotal += entry.uncompressedSize;
    if (declaredTotal > limits.maxArchiveExpandedBytes) throw new ZipRejection('archive_too_large');
    return { entry, name: checked.name, directory: checked.directory };
  });
}


/**
 * Read an archive completely into bounded memory. Phase one validates the
 * whole central directory (count, names, duplicates, flags, methods, declared
 * sizes and ratio); phase two streams every entry, counting actual bytes.
 * `keep` selects which parts are retained; every entry is still decompressed
 * and counted.
 */
export async function readBoundedZip(
  bytes: Uint8Array,
  keep: (name: string) => boolean,
  overrides: Partial<ZipLimits> = {},
): Promise<ZipReadResult> {
  const limits = effectiveLimits(overrides);
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let zipfile: yauzl.ZipFile | undefined;
  try {
    zipfile = await openZip(buffer);
    // Yauzl enumerates exactly the end-of-central-directory entry count, so this bounds every entry.
    if (zipfile.entryCount > limits.maxEntries) throw new ZipRejection('too_many_entries');
    const listed = await enumerateEntries(zipfile, limits);
    const parts = new Map<string, Buffer>();
    const entries: ZipEntrySummary[] = [];
    let actualTotal = 0;
    for (const { entry, name, directory } of listed) {
      if (directory) {
        entries.push({ name, expandedBytes: 0, kept: false });
        continue;
      }
      const retain = keep(name);
      const read = await readEntry(zipfile, entry, retain, limits, actualTotal);
      actualTotal += read.bytes;
      entries.push({ name, expandedBytes: read.bytes, kept: retain });
      if (read.data) parts.set(name, read.data);
    }
    return { ok: true, parts, entries, expandedBytes: actualTotal };
  } catch (error) {
    return { ok: false, code: error instanceof ZipRejection ? error.code : 'corrupt' };
  } finally {
    zipfile?.close();
  }
}

const MAX_LIVE_ENTRIES = 2_048;
const LIVE_ZIP_LIMITS: ZipLimits = { ...DISCOVERY_LIMITS.zip, maxInflationRatio: Number.POSITIVE_INFINITY };

interface LiveZipEntry {
  name: string;
  directory: boolean;
  compressedBytes: number;
  declaredBytes: number;
  problem: ZipFailureCode | null;
  read(keep: boolean, acceptPrefix?: (prefix: Buffer) => boolean): Promise<StreamedZipEntry>;
}

interface LiveZip {
  entries: LiveZipEntry[];
  close(): void;
}

/** The complete directory is admitted before a member can be opened. */
export async function openLiveZip(bytes: Uint8Array, budget: ArchiveBudget, outer: boolean): Promise<LiveZip> {
  const limits = outer ? { ...LIVE_ZIP_LIMITS, maxEntryExpandedBytes: DISCOVERY_LIMITS.packet.maxOriginalBytesPerSource }
    : LIVE_ZIP_LIMITS;
  if (Object.values(budget).some(value => !Number.isSafeInteger(value) || value < 0)) throw new ZipRejection('corrupt');
  if (budget.declaredBytes > limits.maxArchiveExpandedBytes || budget.inflatedBytes > limits.maxArchiveExpandedBytes) {
    throw new ZipRejection('archive_too_large');
  }
  const zipfile = await openZip(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  try {
    const count = zipfile.entryCount;
    if (count > limits.maxEntries || count > MAX_LIVE_ENTRIES - budget.totalEntries
      || (outer && count > limits.maxEntries - budget.outerEntries)) throw new ZipRejection('too_many_entries');
    budget.totalEntries += count;
    if (outer) budget.outerEntries += count;

    const keys = new Set<string>();
    const entries = await enumerateZip(zipfile, entry => {
      const named = checkEntryName(entry.fileName as unknown as Buffer, (entry.generalPurposeBitFlag & FLAG_UTF8) !== 0);
      if (!named.ok) throw new ZipRejection('unsafe_name');
      const name = named.name.normalize('NFC');
      const key = (named.directory ? name.slice(0, -1) : name).toLowerCase();
      if (keys.has(key)) throw new ZipRejection('duplicate_name');
      keys.add(key);
      if (entry.uncompressedSize > limits.maxEntryExpandedBytes) throw new ZipRejection('entry_too_large');
      if (entry.uncompressedSize > limits.maxArchiveExpandedBytes - budget.declaredBytes) throw new ZipRejection('archive_too_large');
      budget.declaredBytes += entry.uncompressedSize;
      const problem = checkEntryMetadata(entry, named.directory, limits);
      if (problem === 'invalid_size') throw new ZipRejection(problem);
      return {
        name,
        directory: named.directory,
        compressedBytes: entry.compressedSize,
        declaredBytes: entry.uncompressedSize,
        problem,
        async read(keep: boolean, acceptPrefix?: (prefix: Buffer) => boolean) {
          if (problem) throw new ZipRejection(problem);
          if (named.directory) return { bytes: 0, data: null };
          return readEntry(zipfile, entry, keep, limits, 0, { budget, acceptPrefix });
        },
      };
    });
    return { entries, close: () => zipfile.close() };
  } catch (error) {
    zipfile.close();
    throw error;
  }
}

export async function readLiveParts(
  bytes: Uint8Array, budget: ArchiveBudget, keep: (name: string) => boolean,
): Promise<ZipReadResult> {
  let zip: LiveZip | undefined;
  const before = budget.inflatedBytes;
  try {
    zip = await openLiveZip(bytes, budget, false);
    if (!zip.entries.some(entry => entry.name.toLowerCase() === '[content_types].xml')) {
      return { ok: false, code: 'corrupt' };
    }
    const problem = zip.entries.find(entry => entry.problem !== null)?.problem;
    if (problem) return { ok: false, code: problem };
    const parts = new Map<string, Buffer>();
    const entries: ZipEntrySummary[] = [];
    for (const entry of zip.entries) {
      const { bytes, data } = await entry.read(!entry.directory && keep(entry.name));
      if (data) parts.set(entry.name, data);
      entries.push({ name: entry.name, expandedBytes: bytes, kept: data !== null });
    }
    return { ok: true, parts, entries, expandedBytes: budget.inflatedBytes - before };
  } catch (error) {
    return { ok: false, code: error instanceof ZipRejection ? error.code : 'corrupt' };
  } finally {
    zip?.close();
  }
}
