import type { EngagementDocument } from '../../../../src/blueprint/engagement/document';

export const T0 = '2026-09-15T12:00:00.000Z';
export const hex = (n: number) => n.toString(16).padStart(8, '0');
export function emptyEngagement(id = 'eng_' + hex(1)): EngagementDocument {
  return {
    format: 'squire-engagement', engagementSchemaVersion: 1, engagementId: id,
    revision: { number: 1, parentDigest: null, updatedAt: T0 },
    context: { customerRef: '', title: '', purpose: '', profile: 'business_only', responsibleStaffRole: '', deliveryProcess: '', currentProcess: '' },
    discovery: { questions: [], responses: [], contradictions: [], followUps: [], interviewNotes: '' },
    scope: { requirements: [], outcomes: [], inclusions: [], exclusions: [], options: [], assumptions: [], constraints: [], dependencies: [], risks: [], unknowns: [] },
    delivery: { deliverables: [], milestones: [], acceptanceCriteria: [], changeRequests: [], commercialInputs: { disposition: 'unknown' } },
    technical: { systems: [], transports: [], objects: [], ownership: [], mappings: [], rules: [], securityRequirements: [], architecture: { summary: '', diagramText: '' }, operatingNotes: '', implementationNotes: '', notApplicable: [], importDispositions: [],
      v1: { metadata: {}, goals: [], exceptions: [], testPlan: { fixtureSets: [], goldenRecords: [], acceptance: [], tolerances: {} }, adapterRequirements: [], backlog: [], blockers: [], openQuestions: [], exclusions: [], outcomes: [], transformations: [] } },
    evidence: [], decisions: [], links: [], capabilities: [], history: { baselines: [], acceptances: [] }, attachments: [],
  };
}
/** Spec §10: existing transport, two conflicting ownership answers, missing external key, excluded returns, unresolved tolerance. */
export function syntheticEngagement(): EngagementDocument {
  const doc = emptyEngagement();
  doc.context = { customerRef: 'customer-fixture-001', title: 'Synthetic order-to-cash assurance', purpose: 'Every paid order is invoiced in the ERP within 24h', profile: 'integration_design', responsibleStaffRole: 'engagement_lead', deliveryProcess: 'discovery → scope review → technical handoff', currentProcess: 'Vendor connector moves orders; finance reconciles by hand monthly' };
  doc.discovery.questions = [{ id: 'q_' + hex(1), status: 'active', questionId: 'ownership', text: 'Which system owns each entity and field?', applicability: 'applicable' }];
  doc.discovery.responses = [
    { id: 'resp_' + hex(1), status: 'active', questionId: 'q_' + hex(1), respondentRole: 'finance_lead', respondentRef: 'R1', recordedByRole: 'consultant', recordedAt: T0, text: 'The ERP owns the customer record', evidenceLabel: 'reported' },
    { id: 'resp_' + hex(2), status: 'active', questionId: 'q_' + hex(1), respondentRole: 'ecommerce_manager', respondentRef: 'R2', recordedByRole: 'consultant', recordedAt: T0, text: 'The storefront owns the customer record', evidenceLabel: 'reported' },
  ];
  doc.discovery.contradictions = [{ id: 'contra_' + hex(1), status: 'active', questionId: 'q_' + hex(1), responseIds: ['resp_' + hex(1), 'resp_' + hex(2)], state: 'open' }];
  doc.scope.requirements = [{ id: 'req_' + hex(1), status: 'active', shareable: true, externalAlias: 'x-0000000000a1', statement: 'Paid orders create ERP sales orders with the external key', kind: 'integration', sourceResponseIds: [] }];
  doc.scope.outcomes = [{ id: 'out_' + hex(1), status: 'active', shareable: true, externalAlias: 'x-00000000ff01', statement: 'Zero orders missing in the ERP at period close' }];
  doc.scope.inclusions = [{ id: 'inc_' + hex(1), status: 'active', shareable: true, externalAlias: 'x-00000000ff02', statement: 'Order to sales-order mapping', disposition: { kind: 'linked' } }];
  doc.scope.exclusions = [{ id: 'exc_' + hex(1), status: 'active', shareable: true, externalAlias: 'x-00000000ff03', statement: 'Returns and exchanges handling' }];
  doc.scope.risks = [{ id: 'risk_' + hex(1), status: 'active', statement: 'Protected customer data approval needed', severity: 'medium' }];
  doc.scope.unknowns = [{ id: 'unk_' + hex(1), status: 'active', statement: 'Amount tolerance for tie-out is unresolved', critical: true, ownerRole: 'finance_lead', resolutionCondition: 'Finance confirms minor-unit tolerance', blocks: ['technical_handoff'] }];
  doc.delivery.deliverables = [{ id: 'del_' + hex(1), status: 'active', shareable: true, externalAlias: 'x-0000000000d1', title: 'Order-to-sales-order integration design', responsibleRole: 'integration_architect' }];
  doc.delivery.acceptanceCriteria = [{ id: 'ac_' + hex(1), status: 'active', shareable: true, externalAlias: 'x-0000000000c1', statement: 'Golden cases pass for paid orders', deliverableId: 'del_' + hex(1), tolerance: { required: true } }];
  doc.delivery.commercialInputs = { disposition: 'deferred', internalNotes: 'PRIVATE-MARGIN-SENTINEL' };
  doc.technical.systems = [
    { id: 'sys_' + hex(1), status: 'active', role: 'commerce', vendor: 'Storefront (synthetic)', authModel: 'oauth' },
    { id: 'sys_' + hex(2), status: 'active', role: 'erp', vendor: 'ERP (synthetic)', authModel: 'oauth2_m2m' },
  ];
  doc.technical.transports = [{ id: 'tr_' + hex(1), status: 'active', fromSystemId: 'sys_' + hex(1), toSystemId: 'sys_' + hex(2), owner: 'existing_vendor_connector', product: 'Vendor connector (synthetic)', squireRole: 'observe_and_propose' }];
  doc.technical.objects = [
    { id: 'obj_' + hex(1), status: 'active', systemId: 'sys_' + hex(1), apiObject: 'Order', keyFields: ['id', 'name'] },
    { id: 'obj_' + hex(2), status: 'active', systemId: 'sys_' + hex(2), apiObject: 'salesorder', keyFields: [] }, // missing external key
  ];
  doc.technical.ownership = [{ id: 'own_' + hex(1), status: 'active', objectId: 'obj_' + hex(2), ownerSystemId: 'sys_' + hex(2), consumerSystemIds: ['sys_' + hex(1)], conflictPolicy: 'source_wins', fieldOverrides: [] }];
  doc.technical.mappings = [{ id: 'map_' + hex(1), status: 'active', sourceObjectId: 'obj_' + hex(1), targetObjectId: 'obj_' + hex(2), selectedForDelivery: true, testsApplicability: 'applicable',
    fieldMappings: [{ sourceField: 'name', targetField: 'externalId', transformationType: 'direct', isRequired: true }],
    goldenCases: [{ name: 'paid order maps key', input: { fields: { name: '#1001' }, metadata: {} }, expected: { fields: { externalId: '#1001' } } }] }];
  doc.evidence = [{ id: 'ev_' + hex(1), status: 'active', label: 'reported', statement: 'Vendor connector already moves orders', sourceRef: 'interview-1' }];
  doc.capabilities = [{ id: 'cap_' + hex(1), capability: 'ai_design_assistance', rationale: 'Mapping suggestions later', status: 'proposed' }];
  doc.links = [
    { id: 'link_' + hex(1), kind: 'delivers', from: { type: 'inclusion', id: 'inc_' + hex(1) }, to: { type: 'deliverable', id: 'del_' + hex(1) } },
    { id: 'link_' + hex(2), kind: 'satisfied_by', from: { type: 'requirement', id: 'req_' + hex(1) }, to: { type: 'deliverable', id: 'del_' + hex(1) } },
    { id: 'link_' + hex(3), kind: 'tested_by', from: { type: 'requirement', id: 'req_' + hex(1) }, to: { type: 'mapping', id: 'map_' + hex(1) } },
  ];
  return doc;
}
