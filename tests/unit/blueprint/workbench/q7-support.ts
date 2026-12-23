import { createEngagement, applyEdit } from '../../../../src/blueprint/engagement/authoring';
import { createBaseline, recordAcceptance } from '../../../../src/blueprint/engagement/baselines';

const { createLifecycle } = require('../../../../src/blueprint/workbench/ui/lifecycle.js');
const ordinary = require('../../../../src/blueprint/workbench/ui/ordinary-adapter.js');

export const q7Cases: { section: string; select: string; fields: Record<string, string>; edit: Record<string, unknown> | null }[] = [
  { section: 'objectKeys', select: 'object-keys-select', fields: { 'objectKeys.keyFields': 'externalId\nnumber' }, edit: { op: 'update_record', type: 'object', patch: { keyFields: ['externalId', 'number'] } } },
  { section: 'securityEdit', select: 'security-edit-select', fields: { 'securityEdit.statement': 'No card data leaves the provider' }, edit: { op: 'update_record', type: 'security_requirement', patch: { statement: 'No card data leaves the provider' } } },
  { section: 'deliverableRole', select: 'deliverable-role-select', fields: { 'deliverableRole.responsibleRole': 'Architect' }, edit: { op: 'update_record', type: 'deliverable', patch: { responsibleRole: 'Architect' } } },
  { section: 'milestoneTarget', select: 'milestone-target-select', fields: { 'milestoneTarget.target': 'Week 3' }, edit: { op: 'update_record', type: 'milestone', patch: { target: 'Week 3' } } },
  { section: 'riskDisposition', select: 'risk-disposition-select', fields: { 'riskDisposition.disposition': 'Mitigate' }, edit: { op: 'update_record', type: 'risk', patch: { disposition: 'Mitigate' } } },
  { section: 'transportEdit', select: 'transport-edit-select', fields: { 'transportEdit.product': 'Connector 2' }, edit: { op: 'update_record', type: 'transport', patch: { product: 'Connector 2' } } },
  { section: 'mappingDelivery', select: 'mapping-delivery-select', fields: { 'mappingDelivery.selectedForDelivery': 'yes' }, edit: { op: 'update_record', type: 'mapping', patch: { selectedForDelivery: true } } },
  { section: 'technicalApplicability', select: '', fields: { 'technicalApplicability.section': 'integration_design', 'technicalApplicability.value': 'not_applicable', 'technicalApplicability.reason': '<b>Business scope only</b>' }, edit: { op: 'set_technical_fields', patch: { notApplicable: [{ section: 'mapping_tests', reason: 'Existing reason' }, { section: 'integration_design', reason: '<b>Business scope only</b>' }] } } },
  { section: 'followupEdit', select: 'followup-edit-select', fields: { 'followupEdit.ownerRole': 'Reviewer', 'followupEdit.condition': 'Review complete' }, edit: { op: 'update_record', type: 'follow_up', patch: { ownerRole: 'Reviewer', condition: 'Review complete' } } },
  { section: 'assumptionEdit', select: 'assumption-edit-select', fields: { 'assumptionEdit.ownerRole': 'Reviewer', 'assumptionEdit.condition': 'Review complete', 'assumptionEdit.reviewable': 'no' }, edit: { op: 'update_record', type: 'assumption', patch: { statement: 'Assumption', ownerRole: 'Reviewer', condition: 'Review complete', reviewable: false } } },
  { section: 'unknownEdit', select: 'unknown-edit-select', fields: { 'unknownEdit.ownerRole': 'Reviewer', 'unknownEdit.resolutionCondition': 'Decision recorded' }, edit: { op: 'update_record', type: 'unknown', patch: { ownerRole: 'Reviewer', resolutionCondition: 'Decision recorded' } } },
  { section: 'systemAuth', select: 'system-auth-select', fields: { 'systemAuth.authModel': '<script>text only</script>' }, edit: { op: 'update_record', type: 'system', patch: { authModel: '<script>text only</script>' } } },
  { section: 'ruleEdit', select: 'rule-edit-select', fields: { 'ruleEdit.description': '<img src=x onerror=alert(1)>' }, edit: { op: 'update_record', type: 'rule', patch: { description: '<img src=x onerror=alert(1)>' } } },
  { section: 'retireOwnership', select: 'retire-ownership-select', fields: { 'retireOwnership.reason': 'Duplicate imported row' }, edit: { op: 'retire_record', type: 'ownership', reason: 'Duplicate imported row' } },
  { section: 'acceptance', select: 'acceptance-supersedes', fields: { 'acceptance.baselineId': '', 'acceptance.audience': 'external_review', 'acceptance.actorRole': 'Reviewer', 'acceptance.actorRef': 'Synthetic reviewer', 'acceptance.sourceRef': 'Synthetic review', 'acceptance.disposition': 'accepted', 'acceptance.conditions': '', 'acceptance.supersedes': '' }, edit: null },
];

export function q7Setup() {
  let counter = 0;
  const deps = { newId: (prefix: string) => `${prefix}_${(++counter).toString(16).padStart(8, '0')}`, now: () => '2026-10-31T00:00:00Z' };
  let document = createEngagement(deps, { title: 'Synthetic Q7', customerRef: 'fixture', responsibleStaffRole: 'Author', profile: 'business_only' });
  for (const [type, record] of [
    ['follow_up', { text: 'Follow-up', ownerRole: 'Owner', condition: 'Pending', state: 'open' }],
    ['assumption', { statement: 'Assumption', ownerRole: 'Owner', condition: 'Pending', reviewable: true }],
    ['unknown', { statement: 'Unknown', ownerRole: 'Owner', resolutionCondition: 'Pending', critical: false, blocks: [] }],
    ['system', { vendor: 'Synthetic system', authModel: 'Undecided' }],
    ['rule', { description: 'Original rule' }],
    ['object', { apiObject: 'Order', keyFields: [] }],
    ['security_requirement', { statement: '' }],
    ['deliverable', { title: 'Design', responsibleRole: '', shareable: false }],
    ['milestone', { title: 'Review', shareable: false }],
    ['risk', { statement: 'Duplicates', severity: 'high' }],
    ['transport', { product: 'Connector' }],
    ['mapping', { selectedForDelivery: false, fieldMappings: [], goldenCases: [{ name: 'Original example', input: { fields: { number: '1' }, metadata: {} }, expected: { fields: { id: '1' } } }], testsApplicability: 'applicable' }],
    ['acceptance_criterion', { statement: 'Reviewed design', tolerance: { required: false }, shareable: false }],
    ['evidence', { statement: 'Synthetic release note', label: 'reported' }],
    ['ownership', { consumerSystemIds: [], fieldOverrides: [] }],
  ] as const) {
    const result = applyEdit(document, document.revision.number, { op: 'add_record', type, record }, deps);
    if (result.ok === false) throw new Error(result.message);
    document = result.document;
  }
  document.technical.notApplicable = [{ section: 'mapping_tests', reason: 'Existing reason' }];
  document.delivery.commercialInputs.internalNotes = 'Synthetic internal pricing note';
  document.technical.v1.openQuestions = ['Existing synthetic question'];
  const linked = applyEdit(document, document.revision.number, { op: 'add_link', kind: 'evidenced_by', from: { type: 'transport', id: document.technical.transports[0].id }, to: { type: 'evidence', id: document.evidence[0].id } }, deps);
  if (linked.ok === false) throw new Error(linked.message);
  document = linked.document;
  const frozen = createBaseline(document, deps);
  if (!frozen.ok) throw new Error('Fixture baseline failed');
  document = frozen.document;
  const accepted = recordAcceptance(document, { baselineId: document.history.baselines[0].id, audience: 'external_review', audienceDigest: 'b'.repeat(64), actorRole: 'Reviewer', actorRef: 'Synthetic reviewer', sourceRef: 'Synthetic review', disposition: 'accepted', conditions: [] }, deps);
  if (accepted.ok === false) throw new Error(accepted.message);
  document = accepted.document;
  let handler: ((request: Record<string, any>) => Promise<any>) | undefined;
  let beforeResponse: (() => Promise<void>) | undefined;
  const calls: Record<string, any>[] = [];
  const envelope = () => ({ ok: true, session: { sessionId: 'q7-session', revision: document.revision.number, dirty: true }, snapshot: { digest: 'a'.repeat(64), generation: document.revision.number }, document: structuredClone(document) });
  const life = createLifecycle('q7-launch', async (path, options) => {
    const request = JSON.parse(options.body); calls.push(request);
    await beforeResponse?.();
    if (handler) return handler(request);
    const result = path.endsWith('/acceptance')
      ? recordAcceptance(document, { ...request, audienceDigest: 'b'.repeat(64) }, deps)
      : applyEdit(document, request.expectedRevision, request.edit, deps);
    if (!result.ok) return { ok: false, status: 422, json: async () => ({ ok: false, error: 'rejected' }) };
    document = result.document;
    return { ok: true, status: 200, json: async () => envelope() };
  });
  life.activate(envelope());
  return { adapter: ordinary.create({ lifecycle: life }), calls, respond: (next: typeof handler) => { handler = next; }, hold: (next: typeof beforeResponse) => { beforeResponse = next; }, document: () => document };
}

export function q7Fields(document, entry: typeof q7Cases[number]): Record<string, string> {
  const fields = { ...entry.fields };
  const targets = { followupEdit: document.discovery.followUps[0].id, assumptionEdit: document.scope.assumptions[0].id, unknownEdit: document.scope.unknowns[0].id, systemAuth: document.technical.systems[0].id, ruleEdit: document.technical.rules[0].id, retireOwnership: document.technical.ownership[0].id };
  Object.assign(targets, { objectKeys: document.technical.objects[0].id, securityEdit: document.technical.securityRequirements[0].id, deliverableRole: document.delivery.deliverables[0].id, milestoneTarget: document.delivery.milestones[0].id, riskDisposition: document.scope.risks[0].id, transportEdit: document.technical.transports[0].id, mappingDelivery: document.technical.mappings[0].id });
  if (targets[entry.section]) fields[`${entry.section}.id`] = targets[entry.section];
  if (entry.section === 'assumptionEdit') fields['assumptionEdit.statement'] = 'Assumption';
  if (entry.section === 'acceptance') { fields['acceptance.baselineId'] = document.history.baselines[0].id; fields['acceptance.supersedes'] = document.history.acceptances[0].id; }
  return fields;
}

export const q7Actions = [
  { section: 'goldenRename', fields: document => ({ 'goldenRename.mapping': document.technical.mappings[0].id, 'goldenRename.index': '0', 'goldenRename.name': 'Renamed example' }), edit: document => ({ op: 'update_record', type: 'mapping', id: document.technical.mappings[0].id, patch: { goldenCases: document.technical.mappings[0].goldenCases.map((item, index) => index === 0 ? { ...item, name: 'Renamed example' } : item) } }) },
  { section: 'removeLink', fields: document => ({ 'removeLink.id': document.links[0].id }), edit: document => ({ op: 'remove_link', id: document.links[0].id }) },
  { section: 'criterionDelivery', fields: document => ({ 'criterionDelivery.id': document.delivery.acceptanceCriteria[0].id, 'criterionDelivery.deliverableId': document.delivery.deliverables[0].id }), edit: document => ({ op: 'update_record', type: 'acceptance_criterion', id: document.delivery.acceptanceCriteria[0].id, patch: { deliverableId: document.delivery.deliverables[0].id } }) },
  { section: 'transportEvidence', fields: document => ({ 'transportEvidence.transport': document.technical.transports[0].id, 'transportEvidence.evidence': document.evidence[0].id }), edit: document => ({ op: 'add_link', kind: 'evidenced_by', from: { type: 'transport', id: document.technical.transports[0].id }, to: { type: 'evidence', id: document.evidence[0].id } }) },
  { section: 'deliveryDetails', fields: () => ({ 'deliveryDetails.estimateBasis': 'One mapping set', 'deliveryDetails.handoffRole': 'Architect' }), edit: () => ({ op: 'set_delivery_fields', patch: { estimateBasis: 'One mapping set', handoffRole: 'Architect' } }) },
  { section: 'commercialBasis', fields: () => ({ 'commercialBasis.basis': 'Pricing follows review' }), edit: document => ({ op: 'set_delivery_fields', patch: { commercialInputs: { ...document.delivery.commercialInputs, basis: 'Pricing follows review' } } }) },
  { section: 'technicalDetails', fields: () => ({ 'technicalDetails.summary': '<b>Observe</b>', 'technicalDetails.diagramText': 'Source -> ERP', 'technicalDetails.implementationNotes': 'Key on number' }), edit: document => ({ op: 'set_technical_fields', patch: { architecture: { ...document.technical.architecture, summary: '<b>Observe</b>', diagramText: 'Source -> ERP' }, implementationNotes: 'Key on number' } }) },
  { section: 'exception', fields: () => ({ 'exception.id': 'x1', 'exception.type': 'missing_in_target', 'exception.description': 'Missing order', 'exception.severity': 'high', 'exception.disposition': 'propose_create' }), edit: document => ({ op: 'set_technical_fields', patch: { v1: { ...document.technical.v1, exceptions: [...document.technical.v1.exceptions, { id: 'x1', type: 'missing_in_target', description: 'Missing order', severity: 'high', disposition: 'propose_create' }] } } }) },
  { section: 'unknownEdit', fields: document => ({ 'unknownEdit.id': document.scope.unknowns[0].id, 'unknownEdit.critical': 'yes', 'unknownEdit.blocks': 'technical_handoff' }), edit: document => ({ op: 'update_record', type: 'unknown', id: document.scope.unknowns[0].id, patch: { critical: true, blocks: ['technical_handoff'] } }) },
  { section: 'sharing', fields: document => ({ 'sharing.type': 'milestone', 'sharing.id': document.delivery.milestones[0].id, 'sharing.value': 'share' }), edit: document => ({ op: 'mark_shareable', type: 'milestone', id: document.delivery.milestones[0].id, shareable: true }) },
];
