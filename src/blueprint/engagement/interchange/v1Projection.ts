import isEqual from 'lodash/isEqual';
import { BlueprintSpecSchema, type BlueprintSpec } from '../../schema/blueprintSpec';
import { contentHash } from '../../v1ContentHash';
import type { EngagementDocument } from '../document';
import { buildContract, verifyV1Attachment, type Unsupported } from '../contract';

export interface ProjectionRow { v1Path: string; source: string; required: boolean }
/** Every v1 field, its authoritative engagement source and whether projection refuses when it is absent. */
export const V1_PROJECTION_TABLE: readonly ProjectionRow[] = [
  { v1Path: 'schemaVersion', source: 'literal 1', required: true },
  ...['id', 'name', 'version', 'customerRef', 'author', 'createdAt', 'evidenceLevel'].map(k => ({ v1Path: `metadata.${k}`, source: `technical.v1.metadata.${k} (explicit; never operator, current time, engagement ID or guessed)`, required: true })),
  { v1Path: 'goals', source: 'technical.v1.goals (min 1)', required: true },
  { v1Path: 'systems', source: 'technical.systems (active; legacy alias or engagement id; min 2)', required: true },
  { v1Path: 'integrationPaths', source: 'technical.transports (from/to via legacy refs or system aliases)', required: false },
  { v1Path: 'objects', source: 'technical.objects (system via legacy ref or alias; keyFields min 1)', required: false },
  { v1Path: 'ownership', source: 'technical.ownership (entity/owner/consumers via legacy refs or aliases; fieldOverrides literal)', required: false },
  { v1Path: 'mappings', source: 'technical.mappings (canonical fieldMappings min 1, goldenCases min 1; source/target via legacy refs or aliases)', required: false },
  { v1Path: 'transformations', source: 'technical.v1.transformations (inert literal)', required: false },
  { v1Path: 'exceptions', source: 'technical.v1.exceptions', required: false },
  { v1Path: 'approvals', source: 'technical.v1.approvals (never synthesized)', required: true },
  { v1Path: 'dlp', source: 'technical.v1.dlp (never synthesized)', required: true },
  { v1Path: 'testPlan', source: 'technical.v1.testPlan (acceptance min 1; tolerances.amountMinorUnits explicit, never synthesized)', required: true },
  { v1Path: 'adapterRequirements', source: 'technical.v1.adapterRequirements (system literal alias)', required: false },
  { v1Path: 'architecture', source: 'technical.architecture (summary, diagramText → diagramMermaid)', required: true },
  { v1Path: 'backlog', source: 'technical.v1.backlog', required: false },
  { v1Path: 'risks', source: 'scope.risks (active; legacy alias or engagement id; mitigation required)', required: false },
  { v1Path: 'blockers', source: 'technical.v1.blockers', required: false },
  { v1Path: 'openQuestions', source: 'technical.v1.openQuestions', required: false },
  { v1Path: 'exclusions', source: 'technical.v1.exclusions (literal; scope.exclusions are outside v1)', required: false },
  { v1Path: 'proposalInputs', source: 'technical.v1.proposalInputs (never synthesized)', required: true },
  { v1Path: 'outcomes', source: 'technical.v1.outcomes', required: false },
  { v1Path: 'systems[].edition', source: 'technical.systems[].edition (literal when present)', required: false },
  { v1Path: 'systems[].apiVersion', source: 'technical.systems[].apiVersion (literal when present)', required: false },
  { v1Path: 'integrationPaths[].product', source: 'technical.transports[].product (literal when present)', required: false },
  { v1Path: 'mappings[].fieldMappings[].defaultValue', source: 'technical.mappings[].fieldMappings[].defaultValue (entire JSON value)', required: false },
  { v1Path: 'mappings[].fieldMappings[].transformationConfig', source: 'technical.mappings[].fieldMappings[].transformationConfig (all canonical config fields, unchanged)', required: false },
  { v1Path: 'mappings[].fieldMappings[].cardinality', source: 'technical.mappings[].fieldMappings[].cardinality (complete aggregate or select_one variant)', required: false },
  { v1Path: 'mappings[].goldenCases[].input.id', source: 'technical.mappings[].goldenCases[].input.id (literal when present)', required: false },
  { v1Path: 'mappings[].goldenCases[].input.externalId', source: 'technical.mappings[].goldenCases[].input.externalId (literal when present)', required: false },
];
export const OUTSIDE_V1 = ['discovery', 'scope (except risks)', 'delivery', 'evidence', 'decisions', 'links', 'capabilities', 'technical.rules', 'technical.securityRequirements', 'technical.operatingNotes', 'technical.implementationNotes', 'technical.notApplicable', 'technical.importDispositions'];
export type V1ProjectionResult = { ok: true; spec: BlueprintSpec; hash: string; outsideV1: string[] } | { ok: false; unsupported: { path: string; reason: string }[] };

/** Full v1 projection = current technical records (P2A `buildContract`) plus the explicit, never-synthesized metadata, policies, test plan and proposal inputs. Handoff-only readiness rules are applied separately by `projectTechnicalContract`; a schema-valid v1 original can still round-trip without being handoff-ready. One `unsupported` list names every file-representation gap at once. */
export function projectToV1(doc: EngagementDocument): V1ProjectionResult {
  const u: Unsupported[] = []; const t = doc.technical; const v1 = t.v1;
  const metadata: Record<string, unknown> = {};
  for (const key of ['id', 'name', 'version', 'customerRef', 'author', 'createdAt', 'evidenceLevel'] as const) { const value = v1.metadata[key]; if (value === undefined) u.push({ path: `metadata.${key}`, reason: 'explicit technical metadata is missing; enter it consciously (never substituted)' }); else metadata[key] = value; }
  if (!v1.goals.length) u.push({ path: 'goals', reason: 'v1 requires at least one goal; none recorded in the technical contract draft' });
  if (t.systems.filter(s => s.status === 'active').length < 2) u.push({ path: 'systems', reason: 'v1 requires at least two systems' });
  if (!v1.approvals) u.push({ path: 'approvals', reason: 'approval policy is never synthesized; record it explicitly' });
  if (!v1.dlp) u.push({ path: 'dlp', reason: 'DLP policy is never synthesized; record it explicitly' });
  if (v1.testPlan.tolerances.amountMinorUnits === undefined) u.push({ path: 'testPlan.tolerances.amountMinorUnits', reason: 'a tolerance is never synthesized (no implicit zero); resolve the tolerance unknown first' });
  if (!v1.testPlan.acceptance.length) u.push({ path: 'testPlan.acceptance', reason: 'v1 requires at least one acceptance statement' });
  if (!v1.proposalInputs) u.push({ path: 'proposalInputs', reason: 'proposal inputs are never synthesized' });
  const contract = buildContract(doc, u);
  // v1 FILE requirements that are not handoff rules (optional in the contract): every system carries an evidence rung and every risk a mitigation.
  doc.technical.systems.filter(s => s.status === 'active').forEach((s, i) => { if (s.evidenceRung === undefined) u.push({ path: `systems[${i}].evidenceLevel`, reason: 'v1 requires an evidence rung per system (an imported assertion label, never inferred)' }); });
  doc.scope.risks.filter(r => r.status === 'active').forEach((r, i) => { if (r.mitigation === undefined) u.push({ path: `risks[${i}].mitigation`, reason: 'v1 requires a mitigation' }); });
  const raw = { schemaVersion: 1, metadata, ...contract, transformations: v1.transformations, approvals: v1.approvals, dlp: v1.dlp, testPlan: v1.testPlan, architecture: { summary: t.architecture.summary, diagramMermaid: t.architecture.diagramText }, openQuestions: v1.openQuestions, exclusions: v1.exclusions, proposalInputs: v1.proposalInputs };
  if (u.length) return { ok: false, unsupported: u };
  const parsed = BlueprintSpecSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, unsupported: parsed.error.issues.map(i => ({ path: i.path.join('.'), reason: i.message })) };
  return { ok: true, spec: parsed.data, hash: contentHash(parsed.data), outsideV1: [...OUTSIDE_V1] };
}
export function diffPaths(a: unknown, b: unknown, path = ''): string[] {
  if (Array.isArray(a) && Array.isArray(b)) { const out: string[] = []; for (let i = 0; i < Math.max(a.length, b.length); i++) for (const difference of diffPaths(a[i], b[i], `${path}[${i}]`)) out.push(difference); return out; }
  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) { const out: string[] = []; for (const k of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) for (const difference of diffPaths((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], path ? `${path}.${k}` : k)) out.push(difference); return out; }
  return isEqual(a, b) ? [] : [path || '$'];
}
export interface RoundTrip { faithful: boolean; differences: string[]; hash?: string; originalHash: string }
export function roundTripCheck(doc: EngagementDocument, attachmentId: string): RoundTrip {
  const attachment = doc.attachments.find(a => a.id === attachmentId);
  if (!attachment) return { faithful: false, differences: ['attachment not found'], originalHash: '' };
  const integrity = verifyV1Attachment(attachment);
  if (!integrity.ok) return { faithful: false, differences: integrity.errors, originalHash: attachment.sha256 };
  const projected = projectToV1(doc);
  if (projected.ok === false) return { faithful: false, differences: projected.unsupported.map(x => `${x.path}: ${x.reason}`), originalHash: attachment.sha256 };
  const differences = diffPaths(projected.spec, attachment.document);
  return { faithful: differences.length === 0 && projected.hash === attachment.sha256, differences, hash: projected.hash, originalHash: attachment.sha256 };
}
