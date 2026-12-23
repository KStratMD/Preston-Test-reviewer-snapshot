// Test support for plan D §6's skeleton fit probe: minimal domain-valid end states for the largest D shapes (K3 combined,
// the four-transform mapping lesson, R1 review history), each with three baselines, built only through real domain
// operations. Test code only; it measures before full scenario authoring and never ships as runtime content.
import { createEngagement, type AuthoringDeps } from '../../../../src/blueprint/engagement/authoring';
import { audienceProjectionDigest, projectBaseline } from '../../../../src/blueprint/engagement/packages/projection';
import { createBaseline, recordAcceptance } from '../../../../src/blueprint/engagement/baselines';
import type { EngagementDocument } from '../../../../src/blueprint/engagement/document';
import { listRecords, type RecordType } from '../../../../src/blueprint/engagement/records';
import { sortKeys } from '../../../../src/blueprint/engagement/serialize';
import { LIMITS, SAVED_AT_PROBE, type Attempt, type Progress } from '../../../../src/blueprint/practice/contracts';
import { counterDeps, edit } from './support';

type Json = Record<string, unknown>;
const T = '2026-09-16T12:00:00.000Z';
const last = <T>(list: T[]): T => list[list.length - 1];

/** A small authoring session over one document: typed adds that capture the new record ID. */
function session(deps: AuthoringDeps, doc: EngagementDocument) {
  const ids: Record<string, string> = {};
  const api = {
    get doc() { return doc; }, ids,
    edit(command: Json) { doc = edit(doc, command, deps); return api; },
    add(type: string, record: Json, name: string) {
      doc = edit(doc, { op: 'add_record', type, record }, deps);
      ids[name] = last(listRecords(doc, type as RecordType)).id; // authoring appends the new record
      return api;
    },
    link(kind: string, from: [string, string], to: [string, string]) { doc = edit(doc, { op: 'add_link', kind, from: { type: from[0], id: ids[from[1]] }, to: { type: to[0], id: ids[to[1]] } }, deps); return api; },
    baseline() { const r = createBaseline(doc, deps); if (r.ok === false) throw new Error(r.message); doc = r.document; return r.baseline; },
  };
  return api;
}

const lookup = { sourceField: 'financial_status', targetField: 'orderStatus', transformationType: 'lookup', isRequired: true, transformationConfig: { type: 'lookup', lookupTable: 'paymentStatus', mappings: { paid: 'Billed', pending: 'Pending Billing' } } };
const direct = { sourceField: 'name', targetField: 'externalId', transformationType: 'direct', isRequired: true };
const calculation = { sourceField: 'subtotal', targetField: 'total', transformationType: 'calculation', isRequired: true, transformationConfig: { type: 'calculation', expression: 'subtotal + shipping' } };
const concatenation = { sourceField: 'first', targetField: 'customerName', transformationType: 'concatenation', isRequired: true, transformationConfig: { type: 'concatenation', fields: ['first', 'last'], separator: ' ' } };
const golden = (name: string, fields: Json, expected: Json) => ({ name, input: { fields, metadata: {} }, expected });

function technicalCore(s: ReturnType<typeof session>, mappings: [string, Json, Json[]][]) {
  s.add('system', { role: 'commerce', vendor: 'Storefront (synthetic)', authModel: 'oauth' }, 'store')
    .add('system', { role: 'erp', vendor: 'ERP (synthetic)', authModel: 'oauth2_m2m' }, 'erp')
    .add('transport', { fromSystemId: s.ids.store, toSystemId: s.ids.erp, owner: 'existing_vendor_connector', product: 'Vendor connector (synthetic)', squireRole: 'observe_and_propose' }, 'transport')
    .add('object', { systemId: s.ids.store, apiObject: 'Order', keyFields: ['id', 'name'] }, 'order')
    .add('object', { systemId: s.ids.erp, apiObject: 'salesorder', keyFields: ['externalId'] }, 'salesorder')
    .add('ownership', { objectId: s.ids.salesorder, ownerSystemId: s.ids.erp, consumerSystemIds: [s.ids.store], conflictPolicy: 'source_wins', fieldOverrides: [] }, 'ownership');
  for (const [name, fieldMapping, cases] of mappings) s.add('mapping', { sourceObjectId: s.ids.order, targetObjectId: s.ids.salesorder, selectedForDelivery: true, testsApplicability: 'applicable', fieldMappings: [fieldMapping], goldenCases: cases }, name);
}

/** K3: one fresh combined engagement at its complete end state, with initial, late-change and one spare learner baseline. */
export function skeletonCombined(): EngagementDocument {
  const deps = counterDeps(0xe3000001, T);
  const s = session(deps, createEngagement(deps, { title: 'Synthetic subscription-billing engagement (capstone)', customerRef: 'synthetic-k3-ref', profile: 'integration_design', responsibleStaffRole: 'engagement_lead' }));
  s.edit({ op: 'set_context', patch: { purpose: 'Confirm how paid subscription orders reach the ERP so billing is complete at close', currentProcess: 'A vendor connector moves orders; finance fixes gaps by hand monthly', deliveryProcess: 'Discovery, scope review, technical handoff through the Squire proposal process' } })
    .edit({ op: 'set_interview_notes', text: 'Internal notes (never shared): PRIVATE-K3-INTERVIEW' })
    .add('question', { questionId: 'ownership', text: 'Which system owns each entity and field, who consumes it, and what happens on conflict?', applicability: 'applicable' }, 'bankQ')
    .add('question', { questionId: 'custom-renewal-owner', text: 'Who approves renewal price changes?', applicability: 'applicable' }, 'customQ')
    .add('response', { questionId: s.ids.bankQ, respondentRole: 'finance_lead', respondentRef: 'R-FIN-K3', recordedByRole: 'consultant', recordedAt: T, sourceRef: 'interview-fin-k3', text: 'The ERP owns the subscription order; finance edits it.', evidenceLabel: 'reported' }, 'respFin')
    .add('response', { questionId: s.ids.bankQ, respondentRole: 'billing_manager', respondentRef: 'R-BIL-K3', recordedByRole: 'consultant', recordedAt: T, sourceRef: 'interview-bil-k3', text: 'The billing app owns it; the ERP copies it.', evidenceLabel: 'reported' }, 'respBil')
    .add('response', { questionId: s.ids.customQ, respondentRole: 'sales_lead', respondentRef: 'R-SAL-K3', recordedByRole: 'consultant', recordedAt: T, sourceRef: 'interview-sal-k3', text: 'Sales ops approves renewal price changes.', evidenceLabel: 'reported' }, 'respSal')
    .add('contradiction', { questionId: s.ids.bankQ, responseIds: [s.ids.respFin, s.ids.respBil] }, 'contra')
    .edit({ op: 'resolve_contradiction', contradictionId: s.ids.contra, decision: { statement: 'The ERP owns the subscription order', rationale: 'Finance and IT confirm the ERP is authoritative', responsibleRole: 'engagement_lead', selectedValue: 'erp' }, affectedLinks: [] })
    .add('follow_up', { text: 'Confirm renewal price approval evidence', ownerRole: 'sales_lead', condition: 'Before scope review', state: 'open' }, 'followUp')
    .add('evidence', { label: 'reported', statement: 'Sample billing export reviewed in the interview', sourceRef: 'export-sample-k3' }, 'evidence')
    .add('requirement', { statement: 'Paid subscription orders create ERP sales orders with the storefront order key', kind: 'integration', sourceResponseIds: [s.ids.respFin], shareable: true }, 'reqInt')
    .add('requirement', { statement: 'Renewal price changes follow sales ops approval', kind: 'business', sourceResponseIds: [s.ids.respSal], shareable: true }, 'reqBiz')
    .add('outcome', { statement: 'No paid subscription order is missing from the ERP at close', shareable: true }, 'outcome')
    .add('inclusion', { statement: 'Subscription order to sales-order integration design', disposition: { kind: 'linked' }, shareable: true }, 'inclusion')
    .add('exclusion', { statement: 'Refunds and chargebacks handling', shareable: true }, 'exclusion')
    .add('option', { statement: 'Observe and propose above the existing connector' }, 'option')
    .add('assumption', { statement: 'The connector keeps its current schedule', ownerRole: 'it_lead', condition: 'Confirmed before technical handoff', reviewable: true }, 'assumption')
    .add('constraint', { statement: 'No change to the existing connector transport' }, 'constraint')
    .add('dependency', { statement: 'ERP sandbox access for synthetic tests' }, 'dependency')
    .add('risk', { statement: 'Duplicate orders during connector retries', severity: 'medium', mitigation: 'Key on the storefront order name', disposition: 'mitigate: keyed idempotency check' }, 'risk')
    .add('unknown', { statement: 'Amount tolerance for the order tie-out', critical: true, ownerRole: 'finance_lead', resolutionCondition: 'Finance confirms a minor-unit tolerance', blocks: ['technical_handoff'] }, 'unknown')
    .add('deliverable', { title: 'Subscription order integration design', responsibleRole: 'integration_architect', shareable: true }, 'deliverable')
    .add('milestone', { title: 'Technical handoff review', target: 'Week 4', shareable: true }, 'milestone')
    .add('acceptance_criterion', { statement: 'Paid-order totals tie out between storefront and ERP', deliverableId: s.ids.deliverable, tolerance: { required: true, value: '0 minor units' }, shareable: true }, 'criterion')
    .edit({ op: 'set_delivery_fields', patch: { estimateBasis: 'Two mapping sets at the standard design rate', supportRole: 'integration_support', handoffRole: 'integration_architect', commercialInputs: { disposition: 'deferred', internalNotes: 'Internal margin note: PRIVATE-K3-MARGIN' } } });
  technicalCore(s, [['mapStatus', lookup, [golden('paid status', { financial_status: 'paid' }, { fields: { orderStatus: 'Billed' } }), golden('unmapped status', { financial_status: 'voided' }, { error: 'orderStatus is missing or empty' })]],
    ['mapKey', direct, [golden('order key', { name: '#5001' }, { fields: { externalId: '#5001' } }), golden('missing key', {}, { error: 'Required source field name is missing' })]]]);
  s.add('rule', { description: 'Cancelled subscriptions never create sales orders (declared, not executed)' }, 'rule')
    .add('security_requirement', { statement: 'No card data leaves the payment provider' }, 'security')
    .edit({ op: 'set_technical_fields', patch: { architecture: { summary: 'Observe connector deliveries and propose corrections', diagramText: 'storefront -> connector -> ERP' }, operatingNotes: 'Finance reviews proposed corrections daily', implementationNotes: 'Key on storefront order name; no transport change', v1: { ...s.doc.technical.v1, exceptions: [{ id: 'x1', type: 'missing_in_target', description: 'Paid order missing from ERP', severity: 'high', disposition: 'propose_create' }] } } })
    .link('satisfied_by', ['requirement', 'reqInt'], ['deliverable', 'deliverable']).link('satisfied_by', ['requirement', 'reqBiz'], ['deliverable', 'deliverable'])
    .link('tested_by', ['requirement', 'reqInt'], ['mapping', 'mapStatus']).link('tested_by', ['acceptance_criterion', 'criterion'], ['mapping', 'mapKey'])
    .link('delivers', ['inclusion', 'inclusion'], ['deliverable', 'deliverable']).link('evidenced_by', ['requirement', 'reqInt'], ['evidence', 'evidence']);
  const toleranceDecision = s.baseline(); void toleranceDecision;
  s.edit({ op: 'promote_response', responseId: s.ids.respFin, kind: 'decision', statement: 'Tolerance is 0 minor units', rationale: 'Finance confirmed exact tie-out', responsibleRole: 'finance_lead' });
  const decision = last(s.doc.decisions);
  s.edit({ op: 'update_record', type: 'unknown', id: s.ids.unknown, patch: { resolution: { kind: 'decision', decisionId: decision.id } } });
  s.baseline();
  s.add('change_request', { statement: 'Add renewal orders to the handoff', state: 'dispositioned', disposition: 'Accepted: renewal orders use the same mappings' }, 'change');
  s.baseline();
  return s.doc;
}

/** The four-transform mapping lesson at its end state, with three baselines. */
export function skeletonMappings(): EngagementDocument {
  const deps = counterDeps(0xe2000001, T);
  const s = session(deps, createEngagement(deps, { title: 'Synthetic mapping lesson', customerRef: 'synthetic-t2-ref', profile: 'integration_design', responsibleStaffRole: 'integration_architect' }));
  s.edit({ op: 'set_context', patch: { purpose: 'Design and test four mappings', currentProcess: 'Connector copies orders', deliveryProcess: 'Technical handoff' } });
  technicalCore(s, [
    ['mapKey', direct, [golden('order key', { name: '#6001' }, { fields: { externalId: '#6001' } }), golden('missing key', {}, { error: 'Required source field name is missing' })]],
    ['mapStatus', lookup, [golden('paid status', { financial_status: 'paid' }, { fields: { orderStatus: 'Billed' } }), golden('unmapped status', { financial_status: 'voided' }, { error: 'orderStatus is missing or empty' })]],
    ['mapTotal', calculation, [golden('order total', { subtotal: 100, shipping: 5 }, { fields: { total: 105 } }), golden('missing shipping', { subtotal: 100 }, { error: "unknown identifier 'shipping'" })]],
    ['mapName', concatenation, [golden('full name', { first: 'Ada', last: 'Lee' }, { fields: { customerName: 'Ada Lee' } }), golden('first name only', { first: 'Ada' }, { fields: { customerName: 'Ada' } })]],
  ]);
  s.baseline(); s.baseline(); s.baseline();
  return s.doc;
}

/** R1: conditional acceptance with dispositioned conditions, reconfirmation, a late change with a new baseline and a revocation. */
export function skeletonReview(): EngagementDocument {
  const deps = counterDeps(0xe1000001, T);
  const s = session(deps, createEngagement(deps, { title: 'Synthetic review lesson', customerRef: 'synthetic-r1-ref', profile: 'business_only', responsibleStaffRole: 'engagement_lead' }));
  s.edit({ op: 'set_context', patch: { purpose: 'Record and revise a synthetic review', currentProcess: 'Email approvals', deliveryProcess: 'Scope review' } })
    .add('requirement', { statement: 'Monthly close includes every paid order', kind: 'business', sourceResponseIds: [], shareable: true }, 'req')
    .add('outcome', { statement: 'Close completes on day 3', shareable: true }, 'outcome')
    .add('inclusion', { statement: 'Close checklist design', disposition: { kind: 'linked' }, shareable: true }, 'inclusion')
    .add('exclusion', { statement: 'Payroll', shareable: true }, 'exclusion')
    .add('deliverable', { title: 'Close checklist', responsibleRole: 'finance_lead', shareable: true }, 'deliverable')
    .add('acceptance_criterion', { statement: 'Checklist covers every paid-order step', deliverableId: s.ids.deliverable, tolerance: { required: false }, shareable: true }, 'criterion')
    .edit({ op: 'set_delivery_fields', patch: { commercialInputs: { disposition: 'deferred' } } })
    .link('satisfied_by', ['requirement', 'req'], ['deliverable', 'deliverable']).link('delivers', ['inclusion', 'inclusion'], ['deliverable', 'deliverable']);
  const first = s.baseline();
  const digest = (id: string) => audienceProjectionDigest(projectBaseline(s.doc.history.baselines.find(b => b.id === id)!, 'external_review'));
  const record = (entry: Json) => { const r = recordAcceptance(s.doc, { baselineId: first.id, audience: 'external_review', audienceDigest: digest(first.id), actorRole: 'sponsor', actorRef: 'S-R1', sourceRef: 'synthetic-email-1', ...entry } as never, deps); if (r.ok === false) throw new Error(r.message); return r.document; };
  let doc = record({ disposition: 'accepted_with_conditions', conditions: [{ statement: 'Add the refund step' }, { statement: 'Name the checklist owner' }] });
  const conditional = last(doc.history.acceptances);
  for (const c of conditional.conditions) doc = edit(doc, { op: 'disposition_condition', acceptanceId: conditional.id, conditionId: c.id, statement: 'Addressed in the checklist draft' }, deps);
  const reconfirm = recordAcceptance(doc, { baselineId: first.id, audience: 'external_review', audienceDigest: digest(first.id), actorRole: 'sponsor', actorRef: 'S-R1', sourceRef: 'synthetic-email-2', disposition: 'accepted', conditions: [], supersedes: conditional.id }, deps); if (reconfirm.ok === false) throw new Error(reconfirm.message); doc = reconfirm.document;
  doc = edit(doc, { op: 'add_record', type: 'milestone', record: { title: 'Close pilot', target: 'Month 2', shareable: true } }, deps);
  const second = createBaseline(doc, deps); if (second.ok === false) throw new Error(second.message); doc = second.document;
  doc = edit(doc, { op: 'revoke_acceptance', acceptanceId: last(doc.history.acceptances).id, reason: 'Late change added a milestone after acceptance' }, deps);
  const third = createBaseline(doc, deps); if (third.ok === false) throw new Error(third.message);
  return third.document;
}

/** Worst-case retained progress for a planned task structure: five not-met attempts per task, every applicable anchor failed, every question answered with the longest choice, maximum counters, reflections and hints. */
export interface PlannedTask { id: string; criteria: string[]; questions: { id: string; choices: string[] }[]; anchors: string[] }
export function worstCaseProgress(tasks: PlannedTask[], graderVersion: number): Progress {
  const progress: Progress = { currentTaskId: tasks[0].id, tasks: {} };
  for (const t of tasks) {
    const choices = Object.fromEntries(t.questions.map(q => [q.id, [...q.choices].sort((a, b) => b.length - a.length)[0]]));
    const attempt: Attempt = { taskId: t.id, attempt: LIMITS.counter, at: SAVED_AT_PROBE, scenarioVersion: LIMITS.counter, curriculumVersion: graderVersion, graderVersion, revision: LIMITS.counter, coveredDigest: 'f'.repeat(64), epoch: LIMITS.counter, evidenceGen: LIMITS.counter, outcome: 'not_met',
      criteria: t.criteria.map(id => ({ id, status: 'not_met' as const })), failedAnchors: [...t.anchors], questions: t.questions.map(q => ({ id: q.id, status: 'incorrect' as const })), selectedChoices: choices, assisted: true, hintsUsed: LIMITS.hints, restored: true };
    progress.tasks[t.id] = { answers: { choices, reflection: String.fromCharCode(1).repeat(LIMITS.reflectionChars) }, hintsUsed: LIMITS.hints, assisted: true, totalAttempts: LIMITS.counter, attempts: Array.from({ length: LIMITS.attemptsPerTask }, () => attempt) };
  }
  return progress;
}
export const prettyBytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(sortKeys(value), null, 2) + '\n', 'utf8');
