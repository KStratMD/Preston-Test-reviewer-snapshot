import { z } from 'zod';
import { BlueprintSpecSchema, type BlueprintSpec } from '../schema/blueprintSpec';
import type { EngagementDocument } from './document';
import { canonicalize, digestCanonical } from './canonical';
import { sortKeys } from './serialize';
import { contentHash } from '../v1ContentHash';
import { checkJsonBounds } from './bounds';
import { validateMappingSet } from '../../domain/mapping/MappingContract';

/** The technical contract: the v1 fields whose values come from technical records and literal v1 arrays. Metadata, approvals, DLP, test plan, proposal inputs, architecture and free-text lists are outside it: they are never synthesized and never gate readiness. Two v1 FILE requirements are optional here because spec §5 does not make them handoff rules: a system's evidence rung (an imported assertion label) and a risk's mitigation; `projectToV1` still refuses a file without them. */
const S = BlueprintSpecSchema.shape;
// Element schemas only: the v1 FILE minimums (at least one goal, two systems, ...) are enforced by `projectToV1`, not by the contract, so an authored draft with no v1 goals still states its contract (found by executing the readiness tests).
export const TechnicalContractSchema = z.object({ systems: z.array(S.systems.element.partial({ evidenceLevel: true })), integrationPaths: z.array(S.integrationPaths.element), objects: z.array(S.objects.element), ownership: z.array(S.ownership.element), mappings: z.array(S.mappings.element), risks: z.array(S.risks.element.partial({ mitigation: true })), goals: z.array(S.goals.element), backlog: z.array(S.backlog.element), blockers: z.array(S.blockers.element), outcomes: z.array(S.outcomes.element), exceptions: z.array(S.exceptions.element), adapterRequirements: z.array(S.adapterRequirements.element) }).strict();
export type TechnicalContract = z.infer<typeof TechnicalContractSchema>;
export interface Unsupported { path: string; reason: string }
export type ContractProjection = { ok: true; contract: TechnicalContract; digest: string } | { ok: false; unsupported: Unsupported[] };

type Aliased = { id: string; status: string; legacy?: { alias: string; refs: Record<string, string | string[]> } };
export const aliasOf = (row: Aliased): string => row.legacy?.alias ?? row.id;
/** Original reference string when the current target is still the row it resolved to (or unresolved); the target alias after an edit. */
export function emitRef(rows: Aliased[], retainedRows: Aliased[], originalAliases: ReadonlySet<string>, currentId: string | undefined, legacyRef: string | undefined, path: string, unsupported: Unsupported[], explicitlyEdited = false): string {
  if (currentId === undefined) {
    if (explicitlyEdited) { unsupported.push({ path, reason: 'reference was explicitly cleared' }); return ''; }
    if (legacyRef !== undefined && !originalAliases.has(legacyRef) && !retainedRows.some(r => aliasOf(r) === legacyRef)) return legacyRef;
    unsupported.push({ path, reason: legacyRef === undefined ? 'reference is not selected' : 'reference binding is absent but its legacy alias identifies a retained or imported target' });
    return '';
  }
  const target = rows.find(r => r.id === currentId);
  if (!target) { unsupported.push({ path, reason: `reference ${currentId} does not resolve` }); return ''; }
  const alias = aliasOf(target);
  if (rows.find(r => aliasOf(r) === alias)?.id !== currentId) { unsupported.push({ path, reason: 'selected reference cannot be represented unambiguously by its v1 alias' }); return ''; }
  return legacyRef !== undefined && target.legacy?.alias === legacyRef ? legacyRef : aliasOf(target);
}
const sameIds = (a: unknown[], b: unknown[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);
/** Builds the raw contract, appending every unsupported path to `unsupported`; the full v1 projector shares the list so one refusal names every gap at once. Handoff-only rules belong in `projectTechnicalContract`, so schema-valid originals remain projectable as v1 files. */
export function buildContract(doc: EngagementDocument, unsupported: Unsupported[]): Record<keyof TechnicalContract, unknown> {
  const u = unsupported; const t = doc.technical; const v1 = t.v1; const active = <T extends { status: string }>(l: T[]) => l.filter(r => r.status === 'active');
  const systems = active(t.systems); const objects = active(t.objects); const sysRows = systems as Aliased[]; const objRows = objects as Aliased[];
  const allSysRows = t.systems as Aliased[]; const allObjRows = t.objects as Aliased[];
  const originalSystems = new Set<string>(); const originalObjects = new Set<string>();
  doc.attachments.forEach((attachment, i) => {
    if (attachment.kind !== 'raw_v1_import') return;
    if (!verifyV1Attachment(attachment).ok) { u.push({ path: `attachments[${i}]`, reason: 'imported original integrity cannot be verified' }); return; }
    const original = attachment.document as BlueprintSpec; // verified by the frozen attachment gate above
    original.systems.forEach(row => originalSystems.add(row.id));
    original.objects.forEach(row => originalObjects.add(row.id));
  });
  return {
    systems: systems.map((s, i) => { if (s.role === undefined || s.vendor === undefined || s.authModel === undefined) u.push({ path: `systems[${i}]`, reason: 'role, vendor and authModel are required' }); return { id: aliasOf(s), role: s.role, vendor: s.vendor, ...(s.edition !== undefined ? { edition: s.edition } : {}), ...(s.apiVersion !== undefined ? { apiVersion: s.apiVersion } : {}), authModel: s.authModel, ...(s.evidenceRung !== undefined ? { evidenceLevel: s.evidenceRung } : {}) }; }),
    integrationPaths: active(t.transports).map((p, i) => ({ id: aliasOf(p), from: emitRef(sysRows, allSysRows, originalSystems, p.fromSystemId, p.legacy?.refs.from as string | undefined, `integrationPaths[${i}].from`, u, p.legacy?.editedRefFields?.includes('fromSystemId')), to: emitRef(sysRows, allSysRows, originalSystems, p.toSystemId, p.legacy?.refs.to as string | undefined, `integrationPaths[${i}].to`, u, p.legacy?.editedRefFields?.includes('toSystemId')), owner: p.owner, ...(p.product !== undefined ? { product: p.product } : {}), squireRole: p.squireRole })),
    objects: objects.map((o, i) => { if (!o.keyFields.length) u.push({ path: `objects[${i}].keyFields`, reason: 'v1 requires at least one key field' }); return { id: aliasOf(o), system: emitRef(sysRows, allSysRows, originalSystems, o.systemId, o.legacy?.refs.system as string | undefined, `objects[${i}].system`, u, o.legacy?.editedRefFields?.includes('systemId')), apiObject: o.apiObject, keyFields: o.keyFields }; }),
    ownership: active(t.ownership).map((o, i) => {
      const legacyRef = o.legacy?.refs.consumers;
      if (legacyRef !== undefined && !Array.isArray(legacyRef)) u.push({ path: `ownership[${i}].consumers`, reason: 'legacy consumers reference must be a list' });
      const legacyConsumers = Array.isArray(legacyRef) ? legacyRef : undefined;
      const sameConsumers = legacyConsumers !== undefined && !o.legacy?.consumerSelectionEdited && sameIds(legacyConsumers.map(a => t.systems.find(r => r.legacy?.alias === a)?.id).filter(Boolean), o.consumerSystemIds);
      return { entity: emitRef(objRows, allObjRows, originalObjects, o.objectId, o.legacy?.refs.entity as string | undefined, `ownership[${i}].entity`, u, o.legacy?.editedRefFields?.includes('objectId')), owner: emitRef(sysRows, allSysRows, originalSystems, o.ownerSystemId, o.legacy?.refs.owner as string | undefined, `ownership[${i}].owner`, u, o.legacy?.editedRefFields?.includes('ownerSystemId')), consumers: sameConsumers ? legacyConsumers.map((alias, j) => emitRef(sysRows, allSysRows, originalSystems, t.systems.find(r => r.legacy?.alias === alias)?.id, alias, `ownership[${i}].consumers[${j}]`, u)) : o.consumerSystemIds.map((id, j) => emitRef(sysRows, allSysRows, originalSystems, id, undefined, `ownership[${i}].consumers[${j}]`, u)), conflictPolicy: o.conflictPolicy, fieldOverrides: o.fieldOverrides };
    }),
    mappings: active(t.mappings).map((m, i) => { if (!m.fieldMappings.length) u.push({ path: `mappings[${i}].fieldMappings`, reason: 'v1 requires at least one field mapping' }); if (!m.goldenCases.length) u.push({ path: `mappings[${i}].goldenCases`, reason: 'v1 requires at least one golden case' }); return { id: aliasOf(m), sourceObject: emitRef(objRows, allObjRows, originalObjects, m.sourceObjectId, m.legacy?.refs.sourceObject as string | undefined, `mappings[${i}].sourceObject`, u, m.legacy?.editedRefFields?.includes('sourceObjectId')), targetObject: emitRef(objRows, allObjRows, originalObjects, m.targetObjectId, m.legacy?.refs.targetObject as string | undefined, `mappings[${i}].targetObject`, u, m.legacy?.editedRefFields?.includes('targetObjectId')), fieldMappings: m.fieldMappings, goldenCases: m.goldenCases }; }),
    risks: active(doc.scope.risks).map(r => ({ id: aliasOf(r), statement: r.statement, ...(r.mitigation !== undefined ? { mitigation: r.mitigation } : {}), severity: r.severity })),
    goals: v1.goals, backlog: v1.backlog, blockers: v1.blockers, outcomes: v1.outcomes, exceptions: v1.exceptions, adapterRequirements: v1.adapterRequirements,
  };
}
/** The current contract, or every reason it cannot be stated yet. Never synthesizes a value. */
export function projectTechnicalContract(doc: EngagementDocument): ContractProjection {
  const u: Unsupported[] = []; const raw = buildContract(doc, u);
  doc.technical.objects.filter(o => o.status === 'active').forEach((o, i) => {
    if (o.keyFields.some(key => !key.trim())) u.push({ path: `objects[${i}].keyFields`, reason: 'technical handoff requires nonblank key fields; the external key is missing or incomplete' });
  });
  if (u.length) return { ok: false, unsupported: u };
  const parsed = TechnicalContractSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, unsupported: parsed.error.issues.map(i => ({ path: i.path.join('.'), reason: i.message })) };
  return { ok: true, contract: parsed.data, digest: digestCanonical(parsed.data) };
}
/** Current technical-contract findings for readiness. Historical imports use the independently frozen v1 rule set below. */
export function semanticFindings(spec: TechnicalContract): string[] {
  const f: string[] = [];
  for (const c of ['systems', 'objects', 'mappings', 'integrationPaths', 'goals', 'backlog', 'risks', 'blockers', 'outcomes', 'exceptions'] as const) { const seen = new Set<string>(); for (const e of spec[c]) { if (seen.has(e.id)) f.push(`${c}: duplicate id ${e.id}`); seen.add(e.id); } }
  const systems = new Set(spec.systems.map(s => s.id)); const objects = new Set(spec.objects.map(o => o.id));
  for (const o of spec.objects) if (!systems.has(o.system)) f.push(`object ${o.id} references unknown system ${o.system}`);
  for (const p of spec.integrationPaths) for (const s of [p.from, p.to]) if (!systems.has(s)) f.push(`path ${p.id} references unknown system ${s}`);
  const entities = new Set<string>();
  spec.ownership.forEach((o, i) => { if (entities.has(o.entity)) f.push(`ownership: repeated entity ${o.entity}`); entities.add(o.entity); if (!objects.has(o.entity)) f.push(`ownership[${i}]: unknown object ${o.entity}`); for (const id of [o.owner, ...o.consumers, ...o.fieldOverrides.map(x => x.owner)]) if (!systems.has(id)) f.push(`ownership[${i}]: unknown system ${id}`); });
  for (const m of spec.mappings) { for (const o of [m.sourceObject, m.targetObject]) if (!objects.has(o)) f.push(`mapping ${m.id} references unknown object ${o}`); const names = new Set<string>(); for (const g of m.goldenCases) { if (names.has(g.name)) f.push(`mapping ${m.id}: repeated golden case name "${g.name}"`); names.add(g.name); } }
  for (const a of spec.adapterRequirements) if (!systems.has(a.system)) f.push(`adapterRequirements: unknown system ${a.system}`);
  return f;
}

/** Parsed-normalized v1: UTF-16 sorted object keys, original array order. */
export function normalizeV1(input: unknown): BlueprintSpec {
  return sortKeys(BlueprintSpecSchema.parse(input)) as BlueprintSpec;
}

/** Frozen import rule set v1. Do not delegate to mutable readiness semantics.
 * Shared mapping-contract output is pinned by a golden test; future behavior
 * needs a v2 rule set or an explicit migration, never a silent saved-file change.
 */
export function importV1FindingsV1(spec: BlueprintSpec): string[] {
  const f: string[] = [];
  for (const c of ['systems', 'objects', 'mappings', 'integrationPaths', 'goals', 'backlog', 'risks', 'blockers', 'outcomes', 'exceptions'] as const) { const seen = new Set<string>(); for (const e of spec[c]) { if (seen.has(e.id)) f.push(`${c}: duplicate id ${e.id}`); seen.add(e.id); } }
  const systems = new Set(spec.systems.map(s => s.id)); const objects = new Set(spec.objects.map(o => o.id));
  for (const o of spec.objects) if (!systems.has(o.system)) f.push(`object ${o.id} references unknown system ${o.system}`);
  for (const p of spec.integrationPaths) for (const s of [p.from, p.to]) if (!systems.has(s)) f.push(`path ${p.id} references unknown system ${s}`);
  const entities = new Set<string>();
  spec.ownership.forEach((o, i) => { if (entities.has(o.entity)) f.push(`ownership: repeated entity ${o.entity}`); entities.add(o.entity); if (!objects.has(o.entity)) f.push(`ownership[${i}]: unknown object ${o.entity}`); for (const id of [o.owner, ...o.consumers, ...o.fieldOverrides.map(x => x.owner)]) if (!systems.has(id)) f.push(`ownership[${i}]: unknown system ${id}`); });
  for (const m of spec.mappings) { for (const o of [m.sourceObject, m.targetObject]) if (!objects.has(o)) f.push(`mapping ${m.id} references unknown object ${o}`); const names = new Set<string>(); for (const g of m.goldenCases) { if (names.has(g.name)) f.push(`mapping ${m.id}: repeated golden case name "${g.name}"`); names.add(g.name); } }
  for (const a of spec.adapterRequirements) if (!systems.has(a.system)) f.push(`adapterRequirements: unknown system ${a.system}`);
  for (const m of spec.mappings) {
    if (!entities.has(m.targetObject)) f.push(`mapping ${m.id}: no ownership rule for target object ${m.targetObject}`);
    f.push(...validateMappingSet(m.fieldMappings).issues.map(issue => `mapping ${m.id}: ${issue}`));
  }
  return f;
}

/** Core-only integrity gate shared by persistence, import and package projection. */
export function verifyV1Attachment(attachment: EngagementDocument['attachments'][number]): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  try {
    const bounds = checkJsonBounds(attachment.document); if (bounds.length) return { ok: false, errors: bounds };
    canonicalize(attachment.document); // JSON.stringify alone would hide undefined/function values in inert declarations
    const parsed = BlueprintSpecSchema.safeParse(attachment.document);
    if (!parsed.success) return { ok: false, errors: [`attachment ${attachment.id} is not a valid v1 Blueprint original`] };
    const normalized = normalizeV1(attachment.document);
    if (JSON.stringify(normalized) !== JSON.stringify(attachment.document)) errors.push(`attachment ${attachment.id} original is not in normalized v1 form`);
    if (attachment.kind !== 'raw_v1_import') errors.push(`attachment ${attachment.id} has an unsupported kind`);
    const hash = contentHash(normalized);
    if (hash !== attachment.sha256) errors.push(`attachment ${attachment.id} hash mismatch: stored ${attachment.sha256}, recomputed ${hash} (integrity error, not restamped)`);
    if (JSON.stringify(importV1FindingsV1(normalized)) !== JSON.stringify(attachment.findings)) errors.push(`attachment ${attachment.id} frozen v1 findings mismatch (integrity error, not restamped)`);
  } catch { errors.push('v1 original integrity cannot be verified'); }
  return { ok: errors.length === 0, errors };
}
