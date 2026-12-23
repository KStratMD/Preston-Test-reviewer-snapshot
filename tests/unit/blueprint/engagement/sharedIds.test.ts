import { parseCsv } from '../../../../src/blueprint/engagement/deliveryCsv';
import { buildDeliveryPack } from '../../../../src/blueprint/engagement/deliveryPack';
import type { EngagementDocument } from '../../../../src/blueprint/engagement/document';
import { buildEstimate } from '../../../../src/blueprint/engagement/estimateWorksheet';
import { audienceProjectionDigest, projectBaseline } from '../../../../src/blueprint/engagement/packages/projection';
import type { Readiness } from '../../../../src/blueprint/engagement/readiness';
import { hex, syntheticEngagement, T0 } from './fixtures';
import { freeze } from './freeze';

/** IDs are unique only within a record type, so a file made elsewhere may use one ID for a requirement, a deliverable and a mapping. */
const sameId = (text: string): string => text.replace(/\b(?:req|out|inc|exc|risk|unk|del|ac|map|ms|fu|contra)_([a-f0-9]{8})\b/g, 'rec_$1');

function engagement(): EngagementDocument {
  const doc = syntheticEngagement();
  const requirement = doc.scope.requirements[0]; const deliverable = doc.delivery.deliverables[0]; const criterion = doc.delivery.acceptanceCriteria[0]; const mapping = doc.technical.mappings[0];
  criterion.tolerance.value = '2 cents';
  doc.scope.requirements.push({ ...requirement, id: 'req_' + hex(2), externalAlias: 'x-0000000000a2', statement: 'Refunds reach the ERP' }, { ...requirement, id: 'req_' + hex(3), externalAlias: 'x-0000000000a3', statement: 'Nothing covers this' });
  doc.delivery.deliverables.push({ ...deliverable, id: 'del_' + hex(2), externalAlias: 'x-0000000000d2', shareable: false, title: 'Private runbook', responsibleRole: 'support_lead' }, { ...deliverable, id: 'del_' + hex(3), externalAlias: 'x-0000000000d3', title: 'Cutover plan', responsibleRole: 'cutover_lead' });
  doc.delivery.acceptanceCriteria.push({ ...criterion, id: 'ac_' + hex(2), externalAlias: 'x-0000000000c2', statement: 'The plan was rehearsed', deliverableId: 'del_' + hex(3) });
  doc.technical.mappings.push({ ...structuredClone(mapping), id: 'map_' + hex(2) });
  doc.scope.inclusions.push({ ...doc.scope.inclusions[0], id: 'inc_' + hex(3), externalAlias: 'x-00000000ff13', statement: 'Work without a deliverable' });
  doc.scope.unknowns.push({ ...doc.scope.unknowns[0], id: 'unk_' + hex(2), statement: 'Who runs the cutover?' });
  doc.links.push(
    { id: 'link_' + hex(11), kind: 'satisfied_by', from: { type: 'requirement', id: 'req_' + hex(2) }, to: { type: 'deliverable', id: 'del_' + hex(2) } },
    { id: 'link_' + hex(12), kind: 'tested_by', from: { type: 'acceptance_criterion', id: 'ac_' + hex(2) }, to: { type: 'mapping', id: 'map_' + hex(1) } },
    { id: 'link_' + hex(13), kind: 'blocks', from: { type: 'unknown', id: 'unk_' + hex(2) }, to: { type: 'deliverable', id: 'del_' + hex(3) } },
    // With shared IDs, this makes a criterion's link look like one from the uncovered requirement.
    { id: 'link_' + hex(14), kind: 'accepts', from: { type: 'acceptance_criterion', id: 'ac_' + hex(2) }, to: { type: 'deliverable', id: 'del_' + hex(3) } },
  );
  const { deliverableId: _none, ...loose } = criterion;
  doc.delivery.acceptanceCriteria.push({ ...loose, id: 'ac_' + hex(3), externalAlias: 'x-0000000000c3', statement: 'Orders tie out' });
  doc.links.push({ id: 'link_' + hex(15), kind: 'tested_by', from: { type: 'acceptance_criterion', id: 'ac_' + hex(3) }, to: { type: 'mapping', id: 'map_' + hex(2) } });
  return doc;
}

const stage = { status: 'met' as const, findings: [], limit: '' };
const met: Readiness = { profile: 'integration_design', stages: { draft_preservable: stage, business_review_ready: stage, scope_acceptance_recorded: stage, technical_handoff_ready: stage, platform_preparation: { ...stage, status: 'unavailable' } } };

/** Everything the files say, without the keys and digests that are made from the IDs. */
function said(doc: EngagementDocument) {
  const { baseline } = freeze(doc, { newId: p => `${p}_${hex(800)}`, now: () => T0 });
  const pack = buildDeliveryPack(baseline, { state: 'current_external', reasons: [], issued: { baselineId: baseline.id, projectionDigest: audienceProjectionDigest(projectBaseline(baseline, 'external_review')), packageId: 'pkg_0000abcd' } }, met);
  const sheet = buildEstimate(baseline, []);
  const sorted = (rows: string[]) => rows.map(sameId).sort();
  return {
    status: pack.status,
    ...Object.fromEntries((['work-items.csv', 'configuration.csv', 'uat.csv'] as const).map(name => [name, sorted(parseCsv(pack.files[name]).slice(1).map(cells => JSON.stringify(cells.slice(2))))])),
    review: sorted(pack.review.map(item => JSON.stringify(item))),
    walkthrough: sorted(pack.files['walkthrough.md'].replace(/&#95;/g, '_').replace(baseline.externalRef, 'this baseline').split('\n')),
    estimate: sorted(sheet.rows.map(row => JSON.stringify([row.category, row.ref, row.label, row.references]))),
    unestimated: sorted(sheet.unestimated.map(item => JSON.stringify(item))),
  };
}

it('says the same thing when records of different types share an ID', () => {
  const doc = engagement();
  const shared = JSON.parse(sameId(JSON.stringify(doc))) as EngagementDocument;
  expect(shared.scope.requirements[0].id).toBe(shared.technical.mappings[0].id);
  const expected = said(doc);
  expect(expected.status).toBe('formal');
  expect(expected.unestimated.join(' ')).toMatch(/Nothing covers this.*Work without a deliverable|Work without a deliverable.*Nothing covers this/);
  expect(said(shared)).toEqual(expected);
});
