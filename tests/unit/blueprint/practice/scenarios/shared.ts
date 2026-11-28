// Deterministic builders for the shared-path D scenarios: d-orientation (C1–C3) and d-profile-comparison (D0).
import type { Scenario } from '../../../../../src/blueprint/practice/scenario';
import { Author, T_D, T_L, deps, fixAliases, question, scenarioObject, simulationEvidence, type Json, type Solved, type TaskSolver } from '../curriculumAuthoring';

export const ORIENTATION_PRIVATE = { interview: 'PRIVATE-INTERVIEW-SENTINEL-D1', margin: 'PRIVATE-MARGIN-SENTINEL-D1' };
const PROVENANCE_FIELDS = ['questionId', 'text', 'respondentRole', 'respondentRef', 'recordedByRole', 'recordedAt', 'sourceRef', 'evidenceLabel'];

export function buildOrientation(): { scenario: Json; names: Record<string, string> } {
  const a = Author.create(deps(0xd1000001, T_D), { title: 'Synthetic outfitters order flow (orientation)', customerRef: 'synthetic-orientation-ref', profile: 'integration_design', responsibleStaffRole: 'engagement_lead' });
  a.edit({ op: 'set_context', patch: { purpose: 'Confirm how paid web orders reach the ERP before month-end close', currentProcess: 'A vendor connector copies orders; finance chases gaps by hand', deliveryProcess: 'Discovery, scope review and technical handoff through the Squire proposal process' } })
    .edit({ op: 'set_interview_notes', text: `Internal interview notes (never shared): ${ORIENTATION_PRIVATE.interview}` })
    .add('question', { questionId: 'custom-order-owner', text: 'Which system owns a paid web order once it is placed?', applicability: 'applicable' }, 'question')
    .add('response', { questionId: a.id('question'), respondentRole: 'finance_lead', respondentRef: 'R-FIN-D1', recordedByRole: 'consultant', recordedAt: T_D, sourceRef: 'interview-finance-d1', text: 'The ERP owns the order once finance posts it.', evidenceLabel: 'reported' }, 'responseFinance')
    .add('response', { questionId: a.id('question'), respondentRole: 'ecommerce_manager', respondentRef: 'R-ECOM-D1', recordedByRole: 'consultant', recordedAt: T_D, sourceRef: 'interview-ecommerce-d1', text: 'The storefront owns the order; the ERP only copies it. I am not certain about refunds.', evidenceLabel: 'reported' }, 'responseEcommerce')
    .add('requirement', { statement: 'Every paid web order appears in the ERP before close', kind: 'integration', sourceResponseIds: [a.id('responseFinance')], shareable: true }, 'requirement')
    .add('outcome', { statement: 'No paid web order is missing at close', shareable: true }, 'outcome')
    .add('inclusion', { statement: 'Web order to ERP sales order design', disposition: { kind: 'linked' }, shareable: true }, 'inclusion')
    .add('exclusion', { statement: 'Returns and exchanges', shareable: true }, 'exclusion')
    .add('deliverable', { title: 'Order flow design', responsibleRole: 'integration_architect', shareable: true }, 'deliverable')
    .add('acceptance_criterion', { statement: 'Paid-order counts match at close', deliverableId: a.id('deliverable'), tolerance: { required: false }, shareable: true }, 'criterion')
    .link('satisfied_by', ['requirement', 'requirement'], ['deliverable', 'deliverable']).link('delivers', ['inclusion', 'inclusion'], ['deliverable', 'deliverable'])
    .edit({ op: 'set_delivery_fields', patch: { commercialInputs: { disposition: 'deferred', internalNotes: `Internal margin note: ${ORIENTATION_PRIVATE.margin}` } } });
  const names = { ...a.ids };
  const scenario = scenarioObject({
    id: 'd-orientation', title: 'Orientation: formats, provenance and custody (synthetic)', synopsis: 'Tell the master engagement apart from its readable packages, raw v1 and practice progress; keep two contradictory answers with their provenance; and practise saving, reopening and comparing engagement saves without replacing work implicitly.',
    path: 'shared', outcomeGroup: 'lesson', outcomeIds: ['C1', 'C2', 'C3'], sourceIds: ['engagement-document', 'package-projection', 'persistence-compare'],
    sections: ['section-engagement', 'section-discovery', 'section-scope', 'section-delivery', 'section-packages'], commands: ['edit'], allowedEdits: ['add_record', 'update_record', 'retire_record'],
    privateValues: Object.values(ORIENTATION_PRIVATE), startDocument: fixAliases(a.doc, 'd10000', a.previousDocument),
    anchors: [
      { id: 'keep-finance', kind: 'immutable_record', record: a.ref('response', 'responseFinance'), fields: PROVENANCE_FIELDS },
      { id: 'keep-ecommerce', kind: 'immutable_record', record: a.ref('response', 'responseEcommerce'), fields: PROVENANCE_FIELDS },
    ],
    tasks: [
      { id: 'formats', kind: 'reasoning_only', title: 'Four kinds of file', section: 'section-engagement', objective: 'Classify the master engagement, a readable package, a raw v1 Blueprint and practice progress.',
        instructions: ['Read the Formats reference: one private engagement save is the master; packages are readable projections of one baseline for one audience.', 'Raw v1 Blueprint files are the older technical contract format; they enter an engagement only through the import exercise.', 'Practice saves hold learning progress around a synthetic engagement and never open in the ordinary workbench.', 'Answer both questions.'],
        criteria: [], questions: [
          question('c1-master', 'record', 'Which file is the master you keep working in?', [['private-save', 'The private engagement save (.squire-engagement.private.json)'], ['review-package', 'The external review package'], ['raw-v1', 'A raw v1 Blueprint file'], ['practice-save', 'A practice progress file']]),
          question('c1-package', 'reason', 'What is a readable package relative to the master?', [['projection', 'A readable projection of one frozen baseline for one audience'], ['second-master', 'A second editable copy that should be kept in sync'], ['permission', 'Proof that the engagement may run']]),
        ],
        hints: ['Only one of these files is edited over time. Reference only: a raw legacy Blueprint has numeric schemaVersion 1, not the string "1"; practice-save versions are separate.', 'Packages are generated from a baseline, not typed into.', 'The master is private; packages are produced from it for an audience.'], solution: ['The private engagement save is the master. Reference only: a raw legacy Blueprint has numeric schemaVersion 1, not the string "1"; engagement and practice-save versions are separate contracts.', 'A package is a readable projection of one baseline for one audience.'] },
      { id: 'authority', kind: 'reasoning_only', title: 'What acceptance does not grant', section: 'section-engagement', objective: 'Reject the idea that recorded acceptance authorizes execution.',
        instructions: ['Read the Authority reference: readiness, recorded scope acceptance, technical evidence and runtime authorization are four different things.', 'Answer the question.'],
        criteria: [], questions: [question('c1-accepted', 'reason', 'A sponsor accepted the scope baseline. What may happen next?', [['scope-only', 'The scope is recorded as accepted; nothing gains permission to run or connect'], ['may-execute', 'The integration may now execute in production'], ['issue-credentials', 'Customer credentials may now be requested and stored']])],
        hints: ['Acceptance is about the words of a baseline.', 'Runtime authority comes from a separate process outside Blueprint.', 'Blueprint records acceptance as an operator assertion; it never enables anything. Setting metadata.evidenceLevel to approved does not create GitHub-derived attestations or execution authority.'], solution: ['Recorded acceptance covers the scope content only and grants no runtime, credential or execution authority. Setting legacy metadata.evidenceLevel to approved does not create verified attestations or execution authority.'] },
      { id: 'two-roles', kind: 'artifact', title: 'Keep both answers', section: 'section-discovery', objective: 'Record the disagreement between finance and ecommerce without overwriting either answer.', anchors: ['keep-finance', 'keep-ecommerce'],
        instructions: ['Open Discovery. Compare the two responses to the order-ownership question: role, source, time and stated uncertainty.', 'Add a contradiction record that names the question and both responses.', 'Do not edit or retire either response; the contradiction is how the disagreement is kept.', 'Answer both questions, then check.'],
        criteria: [
          { id: 'c2-provenance', kind: 'bank_and_response_provenance', args: { fixtureResponses: [a.id('responseFinance'), a.id('responseEcommerce')], bankPaths: [], customQuestionIds: [] } },
          { id: 'c2-contradiction', kind: 'record_obligations', args: { targets: [
            { related: { type: 'contradiction', source: a.ref('response', 'responseFinance'), relation: { kind: 'field', field: 'contradiction.responseIds', createdEnd: 'holder' } }, obligations: ['active'] },
            { related: { type: 'contradiction', source: a.ref('response', 'responseEcommerce'), relation: { kind: 'field', field: 'contradiction.responseIds', createdEnd: 'holder' } }, obligations: ['active'] },
          ] } },
        ],
        questions: [
          question('c2-keep', 'next_safe_action', 'Finance and ecommerce disagree about who owns the order. What do you record now?', [['keep-both', 'Keep both attributed answers and record a contradiction to resolve later'], ['overwrite', 'Replace the ecommerce answer with the finance answer'], ['latest', 'Keep only the most recent answer']]),
          question('c2-login', 'reason', 'Does staff-recorded discovery need the customer to log in?', [['no-login', 'No: staff record who said what, from which source and when'], ['login', 'Yes: answers count only when a customer types them']]),
        ],
        hints: ['A disagreement is information, not an error to delete.', 'Discovery has a contradiction record type.', 'Add a contradiction with the question and both response IDs; leave the responses unchanged.'], solution: ['Add a contradiction naming the order-ownership question and both responses.', 'Leave both responses, their roles, sources and times unchanged.'] },
      { id: 'custody', kind: 'artifact', title: 'Save, reopen and compare', section: 'section-packages', objective: 'Save and reopen practice work, then choose the safe action for older, newer and conflicting engagement saves.',
        instructions: ['Save this practice file, then open the same file again from the start panel.', 'Open the custody comparison activity and classify each bundled engagement save pair: older, newer and conflicting.', 'Choose the next safe action for each; never replace current work implicitly.', 'Answer the question, then check.'],
        criteria: [
          { id: 'c3-restored', kind: 'session_restored', args: {} },
          { id: 'c3-older', kind: 'simulation_outcome', args: { activityId: 'custody-comparison', eventId: 'older', outcomeId: 'keep-current' } },
          { id: 'c3-newer', kind: 'simulation_outcome', args: { activityId: 'custody-comparison', eventId: 'newer', outcomeId: 'review-then-replace' } },
          { id: 'c3-conflict', kind: 'simulation_outcome', args: { activityId: 'custody-comparison', eventId: 'conflicting', outcomeId: 'open-separately' } },
        ],
        questions: [question('c3-share', 'record', 'Which file may leave the team for customer review?', [['review-package', 'The external review package generated from a baseline'], ['private-save', 'The private engagement save'], ['practice-save', 'The practice progress file']])],
        hints: ['Reopening proves the save round-trips; it does not prove who wrote it.', 'Compare revision numbers and content: older, newer or both changed.', 'When both changed, open the other save separately and reconcile by hand.'], solution: ['Save practice, reopen the same file.', 'Older save: keep current work. Newer save: review the differences, then replace deliberately. Conflicting saves: open separately and reconcile.'] },
    ],
  });
  return { scenario, names };
}

export const ORIENTATION_SOLUTIONS: Record<string, (names: Record<string, string>) => TaskSolver> = {
  formats: () => (_s, state) => state,
  authority: () => (_s, state) => state,
  'two-roles': names => (_s, state) => { const a = new Author(state.document, deps(0xd1800001, T_L)); a.add('contradiction', { questionId: names.question, responseIds: [names.responseFinance, names.responseEcommerce] }, 'contradiction'); return { ...state, document: a.doc, ops: [...state.ops, ...a.ops] }; },
  custody: () => (_s, state): Solved => ({ ...state, evidence: simulationEvidence(state.document, 'custody-comparison', [['older', 'keep-current'], ['newer', 'review-then-replace'], ['conflicting', 'open-separately']], { ...state.evidence, restoredSession: true }) }),
};

export function buildProfileComparison(): { scenario: Json; names: Record<string, string> } {
  const a = Author.create(deps(0xd0000001, T_D), { title: 'Synthetic close checklist (profile comparison)', customerRef: 'synthetic-profile-ref', profile: 'integration_design', responsibleStaffRole: '' });
  a.add('requirement', { statement: 'Month-end close follows one written checklist', kind: 'business', sourceResponseIds: [], shareable: true }, 'requirement')
    .add('deliverable', { title: 'Close checklist', responsibleRole: 'finance_lead', shareable: true }, 'deliverable')
    .link('satisfied_by', ['requirement', 'requirement'], ['deliverable', 'deliverable']);
  const names = { ...a.ids };
  const scenario = scenarioObject({
    id: 'd-profile-comparison', title: 'Engagement context and profile (synthetic)', synopsis: 'Record why an engagement exists and who is responsible, then compare business-only and integration profiles by declaring a justified not-applicable integration design.',
    path: 'shared', outcomeGroup: 'lesson', outcomeIds: ['D0'], sourceIds: ['engagement-authoring', 'readiness-stages'],
    sections: ['section-engagement', 'section-technical', 'section-readiness'], commands: ['edit'], allowedEdits: ['set_context', 'set_profile', 'set_technical_fields'],
    startDocument: fixAliases(a.doc, 'd00000', a.previousDocument), anchors: [],
    tasks: [
      { id: 'business-context', kind: 'artifact', title: 'Business context', section: 'section-engagement', objective: 'Record the purpose, current process, delivery process and responsible staff role.',
        instructions: ['Open Engagement. Enter why this engagement exists and what happens today.', 'Enter how the work is delivered through the existing Squire process.', 'Enter the responsible staff role: a role, never a person name.', 'Answer the question, then check.'],
        criteria: [{ id: 'd0-context', kind: 'context_complete', args: { fields: ['context.purpose', 'context.currentProcess', 'context.deliveryProcess', 'context.responsibleStaffRole'] } }],
        questions: [question('d0-role', 'reason', 'Why record a responsible staff role?', [['accountable', 'Someone is accountable for moving the engagement to review'], ['login', 'It creates a login for that person'], ['approval', 'It approves the scope automatically']])],
        hints: ['Four context fields must be non-blank.', 'Use a role label such as engagement_lead.', 'Purpose says why; current process says what happens today.'], solution: ['Fill purpose, current process, delivery process and responsible staff role.'] },
      { id: 'applicability', kind: 'artifact', title: 'Business-only with a reason', section: 'section-technical', objective: 'Switch to the business-only profile and record why integration design is not applicable.', prerequisites: ['business-context'],
        instructions: ['This checklist engagement changes no system, so the integration design does not apply.', 'Open Engagement and set the profile to business_only.', 'Open Technical and set not-applicable to [{"section": "integration_design", "reason": "…"}] with a real reason; invalid JSON is refused and your text stays for correction.', 'Answer the question, then check.'],
        criteria: [{ id: 'd0-not-applicable', kind: 'not_applicable_justified', args: { section: 'integration_design', profile: 'business_only' } }],
        questions: [question('d0-ready', 'reason', 'The business-only technical handoff stage now shows met. What does that mean?', [['not-technical', 'Integration design was declared not applicable; nothing is integration-ready'], ['integration-ready', 'The integration is ready to build'], ['accepted', 'The customer accepted the technical design']])],
        hints: ['A profile change alone leaves a finding: the reason is missing.', 'The not-applicable entry needs the integration_design section and a non-blank reason.', 'Set profile business_only, then notApplicable [{"section":"integration_design","reason":"No system changes; checklist only"}].'], solution: ['Set the profile to business_only.', 'Record notApplicable integration_design with a non-blank reason.'] },
    ],
  });
  return { scenario, names };
}
export const PROFILE_SOLUTIONS: Record<string, (names: Record<string, string>) => TaskSolver> = {
  'business-context': () => (_s, state) => { const a = new Author(state.document, deps(0xd0800001, T_L)); a.edit({ op: 'set_context', patch: { purpose: 'Standardize month-end close', currentProcess: 'Each accountant follows personal notes', deliveryProcess: 'Scope review through the Squire proposal process', responsibleStaffRole: 'engagement_lead' } }); return { ...state, document: a.doc, ops: [...state.ops, ...a.ops] }; },
  applicability: () => (_s, state) => { const a = new Author(state.document, deps(0xd0810001, T_L)); a.edit({ op: 'set_profile', profile: 'business_only' }).edit({ op: 'set_technical_fields', patch: { notApplicable: [{ section: 'integration_design', reason: 'No system changes; the checklist is a business process only' }] } }); return { ...state, document: a.doc, ops: [...state.ops, ...a.ops] }; },
};
export type BuiltScenario = ReturnType<typeof buildOrientation>;
export type { Scenario };
