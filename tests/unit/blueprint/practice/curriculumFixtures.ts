// Test support for guided-practice D: deterministic builders for d2 scenarios and their real-domain solutions. Test code
// only — runtime modules never import it; reviewed scenario JSON produced from these builders is committed as data.
import { createEngagement, type AuthoringDeps } from '../../../../src/blueprint/engagement/authoring';
import type { EngagementDocument } from '../../../../src/blueprint/engagement/document';
import { importRawV1 } from '../../../../src/blueprint/engagement/interchange/v1Import';
import type { BlueprintSpec } from '../../../../src/blueprint/schema/blueprintSpec';
import { VERSION_POLICIES } from '../../../../src/blueprint/practice/versionPolicy';
import { counterDeps, edit } from './support';
import { CORE_SCENARIOS, solveThrough, type CoreScenarioId } from './curriculumRegistry';

export const D_FIXTURE_TIME = '2026-09-16T12:00:00.000Z';
export const D_LEARNER_TIME = '2026-09-16T13:00:00.000Z';
/** Contract probes (Task 1 schema tests) plus every core D scenario from the registry. */
export type DScenarioId = 'd-contract-probe' | 'd-import-probe' | CoreScenarioId;
type Json = Record<string, unknown>;
const last = <T>(list: T[]): T => list[list.length - 1];

/** Compact synthetic raw v1 original with semantic defects repairable through ordinary record forms: a repeated ownership entity and a repeated golden-case name on distinct inputs. */
export function importOriginalV1(): BlueprintSpec {
  return {
    schemaVersion: 1,
    metadata: { id: 'bp-practice-import', name: 'Synthetic import practice', version: '1.0.0', customerRef: 'synthetic-import-ref', author: 'practice-fixture', createdAt: '2026-01-01T00:00:00.000Z', evidenceLevel: 'discovery' },
    goals: [{ id: 'g1', statement: 'Paid orders reach the ERP', successCriteria: ['No missing paid order at close'], measurable: true }],
    systems: [
      { id: 'store', role: 'commerce', vendor: 'Storefront (synthetic)', authModel: 'oauth', evidenceLevel: 1 },
      { id: 'erp', role: 'erp', vendor: 'ERP (synthetic)', authModel: 'oauth2_m2m', evidenceLevel: 1 },
    ],
    integrationPaths: [{ id: 'p1', from: 'store', to: 'erp', owner: 'existing_vendor_connector', squireRole: 'observe_and_propose' }],
    objects: [{ id: 'order', system: 'store', apiObject: 'Order', keyFields: ['id'] }, { id: 'salesorder', system: 'erp', apiObject: 'salesorder', keyFields: ['externalId'] }],
    ownership: [
      { entity: 'salesorder', owner: 'erp', consumers: ['store'], conflictPolicy: 'source_wins', fieldOverrides: [] },
      { entity: 'salesorder', owner: 'erp', consumers: [], conflictPolicy: 'queue_for_human', fieldOverrides: [] },
    ],
    mappings: [{ id: 'm_order', sourceObject: 'order', targetObject: 'salesorder', fieldMappings: [{ sourceField: 'name', targetField: 'externalId', transformationType: 'direct', isRequired: true }], goldenCases: [
      { name: 'order key', input: { fields: { name: '#2001' }, metadata: {} }, expected: { fields: { externalId: '#2001' } } },
      { name: 'order key', input: { fields: { name: '#2002' }, metadata: {} }, expected: { fields: { externalId: '#2002' } } },
    ] }],
    transformations: [],
    exceptions: [],
    approvals: { separationOfDuties: true, requiredApprovers: 1, roles: ['finance_lead'] },
    dlp: { posture: 'autoRedact', sensitiveFields: [], allowPII: false },
    testPlan: { fixtureSets: [], goldenRecords: [], acceptance: ['Paid orders tie out'], tolerances: { amountMinorUnits: 0 } },
    adapterRequirements: [],
    architecture: { summary: 'Observe and propose', diagramMermaid: 'graph LR; store-->erp' },
    backlog: [], risks: [], blockers: [], openQuestions: [], exclusions: [],
    proposalInputs: { phases: ['discovery'], pricingPlaceholder: 'TBD', sowSections: ['scope'] },
    outcomes: [],
  } as BlueprintSpec;
}

function probeDocument(deps: AuthoringDeps & { next(): number }): { document: EngagementDocument; ids: Record<string, string> } {
  let doc = createEngagement(deps, { title: 'Synthetic d2 contract probe', customerRef: 'synthetic-d2-probe', profile: 'integration_design', responsibleStaffRole: 'engagement_lead' });
  const ids: Record<string, string> = {};
  const add = (type: string, record: Json, name: string, collection: (d: EngagementDocument) => { id: string }[]) => { doc = edit(doc, { op: 'add_record', type, record }, deps); ids[name] = last(collection(doc)).id; };
  add('question', { questionId: 'ownership', text: 'Which system owns the sales order?', applicability: 'applicable' }, 'question', d => d.discovery.questions);
  add('response', { questionId: ids.question, respondentRole: 'finance_lead', respondentRef: 'R-FIN-D', recordedByRole: 'consultant', recordedAt: D_FIXTURE_TIME, sourceRef: 'interview-d-1', text: 'The ERP owns it.', evidenceLabel: 'reported' }, 'response', d => d.discovery.responses);
  add('system', { role: 'commerce', vendor: 'Storefront (synthetic)', authModel: 'oauth' }, 'store', d => d.technical.systems);
  add('system', { role: 'erp', vendor: 'ERP (synthetic)', authModel: 'oauth2_m2m' }, 'erp', d => d.technical.systems);
  add('object', { systemId: ids.store, apiObject: 'Order', keyFields: ['id'] }, 'order', d => d.technical.objects);
  add('object', { systemId: ids.erp, apiObject: 'salesorder', keyFields: ['externalId'] }, 'salesorder', d => d.technical.objects);
  add('mapping', { sourceObjectId: ids.order, targetObjectId: ids.salesorder, selectedForDelivery: true, testsApplicability: 'applicable',
    fieldMappings: [{ sourceField: 'name', targetField: 'externalId', transformationType: 'direct', isRequired: true }],
    goldenCases: [
      { name: 'first order key', input: { fields: { name: '#3001' }, metadata: {} }, expected: { fields: { externalId: '#3001' } } },
      { name: 'second order key', input: { fields: { name: '#3002' }, metadata: {} }, expected: { fields: { externalId: '#3002' } } },
    ] }, 'mapping', d => d.technical.mappings);
  return { document: doc, ids };
}

const question = (id: string) => ({ id, kind: 'reason', prompt: 'Which statement is correct?', choices: [{ id: 'right', text: 'The fixture canon decides' }, { id: 'wrong', text: 'The learner rewrite decides' }], correctChoiceId: 'right' });
const task = (id: string, kind: 'artifact' | 'reasoning_only', criteria: Json[], section = 'section-technical') => ({
  id, kind, title: `Probe ${id}`, objective: 'Probe objective', instructions: ['Probe instruction'], prerequisites: [], section, criteria,
  questions: [question(`${id}-q`)], hints: ['Hint one', 'Hint two', 'Hint three'], solution: ['Solution step'], reflectionPrompt: 'Optional reflection (ungraded)', relaxAnchors: [],
});

/** Real-domain per-task solutions of a core D scenario, solved in order (all tasks when `taskId` is omitted). */
export const solveDScenario = (id: CoreScenarioId, taskId?: string) => solveThrough(id, taskId);
/** A deterministic d2 scenario object (not yet parsed): the committed-asset shape. */
export async function buildDScenario(id: DScenarioId): Promise<Json> {
  if (id !== 'd-contract-probe' && id !== 'd-import-probe') return (await CORE_SCENARIOS[id].build()).scenario;
  const policy = VERSION_POLICIES.d2;
  const header = { scenarioSchemaVersion: policy.scenarioSchemaVersion, curriculumVersion: policy.curriculumVersion, graderVersion: policy.graderVersion, id, version: 1, title: `Synthetic ${id}`, synopsis: 'Synthetic d2 probe' };
  if (id === 'd-contract-probe') {
    const { document, ids } = probeDocument(counterDeps(0xd2000001, D_FIXTURE_TIME));
    const mapping = document.technical.mappings[0];
    return {
      ...header, path: 'technical', outcomeGroup: 'lesson', outcomeIds: ['T2'], sourceIds: ['mapping-contract'], suppliedCheckpoint: false, originalPolicy: { kind: 'none' },
      visible: { sections: ['section-engagement', 'section-discovery', 'section-technical', 'section-readiness'], commands: ['edit', 'testMappings'], capabilityIntentions: false },
      allowedEdits: ['set_context', 'update_record', 'add_record'], privateValues: [], startDocument: document,
      anchors: [
        { id: 'active-mapping', kind: 'active', record: { type: 'mapping', id: ids.mapping } },
        { id: 'immutable-response', kind: 'immutable_record', record: { type: 'response', id: ids.response }, fields: ['text', 'respondentRole', 'recordedAt', 'sourceRef'] },
        { id: 'golden-inputs', kind: 'golden_input_set', mappingId: ids.mapping, entries: mapping.goldenCases.map(g => ({ input: g.input, expected: g.expected })) },
      ],
      tasks: [
        task('why-canon', 'reasoning_only', [], 'section-engagement'),
        task('canon', 'artifact', [{ id: 'canon-passes', kind: 'mapping_canon_passes', anchorId: 'golden-inputs' }, { id: 'context', kind: 'context_complete', args: { fields: ['context.purpose'] } }]),
      ],
    };
  }
  const deps = counterDeps(0xd2100001, D_FIXTURE_TIME);
  const imported = await importRawV1(JSON.stringify(importOriginalV1()), deps);
  if (imported.ok === false) throw new Error(imported.errors.join('; '));
  const document = imported.document; const attachment = document.attachments[0];
  return {
    ...header, path: 'technical', outcomeGroup: 'lesson', outcomeIds: ['T4'], sourceIds: ['v1-import'], suppliedCheckpoint: false, originalPolicy: { kind: 'bundled_v1', assetId: 'import-original', sha256: attachment.sha256 },
    visible: { sections: ['section-engagement', 'section-technical', 'section-readiness'], commands: ['edit', 'testMappings', 'v1Projection'], capabilityIntentions: false },
    allowedEdits: ['update_record', 'retire_record', 'disposition_import_findings'], privateValues: [], startDocument: document, anchors: [],
    tasks: [task('repair', 'artifact', [{ id: 'repaired', kind: 'import_repaired_and_dispositioned', args: { attachmentId: attachment.id } }, { id: 'roundtrip', kind: 'projection_state', args: { state: 'roundtrip_changed' } }])],
  };
}
