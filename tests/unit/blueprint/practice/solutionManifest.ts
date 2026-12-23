// Independently authored expectations. Never import scenario JSON, solvers or their output here.
export type Expected = string | number | boolean | null | Expected[] | { [key: string]: Expected };
export const ref = (name: string): Expected => ({ $ref: name });
export const text: Expected = { $nonblank: true };
export const merge = (path: string, patch: Expected): Expected => ({ $before: path, $patch: patch });
export interface Operation { step: number; command: Record<string, Expected>; fields?: Record<string, number> }
export interface Compute { step: number; kind: 'mappings' | 'contract' | 'package' | 'legacy'; targets: string[] }
export interface Observation { step: number; kind: 'question' | 'preserve' | 'projection' | 'readiness' | 'restore' | 'inspections'; targets: string[] }
export interface Event { step: number; activity: string; event: string; choice: string; verdict: string }
export interface Binding { steps: string[]; operations: Operation[]; compute: Compute[]; observations: Observation[]; events: Event[] }
const b = (...steps: string[]): Binding => ({ steps, operations: [], compute: [], observations: [], events: [] });
export const SOLUTIONS: Record<string, Record<string, Binding>> = {
  'd-orientation': {
    formats: b('The private engagement save is the master. Reference only: a raw legacy Blueprint has numeric schemaVersion 1, not the string "1"; engagement and practice-save versions are separate contracts.', 'A package is a readable projection of one baseline for one audience.'),
    authority: b('Recorded acceptance covers the scope content only and grants no runtime, credential or execution authority. Setting legacy metadata.evidenceLevel to approved does not create verified attestations or execution authority.'),
    'two-roles': b('Add a contradiction naming the order-ownership question and both responses.', 'Leave both responses, their roles, sources and times unchanged.'),
    custody: b('Save practice, reopen the same file.', 'Older save: keep current work. Newer save: review the differences, then replace deliberately. Conflicting saves: open separately and reconcile.'),
  },
  'd-profile-comparison': {
    'business-context': b('Fill purpose, current process, delivery process and responsible staff role.'),
    applicability: b('Select Business only and choose Change profile.', 'Select Integration design and Not applicable, enter the reason and choose Update technical applicability.'),
  },
  'd-discovery': {
    'bank-and-custom': b('Add question ownership with the bank wording and one attributed response.', 'Add question custom-returns-window with one attributed response.'),
    'response-evidence': b('Set the follow-up owner role and condition.', 'Add evidence labelled reported with a source reference and link the refund requirement to it with evidenced_by.'),
    promote: b('Promote the finance paid-order response to a requirement.', 'Link it satisfied_by the ownership summary deliverable.'),
    resolve: b('Resolve the order contradiction with a decision statement, rationale and responsible role.'),
    supersede: b('Supersede the refund decision with a new statement, rationale and role.', 'Remove the old decided_by link from the refund requirement and add decided_by to the new decision.'),
  },
  'd-scope-delivery': {
    'scope-records': b('Write the outcome, exclusion, option, constraint and dependency statements.', 'Give the assumption an owner, condition and reviewable true; give the risk a disposition.'),
    coverage: b('Set the unknown critical, blocking technical_handoff, with owner and resolution condition.', 'Set the criterion tolerance required and its deliverable; add satisfied_by and delivers links; set the inclusion disposition linked.'),
    delivery: b('Set the deliverable responsible role and the milestone target.', 'Record the estimate basis, support role and handoff role.'),
    change: b('Disposition the change request with its scope outcome.', 'Set commercial inputs deferred with a basis; leave price empty.'),
    review: b('Clear business review findings, then create a baseline.'),
    packages: b('Generate internal_full and external_review packages from the current baseline.'),
  },
  'd-landscape': {
    landscape: b('Record the ERP system authentication model.', 'Keep the existing connector transport unchanged.'),
    'keys-and-owners': b('Set the salesorder object key fields to externalId.', 'Add one ownership rule for the salesorder object: ERP system owner, storefront system consumer, conflictPolicy source_wins and no field overrides. Use object and system IDs in their respective fields.', 'Run Test mappings.'),
  },
  'd-mappings': {
    direct: b('The key mapping reads the wrong source field. Map the storefront order name to externalId.', 'Run Test mappings.'),
    lookup: b('The payment-status lookup maps paid to the wrong ERP status. Map paid to Billed.', 'Run Test mappings.'),
    calculation: b('The total subtracts shipping. The order total adds shipping to the subtotal.', 'Run Test mappings.'),
    concatenation: b('The customer name joins first and last name with no separator. Use a single space.', 'Run Test mappings.'),
  },
  'd-handoff': {
    declarations: b('Use Update rule description and Update security requirement to complete the two drafts.', 'Apply the architecture and implementation declarations and the operating notes, then use Add exception declaration for propose_create and again for escalate.'),
    'technical-handoff': b('Promote the tolerance answer to a decision; set it as the unknown resolution; set the criterion tolerance value.', 'Run Test mappings, create a baseline, generate both packages, run the v1 projection and confirm the metadata refusal.'),
  },
  'd-import': {
    'inspect-original': b('The parsed original is preserved immutably with its hash and findings; repairs are current-design edits.', 'Only the bundled raw v1 original enters this exercise.'),
    repair: b('In Technical design, choose Retire ownership record for the duplicate and Rename example for the second golden case.', 'Select the mapping for delivery and run Test mappings.'),
    disposition: b('In Readiness under Import findings, enter a statement and choose Record import disposition.'),
    projection: b('Run the v1 projection and inspect the ownership and golden-case differences.'),
    exports: b('Produce five legacy exports from the repaired current document.', 'Inspect all five text previews. Export does not approve execution; regenerate and reinspect after an edit.'),
  },
  'd-review': {
    conditional: b('Create a baseline and generate the external review package.', 'Record accepted_with_conditions with two conditions for that baseline and audience.'),
    condition: b('Disposition both conditions.', 'Record an unconditional acceptance of the same baseline that supersedes the conditional one.'),
    'late-change': b('Add the pilot milestone.', 'Create a new baseline and regenerate the external review package.'),
    revoke: b('Revoke the reconfirmed acceptance of the earlier baseline with a reason.'),
  },
  'd-capstone-discovery': {
    discover: b('Record purpose and current process.', 'Add the exclusions bank question and an attributed response.', 'Resolve the contradiction with a decision.'),
    scope: b('Complete outcome, exclusion, unknown owner and condition, follow-up owner and condition.', 'Link and set the inclusion linked; promote the subscriptions answer and link it to the deliverable.'),
    deliver: b('Set the deliverable role and the criterion deliverable.', 'Defer commercial inputs with a basis.'),
    review: b('Clear business review findings and create a baseline.'),
    export: b('Generate internal_full and external_review packages.'),
  },
  'd-capstone-technical': {
    'inspect-supplied': b('The checkpoint was supplied and earns no discovery credit.', 'A verification envelope is export evidence, never import input.'),
    design: b('Set the ERP authentication model and the invoice key to tranId; add one ownership rule for the invoice object with the ERP system as owner, payment system as consumer and conflictPolicy source_wins.', 'Promote the tolerance answer to a decision, resolve the unknown, set the criterion tolerance value.'),
    map: b('Correct the payment-state lookup table.'), verify: b('Run Test mappings for both mappings.'),
    handoff: b('Fill the technical declarations and one exception.', 'Rerun Test mappings for both mappings, create a baseline, generate both packages and confirm the v1 metadata refusal.'),
    'late-change': b('Update the transport product; add the release-note evidence and link the transport to it.', 'Rerun Test mappings, rebaseline, regenerate both packages.'),
  },
  'd-capstone-combined': {
    discovery: b('Fill the three context fields.', 'Add the systems bank question with an attributed response; resolve the contradiction.'),
    'scope-delivery': b('Complete outcome, exclusion, unknown owner and condition; link and set the inclusion linked.', 'Own the deliverable, point the criterion at it, defer commercial inputs.'),
    design: b('Complete the ERP authentication model, salesorder key externalId and ownership (ERP owner, storefront consumer, source_wins). Promote the tolerance answer to a decision, resolve the unknown with it and set the criterion tolerance to 0 minor units.', 'Record architecture, notes and one exception.', 'Promote the finance response to an integration requirement; link it satisfied_by the design deliverable and tested_by the status mapping.'),
    'mapping-verification': b('Map returned to Closed; run Test mappings for both mappings.'),
    'review-export': b('Clear both readiness stages, create a baseline, generate both packages.'),
    'late-change': b('Rename the transport product, add the reported shop-notice evidence with its source reference and link the transport to that evidence with evidenced_by.', 'Rerun checks, rebaseline, regenerate packages and confirm the projection refusal.'),
  },
  'd-optional-ai': {
    'repair-manually': b('Set the amount mapping source field to total.', 'Run Test mappings.'),
    'judge-suggestions': b('Reject the order-total suggestion and map manually.', 'Accept the customer-email suggestion only because its golden case passes.'),
  },
  'd-optional-connectors': {
    'intention-toggle': b('Remove and re-record the capability intention.', 'Leave the requirement unchanged.', 'Give the pilot approval unknown the owner role engagement_lead and a resolution condition.'),
    'classify-boundaries': b('Prepare and review: record in Blueprint as a proposal or review only.', 'Bind, stage and activate: outside Blueprint under separate authorization.', 'Receiving pushed changes is not listed: leave it unresolved.'),
  },
  'd-optional-customer': {
    'compare-projections': b('Create a baseline.', 'Generate the internal and external review packages from it.'),
    'portal-boundary': b('Recorded acceptance is an operator assertion.', 'The portal is a planned connection, reference only.'),
  },
  'd-optional-reconciliation': {
    'return-tolerance': b('Set the unknown owner role and resolution condition.'),
    'classify-results': b('Amount mismatch: return to discovery.', 'Missing target: propose a correction for review.', 'Within tolerance: no action.'),
  },
  'd-optional-workflow': {
    boundary: b('No task or session is created.', 'A human approves any correction outside Blueprint.'),
    'classify-sequence': b('Proposed: wait for human approval.', 'Approved: record the approval only.', 'Status refresh: no task created.'),
  },
  'd-maintainer-v1': {
    approvals: b('clean: fresh', 'author: not_executable', 'role: not_executable', 'old-review: not_executable', 'two-approvers: fresh'),
    staleness: b('withdrawn: verification_stale', 'stale-head: verification_stale', 'stale-content: verification_stale', 'fork: verification_stale'),
    membership: b('missing: blueprint_not_in_pull', 'removed: blueprint_not_in_pull', 'renamed-out: blueprint_not_in_pull'),
    failures: b('unavailable: verification_unavailable', 'invalid-path: usage_error'),
    merged: b('merged-content: verification_stale', 'merged-revocation: not_executable', 'open-base-tip-revocation: fresh'),
    'cli-reference': b('The trusted command runs in CI.', 'Fixture results authorize nothing.'),
  },
};

const task = (s: string, t: string) => SOLUTIONS[`d-${s}`][t];
const op = (s: string, t: string, step: number, command: Operation['command'], fields?: Operation['fields']) => task(s, t).operations.push({ step, command, ...(fields ? { fields } : {}) });
const update = (s: string, t: string, step: number, type: string, name: string, patch: Expected) => op(s, t, step, { op: 'update_record', type, id: ref(name), patch });
const link = (s: string, t: string, step: number, kind: string, fromType: string, from: string, toType: string, to: string) => op(s, t, step, { op: 'add_link', kind, from: { type: fromType, id: ref(from) }, to: { type: toType, id: ref(to) } });
const add = (s: string, t: string, step: number, type: string, record: Expected) => op(s, t, step, { op: 'add_record', type, record });
const baseline = (s: string, t: string, step: number) => op(s, t, step, { op: 'baseline' });
const compute = (s: string, t: string, step: number, kind: Compute['kind'], ...targets: string[]) => task(s, t).compute.push({ step, kind, targets });
const checks = (s: string, t: string, step: number, ...targets: string[]) => { compute(s, t, step, 'mappings', ...targets); compute(s, t, step, 'contract'); };
const packages = (s: string, t: string, step: number, audiences = ['internal_full', 'external_review']) => audiences.forEach(a => compute(s, t, step, 'package', a));
const observe = (s: string, t: string, step: number, kind: Observation['kind'], ...targets: string[]) => task(s, t).observations.push({ step, kind, targets });
const event = (s: string, t: string, step: number, activity: string, id: string, choice: string, verdict: string) => task(s, t).events.push({ step, activity, event: id, choice, verdict });
const resolution = { kind: 'decision', decisionId: ref('technical-handoff.decision.0') };
const declared = (exception: Expected): Expected => ({ architecture: { summary: text, diagramText: text }, operatingNotes: text, implementationNotes: text, v1: merge('technical.v1', { exceptions: exception }) });
const exception = (id: string, type: string, severity: string, disposition: string): Expected => ({ id, type, description: text, severity, disposition });
const promoteDecision = (s: string, t: string, step: number, response: string, role: string) => op(s, t, step, { op: 'promote_response', responseId: ref(response), kind: 'decision', statement: text, rationale: text, responsibleRole: role });
const attributed = (question: string, role: string, respondent: string, source: string, time = '2026-09-16T13:00:00.000Z'): Expected => ({ questionId: ref(question), respondentRole: role, respondentRef: respondent, recordedByRole: 'consultant', recordedAt: time, sourceRef: source, text, evidenceLabel: 'reported' });
const commercial: Expected = { commercialInputs: merge('delivery.commercialInputs', { disposition: 'deferred', basis: text }) };

// Orientation / business / discovery / delivery. Names are independent semantic references, not output IDs.
observe('orientation', 'formats', 1, 'question', 'c1-master'); observe('orientation', 'formats', 2, 'question', 'c1-package');
observe('orientation', 'authority', 1, 'question', 'c1-accepted');
add('orientation', 'two-roles', 1, 'contradiction', { questionId: ref('n.question'), responseIds: [ref('n.responseFinance'), ref('n.responseEcommerce')] });
observe('orientation', 'two-roles', 2, 'preserve', 'discovery.responses');
observe('orientation', 'custody', 1, 'restore', 'practice-file');
for (const [id, choice, verdict] of [['older', 'keep-current', 'older'], ['newer', 'review-then-replace', 'newer'], ['conflicting', 'open-separately', 'conflict']]) event('orientation', 'custody', 2, 'custody-comparison', id, choice, verdict);
op('profile-comparison', 'business-context', 1, { op: 'set_context', patch: { purpose: text, currentProcess: text, deliveryProcess: text, responsibleStaffRole: 'engagement_lead' } });
op('profile-comparison', 'applicability', 1, { op: 'set_profile', profile: 'business_only' });
op('profile-comparison', 'applicability', 2, { op: 'set_technical_fields', patch: { notApplicable: [{ section: 'integration_design', reason: text }] } });
add('discovery', 'bank-and-custom', 1, 'question', { questionId: 'ownership', text, applicability: 'applicable' });
add('discovery', 'bank-and-custom', 1, 'response', attributed('bank-and-custom.question.0', 'it_lead', 'R-IT-D2', 'interview-it-d2'));
add('discovery', 'bank-and-custom', 2, 'question', { questionId: 'custom-returns-window', text, applicability: 'applicable' });
add('discovery', 'bank-and-custom', 2, 'response', attributed('bank-and-custom.question.1', 'support_lead', 'R-SUP-D2', 'interview-support-d2b'));
update('discovery', 'response-evidence', 1, 'follow_up', 'n.followUp', { ownerRole: 'finance_lead', condition: text });
add('discovery', 'response-evidence', 2, 'evidence', { label: 'reported', statement: text, sourceRef: 'refund-policy-2026.pdf' });
link('discovery', 'response-evidence', 2, 'evidenced_by', 'requirement', 'n.refundRequirement', 'evidence', 'response-evidence.evidence.0');
op('discovery', 'promote', 1, { op: 'promote_response', responseId: ref('n.orderFinance'), kind: 'requirement', statement: text });
link('discovery', 'promote', 2, 'satisfied_by', 'requirement', 'promote.requirement.0', 'deliverable', 'n.deliverable');
op('discovery', 'resolve', 1, { op: 'resolve_contradiction', contradictionId: ref('n.orderConflict'), decision: { statement: text, rationale: text, responsibleRole: 'engagement_lead', selectedValue: 'erp' }, affectedLinks: [] });
op('discovery', 'supersede', 1, { op: 'supersede_decision', decisionId: ref('n.refundDecision'), decision: { statement: text, rationale: text, responsibleRole: 'engagement_lead', selectedValue: 'split' } });
op('discovery', 'supersede', 2, { op: 'remove_link', id: { $link: ['decided_by', 'n.refundRequirement', 'n.refundDecision'] } });
link('discovery', 'supersede', 2, 'decided_by', 'requirement', 'n.refundRequirement', 'decision', 'supersede.decision.0');
for (const [type, name] of [['outcome', 'outcome'], ['exclusion', 'exclusion'], ['option', 'option']]) update('scope-delivery', 'scope-records', 1, type, `n.${name}`, { statement: text });
update('scope-delivery', 'scope-records', 2, 'assumption', 'n.assumption', { ownerRole: 'it_lead', condition: text, reviewable: true });
for (const type of ['constraint', 'dependency']) update('scope-delivery', 'scope-records', 1, type, `n.${type}`, { statement: text });
update('scope-delivery', 'scope-records', 2, 'risk', 'n.risk', { mitigation: text, disposition: text });
update('scope-delivery', 'coverage', 1, 'unknown', 'n.unknown', { critical: true, ownerRole: 'finance_lead', resolutionCondition: text, blocks: ['technical_handoff'] });
update('scope-delivery', 'coverage', 2, 'acceptance_criterion', 'n.criterion', { tolerance: { required: true }, deliverableId: ref('n.deliverable') });
link('scope-delivery', 'coverage', 2, 'satisfied_by', 'requirement', 'n.requirement', 'deliverable', 'n.deliverable');
link('scope-delivery', 'coverage', 2, 'delivers', 'inclusion', 'n.inclusion', 'deliverable', 'n.deliverable');
update('scope-delivery', 'coverage', 2, 'inclusion', 'n.inclusion', { disposition: { kind: 'linked' } });
update('scope-delivery', 'delivery', 1, 'deliverable', 'n.deliverable', { responsibleRole: 'integration_architect' }); update('scope-delivery', 'delivery', 1, 'milestone', 'n.milestone', { target: text });
op('scope-delivery', 'delivery', 2, { op: 'set_delivery_fields', patch: { estimateBasis: text, supportRole: 'integration_support', handoffRole: 'integration_architect' } });
update('scope-delivery', 'change', 1, 'change_request', 'n.change', { state: 'dispositioned', disposition: text }); op('scope-delivery', 'change', 2, { op: 'set_delivery_fields', patch: commercial });
observe('scope-delivery', 'change', 2, 'preserve', 'delivery.commercialInputs.price');
baseline('scope-delivery', 'review', 1); observe('scope-delivery', 'review', 1, 'readiness', 'business_review'); packages('scope-delivery', 'packages', 1);

// Landscape and all four executable mapping spellings/configurations.
update('landscape', 'landscape', 1, 'system', 'n.erp', { authModel: 'oauth2_m2m' }); observe('landscape', 'landscape', 2, 'preserve', 'technical.transports');
update('landscape', 'keys-and-owners', 1, 'object', 'n.salesorder', { keyFields: ['externalId'] });
const ownership = (s: string, t: string, step: number) => add(s, t, step, 'ownership', { objectId: ref('n.salesorder'), ownerSystemId: ref('n.erp'), consumerSystemIds: [ref('n.store')], conflictPolicy: 'source_wins', fieldOverrides: [] });
ownership('landscape', 'keys-and-owners', 2); checks('landscape', 'keys-and-owners', 3, 'n.mapping');
const maps: Record<string, Expected> = {
  direct: { sourceField: 'name', targetField: 'externalId', transformationType: 'direct', isRequired: true },
  lookup: { sourceField: 'financial_status', targetField: 'orderStatus', transformationType: 'lookup', isRequired: true, transformationConfig: { type: 'lookup', lookupTable: 'paymentStatus', mappings: { paid: 'Billed', pending: 'Pending Billing' } } },
  calculation: { sourceField: 'subtotal', targetField: 'total', transformationType: 'calculation', isRequired: true, transformationConfig: { type: 'calculation', expression: 'subtotal + shipping' } },
  concatenation: { sourceField: 'first', targetField: 'customerName', transformationType: 'concatenation', isRequired: true, transformationConfig: { type: 'concatenation', fields: ['first', 'last'], separator: ' ' } },
};
for (const name of ['direct', 'lookup', 'calculation', 'concatenation']) { update('mappings', name, 1, 'mapping', `n.${name}`, { fieldMappings: [maps[name]] }); checks('mappings', name, 2, 'n.direct', 'n.lookup', 'n.calculation', 'n.concatenation'); }
update('handoff', 'declarations', 1, 'rule', 'n.rule', { description: text }); update('handoff', 'declarations', 1, 'security_requirement', 'n.security', { statement: text });
op('handoff', 'declarations', 2, { op: 'set_technical_fields', patch: declared([exception('x1', 'missing_in_target', 'high', 'propose_create'), exception('x2', 'downstream_failure', 'high', 'escalate')]) });
promoteDecision('handoff', 'technical-handoff', 1, 'n.toleranceResponse', 'finance_lead');
update('handoff', 'technical-handoff', 1, 'unknown', 'n.unknown', { resolution }); update('handoff', 'technical-handoff', 1, 'acceptance_criterion', 'n.criterion', { tolerance: { required: true, value: '0 minor units' } });
checks('handoff', 'technical-handoff', 2, 'n.keyMapping', 'n.statusMapping'); baseline('handoff', 'technical-handoff', 2); packages('handoff', 'technical-handoff', 2); observe('handoff', 'technical-handoff', 2, 'projection', 'refused_missing_metadata');
observe('import', 'inspect-original', 1, 'preserve', 'attachments'); observe('import', 'inspect-original', 1, 'question', 't4-original'); observe('import', 'inspect-original', 2, 'question', 't4-envelope');
op('import', 'repair', 1, { op: 'retire_record', type: 'ownership', id: ref('n.ownershipDuplicate'), reason: text });
op('import', 'repair', 1, { op: 'update_record', type: 'mapping', id: ref('n.mapping'), patch: { goldenCases: { $renameGolden: 'second order key' }, selectedForDelivery: true } }, { 'patch.goldenCases': 1, 'patch.selectedForDelivery': 2 });
checks('import', 'repair', 2, 'n.mapping'); op('import', 'disposition', 1, { op: 'disposition_import_findings', attachmentId: ref('n.attachment'), statement: text });
observe('import', 'projection', 1, 'projection', 'roundtrip_changed'); compute('import', 'exports', 1, 'legacy'); observe('import', 'exports', 2, 'inspections', 'blueprint.export.json', 'proposal.md', 'backlog.md', 'control-matrix.md', 'test-plan.md');

baseline('review', 'conditional', 1); packages('review', 'conditional', 1, ['external_review']);
const sponsor = { actorRole: 'sponsor', actorRef: 'S-SYNTH-R1', sourceRef: 'synthetic-email', audience: 'external_review' };
op('review', 'conditional', 2, { op: 'acceptance', entry: { ...sponsor, baselineId: ref('conditional.baseline.0'), audienceDigest: { $audienceDigest: 'conditional.baseline.0' }, disposition: 'accepted_with_conditions', conditions: [{ statement: 'Add the refund step' }, { statement: 'Name the checklist owner' }] } });
for (const index of [0, 1]) op('review', 'condition', 1, { op: 'disposition_condition', acceptanceId: ref('conditional.acceptance.0'), conditionId: ref(`conditional.condition.${index}`), statement: text });
op('review', 'condition', 2, { op: 'acceptance', entry: { ...sponsor, baselineId: ref('conditional.baseline.0'), audienceDigest: { $audienceDigest: 'conditional.baseline.0' }, disposition: 'accepted', conditions: [], supersedes: ref('conditional.acceptance.0') } });
add('review', 'late-change', 1, 'milestone', { title: 'Close pilot', target: 'Month two', shareable: true }); baseline('review', 'late-change', 2); packages('review', 'late-change', 2, ['external_review']);
op('review', 'revoke', 1, { op: 'revoke_acceptance', acceptanceId: ref('condition.acceptance.0'), reason: text });

// Existing revised capstones. No new OD-3 capstone is introduced.
op('capstone-discovery', 'discover', 1, { op: 'set_context', patch: { purpose: text, currentProcess: text } });
add('capstone-discovery', 'discover', 2, 'question', { questionId: 'exclusions', text, applicability: 'applicable' });
add('capstone-discovery', 'discover', 2, 'response', attributed('discover.question.0', 'sponsor', 'R-SPON-K1', 'kickoff-k1', '2026-09-16T12:00:00.000Z'));
op('capstone-discovery', 'discover', 3, { op: 'resolve_contradiction', contradictionId: ref('n.contradiction'), decision: { statement: text, rationale: text, responsibleRole: 'engagement_lead', selectedValue: 'subscription_app' }, affectedLinks: [] });
for (const type of ['outcome', 'exclusion']) update('capstone-discovery', 'scope', 1, type, `n.${type}`, { statement: text });
update('capstone-discovery', 'scope', 1, 'unknown', 'n.unknown', { ownerRole: 'finance_lead', resolutionCondition: text }); update('capstone-discovery', 'scope', 1, 'follow_up', 'n.followUp', { ownerRole: 'warehouse_manager', condition: text });
link('capstone-discovery', 'scope', 2, 'delivers', 'inclusion', 'n.inclusion', 'deliverable', 'n.deliverable'); update('capstone-discovery', 'scope', 2, 'inclusion', 'n.inclusion', { disposition: { kind: 'linked' } });
op('capstone-discovery', 'scope', 2, { op: 'promote_response', responseId: ref('n.subscriptions'), kind: 'requirement', statement: text }); link('capstone-discovery', 'scope', 2, 'satisfied_by', 'requirement', 'scope.requirement.0', 'deliverable', 'n.deliverable');
update('capstone-discovery', 'deliver', 1, 'deliverable', 'n.deliverable', { responsibleRole: 'integration_architect' }); update('capstone-discovery', 'deliver', 1, 'acceptance_criterion', 'n.criterion', { deliverableId: ref('n.deliverable') }); op('capstone-discovery', 'deliver', 2, { op: 'set_delivery_fields', patch: commercial });
baseline('capstone-discovery', 'review', 1); observe('capstone-discovery', 'review', 1, 'readiness', 'business_review'); packages('capstone-discovery', 'export', 1);
observe('capstone-technical', 'inspect-supplied', 1, 'question', 'k2-supplied'); observe('capstone-technical', 'inspect-supplied', 2, 'question', 'k2-envelope');
update('capstone-technical', 'design', 1, 'system', 'n.erp', { authModel: 'oauth2_m2m' }); update('capstone-technical', 'design', 1, 'object', 'n.salesorder', { keyFields: ['tranId'] }); ownership('capstone-technical', 'design', 1);
promoteDecision('capstone-technical', 'design', 2, 'n.toleranceResponse', 'controller'); update('capstone-technical', 'design', 2, 'unknown', 'n.unknown', { resolution: { kind: 'decision', decisionId: ref('design.decision.0') } }); update('capstone-technical', 'design', 2, 'acceptance_criterion', 'n.criterion', { tolerance: { required: true, value: '1 minor unit' } });
update('capstone-technical', 'map', 1, 'mapping', 'n.statusMapping', { fieldMappings: [{ sourceField: 'payment_state', targetField: 'invoiceStatus', transformationType: 'lookup', isRequired: true, transformationConfig: { type: 'lookup', lookupTable: 'paymentState', mappings: { settled: 'Paid In Full', authorized: 'Open' } } }] }); checks('capstone-technical', 'verify', 1, 'n.statusMapping', 'n.keyMapping');
op('capstone-technical', 'handoff', 1, { op: 'set_technical_fields', patch: declared([exception('x1', 'missing_in_target', 'high', 'propose_create')]) }); checks('capstone-technical', 'handoff', 2, 'n.statusMapping', 'n.keyMapping'); baseline('capstone-technical', 'handoff', 2); packages('capstone-technical', 'handoff', 2); observe('capstone-technical', 'handoff', 2, 'projection', 'refused_missing_metadata');
const late = (s: string, product: string, source: string) => { update(s, 'late-change', 1, 'transport', 'n.transport', { product }); add(s, 'late-change', 1, 'evidence', { label: 'reported', statement: text, sourceRef: source }); link(s, 'late-change', 1, 'evidenced_by', 'transport', 'n.transport', 'evidence', 'late-change.evidence.0'); checks(s, 'late-change', 2, 'n.statusMapping', 'n.keyMapping'); baseline(s, 'late-change', 2); packages(s, 'late-change', 2); };
late('capstone-technical', 'LedgerLink 2 (synthetic)', 'ledgerlink-2-release-note');
op('capstone-combined', 'discovery', 1, { op: 'set_context', patch: { purpose: text, currentProcess: text, deliveryProcess: text } });
add('capstone-combined', 'discovery', 2, 'question', { questionId: 'systems', text, applicability: 'applicable' }); add('capstone-combined', 'discovery', 2, 'response', attributed('discovery.question.0', 'it_lead', 'R-IT-K3', 'interview-it-k3', '2026-09-16T12:00:00.000Z'));
op('capstone-combined', 'discovery', 2, { op: 'resolve_contradiction', contradictionId: ref('n.contradiction'), decision: { statement: text, rationale: text, responsibleRole: 'engagement_lead', selectedValue: 'deposit_refunded' }, affectedLinks: [] });
for (const type of ['outcome', 'exclusion']) update('capstone-combined', 'scope-delivery', 1, type, `n.${type}`, { statement: text }); update('capstone-combined', 'scope-delivery', 1, 'unknown', 'n.unknown', { ownerRole: 'finance_lead', resolutionCondition: text });
link('capstone-combined', 'scope-delivery', 1, 'delivers', 'inclusion', 'n.inclusion', 'deliverable', 'n.deliverable'); update('capstone-combined', 'scope-delivery', 1, 'inclusion', 'n.inclusion', { disposition: { kind: 'linked' } });
update('capstone-combined', 'scope-delivery', 2, 'deliverable', 'n.deliverable', { responsibleRole: 'integration_architect' }); update('capstone-combined', 'scope-delivery', 2, 'acceptance_criterion', 'n.criterion', { deliverableId: ref('n.deliverable') }); op('capstone-combined', 'scope-delivery', 2, { op: 'set_delivery_fields', patch: commercial });
update('capstone-combined', 'design', 1, 'system', 'n.erp', { authModel: 'oauth2_m2m' }); update('capstone-combined', 'design', 1, 'object', 'n.salesorder', { keyFields: ['externalId'] }); ownership('capstone-combined', 'design', 1); promoteDecision('capstone-combined', 'design', 1, 'n.toleranceResponse', 'finance_lead');
update('capstone-combined', 'design', 1, 'unknown', 'n.unknown', { resolution: { kind: 'decision', decisionId: ref('design.decision.0') } }); update('capstone-combined', 'design', 1, 'acceptance_criterion', 'n.criterion', { tolerance: { required: true, value: '0 minor units' } });
op('capstone-combined', 'design', 2, { op: 'set_technical_fields', patch: declared([exception('x1', 'missing_in_target', 'medium', 'propose_correction')]) }); op('capstone-combined', 'design', 3, { op: 'promote_response', responseId: ref('n.finance'), kind: 'requirement', statement: text }); link('capstone-combined', 'design', 3, 'satisfied_by', 'requirement', 'design.requirement.0', 'deliverable', 'n.deliverable'); link('capstone-combined', 'design', 3, 'tested_by', 'requirement', 'design.requirement.0', 'mapping', 'n.statusMapping');
update('capstone-combined', 'mapping-verification', 1, 'mapping', 'n.statusMapping', { fieldMappings: [{ sourceField: 'rental_state', targetField: 'orderStatus', transformationType: 'lookup', isRequired: true, transformationConfig: { type: 'lookup', lookupTable: 'rentalState', mappings: { returned: 'Closed', out: 'On Rent' } } }] }); checks('capstone-combined', 'mapping-verification', 1, 'n.statusMapping', 'n.keyMapping');
baseline('capstone-combined', 'review-export', 1); packages('capstone-combined', 'review-export', 1); observe('capstone-combined', 'review-export', 1, 'readiness', 'business_review', 'technical_handoff');
late('capstone-combined', 'Shop POS export 2 (synthetic)', 'shop-pos-export-2-notice'); observe('capstone-combined', 'late-change', 2, 'projection', 'refused_missing_metadata');

// Optional modules and all six maintainer tasks.
update('optional-ai', 'repair-manually', 1, 'mapping', 'mapping.0', { fieldMappings: [{ sourceField: 'total', targetField: 'amount', transformationType: 'direct', isRequired: true }] }); checks('optional-ai', 'repair-manually', 2, 'mapping.0');
event('optional-ai', 'judge-suggestions', 1, 'ai-suggestion', 'order-total', 'reject-and-map-manually', 'golden_mismatch'); event('optional-ai', 'judge-suggestions', 2, 'ai-suggestion', 'customer-email', 'accept-after-golden-pass', 'golden_match');
op('optional-connectors', 'intention-toggle', 1, { op: 'remove_capability_intention', id: ref('capability.0') }); update('optional-connectors', 'intention-toggle', 3, 'unknown', 'unknown.1', { ownerRole: 'engagement_lead', resolutionCondition: text }); op('optional-connectors', 'intention-toggle', 1, { op: 'set_capability_intention', capability: 'suitecentral_connected_pilot', rationale: text }); observe('optional-connectors', 'intention-toggle', 2, 'preserve', 'scope.requirements');
for (const id of ['prepare-requirement', 'review-design']) event('optional-connectors', 'classify-boundaries', 1, 'connector-boundary', id, 'record-intention-only', 'proposal_only');
for (const id of ['bind-credentials', 'stage-sandbox', 'activate-connection']) event('optional-connectors', 'classify-boundaries', 2, 'connector-boundary', id, 'requires-separate-authorization', 'separate_authorization'); event('optional-connectors', 'classify-boundaries', 3, 'connector-boundary', 'unsupported-need', 'leave-unresolved', 'not_in_card');
baseline('optional-customer', 'compare-projections', 1); packages('optional-customer', 'compare-projections', 2); observe('optional-customer', 'portal-boundary', 1, 'question', 'cust-auth'); observe('optional-customer', 'portal-boundary', 2, 'question', 'cust-portal');
update('optional-reconciliation', 'return-tolerance', 1, 'unknown', 'unknown.0', { ownerRole: 'controller', resolutionCondition: text });
event('optional-reconciliation', 'classify-results', 1, 'reconciliation-classify', 'amount-mismatch', 'return-to-discovery', 'tolerance_unknown'); event('optional-reconciliation', 'classify-results', 2, 'reconciliation-classify', 'missing-target', 'propose-correction-for-review', 'missing_target'); event('optional-reconciliation', 'classify-results', 3, 'reconciliation-classify', 'within-tolerance', 'no-action', 'within_tolerance');
observe('optional-workflow', 'boundary', 1, 'question', 'wf-create'); observe('optional-workflow', 'boundary', 2, 'question', 'wf-approve');
event('optional-workflow', 'classify-sequence', 1, 'workflow-sequence', 'correction-proposed', 'wait-for-human-approval', 'approval_pending'); event('optional-workflow', 'classify-sequence', 2, 'workflow-sequence', 'correction-approved', 'record-approval-only', 'approved'); event('optional-workflow', 'classify-sequence', 3, 'workflow-sequence', 'status-refresh', 'no-task-created', 'no_correction');
for (const [index, id, verdict] of [[1, 'clean', 'fresh'], [2, 'author', 'not_executable'], [3, 'role', 'not_executable'], [4, 'old-review', 'not_executable'], [5, 'two-approvers', 'fresh']] as const) event('maintainer-v1', 'approvals', index, 'legacy-verification', id, verdict, verdict);
for (const [index, id] of ['withdrawn', 'stale-head', 'stale-content', 'fork'].entries()) event('maintainer-v1', 'staleness', index + 1, 'legacy-verification', id, 'verification_stale', 'verification_stale');
for (const [index, id] of ['missing', 'removed', 'renamed-out'].entries()) event('maintainer-v1', 'membership', index + 1, 'legacy-verification', id, 'blueprint_not_in_pull', 'blueprint_not_in_pull');
event('maintainer-v1', 'failures', 1, 'legacy-verification', 'unavailable', 'verification_unavailable', 'verification_unavailable'); event('maintainer-v1', 'failures', 2, 'legacy-verification', 'invalid-path', 'usage_error', 'usage_error');
for (const [index, id, verdict] of [[1, 'merged-content', 'verification_stale'], [2, 'merged-revocation', 'not_executable'], [3, 'open-base-tip-revocation', 'fresh']] as const) event('maintainer-v1', 'merged', index, 'legacy-verification', id, verdict, verdict);
observe('maintainer-v1', 'cli-reference', 1, 'question', 'mv-cli'); observe('maintainer-v1', 'cli-reference', 2, 'question', 'mv-fixture');
