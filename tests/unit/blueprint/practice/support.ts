// Test support for guided-practice C: the start document built through the canonical authoring operations with
// deterministic IDs/time and fixed aliases, and per-task solutions performed through real domain operations.
import { applyEdit, createEngagement, type AuthoringDeps } from '../../../../src/blueprint/engagement/authoring';
import { createBaseline } from '../../../../src/blueprint/engagement/baselines';
import { generatePackage } from '../../../../src/blueprint/engagement/packages/generate';
import type { EngagementDocument } from '../../../../src/blueprint/engagement/document';
import type { PracticeEvidence, TaskAnswers } from '../../../../src/blueprint/practice/contracts';
import { findTask, type Scenario } from '../../../../src/blueprint/practice/scenario';

export const T_FIXTURE = '2026-09-16T09:00:00.000Z';
export const T_LEARNER = '2026-09-16T10:00:00.000Z';
export function counterDeps(start: number, now = T_FIXTURE): AuthoringDeps & { next(): number } {
  let n = start; return { newId: prefix => `${prefix}_${(n++).toString(16).padStart(8, '0')}`, now: () => now, next: () => n };
}
export function edit(doc: EngagementDocument, command: unknown, deps: AuthoringDeps): EngagementDocument {
  const result = applyEdit(doc, doc.revision.number, command, deps);
  if (result.ok === false) throw new Error(`fixture edit rejected: ${result.message}`);
  return result.document;
}
const last = <T>(list: T[]): T => list[list.length - 1];

export const FIXTURE_PRIVATE = { interview: 'PRIVATE-INTERVIEW-SENTINEL-C1', margin: 'PRIVATE-MARGIN-SENTINEL-C1', customerRef: 'synthetic-customer-ref-c1' };
/** The order-to-cash discovery start document. Aliases are assigned fixed values after authoring (authoring assigns random ones). */
export function buildStartDocument(): { document: EngagementDocument; ids: Record<string, string> } {
  const deps = counterDeps(0xc0000001);
  let doc = createEngagement(deps, { title: 'Synthetic order-to-cash discovery (practice)', customerRef: FIXTURE_PRIVATE.customerRef, profile: 'integration_design', responsibleStaffRole: 'engagement_lead' });
  const ids: Record<string, string> = {};
  const add = (type: string, record: Record<string, unknown>, name: string, collection: (d: EngagementDocument) => { id: string }[]) => { doc = edit(doc, { op: 'add_record', type, record }, deps); ids[name] = last(collection(doc)).id; };
  doc = edit(doc, { op: 'set_context', patch: { deliveryProcess: 'Discovery → scope review → technical handoff through the existing Squire proposal process' } }, deps);
  doc = edit(doc, { op: 'set_interview_notes', text: `Internal interview notes (never shared): ${FIXTURE_PRIVATE.interview}` }, deps);
  add('question', { questionId: 'ownership', text: 'Which system owns the customer record, and who consumes it?', applicability: 'applicable' }, 'question', d => d.discovery.questions);
  add('response', { questionId: ids.question, respondentRole: 'finance_lead', respondentRef: 'R-FIN-1', recordedByRole: 'consultant', recordedAt: T_FIXTURE, sourceRef: 'interview-finance-1', text: 'The ERP owns the customer record; finance edits it.', evidenceLabel: 'reported' }, 'responseFinance', d => d.discovery.responses);
  add('response', { questionId: ids.question, respondentRole: 'ecommerce_manager', respondentRef: 'R-ECOM-1', recordedByRole: 'consultant', recordedAt: T_FIXTURE, sourceRef: 'interview-ecommerce-1', text: 'The storefront owns the customer record; the ERP copies it.', evidenceLabel: 'reported' }, 'responseEcommerce', d => d.discovery.responses);
  add('contradiction', { questionId: ids.question, responseIds: [ids.responseFinance, ids.responseEcommerce] }, 'contradiction', d => d.discovery.contradictions);
  add('requirement', { statement: 'Paid storefront orders create ERP sales orders carrying the storefront order key', kind: 'integration', sourceResponseIds: [], shareable: true }, 'requirement', d => d.scope.requirements);
  add('outcome', { statement: 'No paid order is missing from the ERP at period close', shareable: true }, 'outcome', d => d.scope.outcomes);
  add('inclusion', { statement: 'Order to sales-order integration design', disposition: { kind: 'linked' }, shareable: true }, 'inclusion', d => d.scope.inclusions);
  add('exclusion', { statement: 'Returns and exchanges handling', shareable: true }, 'exclusion', d => d.scope.exclusions);
  add('unknown', { statement: 'Amount tolerance for the order tie-out is unresolved', critical: true, ownerRole: 'finance_lead', resolutionCondition: 'Finance confirms a minor-unit tolerance', blocks: ['technical_handoff'] }, 'unknown', d => d.scope.unknowns);
  add('deliverable', { title: 'Order-to-sales-order integration design', responsibleRole: 'integration_architect', shareable: true }, 'deliverable', d => d.delivery.deliverables);
  add('acceptance_criterion', { statement: 'Paid-order totals tie out between storefront and ERP', deliverableId: ids.deliverable, tolerance: { required: true }, shareable: true }, 'criterion', d => d.delivery.acceptanceCriteria);
  add('system', { role: 'commerce', vendor: 'Storefront (synthetic)', authModel: 'oauth' }, 'systemStore', d => d.technical.systems);
  add('system', { role: 'erp', vendor: 'ERP (synthetic)', authModel: 'oauth2_m2m' }, 'systemErp', d => d.technical.systems);
  add('transport', { fromSystemId: ids.systemStore, toSystemId: ids.systemErp, owner: 'existing_vendor_connector', product: 'Vendor connector (synthetic)', squireRole: 'observe_and_propose' }, 'transport', d => d.technical.transports);
  add('object', { systemId: ids.systemStore, apiObject: 'Order', keyFields: ['id', 'name'] }, 'objectOrder', d => d.technical.objects);
  add('object', { systemId: ids.systemErp, apiObject: 'salesorder', keyFields: [] }, 'objectSalesOrder', d => d.technical.objects); // the missing external key stays part of the spine
  add('ownership', { objectId: ids.objectSalesOrder, ownerSystemId: ids.systemErp, consumerSystemIds: [ids.systemStore], conflictPolicy: 'source_wins', fieldOverrides: [] }, 'ownership', d => d.technical.ownership);
  add('mapping', { sourceObjectId: ids.objectOrder, targetObjectId: ids.objectSalesOrder, selectedForDelivery: true, testsApplicability: 'applicable',
    fieldMappings: [{ sourceField: 'financial_status', targetField: 'orderStatus', transformationType: 'lookup', isRequired: true, transformationConfig: { type: 'lookup', lookupTable: 'paymentStatus', mappings: { paid: 'Billed', pending: 'Pending Billing' } } }],
    goldenCases: [{ name: 'paid order status', input: { fields: { financial_status: 'paid' }, metadata: {} }, expected: { fields: { orderStatus: 'Billed' } } }] }, 'mappingDifficult', d => d.technical.mappings);
  add('mapping', { sourceObjectId: ids.objectOrder, targetObjectId: ids.objectSalesOrder, selectedForDelivery: true, testsApplicability: 'applicable',
    fieldMappings: [{ sourceField: 'name', targetField: 'externalId', transformationType: 'direct', isRequired: true }],
    goldenCases: [{ name: 'order key copied', input: { fields: { name: '#1001' }, metadata: {} }, expected: { fields: { externalId: '#1001' } } }] }, 'mappingEasy', d => d.technical.mappings);
  const link = (kind: string, from: [string, string], to: [string, string]) => { doc = edit(doc, { op: 'add_link', kind, from: { type: from[0], id: ids[from[1]] }, to: { type: to[0], id: ids[to[1]] } }, deps); };
  link('satisfied_by', ['requirement', 'requirement'], ['deliverable', 'deliverable']);
  link('tested_by', ['requirement', 'requirement'], ['mapping', 'mappingDifficult']);
  link('delivers', ['inclusion', 'inclusion'], ['deliverable', 'deliverable']);
  doc = edit(doc, { op: 'set_delivery_fields', patch: { commercialInputs: { disposition: 'unknown', internalNotes: `Internal margin note: ${FIXTURE_PRIVATE.margin}` } } }, deps);
  const aliases: [keyof EngagementDocument['scope'] | keyof EngagementDocument['delivery'], string, string][] = [['requirements', 'requirement', 'x-c1000000000a'], ['outcomes', 'outcome', 'x-c1000000000b'], ['inclusions', 'inclusion', 'x-c1000000000c'], ['exclusions', 'exclusion', 'x-c1000000000d'], ['deliverables', 'deliverable', 'x-c1000000000e'], ['acceptanceCriteria', 'criterion', 'x-c1000000000f']];
  const copy = structuredClone(doc);
  for (const [collection, name, alias] of aliases) {
    const holder = (collection in copy.scope ? copy.scope : copy.delivery) as unknown as Record<string, { id: string; externalAlias?: string }[]>;
    const row = holder[collection].find(r => r.id === ids[name]); if (!row) throw new Error(`alias target ${name} missing`); row.externalAlias = alias;
  }
  return { document: copy, ids };
}

/** Correct structured answers for a task, read from the reviewed scenario. */
export function correctAnswers(scenario: Scenario, taskId: string): TaskAnswers {
  const task = findTask(scenario, taskId); if (!task) throw new Error(`unknown task ${taskId}`);
  return { choices: Object.fromEntries(task.questions.map(q => [q.id, q.correctChoiceId])) };
}
export function wrongAnswers(scenario: Scenario, taskId: string): TaskAnswers {
  const task = findTask(scenario, taskId); if (!task) throw new Error(`unknown task ${taskId}`);
  return { choices: Object.fromEntries(task.questions.map(q => [q.id, (q.choices.find(c => c.id !== q.correctChoiceId) ?? q.choices[0]).id])) };
}
export interface Solved { document: EngagementDocument; evidence: PracticeEvidence }
const scenarioIds = (scenario: Scenario) => {
  const doc = scenario.startDocument;
  return { question: doc.discovery.questions[0].id, responses: doc.discovery.responses.map(r => r.id), contradiction: doc.discovery.contradictions[0].id, deliverable: doc.delivery.deliverables[0].id };
};
/** Performs one task's artifact work through real domain operations. */
export function solveTask(scenario: Scenario, input: Solved, taskId: string, deps: AuthoringDeps): Solved {
  const ids = scenarioIds(scenario); let doc = input.document; let evidence = input.evidence;
  switch (taskId) {
    case 'record-purpose': doc = edit(doc, { op: 'set_context', patch: { purpose: 'Confirm how paid orders reach the ERP so billing is complete at period close', currentProcess: 'A vendor connector moves orders; finance reconciles missing orders by hand each month' } }, deps); break;
    case 'capture-third-response': doc = edit(doc, { op: 'add_record', type: 'response', record: { questionId: ids.question, respondentRole: 'it_lead', respondentRef: 'R-IT-1', recordedByRole: 'consultant', recordedAt: T_LEARNER, sourceRef: 'interview-it-1', text: 'The ERP is the system of record; the storefront keeps a read copy.', evidenceLabel: 'reported' } }, deps); break;
    case 'resolve-ownership': doc = edit(doc, { op: 'resolve_contradiction', contradictionId: ids.contradiction, decision: { statement: 'The ERP owns the customer record', rationale: 'Finance and IT both confirm the ERP is authoritative; the storefront keeps a copy', responsibleRole: 'engagement_lead', selectedValue: 'erp' }, affectedLinks: [] }, deps); break;
    case 'promote-and-link': {
      doc = edit(doc, { op: 'promote_response', responseId: ids.responses[0], kind: 'requirement', statement: 'Customer master data is edited only in the ERP' }, deps);
      const requirement = last(doc.scope.requirements);
      doc = edit(doc, { op: 'add_link', kind: 'satisfied_by', from: { type: 'requirement', id: requirement.id }, to: { type: 'deliverable', id: ids.deliverable } }, deps); break;
    }
    case 'commercial-disposition': doc = edit(doc, { op: 'set_delivery_fields', patch: { commercialInputs: { ...doc.delivery.commercialInputs, disposition: 'deferred' } } }, deps); break;
    case 'baseline-and-export': {
      const result = createBaseline(doc, deps); if (result.ok === false) throw new Error(result.message);
      doc = result.document;
      const pkg = generatePackage(doc, result.baseline.id, 'external_review', { generatedAt: T_LEARNER, packageId: 'pkg_c1000001', training: true });
      evidence = { lastPackage: { baselineId: result.baseline.id, audience: 'external_review', audienceDigest: pkg.audienceDigest } }; break;
    }
    default: throw new Error(`no solution for ${taskId}`);
  }
  return { document: doc, evidence };
}
/** Solves tasks in scenario order up to and including `taskId` (all tasks when omitted). */
export function solveThrough(scenario: Scenario, taskId?: string, deps: AuthoringDeps = counterDeps(0xd0000001, T_LEARNER)): Solved {
  let state: Solved = { document: scenario.startDocument, evidence: {} };
  for (const task of scenario.tasks) { state = solveTask(scenario, state, task.id, deps); if (task.id === taskId) break; }
  return state;
}

/** Maximum retained history and reflections on a solved document, for real-worker fit checks. */
export async function buildMaximalState(scenario: Scenario): Promise<{ state: import('../../../../src/blueprint/practice/contracts').PracticeState; evidence: PracticeEvidence; baselineId: string; answers: Record<string, TaskAnswers> }> {
  const { LIMITS, SAVED_AT_PROBE } = await import('../../../../src/blueprint/practice/contracts');
  const { assessAll } = await import('../../../../src/blueprint/practice/grader');
  const { attemptFrom } = await import('../../../../src/blueprint/practice/sessions');
  const solved = solveThrough(scenario);
  const second = createBaseline(solved.document, counterDeps(0xb0000001, T_LEARNER)); if (second.ok === false) throw new Error(second.message);
  const document = second.document; const baselineId = second.baseline.id;
  const external = generatePackage(document, baselineId, 'external_review', { generatedAt: T_LEARNER, packageId: 'pkg_b0000001', training: true });
  const evidence: PracticeEvidence = { lastPackage: { baselineId, audience: 'external_review', audienceDigest: external.audienceDigest } };
  const reflection = String.fromCharCode(1).repeat(LIMITS.reflectionChars);
  const answers: Record<string, TaskAnswers> = Object.fromEntries(scenario.tasks.map(t => [t.id, { ...correctAnswers(scenario, t.id), reflection }]));
  const assessments = await assessAll(scenario, document, id => answers[id], evidence);
  const tasks = Object.fromEntries(scenario.tasks.map((t, i) => [t.id, {
    answers: answers[t.id], hintsUsed: t.hints.length, assisted: true, totalAttempts: LIMITS.counter,
    attempts: Array.from({ length: LIMITS.attemptsPerTask }, (_, n) => ({ ...attemptFrom(scenario, assessments[i], { at: SAVED_AT_PROBE, epoch: LIMITS.counter, evidenceGen: LIMITS.counter, answers: answers[t.id], hintsUsed: t.hints.length, assisted: true }), attempt: LIMITS.counter - n })),
  }]));
  return { state: { document, checkpoint: solveThrough(scenario, 'commercial-disposition').document, progress: { currentTaskId: 'baseline-and-export', tasks }, epoch: LIMITS.counter }, evidence, baselineId, answers };
}
