import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { EngagementDocument } from '../document';
import { PACKAGE_GENERATION_VERSION, verifyBaseline, verifyBaselineAttachments } from '../baselines';
import { verifyV1Attachment } from '../contract';
import { validateReferences } from '../references';
import { deriveReadiness, type TechnicalCheckResult, type ContractValidationResult } from '../readiness';
import { projectToV1 } from '../interchange/v1Projection';
import { projectBaseline, audienceProjectionDigest, CoveredContentSchema, PROJECTION_VERSION, TEMPLATE_VERSION, type Audience, type ProjectedPackageModel } from './projection';
import { buildDiscoveryBlocks, buildScopeProposalBlocks, buildTechnicalHandoffBlocks } from './blocks';
import { renderMarkdown } from './markdownWriter';
import { renderHtmlDocument } from './htmlWriter';

export const PACKAGE_ARTIFACTS = ['discovery.md', 'scope-proposal.md', 'technical-handoff.md', 'index.html', 'package-manifest.json'] as const;
export type ArtifactName = typeof PACKAGE_ARTIFACTS[number];
// Source: ceee6a8d20 — fixed text; ordinary API requests cannot select training.
export const TRAINING_NOTICE = 'Synthetic practice \u2014 not customer acceptance or runtime authority';
interface Digest { value: string; covers: string }
export interface PackageManifest {
  manifestVersion: 1; packageId: string; audience: Audience; profile: ProjectedPackageModel['profile']; baselineRef: string;
  generatorVersion: number; templateVersion: number; projectionVersion: number; generatedAt: string;
  audienceProjectionDigest: Digest; artifactChecksums: { name: Exclude<ArtifactName, 'package-manifest.json'>; sha256: string; bytes: number; covers: string }[];
  gapSummary: string[]; readinessSummary?: Record<string, string>; engagementId?: string; masterBaselineDigest?: Digest; v1ProjectionDigest?: Digest; v1ProjectionUnavailable?: string[]; outsideV1Contract?: string[];
}
export interface GeneratedPackage { artifacts: Record<ArtifactName, string>; manifest: PackageManifest; model: ProjectedPackageModel; audienceDigest: string }
/** Codex R15: callers supply only test evidence; readiness and the v1 projection are derived from the frozen snapshot inside generatePackage. */
export interface GenerateOptions { generatedAt: string; packageId: string; technicalChecks?: Record<string, TechnicalCheckResult>; contractValidation?: ContractValidationResult; training?: boolean }
const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
const CONTENT_ARTIFACTS = ['discovery.md', 'scope-proposal.md', 'technical-handoff.md', 'index.html'] as const;
const PackageId = z.string().regex(/^pkg_[a-f0-9]{8,32}$/);
const GeneratedAt = z.string().datetime({ precision: 3 }).refine(value => Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value);
const OptionsSchema = z.object({ generatedAt: GeneratedAt, packageId: PackageId, technicalChecks: z.unknown().optional(), contractValidation: z.unknown().optional(), training: z.boolean().optional() }).strict();
const DigestSchema = z.object({ value: z.string().regex(/^[a-f0-9]{64}$/), covers: z.string() }).strict();
const CommonManifest = z.object({
  manifestVersion: z.literal(1), packageId: PackageId, profile: z.enum(['business_only', 'integration_design']),
  generatorVersion: z.literal(PACKAGE_GENERATION_VERSION), templateVersion: z.literal(TEMPLATE_VERSION), projectionVersion: z.literal(PROJECTION_VERSION), generatedAt: GeneratedAt,
  audienceProjectionDigest: DigestSchema, gapSummary: z.array(z.string()),
  artifactChecksums: z.array(z.object({ name: z.enum(CONTENT_ARTIFACTS), sha256: z.string().regex(/^[a-f0-9]{64}$/), bytes: z.number().int().nonnegative(), covers: z.string() }).strict()).length(4),
});
const ManifestSchema = z.discriminatedUnion('audience', [
  CommonManifest.extend({ audience: z.literal('external_review'), baselineRef: z.string().regex(/^x-[a-f0-9]{12}$/) }).strict(),
  CommonManifest.extend({ audience: z.literal('internal_full'), baselineRef: z.string().regex(/^[a-z]+_[a-f0-9]{8,32}$/),
    engagementId: z.string().regex(/^[a-z]+_[a-f0-9]{8,32}$/), masterBaselineDigest: DigestSchema, readinessSummary: z.record(z.string(), z.string()),
    v1ProjectionDigest: DigestSchema.optional(), v1ProjectionUnavailable: z.array(z.string()).optional(), outsideV1Contract: z.array(z.string()).optional(),
  }).strict(),
]);

/** Checks exact artifact names and bytes against a parsed manifest. This proves
 * self-consistency only, never authenticity, approval or source identity.
 */
export function verifyPackage(artifacts: Record<string, string>, audience: Audience): { ok: boolean; errors: string[] } {
  const refused = { ok: false, errors: ['Package contents do not match a supported manifest for this audience.'] };
  try {
    if (audience !== 'internal_full' && audience !== 'external_review') return refused;
    const names = Object.keys(artifacts).sort();
    if (names.length !== PACKAGE_ARTIFACTS.length || names.some((name, i) => name !== [...PACKAGE_ARTIFACTS].sort()[i]) || names.some(name => typeof artifacts[name] !== 'string')) return refused;
    const parsed = ManifestSchema.safeParse(JSON.parse(artifacts['package-manifest.json']));
    if (!parsed.success || parsed.data.audience !== audience) return refused;
    const manifest = parsed.data;
    if (manifest.audience === 'internal_full' && (Boolean(manifest.v1ProjectionDigest) === Boolean(manifest.v1ProjectionUnavailable) || (manifest.v1ProjectionDigest && !manifest.outsideV1Contract))) return refused;
    if (new Set(manifest.artifactChecksums.map(a => a.name)).size !== CONTENT_ARTIFACTS.length) return refused;
    for (const record of manifest.artifactChecksums) if (record.sha256 !== sha(artifacts[record.name]) || record.bytes !== Buffer.byteLength(artifacts[record.name], 'utf8')) return refused;
    return { ok: true, errors: [] };
  } catch { return refused; }
}

/** The working document with every covered section replaced by the baseline's frozen content; history stays (acceptance targets this baseline), attachments are limited to those the snapshot digested. */
export function snapshotDocument(doc: EngagementDocument, baseline: EngagementDocument['history']['baselines'][number]): EngagementDocument {
  if (!verifyBaseline(baseline).ok) throw new Error('baseline integrity mismatch');
  projectBaseline(baseline, 'internal_full'); // strict baseline, covered profile and unambiguous identities
  const association = verifyBaselineAttachments(baseline, doc.attachments);
  if (!association.ok) throw new Error(association.errors.join('; '));
  const { attachmentDigests, ...covered } = CoveredContentSchema.parse(baseline.coveredContent);
  const attachments = attachmentDigests.map(ref => {
    const original = doc.attachments.find(a => a.id === ref.id);
    if (!original) throw new Error('recorded attachment is missing');
    return original;
  });
  const snapshot = { ...doc, ...covered, attachments };
  const references = validateReferences(snapshot); if (references.length) throw new Error(references.join('; '));
  return snapshot;
}
export function generatePackage(doc: EngagementDocument, baselineId: string, audience: Audience, opts: GenerateOptions): GeneratedPackage {
  const refusal = 'The review package cannot be generated from these inputs.';
  if (audience !== 'internal_full' && audience !== 'external_review') throw new Error(refusal);
  try {
    if (!OptionsSchema.safeParse(opts).success) throw new Error('invalid package generation options');
    return generateVerifiedPackage(doc, baselineId, audience, opts);
  } catch (error) {
    if (audience === 'internal_full') throw error;
    // eslint-disable-next-line preserve-caught-error -- External errors must not retain private causes or diagnostics.
    throw new Error(refusal);
  }
}
function generateVerifiedPackage(doc: EngagementDocument, baselineId: string, audience: Audience, opts: GenerateOptions): GeneratedPackage {
  // All originals and every sibling snapshot are checked before any writer runs.
  const attachmentIds = new Set<string>();
  for (const a of doc.attachments) {
    if (attachmentIds.has(a.id)) throw new Error('duplicate current attachment identity'); attachmentIds.add(a.id);
    const integrity = verifyV1Attachment(a); if (!integrity.ok) throw new Error(integrity.errors.join('; '));
  }
  const baselineIds = new Set<string>(); const baselineRefs = new Set<string>();
  for (const b of doc.history.baselines) {
    if (baselineIds.has(b.id) || baselineRefs.has(b.externalRef)) throw new Error('duplicate baseline identity');
    baselineIds.add(b.id); baselineRefs.add(b.externalRef);
    snapshotDocument(doc, b);
  }
  const baseline = doc.history.baselines.find(b => b.id === baselineId);
  if (!baseline) throw new Error(`baseline ${baselineId} not found`);
  const model = projectBaseline(baseline, audience); const audienceDigest = audienceProjectionDigest(model);
  const snapshot = snapshotDocument(doc, baseline);
  const documents = [
    { id: 'discovery', heading: 'Discovery', name: 'discovery.md' as const, blocks: buildDiscoveryBlocks(model, opts.generatedAt) },
    { id: 'scope-proposal', heading: 'Scope and proposal', name: 'scope-proposal.md' as const, blocks: buildScopeProposalBlocks(model, opts.generatedAt) },
    { id: 'technical-handoff', heading: 'Technical handoff', name: 'technical-handoff.md' as const, blocks: buildTechnicalHandoffBlocks(model, opts.generatedAt) },
  ];
  if (opts.training === true) for (const document of documents) {
    const heading = document.blocks.findIndex(block => block.kind === 'heading');
    document.blocks.splice(heading + 1, 0, { kind: 'note', text: TRAINING_NOTICE });
  }
  const artifacts = { 'discovery.md': '', 'scope-proposal.md': '', 'technical-handoff.md': '', 'index.html': '', 'package-manifest.json': '' } as Record<ArtifactName, string>;
  for (const d of documents) artifacts[d.name] = renderMarkdown(d.blocks);
  artifacts['index.html'] = renderHtmlDocument(`${model.title} · engagement package`, documents.map(d => ({ id: d.id, heading: d.heading, blocks: d.blocks })));
  const manifest: PackageManifest = {
    manifestVersion: 1, packageId: opts.packageId, audience, profile: model.profile, baselineRef: model.baselineRef,
    generatorVersion: PACKAGE_GENERATION_VERSION, templateVersion: TEMPLATE_VERSION, projectionVersion: PROJECTION_VERSION, generatedAt: opts.generatedAt,
    audienceProjectionDigest: { value: audienceDigest, covers: 'typed projected content, profile, audience, projection/template versions and external references; excludes generation time, artifact checksums, this manifest and readiness display' },
    artifactChecksums: CONTENT_ARTIFACTS.map(name => ({ name, sha256: sha(artifacts[name]), bytes: Buffer.byteLength(artifacts[name], 'utf8'), covers: 'exact UTF-8 bytes of this file; changes whenever generation inputs or time change' })),
    gapSummary: model.gaps,
  };
  if (audience === 'internal_full' && model.internal) {
    manifest.engagementId = model.internal.engagementId;
    manifest.masterBaselineDigest = { value: model.internal.masterDigest, covers: 'SHA-256 of the canonical covered engagement content of this baseline (all sections; excludes history and bookkeeping)' };
    // Snapshot-derived only: readiness of the frozen content (stale test results fall out through the design-digest comparison) and the frozen content's v1 projection.
    // Codex R22: readiness is evaluated for THIS baseline (its own acceptance context), never for whichever baseline happens to be newest.
    const readiness = deriveReadiness(snapshot, { baselineId, technicalChecks: opts.technicalChecks, contractValidation: opts.contractValidation, audienceDigestFor: (id, aud) => { const b = doc.history.baselines.find(x => x.id === id); return b ? audienceProjectionDigest(projectBaseline(b, aud)) : undefined; } });
    manifest.readinessSummary = { ...Object.fromEntries(Object.entries(readiness.stages).map(([k, v]) => [k, v.status])), evidence: 'derived from this frozen baseline; synthetic test results count only when their design digest matches the snapshot' };
    const v1 = projectToV1(snapshot);
    if (v1.ok === true) { manifest.v1ProjectionDigest = { value: v1.hash, covers: 'existing v1 contentHash of the v1 BlueprintSpec projection of THIS frozen baseline only; business, provenance and history content is outside its coverage' }; manifest.outsideV1Contract = v1.outsideV1; }
    else manifest.v1ProjectionUnavailable = v1.unsupported.map(u => `${u.path}: ${u.reason}`);
  }
  artifacts['package-manifest.json'] = JSON.stringify(manifest, null, 2) + '\n';
  return { artifacts, manifest, model, audienceDigest };
}
