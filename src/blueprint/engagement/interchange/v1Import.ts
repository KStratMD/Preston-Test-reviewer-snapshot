import { BlueprintSpecSchema } from '../../schema/blueprintSpec';
import { contentHash } from '../../v1ContentHash';
import { EngagementDocumentSchema, type EngagementDocument } from '../document';
import { createEngagement, type AuthoringDeps } from '../authoring';
import { MAX_DOCUMENT_BYTES, MAX_RECORDS, MAX_STRING_CHARS, checkJsonBoundsBounded } from '../bounds';
import { checkRawJsonKeys } from '../rawJson';
import { validateReferences } from '../references';
import { freezeHistory } from '../immutable';
import { normalizeV1, importV1FindingsV1, verifyV1Attachment } from '../contract';
import { canonicalize } from '../canonical';
import { detectFileFormat } from '../persistence';
import { checkDocumentBounds } from '../documentBounds';

export interface V1ImportReport { findings: string[]; warnings: string[]; executableValidation: 'not_run' }
export type ImportResult = { ok: true; document: EngagementDocument; report: V1ImportReport; attachmentId: string } | { ok: false; errors: string[] };

export async function importRawV1(rawUtf8Text: string, deps: AuthoringDeps): Promise<ImportResult> {
  try { return admitRawV1(rawUtf8Text, deps); }
  catch (error) { return { ok: false, errors: [`raw v1 import refused: ${error instanceof Error ? error.message : 'invalid input'}`] }; }
}
function admitRawV1(rawUtf8Text: string, deps: AuthoringDeps): ImportResult {
  if (typeof rawUtf8Text !== 'string') return { ok: false, errors: ['raw v1 import requires UTF-8 JSON text'] };
  if (Buffer.byteLength(rawUtf8Text, 'utf8') > MAX_DOCUMENT_BYTES) return { ok: false, errors: ['raw v1 file exceeds the 5 MiB limit'] };
  if (rawUtf8Text.startsWith('\ufeff')) return { ok: false, errors: ['raw v1 JSON must not contain a BOM'] };
  try { checkRawJsonKeys(rawUtf8Text); } catch (error) {
    if (error instanceof SyntaxError || (error instanceof Error && error.message === `raw JSON string exceeds ${MAX_STRING_CHARS} characters`)) JSON.parse(rawUtf8Text); // Preserve the native whole-input diagnostic when malformed.
    throw error;
  }
  const parsed: unknown = JSON.parse(rawUtf8Text);
  const bounds = checkJsonBoundsBounded(parsed); if (bounds.length) return { ok: false, errors: bounds };
  if (detectFileFormat(parsed) !== 'raw_v1') return { ok: false, errors: ['expected a raw v1 Blueprint document, not an envelope, engagement, tutorial or unknown format'] };
  const schema = BlueprintSpecSchema.safeParse(parsed);
  if (!schema.success) return { ok: false, errors: schema.error.issues.map(i => `${i.path.join('.')}: ${i.message}`) };
  // Exactly countIdentified for a fresh import: six converted collections,
  // five retained identified v1 arrays, and one immutable original attachment.
  const records = 1 + (['systems', 'integrationPaths', 'objects', 'ownership', 'mappings', 'risks', 'goals', 'exceptions', 'backlog', 'blockers', 'outcomes'] as const).reduce((n, key) => n + schema.data[key].length, 0);
  if (records > MAX_RECORDS) return { ok: false, errors: [`raw v1 import exceeds the ${MAX_RECORDS} identified records/links limit`] };
  if (canonicalize(schema.data) !== canonicalize(parsed)) return { ok: false, errors: ['v1 schema parsing would cause representational loss'] };
  const spec = normalizeV1(parsed); const findings = importV1FindingsV1(spec);
  const warnings: string[] = ['legacy evidenceLevel/evidence rungs are imported assertions, not new observations', 'executable validation was not run', 'Original stored in parsed-normalized form; raw legacy export JSON bytes may differ when source object keys were unsorted'];
  if (spec.transformations.length) warnings.push(`${spec.transformations.length} v1 transformations ${spec.transformations.length === 1 ? 'entry' : 'entries'} retained as an inert legacy declaration (not executed)`);
  const report: V1ImportReport = { findings, warnings, executableValidation: 'not_run' };
  const doc = createEngagement(deps, { title: spec.metadata.name, customerRef: spec.metadata.customerRef, profile: 'integration_design', responsibleStaffRole: '' });
  const first = <T extends { id: string; legacy?: { alias: string } }>(rows: T[], alias: string): string | undefined => rows.find(r => r.legacy?.alias === alias)?.id;
  const legacy = (alias: string, index: number, refs: Record<string, string | string[]> = {}) => ({ alias, index, refs });
  doc.technical.systems = spec.systems.map((s, index) => ({ id: deps.newId('sys'), status: 'active' as const, legacy: legacy(s.id, index), role: s.role, vendor: s.vendor, ...(s.edition !== undefined ? { edition: s.edition } : {}), ...(s.apiVersion !== undefined ? { apiVersion: s.apiVersion } : {}), authModel: s.authModel, evidenceRung: s.evidenceLevel }));
  const sys = (alias: string) => first(doc.technical.systems, alias);
  doc.technical.transports = spec.integrationPaths.map((p, index) => ({ id: deps.newId('tr'), status: 'active' as const, legacy: legacy(p.id, index, { from: p.from, to: p.to }), ...(sys(p.from) ? { fromSystemId: sys(p.from) } : {}), ...(sys(p.to) ? { toSystemId: sys(p.to) } : {}), owner: p.owner, ...(p.product !== undefined ? { product: p.product } : {}), squireRole: p.squireRole }));
  doc.technical.objects = spec.objects.map((o, index) => ({ id: deps.newId('obj'), status: 'active' as const, legacy: legacy(o.id, index, { system: o.system }), ...(sys(o.system) ? { systemId: sys(o.system) } : {}), apiObject: o.apiObject, keyFields: [...o.keyFields] }));
  const obj = (alias: string) => first(doc.technical.objects, alias);
  doc.technical.ownership = spec.ownership.map((o, index) => ({ id: deps.newId('own'), status: 'active' as const, legacy: { ...legacy(o.entity, index, { entity: o.entity, owner: o.owner, consumers: [...o.consumers] }), originalConsumerIds: o.consumers.map(alias => sys(alias) ?? null) }, ...(obj(o.entity) ? { objectId: obj(o.entity) } : {}), ...(sys(o.owner) ? { ownerSystemId: sys(o.owner) } : {}), consumerSystemIds: o.consumers.map(sys).filter((x): x is string => !!x), conflictPolicy: o.conflictPolicy, fieldOverrides: o.fieldOverrides.map(x => ({ field: x.field, owner: x.owner })) }));
  doc.technical.mappings = spec.mappings.map((m, index) => ({ id: deps.newId('map'), status: 'active' as const, legacy: legacy(m.id, index, { sourceObject: m.sourceObject, targetObject: m.targetObject }), ...(obj(m.sourceObject) ? { sourceObjectId: obj(m.sourceObject) } : {}), ...(obj(m.targetObject) ? { targetObjectId: obj(m.targetObject) } : {}), fieldMappings: structuredClone(m.fieldMappings), goldenCases: structuredClone(m.goldenCases), selectedForDelivery: false, testsApplicability: 'applicable' as const }));
  doc.scope.risks = spec.risks.map((r, index) => ({ id: deps.newId('risk'), status: 'active' as const, legacy: legacy(r.id, index), statement: r.statement, severity: r.severity, mitigation: r.mitigation }));
  doc.technical.architecture = { summary: spec.architecture.summary, diagramText: spec.architecture.diagramMermaid };
  doc.technical.v1 = { metadata: { ...spec.metadata }, goals: structuredClone(spec.goals), exceptions: structuredClone(spec.exceptions), approvals: { ...spec.approvals, roles: [...spec.approvals.roles] }, dlp: { ...spec.dlp, sensitiveFields: [...spec.dlp.sensitiveFields] }, testPlan: structuredClone(spec.testPlan), adapterRequirements: structuredClone(spec.adapterRequirements), backlog: structuredClone(spec.backlog), blockers: structuredClone(spec.blockers), openQuestions: [...spec.openQuestions], exclusions: [...spec.exclusions], proposalInputs: structuredClone(spec.proposalInputs), outcomes: structuredClone(spec.outcomes), transformations: structuredClone(spec.transformations) };
  const attachmentId = deps.newId('att');
  doc.attachments.push(Object.freeze({ id: attachmentId, kind: 'raw_v1_import' as const, importedAt: deps.now(), sha256: contentHash(spec), document: structuredClone(spec), findings: [...findings] }));
  const checked = EngagementDocumentSchema.safeParse(doc);
  if (!checked.success) return { ok: false, errors: checked.error.issues.map(i => `${i.path.join('.')}: ${i.message}`) };
  const refs = validateReferences(checked.data); if (refs.length) return { ok: false, errors: refs };
  const expandedBounds = checkDocumentBounds(checked.data); if (expandedBounds.length) return { ok: false, errors: expandedBounds };
  const imported = checked.data.attachments.find(a => a.id === attachmentId);
  if (!imported) return { ok: false, errors: ['imported original is unavailable for integrity verification'] };
  const integrity = verifyV1Attachment(imported); if (!integrity.ok) return { ok: false, errors: integrity.errors };
  return { ok: true, document: freezeHistory(checked.data), report, attachmentId }; // Codex R9 (importer path): Zod returns a clone, so the temporary freeze above is not enough; the shared invariant is applied to the document actually returned
}
