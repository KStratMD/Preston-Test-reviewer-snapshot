import { CsvCellError, parseCsv, toCsv } from '../../../../src/blueprint/engagement/deliveryCsv';
import { buildDeliveryPack, itemKey, PACK_FILES, type DeliveryPack } from '../../../../src/blueprint/engagement/deliveryPack';
import type { DeliveryAssessment } from '../../../../src/blueprint/engagement/deliveryAssessment';
import type { BaselineRecord, EngagementDocument } from '../../../../src/blueprint/engagement/document';
import { audienceProjectionDigest, projectBaseline } from '../../../../src/blueprint/engagement/packages/projection';
import { deriveReadiness, mappingDesignDigest, type Readiness, type TechnicalCheckResult } from '../../../../src/blueprint/engagement/readiness';
import { hex, syntheticEngagement, T0 } from './fixtures';
import { freeze } from './freeze';

const MAP = 'map_' + hex(1); const AC = 'ac_' + hex(1); const DEL = 'del_' + hex(1);
let next = 700;
function frozen(change: (doc: EngagementDocument) => void = () => undefined) {
  const doc = syntheticEngagement(); doc.delivery.acceptanceCriteria[0].tolerance.value = '2 cents'; change(doc);
  const id = next++;
  return freeze(doc, { newId: p => `${p}_${hex(id)}`, now: () => T0 });
}
const met = (profile: Readiness['profile'] = 'integration_design'): Readiness => {
  const stage = { status: 'met' as const, findings: [], limit: '' };
  return { profile, stages: { draft_preservable: stage, business_review_ready: stage, scope_acceptance_recorded: stage, technical_handoff_ready: stage, platform_preparation: { ...stage, status: 'unavailable' } } };
};
const issuedFor = (baseline: BaselineRecord) => ({ baselineId: baseline.id, projectionDigest: audienceProjectionDigest(projectBaseline(baseline, 'external_review')), packageId: 'pkg_0000abcd' });
const current = (baseline: BaselineRecord, over: Partial<DeliveryAssessment> = {}): DeliveryAssessment => ({ state: 'current_external', reasons: [], issued: issuedFor(baseline), ...over });
const passed = (baseline: BaselineRecord): Record<string, TechnicalCheckResult> => Object.fromEntries((baseline.coveredContent as EngagementDocument).technical.mappings.map(row => [row.id, { ok: true, issues: [], goldenPassed: 1, goldenTotal: 1, coveredDesignDigest: mappingDesignDigest(row) }]));
type CsvName = 'work-items.csv' | 'configuration.csv' | 'uat.csv';
const rows = (pack: DeliveryPack, name: CsvName): Record<string, string>[] => {
  const [head, ...lines] = parseCsv(pack.files[name]);
  return lines.map(line => Object.fromEntries(head.map((title, i) => [title, line[i]])));
};
const allKeys = (pack: DeliveryPack) => (['work-items.csv', 'uat.csv', 'configuration.csv'] as const).flatMap(name => rows(pack, name).map(row => row.item_key));

describe('CSV cells', () => {
  it('reads back exactly what was written', () => {
    const cells = [['a', 'b'], ['Zürich 東京 🙂', 'comma, "quote"'], ['two\nlines', '00042'], ['', '-12.50'], ['a = b', 'it is +1']];
    expect(parseCsv(toCsv('x.csv', cells[0], cells.slice(1)))).toEqual(cells);
  });

  const zeroWidth = String.fromCharCode(0x200b); const fullWidthEquals = String.fromCharCode(0xff1d);
  const nul = String.fromCharCode(0); const halfPair = String.fromCharCode(0xd800);
  it.each(['=1+1', '+SUM(A1)', '-cmd', '@A1', ' =1', '\t=1', `${zeroWidth}=1`, `${fullWidthEquals}1`, `a${nul}b`, 'x'.repeat(32768), `bad ${halfPair}`])('refuses unsafe cell %# and says where it is', value => {
    let caught: unknown;
    try { toCsv('uat.csv', ['key', 'title'], [['k', 'fine'], ['k2', value]]); } catch (error) { caught = error; }
    expect(caught).toBeInstanceOf(CsvCellError);
    expect(caught).toMatchObject({ file: 'uat.csv', row: 3, column: 'title' });
  });
});

it('is ready for handoff only with the current client response and readiness', () => {
  const { baseline } = frozen();
  expect(buildDeliveryPack(baseline, current(baseline), met())).toMatchObject({ status: 'formal', blockers: [] });
});

it.each<[string, (b: BaselineRecord) => DeliveryAssessment, Readiness]>([
  ['a conditional response', b => current(b, { state: 'response_recorded', reasons: ['conditions_open'] }), met()],
  ['a missing ZIP', b => current(b, { state: 'manifest_only', reasons: ['zip_missing'], issued: undefined }), met()],
  ['a later internal acceptance', b => current(b, { state: 'response_recorded', reasons: ['later_response_recorded'] }), met()],
  ['a package from another baseline', b => current(b, { issued: { ...issuedFor(b), baselineId: 'bl_ffffffff' } }), met()],
  ['another External projection', b => current(b, { issued: { ...issuedFor(b), projectionDigest: 'f'.repeat(64) } }), met()],
  ['no package named', () => ({ state: 'current_external', reasons: [] }), met()],
  ['another profile', b => current(b), met('business_only')],
])('stays a draft with %s', (_label, assessment, readiness) => {
  const { baseline } = frozen();
  const pack = buildDeliveryPack(baseline, assessment(baseline), readiness);
  expect(pack.status).toBe('draft');
  expect(pack.blockers.length).toBeGreaterThan(0);
  for (const row of rows(pack, 'work-items.csv')) expect(row.pack_status).toBe('Internal draft');
});

it('names missing and stale mapping tests from readiness', () => {
  const { document, baseline } = frozen();
  const pack = buildDeliveryPack(baseline, current(baseline), deriveReadiness(document, { baselineId: baseline.id }));
  expect(pack.status).toBe('draft');
  expect(pack.blockers.join(' ')).toContain(`Mapping ${MAP} has no synthetic test result`);
  expect(rows(pack, 'uat.csv').find(row => row.record_id === MAP)?.test_evidence).toMatch(/no synthetic test result/);
  const stale = deriveReadiness(document, { baselineId: baseline.id, technicalChecks: { [MAP]: { ok: true, issues: [], goldenPassed: 1, goldenTotal: 1, coveredDesignDigest: '0'.repeat(64) } } });
  expect(buildDeliveryPack(baseline, current(baseline), stale).blockers.join(' ')).toContain('changed since its last synthetic test');
});

it('keeps item keys when records move or change, and gives each change a new revision', () => {
  const pack = (ids: number[], title = 'M') => {
    const { baseline } = frozen(d => { for (const id of ids) d.delivery.milestones.push({ id: 'ms_' + hex(id), status: 'active', shareable: false, title: `${title}${id}` }); });
    return buildDeliveryPack(baseline, current(baseline), met());
  };
  const first = pack([1, 2, 3]);
  expect(allKeys(pack([3, 1, 2]))).toEqual(allKeys(first));
  expect(new Set(allKeys(first)).size).toBe(allKeys(first).length);
  const renamed = pack([1, 2, 3], 'N');
  expect(allKeys(renamed)).toEqual(allKeys(first));
  const revisions = (p: DeliveryPack) => rows(p, 'work-items.csv').map(row => row.revision);
  expect(revisions(renamed)).not.toEqual(revisions(first));
  const { baseline } = frozen();
  expect(buildDeliveryPack(baseline, current(baseline), met())).toEqual(buildDeliveryPack(baseline, current(baseline), met()));
  expect(itemKey('e', 'mapping', 'a', 'testing', 'x')).not.toBe(itemKey('e', 'mapping', 'a', 'testing', 'y'));
});

it('keeps a field or test key when the field mappings are reordered', () => {
  const extra = { sourceField: 'email', targetField: 'email', transformationType: 'direct' as const, isRequired: true };
  const keys = (flip: boolean) => {
    const { baseline } = frozen(d => { const m = d.technical.mappings[0]; m.fieldMappings = flip ? [extra, ...m.fieldMappings] : [...m.fieldMappings, extra]; });
    return allKeys(buildDeliveryPack(baseline, current(baseline), met())).sort();
  };
  expect(keys(true)).toEqual(keys(false));
});

it('follows a requirement to its deliverable, criterion, owner and recorded expected result', () => {
  const { baseline } = frozen();
  const uat = rows(buildDeliveryPack(baseline, current(baseline), met()), 'uat.csv');
  expect(uat.find(row => row.record_id === AC)).toMatchObject({
    requirement: expect.stringContaining('Paid orders create ERP sales orders'), deliverable: expect.stringContaining('Order-to-sales-order'),
    owner: 'integration_architect', expected_result: 'Golden cases pass for paid orders. Tolerance: 2 cents', status: 'Ready to test',
  });
  const golden = uat.find(row => row.record_id === MAP && row.test_key.startsWith('golden:')) ?? {};
  expect(JSON.parse(golden.expected_result)).toEqual({ fields: { externalId: '#1001' } });
  expect(JSON.parse(golden.input)).toEqual({ fields: { name: '#1001' }, metadata: {} });
});

it('never fills in an expected result that nobody stated', () => {
  const { baseline } = frozen(d => {
    d.delivery.acceptanceCriteria[0].tolerance = { required: true };
    d.delivery.acceptanceCriteria.push({ id: 'ac_' + hex(2), status: 'active', shareable: false, statement: 'PRIVATE-CRITERION', deliverableId: DEL, tolerance: { required: false } });
  });
  const uat = rows(buildDeliveryPack(baseline, current(baseline), met()), 'uat.csv');
  const blank = uat.filter(row => row.record_id === AC || row.record_id === 'ac_' + hex(2) || row.test_key.startsWith('suggested:'));
  expect(blank.length).toBeGreaterThanOrEqual(4);
  for (const row of blank) { expect(row.expected_result).toBe(''); expect(row.status).toMatch(/^(Blocked|Suggested)/); }
});

it('lists uncovered and private scope for review instead of passing it off as approved', () => {
  const { baseline } = frozen(d => { d.scope.requirements.push({ id: 'req_' + hex(8), status: 'active', shareable: false, statement: 'Private wish', kind: 'business', sourceResponseIds: [] }); });
  const pack = buildDeliveryPack(baseline, current(baseline), met());
  const about = pack.review.filter(item => item.ref.id === 'req_' + hex(8)).map(item => item.reason).join(' ');
  expect(about).toMatch(/covers/); expect(about).toMatch(/not shared with the client/);
  expect(pack.files['walkthrough.md']).toContain('Private wish');
});

it('needs no mapping work in a business-only engagement', () => {
  const { baseline } = frozen(d => {
    d.context.profile = 'business_only'; d.technical.notApplicable = [{ section: 'integration_design', reason: 'Process change only' }]; d.technical.mappings[0].selectedForDelivery = false;
  });
  const pack = buildDeliveryPack(baseline, current(baseline), met('business_only'));
  expect(pack.status).toBe('formal');
  expect(rows(pack, 'configuration.csv')).toEqual([]);
  expect(rows(pack, 'uat.csv').every(row => row.record_type === 'acceptance_criterion')).toBe(true);
  expect(pack.files['walkthrough.md']).toContain('Process change only');
});

it('shows recorded settings and says which are missing, per system', () => {
  const { baseline } = frozen(d => { delete d.technical.systems[1].authModel; });
  const pack = buildDeliveryPack(baseline, current(baseline), met());
  const config = rows(pack, 'configuration.csv');
  expect(config.find(row => row.record_id === 'sys_' + hex(2) && row.setting === 'Sign-in method')).toMatchObject({ value: '', status: 'Missing' });
  expect(config.find(row => row.record_id === 'obj_' + hex(2) && row.setting === 'Key fields')).toMatchObject({ value: '', status: 'Missing' });
  expect(config.find(row => row.record_id === MAP && row.setting === 'Field: externalId')).toMatchObject({ status: 'Recorded, not checked against a live system' });
  for (const name of ['Storefront', 'ERP']) expect(pack.files['walkthrough.md']).toMatch(new RegExp(`^## ${name} `, 'm'));
});

it('exports an OData-style key without opening a formula', () => {
  const { baseline } = frozen(d => { d.technical.objects[1].keyFields = ['@odata.id']; });
  expect(() => buildDeliveryPack(baseline, current(baseline), met())).not.toThrow();
});

it('describes the files and how to import them twice without making duplicates', () => {
  const { baseline } = frozen();
  const pack = buildDeliveryPack(baseline, current(baseline), met());
  expect(Object.keys(pack.files).sort()).toEqual([...PACK_FILES].sort());
  const manifest = JSON.parse(pack.files['delivery-manifest.private.json']);
  expect(manifest).toMatchObject({ kind: 'squire-delivery-pack', version: 1, status: 'formal', baselineRef: baseline.externalRef, baselineDigest: baseline.digest, importRule: expect.stringContaining('item_key') });
  expect(manifest.files).toHaveLength(4);
  expect(pack.files['walkthrough.md']).toContain('not an instruction to change any system');
});

it('refuses a damaged baseline', () => {
  const broken = structuredClone(frozen().baseline);
  (broken.coveredContent as { context: { title: string } }).context.title = 'Edited';
  expect(() => buildDeliveryPack(broken, { state: 'unverified', reasons: [] }, met())).toThrow('baseline_invalid');
});

// Findings of the Phase C review.
const goldenRow = (pack: DeliveryPack) => rows(pack, 'uat.csv').find(row => row.record_id === MAP && row.test_key.startsWith('golden:')) ?? {};
it('claims a passed test only for the mapping in this baseline', () => {
  const { baseline } = frozen(); const older = frozen(d => { d.technical.mappings[0].goldenCases[0].expected = { fields: { externalId: 'WRONG' } }; }).baseline;
  expect(goldenRow(buildDeliveryPack(baseline, current(baseline), met(), passed(baseline)))).toMatchObject({ test_evidence: expect.stringMatching(/^Workbench test passed for this version/), status: 'Ready to test' });
  for (const pack of [buildDeliveryPack(older, current(older), met(), passed(baseline)), buildDeliveryPack(older, current(older), met())]) {
    expect(goldenRow(pack).test_evidence).toMatch(/^Not tested for this baseline/); expect(goldenRow(pack).status).toMatch(/^Blocked/);
  }
  const failed = { [MAP]: { ...passed(baseline)[MAP], ok: false } };
  expect(goldenRow(buildDeliveryPack(baseline, current(baseline), met(), failed)).test_evidence).toMatch(/^Not tested for this baseline/);
});

it('exports wording that starts like a formula, with a label in front', () => {
  const { baseline } = frozen(d => {
    d.delivery.acceptanceCriteria[0].statement = '- Orders post daily'; d.delivery.deliverables[0].title = '@Finance signs off'; d.technical.systems[0].vendor = '+Commerce';
  });
  const pack = buildDeliveryPack(baseline, current(baseline), met(), passed(baseline));
  expect(pack.status).toBe('formal');
  expect(rows(pack, 'uat.csv').find(row => row.record_id === AC)?.expected_result).toBe('Text: - Orders post daily. Tolerance: 2 cents');
  expect(rows(pack, 'work-items.csv').map(row => row.title)).toContain('Text: @Finance signs off');
  expect(pack.files['walkthrough.md']).toContain('"Text: "');
});

it.each<[string, (b: BaselineRecord) => DeliveryAssessment]>([
  ['no response', () => ({ state: 'unverified', reasons: ['issue_receipt_missing'] })],
  ['a rejection', b => current(b, { state: 'response_recorded', reasons: ['response_rejected'] })],
])('leaves the expected result blank and blocked with %s', (_label, assessment) => {
  const { baseline } = frozen();
  const pack = buildDeliveryPack(baseline, assessment(baseline), met(), passed(baseline));
  expect(rows(pack, 'uat.csv').find(row => row.record_id === AC)).toMatchObject({ expected_result: '', status: expect.stringMatching(/^Blocked: the client has not accepted/) });
  expect(goldenRow(pack).status).toMatch(/^Blocked: the client has not accepted/);
});

it('blocks a criterion without text', () => {
  const { baseline } = frozen(d => { d.delivery.acceptanceCriteria[0].statement = '  '; });
  expect(rows(buildDeliveryPack(baseline, current(baseline), met()), 'uat.csv').find(row => row.record_id === AC)).toMatchObject({ expected_result: '', status: expect.stringMatching(/^Blocked/) });
});

it('lists missing ownership, connection and object settings in the walkthrough', () => {
  const { baseline } = frozen(d => { delete d.technical.ownership[0].conflictPolicy; delete d.technical.transports[0].owner; d.technical.objects.push({ id: 'obj_' + hex(9), status: 'active', keyFields: [] }); });
  const text = buildDeliveryPack(baseline, current(baseline), met()).files['walkthrough.md'].replace(/&#95;/g, '_');
  for (const wanted of ['own_' + hex(1), 'tr_' + hex(1), 'obj_' + hex(9)]) expect(text).toContain(wanted);
  expect(text).not.toContain('No setting is missing');
});

it('exports field owners, rules and security needs, and does not call a retired system recorded', () => {
  const { baseline } = frozen(d => {
    d.technical.ownership[0].fieldOverrides = [{ field: 'email', owner: 'Storefront team' }];
    d.technical.rules.push({ id: 'rule_' + hex(1), status: 'active', description: 'Skip test orders' });
    d.technical.securityRequirements.push({ id: 'sec_' + hex(1), status: 'active', statement: 'Rotate the token' });
    d.technical.systems[1].status = 'retired';
  });
  const pack = buildDeliveryPack(baseline, current(baseline), met()); const config = rows(pack, 'configuration.csv');
  expect(config.find(row => row.record_id === 'own_' + hex(1) && row.setting === 'Owner of field: email')).toMatchObject({ value: 'Storefront team' });
  expect(config.find(row => row.record_id === 'tr_' + hex(1))).toMatchObject({ value: '', status: 'Missing' });
  expect(config.find(row => row.record_id === 'own_' + hex(1) && row.setting === 'Owner of the record')).toMatchObject({ value: '', status: 'Missing' });
  for (const wanted of ['Skip test orders', 'Rotate the token']) { expect(config.map(row => row.value)).toContain(wanted); expect(pack.files['walkthrough.md']).toContain(wanted); }
});

it('gives a row a new revision when the pack turns from draft to ready', () => {
  const { baseline } = frozen(); const revisions = (pack: DeliveryPack) => rows(pack, 'work-items.csv').map(row => row.revision);
  const ready = revisions(buildDeliveryPack(baseline, current(baseline), met()));
  for (const [i, revision] of revisions(buildDeliveryPack(baseline, { state: 'unverified', reasons: [] }, met())).entries()) expect(revision).not.toBe(ready[i]);
});

it('handles a large engagement quickly', () => {
  const { baseline } = frozen(d => {
    for (let i = 100; i < 400; i++) {
      d.scope.requirements.push({ id: 'req_' + hex(i), status: 'active', shareable: false, statement: `R${i}`, kind: 'business', sourceResponseIds: [] });
      d.delivery.deliverables.push({ id: 'del_' + hex(i), status: 'active', shareable: false, title: `D${i}`, responsibleRole: 'lead' });
      d.links.push({ id: 'link_' + hex(i), kind: 'satisfied_by', from: { type: 'requirement', id: 'req_' + hex(i) }, to: { type: 'deliverable', id: 'del_' + hex(i) } });
    }
  });
  const started = performance.now(); const pack = buildDeliveryPack(baseline, current(baseline), met());
  expect(rows(pack, 'work-items.csv').find(row => row.record_id === 'del_' + hex(250))?.requirement).toContain('R250');
  expect(performance.now() - started).toBeLessThan(1000);
});

// Findings of the final review.
it('marks work that the client never saw, in the rows and in the manifest', () => {
  const { baseline } = frozen(d => { d.delivery.deliverables.push({ ...d.delivery.deliverables[0], id: 'del_' + hex(80), externalAlias: 'x-0000000000f8', title: 'Private extra', shareable: false }); });
  const pack = buildDeliveryPack(baseline, current(baseline), met(), passed(baseline));
  expect(pack.status).toBe('formal');
  const work = rows(pack, 'work-items.csv');
  expect(work.filter(row => row.record_id === 'del_' + hex(80)).map(row => row.pack_status)).toEqual(expect.arrayContaining(['Not shared with the client']));
  expect(work.filter(row => row.record_id !== 'del_' + hex(80)).every(row => row.pack_status === 'Ready for handoff review')).toBe(true);
  expect(JSON.parse(pack.files['delivery-manifest.private.json']).needsReview).toBe(pack.review.length);
  expect(pack.review.length).toBeGreaterThan(0);
});
it('blocks a criterion while a mapping it relies on is not tested', () => {
  const { baseline } = frozen(d => { d.links.push({ id: 'link_' + hex(81), kind: 'tested_by', from: { type: 'acceptance_criterion', id: AC }, to: { type: 'mapping', id: MAP } }); });
  const criterion = (checks?: Record<string, TechnicalCheckResult>) => rows(buildDeliveryPack(baseline, current(baseline), met(), checks), 'uat.csv').find(row => row.record_id === AC);
  expect(criterion()).toMatchObject({ status: 'Blocked: a mapping it relies on has not passed its test' });
  expect(criterion(passed(baseline))).toMatchObject({ status: 'Ready to test' });
});

it('names the deliverable and owner of a mapping whose criterion reaches it only through a link', () => {
  const { baseline } = frozen(doc => {
    delete doc.delivery.acceptanceCriteria[0].deliverableId;
    doc.links = [
      { id: 'link_' + hex(21), kind: 'accepts', from: { type: 'acceptance_criterion', id: AC }, to: { type: 'deliverable', id: DEL } },
      { id: 'link_' + hex(22), kind: 'tested_by', from: { type: 'acceptance_criterion', id: AC }, to: { type: 'mapping', id: MAP } },
    ];
  });
  const mapped = rows(buildDeliveryPack(baseline, current(baseline), met()), 'uat.csv').filter(row => row.record_id === MAP);
  expect(mapped.length).toBeGreaterThan(0);
  for (const row of mapped) { expect(row.deliverable).toContain(DEL); expect(row.owner).toBe('integration_architect'); }
});
