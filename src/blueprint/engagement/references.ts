import type { EngagementDocument, LinkRecord } from './document';
import { RECORD_TYPES, RECORD_REGISTRY, listRecords, isRecordType, type RecordRef, type RecordType, type AnyRecord } from './records';

interface Reference { from: RecordRef; to: RecordRef; via: string }
const refs = (from: RecordRef, via: string, type: RecordType, ids: (string | undefined)[]): Reference[] =>
  ids.flatMap(id => id === undefined ? [] : [{ from, via, to: { type, id } }]);

/** Every typed reference the document makes, from record fields and explicit links. Retired targets still count as existing. */
export function collectReferences(doc: EngagementDocument): Reference[] {
  const out: Reference[] = [];
  const push = (from: RecordRef, via: string, type: RecordType, ...ids: (string | undefined)[]) => out.push(...refs(from, via, type, ids));
  for (const r of doc.discovery.responses) push({ type: 'response', id: r.id }, 'questionId', 'question', r.questionId);
  for (const c of doc.discovery.contradictions) { const from: RecordRef = { type: 'contradiction', id: c.id }; push(from, 'questionId', 'question', c.questionId); push(from, 'responseIds', 'response', ...c.responseIds); push(from, 'decisionId', 'decision', c.decisionId); }
  for (const r of doc.scope.requirements) push({ type: 'requirement', id: r.id }, 'sourceResponseIds', 'response', ...r.sourceResponseIds);
  for (const o of doc.scope.options) push({ type: 'option', id: o.id }, 'decisionId', 'decision', o.decisionId);
  for (const u of doc.scope.unknowns) if (u.resolution) push({ type: 'unknown', id: u.id }, 'resolution', u.resolution.kind, u.resolution.kind === 'decision' ? u.resolution.decisionId : u.resolution.assumptionId);
  for (const a of doc.delivery.acceptanceCriteria) push({ type: 'acceptance_criterion', id: a.id }, 'deliverableId', 'deliverable', a.deliverableId);
  for (const t of doc.technical.transports) { const from: RecordRef = { type: 'transport', id: t.id }; push(from, 'fromSystemId', 'system', t.fromSystemId); push(from, 'toSystemId', 'system', t.toSystemId); }
  for (const o of doc.technical.objects) push({ type: 'object', id: o.id }, 'systemId', 'system', o.systemId);
  for (const o of doc.technical.ownership) { const from: RecordRef = { type: 'ownership', id: o.id }; push(from, 'objectId', 'object', o.objectId); push(from, 'ownerSystemId', 'system', o.ownerSystemId); push(from, 'consumerSystemIds', 'system', ...o.consumerSystemIds); }
  for (const m of doc.technical.mappings) { const from: RecordRef = { type: 'mapping', id: m.id }; push(from, 'sourceObjectId', 'object', m.sourceObjectId); push(from, 'targetObjectId', 'object', m.targetObjectId); }
  for (const d of doc.decisions) push({ type: 'decision', id: d.id }, 'supersededById', 'decision', d.supersededById);
  return out;
}
/** Semantic endpoint rules per link kind (Codex open question): a link is meaningful only between these record types. */
export const LINK_RULES: Record<LinkRecord['kind'], { from: RecordType[]; to: RecordType[] }> = {
  satisfied_by: { from: ['requirement'], to: ['deliverable'] },
  delivers: { from: ['inclusion'], to: ['deliverable'] },
  decided_by: { from: ['requirement', 'contradiction', 'option', 'unknown', 'inclusion', 'risk'], to: ['decision'] },
  tested_by: { from: ['requirement', 'acceptance_criterion'], to: ['mapping'] },
  evidenced_by: { from: ['requirement', 'decision', 'assumption', 'risk', 'system', 'transport', 'mapping'], to: ['evidence'] },
  derived_from: { from: ['requirement', 'decision'], to: ['response'] },
  blocks: { from: ['unknown'], to: ['requirement', 'deliverable', 'mapping', 'acceptance_criterion'] },
  accepts: { from: ['acceptance_criterion'], to: ['deliverable'] },
};
const unique = (issues: string[], label: string, ids: string[]): void => { const seen = new Set<string>(); for (const id of ids) { if (seen.has(id)) issues.push(`${label}: duplicate id ${id}`); seen.add(id); } };

export function validateReferences(doc: EngagementDocument): string[] {
  const issues: string[] = [];
  const index = new Map<string, Set<string>>();
  const aliases = new Map<string, string>();
  for (const type of RECORD_TYPES) {
    const ids = new Set<string>();
    for (const record of listRecords(doc, type)) {
      if (ids.has(record.id)) issues.push(`${type}: duplicate id ${record.id}`); ids.add(record.id);
      const alias = (record as { externalAlias?: string }).externalAlias;
      if (alias) { const prior = aliases.get(alias); if (prior) issues.push(`external alias ${alias} is used by ${prior} and ${type} ${record.id}`); else aliases.set(alias, `${type} ${record.id}`); }
      else if ((record as { shareable?: boolean }).shareable === true) issues.push(`${type} ${record.id} is shareable but has no external alias`); // authoring always assigns one; a hand-edited file must not reach a baseline the audience projection cannot alias (executing the API suite surfaced this as an uncaught ProjectionError)
    }
    index.set(type, ids);
  }
  for (const ref of collectReferences(doc)) if (!index.get(ref.to.type)?.has(ref.to.id)) issues.push(`${ref.from.type} ${ref.from.id}.${ref.via} references missing ${ref.to.type} ${ref.to.id}`);
  const linkIds = new Set<string>();
  for (const link of doc.links) {
    if (linkIds.has(link.id)) issues.push(`link: duplicate id ${link.id}`); linkIds.add(link.id);
    for (const end of ['from', 'to'] as const) {
      const ref = link[end];
      if (!isRecordType(ref.type)) { issues.push(`link ${link.id}.${end}: unknown record type ${ref.type}`); continue; }
      if (!index.get(ref.type)?.has(ref.id)) issues.push(`link ${link.id}.${end} references missing ${ref.type} ${ref.id}`);
      if (!LINK_RULES[link.kind][end].includes(ref.type)) issues.push(`link ${link.id}: ${link.kind} cannot ${end === 'from' ? 'start from' : 'point to'} a ${ref.type}`);
    }
  }
  // Codex R17: history identity is validated like records — unique within type, references resolve, no repair.
  unique(issues, 'baseline', doc.history.baselines.map(b => b.id));
  const baselineRefs = doc.history.baselines.map(b => b.externalRef); unique(issues, 'baseline externalRef', baselineRefs);
  for (const ref of baselineRefs) if (aliases.has(ref)) issues.push(`baseline externalRef ${ref} collides with a record alias`);
  unique(issues, 'acceptance', doc.history.acceptances.map(a => a.id));
  unique(issues, 'acceptance condition', doc.history.acceptances.flatMap(a => a.conditions.map(c => c.id)));
  unique(issues, 'attachment', doc.attachments.map(a => a.id));
  const baselineIds = new Set(doc.history.baselines.map(b => b.id)); const acceptanceIds = new Set(doc.history.acceptances.map(a => a.id)); const attachmentIds = new Set(doc.attachments.map(a => a.id));
  for (const a of doc.history.acceptances) {
    if (!baselineIds.has(a.baselineId)) issues.push(`acceptance ${a.id} references missing baseline ${a.baselineId}`);
    if (a.supersededById !== undefined && (!acceptanceIds.has(a.supersededById) || a.supersededById === a.id)) issues.push(`acceptance ${a.id}.supersededById references missing or self acceptance ${a.supersededById}`);
  }
  for (const d of doc.technical.importDispositions) if (!attachmentIds.has(d.attachmentId)) issues.push(`import disposition references missing attachment ${d.attachmentId}`);
  return issues;
}
/** Records (and links) that still point at `target` from an active record; retirement is allowed, deletion is not. */
export function liveReferencesTo(doc: EngagementDocument, target: RecordRef): RecordRef[] {
  const isActive = (ref: RecordRef) => { const r = listRecords(doc, ref.type).find(x => x.id === ref.id) as (AnyRecord & { status?: string }) | undefined; return !!r && r.status !== 'retired'; };
  const found = new Map<string, RecordRef>();
  for (const ref of collectReferences(doc)) if (ref.to.type === target.type && ref.to.id === target.id && isActive(ref.from)) found.set(`${ref.from.type}:${ref.from.id}`, ref.from);
  for (const link of doc.links) for (const end of ['from', 'to'] as const) {
    const other = end === 'from' ? link.to : link.from; const otherType = other.type;
    if (link[end].type === target.type && link[end].id === target.id && isRecordType(otherType)) { const ref: RecordRef = { type: otherType, id: other.id }; if (isActive(ref)) found.set(`${ref.type}:${ref.id}`, ref); }
  }
  return [...found.values()];
}
export function recordExists(doc: EngagementDocument, ref: RecordRef): boolean { return listRecords(doc, ref.type).some(r => r.id === ref.id); }
export { RECORD_REGISTRY };
