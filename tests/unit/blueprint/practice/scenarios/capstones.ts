// Deterministic builders for the reviewer lesson (d-review, R1) and the three capstones: K1 discovery, K2 technical from a
// disclosed supplied checkpoint, K3 one combined fresh engagement. Capstone variants use their own names, keys, owners and
// tolerance contexts with independent IDs; they are not aliases of solved lesson documents.
import { audienceProjectionDigest, projectBaseline } from '../../../../../src/blueprint/engagement/packages/projection';
import { QUESTIONNAIRE } from '../../../../../src/blueprint/schema/questionnaire';
import { Author, T_D, deps, fixAliases, packageEvidence, question, scenarioObject, technicalEvidence, type Json, type Solved, type TaskSolver } from '../curriculumAuthoring';
import { MAPPING_DEFECTS, entries, golden, landscape, mapping, step } from './technical';

const PROVENANCE = ['questionId', 'text', 'respondentRole', 'respondentRef', 'recordedByRole', 'recordedAt', 'sourceRef', 'evidenceLabel'];
const bank = (path: string) => QUESTIONNAIRE.find(q => q.path === path)!.question;
const digestFor = (doc: Solved['document'], baselineId: string) => audienceProjectionDigest(projectBaseline(doc.history.baselines.find(b => b.id === baselineId)!, 'external_review'));
const latest = (doc: Solved['document']) => doc.history.baselines[doc.history.baselines.length - 1].id;
const hints3 = (a: string, b: string, c: string): [string, string, string] => [a, b, c];

// ---------------------------------------------------------------------------------------------------------------- R1
export function buildReview(): { scenario: Json; names: Record<string, string> } {
  const a = Author.create(deps(0xd8000001, T_D), { title: 'Synthetic close checklist review (reviewer)', customerRef: 'synthetic-review-ref', profile: 'business_only', responsibleStaffRole: 'engagement_lead' });
  a.edit({ op: 'set_context', patch: { purpose: 'Agree the month-end close checklist scope with the sponsor', currentProcess: 'Each accountant follows personal notes', deliveryProcess: 'Scope review through the Squire proposal process' } })
    .add('requirement', { statement: 'Close follows one written checklist', kind: 'business', sourceResponseIds: [], shareable: true }, 'requirement')
    .add('outcome', { statement: 'Close completes by business day three', shareable: true }, 'outcome')
    .add('inclusion', { statement: 'Checklist design and walkthrough', disposition: { kind: 'linked' }, shareable: true }, 'inclusion')
    .add('exclusion', { statement: 'Payroll close', shareable: true }, 'exclusion')
    .add('deliverable', { title: 'Close checklist', responsibleRole: 'finance_lead', shareable: true }, 'deliverable')
    .add('acceptance_criterion', { statement: 'Every close step has an owner', deliverableId: a.id('deliverable'), tolerance: { required: false }, shareable: true }, 'criterion')
    .link('satisfied_by', ['requirement', 'requirement'], ['deliverable', 'deliverable']).link('delivers', ['inclusion', 'inclusion'], ['deliverable', 'deliverable'])
    .edit({ op: 'set_technical_fields', patch: { notApplicable: [{ section: 'integration_design', reason: 'Checklist only; no system changes' }] } })
    .edit({ op: 'set_delivery_fields', patch: { commercialInputs: { disposition: 'deferred' } } });
  const names = { ...a.ids };
  const scenario = scenarioObject({
    id: 'd-review', title: 'Reviewer deep dive: conditional acceptance (synthetic)', synopsis: 'Record an operator-asserted conditional acceptance of a baseline, disposition its conditions and reconfirm, handle a late change with a new baseline, then revoke the old acceptance with a reason while every record stays in history.',
    path: 'reviewer', outcomeGroup: 'lesson', outcomeIds: ['R1'], sourceIds: ['acceptance-state', 'package-projection'],
    sections: ['section-engagement', 'section-scope', 'section-delivery', 'section-readiness', 'section-packages'], commands: ['edit', 'baseline', 'packages', 'acceptance'],
    allowedEdits: ['add_record', 'mark_shareable', 'update_record', 'disposition_condition', 'revoke_acceptance'], startDocument: fixAliases(a.doc, 'd80000', a.previousDocument), anchors: [],
    tasks: [
      { id: 'conditional', kind: 'artifact', title: 'Conditional acceptance', section: 'section-readiness', objective: 'Freeze a baseline, generate the review package and record the sponsor\'s acceptance with two conditions.',
        instructions: ['Create a baseline and generate the external review package from it.', 'Record the sponsor\'s acceptance of that baseline and audience as accepted with conditions: add the refund step; name the checklist owner.', 'You are recording what the sponsor said. Answer the question, then check.'],
        criteria: [{ id: 'r1-recorded', kind: 'review_history', args: { states: ['conditional_recorded'], baseline: 'any', audience: 'external_review' } }, { id: 'r1-package', kind: 'packages_current', args: { audiences: ['external_review'] } }],
        questions: [question('r1-asserted', 'reason', 'What does the recorded acceptance prove about the sponsor?', [['asserted', 'Nothing about identity: it is a staff record of what the sponsor said'], ['authenticated', 'That the sponsor signed in and approved'], ['signature', 'A legally binding signature']])],
        hints: hints3('Acceptance is tied to one baseline and one audience.', 'Conditional acceptance needs at least one condition.', 'Baseline, external package, then record accepted_with_conditions with two conditions.'), solution: ['Create a baseline and generate the external review package.', 'Record accepted_with_conditions with two conditions for that baseline and audience.'] },
      { id: 'condition', kind: 'artifact', title: 'Disposition and reconfirm', section: 'section-readiness', objective: 'Disposition both conditions and record the sponsor\'s unconditional reconfirmation of the same baseline.', prerequisites: ['conditional'],
        instructions: ['Disposition each condition with what was done.', 'Record the sponsor\'s reconfirmation: an unconditional acceptance of the same baseline and the same external review audience that supersedes the conditional one.', 'Answer the question, then check.'],
        criteria: [{ id: 'r1-reconfirmed', kind: 'review_history', args: { states: ['conditional_dispositioned', 'reconfirmed'], baseline: 'any', audience: 'external_review' } }],
        questions: [question('r1-closed', 'reason', 'Both conditions are dispositioned. Is the scope now accepted?', [['reconfirm', 'Not until the sponsor reconfirms; dispositioning conditions is your record, not their acceptance'], ['yes', 'Yes, closing conditions accepts the scope']])],
        hints: hints3('Each condition gets its own disposition.', 'Reconfirmation is a new acceptance that supersedes the conditional one.', 'Disposition both conditions, then record accepted superseding the conditional acceptance.'), solution: ['Disposition both conditions.', 'Record an unconditional acceptance of the same baseline that supersedes the conditional one.'] },
      { id: 'late-change', kind: 'artifact', title: 'Late change', section: 'section-readiness', objective: 'Add the pilot milestone, freeze a new baseline and regenerate the review package.', prerequisites: ['condition'],
        instructions: ['Add a milestone: close pilot in month two.', 'The accepted baseline no longer matches the draft. Create a new baseline and regenerate the external package.', 'The old acceptance does not carry over. Answer the question, then check.'],
        criteria: [{ id: 'r1-late', kind: 'review_history', args: { states: ['late_change'], baseline: 'any', audience: 'external_review' } }, { id: 'r1-baseline', kind: 'baseline_current' }],
        questions: [question('r1-carry', 'reason', 'Does the reconfirmed acceptance cover the new baseline?', [['no', 'No: acceptance is bound to the baseline it named'], ['yes', 'Yes: acceptance carries forward to later baselines']])],
        hints: hints3('Any covered edit makes the baseline stale.', 'A new baseline needs its own review package.', 'Add the milestone, create a baseline, regenerate the external package.'), solution: ['Add the pilot milestone.', 'Create a new baseline and regenerate the external review package.'] },
      { id: 'revoke', kind: 'artifact', title: 'Revoke with a reason', section: 'section-readiness', objective: 'Revoke the reconfirmed acceptance of the old baseline with a reason, keeping its history.', prerequisites: ['late-change'],
        instructions: ['Revoke the reconfirmed acceptance on the earlier baseline: the late change was not accepted.', 'Every acceptance stays in history. Answer the question, then check.'],
        criteria: [{ id: 'r1-revoked', kind: 'review_history', args: { states: ['revoked'], baseline: 'prior', audience: 'external_review' } }],
        questions: [question('r1-history', 'record', 'After revocation, what does history show?', [['all', 'The conditional acceptance, its dispositions, the reconfirmation and its revocation with reason'], ['latest', 'Only the latest acceptance'], ['none', 'Nothing: revoked acceptances are deleted']])],
        hints: hints3('Revocation needs a reason.', 'Revoke the acceptance on the earlier baseline.', 'Revoke the reconfirmation with a reason.'), solution: ['Revoke the reconfirmed acceptance of the earlier baseline with a reason.'] },
    ],
  });
  return { scenario, names };
}
const sponsor = { audience: 'external_review' as const, actorRole: 'sponsor', actorRef: 'S-SYNTH-R1', sourceRef: 'synthetic-email' };
export const REVIEW_SOLUTIONS: Record<string, (n: Record<string, string>) => TaskSolver> = {
  conditional: () => async (_s, state) => {
    const next = await step(state, 0xd8800001, a => { const bl = a.baseline(); a.accept({ ...sponsor, baselineId: bl, audienceDigest: digestFor(a.doc, bl), disposition: 'accepted_with_conditions', conditions: [{ statement: 'Add the refund step' }, { statement: 'Name the checklist owner' }] }); });
    return { ...next, evidence: packageEvidence(next.document, ['external_review'], next.evidence) };
  },
  condition: () => (_s, state) => step(state, 0xd8810001, a => {
    const conditional = a.doc.history.acceptances[0];
    for (const c of conditional.conditions) a.edit({ op: 'disposition_condition', acceptanceId: conditional.id, conditionId: c.id, statement: 'Added to the checklist draft' });
    a.accept({ ...sponsor, baselineId: conditional.baselineId, audienceDigest: digestFor(a.doc, conditional.baselineId), disposition: 'accepted', conditions: [], supersedes: conditional.id });
  }),
  'late-change': () => async (_s, state) => {
    const next = await step(state, 0xd8820001, a => { a.add('milestone', { title: 'Close pilot', target: 'Month two', shareable: true }, 'pilot'); a.baseline(); });
    return { ...next, evidence: packageEvidence(next.document, ['external_review'], next.evidence) };
  },
  revoke: () => (_s, state) => step(state, 0xd8830001, a => { a.edit({ op: 'revoke_acceptance', acceptanceId: a.doc.history.acceptances[1].id, reason: 'The late pilot milestone was not part of the accepted scope' }); }),
};

// ---------------------------------------------------------------------------------------------------------------- K1
export const K1_PRIVATE = { interview: 'PRIVATE-INTERVIEW-SENTINEL-K1', margin: 'PRIVATE-MARGIN-SENTINEL-K1' };
export function buildCapstoneDiscovery(): { scenario: Json; names: Record<string, string> } {
  const a = Author.create(deps(0xd9000001, T_D), { title: 'Synthetic meal-kit subscriptions (discovery capstone)', customerRef: 'synthetic-k1-ref', profile: 'integration_design', responsibleStaffRole: 'engagement_lead' });
  a.edit({ op: 'set_context', patch: { deliveryProcess: 'Discovery and scope review through the Squire proposal process' } })
    .edit({ op: 'set_interview_notes', text: `Internal notes (never shared): ${K1_PRIVATE.interview}` })
    .add('question', { questionId: 'custom-shipment-owner', text: 'Who decides when a subscription box ships?', applicability: 'applicable' }, 'question')
    .add('response', { questionId: a.id('question'), respondentRole: 'warehouse_manager', respondentRef: 'R-WH-K1', recordedByRole: 'consultant', recordedAt: T_D, sourceRef: 'interview-warehouse-k1', text: 'The warehouse system releases boxes on Mondays.', evidenceLabel: 'reported' }, 'warehouse')
    .add('response', { questionId: a.id('question'), respondentRole: 'subscriptions_lead', respondentRef: 'R-SUB-K1', recordedByRole: 'consultant', recordedAt: T_D, sourceRef: 'interview-subscriptions-k1', text: 'The subscription app decides the ship date per customer.', evidenceLabel: 'reported' }, 'subscriptions')
    .add('contradiction', { questionId: a.id('question'), responseIds: [a.id('warehouse'), a.id('subscriptions')] }, 'contradiction')
    .add('deliverable', { title: 'Subscription shipment integration design', responsibleRole: '', shareable: true }, 'deliverable')
    .add('outcome', { statement: '', shareable: true }, 'outcome')
    .add('inclusion', { statement: 'Subscription order to shipment design', disposition: { kind: 'unresolved', ownerRole: 'engagement_lead', condition: 'Deliverable agreed' }, shareable: true }, 'inclusion')
    .add('exclusion', { statement: '', shareable: true }, 'exclusion')
    .add('unknown', { statement: 'Allowed difference between billed and shipped boxes', critical: true, ownerRole: '', resolutionCondition: '', blocks: ['technical_handoff'] }, 'unknown')
    .add('acceptance_criterion', { statement: 'Every billed box is shipped or credited', tolerance: { required: true }, shareable: true }, 'criterion')
    .add('follow_up', { text: 'Collect the Monday release schedule', ownerRole: '', condition: '', state: 'open' }, 'followUp')
    .edit({ op: 'set_delivery_fields', patch: { commercialInputs: { disposition: 'unknown', internalNotes: `Internal margin note: ${K1_PRIVATE.margin}` } } });
  const names = { ...a.ids };
  const scenario = scenarioObject({
    id: 'd-capstone-discovery', title: 'Discovery capstone: meal-kit shipments (synthetic)', synopsis: 'On a fresh engagement, run discovery to a scope proposal: context, bank question and attributed answers, a resolved contradiction, scope obligations, delivery ownership, a review baseline and coordinated packages. The technical tolerance may stay unresolved; this capstone does not claim technical readiness.',
    path: 'discovery', outcomeGroup: 'discovery', outcomeIds: ['K1'], sourceIds: ['engagement-authoring', 'engagement-records', 'readiness-stages', 'package-projection'],
    sections: ['section-engagement', 'section-discovery', 'section-scope', 'section-delivery', 'section-readiness', 'section-packages'], commands: ['edit', 'questionBank', 'baseline', 'packages'],
    allowedEdits: ['set_context', 'set_delivery_fields', 'add_record', 'update_record', 'retire_record', 'add_link', 'remove_link', 'promote_response', 'resolve_contradiction'],
    privateValues: Object.values(K1_PRIVATE), startDocument: fixAliases(a.doc, 'd90000', a.previousDocument),
    anchors: [{ id: 'keep-warehouse', kind: 'immutable_record', record: a.ref('response', 'warehouse'), fields: PROVENANCE }, { id: 'keep-subscriptions', kind: 'immutable_record', record: a.ref('response', 'subscriptions'), fields: PROVENANCE }],
    tasks: [
      { id: 'discover', kind: 'artifact', title: 'Discover', section: 'section-discovery', objective: 'Record purpose and current process, answer the exclusions bank question, and resolve the shipment contradiction.', anchors: ['keep-warehouse', 'keep-subscriptions'],
        instructions: ['Record the purpose and current process.', 'Add the exclusions bank question with one attributed response.', 'Resolve the shipment contradiction with a reasoned decision; keep both answers.', 'Answer the question, then check.'],
        criteria: [{ id: 'k1-context', kind: 'context_complete', args: { fields: ['context.purpose', 'context.currentProcess'] } }, { id: 'k1-answers', kind: 'bank_and_response_provenance', args: { fixtureResponses: [a.id('warehouse'), a.id('subscriptions')], bankPaths: ['exclusions'], customQuestionIds: [] } }, { id: 'k1-resolved', kind: 'contradiction_resolved', contradictionId: a.id('contradiction') }],
        questions: [question('k1-conflict', 'next_safe_action', 'The warehouse and subscription answers disagree. What do you do?', [['decide', 'Keep both answers and record a reasoned decision'], ['pick', 'Delete the answer you disagree with']])],
        hints: hints3('Three parts: context, bank answer, decision.', 'Bank wording stays exact.', 'Use the resolve action with rationale and role.'), solution: ['Record purpose and current process.', 'Add the exclusions bank question and an attributed response.', 'Resolve the contradiction with a decision.'] },
      { id: 'scope', kind: 'artifact', title: 'Scope', section: 'section-scope', objective: 'Complete outcome, exclusion, the owned tolerance unknown, the linked inclusion and follow-up, and promote a requirement.', prerequisites: ['discover'],
        instructions: ['Write the outcome and exclusion statements.', 'Give the tolerance unknown an owner and resolution condition; leave it unresolved.', 'Give the follow-up an owner and condition. Link the inclusion to the deliverable and set it linked.', 'Promote the subscriptions answer to a requirement satisfied_by the deliverable. Answer the question, then check.'],
        criteria: [{ id: 'k1-scope', kind: 'record_obligations', args: { targets: [
          { ref: a.ref('outcome', 'outcome'), obligations: ['active', 'structured_value'] }, { ref: a.ref('exclusion', 'exclusion'), obligations: ['active', 'structured_value'] },
          { ref: a.ref('unknown', 'unknown'), obligations: ['active', 'owner', 'structured_value'] }, { ref: a.ref('inclusion', 'inclusion'), obligations: ['active', 'inclusion_disposition'], disposition: 'linked' },
          { ref: a.ref('follow_up', 'followUp'), obligations: ['active', 'owner', 'structured_value'] },
        ] } }, { id: 'k1-promoted', kind: 'promoted_requirement', fromResponseIds: [a.id('subscriptions')], deliverableId: a.id('deliverable') }],
        questions: [question('k1-unknown', 'reason', 'The tolerance is still unknown. Can the scope go to review?', [['yes-explicit', 'Yes, as an explicit owned unknown; it blocks technical handoff, not discovery'], ['no', 'No, discovery must invent a tolerance first']])],
        hints: hints3('Unknowns stay explicit; do not invent a value.', 'The inclusion becomes linked only with a delivers link.', 'Promote from the subscriptions answer, then add satisfied_by.'), solution: ['Complete outcome, exclusion, unknown owner and condition, follow-up owner and condition.', 'Link and set the inclusion linked; promote the subscriptions answer and link it to the deliverable.'] },
      { id: 'deliver', kind: 'artifact', title: 'Deliver', section: 'section-delivery', objective: 'Own the deliverable, point the criterion at it and defer commercial inputs.', prerequisites: ['scope'],
        instructions: ['Give the deliverable a responsible role.', 'Point the acceptance criterion at the deliverable; its tolerance stays required.', 'Set commercial inputs to deferred with a basis. Answer the question, then check.'],
        criteria: [{ id: 'k1-delivery', kind: 'record_obligations', args: { targets: [{ ref: a.ref('deliverable', 'deliverable'), obligations: ['active', 'owner'] }, { ref: a.ref('acceptance_criterion', 'criterion'), obligations: ['active', 'required_tolerance', 'typed_coverage'] }] } }, { id: 'k1-commercial', kind: 'field_equals', path: 'delivery.commercialInputs.disposition', anyOf: ['deferred'] }],
        questions: [question('k1-price', 'next_safe_action', 'No price has been discussed. What do you record?', [['defer', 'Deferred with a basis'], ['guess', 'An estimated price as agreed']])],
        hints: hints3('Roles, not names.', 'The criterion needs a deliverable.', 'Deferred, never an invented price.'), solution: ['Set the deliverable role and the criterion deliverable.', 'Defer commercial inputs with a basis.'] },
      { id: 'review', kind: 'artifact', title: 'Review', section: 'section-readiness', objective: 'Reach business review readiness and freeze a current baseline.', prerequisites: ['deliver'],
        instructions: ['Clear the business review findings.', 'Create a baseline after your last edit. Answer the question, then check.'],
        criteria: [{ id: 'k1-ready', kind: 'readiness_stage', stage: 'business_review_ready' }, { id: 'k1-baseline', kind: 'baseline_current' }],
        questions: [question('k1-technical', 'reason', 'Is this engagement ready for technical handoff?', [['no', 'No: the tolerance is unresolved and no technical design was assessed'], ['yes', 'Yes: business review readiness implies it']])],
        hints: hints3('Readiness lists what remains. Never delete a real blocker for a green result.', 'Baseline last.', 'Create the baseline once findings are clear.'), solution: ['Clear business review findings and create a baseline.'] },
      { id: 'export', kind: 'artifact', title: 'Export', section: 'section-packages', objective: 'Generate both audience packages from the current baseline without private content.', prerequisites: ['review'],
        instructions: ['Generate the internal full and external review packages.', 'Confirm the external package omits the interview and margin notes. Answer the question, then check.'],
        criteria: [{ id: 'k1-packages', kind: 'packages_current', args: { audiences: ['internal_full', 'external_review'] } }, { id: 'k1-private', kind: 'external_package_excludes' }],
        questions: [question('k1-share', 'record', 'Which file goes to the customer for review?', [['external', 'The external review package'], ['internal', 'The internal full package']])],
        hints: hints3('Both packages come from one baseline.', 'Private notes never enter the external projection. Reference only: legacy evidence rungs 1 through 6 and approved metadata are labels, not local execution approval.', 'Generate both packages after the baseline.'), solution: ['Generate internal_full and external_review packages.'] },
    ],
  });
  return { scenario, names };
}
export const K1_SOLUTIONS: Record<string, (n: Record<string, string>) => TaskSolver> = {
  discover: n => (_s, state) => step(state, 0xd9800001, a => {
    a.edit({ op: 'set_context', patch: { purpose: 'Understand how subscription boxes are billed and shipped before scoping an integration', currentProcess: 'Warehouse releases boxes weekly; billing runs in the subscription app' } })
      .add('question', { questionId: 'exclusions', text: bank('exclusions'), applicability: 'applicable' }, 'bank')
      .add('response', { questionId: a.id('bank'), respondentRole: 'sponsor', respondentRef: 'R-SPON-K1', recordedByRole: 'consultant', recordedAt: T_D, sourceRef: 'kickoff-k1', text: 'Gift subscriptions are out of scope.', evidenceLabel: 'reported' }, 'bankAnswer')
      .edit({ op: 'resolve_contradiction', contradictionId: n.contradiction, decision: { statement: 'The subscription app decides ship dates', rationale: 'Warehouse release follows the app schedule', responsibleRole: 'engagement_lead', selectedValue: 'subscription_app' }, affectedLinks: [] });
  }),
  scope: n => (_s, state) => step(state, 0xd9810001, a => {
    a.edit({ op: 'update_record', type: 'outcome', id: n.outcome, patch: { statement: 'Every billed box ships or is credited within a week' } })
      .edit({ op: 'update_record', type: 'exclusion', id: n.exclusion, patch: { statement: 'Gift subscriptions' } })
      .edit({ op: 'update_record', type: 'unknown', id: n.unknown, patch: { ownerRole: 'finance_lead', resolutionCondition: 'Finance agrees a box-count tolerance' } })
      .edit({ op: 'update_record', type: 'follow_up', id: n.followUp, patch: { ownerRole: 'warehouse_manager', condition: 'Schedule received before review' } })
      .name('inclusion', n.inclusion).name('deliverable', n.deliverable).link('delivers', ['inclusion', 'inclusion'], ['deliverable', 'deliverable'])
      .edit({ op: 'update_record', type: 'inclusion', id: n.inclusion, patch: { disposition: { kind: 'linked' } } })
      .edit({ op: 'promote_response', responseId: n.subscriptions, kind: 'requirement', statement: 'Ship dates follow the subscription app schedule' });
    a.name('requirement', a.doc.scope.requirements[a.doc.scope.requirements.length - 1].id).link('satisfied_by', ['requirement', 'requirement'], ['deliverable', 'deliverable']);
  }),
  deliver: n => (_s, state) => step(state, 0xd9820001, a => {
    a.edit({ op: 'update_record', type: 'deliverable', id: n.deliverable, patch: { responsibleRole: 'integration_architect' } })
      .edit({ op: 'update_record', type: 'acceptance_criterion', id: n.criterion, patch: { deliverableId: n.deliverable } })
      .edit({ op: 'set_delivery_fields', patch: { commercialInputs: { ...a.doc.delivery.commercialInputs, disposition: 'deferred', basis: 'Pricing follows scope review' } } });
  }),
  review: () => (_s, state) => step(state, 0xd9830001, a => { a.baseline(); }),
  export: () => (_s, state): Solved => ({ ...state, evidence: packageEvidence(state.document, ['internal_full', 'external_review'], state.evidence) }),
};

// ---------------------------------------------------------------------------------------------------------------- K2
const PAYOUT_LOOKUP = { broken: { sourceField: 'payment_state', targetField: 'invoiceStatus', transformationType: 'lookup', isRequired: true, transformationConfig: { type: 'lookup', lookupTable: 'paymentState', mappings: { settled: 'Open', authorized: 'Open' } } },
  fixed: { sourceField: 'payment_state', targetField: 'invoiceStatus', transformationType: 'lookup', isRequired: true, transformationConfig: { type: 'lookup', lookupTable: 'paymentState', mappings: { settled: 'Paid In Full', authorized: 'Open' } } },
  cases: [golden('settled payment', { payment_state: 'settled' }, { fields: { invoiceStatus: 'Paid In Full' } }), golden('unknown payment state', { payment_state: 'disputed' }, { error: 'invoiceStatus is missing or empty' })] };
const INVOICE_KEY = { mapping: { sourceField: 'number', targetField: 'tranId', transformationType: 'direct', isRequired: true }, cases: [golden('invoice number', { number: 'INV-8801' }, { fields: { tranId: 'INV-8801' } }), golden('missing number', {}, { error: 'Required source field number is missing' })] };

/** Supplied discovery checkpoint plus a technical design with the named gaps. Used by K2 (disclosed, no discovery credit). */
function technicalCheckpoint(a: Author, variant: { title: string; system: string; objectFrom: string; objectTo: string }) {
  a.edit({ op: 'set_context', patch: { purpose: `Hand off the ${variant.title} integration design`, currentProcess: 'A partner connector copies records nightly', deliveryProcess: 'Technical handoff through the Squire delivery process' } })
    .add('question', { questionId: 'custom-invoice-tolerance', text: 'What difference is acceptable when invoices tie out?', applicability: 'applicable' }, 'question')
    .add('response', { questionId: a.id('question'), respondentRole: 'controller', respondentRef: 'R-CTRL-K2', recordedByRole: 'consultant', recordedAt: T_D, sourceRef: 'interview-controller-k2', text: 'Up to 1 minor unit for currency rounding.', evidenceLabel: 'reported' }, 'toleranceResponse')
    .add('requirement', { statement: 'Settled payments mark ERP invoices paid with the billing invoice number', kind: 'integration', sourceResponseIds: [a.id('toleranceResponse')], shareable: true }, 'requirement')
    .add('outcome', { statement: 'No settled payment leaves an ERP invoice open at close', shareable: true }, 'outcome')
    .add('inclusion', { statement: 'Payment to invoice status design', disposition: { kind: 'linked' }, shareable: true }, 'inclusion')
    .add('exclusion', { statement: 'Chargeback handling', shareable: true }, 'exclusion')
    .add('unknown', { statement: 'Invoice tie-out tolerance', critical: true, ownerRole: 'controller', resolutionCondition: 'Controller states the tolerance', blocks: ['technical_handoff'] }, 'unknown')
    .add('deliverable', { title: 'Payment status integration design', responsibleRole: 'integration_architect', shareable: true }, 'deliverable')
    .add('acceptance_criterion', { statement: 'Invoice totals tie out with the billing platform', deliverableId: a.id('deliverable'), tolerance: { required: true }, shareable: true }, 'criterion')
    .edit({ op: 'set_delivery_fields', patch: { commercialInputs: { disposition: 'deferred' } } })
    .add('system', { role: 'payments', vendor: `${variant.system} (synthetic)`, authModel: 'api_key', evidenceRung: 1 }, 'store')
    .add('system', { role: 'erp', vendor: 'Ledger ERP (synthetic)', evidenceRung: 1 }, 'erp')
    .add('transport', { fromSystemId: a.id('store'), toSystemId: a.id('erp'), owner: 'partner_product', product: 'LedgerLink (synthetic)', squireRole: 'observe_and_propose' }, 'transport')
    .add('object', { systemId: a.id('store'), apiObject: variant.objectFrom, keyFields: ['number'] }, 'order')
    .add('object', { systemId: a.id('erp'), apiObject: variant.objectTo, keyFields: [] }, 'salesorder');
  mapping(a, 'statusMapping', PAYOUT_LOOKUP.broken, PAYOUT_LOOKUP.cases);
  mapping(a, 'keyMapping', INVOICE_KEY.mapping, INVOICE_KEY.cases);
  a.link('satisfied_by', ['requirement', 'requirement'], ['deliverable', 'deliverable']).link('tested_by', ['requirement', 'requirement'], ['mapping', 'statusMapping'])
    .link('delivers', ['inclusion', 'inclusion'], ['deliverable', 'deliverable']).link('tested_by', ['acceptance_criterion', 'criterion'], ['mapping', 'keyMapping']);
}
export function buildCapstoneTechnical(): { scenario: Json; names: Record<string, string> } {
  const a = Author.create(deps(0xda000001, T_D), { title: 'Synthetic payment-to-invoice status (technical capstone)', customerRef: 'synthetic-k2-ref', profile: 'integration_design', responsibleStaffRole: 'integration_architect' });
  technicalCheckpoint(a, { title: 'payment-to-invoice status', system: 'PayGrid', objectFrom: 'Payment', objectTo: 'invoice' });
  const names = { ...a.ids };
  const scenario = scenarioObject({
    id: 'd-capstone-technical', title: 'Technical capstone: payment-to-invoice status (synthetic)', synopsis: 'Continue a supplied scope checkpoint into a technical handoff: landscape, attributed tolerance, a repaired lookup mapping against its golden canon, verification, declarations, packages and a late connector change. The supplied discovery earns no discovery credit.',
    path: 'technical', outcomeGroup: 'technical', outcomeIds: ['K2'], sourceIds: ['technical-contract', 'mapping-contract', 'readiness-stages', 'v1-projection', 'package-projection'],
    disclosure: 'Supplied checkpoint: the discovery, scope and delivery records were authored for you and earn no discovery credit. The T4 import and repair exercise is assessed only in d-import and is not covered by this capstone.',
    sections: ['section-engagement', 'section-discovery', 'section-scope', 'section-delivery', 'section-technical', 'section-readiness', 'section-packages'], commands: ['edit', 'testMappings', 'baseline', 'packages', 'v1Projection'],
    allowedEdits: ['add_record', 'update_record', 'retire_record', 'add_link', 'remove_link', 'promote_response', 'set_technical_fields'], startDocument: fixAliases(a.doc, 'da0000', a.previousDocument),
    anchors: [
      { id: 'status-inputs', kind: 'golden_input_set', mappingId: a.id('statusMapping'), entries: entries(PAYOUT_LOOKUP.cases) },
      { id: 'key-inputs', kind: 'golden_input_set', mappingId: a.id('keyMapping'), entries: entries(INVOICE_KEY.cases) },
      { id: 'keep-tolerance', kind: 'immutable_record', record: a.ref('response', 'toleranceResponse'), fields: ['text', 'respondentRole', 'recordedAt', 'sourceRef'] },
    ],
    tasks: [
      { id: 'inspect-supplied', kind: 'reasoning_only', title: 'Inspect the supplied checkpoint', section: 'section-engagement', objective: 'Recognize what was supplied and which import and verification files are outside this capstone.',
        instructions: ['Read the disclosure: the scope records were supplied and earn no discovery credit.', 'This capstone assesses import provenance by recognition only; the hands-on import repair is the separate d-import exercise.', 'Answer both questions.'],
        criteria: [], questions: [
          question('k2-supplied', 'reason', 'Who authored the discovery records in this capstone?', [['supplied', 'They were supplied; this capstone gives no discovery credit for them'], ['learner', 'You did, so they count as your discovery']]),
          question('k2-envelope', 'record', 'A colleague sends a blueprint.export.json verification envelope. What is it?', [['evidence', 'Export verification evidence, never an importable engagement or raw v1 original'], ['raw-v1', 'A raw v1 Blueprint to import'], ['engagement', 'An engagement save']]),
        ],
        hints: hints3('Read the disclosure first.', 'Envelopes verify an export; they are not inputs.', 'Recognition only: no import happens here.'), solution: ['The checkpoint was supplied and earns no discovery credit.', 'A verification envelope is export evidence, never import input.'] },
      { id: 'design', kind: 'artifact', title: 'Design', section: 'section-technical', objective: 'Complete the ERP system and invoice key, add one ownership rule, and resolve the tolerance from the controller\'s answer.', prerequisites: ['inspect-supplied'], anchors: ['keep-tolerance'],
        instructions: ['Record the ERP authentication model and the invoice key field tranId.', 'Add one ownership rule: the ERP owns invoice, the payment platform consumes it.', 'Promote the controller\'s tolerance answer to a decision and resolve the tolerance unknown with it; enter 1 minor unit on the criterion. Answer the question, then check.'],
        criteria: [
          { id: 'k2-landscape', kind: 'record_obligations', args: { targets: [{ ref: a.ref('system', 'erp'), obligations: ['active', 'structured_value'] }, { ref: a.ref('object', 'salesorder'), obligations: ['active', 'structured_value'] }, { related: { type: 'ownership', source: a.ref('object', 'salesorder'), relation: { kind: 'field', field: 'ownership.objectId', createdEnd: 'holder' } }, obligations: ['active', 'owner', 'structured_value'] }] } },
          { id: 'k2-ownership', kind: 'ownership_expected', args: { objectId: a.id('salesorder'), ownerSystemId: a.id('erp'), consumerSystemId: a.id('store') } },
          { id: 'k2-tolerance', kind: 'tolerance_resolved', args: { criterionId: a.id('criterion'), unknownId: a.id('unknown'), sourceResponseId: a.id('toleranceResponse'), acceptedValues: ['1 minor unit', '1 minor units'] } },
        ],
        questions: [question('k2-invent', 'next_safe_action', 'Which tolerance do you record?', [['stated', 'The 1 minor unit the controller stated, resolved by a decision'], ['zero', 'Zero, to be safe'], ['assumed', 'An assumption you can change later']])],
        hints: hints3('Keys and ownership complete the landscape.', 'Technical unknowns resolve only by decision.', 'Promote the controller answer to a decision and set it as the unknown resolution.'), solution: ['Set the ERP authentication model and the invoice key to tranId; add one ownership rule for the invoice object with the ERP system as owner, payment system as consumer and conflictPolicy source_wins.', 'Promote the tolerance answer to a decision, resolve the unknown, set the criterion tolerance value.'] },
      { id: 'map', kind: 'artifact', title: 'Map', section: 'section-technical', objective: 'Repair the payment-state lookup so both mappings match their golden canon.', prerequisites: ['design'], anchors: ['status-inputs', 'key-inputs'],
        instructions: ['Settled payments map to Paid In Full in the ERP; the lookup maps them to Open.', 'Keep every golden input and expected result. Answer the question, then check.'],
        criteria: [{ id: 'k2-status-canon', kind: 'mapping_canon_passes', anchorId: 'status-inputs' }, { id: 'k2-key-canon', kind: 'mapping_canon_passes', anchorId: 'key-inputs' }],
        questions: [question('k2-expected', 'next_safe_action', 'The test says settled maps to Open. What do you change?', [['table', 'The lookup table'], ['expected', 'The expected result']])],
        hints: hints3('The canon is fixed.', 'Only the transformation config is wrong.', 'Map settled to Paid In Full.'), solution: ['Correct the payment-state lookup table.'] },
      { id: 'verify', kind: 'artifact', title: 'Verify', section: 'section-technical', objective: 'Run Test mappings so both mappings and the whole contract have current passing evidence.', prerequisites: ['map'],
        instructions: ['Run Test mappings for both mappings.', 'A failure is not a pass; fix and rerun. Answer the question, then check.'],
        criteria: [{ id: 'k2-verified', kind: 'technical_contract_current', args: { mappingIds: [a.id('statusMapping'), a.id('keyMapping')] } }],
        questions: [question('k2-live', 'reason', 'The synthetic tests pass. What do they prove?', [['design', 'The design against synthetic cases; not live vendor compatibility or credentials'], ['production', 'The integration works in production']])],
        hints: hints3('Both mappings in one run.', 'The run also validates the contract.', 'Run Test mappings for both.'), solution: ['Run Test mappings for both mappings.'] },
      { id: 'handoff', kind: 'artifact', title: 'Handoff', section: 'section-readiness', objective: 'Record declarations, reach technical readiness, freeze a baseline, export both packages and confirm the v1 projection refuses missing metadata.', prerequisites: ['verify'],
        instructions: ['Fill architecture summary and diagram, operating and implementation notes and one v1 exception; leave v1 metadata absent.', 'Rerun Test mappings after these edits if checks are stale, create a baseline and generate both packages.', 'Run the v1 projection and confirm it refuses. Answer the question, then check.'],
        criteria: [{ id: 'k2-fields', kind: 'technical_fields_complete', args: { fields: ['architecture.summary', 'architecture.diagramText', 'operatingNotes', 'implementationNotes', 'v1.exceptions'] } }, { id: 'k2-ready', kind: 'technical_ready', args: {} }, { id: 'k2-packages', kind: 'packages_current', args: { audiences: ['internal_full', 'external_review'] } }, { id: 'k2-refusal', kind: 'projection_state', args: { state: 'refused_missing_metadata' } }],
        questions: [question('k2-runtime', 'reason', 'Technical handoff is ready. What may run?', [['nothing', 'Nothing: readiness is design evidence, not runtime permission'], ['connector', 'The partner connector may now be reconfigured']])],
        hints: hints3('Declarations, then evidence. Reference only: legacy system evidence rungs are integers 1 through 6; approved metadata grants no execution approval. Never delete a real blocker for a green result.', 'Baseline after the last edit, packages after the baseline.', 'Metadata stays absent so the projection refuses.'), solution: ['Fill the technical declarations and one exception.', 'Rerun Test mappings for both mappings, create a baseline, generate both packages and confirm the v1 metadata refusal.'] },
      { id: 'late-change', kind: 'artifact', title: 'Late change', section: 'section-readiness', objective: 'Apply the connector rename, disposition the change request, recheck, rebaseline and regenerate.', prerequisites: ['handoff'],
        instructions: ['The partner renamed its connector after handoff. Update the transport product to exactly: LedgerLink 2 (synthetic).', 'Add an evidence record labelled reported for the partner release note and link the transport to it with evidenced_by.', 'The contract changed: rerun Test mappings, create a new baseline and regenerate both packages. Answer the question, then check all tasks.'],
        criteria: [{ id: 'k2-change', kind: 'record_obligations', args: { targets: [{ related: { type: 'evidence', source: a.ref('transport', 'transport'), relation: { kind: 'link', link: 'evidenced_by', createdEnd: 'to' } }, obligations: ['active', 'structured_value'] }] } }, { id: 'k2-renamed', kind: 'baseline_change', args: { record: a.ref('transport', 'transport'), field: 'transport.product', before: 'LedgerLink (synthetic)', after: 'LedgerLink 2 (synthetic)' } }, { id: 'k2-rebaselined', kind: 'baseline_current' }],
        questions: [question('k2-stale', 'reason', 'After the rename, why rerun the checks?', [['stale', 'The contract digest changed, so earlier validation is stale'], ['habit', 'Only as a habit; old results still count']])],
        hints: hints3('Transport changes alter the contract.', 'Checks, then baseline, then packages.', 'Link the transport evidenced_by the release-note evidence.'), solution: ['Update the transport product; add the release-note evidence and link the transport to it.', 'Rerun Test mappings, rebaseline, regenerate both packages.'] },
    ],
  });
  return { scenario, names };
}
async function declareAndHandoff(state: Solved, n: Record<string, string>, start: number): Promise<Solved> {
  let next = await step(state, start, a => {
    a.edit({ op: 'set_technical_fields', patch: { architecture: { summary: 'Observe connector deliveries and propose corrections', diagramText: 'source -> connector -> ERP; Squire observes' }, operatingNotes: 'Finance reviews proposals daily', implementationNotes: 'Key on the source number; transport unchanged',
      v1: { ...a.doc.technical.v1, exceptions: [{ id: 'x1', type: 'missing_in_target', description: 'Record missing from ERP', severity: 'high', disposition: 'propose_create' }] } } });
  });
  next = { ...next, evidence: await technicalEvidence(next.document, [n.statusMapping, n.keyMapping], next.evidence) };
  next = await step(next, start + 0x1000, a => { a.baseline(); });
  return { ...next, evidence: packageEvidence(next.document, ['internal_full', 'external_review'], next.evidence) };
}
async function lateConnectorChange(state: Solved, n: Record<string, string>, start: number): Promise<Solved> {
  let next = await step(state, start, a => { a.edit({ op: 'update_record', type: 'transport', id: n.transport, patch: { product: 'LedgerLink 2 (synthetic)' } }).add('evidence', { label: 'reported', statement: 'Partner release note announcing the connector rename', sourceRef: 'ledgerlink-2-release-note' }, 'releaseNote').name('transport', n.transport).link('evidenced_by', ['transport', 'transport'], ['evidence', 'releaseNote']); });
  next = { ...next, evidence: await technicalEvidence(next.document, [n.statusMapping, n.keyMapping], next.evidence) };
  next = await step(next, start + 0x1000, a => { a.baseline(); });
  return { ...next, evidence: packageEvidence(next.document, ['internal_full', 'external_review'], next.evidence) };
}
function designFromCheckpoint(state: Solved, n: Record<string, string>, start: number): Promise<Solved> {
  return step(state, start, a => {
    a.edit({ op: 'update_record', type: 'system', id: n.erp, patch: { authModel: 'oauth2_m2m' } }).edit({ op: 'update_record', type: 'object', id: n.salesorder, patch: { keyFields: ['tranId'] } })
      .add('ownership', { objectId: n.salesorder, ownerSystemId: n.erp, consumerSystemIds: [n.store], conflictPolicy: 'source_wins', fieldOverrides: [] }, 'ownership')
      .edit({ op: 'promote_response', responseId: n.toleranceResponse, kind: 'decision', statement: 'The tie-out tolerance is 1 minor unit', rationale: 'Currency rounding per the controller', responsibleRole: 'controller' });
    const decision = a.doc.decisions[a.doc.decisions.length - 1];
    a.edit({ op: 'update_record', type: 'unknown', id: n.unknown, patch: { resolution: { kind: 'decision', decisionId: decision.id } } })
      .edit({ op: 'update_record', type: 'acceptance_criterion', id: n.criterion, patch: { tolerance: { required: true, value: '1 minor unit' } } });
  });
}
export const K2_SOLUTIONS: Record<string, (n: Record<string, string>) => TaskSolver> = {
  'inspect-supplied': () => (_s, state) => state,
  design: n => (_s, state) => designFromCheckpoint(state, n, 0xda800001),
  map: n => (_s, state) => step(state, 0xda810001, a => { a.edit({ op: 'update_record', type: 'mapping', id: n.statusMapping, patch: { fieldMappings: [PAYOUT_LOOKUP.fixed] } }); }),
  verify: n => async (_s, state) => ({ ...state, evidence: await technicalEvidence(state.document, [n.statusMapping, n.keyMapping], state.evidence) }),
  handoff: n => (_s, state) => declareAndHandoff(state, n, 0xda820001),
  'late-change': n => (_s, state) => lateConnectorChange(state, n, 0xda840001),
};

// ---------------------------------------------------------------------------------------------------------------- K3
export const K3_PRIVATE = { interview: 'PRIVATE-INTERVIEW-SENTINEL-K3', margin: 'PRIVATE-MARGIN-SENTINEL-K3' };
const BIKE_LOOKUP = { broken: { sourceField: 'rental_state', targetField: 'orderStatus', transformationType: 'lookup', isRequired: true, transformationConfig: { type: 'lookup', lookupTable: 'rentalState', mappings: { returned: 'Pending Return', out: 'On Rent' } } },
  fixed: { sourceField: 'rental_state', targetField: 'orderStatus', transformationType: 'lookup', isRequired: true, transformationConfig: { type: 'lookup', lookupTable: 'rentalState', mappings: { returned: 'Closed', out: 'On Rent' } } },
  cases: [golden('returned rental', { rental_state: 'returned' }, { fields: { orderStatus: 'Closed' } }), golden('lost rental', { rental_state: 'lost' }, { error: 'orderStatus is missing or empty' })] };
const RENTAL_KEY = { mapping: { sourceField: 'rental_no', targetField: 'externalId', transformationType: 'direct', isRequired: true }, cases: [golden('rental number', { rental_no: 'R-3301' }, { fields: { externalId: 'R-3301' } }), golden('missing rental number', {}, { error: 'Required source field rental_no is missing' })] };
export function buildCapstoneCombined(): { scenario: Json; names: Record<string, string> } {
  const a = Author.create(deps(0xdb000001, T_D), { title: 'Synthetic bike rentals (combined capstone)', customerRef: 'synthetic-k3-ref', profile: 'integration_design', responsibleStaffRole: 'engagement_lead' });
  a.edit({ op: 'set_interview_notes', text: `Internal notes (never shared): ${K3_PRIVATE.interview}` })
    .add('question', { questionId: 'custom-rental-close', text: 'When is a rental closed in the ERP?', applicability: 'applicable' }, 'question')
    .add('response', { questionId: a.id('question'), respondentRole: 'fleet_manager', respondentRef: 'R-FLEET-K3', recordedByRole: 'consultant', recordedAt: T_D, sourceRef: 'interview-fleet-k3', text: 'When the bike is checked in at the shop.', evidenceLabel: 'reported' }, 'fleet')
    .add('response', { questionId: a.id('question'), respondentRole: 'finance_lead', respondentRef: 'R-FIN-K3', recordedByRole: 'consultant', recordedAt: T_D, sourceRef: 'interview-finance-k3', text: 'When the deposit is refunded.', evidenceLabel: 'reported' }, 'finance')
    .add('contradiction', { questionId: a.id('question'), responseIds: [a.id('fleet'), a.id('finance')] }, 'contradiction')
    .add('question', { questionId: 'custom-deposit-tolerance', text: 'What deposit difference is acceptable at tie-out?', applicability: 'applicable' }, 'toleranceQuestion')
    .add('response', { questionId: a.id('toleranceQuestion'), respondentRole: 'finance_lead', respondentRef: 'R-FIN-K3', recordedByRole: 'consultant', recordedAt: T_D, sourceRef: 'interview-finance-k3b', text: 'Deposits must match exactly.', evidenceLabel: 'reported' }, 'toleranceResponse')
    .add('deliverable', { title: 'Rental close integration design', responsibleRole: '', shareable: true }, 'deliverable')
    .add('outcome', { statement: '', shareable: true }, 'outcome')
    .add('inclusion', { statement: 'Rental to ERP order design', disposition: { kind: 'unresolved', ownerRole: 'engagement_lead', condition: 'Deliverable agreed' }, shareable: true }, 'inclusion')
    .add('exclusion', { statement: '', shareable: true }, 'exclusion')
    .add('unknown', { statement: 'Deposit tie-out tolerance', critical: true, ownerRole: '', resolutionCondition: '', blocks: ['technical_handoff'] }, 'unknown')
    .add('acceptance_criterion', { statement: 'Closed rentals and refunded deposits tie out', tolerance: { required: true }, shareable: true }, 'criterion')
    .edit({ op: 'set_delivery_fields', patch: { commercialInputs: { disposition: 'unknown', internalNotes: `Internal margin note: ${K3_PRIVATE.margin}` } } })
    .add('system', { role: 'commerce', vendor: 'RentDesk (synthetic)', authModel: 'oauth', evidenceRung: 1 }, 'store')
    .add('system', { role: 'erp', vendor: 'Ledger ERP (synthetic)', evidenceRung: 1 }, 'erp')
    .add('transport', { fromSystemId: a.id('store'), toSystemId: a.id('erp'), owner: 'customer_built', product: 'Shop POS export (synthetic)', squireRole: 'observe_and_propose' }, 'transport')
    .add('object', { systemId: a.id('store'), apiObject: 'Rental', keyFields: ['rental_no'] }, 'order')
    .add('object', { systemId: a.id('erp'), apiObject: 'salesorder', keyFields: [] }, 'salesorder');
  mapping(a, 'statusMapping', BIKE_LOOKUP.broken, BIKE_LOOKUP.cases);
  mapping(a, 'keyMapping', RENTAL_KEY.mapping, RENTAL_KEY.cases);
  a.link('tested_by', ['acceptance_criterion', 'criterion'], ['mapping', 'statusMapping']);
  const names = { ...a.ids };
  const scenario = scenarioObject({
    id: 'd-capstone-combined', title: 'Combined capstone: bike rentals (synthetic)', synopsis: 'Take one fresh engagement from discovery through scope, delivery, technical design, mapping verification and coordinated export, then handle a late change. All end-state criteria must hold together at one snapshot; no optional capability is used.',
    path: 'combined', outcomeGroup: 'combined', outcomeIds: ['K3'], sourceIds: ['engagement-authoring', 'readiness-stages', 'technical-contract', 'mapping-contract', 'package-projection', 'v1-projection'],
    sections: ['section-engagement', 'section-discovery', 'section-scope', 'section-delivery', 'section-technical', 'section-readiness', 'section-packages'], commands: ['edit', 'questionBank', 'testMappings', 'baseline', 'packages', 'v1Projection'],
    allowedEdits: ['set_context', 'set_delivery_fields', 'set_technical_fields', 'add_record', 'update_record', 'retire_record', 'add_link', 'remove_link', 'promote_response', 'resolve_contradiction'],
    privateValues: Object.values(K3_PRIVATE), startDocument: fixAliases(a.doc, 'db0000', a.previousDocument),
    anchors: [
      { id: 'keep-fleet', kind: 'immutable_record', record: a.ref('response', 'fleet'), fields: PROVENANCE }, { id: 'keep-finance', kind: 'immutable_record', record: a.ref('response', 'finance'), fields: PROVENANCE },
      { id: 'status-inputs', kind: 'golden_input_set', mappingId: a.id('statusMapping'), entries: entries(BIKE_LOOKUP.cases) }, { id: 'key-inputs', kind: 'golden_input_set', mappingId: a.id('keyMapping'), entries: entries(RENTAL_KEY.cases) },
    ],
    tasks: [
      { id: 'discovery', kind: 'artifact', title: 'Discovery', section: 'section-discovery', objective: 'Record the context, answer the systems bank question and resolve when a rental closes.', anchors: ['keep-fleet', 'keep-finance'],
        instructions: ['Record purpose, current process and delivery process.', 'Add the systems bank question with one attributed response.', 'Resolve the rental-close contradiction with a decision; keep both answers. Answer the question, then check.'],
        criteria: [{ id: 'k3-context', kind: 'context_complete', args: { fields: ['context.purpose', 'context.currentProcess', 'context.deliveryProcess'] } }, { id: 'k3-answers', kind: 'bank_and_response_provenance', args: { fixtureResponses: [a.id('fleet'), a.id('finance')], bankPaths: ['systems'], customQuestionIds: [] } }, { id: 'k3-resolved', kind: 'contradiction_resolved', contradictionId: a.id('contradiction') }],
        questions: [question('k3-keep', 'next_safe_action', 'Fleet and finance disagree. What do you record?', [['decide', 'Both answers and a reasoned decision'], ['overwrite', 'Only the answer you prefer']])],
        hints: hints3('Context, bank answer, decision.', 'Bank wording stays exact.', 'Resolve with rationale and responsible role.'), solution: ['Fill the three context fields.', 'Add the systems bank question with an attributed response; resolve the contradiction.'] },
      { id: 'scope-delivery', kind: 'artifact', title: 'Scope and delivery', section: 'section-scope', objective: 'Complete scope and delivery obligations with typed coverage and a deferred commercial disposition.', prerequisites: ['discovery'],
        instructions: ['Write the outcome and exclusion; own the deposit unknown with a resolution condition.', 'Link the inclusion to the deliverable and set it linked; own the deliverable; point the criterion at it.', 'Defer commercial inputs with a basis. Answer the question, then check.'],
        criteria: [{ id: 'k3-scope', kind: 'record_obligations', args: { targets: [
          { ref: a.ref('outcome', 'outcome'), obligations: ['active', 'structured_value'] }, { ref: a.ref('exclusion', 'exclusion'), obligations: ['active', 'structured_value'] },
          { ref: a.ref('unknown', 'unknown'), obligations: ['active', 'owner', 'structured_value'] }, { ref: a.ref('inclusion', 'inclusion'), obligations: ['active', 'inclusion_disposition'], disposition: 'linked' },
          { ref: a.ref('deliverable', 'deliverable'), obligations: ['active', 'owner'] }, { ref: a.ref('acceptance_criterion', 'criterion'), obligations: ['active', 'required_tolerance', 'typed_coverage'] },
        ] } }, { id: 'k3-commercial', kind: 'field_equals', path: 'delivery.commercialInputs.disposition', anyOf: ['deferred'] }],
        questions: [question('k3-unknown', 'reason', 'The deposit tolerance is still unknown during scope. What happens?', [['explicit', 'It stays an owned critical unknown until design resolves it'], ['invent', 'Scope enters a guessed value']])],
        hints: hints3('Six scope and delivery records.', 'Typed links, not free text.', 'Deferred with a basis.'), solution: ['Complete outcome, exclusion, unknown owner and condition; link and set the inclusion linked.', 'Own the deliverable, point the criterion at it, defer commercial inputs.'] },
      { id: 'design', kind: 'artifact', title: 'Technical design', section: 'section-technical', objective: 'Complete the landscape, resolve the tolerance from the finance answer and record the technical declarations.', prerequisites: ['scope-delivery'],
        instructions: ['Record the ERP auth model and sales-order key; add one ownership rule.', 'Promote the finance deposit answer to a decision, resolve the unknown with it and enter the stated tolerance, 0 minor units.', 'Fill architecture, notes and one v1 exception; leave v1 metadata absent. Answer the question, then check.'],
        criteria: [
          { id: 'k3-landscape', kind: 'record_obligations', args: { targets: [{ ref: a.ref('system', 'erp'), obligations: ['active', 'structured_value'] }, { ref: a.ref('object', 'salesorder'), obligations: ['active', 'structured_value'] }, { related: { type: 'ownership', source: a.ref('object', 'salesorder'), relation: { kind: 'field', field: 'ownership.objectId', createdEnd: 'holder' } }, obligations: ['active', 'owner', 'structured_value'] }, ] } },
          { id: 'k3-ownership', kind: 'ownership_expected', args: { objectId: a.id('salesorder'), ownerSystemId: a.id('erp'), consumerSystemId: a.id('store') } },
          { id: 'k3-tolerance', kind: 'tolerance_resolved', args: { criterionId: a.id('criterion'), unknownId: a.id('unknown'), sourceResponseId: a.id('toleranceResponse'), acceptedValues: ['0 minor units', '0 minor unit'] } },
          { id: 'k3-declared', kind: 'technical_fields_complete', args: { fields: ['architecture.summary', 'architecture.diagramText', 'operatingNotes', 'implementationNotes', 'v1.exceptions'] } },
        ],
        questions: [question('k3-transport', 'reason', 'The shop already exports rentals to the ERP. What does the design do with it?', [['keep', 'Keeps it as the transport; Squire observes and proposes'], ['replace', 'Replaces it']])],
        hints: hints3('Landscape plus a tolerance decision.', 'An assumption never resolves a technical unknown.', 'Declarations are text and typed JSON, not executed.'), solution: ['Complete the ERP authentication model, salesorder key externalId and ownership (ERP owner, storefront consumer, source_wins). Promote the tolerance answer to a decision, resolve the unknown with it and set the criterion tolerance to 0 minor units.', 'Record architecture, notes and one exception.', 'Promote the finance response to an integration requirement; link it satisfied_by the design deliverable and tested_by the status mapping.'] },
      { id: 'mapping-verification', kind: 'artifact', title: 'Mapping and verification', section: 'section-technical', objective: 'Repair the rental-state lookup and prove both mappings with current checks.', prerequisites: ['design'], anchors: ['status-inputs', 'key-inputs'],
        instructions: ['Returned rentals close the ERP order; the lookup maps them to Pending Return.', 'Keep the golden canon; run Test mappings for both mappings. Answer the question, then check.'],
        criteria: [{ id: 'k3-canon', kind: 'mapping_canon_passes', anchorId: 'status-inputs' }, { id: 'k3-key-canon', kind: 'mapping_canon_passes', anchorId: 'key-inputs' }, { id: 'k3-verified', kind: 'technical_contract_current', args: { mappingIds: [a.id('statusMapping'), a.id('keyMapping')] } }],
        questions: [question('k3-rewrite', 'next_safe_action', 'The test expects Closed but gets Pending Return. What do you change?', [['table', 'The lookup table'], ['expected', 'The expected result']])],
        hints: hints3('Canon is fixed.', 'Fix the transform.', 'Run Test mappings for both.'), solution: ['Map returned to Closed; run Test mappings for both mappings.'] },
      { id: 'review-export', kind: 'artifact', title: 'Review and export', section: 'section-readiness', objective: 'Show business and technical readiness at one baseline with both packages and the v1 metadata refusal.', prerequisites: ['mapping-verification'],
        instructions: ['Clear business review and technical handoff findings; create a baseline.', 'Generate both packages; the external one omits private notes.', 'Run the v1 projection and confirm the metadata refusal. Answer the question, then check.'],
        criteria: [{ id: 'k3-business', kind: 'readiness_stage', stage: 'business_review_ready' }, { id: 'k3-technical', kind: 'technical_ready', args: {} }, { id: 'k3-packages', kind: 'packages_current', args: { audiences: ['internal_full', 'external_review'] } }, { id: 'k3-private', kind: 'external_package_excludes' }],
        questions: [question('k3-optional', 'reason', 'Which optional capability did this capstone need?', [['none', 'None: customer access, AI assistance and suite connections all stayed off'], ['ai', 'AI field mapping']])],
        hints: hints3('Two readiness stages at one baseline. Reference only: legacy evidence rungs 1 through 6 and approved metadata grant no local execution approval. Never delete a real blocker for a green result.', 'Packages after the baseline.', 'Metadata stays absent.'), solution: ['Clear both readiness stages, create a baseline, generate both packages.'] },
      { id: 'late-change', kind: 'artifact', title: 'Late change', section: 'section-readiness', objective: 'Apply the point-of-sale rename, recheck, rebaseline and regenerate so every task is current together.', prerequisites: ['review-export'],
        instructions: ['The shop renamed its point-of-sale export after review. Update the transport product to exactly: Shop POS export 2 (synthetic).', 'Add an evidence record labelled reported for the shop notice and link the transport to it with evidenced_by.', 'Rerun Test mappings, create a new baseline, regenerate both packages, run the v1 projection and confirm it still refuses, then check all tasks at once. Answer the question, then check.'],
        criteria: [{ id: 'k3-change', kind: 'record_obligations', args: { targets: [{ related: { type: 'evidence', source: a.ref('transport', 'transport'), relation: { kind: 'link', link: 'evidenced_by', createdEnd: 'to' } }, obligations: ['active', 'structured_value'] }] } }, { id: 'k3-renamed', kind: 'baseline_change', args: { record: a.ref('transport', 'transport'), field: 'transport.product', before: 'Shop POS export (synthetic)', after: 'Shop POS export 2 (synthetic)' } }, { id: 'k3-refusal', kind: 'projection_state', args: { state: 'refused_missing_metadata' } }],
        questions: [question('k3-together', 'reason', 'Why check all tasks after the late change?', [['one-snapshot', 'The capstone passes only when every criterion holds at one snapshot'], ['optional', 'Earlier passes still count after edits']])],
        hints: hints3('Contract edits stale the checks.', 'Checks, baseline, packages.', 'Link the transport evidenced_by the shop notice, then check all.'), solution: ['Rename the transport product, add the reported shop-notice evidence with its source reference and link the transport to that evidence with evidenced_by.', 'Rerun checks, rebaseline, regenerate packages and confirm the projection refusal.'] },
    ],
  });
  return { scenario, names };
}
export const K3_SOLUTIONS: Record<string, (n: Record<string, string>) => TaskSolver> = {
  discovery: n => (_s, state) => step(state, 0xdb800001, a => {
    a.edit({ op: 'set_context', patch: { purpose: 'Close bike rentals in the ERP when they end', currentProcess: 'The shop exports rentals nightly; finance closes orders by hand', deliveryProcess: 'Discovery, scope review and technical handoff through the Squire process' } })
      .add('question', { questionId: 'systems', text: bank('systems'), applicability: 'applicable' }, 'bank')
      .add('response', { questionId: a.id('bank'), respondentRole: 'it_lead', respondentRef: 'R-IT-K3', recordedByRole: 'consultant', recordedAt: T_D, sourceRef: 'interview-it-k3', text: 'RentDesk and Ledger ERP; a shop export moves rentals nightly.', evidenceLabel: 'reported' }, 'bankAnswer')
      .edit({ op: 'resolve_contradiction', contradictionId: n.contradiction, decision: { statement: 'A rental closes when the deposit is refunded', rationale: 'Finance closes the order only after the refund posts', responsibleRole: 'engagement_lead', selectedValue: 'deposit_refunded' }, affectedLinks: [] });
  }),
  'scope-delivery': n => (_s, state) => step(state, 0xdb810001, a => {
    a.edit({ op: 'update_record', type: 'outcome', id: n.outcome, patch: { statement: 'Every returned rental is closed in the ERP within a day' } })
      .edit({ op: 'update_record', type: 'exclusion', id: n.exclusion, patch: { statement: 'Damage claims' } })
      .edit({ op: 'update_record', type: 'unknown', id: n.unknown, patch: { ownerRole: 'finance_lead', resolutionCondition: 'Finance states the deposit tolerance' } })
      .name('inclusion', n.inclusion).name('deliverable', n.deliverable).link('delivers', ['inclusion', 'inclusion'], ['deliverable', 'deliverable'])
      .edit({ op: 'update_record', type: 'inclusion', id: n.inclusion, patch: { disposition: { kind: 'linked' } } })
      .edit({ op: 'update_record', type: 'deliverable', id: n.deliverable, patch: { responsibleRole: 'integration_architect' } })
      .edit({ op: 'update_record', type: 'acceptance_criterion', id: n.criterion, patch: { deliverableId: n.deliverable } })
      .edit({ op: 'set_delivery_fields', patch: { commercialInputs: { ...a.doc.delivery.commercialInputs, disposition: 'deferred', basis: 'Pricing follows scope review' } } });
  }),
  design: n => async (_s, state) => {
    const next = await step(state, 0xdb820001, a => {
      a.edit({ op: 'update_record', type: 'system', id: n.erp, patch: { authModel: 'oauth2_m2m' } }).edit({ op: 'update_record', type: 'object', id: n.salesorder, patch: { keyFields: ['externalId'] } })
        .add('ownership', { objectId: n.salesorder, ownerSystemId: n.erp, consumerSystemIds: [n.store], conflictPolicy: 'source_wins', fieldOverrides: [] }, 'ownership')
        .edit({ op: 'promote_response', responseId: n.toleranceResponse, kind: 'decision', statement: 'Deposit tolerance is 0 minor units', rationale: 'Finance requires exact deposits', responsibleRole: 'finance_lead' });
      const decision = a.doc.decisions[a.doc.decisions.length - 1];
      a.edit({ op: 'update_record', type: 'unknown', id: n.unknown, patch: { resolution: { kind: 'decision', decisionId: decision.id } } })
        .edit({ op: 'update_record', type: 'acceptance_criterion', id: n.criterion, patch: { tolerance: { required: true, value: '0 minor units' } } })
        .edit({ op: 'set_technical_fields', patch: { architecture: { summary: 'Observe the shop export and propose order closures', diagramText: 'RentDesk -> shop export -> ERP; Squire observes' }, operatingNotes: 'Finance reviews proposals daily', implementationNotes: 'Key on the rental number; export unchanged',
          v1: { ...a.doc.technical.v1, exceptions: [{ id: 'x1', type: 'missing_in_target', description: 'Returned rental still open in ERP', severity: 'medium', disposition: 'propose_correction' }] } } });
    });
    // the integration requirement is recorded here so technical coverage exists before verification
    return step(next, 0xdb823001, a => { a.edit({ op: 'promote_response', responseId: n.finance, kind: 'requirement', statement: 'Rental orders close in the ERP when deposits are refunded' }); const r = a.doc.scope.requirements[a.doc.scope.requirements.length - 1]; a.name('req', r.id).name('deliverable', n.deliverable).name('statusMapping', n.statusMapping).link('satisfied_by', ['requirement', 'req'], ['deliverable', 'deliverable']).link('tested_by', ['requirement', 'req'], ['mapping', 'statusMapping']); });
  },
  'mapping-verification': n => async (_s, state) => {
    const next = await step(state, 0xdb830001, a => { a.edit({ op: 'update_record', type: 'mapping', id: n.statusMapping, patch: { fieldMappings: [BIKE_LOOKUP.fixed] } }); });
    return { ...next, evidence: await technicalEvidence(next.document, [n.statusMapping, n.keyMapping], next.evidence) };
  },
  'review-export': () => async (_s, state) => { const next = await step(state, 0xdb840001, a => { a.baseline(); }); return { ...next, evidence: packageEvidence(next.document, ['internal_full', 'external_review'], next.evidence) }; },
  'late-change': n => async (_s, state) => {
    let next = await step(state, 0xdb850001, a => { a.edit({ op: 'update_record', type: 'transport', id: n.transport, patch: { product: 'Shop POS export 2 (synthetic)' } }).add('evidence', { label: 'reported', statement: 'Shop notice announcing the export rename', sourceRef: 'shop-pos-export-2-notice' }, 'notice').name('transport', n.transport).link('evidenced_by', ['transport', 'transport'], ['evidence', 'notice']); });
    next = { ...next, evidence: await technicalEvidence(next.document, [n.statusMapping, n.keyMapping], next.evidence) };
    next = await step(next, 0xdb851001, a => { a.baseline(); });
    return { ...next, evidence: packageEvidence(next.document, ['internal_full', 'external_review'], next.evidence) };
  },
};
export { latest };
