// Deterministic builders for the discovery-path D lessons: d-discovery (D1, D2) and d-scope-delivery (D3–D5).
import { QUESTIONNAIRE } from '../../../../../src/blueprint/schema/questionnaire';
import { Author, T_D, T_L, deps, fixAliases, packageEvidence, question, scenarioObject, type Json, type Solved, type TaskSolver } from '../curriculumAuthoring';

const PROVENANCE = ['questionId', 'text', 'respondentRole', 'respondentRef', 'recordedByRole', 'recordedAt', 'sourceRef', 'evidenceLabel'];
export const BANK_OWNERSHIP = QUESTIONNAIRE.find(q => q.path === 'ownership')!.question;
const step = (state: Solved, start: number, change: (a: Author) => void): Solved => { const a = new Author(state.document, deps(start, T_L)); change(a); return { ...state, document: a.doc, ops: [...state.ops, ...a.ops] }; };

export function buildDiscovery(): { scenario: Json; names: Record<string, string> } {
  const a = Author.create(deps(0xd2000001, T_D), { title: 'Synthetic apparel returns and orders (discovery)', customerRef: 'synthetic-discovery-ref', profile: 'integration_design', responsibleStaffRole: 'engagement_lead' });
  a.edit({ op: 'set_context', patch: { purpose: 'Find out who owns orders and refunds before designing any integration', currentProcess: 'Orders flow through a vendor connector; refunds are keyed by hand', deliveryProcess: 'Discovery then scope review through the Squire proposal process' } })
    .add('question', { questionId: 'custom-order-owner', text: 'Which system owns a paid order?', applicability: 'applicable' }, 'qOrder')
    .add('response', { questionId: a.id('qOrder'), respondentRole: 'finance_lead', respondentRef: 'R-FIN-D2', recordedByRole: 'consultant', recordedAt: T_D, sourceRef: 'interview-finance-d2', text: 'The ERP owns paid orders.', evidenceLabel: 'reported' }, 'orderFinance')
    .add('response', { questionId: a.id('qOrder'), respondentRole: 'ecommerce_manager', respondentRef: 'R-ECOM-D2', recordedByRole: 'consultant', recordedAt: T_D, sourceRef: 'interview-ecommerce-d2', text: 'The storefront owns paid orders.', evidenceLabel: 'reported' }, 'orderEcommerce')
    .add('contradiction', { questionId: a.id('qOrder'), responseIds: [a.id('orderFinance'), a.id('orderEcommerce')] }, 'orderConflict')
    .add('question', { questionId: 'custom-refund-owner', text: 'Who approves a refund before it posts?', applicability: 'applicable' }, 'qRefund')
    .add('response', { questionId: a.id('qRefund'), respondentRole: 'support_lead', respondentRef: 'R-SUP-D2', recordedByRole: 'consultant', recordedAt: T_D, sourceRef: 'interview-support-d2', text: 'Support approves refunds under 100.', evidenceLabel: 'reported' }, 'refundSupport')
    .add('response', { questionId: a.id('qRefund'), respondentRole: 'finance_lead', respondentRef: 'R-FIN-D2', recordedByRole: 'consultant', recordedAt: T_D, sourceRef: 'interview-finance-d2b', text: 'Finance approves every refund.', evidenceLabel: 'reported' }, 'refundFinance')
    .add('contradiction', { questionId: a.id('qRefund'), responseIds: [a.id('refundSupport'), a.id('refundFinance')] }, 'refundConflict')
    .edit({ op: 'resolve_contradiction', contradictionId: a.id('refundConflict'), decision: { statement: 'Finance approves every refund', rationale: 'Finance owns the ledger impact of refunds', responsibleRole: 'engagement_lead', selectedValue: 'finance' }, affectedLinks: [] });
  a.name('refundDecision', a.doc.decisions[0].id)
    .add('requirement', { statement: 'Refund approval follows the recorded decision', kind: 'business', sourceResponseIds: [a.id('refundFinance')], shareable: true }, 'refundRequirement')
    .link('decided_by', ['requirement', 'refundRequirement'], ['decision', 'refundDecision'])
    .add('deliverable', { title: 'Order and refund ownership summary', responsibleRole: 'engagement_lead', shareable: true }, 'deliverable')
    .add('follow_up', { text: 'Confirm the refund approval limit in writing', ownerRole: '', condition: '', state: 'open' }, 'followUp');
  const names = { ...a.ids };
  const scenario = scenarioObject({
    id: 'd-discovery', title: 'Discovery: questions, provenance and decisions (synthetic)', synopsis: 'Use the question bank and a custom question, record attributed answers, an owned follow-up and a reference-only evidence record, promote an answer to a requirement, resolve a contradiction and supersede a decision without losing history.',
    path: 'discovery', outcomeGroup: 'lesson', outcomeIds: ['D1', 'D2'], sourceIds: ['question-bank', 'engagement-authoring', 'engagement-references'],
    sections: ['section-engagement', 'section-discovery', 'section-scope', 'section-delivery', 'section-readiness'], commands: ['edit', 'questionBank'], // Task 7 finding: links and decision supersession are edited in Readiness and traceability
    allowedEdits: ['add_record', 'update_record', 'retire_record', 'add_link', 'remove_link', 'promote_response', 'resolve_contradiction', 'supersede_decision'],
    startDocument: fixAliases(a.doc, 'd20000', a.previousDocument),
    anchors: [
      { id: 'keep-order-fin', kind: 'immutable_record', record: a.ref('response', 'orderFinance'), fields: PROVENANCE },
      { id: 'keep-order-ecom', kind: 'immutable_record', record: a.ref('response', 'orderEcommerce'), fields: PROVENANCE },
      { id: 'keep-refund-sup', kind: 'immutable_record', record: a.ref('response', 'refundSupport'), fields: PROVENANCE },
      { id: 'keep-refund-fin', kind: 'immutable_record', record: a.ref('response', 'refundFinance'), fields: PROVENANCE },
    ],
    tasks: [
      { id: 'bank-and-custom', kind: 'artifact', title: 'Bank and custom questions', section: 'section-discovery', objective: 'Add the ownership bank question and a custom returns-window question, each with an attributed response.', anchors: ['keep-order-fin', 'keep-order-ecom'],
        instructions: ['Load the question bank and add the ownership question unchanged; its bank path is its question ID.', 'Add a custom question with question ID custom-returns-window asking how many days a return is accepted.', 'Record one response to each with respondent role, recorded-by role, time, source reference and evidence label reported.', 'Leave the existing order answers untouched. Answer the question, then check.'],
        criteria: [{ id: 'd1-bank', kind: 'bank_and_response_provenance', args: { fixtureResponses: [a.id('orderFinance'), a.id('orderEcommerce')], bankPaths: ['ownership'], customQuestionIds: ['custom-returns-window'] } }],
        questions: [question('d1-unanswered', 'reason', 'A question has no response yet. What does that tell you?', [['unknown', 'Nothing yet: unanswered is unknown, not no'], ['no', 'The customer said no'], ['not-needed', 'The question does not apply']])],
        hints: ['Bank questions keep their bank path and exact wording.', 'A custom question uses a custom- question ID that no bank entry uses.', 'Each response needs role, recorded-by role, time, source and a reported label.'], solution: ['Add question ownership with the bank wording and one attributed response.', 'Add question custom-returns-window with one attributed response.'] },
      { id: 'response-evidence', kind: 'artifact', title: 'Follow-up and evidence', section: 'section-discovery', objective: 'Give the open follow-up an owner and condition, and record a reference-only evidence item linked to the refund requirement.', prerequisites: ['bank-and-custom'],
        instructions: ['Open the follow-up about the refund approval limit and name its owner role and the condition that closes it.', 'Add an evidence record labelled reported with the source reference of the document reviewed.', 'Link the refund requirement to it with evidenced_by.', 'Answer the question, then check.'],
        criteria: [{ id: 'd1-follow', kind: 'record_obligations', args: { targets: [
          { ref: a.ref('follow_up', 'followUp'), obligations: ['active', 'owner', 'structured_value'] },
          { related: { type: 'evidence', source: a.ref('requirement', 'refundRequirement'), relation: { kind: 'link', link: 'evidenced_by', createdEnd: 'to' } }, obligations: ['active', 'structured_value'] },
        ] } }],
        questions: [question('d1-evidence', 'reason', 'The evidence record cites a refund policy PDF. What does it establish?', [['reference', 'What was reviewed and where; it is not proof that a live system was tested'], ['tested', 'That the refund flow was tested in production'], ['accepted', 'That the customer accepted the requirement']])],
        hints: ['A follow-up without an owner has no one to close it.', 'Evidence labels classify the source: reported, assumed or inferred.', 'Link from the requirement to the new evidence record with evidenced_by.'], solution: ['Set the follow-up owner role and condition.', 'Add evidence labelled reported with a source reference and link the refund requirement to it with evidenced_by.'] },
      { id: 'promote', kind: 'artifact', title: 'Promote an answer', section: 'section-scope', objective: 'Promote the finance order answer to a requirement and link it to the deliverable.', prerequisites: ['bank-and-custom'],
        instructions: ['Promote the finance answer about paid orders to a requirement; the requirement keeps a derived_from link to that response.', 'Link the new requirement to the ownership summary deliverable with satisfied_by.', 'Answer the question, then check.'],
        criteria: [{ id: 'd1-promote', kind: 'promoted_requirement', fromResponseIds: [a.id('orderFinance')], deliverableId: a.id('deliverable') }],
        questions: [question('d1-derived', 'reason', 'Why promote rather than retype the answer as a new requirement?', [['provenance', 'Promotion keeps the link to who said it and when'], ['faster', 'It is only faster to type'], ['approval', 'Promotion approves the requirement']])],
        hints: ['Use the promote action on the response itself.', 'Promotion adds derived_from; delivery coverage is a separate link. Legacy reference: a measurable flag is a declaration, not proof of measurement; a measurable criterion describes the records, interval and acceptable result.', 'Add satisfied_by from the new requirement to the deliverable.'], solution: ['Promote the finance paid-order response to a requirement.', 'Link it satisfied_by the ownership summary deliverable.'] },
      { id: 'resolve', kind: 'artifact', title: 'Resolve a contradiction', section: 'section-discovery', objective: 'Resolve the order-ownership contradiction with a reasoned decision.',
        instructions: ['Resolve the open contradiction about paid orders.', 'State the decision, the rationale and the responsible role; keep both answers.', 'Answer the question, then check.'],
        criteria: [{ id: 'd2-resolve', kind: 'contradiction_resolved', contradictionId: a.id('orderConflict') }],
        questions: [question('d2-answers', 'next_safe_action', 'After resolving, what happens to the two original answers?', [['kept', 'Both stay as recorded; the decision explains the choice'], ['delete-loser', 'The losing answer is deleted'], ['edit-loser', 'The losing answer is edited to agree']])],
        hints: ['Resolution creates a decision; it never rewrites answers.', 'Rationale and responsible role are required.', 'Use the resolve action on the order contradiction.'], solution: ['Resolve the order contradiction with a decision statement, rationale and responsible role.'] },
      { id: 'supersede', kind: 'artifact', title: 'Supersede a decision', section: 'section-discovery', objective: 'Replace the refund decision and move its justifying link to the new decision without deleting history.', anchors: ['keep-refund-sup', 'keep-refund-fin'],
        instructions: ['Supersede the refund decision: support approves refunds under 100 and finance approves the rest.', 'The contradiction now points to the new decision, but links do not move automatically.', 'Remove the refund requirement\'s decided_by link to the old decision and add one to the new decision.', 'Answer the question, then check.'],
        criteria: [{ id: 'd2-supersede', kind: 'decision_replaced', args: { contradictionId: a.id('refundConflict'), originalDecisionId: a.id('refundDecision'), links: [{ kind: 'decided_by', from: a.ref('requirement', 'refundRequirement') }] } }],
        questions: [question('d2-history', 'reason', 'What remains of the old refund decision?', [['history', 'It stays, marked superseded by the new decision'], ['deleted', 'It is deleted'], ['current', 'It remains the current justification']])],
        hints: ['Supersession keeps the old decision and names its replacement.', 'The requirement still points at the old decision until you move the link.', 'Remove the old decided_by link, then add decided_by to the new decision.'], solution: ['Supersede the refund decision with a new statement, rationale and role.', 'Remove the old decided_by link from the refund requirement and add decided_by to the new decision.'] },
    ],
  });
  return { scenario, names };
}

export const DISCOVERY_SOLUTIONS: Record<string, (names: Record<string, string>) => TaskSolver> = {
  'bank-and-custom': () => (_s, state) => step(state, 0xd2800001, a => {
    a.add('question', { questionId: 'ownership', text: BANK_OWNERSHIP, applicability: 'applicable' }, 'bank')
      .add('response', { questionId: a.id('bank'), respondentRole: 'it_lead', respondentRef: 'R-IT-D2', recordedByRole: 'consultant', recordedAt: T_L, sourceRef: 'interview-it-d2', text: 'The ERP owns orders and customers; the storefront consumes them.', evidenceLabel: 'reported' }, 'bankAnswer')
      .add('question', { questionId: 'custom-returns-window', text: 'How many days after delivery is a return accepted?', applicability: 'applicable' }, 'custom')
      .add('response', { questionId: a.id('custom'), respondentRole: 'support_lead', respondentRef: 'R-SUP-D2', recordedByRole: 'consultant', recordedAt: T_L, sourceRef: 'interview-support-d2b', text: 'Thirty days.', evidenceLabel: 'reported' }, 'customAnswer');
  }),
  'response-evidence': n => (_s, state) => step(state, 0xd2810001, a => {
    a.edit({ op: 'update_record', type: 'follow_up', id: n.followUp, patch: { ownerRole: 'finance_lead', condition: 'Written limit received before scope review' } })
      .add('evidence', { label: 'reported', statement: 'Refund policy PDF reviewed in the finance interview', sourceRef: 'refund-policy-2026.pdf' }, 'evidence')
      .name('refundRequirement', n.refundRequirement).link('evidenced_by', ['requirement', 'refundRequirement'], ['evidence', 'evidence']);
  }),
  promote: n => (_s, state) => step(state, 0xd2820001, a => {
    a.edit({ op: 'promote_response', responseId: n.orderFinance, kind: 'requirement', statement: 'The ERP remains the system of record for paid orders' });
    a.name('promoted', a.doc.scope.requirements[a.doc.scope.requirements.length - 1].id).name('deliverable', n.deliverable).link('satisfied_by', ['requirement', 'promoted'], ['deliverable', 'deliverable']);
  }),
  resolve: n => (_s, state) => step(state, 0xd2830001, a => { a.edit({ op: 'resolve_contradiction', contradictionId: n.orderConflict, decision: { statement: 'The ERP owns paid orders', rationale: 'Finance posts and reconciles paid orders in the ERP', responsibleRole: 'engagement_lead', selectedValue: 'erp' }, affectedLinks: [] }); }),
  supersede: n => (_s, state) => step(state, 0xd2840001, a => {
    a.edit({ op: 'supersede_decision', decisionId: n.refundDecision, decision: { statement: 'Support approves refunds under 100; finance approves the rest', rationale: 'Finance confirmed the written limit', responsibleRole: 'engagement_lead', selectedValue: 'split' } });
    const next = a.doc.decisions.find(d => d.id === a.doc.decisions.find(x => x.id === n.refundDecision)!.supersededById)!;
    a.name('refundRequirement', n.refundRequirement).name('old', n.refundDecision).name('next', next.id);
    a.edit({ op: 'remove_link', id: a.linkId('decided_by', ['requirement', 'refundRequirement'], ['decision', 'old']) }).link('decided_by', ['requirement', 'refundRequirement'], ['decision', 'next']);
  }),
};

export const SCOPE_PRIVATE = { margin: 'PRIVATE-MARGIN-SENTINEL-D3', interview: 'PRIVATE-INTERVIEW-SENTINEL-D3' };
export function buildScopeDelivery(): { scenario: Json; names: Record<string, string> } {
  const a = Author.create(deps(0xd3000001, T_D), { title: 'Synthetic outdoor gear order flow (scope and delivery)', customerRef: 'synthetic-scope-ref', profile: 'integration_design', responsibleStaffRole: 'engagement_lead' });
  a.edit({ op: 'set_context', patch: { purpose: 'Scope how paid web orders reach the ERP before close', currentProcess: 'A vendor connector copies orders; finance fixes gaps by hand', deliveryProcess: 'Scope review then technical handoff through the Squire proposal process' } })
    .edit({ op: 'set_interview_notes', text: `Internal interview notes (never shared): ${SCOPE_PRIVATE.interview}` })
    .add('question', { questionId: 'custom-order-flow', text: 'What must be true of paid orders at close?', applicability: 'applicable' }, 'question')
    .add('response', { questionId: a.id('question'), respondentRole: 'finance_lead', respondentRef: 'R-FIN-D3', recordedByRole: 'consultant', recordedAt: T_D, sourceRef: 'interview-finance-d3', text: 'Every paid order must be in the ERP at close.', evidenceLabel: 'reported' }, 'response')
    .add('requirement', { statement: 'Every paid web order is created in the ERP before close', kind: 'integration', sourceResponseIds: [a.id('response')], shareable: true }, 'requirement')
    .add('deliverable', { title: 'Order-to-ERP integration design', responsibleRole: '', shareable: true }, 'deliverable')
    .add('outcome', { statement: '', shareable: true }, 'outcome')
    .add('inclusion', { statement: 'Paid web order to ERP sales order design', disposition: { kind: 'unresolved', ownerRole: 'engagement_lead', condition: 'Deliverable agreed' }, shareable: true }, 'inclusion')
    .add('exclusion', { statement: '', shareable: true }, 'exclusion')
    .add('option', { statement: '' }, 'option')
    .add('assumption', { statement: 'The connector schedule stays hourly', ownerRole: '', condition: '', reviewable: false }, 'assumption')
    .add('constraint', { statement: '' }, 'constraint')
    .add('dependency', { statement: '' }, 'dependency')
    .add('risk', { statement: 'Connector retries may duplicate orders', severity: 'medium' }, 'risk')
    .add('unknown', { statement: 'Amount tolerance for the order tie-out', critical: false, ownerRole: '', resolutionCondition: '', blocks: [] }, 'unknown')
    .add('acceptance_criterion', { statement: 'Paid-order totals tie out between storefront and ERP', tolerance: { required: false }, shareable: true }, 'criterion')
    .add('milestone', { title: 'Scope review', shareable: true }, 'milestone')
    .add('change_request', { statement: 'Customer asked to add gift-card orders', state: 'open' }, 'change')
    .edit({ op: 'set_delivery_fields', patch: { commercialInputs: { disposition: 'unknown', internalNotes: `Internal margin note: ${SCOPE_PRIVATE.margin}` } } });
  const names = { ...a.ids };
  const scenario = scenarioObject({
    id: 'd-scope-delivery', title: 'Scope, delivery and review packages (synthetic)', synopsis: 'Complete the scope obligations with typed coverage, record delivery ownership and an explicit commercial disposition, disposition a change request, then freeze a baseline and export both audience packages without private content.',
    path: 'discovery', outcomeGroup: 'lesson', outcomeIds: ['D3', 'D4', 'D5'], sourceIds: ['engagement-records', 'engagement-references', 'readiness-stages', 'package-projection'],
    sections: ['section-engagement', 'section-discovery', 'section-scope', 'section-delivery', 'section-readiness', 'section-packages'], commands: ['edit', 'baseline', 'packages'],
    allowedEdits: ['add_record', 'update_record', 'retire_record', 'delete_record', 'add_link', 'remove_link', 'mark_shareable', 'set_delivery_fields'],
    privateValues: Object.values(SCOPE_PRIVATE), startDocument: fixAliases(a.doc, 'd30000', a.previousDocument), anchors: [],
    tasks: [
      { id: 'scope-records', kind: 'artifact', title: 'Scope records', section: 'section-scope', objective: 'Complete the outcome, exclusion, option, assumption, constraint, dependency and risk drafts.',
        instructions: ['Each draft record needs its structured content: statements, the assumption owner, condition and reviewable flag, and the risk disposition.', 'Write the exclusion as returns and exchanges handling so it stays visible.', 'Do not delete a draft to make a finding disappear.', 'Answer the question, then check.'],
        criteria: [{ id: 'd3-records', kind: 'record_obligations', args: { targets: [
          { ref: a.ref('outcome', 'outcome'), obligations: ['active', 'structured_value'] }, { ref: a.ref('exclusion', 'exclusion'), obligations: ['active', 'structured_value'] },
          { ref: a.ref('option', 'option'), obligations: ['active', 'structured_value'] }, { ref: a.ref('assumption', 'assumption'), obligations: ['active', 'owner', 'structured_value'] },
          { ref: a.ref('constraint', 'constraint'), obligations: ['active', 'structured_value'] }, { ref: a.ref('dependency', 'dependency'), obligations: ['active', 'structured_value'] },
          { ref: a.ref('risk', 'risk'), obligations: ['active', 'structured_value'] },
        ] } }],
        questions: [question('d3-exclude', 'reason', 'Returns are out of scope. What keeps that decision visible to the customer?', [['exclusion', 'An explicit shared exclusion'], ['omit', 'Leaving returns out of the document'], ['note', 'A private interview note']])],
        hints: ['Seven drafts, each with an empty or missing part.', 'The assumption needs owner, condition and reviewable true; the risk needs a disposition.', 'Fill every statement, the assumption owner/condition/reviewable, and the risk disposition.'], solution: ['Write the outcome, exclusion, option, constraint and dependency statements.', 'Give the assumption an owner, condition and reviewable true; give the risk a disposition.'] },
      { id: 'coverage', kind: 'artifact', title: 'Unknowns and typed coverage', section: 'section-scope', objective: 'Make the tolerance unknown critical and owned, require a tolerance on the criterion, and cover requirement, criterion and inclusion with typed links.',
        instructions: ['Mark the tolerance unknown critical, blocking technical handoff, with an owner role and resolution condition. Leave it unresolved.', 'Require a tolerance on the tie-out criterion and point it at the integration design deliverable.', 'Link the requirement satisfied_by the deliverable; link the inclusion delivers the deliverable and change its disposition to linked.', 'A coverage justification in free text is not a link. Answer the question, then check.'],
        criteria: [{ id: 'd3-coverage', kind: 'record_obligations', args: { targets: [
          { ref: a.ref('unknown', 'unknown'), obligations: ['active', 'owner', 'structured_value', 'technical_blocker'] },
          { ref: a.ref('acceptance_criterion', 'criterion'), obligations: ['active', 'required_tolerance', 'typed_coverage'] },
          { ref: a.ref('requirement', 'requirement'), obligations: ['active', 'typed_coverage'] },
          { ref: a.ref('inclusion', 'inclusion'), obligations: ['active', 'inclusion_disposition'], disposition: 'linked' },
        ] } }],
        questions: [question('d3-free-text', 'reason', 'Can a coverage justification sentence stand in for a satisfied_by link?', [['no', 'No: coverage is proved by typed links to active records'], ['yes', 'Yes, if the sentence is detailed']])],
        hints: ['Critical unknowns stay unresolved here, but they must be owned.', 'required_tolerance means tolerance.required is true; the value can stay empty.', 'Add satisfied_by and delivers links, then set the inclusion disposition to linked.'], solution: ['Set the unknown critical, blocking technical_handoff, with owner and resolution condition.', 'Set the criterion tolerance required and its deliverable; add satisfied_by and delivers links; set the inclusion disposition linked.'] },
      { id: 'delivery', kind: 'artifact', title: 'Delivery ownership', section: 'section-delivery', objective: 'Name the deliverable owner, target the milestone and record the estimate basis, support role and handoff role.',
        instructions: ['Give the integration design deliverable a responsible role and the scope review milestone a target.', 'Record the estimate basis and the support and handoff roles in Delivery.', 'Answer the question, then check.'],
        criteria: [
          { id: 'd4-owners', kind: 'record_obligations', args: { targets: [{ ref: a.ref('deliverable', 'deliverable'), obligations: ['active', 'owner'] }, { ref: a.ref('milestone', 'milestone'), obligations: ['active', 'structured_value'] }] } },
          { id: 'd4-basis', kind: 'field_nonempty', path: 'delivery.estimateBasis' },
          { id: 'd4-handoff', kind: 'field_nonempty', path: 'delivery.handoffRole' },
          { id: 'd4-support', kind: 'field_nonempty', path: 'delivery.supportRole' },
        ],
        questions: [question('d4-process', 'reason', 'Where does this delivery plan go next?', [['proposal', 'Into Squire\'s existing proposal and SOW process for review'], ['contract', 'It is a signed contract'], ['invoice', 'Straight to invoicing']])],
        hints: ['Owners are roles, not people.', 'The milestone needs a target such as a week.', 'Fill the deliverable responsible role, milestone target, estimate basis and handoff role. Legacy SOW section names are stored declarations, not guaranteed visible proposal headings.'], solution: ['Set the deliverable responsible role and the milestone target.', 'Record the estimate basis, support role and handoff role.'] },
      { id: 'change', kind: 'artifact', title: 'Change and commercial disposition', section: 'section-delivery', objective: 'Disposition the gift-card change request and defer commercial inputs without inventing a price.',
        instructions: ['Disposition the change request with a statement of what happens to scope.', 'Set commercial inputs to deferred with a basis explaining what is still unknown; do not enter a price nobody agreed.', 'Answer the question, then check.'],
        criteria: [
          { id: 'd4-change', kind: 'record_obligations', args: { targets: [{ ref: a.ref('change_request', 'change'), obligations: ['active', 'structured_value'] }] } },
          { id: 'd4-commercial', kind: 'field_equals', path: 'delivery.commercialInputs.disposition', anyOf: ['deferred'] },
        ],
        questions: [question('d4-price', 'next_safe_action', 'Pricing has not been discussed. What do you record?', [['deferred', 'Deferred, with the basis still to be agreed'], ['estimate-as-price', 'The internal estimate as the agreed price'], ['zero', 'A price of zero']])],
        hints: ['An open change request blocks review. A prose owner is not a trusted approver; operator-recorded external acceptance is not an execution attestation.', 'Unknown price stays unknown; deferred records that on purpose.', 'Set the change request dispositioned with a statement, and commercial inputs deferred with a basis.'], solution: ['Disposition the change request with its scope outcome.', 'Set commercial inputs deferred with a basis; leave price empty.'] },
      { id: 'review', kind: 'artifact', title: 'Review baseline', section: 'section-readiness', objective: 'Clear the business review findings and freeze a current baseline.', prerequisites: ['scope-records', 'coverage', 'delivery', 'change'],
        instructions: ['Open Readiness and clear any remaining business review finding.', 'Create a baseline; a later edit makes it stale until you create another.', 'Answer the question, then check.'],
        criteria: [{ id: 'd5-ready', kind: 'readiness_stage', stage: 'business_review_ready' }, { id: 'd5-baseline', kind: 'baseline_current' }],
        questions: [question('d5-ready-means', 'reason', 'Business review ready means…', [['review', 'Ready to review, not accepted or approved'], ['accepted', 'The customer accepted the scope'], ['technical', 'The technical design is ready']])],
        hints: ['Readiness lists the remaining findings by name.', 'The baseline must match the current draft.', 'Create the baseline after the last edit.'], solution: ['Clear business review findings, then create a baseline.'] },
      { id: 'packages', kind: 'artifact', title: 'Coordinated packages', section: 'section-packages', objective: 'Generate internal and external packages from the current baseline and confirm private content stays out of the external one.', prerequisites: ['review'],
        instructions: ['Generate the internal full package and the external review package from the current baseline.', 'Open the external package: the interview notes and margin note must not appear.', 'Incomplete drafts can also be exported; the lesson reference shows one. Answer the question, then check.'],
        criteria: [{ id: 'd5-packages', kind: 'packages_current', args: { audiences: ['internal_full', 'external_review'] } }, { id: 'd5-private', kind: 'external_package_excludes' }],
        questions: [question('d5-common', 'reason', 'What do the two packages share?', [['baseline', 'The same baseline and manifest format; each audience sees its own projection'], ['content', 'Identical content'], ['nothing', 'Nothing; they are separate engagements']])],
        hints: ['Both packages must come from the latest baseline.', 'Generate one package per audience.', 'The external projection omits private notes by design; check the files.'], solution: ['Generate internal_full and external_review packages from the current baseline.'] },
    ],
  });
  return { scenario, names };
}
export const SCOPE_SOLUTIONS: Record<string, (names: Record<string, string>) => TaskSolver> = {
  'scope-records': n => (_s, state) => step(state, 0xd3800001, a => {
    const u = (type: string, id: string, patch: Json) => a.edit({ op: 'update_record', type, id, patch });
    u('outcome', n.outcome, { statement: 'No paid web order is missing from the ERP at close' }); u('exclusion', n.exclusion, { statement: 'Returns and exchanges handling' });
    u('option', n.option, { statement: 'Observe and propose above the existing connector' }); u('assumption', n.assumption, { ownerRole: 'it_lead', condition: 'Confirmed before technical handoff', reviewable: true });
    u('constraint', n.constraint, { statement: 'No change to the existing connector transport' }); u('dependency', n.dependency, { statement: 'ERP sandbox access for synthetic tests' });
    u('risk', n.risk, { mitigation: 'Key on the storefront order name', disposition: 'Mitigate with a keyed duplicate check' });
  }),
  coverage: n => (_s, state) => step(state, 0xd3810001, a => {
    a.edit({ op: 'update_record', type: 'unknown', id: n.unknown, patch: { critical: true, ownerRole: 'finance_lead', resolutionCondition: 'Finance confirms a minor-unit tolerance', blocks: ['technical_handoff'] } })
      .edit({ op: 'update_record', type: 'acceptance_criterion', id: n.criterion, patch: { tolerance: { required: true }, deliverableId: n.deliverable } })
      .name('requirement', n.requirement).name('deliverable', n.deliverable).name('inclusion', n.inclusion)
      .link('satisfied_by', ['requirement', 'requirement'], ['deliverable', 'deliverable']).link('delivers', ['inclusion', 'inclusion'], ['deliverable', 'deliverable'])
      .edit({ op: 'update_record', type: 'inclusion', id: n.inclusion, patch: { disposition: { kind: 'linked' } } });
  }),
  delivery: n => (_s, state) => step(state, 0xd3820001, a => {
    a.edit({ op: 'update_record', type: 'deliverable', id: n.deliverable, patch: { responsibleRole: 'integration_architect' } }).edit({ op: 'update_record', type: 'milestone', id: n.milestone, patch: { target: 'Week 3' } })
      .edit({ op: 'set_delivery_fields', patch: { estimateBasis: 'One mapping set at the standard design rate', supportRole: 'integration_support', handoffRole: 'integration_architect' } });
  }),
  change: n => (_s, state) => step(state, 0xd3830001, a => {
    a.edit({ op: 'update_record', type: 'change_request', id: n.change, patch: { state: 'dispositioned', disposition: 'Gift-card orders deferred to a later phase' } })
      .edit({ op: 'set_delivery_fields', patch: { commercialInputs: { ...a.doc.delivery.commercialInputs, disposition: 'deferred', basis: 'Pricing follows scope review' } } });
  }),
  review: () => (_s, state) => { const a = new Author(state.document, deps(0xd3840001, T_L)); a.baseline(); return { ...state, document: a.doc, ops: [...state.ops, ...a.ops] }; },
  packages: () => (_s, state): Solved => ({ ...state, evidence: packageEvidence(state.document, ['internal_full', 'external_review'], state.evidence) }),
};
