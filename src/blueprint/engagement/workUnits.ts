import { resolvedByDecision, unknownSettled } from './decisionQueue';
import type { BaselineRecord } from './document';
import { projectBaseline, type CoveredContent } from './packages/projection';
import type { RecordRef, RecordType } from './records';

export const CATEGORIES = ['discovery', 'configuration', 'mapping', 'exception_handling', 'testing', 'reconciliation', 'cutover', 'training', 'support'] as const;
export type Category = typeof CATEGORIES[number];
/** Goes into every private file made from a baseline that is no longer the latest. */
export const NEWER_BASELINE = 'A newer baseline exists, so this file may be out of date.';
export const CATEGORY_LABELS: Record<Category, string> = {
  discovery: 'Discovery', configuration: 'Configuration', mapping: 'Mapping', exception_handling: 'Exception handling', testing: 'Testing',
  reconciliation: 'Reconciliation', cutover: 'Cutover', training: 'Training', support: 'Support',
};
/** Training and support belong to the engagement as a whole, so they have no record of their own. */
export type ScopeRef = RecordRef | { type: 'engagement'; id: string };

export interface WorkUnit { key: string; category: Category; label: string; ref: ScopeRef; references: RecordRef[] }
export interface UncoveredItem { ref: RecordRef; label: string; reason: string }

const active = <T extends { status: string }>(list: T[]): T[] => list.filter(row => row.status === 'active');
const order = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
const byRef = (a: ScopeRef, b: ScopeRef): number => order(a.type, b.type) || order(a.id, b.id);

/** IDs are unique only within a record type, so every match between records uses the type as well. */
export const refKey = (ref: { type: string; id: string }): string => `${ref.type}:${ref.id}`;
const typed = (type: ScopeRef['type']) => (row: { id: string }): string => refKey({ type, id: row.id });

/** The covered content, or undefined when the baseline fails its integrity check. */
export function readContent(baseline: BaselineRecord): CoveredContent | undefined {
  try { return projectBaseline(baseline, 'internal_full').internal?.content; } catch { return undefined; }
}
/** The mappings that this engagement delivers. A business-only engagement has none. */
export const deliveredMappings = (c: CoveredContent) => c.context.profile === 'integration_design' ? active(c.technical.mappings).filter(mapping => mapping.selectedForDelivery) : [];

/** The one list of work that estimates, exports and change reports share, so a record keeps the same key in all of them. */
export function workUnits(c: CoveredContent): { units: WorkUnit[]; notDerived: string[]; unestimated: UncoveredItem[] } {
  const units: WorkUnit[] = []; const notDerived: string[] = [];
  const deliverables = active(c.delivery.deliverables); const requirements = active(c.scope.requirements); const criteria = active(c.delivery.acceptanceCriteria); const mappings = deliveredMappings(c);
  const live = new Set([...requirements.map(typed('requirement')), ...criteria.map(typed('acceptance_criterion')), ...active(c.scope.inclusions).map(typed('inclusion'))]);
  const linkedTo = (type: RecordType, id: string): RecordRef[] => {
    const found = new Map<string, RecordRef>();
    for (const link of c.links) if (link.to.type === type && link.to.id === id && live.has(refKey(link.from))) found.set(refKey(link.from), { type: link.from.type as RecordType, id: link.from.id });
    if (type === 'deliverable') for (const item of criteria) if (item.deliverableId === id) found.set(typed('acceptance_criterion')(item), { type: 'acceptance_criterion', id: item.id });
    return [...found.values()].sort(byRef);
  };
  const add = (category: Category, ref: ScopeRef, label: string, references: RecordRef[] = []) => units.push({ key: `${category}:${ref.type}:${ref.id}`, category, ref, label, references });

  const decided = (id: string | undefined) => resolvedByDecision(c, id);
  for (const item of active(c.scope.unknowns)) if (!unknownSettled(c, item)) add('discovery', { type: 'unknown', id: item.id }, item.statement);
  for (const item of active(c.discovery.contradictions)) if (item.state === 'open' || !decided(item.decisionId)) add('discovery', { type: 'contradiction', id: item.id }, `Conflicting answers: ${c.discovery.questions.find(row => row.id === item.questionId)?.text ?? item.questionId}`, item.responseIds.map(id => ({ type: 'response' as const, id })));
  for (const item of active(c.discovery.followUps)) if (item.state === 'open') add('discovery', { type: 'follow_up', id: item.id }, item.text);
  for (const item of deliverables) add('configuration', { type: 'deliverable', id: item.id }, item.title, linkedTo('deliverable', item.id));
  const objectName = (id: string | undefined) => c.technical.objects.find(row => row.id === id)?.apiObject?.trim() || 'object not chosen';
  for (const item of mappings) {
    const ref: RecordRef = { type: 'mapping', id: item.id }; const label = `${objectName(item.sourceObjectId)} to ${objectName(item.targetObjectId)}`; const references = linkedTo('mapping', item.id);
    add('mapping', ref, label, references); add('exception_handling', ref, label, references);
    if (item.testsApplicability === 'applicable') add('testing', ref, label, references);
  }
  for (const item of criteria) {
    const ref: RecordRef = { type: 'acceptance_criterion', id: item.id }; const references: RecordRef[] = item.deliverableId ? [{ type: 'deliverable', id: item.deliverableId }] : [];
    add('testing', ref, item.statement, references);
    if (item.tolerance.required) add('reconciliation', ref, item.statement, references);
  }
  for (const item of active(c.delivery.milestones)) add('cutover', { type: 'milestone', id: item.id }, item.title);
  const whole: ScopeRef = { type: 'engagement', id: c.engagementId };
  if (c.delivery.handoffRole?.trim()) add('training', whole, `Training for ${c.delivery.handoffRole.trim()}`); else notDerived.push('No training row, because no handoff role is recorded.');
  if (c.delivery.supportRole?.trim()) add('support', whole, `Support with ${c.delivery.supportRole.trim()}`); else notDerived.push('No support row, because no support role is recorded.');
  if (!c.delivery.milestones.some(row => row.status === 'active')) notDerived.push('No cutover row, because no milestone is recorded.');
  if (!criteria.some(row => row.tolerance.required)) notDerived.push('No reconciliation row, because no acceptance criterion needs a tolerance.');

  const carriers = new Set([...deliverables.map(typed('deliverable')), ...mappings.map(typed('mapping'))]);
  const unestimated: UncoveredItem[] = [
    ...requirements.filter(row => !row.coverageJustification?.trim() && !c.links.some(link => ['satisfied_by', 'tested_by'].includes(link.kind) && link.from.type === 'requirement' && link.from.id === row.id && carriers.has(refKey(link.to)))).map(row => ({ ref: { type: 'requirement' as const, id: row.id }, label: row.statement, reason: 'No deliverable or selected mapping covers this requirement.' })),
    ...active(c.scope.inclusions).filter(row => row.disposition.kind === 'unresolved' || !c.links.some(link => link.kind === 'delivers' && link.from.type === 'inclusion' && link.from.id === row.id && carriers.has(refKey(link.to)))).map(row => ({ ref: { type: 'inclusion' as const, id: row.id }, label: row.statement, reason: 'This included work has no deliverable yet.' })),
  ];
  units.sort((a, b) => CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category) || byRef(a.ref, b.ref));
  return { units, notDerived, unestimated };
}
