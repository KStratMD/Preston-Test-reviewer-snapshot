// Deterministic builders for the technical-path D lessons: d-landscape (T1), d-mappings (T2), d-handoff (T3, T5) and
// d-import (T4). Canonical expected outputs and errors are committed data, never derived from a learner's expectations.
import { contentHash } from '../../../../../src/blueprint/validate';
import { importRawV1 } from '../../../../../src/blueprint/engagement/interchange/v1Import';
import type { BlueprintSpec } from '../../../../../src/blueprint/schema/blueprintSpec';
import { coveredDigest } from '../../../../../src/blueprint/engagement/baselines';
import { generateLegacyExports, LEGACY_ARTIFACT_NAMES } from '../../../../../src/blueprint/practice/legacyExports';
import { Author, T_D, T_L, deps, fixAliases, packageEvidence, question, scenarioObject, technicalEvidence, type Json, type Solved, type TaskSolver } from '../curriculumAuthoring';

export const step = async (state: Solved, start: number, change: (a: Author) => void | Promise<void>): Promise<Solved> => { const a = new Author(state.document, deps(start, T_L)); await change(a); return { ...state, document: a.doc, ops: [...state.ops, ...a.ops] }; };
export const golden = (name: string, fields: Json, expected: Json) => ({ name, input: { fields, metadata: {} }, expected });
export const entries = (cases: Json[]) => cases.map(c => ({ input: c.input, expected: c.expected }));
const DESIGN_SECTIONS = ['section-engagement', 'section-technical', 'section-readiness'];

/** Systems, transport, objects and ownership shared by the technical lessons (complete unless a lesson removes a part). */
export function landscape(a: Author, options: { erpAuth?: boolean; salesKey?: boolean; ownership?: boolean } = {}) {
  a.add('system', { role: 'commerce', vendor: 'Storefront (synthetic)', authModel: 'oauth', evidenceRung: 1 }, 'store')
    .add('system', { role: 'erp', vendor: 'ERP (synthetic)', ...(options.erpAuth === false ? {} : { authModel: 'oauth2_m2m' }), evidenceRung: 1 }, 'erp')
    .add('transport', { fromSystemId: a.id('store'), toSystemId: a.id('erp'), owner: 'existing_vendor_connector', product: 'Vendor connector (synthetic)', squireRole: 'observe_and_propose' }, 'transport')
    .add('object', { systemId: a.id('store'), apiObject: 'Order', keyFields: ['id', 'name'] }, 'order')
    .add('object', { systemId: a.id('erp'), apiObject: 'salesorder', keyFields: options.salesKey === false ? [] : ['externalId'] }, 'salesorder');
  if (options.ownership !== false) a.add('ownership', { objectId: a.id('salesorder'), ownerSystemId: a.id('erp'), consumerSystemIds: [a.id('store')], conflictPolicy: 'source_wins', fieldOverrides: [] }, 'ownership');
}
export const mapping = (a: Author, name: string, fieldMapping: Json, cases: Json[]) => a.add('mapping', { sourceObjectId: a.id('order'), targetObjectId: a.id('salesorder'), selectedForDelivery: true, testsApplicability: 'applicable', fieldMappings: [fieldMapping], goldenCases: cases }, name);

export const KEY_MAPPING = { sourceField: 'name', targetField: 'externalId', transformationType: 'direct', isRequired: true };
export const KEY_CASES = [golden('order key', { name: '#7001' }, { fields: { externalId: '#7001' } }), golden('missing key', {}, { error: 'Required source field name is missing' })];

export function buildLandscape(): { scenario: Json; names: Record<string, string> } {
  const a = Author.create(deps(0xd4000001, T_D), { title: 'Synthetic order landscape (technical)', customerRef: 'synthetic-landscape-ref', profile: 'integration_design', responsibleStaffRole: 'integration_architect' });
  a.edit({ op: 'set_context', patch: { purpose: 'Record the systems, keys and ownership around paid orders', currentProcess: 'A vendor connector copies orders hourly', deliveryProcess: 'Technical handoff through the Squire delivery process' } });
  landscape(a, { erpAuth: false, salesKey: false, ownership: false });
  mapping(a, 'mapping', KEY_MAPPING, KEY_CASES);
  const names = { ...a.ids };
  const scenario = scenarioObject({
    id: 'd-landscape', title: 'Technical landscape: systems, keys and ownership (synthetic)', synopsis: 'Complete the system and transport records without replacing the existing connector, add the missing sales-order key and a single ownership rule, then run the supplied mapping tests so the contract validates.',
    path: 'technical', outcomeGroup: 'lesson', outcomeIds: ['T1'], sourceIds: ['technical-contract', 'readiness-stages'],
    disclosure: 'Supplied: the order key mapping and its golden cases are provided so Test mappings can validate the contract; completing them earns no mapping credit.',
    sections: DESIGN_SECTIONS, commands: ['edit', 'testMappings'], allowedEdits: ['add_record', 'update_record', 'retire_record', 'delete_record'],
    startDocument: fixAliases(a.doc, 'd40000', a.previousDocument),
    anchors: [{ id: 'key-inputs', kind: 'golden_input_set', mappingId: a.id('mapping'), entries: entries(KEY_CASES) }, { id: 'keep-transport', kind: 'immutable_record', record: a.ref('transport', 'transport'), fields: ['owner', 'product', 'fromSystemId', 'toSystemId'] }],
    tasks: [
      { id: 'landscape', kind: 'artifact', title: 'Systems and transport', section: 'section-technical', objective: 'Complete the ERP system record and keep the existing connector as the transport.', anchors: ['keep-transport'],
        instructions: ['Open Technical. The ERP system has no authentication model; record oauth2_m2m.', 'The vendor connector already moves orders. Keep it as the transport with Squire observing and proposing; do not replace it.', 'Answer the question, then check.'],
        criteria: [{ id: 't1-systems', kind: 'record_obligations', args: { targets: [{ ref: a.ref('system', 'erp'), obligations: ['active', 'structured_value'] }, { ref: a.ref('transport', 'transport'), obligations: ['active', 'owner', 'structured_value'] }] } }],
        questions: [question('t1-transport', 'next_safe_action', 'The customer already runs a vendor connector. What does this design record?', [['observe', 'The connector stays the transport; Squire observes and proposes'], ['replace', 'Squire replaces the connector'], ['remove', 'The transport is removed from the design']])],
        hints: ['Systems need role, vendor and auth model. Describe the authentication method; never paste an access token.', 'The transport record is already complete; leave its owner as is. Path endpoints refer to declared system IDs; this fixture\'s target is the ERP system, corresponding to legacy netsuite.', 'Set the ERP system authModel to oauth2_m2m.'], solution: ['Record the ERP system authentication model.', 'Keep the existing connector transport unchanged.'] },
      { id: 'keys-and-owners', kind: 'artifact', title: 'Keys and ownership', section: 'section-technical', objective: 'Add the sales-order key field and one ownership rule, then validate with the supplied tests.', anchors: ['key-inputs'],
        instructions: ['Add externalId as the key field of the ERP salesorder object.', 'Add one ownership rule: the ERP owns salesorder, the storefront consumes it, conflict policy source_wins.', 'Run Test mappings for the supplied key mapping; this also validates the whole contract.', 'Answer the question, then check.'],
        criteria: [
          { id: 't1-keys', kind: 'record_obligations', args: { targets: [{ ref: a.ref('object', 'salesorder'), obligations: ['active', 'structured_value'] }, { related: { type: 'ownership', source: a.ref('object', 'salesorder'), relation: { kind: 'field', field: 'ownership.objectId', createdEnd: 'holder' } }, obligations: ['active', 'owner', 'structured_value'] }] } },
          { id: 't1-ownership', kind: 'ownership_expected', args: { objectId: a.id('salesorder'), ownerSystemId: a.id('erp'), consumerSystemId: a.id('store') } },
          { id: 't1-contract', kind: 'technical_contract_current', args: { mappingIds: [a.id('mapping')] } },
          { id: 't1-canon', kind: 'mapping_canon_passes', anchorId: 'key-inputs' },
        ],
        questions: [question('t1-duplicate', 'reason', 'A second ownership rule also names salesorder. What happens?', [['conflict', 'The contract reports a repeated entity until one rule is retired'], ['merge', 'The two rules are merged automatically'], ['first-wins', 'The first rule silently wins']])],
        hints: ['A missing key blocks the contract. An object\'s systemId refers to systems[].id, not a vendor name.', 'Exactly one ownership rule per entity. Ownership objectId refers to objects[].id; owner and consumer IDs refer to systems[].id.', 'Add keyFields ["externalId"], add ownership (ERP owner, storefront consumer, source_wins), run Test mappings.'], solution: ['Set the salesorder object key fields to externalId.', 'Add one ownership rule for the salesorder object: ERP system owner, storefront system consumer, conflictPolicy source_wins and no field overrides. Use object and system IDs in their respective fields.', 'Run Test mappings.'] },
    ],
  });
  return { scenario, names };
}
export const LANDSCAPE_SOLUTIONS: Record<string, (n: Record<string, string>) => TaskSolver> = {
  landscape: n => (_s, state) => step(state, 0xd4800001, a => { a.edit({ op: 'update_record', type: 'system', id: n.erp, patch: { authModel: 'oauth2_m2m' } }); }),
  'keys-and-owners': n => async (_s, state) => {
    const next = await step(state, 0xd4810001, a => { a.edit({ op: 'update_record', type: 'object', id: n.salesorder, patch: { keyFields: ['externalId'] } }).add('ownership', { objectId: n.salesorder, ownerSystemId: n.erp, consumerSystemIds: [n.store], conflictPolicy: 'source_wins', fieldOverrides: [] }, 'ownership'); });
    return { ...next, evidence: await technicalEvidence(next.document, [n.mapping], next.evidence) };
  },
};

export const MAPPING_DEFECTS = {
  direct: { broken: { ...KEY_MAPPING, sourceField: 'id' }, fixed: KEY_MAPPING, cases: [golden('order key', { name: '#6001', id: '99' }, { fields: { externalId: '#6001' } }), golden('missing key', {}, { error: 'Required source field name is missing' })] },
  lookup: { broken: { sourceField: 'financial_status', targetField: 'orderStatus', transformationType: 'lookup', isRequired: true, transformationConfig: { type: 'lookup', lookupTable: 'paymentStatus', mappings: { paid: 'Pending Billing', pending: 'Pending Billing' } } },
    fixed: { sourceField: 'financial_status', targetField: 'orderStatus', transformationType: 'lookup', isRequired: true, transformationConfig: { type: 'lookup', lookupTable: 'paymentStatus', mappings: { paid: 'Billed', pending: 'Pending Billing' } } },
    cases: [golden('paid status', { financial_status: 'paid' }, { fields: { orderStatus: 'Billed' } }), golden('unmapped status', { financial_status: 'voided' }, { error: 'orderStatus is missing or empty' })] },
  calculation: { broken: { sourceField: 'subtotal', targetField: 'total', transformationType: 'calculation', isRequired: true, transformationConfig: { type: 'calculation', expression: 'subtotal - shipping' } },
    fixed: { sourceField: 'subtotal', targetField: 'total', transformationType: 'calculation', isRequired: true, transformationConfig: { type: 'calculation', expression: 'subtotal + shipping' } },
    cases: [golden('order total', { subtotal: 100, shipping: 5 }, { fields: { total: 105 } }), golden('missing shipping', { subtotal: 100 }, { error: "unknown identifier 'shipping'" })] },
  concatenation: { broken: { sourceField: 'first', targetField: 'customerName', transformationType: 'concatenation', isRequired: true, transformationConfig: { type: 'concatenation', fields: ['first', 'last'], separator: '' } },
    fixed: { sourceField: 'first', targetField: 'customerName', transformationType: 'concatenation', isRequired: true, transformationConfig: { type: 'concatenation', fields: ['first', 'last'], separator: ' ' } },
    cases: [golden('full name', { first: 'Ada', last: 'Lee' }, { fields: { customerName: 'Ada Lee' } }), golden('no name parts', {}, { error: 'customerName is missing or empty' })] },
} as const;
const TRANSFORMS = ['direct', 'lookup', 'calculation', 'concatenation'] as const;

export function buildMappings(): { scenario: Json; names: Record<string, string> } {
  const a = Author.create(deps(0xd5000001, T_D), { title: 'Synthetic order mappings (technical)', customerRef: 'synthetic-mappings-ref', profile: 'integration_design', responsibleStaffRole: 'integration_architect' });
  a.edit({ op: 'set_context', patch: { purpose: 'Design and test the order mappings', currentProcess: 'A vendor connector copies orders hourly', deliveryProcess: 'Technical handoff through the Squire delivery process' } });
  landscape(a);
  for (const t of TRANSFORMS) mapping(a, t, MAPPING_DEFECTS[t].broken as Json, MAPPING_DEFECTS[t].cases as unknown as Json[]);
  const names = { ...a.ids };
  const text: Record<typeof TRANSFORMS[number], { title: string; fix: string; hint: string; q: Json }> = {
    direct: { title: 'Direct mapping', fix: 'The key mapping reads the wrong source field. Map the storefront order name to externalId.', hint: 'Compare the source field with the golden input that should be copied.', q: question('t2-direct', 'reason', 'A golden case expects an error. What does a pass mean?', [['error-matches', 'The kernel raised an error containing the expected text'], ['no-output', 'The mapping produced nothing and was skipped'], ['ignored', 'Error cases are not checked']]) },
    lookup: { title: 'Lookup mapping', fix: 'The payment-status lookup maps paid to the wrong ERP status. Map paid to Billed.', hint: 'Lookup values come from the mappings table in the transformation config.', q: question('t2-lookup', 'next_safe_action', 'The test fails because paid maps to Pending Billing. What is the safe fix?', [['fix-table', 'Correct the lookup table so paid maps to Billed'], ['edit-expected', 'Change the expected output to Pending Billing'], ['delete-case', 'Delete the failing golden case']]) },
    calculation: { title: 'Calculation mapping', fix: 'The total subtracts shipping. The order total adds shipping to the subtotal.', hint: 'The expression is evaluated by the kernel; identifiers are source fields.', q: question('t2-calc', 'reason', 'Why keep the missing-shipping error case?', [['proves-required', 'It proves an incomplete order fails loudly instead of producing a wrong total'], ['padding', 'It only pads the test count'], ['optional', 'Error cases are optional decoration']]) },
    concatenation: { title: 'Concatenation mapping', fix: 'The customer name joins first and last name with no separator. Use a single space.', hint: 'Concatenation joins the listed fields with the separator.', q: question('t2-concat', 'record', 'Which evidence proves the four mappings work?', [['test-run', 'Current Test mappings results against the fixed golden inputs'], ['typed-expected', 'Expected values typed to match whatever the mapping returns'], ['screenshot', 'A screenshot of the mapping form']]) },
  };
  const scenario = scenarioObject({
    id: 'd-mappings', title: 'Mappings: four transforms and golden evidence (synthetic)', synopsis: 'Repair a direct, lookup, calculation and concatenation mapping so their real outputs and expected errors match the fixed golden canon, proven by current Test mappings results.',
    path: 'technical', outcomeGroup: 'lesson', outcomeIds: ['T2'], sourceIds: ['mapping-contract', 'transformation-kernel'],
    disclosure: 'Supplied: systems, objects and ownership are provided complete so the mapping lesson can focus on transforms; they earn no landscape credit.',
    sections: DESIGN_SECTIONS, commands: ['edit', 'testMappings'], allowedEdits: ['update_record'],
    startDocument: fixAliases(a.doc, 'd50000', a.previousDocument),
    anchors: TRANSFORMS.map(t => ({ id: `${t}-inputs`, kind: 'golden_input_set', mappingId: a.id(t), entries: entries(MAPPING_DEFECTS[t].cases as unknown as Json[]) })),
    tasks: TRANSFORMS.map(t => ({
      id: t, kind: 'artifact' as const, title: text[t].title, section: 'section-technical', objective: `Repair the ${t} mapping so it matches its golden cases, including the expected error.`, anchors: [`${t}-inputs`],
      instructions: [text[t].fix, 'Leave the golden inputs and expected results as they are: they are the fixed canon for this lesson.', `Run Test mappings for the ${t} mapping.`, 'Answer the question, then check.'],
      criteria: [{ id: `t2-${t}-canon`, kind: 'mapping_canon_passes', anchorId: `${t}-inputs` }, { id: `t2-${t}-tests`, kind: 'technical_contract_current', args: { mappingIds: [a.id(t)] } }],
      questions: [text[t].q], hints: [text[t].hint, 'Changing the expected result to match a broken mapping never passes. Equivalent target paths such as a.b and a[b] collide. __proto__, constructor and prototype path segments are forbidden. Opening hints or a solution does not pass the task.', `Fix the ${t} transformation config, then run Test mappings.`], solution: [text[t].fix, 'Run Test mappings.'],
    })),
  });
  return { scenario, names };
}
export const MAPPINGS_SOLUTIONS: Record<string, (n: Record<string, string>) => TaskSolver> = Object.fromEntries(TRANSFORMS.map((t, i) => [t, (n: Record<string, string>) => async (_s: unknown, state: Solved) => {
  const next = await step(state, 0xd5800001 + i * 0x10000, a => { a.edit({ op: 'update_record', type: 'mapping', id: n[t], patch: { fieldMappings: [MAPPING_DEFECTS[t].fixed] } }); });
  return { ...next, evidence: await technicalEvidence(next.document, TRANSFORMS.map(x => n[x]), next.evidence) };
}]));

export const HANDOFF_PRIVATE = { interview: 'PRIVATE-INTERVIEW-SENTINEL-D6' };
export const STATUS_MAPPING = MAPPING_DEFECTS.lookup.fixed;
export function buildHandoff(): { scenario: Json; names: Record<string, string> } {
  const a = Author.create(deps(0xd6000001, T_D), { title: 'Synthetic order handoff (technical)', customerRef: 'synthetic-handoff-ref', profile: 'integration_design', responsibleStaffRole: 'integration_architect' });
  a.edit({ op: 'set_context', patch: { purpose: 'Hand off the paid order integration design', currentProcess: 'A vendor connector copies orders hourly', deliveryProcess: 'Technical handoff through the Squire delivery process' } })
    .edit({ op: 'set_interview_notes', text: `Internal notes (never shared): ${HANDOFF_PRIVATE.interview}` })
    .add('question', { questionId: 'custom-tolerance', text: 'What amount difference is acceptable in the order tie-out?', applicability: 'applicable' }, 'question')
    .add('response', { questionId: a.id('question'), respondentRole: 'finance_lead', respondentRef: 'R-FIN-D6', recordedByRole: 'consultant', recordedAt: T_D, sourceRef: 'interview-finance-d6', text: 'Totals must match exactly: zero minor units.', evidenceLabel: 'reported' }, 'toleranceResponse')
    .add('requirement', { statement: 'Paid orders create ERP sales orders with the storefront key and billed status', kind: 'integration', sourceResponseIds: [], shareable: true }, 'requirement')
    .add('outcome', { statement: 'No paid order is missing at close', shareable: true }, 'outcome')
    .add('inclusion', { statement: 'Order to sales-order integration design', disposition: { kind: 'linked' }, shareable: true }, 'inclusion')
    .add('exclusion', { statement: 'Returns and exchanges', shareable: true }, 'exclusion')
    .add('unknown', { statement: 'Amount tolerance for the order tie-out', critical: true, ownerRole: 'finance_lead', resolutionCondition: 'Finance states the tolerance', blocks: ['technical_handoff'] }, 'unknown')
    .add('deliverable', { title: 'Order integration design', responsibleRole: 'integration_architect', shareable: true }, 'deliverable')
    .add('acceptance_criterion', { statement: 'Paid-order totals tie out between storefront and ERP', deliverableId: a.id('deliverable'), tolerance: { required: true }, shareable: true }, 'criterion')
    .edit({ op: 'set_delivery_fields', patch: { commercialInputs: { disposition: 'deferred' } } });
  landscape(a);
  mapping(a, 'keyMapping', KEY_MAPPING, KEY_CASES);
  mapping(a, 'statusMapping', STATUS_MAPPING, MAPPING_DEFECTS.lookup.cases as unknown as Json[]);
  a.add('rule', { description: '' }, 'rule').add('security_requirement', { statement: '' }, 'security')
    .link('satisfied_by', ['requirement', 'requirement'], ['deliverable', 'deliverable']).link('tested_by', ['requirement', 'requirement'], ['mapping', 'keyMapping'])
    .link('delivers', ['inclusion', 'inclusion'], ['deliverable', 'deliverable']).link('tested_by', ['acceptance_criterion', 'criterion'], ['mapping', 'statusMapping']);
  const names = { ...a.ids };
  const scenario = scenarioObject({
    id: 'd-handoff', title: 'Technical declarations and handoff (synthetic)', synopsis: 'Record declared rules, security, exceptions, architecture and operating notes, resolve the attributed tolerance, then prove technical readiness with fresh checks and packages at one baseline while the v1 projection refuses to invent metadata.',
    path: 'technical', outcomeGroup: 'lesson', outcomeIds: ['T3', 'T5'], sourceIds: ['technical-contract', 'readiness-stages', 'v1-projection', 'package-projection'],
    disclosure: 'Supplied: discovery, scope, landscape and two passing mappings are provided so the lesson can focus on declarations and handoff evidence; they earn no discovery or mapping credit.',
    sections: ['section-engagement', 'section-discovery', 'section-scope', 'section-delivery', 'section-technical', 'section-readiness', 'section-packages'], commands: ['edit', 'testMappings', 'baseline', 'packages', 'v1Projection'],
    allowedEdits: ['add_record', 'update_record', 'add_link', 'remove_link', 'promote_response', 'set_technical_fields'], privateValues: Object.values(HANDOFF_PRIVATE),
    startDocument: fixAliases(a.doc, 'd60000', a.previousDocument),
    anchors: [
      { id: 'key-inputs', kind: 'golden_input_set', mappingId: a.id('keyMapping'), entries: entries(KEY_CASES) },
      { id: 'status-inputs', kind: 'golden_input_set', mappingId: a.id('statusMapping'), entries: entries(MAPPING_DEFECTS.lookup.cases as unknown as Json[]) },
      { id: 'keep-tolerance-answer', kind: 'immutable_record', record: a.ref('response', 'toleranceResponse'), fields: ['text', 'respondentRole', 'recordedAt', 'sourceRef'] },
    ],
    tasks: [
      { id: 'declarations', kind: 'artifact', title: 'Declared requirements', section: 'section-technical', objective: 'Record the non-executed rule, security requirement, exceptions, architecture and operating and implementation notes.',
        instructions: ['In Technical design, use Update rule description to state that cancelled orders never create sales orders.', 'Use Update security requirement to state that card data stays with the payment provider.', 'Enter the architecture summary, diagram text and implementation notes, then choose Apply technical declarations. Enter the operating notes and choose Apply operating notes.', 'Use Add exception declaration twice. Give each a distinct identifier and a description. For a missing paid order, use missing_in_target, High and propose_create. For a downstream failure, use downstream_failure, High and escalate. Leave v1 metadata blank.', 'Answer the question, then check.'],
        criteria: [{ id: 't3-fields', kind: 'technical_fields_complete', args: { fields: ['architecture.summary', 'architecture.diagramText', 'operatingNotes', 'implementationNotes', 'v1.exceptions', 'v1.proposal_and_escalation'] } }, { id: 't3-records', kind: 'record_obligations', args: { targets: [{ ref: a.ref('rule', 'rule'), obligations: ['active', 'structured_value'] }, { ref: a.ref('security_requirement', 'security'), obligations: ['active', 'structured_value'] }] } }],
        questions: [question('t3-executable', 'reason', 'Does Test mappings enforce the cancelled-order rule?', [['declared', 'No: rules are declarations; only field mappings execute'], ['enforced', 'Yes: every rule is executed with the mappings']])],
        hints: ['Two draft records and five technical fields. Rules are declarations: golden cases execute canonical field mappings with an empty rules array. A described exception disposition is not a write callback.', 'Submit the Add exception declaration form once for the proposal and once for the escalation.', 'Leave metadata out: filling it would hide the projection refusal the next task checks.'], solution: ['Use Update rule description and Update security requirement to complete the two drafts.', 'Apply the architecture and implementation declarations and the operating notes, then use Add exception declaration for propose_create and again for escalate.'] },
      { id: 'technical-handoff', kind: 'artifact', title: 'Technical handoff evidence', section: 'section-readiness', objective: 'Resolve the tolerance from the finance answer, rerun checks, freeze a baseline, generate both packages and confirm the v1 projection refuses missing metadata.', prerequisites: ['declarations'], anchors: ['key-inputs', 'status-inputs', 'keep-tolerance-answer'],
        instructions: ['Promote the finance tolerance answer to a decision, resolve the tolerance unknown with it and enter the stated tolerance, 0 minor units, on the criterion. Do not invent a different commitment.', 'Run Test mappings for both mappings, then create a baseline.', 'Generate the internal and external packages from that baseline.', 'Run the v1 projection: it must refuse because metadata is absent, never fill it in. Answer the question, then check.'],
        criteria: [
          { id: 't5-ready', kind: 'technical_ready', args: {} }, { id: 't5-packages', kind: 'packages_current', args: { audiences: ['internal_full', 'external_review'] } },
          { id: 't5-refusal', kind: 'projection_state', args: { state: 'refused_missing_metadata' } }, { id: 't5-baseline', kind: 'baseline_current' },
          { id: 't5-tolerance', kind: 'tolerance_resolved', args: { criterionId: a.id('criterion'), unknownId: a.id('unknown'), sourceResponseId: a.id('toleranceResponse'), acceptedValues: ['0 minor units', '0 minor unit'] } },
          { id: 't5-key-canon', kind: 'mapping_canon_passes', anchorId: 'key-inputs' }, { id: 't5-status-canon', kind: 'mapping_canon_passes', anchorId: 'status-inputs' },
        ],
        questions: [question('t5-authority', 'reason', 'Technical handoff is ready. What does that authorize?', [['nothing-runtime', 'Nothing at runtime: it is design evidence, separate from scope acceptance and connector activation'], ['deploy', 'Deployment of the integration'], ['credentials', 'Requesting production credentials']])],
        hints: ['Readiness names each remaining technical finding. Never delete a real blocker for a green badge; practice findings are synthetic.', 'A tolerance unknown resolves only through a decision.', 'Tests, then baseline, then packages: any edit after the baseline makes it stale. A green badge is not evidence; checks and packages must describe the current document.'], solution: ['Promote the tolerance answer to a decision; set it as the unknown resolution; set the criterion tolerance value.', 'Run Test mappings, create a baseline, generate both packages, run the v1 projection and confirm the metadata refusal.'] },
    ],
  });
  return { scenario, names };
}
export const HANDOFF_SOLUTIONS: Record<string, (n: Record<string, string>) => TaskSolver> = {
  declarations: n => (_s, state) => step(state, 0xd6800001, a => {
    a.edit({ op: 'update_record', type: 'rule', id: n.rule, patch: { description: 'Cancelled orders never create sales orders (declared, not executed)' } })
      .edit({ op: 'update_record', type: 'security_requirement', id: n.security, patch: { statement: 'Card data never leaves the payment provider' } })
      .edit({ op: 'set_technical_fields', patch: { architecture: { summary: 'Observe connector deliveries and propose corrections', diagramText: 'storefront -> connector -> ERP; Squire observes' }, operatingNotes: 'Finance reviews proposed corrections daily', implementationNotes: 'Key on the storefront order name; the transport is unchanged',
        v1: { ...a.doc.technical.v1, exceptions: [{ id: 'x1', type: 'missing_in_target', description: 'Paid order missing from ERP', severity: 'high', disposition: 'propose_create' }, { id: 'x2', type: 'downstream_failure', description: 'Repeated delivery failure', severity: 'high', disposition: 'escalate' }] } } });
  }),
  'technical-handoff': n => async (_s, state) => {
    let next = await step(state, 0xd6810001, a => {
      a.edit({ op: 'promote_response', responseId: n.toleranceResponse, kind: 'decision', statement: 'The order tie-out tolerance is 0 minor units', rationale: 'Finance requires exact totals', responsibleRole: 'finance_lead' });
      const decision = a.doc.decisions[a.doc.decisions.length - 1];
      a.edit({ op: 'update_record', type: 'unknown', id: n.unknown, patch: { resolution: { kind: 'decision', decisionId: decision.id } } })
        .edit({ op: 'update_record', type: 'acceptance_criterion', id: n.criterion, patch: { tolerance: { required: true, value: '0 minor units' } } });
    });
    const evidence = await technicalEvidence(next.document, [n.keyMapping, n.statusMapping], next.evidence);
    next = await step({ ...next, evidence }, 0xd6820001, a => { a.baseline(); });
    return { ...next, evidence: packageEvidence(next.document, ['internal_full', 'external_review'], next.evidence) };
  },
};

/** Compact synthetic raw v1 original for T4, with semantic defects repairable through ordinary record forms. */
export function importOriginal(): BlueprintSpec {
  return {
    schemaVersion: 1,
    metadata: { id: 'bp-practice-import', name: 'Synthetic import practice', version: '1.0.0', customerRef: 'synthetic-import-ref', author: 'practice-fixture', createdAt: '2026-01-01T00:00:00.000Z', evidenceLevel: 'discovery' },
    goals: [{ id: 'g1', statement: 'Paid orders reach the ERP', successCriteria: ['No missing paid order at close'], measurable: true }],
    systems: [{ id: 'store', role: 'commerce', vendor: 'Storefront (synthetic)', authModel: 'oauth', evidenceLevel: 1 }, { id: 'erp', role: 'erp', vendor: 'ERP (synthetic)', authModel: 'oauth2_m2m', evidenceLevel: 1 }],
    integrationPaths: [{ id: 'p1', from: 'store', to: 'erp', owner: 'existing_vendor_connector', squireRole: 'observe_and_propose' }],
    objects: [{ id: 'order', system: 'store', apiObject: 'Order', keyFields: ['id'] }, { id: 'salesorder', system: 'erp', apiObject: 'salesorder', keyFields: ['externalId'] }],
    ownership: [
      { entity: 'salesorder', owner: 'erp', consumers: ['store'], conflictPolicy: 'source_wins', fieldOverrides: [] },
      { entity: 'salesorder', owner: 'erp', consumers: [], conflictPolicy: 'queue_for_human', fieldOverrides: [] },
    ],
    mappings: [{ id: 'm_order', sourceObject: 'order', targetObject: 'salesorder', fieldMappings: [KEY_MAPPING as never], goldenCases: [
      { name: 'order key', input: { fields: { name: '#2001' }, metadata: {} }, expected: { fields: { externalId: '#2001' } } },
      { name: 'order key', input: { fields: { name: '#2002' }, metadata: {} }, expected: { fields: { externalId: '#2002' } } },
    ] }],
    transformations: [], exceptions: [],
    approvals: { separationOfDuties: true, requiredApprovers: 1, roles: ['finance_lead'] },
    dlp: { posture: 'autoRedact', sensitiveFields: [], allowPII: false },
    testPlan: { fixtureSets: [], goldenRecords: [], acceptance: ['Paid orders tie out'], tolerances: { amountMinorUnits: 0 } },
    adapterRequirements: [], architecture: { summary: 'Observe and propose', diagramMermaid: 'graph LR; store-->erp' },
    backlog: [], risks: [], blockers: [], openQuestions: [], exclusions: [],
    proposalInputs: { phases: ['discovery'], pricingPlaceholder: 'TBD', sowSections: ['scope'] }, outcomes: [],
  } as BlueprintSpec;
}
export const IMPORT_ORIGINAL_SHA256 = () => contentHash(importOriginal());
export async function buildImport(): Promise<{ scenario: Json; names: Record<string, string> }> {
  const d = deps(0xd7000001, T_D);
  const imported = await importRawV1(JSON.stringify(importOriginal()), d);
  if (imported.ok === false) throw new Error(imported.errors.join('; '));
  const a = new Author(imported.document, d);
  a.name('mapping', a.doc.technical.mappings[0].id).name('ownershipKeep', a.doc.technical.ownership[0].id).name('ownershipDuplicate', a.doc.technical.ownership[1].id).name('attachment', imported.attachmentId);
  const names = { ...a.ids }; const original = a.doc.attachments[0];
  const scenario = scenarioObject({
    id: 'd-import', title: 'Import, repair and disposition a raw v1 original (synthetic)', synopsis: 'Open a bundled invalid v1 Blueprint, repair its repeated ownership and golden-case names through ordinary forms, disposition the historical import findings, and inspect how the repaired projection differs from the preserved original.',
    path: 'technical', outcomeGroup: 'lesson', outcomeIds: ['T4'], sourceIds: ['v1-import', 'technical-contract', 'v1-projection'],
    originalPolicy: { kind: 'bundled_v1', assetId: 'import-original', sha256: original.sha256 },
    sections: DESIGN_SECTIONS, commands: ['edit', 'testMappings', 'v1Projection', 'legacyExports'], allowedEdits: ['update_record', 'retire_record', 'disposition_import_findings'],
    startDocument: a.doc,
    anchors: [{ id: 'import-inputs', kind: 'golden_input_set', mappingId: a.id('mapping'), entries: a.doc.technical.mappings[0].goldenCases.map(g => ({ input: g.input, expected: g.expected })) }],
    tasks: [
      { id: 'inspect-original', kind: 'reasoning_only', title: 'Inspect the original', section: 'section-technical', objective: 'Read the import findings and tell the preserved original apart from current repairs and from a verification envelope.',
        instructions: ['In Readiness, find Import findings and read about the repeated ownership entity and golden-case name.', 'The parsed original is kept immutable with its content hash and findings (not its file formatting); repairs change only the current design.', 'Answer both questions.'],
        criteria: [], questions: [
          question('t4-original', 'reason', 'You repair the repeated ownership rule. What happens to the imported original?', [['preserved', 'It stays as the immutable parsed original, with its content hash and findings'], ['rewritten', 'It is rewritten to match the repair'], ['deleted', 'It is deleted once repaired']]),
          question('t4-envelope', 'record', 'Which file can this exercise import?', [['bundled-v1', 'Only the bundled raw v1 original named by the scenario'], ['envelope', 'A blueprint.export.json verification envelope'], ['any-path', 'Any file path you choose']]),
        ],
        hints: ['Findings describe the original, not the current design.', 'Verification envelopes are export evidence, never import input.', 'Only the scenario\'s bundled original is accepted.'], solution: ['The parsed original is preserved immutably with its hash and findings; repairs are current-design edits.', 'Only the bundled raw v1 original enters this exercise.'] },
      { id: 'repair', kind: 'artifact', title: 'Repair the current design', section: 'section-technical', objective: 'Retire the duplicate ownership rule, rename the repeated golden case, select the mapping for delivery and validate.', anchors: ['import-inputs'],
        instructions: ['In Technical design, use Retire ownership record for the second salesorder ownership rule (queue_for_human) and enter a reason.', 'In Technical design, use Rename example for the second golden case. Keep its input and expected result.', 'Select the mapping for delivery and run Test mappings.', 'Answer the question, then check.'],
        criteria: [{ id: 't4-selected', kind: 'record_obligations', args: { targets: [{ ref: a.ref('mapping', 'mapping'), obligations: ['selected_tests_applicable'] }] } }, { id: 't4-contract', kind: 'technical_contract_current', args: { mappingIds: [a.id('mapping')] } }, { id: 't4-canon', kind: 'mapping_canon_passes', anchorId: 'import-inputs' }],
        questions: [question('t4-ack', 'reason', 'Could a disposition statement alone clear the repeated ownership finding?', [['no', 'No: the current contract must be repaired'], ['yes', 'Yes: acknowledging the finding clears it']])],
        hints: ['Two findings, two form edits.', 'Semantic contract findings only appear once a mapping is selected.', 'Retire the queue_for_human ownership, rename the second golden case, select the mapping, run Test mappings.'], solution: ['In Technical design, choose Retire ownership record for the duplicate and Rename example for the second golden case.', 'Select the mapping for delivery and run Test mappings.'] },
      { id: 'disposition', kind: 'artifact', title: 'Disposition the findings', section: 'section-technical', objective: 'Record the disposition of the historical import findings after repair.',
        instructions: ['Under Import findings in Readiness, explain what was repaired and why, then choose Record import disposition.', 'A repair alone still leaves the historical findings undispositioned.', 'Answer the question, then check.'],
        criteria: [{ id: 't4-import', kind: 'import_repaired_and_dispositioned', args: { attachmentId: a.id('attachment') } }],
        questions: [question('t4-both', 'reason', 'Which state clears both import findings?', [['both', 'A repaired current design and a recorded disposition'], ['repair', 'The repair alone'], ['disposition', 'The disposition alone']])],
        hints: ['Two findings: contract_semantic_issue and imported_findings_undispositioned.', 'The disposition is recorded once per original.', 'Record the disposition with a statement.'], solution: ['In Readiness under Import findings, enter a statement and choose Record import disposition.'] },
      { id: 'projection', kind: 'artifact', title: 'Inspect the round trip', section: 'section-technical', objective: 'Run the v1 projection and inspect how the repaired design differs from the preserved original.', prerequisites: ['repair'],
        instructions: ['Run the v1 projection. It succeeds because the imported metadata is complete.', 'Compare it with the original: the retired ownership rule and the renamed golden case appear as differences.', 'Answer the question, then check.'],
        criteria: [{ id: 't4-roundtrip', kind: 'projection_state', args: { state: 'roundtrip_changed' } }],
        questions: [question('t4-differences', 'reason', 'The projection differs from the original. What does that mean?', [['repairs', 'The current design carries your repairs; the original is unchanged'], ['corrupt', 'The original was corrupted'], ['failed', 'The projection failed']])],
        hints: ['Differences are expected after repair.', 'The original hash is unchanged.', 'Run the v1 projection after the repair.'], solution: ['Run the v1 projection and inspect the ownership and golden-case differences.'] },
      { id: 'exports', kind: 'artifact', title: 'Produce and inspect five legacy exports', section: 'section-technical', objective: 'Export the current repaired document through the lossless v1 route and inspect all five artifacts.', prerequisites: ['repair', 'projection'],
        instructions: ['Choose Produce five legacy exports. The server projects only the current document; no uploaded bytes or missing declarations are substituted.', 'Inspect blueprint.export.json, proposal.md, backlog.md, control-matrix.md and test-plan.md as text. Empty source lists remain empty: the export invents no backlog, controls or tests.', 'Downloads have opaque names; use the displayed artifact labels to identify them. Export does not approve execution.', 'After any covered edit the result is stale. Regenerate and inspect all five again before checking this task.'],
        criteria: [{ id: 't4-exports', kind: 'legacy_exports_current', args: {} }],
        questions: [question('t4-export-boundary', 'reason', 'What does producing these five artifacts authorize?', [['review-only', 'Inspection only; export does not approve execution and edits require regeneration'], ['execute', 'Execution is approved'], ['forever', 'The downloaded bytes stay current after edits']])],
        hints: ['A projection preview alone is not a five-artifact export.', 'Every artifact must be inspected for the same revision and covered digest. Like the CLI, each downloaded artifact appends one newline; the text preview stays unchanged.', 'Produce the five exports, inspect each text preview, then answer inspection only and check.'], solution: ['Produce five legacy exports from the repaired current document.', 'Inspect all five text previews. Export does not approve execution; regenerate and reinspect after an edit.'] },
    ],
  });
  return { scenario, names };
}
export const IMPORT_SOLUTIONS: Record<string, (n: Record<string, string>) => TaskSolver> = {
  'inspect-original': () => (_s, state) => state,
  repair: n => async (_s, state) => {
    const next = await step(state, 0xd7800001, a => {
      const cases = a.doc.technical.mappings[0].goldenCases.map((g, i) => (i === 1 ? { ...g, name: 'second order key' } : g));
      a.edit({ op: 'retire_record', type: 'ownership', id: n.ownershipDuplicate, reason: 'Duplicate salesorder ownership rule from the imported original' })
        .edit({ op: 'update_record', type: 'mapping', id: n.mapping, patch: { goldenCases: cases, selectedForDelivery: true } });
    });
    return { ...next, evidence: await technicalEvidence(next.document, [n.mapping], next.evidence) };
  },
  disposition: n => (_s, state) => step(state, 0xd7810001, a => { a.edit({ op: 'disposition_import_findings', attachmentId: n.attachment, statement: 'Duplicate ownership retired and golden case renamed in the current design' }); }),
  projection: () => (_s, state) => state,
  exports: () => async (_s, state) => {
    const result = await generateLegacyExports(state.document, T_L); if (!result.ok) throw new Error('synthetic import export refused');
    for (const name of LEGACY_ARTIFACT_NAMES) if (!result.artifacts[name]) throw new Error('missing legacy artifact');
    return { ...state, evidence: { ...state.evidence, legacyExport: { revision: state.document.revision.number, coveredDigest: coveredDigest(state.document), inspected: [...LEGACY_ARTIFACT_NAMES] } } };
  },
};
