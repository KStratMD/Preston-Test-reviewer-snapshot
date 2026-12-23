import { z } from 'zod';
import { MAX_DOCUMENT_BYTES } from '../bounds';
import type { EngagementDocument } from '../document';
import { PACKAGE_GENERATION_VERSION } from '../baselines';
import { readBoundedZip } from '../../discovery/extraction/zipBounds';
import { PACKAGE_ARTIFACTS, generatePackage, snapshotDocument, verifyPackage, type PackageManifest } from './generate';
import { PROJECTION_VERSION, TEMPLATE_VERSION, type Audience } from './projection';

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Deterministic stored-ZIP writer (method 0, UTF-8 names, zero external dependencies). */
export function buildStoredZip(files: Record<string, string | Uint8Array>): Buffer {
  const entries = Object.keys(files).sort().map(name => {
    const nameBytes = Buffer.from(name, 'utf8');
    const raw = files[name];
    const data = typeof raw === 'string' ? Buffer.from(raw, 'utf8') : Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
    return { nameBytes, data, crc: crc32(data) };
  });
  const localChunks: Buffer[] = [];
  const centralChunks: Buffer[] = [];
  let offset = 0;
  for (const { nameBytes, data, crc } of entries) {
    const local = Buffer.alloc(30 + nameBytes.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x0021, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    nameBytes.copy(local, 30);
    localChunks.push(local, data);

    const central = Buffer.alloc(46 + nameBytes.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x0021, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    nameBytes.copy(central, 46);
    centralChunks.push(central);
    offset += local.length + data.length;
  }
  const centralSize = centralChunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...localChunks, ...centralChunks, eocd]);
}

export type PackageAcceptanceVerification =
  | { kind: 'zip'; zipBase64: string }
  | { kind: 'manifest'; manifestJson: string };

export interface VerifyPackageOptions {
  training?: boolean;
}

export type PackageVerificationResult =
  | { ok: true; manifest: PackageManifest; audienceDigest: string; unverifiedManifestFields: readonly string[] }
  | { ok: false; code: 'package_audience_mismatch' | 'package_integrity_mismatch'; message: string; actualAudience?: Audience };

const AUDIENCE_LABELS: Record<Audience, string> = {
  internal_full: 'Internal',
  external_review: 'External review',
};

const PACKAGE_CONTENT_ARTIFACTS = ['discovery.md', 'scope-proposal.md', 'technical-handoff.md', 'index.html'] as const;
const StageStatusSchema = z.enum(['met', 'blocked', 'unavailable']);
const READINESS_EVIDENCE_NOTE = 'derived from this frozen baseline; synthetic test results count only when their design digest matches the snapshot';
const PackageManifestId = z.string().regex(/^pkg_[a-f0-9]{8,32}$/);
const PackageGeneratedAt = z.string().datetime({ precision: 3 }).refine(value => Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value);
const PackageDigestSchema = z.object({ value: z.string().regex(/^[a-f0-9]{64}$/), covers: z.string() }).strict();
const PackageCommonManifest = z.object({
  manifestVersion: z.literal(1),
  packageId: PackageManifestId,
  profile: z.enum(['business_only', 'integration_design']),
  generatorVersion: z.literal(PACKAGE_GENERATION_VERSION),
  templateVersion: z.literal(TEMPLATE_VERSION),
  projectionVersion: z.literal(PROJECTION_VERSION),
  generatedAt: PackageGeneratedAt,
  audienceProjectionDigest: PackageDigestSchema,
  gapSummary: z.array(z.string()),
  artifactChecksums: z.array(z.object({ name: z.enum(PACKAGE_CONTENT_ARTIFACTS), sha256: z.string().regex(/^[a-f0-9]{64}$/), bytes: z.number().int().nonnegative(), covers: z.string() }).strict()).length(4),
});
const PackageManifestVerifySchema = z.discriminatedUnion('audience', [
  PackageCommonManifest.extend({ audience: z.literal('external_review'), baselineRef: z.string().regex(/^x-[a-f0-9]{12}$/) }).strict(),
  PackageCommonManifest.extend({
    audience: z.literal('internal_full'),
    baselineRef: z.string().regex(/^[a-z]+_[a-f0-9]{8,32}$/),
    engagementId: z.string().regex(/^[a-z]+_[a-f0-9]{8,32}$/),
    masterBaselineDigest: PackageDigestSchema,
    readinessSummary: z.object({
      draft_preservable: StageStatusSchema,
      business_review_ready: StageStatusSchema,
      scope_acceptance_recorded: StageStatusSchema,
      technical_handoff_ready: StageStatusSchema,
      platform_preparation: StageStatusSchema,
      evidence: z.literal(READINESS_EVIDENCE_NOTE),
    }).strict(),
    v1ProjectionDigest: PackageDigestSchema.optional(),
    v1ProjectionUnavailable: z.array(z.string()).optional(),
    outsideV1Contract: z.array(z.string()).optional(),
  }).strict(),
]);

function detectClaimedAudienceMismatch(rawManifest: string, claimedAudience: Audience): PackageVerificationResult | null {
  try {
    const parsed: unknown = JSON.parse(rawManifest);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const rawAudience = (parsed as { audience?: unknown }).audience;
    if ((rawAudience === 'internal_full' || rawAudience === 'external_review') && rawAudience !== claimedAudience) {
      return {
        ok: false,
        code: 'package_audience_mismatch',
        actualAudience: rawAudience,
        message: `Package audience mismatch: this package was generated for ${AUDIENCE_LABELS[rawAudience]}, not ${AUDIENCE_LABELS[claimedAudience]}. Regenerate the package for the intended audience before recording acceptance.`,
      };
    }
  } catch { /* fall through to integrity check */ }
  return null;
}

function decodeZipEntryName(rawName: Buffer, utf8Flag: boolean): string | null {
  if (utf8Flag) {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(rawName);
    } catch {
      return null;
    }
  }
  for (let i = 0; i < rawName.length; i++) if (rawName[i] >= 0x80) return null;
  return rawName.toString('ascii');
}

function verifyZipCrc32(bytes: Buffer, parts: ReadonlyMap<string, Buffer>): boolean {
  if (bytes.length < 22) return false;
  const eocdOffset = bytes.length - 22;
  if (bytes.readUInt32LE(eocdOffset) !== 0x06054b50 || bytes.readUInt16LE(eocdOffset + 20) !== 0) return false;
  const diskNum = bytes.readUInt16LE(eocdOffset + 4);
  const cdDisk = bytes.readUInt16LE(eocdOffset + 6);
  const entriesDisk = bytes.readUInt16LE(eocdOffset + 8);
  const entriesTotal = bytes.readUInt16LE(eocdOffset + 10);
  const cdSize = bytes.readUInt32LE(eocdOffset + 12);
  const cdOffset = bytes.readUInt32LE(eocdOffset + 16);
  if (diskNum !== 0 || cdDisk !== 0 || entriesDisk !== entriesTotal) return false;
  if (entriesTotal === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) return false;
  if (entriesTotal !== parts.size || cdOffset + cdSize !== eocdOffset) return false;

  const cdEnd = cdOffset + cdSize;
  const seen = new Set<string>();
  const spans: { start: number; end: number }[] = [];
  let cursor = cdOffset;
  for (let i = 0; i < entriesTotal; i++) {
    if (cursor + 46 > cdEnd || bytes.readUInt32LE(cursor) !== 0x02014b50) return false;
    const flags = bytes.readUInt16LE(cursor + 8);
    const method = bytes.readUInt16LE(cursor + 10);
    const cdCrc = bytes.readUInt32LE(cursor + 16);
    const cdComp = bytes.readUInt32LE(cursor + 20);
    const cdUncomp = bytes.readUInt32LE(cursor + 24);
    const nameLen = bytes.readUInt16LE(cursor + 28);
    const extraLen = bytes.readUInt16LE(cursor + 30);
    const commentLen = bytes.readUInt16LE(cursor + 32);
    const localOffset = bytes.readUInt32LE(cursor + 42);
    if (cursor + 46 + nameLen + extraLen + commentLen > cdEnd) return false;

    const rawName = bytes.subarray(cursor + 46, cursor + 46 + nameLen);
    const name = decodeZipEntryName(rawName, (flags & 0x0800) !== 0);
    if (!name || seen.has(name)) return false;
    const part = parts.get(name);
    if (!part) return false;
    seen.add(name);

    const actualCrc = crc32(part);
    if (cdCrc !== actualCrc || cdUncomp !== part.length) return false;

    if (localOffset + 30 > cdOffset || bytes.readUInt32LE(localOffset) !== 0x04034b50) return false;
    const lfhFlags = bytes.readUInt16LE(localOffset + 6);
    const lfhMethod = bytes.readUInt16LE(localOffset + 8);
    const lfhCrc = bytes.readUInt32LE(localOffset + 14);
    const lfhComp = bytes.readUInt32LE(localOffset + 18);
    const lfhUncomp = bytes.readUInt32LE(localOffset + 22);
    const lfhNameLen = bytes.readUInt16LE(localOffset + 26);
    const lfhExtraLen = bytes.readUInt16LE(localOffset + 28);
    const localDataStart = localOffset + 30 + lfhNameLen + lfhExtraLen;
    if (localDataStart + cdComp > cdOffset || lfhMethod !== method || flags !== lfhFlags || (flags & 0x0001) !== 0 || lfhNameLen !== nameLen) {
      return false;
    }
    if (!bytes.subarray(localOffset + 30, localOffset + 30 + lfhNameLen).equals(rawName)) return false;

    let entryEnd: number;
    if ((lfhFlags & 0x0008) === 0) {
      if (lfhCrc !== actualCrc || lfhComp !== cdComp || lfhUncomp !== part.length) return false;
      entryEnd = localDataStart + cdComp;
    } else {
      const ddStart = localDataStart + cdComp;
      const matchesSigned = ddStart + 16 <= cdOffset
        && bytes.readUInt32LE(ddStart) === 0x08074b50
        && bytes.readUInt32LE(ddStart + 4) === actualCrc
        && bytes.readUInt32LE(ddStart + 8) === cdComp
        && bytes.readUInt32LE(ddStart + 12) === part.length;
      if (matchesSigned) {
        entryEnd = ddStart + 16;
      } else {
        const matchesUnsigned = ddStart + 12 <= cdOffset
          && bytes.readUInt32LE(ddStart) === actualCrc
          && bytes.readUInt32LE(ddStart + 4) === cdComp
          && bytes.readUInt32LE(ddStart + 8) === part.length;
        if (!matchesUnsigned) return false;
        entryEnd = ddStart + 12;
      }
    }
    spans.push({ start: localOffset, end: entryEnd });
    cursor += 46 + nameLen + extraLen + commentLen;
  }
  if (cursor !== cdEnd || seen.size !== parts.size || spans.length !== entriesTotal || spans.length === 0) return false;
  spans.sort((a, b) => a.start - b.start);
  if (spans[0].start !== 0) return false;
  for (let i = 1; i < spans.length; i++) if (spans[i].start !== spans[i - 1].end) return false;
  return spans[spans.length - 1].end === cdOffset;
}

function arraysEqual(a?: readonly string[], b?: readonly string[]): boolean {
  if (!a && !b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((value, index) => value === b[index]);
}

function checksumsEqual(
  actual: PackageManifest['artifactChecksums'],
  expected: PackageManifest['artifactChecksums'],
): boolean {
  if (actual.length !== expected.length) return false;
  const expectedByName = new Map(expected.map(item => [item.name, item]));
  if (new Set(actual.map(item => item.name)).size !== expectedByName.size) return false;
  return actual.every(item => {
    const target = expectedByName.get(item.name);
    return Boolean(target && target.sha256 === item.sha256 && target.bytes === item.bytes && target.covers === item.covers);
  });
}

/**
 * Verifies a reviewer-supplied package ZIP or package-manifest.json against a baseline's regenerated package outputs,
 * deterministic manifest fields, and projection digest with zero overrides. Session-ephemeral `internal_full` readiness
 * stages (`scope_acceptance_recorded`, `technical_handoff_ready`, `platform_preparation`) are schema-checked and reported
 * in `unverifiedManifestFields`.
 */
export async function verifyPackageForAcceptance(
  doc: EngagementDocument,
  baselineId: string,
  claimedAudience: Audience,
  verification: PackageAcceptanceVerification,
  options: VerifyPackageOptions = {},
): Promise<PackageVerificationResult> {
  const integrityFailure: PackageVerificationResult = {
    ok: false,
    code: 'package_integrity_mismatch',
    message: 'Package integrity check failed: the package or manifest does not match this baseline and intended audience. Regenerate and inspect the package before recording acceptance.',
  };
  if (claimedAudience !== 'internal_full' && claimedAudience !== 'external_review') return integrityFailure;
  const baseline = doc.history.baselines.find(b => b.id === baselineId);
  if (!baseline) return integrityFailure;

  let manifest: PackageManifest;
  let zipArtifacts: Record<string, string> | null = null;
  if (verification.kind === 'zip') {
    const encoded = verification.zipBase64;
    if (typeof encoded !== 'string' || encoded.length === 0 || encoded.length > 4 * Math.ceil(MAX_DOCUMENT_BYTES / 3)) return integrityFailure;
    if (encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) return integrityFailure;
    const bytes = Buffer.from(encoded, 'base64');
    if (bytes.length === 0 || bytes.length > MAX_DOCUMENT_BYTES || bytes.toString('base64') !== encoded) return integrityFailure;
    const unzipped = await readBoundedZip(bytes, () => true, {
      maxEntries: PACKAGE_ARTIFACTS.length,
      maxEntryExpandedBytes: MAX_DOCUMENT_BYTES,
      maxArchiveExpandedBytes: MAX_DOCUMENT_BYTES,
    });
    if (!unzipped.ok || unzipped.parts.size !== PACKAGE_ARTIFACTS.length) return integrityFailure;
    if (unzipped.entries.some(entry => entry.name.endsWith('/'))) return integrityFailure;
    if (!verifyZipCrc32(bytes, unzipped.parts)) return integrityFailure;
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const artifacts: Record<string, string> = {};
    for (const name of PACKAGE_ARTIFACTS) {
      const part = unzipped.parts.get(name);
      if (!part) return integrityFailure;
      if (part.length >= 3 && part[0] === 0xef && part[1] === 0xbb && part[2] === 0xbf) return integrityFailure;
      try {
        artifacts[name] = decoder.decode(part);
      } catch {
        return integrityFailure;
      }
    }
    const mismatch = detectClaimedAudienceMismatch(artifacts['package-manifest.json'], claimedAudience);
    if (mismatch) return mismatch;
    if (!verifyPackage(artifacts, claimedAudience).ok) return integrityFailure;
    let parsedManifestJson: unknown;
    try {
      parsedManifestJson = JSON.parse(artifacts['package-manifest.json']);
    } catch {
      return integrityFailure;
    }
    const parsed = PackageManifestVerifySchema.safeParse(parsedManifestJson);
    if (!parsed.success || parsed.data.audience !== claimedAudience) return integrityFailure;
    manifest = parsed.data;
    zipArtifacts = artifacts;
  } else {
    const raw = verification.manifestJson;
    if (typeof raw !== 'string' || Buffer.byteLength(raw, 'utf8') > MAX_DOCUMENT_BYTES) return integrityFailure;
    const mismatch = detectClaimedAudienceMismatch(raw, claimedAudience);
    if (mismatch) return mismatch;
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(raw);
    } catch {
      return integrityFailure;
    }
    const parsed = PackageManifestVerifySchema.safeParse(parsedJson);
    if (!parsed.success || parsed.data.audience !== claimedAudience) return integrityFailure;
    manifest = parsed.data;
    if (new Set(manifest.artifactChecksums.map(a => a.name)).size !== PACKAGE_CONTENT_ARTIFACTS.length) return integrityFailure;
  }

  if (manifest.audience === 'internal_full' && (Boolean(manifest.v1ProjectionDigest) === Boolean(manifest.v1ProjectionUnavailable) || (manifest.v1ProjectionDigest && !manifest.outsideV1Contract))) {
    return integrityFailure;
  }

  let expected: ReturnType<typeof generatePackage>;
  try {
    expected = generatePackage(doc, baselineId, claimedAudience, {
      generatedAt: manifest.generatedAt,
      packageId: manifest.packageId,
      ...(options.training ? { training: true } : {}),
    });
  } catch {
    return integrityFailure;
  }

  if (manifest.audience !== expected.manifest.audience) return integrityFailure;
  if (manifest.baselineRef !== expected.manifest.baselineRef || manifest.profile !== expected.manifest.profile) return integrityFailure;
  if (manifest.audienceProjectionDigest.value !== expected.audienceDigest || manifest.audienceProjectionDigest.covers !== expected.manifest.audienceProjectionDigest.covers) {
    return integrityFailure;
  }
  if (!arraysEqual(manifest.gapSummary, expected.manifest.gapSummary)) return integrityFailure;
  if (!checksumsEqual(manifest.artifactChecksums, expected.manifest.artifactChecksums)) return integrityFailure;

  if (manifest.audience === 'internal_full') {
    if (
      manifest.engagementId !== expected.manifest.engagementId
      || manifest.masterBaselineDigest?.value !== expected.manifest.masterBaselineDigest?.value
      || manifest.masterBaselineDigest?.covers !== expected.manifest.masterBaselineDigest?.covers
      || manifest.readinessSummary?.draft_preservable !== expected.manifest.readinessSummary?.draft_preservable
      || manifest.readinessSummary?.business_review_ready !== expected.manifest.readinessSummary?.business_review_ready
      || manifest.v1ProjectionDigest?.value !== expected.manifest.v1ProjectionDigest?.value
      || manifest.v1ProjectionDigest?.covers !== expected.manifest.v1ProjectionDigest?.covers
      || !arraysEqual(manifest.v1ProjectionUnavailable, expected.manifest.v1ProjectionUnavailable)
      || !arraysEqual(manifest.outsideV1Contract, expected.manifest.outsideV1Contract)
    ) {
      return integrityFailure;
    }
  }

  if (zipArtifacts) {
    for (const name of PACKAGE_CONTENT_ARTIFACTS) {
      if (zipArtifacts[name] !== expected.artifacts[name]) return integrityFailure;
    }
  }

  return {
    ok: true,
    manifest,
    audienceDigest: expected.audienceDigest,
    unverifiedManifestFields: claimedAudience === 'internal_full'
      ? ['readinessSummary.scope_acceptance_recorded', 'readinessSummary.technical_handoff_ready', 'readinessSummary.platform_preparation']
      : [],
  };
}
