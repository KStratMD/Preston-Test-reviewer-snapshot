import { z } from 'zod';
import { EngagementDocumentSchema, BaselineRecordSchema, AttachmentDigestsSchema, type BaselineRecord } from '../document';
import { digestCanonical } from '../canonical';
import { verifyBaseline } from '../baselines';
import { RECORD_REGISTRY } from '../records';

export const PROJECTION_VERSION = 1;
export const TEMPLATE_VERSION = 1;
export type Audience = 'internal_full' | 'external_review';
export class ProjectionError extends Error { constructor(message: string) { super(message); this.name = 'ProjectionError'; } }

/** Exactly the shape `coveredContent()` produces (P2A baselines.ts); baselines store it as unknown. */
export const CoveredContentSchema = EngagementDocumentSchema.omit({ revision: true, history: true, attachments: true }).extend({
  attachmentDigests: AttachmentDigestsSchema,
}).strict();
export type CoveredContent = z.infer<typeof CoveredContentSchema>;

export interface SharedRequirement { ref: string; statement: string; kind: 'business' | 'integration' }
export interface SharedDeliverable { ref: string; title: string; responsibleRole: string }
/** The tolerance is part of the term being accepted (Codex R14): required flag and the stated value are shareable content, covered by the audience digest. */
export interface SharedCriterion { ref: string; statement: string; deliverableRefs?: string[]; tolerance: { required: boolean; value?: string } }
export interface SharedDecision { ref: string; statement: string; selectedValue?: string; decidedAt: string }
export interface SharedStatement { ref: string; statement: string }
export interface SharedLink { kind: 'satisfied_by' | 'delivers'; from: string; to: string }
/** Codex B1: the shareable link kinds and their typed endpoints (a subset of P2A `LINK_RULES`). Endpoints resolve by type AND id, because ids are unique only within a type. */
const SHARED_LINK_ENDPOINTS: Record<SharedLink['kind'], { from: 'requirement' | 'inclusion'; to: 'deliverable' }> = { satisfied_by: { from: 'requirement', to: 'deliverable' }, delivers: { from: 'inclusion', to: 'deliverable' } };
const typedKey = (type: string, id: string): string => `${type}:${id}`;
export interface ProjectedPackageModel {
  audience: Audience; profile: CoveredContent['context']['profile']; baselineRef: string; title: string; purpose: string;
  requirements: SharedRequirement[]; outcomes: SharedStatement[]; inclusions: SharedStatement[]; exclusions: SharedStatement[];
  deliverables: SharedDeliverable[]; milestones: { ref: string; title: string }[]; acceptanceCriteria: SharedCriterion[]; decisions: SharedDecision[]; links: SharedLink[];
  gaps: string[];
  /** Present only for internal_full: the full typed covered content plus the master digest. */
  internal?: { content: CoveredContent; masterDigest: string; baselineId: string; engagementId: string };
}

const active = <T extends { status: string }>(list: T[]): T[] => list.filter(r => r.status === 'active');
function alias(record: { id: string; shareable: boolean; externalAlias?: string }, type: string): string {
  if (!record.externalAlias) throw new ProjectionError(`${type} ${record.id} is shareable but has no persisted external alias; assign it before freezing a baseline`);
  return record.externalAlias;
}
const shareable = <T extends { status: string; shareable: boolean }>(list: T[]): T[] => active(list).filter(r => r.shareable);

/** Public gap summary recomputed over the shareable contract only; private content is never quoted. */
export function externalGapSummary(content: CoveredContent, included: { requirements: Set<string>; deliverables: Set<string> }): string[] {
  const gaps: string[] = []; const plural = (n: number, s: string) => `${n} ${s}${n === 1 ? '' : 's'}`;
  // Typed endpoints throughout (Codex B1): a same-id record of another type never stands in for a requirement, inclusion or deliverable.
  const deliveredBy = (type: 'requirement' | 'inclusion', id: string, kind: SharedLink['kind']) => content.links.filter(l => l.kind === kind && l.from.type === type && l.from.id === id && l.to.type === 'deliverable');
  const omittedDeliverable = (id: string) => !included.deliverables.has(id) && active(content.delivery.deliverables).some(d => d.id === id);
  const dependsOnOmitted = shareable(content.scope.requirements).filter(r => deliveredBy('requirement', r.id, 'satisfied_by').some(l => omittedDeliverable(l.to.id))).length;
  if (dependsOnOmitted) gaps.push(`${plural(dependsOnOmitted, 'shared requirement')} depends on an item not included in this review package`);
  const inclusionsDependOnOmitted = shareable(content.scope.inclusions).filter(i => deliveredBy('inclusion', i.id, 'delivers').some(l => omittedDeliverable(l.to.id))).length;
  if (inclusionsDependOnOmitted) gaps.push(`${plural(inclusionsDependOnOmitted, 'shared inclusion')} depends on an item not included in this review package`);
  const uncovered = shareable(content.scope.requirements).filter(r => !deliveredBy('requirement', r.id, 'satisfied_by').some(l => included.deliverables.has(l.to.id) || omittedDeliverable(l.to.id))).length;
  if (uncovered > 0) gaps.push(`${plural(uncovered, 'shared requirement')} has no shared deliverable`);
  const uncoveredInclusions = shareable(content.scope.inclusions).filter(i => i.disposition.kind === 'linked' && !deliveredBy('inclusion', i.id, 'delivers').some(l => included.deliverables.has(l.to.id) || omittedDeliverable(l.to.id))).length;
  if (uncoveredInclusions) gaps.push(`${plural(uncoveredInclusions, 'shared inclusion')} has no shared deliverable`);
  const blankSharedText = [
    ['requirement', shareable(content.scope.requirements).filter(r => !r.statement.trim()).length, 'statement'],
    ['inclusion', shareable(content.scope.inclusions).filter(i => !i.statement.trim()).length, 'statement'],
    ['outcome', shareable(content.scope.outcomes).filter(o => !o.statement.trim()).length, 'statement'],
    ['exclusion', shareable(content.scope.exclusions).filter(e => !e.statement.trim()).length, 'statement'],
    ['milestone', shareable(content.delivery.milestones).filter(m => !m.title.trim()).length, 'title'],
    ['decision', shareable(content.decisions).filter(d => d.supersededById === undefined && d.revokedReason === undefined && !d.statement.trim() && !d.selectedValue?.trim()).length, 'statement'],
  ] as const;
  for (const [label, count, field] of blankSharedText) if (count) gaps.push(`${plural(count, `shared ${label}`)} await${count === 1 ? 's' : ''} a ${field}`);
  const incompleteDeliverables = shareable(content.delivery.deliverables).filter(d => !d.title.trim() || !d.responsibleRole.trim()).length;
  if (incompleteDeliverables) gaps.push(`${plural(incompleteDeliverables, 'shared deliverable')} await${incompleteDeliverables === 1 ? 's' : ''} a title or responsible role`);
  const missingAcceptanceStatements = shareable(content.delivery.acceptanceCriteria).filter(a => !a.statement.trim()).length;
  if (missingAcceptanceStatements) gaps.push(`${missingAcceptanceStatements} shared acceptance ${missingAcceptanceStatements === 1 ? 'criterion awaits' : 'criteria await'} a statement`);
  const tolerance = shareable(content.delivery.acceptanceCriteria).filter(a => a.tolerance.required && !a.tolerance.value?.trim()).length;
  if (tolerance) gaps.push(`${plural(tolerance, 'acceptance criterion')} awaits a tolerance value`.replace('criterions', 'criteria'));
  const omittedAcceptanceTargets = shareable(content.delivery.acceptanceCriteria).filter(a =>
    (a.deliverableId !== undefined && !included.deliverables.has(a.deliverableId)) ||
    content.links.some(l => l.kind === 'accepts' && l.from.type === 'acceptance_criterion' && l.from.id === a.id &&
      l.to.type === 'deliverable' && !included.deliverables.has(l.to.id))).length;
  if (omittedAcceptanceTargets) gaps.push(`${omittedAcceptanceTargets} shared acceptance ${omittedAcceptanceTargets === 1 ? 'criterion targets' : 'criteria target'} an item not included in this review package`);
  const unresolved = shareable(content.scope.inclusions).filter(i => i.disposition.kind === 'unresolved').length;
  if (unresolved) gaps.push(`${plural(unresolved, 'inclusion')} awaits a disposition`);
  const sharedCriteria = new Set(shareable(content.delivery.acceptanceCriteria).map(a => a.id));
  const sharedMappings = new Set(content.links.filter(l => l.kind === 'tested_by' && l.to.type === 'mapping' && (
    (l.from.type === 'requirement' && included.requirements.has(l.from.id)) ||
    (l.from.type === 'acceptance_criterion' && sharedCriteria.has(l.from.id))
  ) && content.technical.mappings.some(m => m.id === l.to.id && m.status === 'active' && m.selectedForDelivery)).map(l => l.to.id));
  const blocksIncluded = (id: string) => content.links.some(l => l.kind === 'blocks' && l.from.type === 'unknown' && l.from.id === id && (
    (l.to.type === 'requirement' && included.requirements.has(l.to.id)) ||
    (l.to.type === 'deliverable' && included.deliverables.has(l.to.id)) ||
    (l.to.type === 'acceptance_criterion' && sharedCriteria.has(l.to.id)) ||
    (l.to.type === 'mapping' && sharedMappings.has(l.to.id))));
  const resolvedDecision = (id: string | undefined) => !!id && content.decisions.some(d => d.id === id && d.status === 'active' && !d.supersededById && d.revokedReason === undefined && (!!d.statement.trim() || !!d.selectedValue?.trim()) && !!d.rationale.trim() && !!d.responsibleRole.trim());
  const unresolvedBlocker = content.scope.unknowns.some(u => {
    if (!u.critical || !u.blocks.some(stage => stage === 'business_review' || stage === 'technical_handoff') || !blocksIncluded(u.id)) return false;
    const res = u.resolution;
    if (res?.kind === 'decision' && resolvedDecision(res.decisionId)) return false;
    if (u.blocks.includes('technical_handoff')) return true;
    const assumption = res?.kind === 'assumption' ? content.scope.assumptions.find(a => a.id === res.assumptionId && a.status === 'active') : undefined;
    return !assumption || !assumption.reviewable || !assumption.statement.trim() || !assumption.ownerRole.trim() || !assumption.condition.trim();
  });
  const requirementResponseIds = shareable(content.scope.requirements).filter(r => included.requirements.has(r.id)).flatMap(r => [
    ...r.sourceResponseIds,
    ...content.links.filter(l => l.kind === 'derived_from' && l.from.type === 'requirement' && l.from.id === r.id && l.to.type === 'response').map(l => l.to.id),
  ]);
  const currentSharedDecisions = new Set(shareable(content.decisions).filter(d => !d.supersededById && d.revokedReason === undefined).map(d => d.id));
  const sharedInclusions = new Set(shareable(content.scope.inclusions).map(i => i.id));
  const linkedDecisions = new Set(content.links.filter(l => l.kind === 'decided_by' && l.to.type === 'decision' && (
    (l.from.type === 'requirement' && included.requirements.has(l.from.id)) ||
    (l.from.type === 'inclusion' && sharedInclusions.has(l.from.id)))).map(l => l.to.id));
  for (const unknown of content.scope.unknowns) {
    if (unknown.critical && unknown.blocks.some(stage => stage === 'business_review' || stage === 'technical_handoff') && blocksIncluded(unknown.id) &&
      unknown.resolution?.kind === 'decision' && resolvedDecision(unknown.resolution.decisionId)) linkedDecisions.add(unknown.resolution.decisionId);
  }
  // Supersession updates contradiction.decisionId but leaves existing links on the prior decision.
  for (const id of linkedDecisions) {
    const successor = content.decisions.find(d => d.id === id)?.supersededById;
    if (successor) linkedDecisions.add(successor);
  }
  const dependentDecisions = new Set([...currentSharedDecisions, ...linkedDecisions]);
  // Provenance links remain on predecessors when a decision is superseded.
  // Walk only ancestors of relevant decisions; the set bounds cycles and repeated paths.
  const predecessors = new Map<string, string[]>();
  for (const decision of content.decisions) if (decision.supersededById) {
    const ids = predecessors.get(decision.supersededById) ?? [];
    ids.push(decision.id); predecessors.set(decision.supersededById, ids);
  }
  for (const id of dependentDecisions) for (const prior of predecessors.get(id) ?? []) dependentDecisions.add(prior);
  const decisionResponseIds = content.links.filter(l => l.kind === 'derived_from' && l.from.type === 'decision' && dependentDecisions.has(l.from.id) && l.to.type === 'response').map(l => l.to.id);
  const sharedResponseIds = new Set([...requirementResponseIds, ...decisionResponseIds]);
  const unresolvedContradiction = content.discovery.contradictions.some(c => (c.responseIds.some(id => sharedResponseIds.has(id)) || (c.decisionId !== undefined && dependentDecisions.has(c.decisionId)) ||
    content.links.some(l => l.kind === 'decided_by' && l.from.type === 'contradiction' && l.from.id === c.id && l.to.type === 'decision' && dependentDecisions.has(l.to.id))) &&
    (c.state === 'open' || !resolvedDecision(c.decisionId)));
  if (unresolvedBlocker || unresolvedContradiction) gaps.push('Shared scope has an unresolved prerequisite requiring review');
  return gaps;
}

function projectVerifiedBaseline(baseline: BaselineRecord, audience: Audience): ProjectedPackageModel {
  const record = BaselineRecordSchema.safeParse(baseline);
  if (!record.success) throw new ProjectionError('baseline record is not readable');
  if (!verifyBaseline(record.data).ok) throw new ProjectionError('baseline content digest does not match');
  const parsed = CoveredContentSchema.safeParse(baseline.coveredContent);
  if (!parsed.success) throw new ProjectionError(`baseline ${baseline.id} covered content is not readable: ${parsed.error.issues[0]?.message ?? 'schema'}`);
  const c = parsed.data;
  if (baseline.profile !== c.context.profile) throw new ProjectionError('baseline profile does not match covered profile');
  // Direct callers can bypass the P2A mutation and parse gates. Identity must
  // be unambiguous before any alias or typed endpoint enters a shared model.
  const aliases = new Set<string>();
  for (const { section, collection } of Object.values(RECORD_REGISTRY)) {
    const holder = section === 'root' ? c : c[section];
    const records = (holder as unknown as Record<string, { id: string; externalAlias?: string }[]>)[collection];
    const ids = new Set<string>();
    for (const r of records) {
      if (ids.has(r.id)) throw new ProjectionError('duplicate typed record identity');
      ids.add(r.id);
      if (r.externalAlias !== undefined) {
        if (aliases.has(r.externalAlias) || r.externalAlias === baseline.externalRef) throw new ProjectionError('external reference identity collision');
        aliases.add(r.externalAlias);
      }
    }
  }
  const reqs = shareable(c.scope.requirements); const dels = shareable(c.delivery.deliverables); const incs = shareable(c.scope.inclusions);
  const includedReq = new Set(reqs.map(r => r.id)); const includedDel = new Set(dels.map(d => d.id));
  const refOf = new Map<string, string>(); // keyed by type:id — only included (active, shareable) link endpoints are indexed
  const requirements = reqs.map(r => { const ref = alias(r, 'requirement'); refOf.set(typedKey('requirement', r.id), ref); return { ref, statement: r.statement, kind: r.kind }; });
  const deliverables = dels.map(d => { const ref = alias(d, 'deliverable'); refOf.set(typedKey('deliverable', d.id), ref); return { ref, title: d.title, responsibleRole: d.responsibleRole }; });
  const inclusions = incs.map(i => { const ref = alias(i, 'inclusion'); refOf.set(typedKey('inclusion', i.id), ref); return { ref, statement: i.statement }; });
  const links: SharedLink[] = [];
  for (const l of c.links) {
    if (l.kind !== 'satisfied_by' && l.kind !== 'delivers') continue; // every other kind stays internal
    const rule = SHARED_LINK_ENDPOINTS[l.kind]; if (l.from.type !== rule.from || l.to.type !== rule.to) continue;
    const from = refOf.get(typedKey(l.from.type, l.from.id)); const to = refOf.get(typedKey(l.to.type, l.to.id));
    if (from !== undefined && to !== undefined) links.push({ kind: l.kind, from, to }); // both endpoints included, or the link is not shared
  }
  const model: ProjectedPackageModel = {
    audience, profile: c.context.profile, baselineRef: audience === 'external_review' ? baseline.externalRef : baseline.id,
    title: audience === 'external_review' ? 'Engagement scope review' : c.context.title,
    purpose: audience === 'external_review' ? 'Review the shared scope and delivery terms.' : c.context.purpose,
    requirements, deliverables,
    outcomes: shareable(c.scope.outcomes).map(o => ({ ref: alias(o, 'outcome'), statement: o.statement })),
    inclusions,
    exclusions: shareable(c.scope.exclusions).map(e => ({ ref: alias(e, 'exclusion'), statement: e.statement })),
    milestones: shareable(c.delivery.milestones).map(m => ({ ref: alias(m, 'milestone'), title: m.title })),
    acceptanceCriteria: shareable(c.delivery.acceptanceCriteria).map(a => {
      const targets = [
        ...(a.deliverableId ? [a.deliverableId] : []),
        ...c.links.filter(l => l.kind === 'accepts' && l.from.type === 'acceptance_criterion' && l.from.id === a.id && l.to.type === 'deliverable').map(l => l.to.id),
      ];
      const deliverableRefs = [...new Set(targets.map(id => refOf.get(typedKey('deliverable', id))).filter((ref): ref is string => ref !== undefined))].sort();
      return { ref: alias(a, 'acceptance_criterion'), statement: a.statement,
        ...(deliverableRefs.length ? { deliverableRefs } : {}),
        tolerance: a.tolerance.value?.trim() ? { required: a.tolerance.required, value: a.tolerance.value } : { required: a.tolerance.required } };
    }),
    decisions: shareable(c.decisions).filter(d => d.supersededById === undefined && d.revokedReason === undefined).map(d => ({ ref: alias(d, 'decision'), statement: d.statement, ...(d.selectedValue !== undefined ? { selectedValue: d.selectedValue } : {}), decidedAt: d.decidedAt })),
    links,
    gaps: externalGapSummary(c, { requirements: includedReq, deliverables: includedDel }),
  };
  if (audience === 'internal_full') model.internal = { content: c, masterDigest: baseline.digest, baselineId: baseline.id, engagementId: c.engagementId };
  return model;
}
/** External refusals never quote private content, IDs or schema diagnostics. */
export function projectBaseline(baseline: BaselineRecord, audience: Audience): ProjectedPackageModel {
  const refusal = 'The baseline cannot be projected for this audience.';
  if (audience !== 'internal_full' && audience !== 'external_review') throw new ProjectionError(refusal);
  try { return projectVerifiedBaseline(baseline, audience); }
  catch (error) {
    if (audience === 'internal_full' && error instanceof ProjectionError) throw error;
    throw new ProjectionError(refusal);
  }
}
/** Deterministic over typed projected content + profile/audience/contract versions + stable external refs; no generation time, checksums or manifest. */
export function audienceProjectionDigest(model: ProjectedPackageModel): string {
  return digestCanonical({ projectionVersion: PROJECTION_VERSION, templateVersion: TEMPLATE_VERSION, model });
}
