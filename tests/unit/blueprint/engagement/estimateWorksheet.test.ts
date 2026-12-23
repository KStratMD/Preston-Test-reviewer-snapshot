import { buildEstimate, carryEstimate, compareEstimates, EstimateError, parseEstimate, renderEstimate, serializeEstimate, unitRange, type EstimateInput } from '../../../../src/blueprint/engagement/estimateWorksheet';
import { generatePackage } from '../../../../src/blueprint/engagement/packages/generate';
import type { EngagementDocument } from '../../../../src/blueprint/engagement/document';
import { hex, syntheticEngagement, T0 } from './fixtures';
import { freeze } from './freeze';

const MAP = 'map_' + hex(1); const AC = 'ac_' + hex(1); const DEL = 'del_' + hex(1); const REQ = 'req_' + hex(1);
let next = 900;
function frozen(change: (doc: EngagementDocument) => void = () => undefined) {
  const doc = syntheticEngagement(); change(doc);
  const id = next++;
  return freeze(doc, { newId: p => `${p}_${hex(id)}`, now: () => T0 });
}
const full = (key: string, over: Partial<EstimateInput> = {}): EstimateInput => ({ key, quantity: 3, lowMinutes: 30, highMinutes: 45, rationale: 'Same as the last one', reviewerRef: 'manager-1', ...over });
const code = (run: () => unknown): string | undefined => { try { run(); return undefined; } catch (error) { return error instanceof EstimateError ? error.code : String(error); } };

describe('unitRange', () => {
  it('multiplies a count by a range of whole minutes', () => {
    expect(unitRange(3, 30, 45)).toEqual([90, 135]);
    expect(unitRange(0, 30, 45)).toEqual([0, 0]);
  });
  it.each([
    [3, 45, 30, 'range_reversed'], [3, 30.5, 45, 'minutes_not_whole'], [3, 30, 45.5, 'minutes_not_whole'], [-1, 30, 45, 'count_invalid'], [1.5, 30, 45, 'count_invalid'],
    [3, -5, 45, 'minutes_not_whole'], [Number.NaN, 30, 45, 'count_invalid'], [3, 30, Number.POSITIVE_INFINITY, 'minutes_not_whole'], [Number.MAX_SAFE_INTEGER, 2, 3, 'total_unsafe'],
  ])('refuses %d × %d–%d', (count, low, high, expected) => expect(code(() => unitRange(count, low, high))).toBe(expected));
});

it('lists one work unit per scope record and category, in a stable order, without any numbers of its own', () => {
  const { baseline } = frozen(d => { d.delivery.handoffRole = 'support_lead'; d.delivery.supportRole = 'support_lead'; d.delivery.milestones.push({ id: 'ms_' + hex(1), status: 'active', shareable: false, title: 'Go-live' }); });
  const sheet = buildEstimate(baseline, []);
  expect(sheet.rows.map(row => row.key)).toEqual([
    `discovery:contradiction:contra_${hex(1)}`, `discovery:unknown:unk_${hex(1)}`, `configuration:deliverable:${DEL}`, `mapping:mapping:${MAP}`, `exception_handling:mapping:${MAP}`,
    `testing:acceptance_criterion:${AC}`, `testing:mapping:${MAP}`, `reconciliation:acceptance_criterion:${AC}`, `cutover:milestone:ms_${hex(1)}`, `training:engagement:eng_${hex(1)}`, `support:engagement:eng_${hex(1)}`,
  ]);
  expect(sheet.rows.every(row => row.status === 'needs_estimate' && row.total === undefined)).toBe(true);
  expect(sheet.subtotal).toEqual({ low: 0, high: 0, complete: false, needsEstimate: 11, needsReview: 0 });
  expect(sheet).toMatchObject({ version: 1, baselineId: baseline.id, baselineDigest: baseline.digest, baselineRef: baseline.externalRef });
});

it('gives the same rows when records are stored in another order', () => {
  const add = (d: EngagementDocument, ids: number[]) => { for (const id of ids) d.delivery.milestones.push({ id: 'ms_' + hex(id), status: 'active', shareable: false, title: `M${id}` }); };
  const keys = (ids: number[]) => buildEstimate(frozen(d => add(d, ids)).baseline, []).rows.map(row => row.key);
  expect(keys([5, 3, 4])).toEqual(keys([3, 4, 5]));
});

it('counts a shared mapping once and names every record that relies on it', () => {
  const { baseline } = frozen(d => {
    d.scope.requirements.push({ id: 'req_' + hex(2), status: 'active', shareable: false, statement: 'Second', kind: 'integration', sourceResponseIds: [] });
    d.links.push({ id: 'link_' + hex(9), kind: 'tested_by', from: { type: 'requirement', id: 'req_' + hex(2) }, to: { type: 'mapping', id: MAP } });
    d.links.push({ id: 'link_' + hex(10), kind: 'tested_by', from: { type: 'acceptance_criterion', id: AC }, to: { type: 'mapping', id: MAP } });
  });
  const rows = buildEstimate(baseline, []).rows.filter(row => row.category === 'mapping');
  expect(rows).toHaveLength(1);
  expect(rows[0].references).toEqual([{ type: 'acceptance_criterion', id: AC }, { type: 'requirement', id: REQ }, { type: 'requirement', id: 'req_' + hex(2) }]);
});

it('has no technical rows for a business-only engagement and says why optional rows are missing', () => {
  const { baseline } = frozen(d => { d.context.profile = 'business_only'; });
  const sheet = buildEstimate(baseline, []);
  expect(sheet.rows.filter(row => row.ref.type === 'mapping')).toEqual([]);
  expect(sheet.notDerived.join(' ')).toMatch(/handoff role.*support role/i);
});

describe('an unknown with an assumption', () => {
  const asm = { id: 'asm_' + hex(1), status: 'active' as const, statement: 'One cent', ownerRole: 'finance_lead', condition: 'Until tie-out', reviewable: true };
  const listed = (over: Partial<typeof asm>, blocks: ('business_review' | 'technical_handoff')[]) => buildEstimate(frozen(d => {
    d.scope.assumptions = [{ ...asm, ...over }];
    d.scope.unknowns[0] = { ...d.scope.unknowns[0], blocks, resolution: { kind: 'assumption', assumptionId: asm.id } };
  }).baseline, []).rows.some(row => row.key === `discovery:unknown:unk_${hex(1)}`);
  it('needs no discovery work once the assumption is complete', () => {
    expect(listed({}, ['business_review'])).toBe(false);
  });
  it.each([['statement', { statement: ' ' }], ['owner', { ownerRole: ' ' }], ['condition', { condition: '' }], ['review mark', { reviewable: false }]])('keeps the discovery work while the assumption has no %s', (_label, over) => {
    expect(listed(over, ['business_review'])).toBe(true);
  });
  it('keeps the discovery work for a critical technical unknown, which only a decision settles', () => {
    expect(listed({}, ['technical_handoff'])).toBe(true);
  });
});

it('leaves out retired records and resolved questions', () => {
  const { baseline } = frozen(d => {
    d.delivery.deliverables.push({ id: 'del_' + hex(2), status: 'retired', shareable: false, title: 'Old', responsibleRole: 'x' });
    d.decisions.push({ id: 'dec_' + hex(1), status: 'active', shareable: false, statement: 'Two cents', rationale: 'Finance', responsibleRole: 'finance_lead', decidedAt: T0 });
    d.scope.unknowns[0].resolution = { kind: 'decision', decisionId: 'dec_' + hex(1) };
  });
  const keys = buildEstimate(baseline, []).rows.map(row => row.key).join(' ');
  expect(keys).not.toContain('del_' + hex(2)); expect(keys).not.toContain('unk_');
});

it('adds up only the rows with numbers and stays incomplete until every row is estimated and reviewed', () => {
  const { baseline } = frozen();
  const keys = buildEstimate(baseline, []).rows.map(row => row.key);
  const partly = buildEstimate(baseline, [full(keys[0]), { key: keys[1], quantity: 2 }]);
  expect(partly.rows[0]).toMatchObject({ status: 'estimated', total: [90, 135] });
  expect(partly.rows[1]).toMatchObject({ status: 'needs_estimate', quantity: 2 });
  expect(partly.subtotal).toMatchObject({ low: 90, high: 135, complete: false });
  const unreviewed = buildEstimate(baseline, keys.map((key, i) => full(key, i ? {} : { reviewerRef: ' ' })));
  expect(unreviewed.rows[0].status).toBe('needs_review');
  expect(unreviewed.subtotal).toMatchObject({ complete: false, needsEstimate: 0, needsReview: 1 });
  expect(buildEstimate(baseline, keys.map(key => full(key))).subtotal).toEqual({ low: 90 * keys.length, high: 135 * keys.length, complete: true, needsEstimate: 0, needsReview: 0 });
});

it('names the row when an input is wrong, and refuses unknown or repeated rows', () => {
  const { baseline } = frozen(); const [key, other] = buildEstimate(baseline, []).rows.map(row => row.key);
  for (const [input, expected] of [[full(key, { highMinutes: 10 }), 'range_reversed'], [full(key, { quantity: -1 }), 'count_invalid'], [{ key, quantity: -1 }, 'count_invalid'], [{ key, lowMinutes: 90, highMinutes: 30 }, 'range_reversed'], [{ key, lowMinutes: 0.5 }, 'minutes_not_whole']] as const) {
    expect(code(() => buildEstimate(baseline, [input]))).toBe(expected);
    try { buildEstimate(baseline, [input]); } catch (error) { expect((error as EstimateError).key).toBe(key); }
  }
  expect(code(() => buildEstimate(baseline, [full('mapping:mapping:map_ffffffff')]))).toBe('row_unknown');
  expect(code(() => buildEstimate(baseline, [full(other), full(other)]))).toBe('row_repeated');
  const huge = Math.floor(Number.MAX_SAFE_INTEGER / 2);
  expect(code(() => buildEstimate(baseline, [full(key, { quantity: 1, lowMinutes: 1, highMinutes: huge }), full(other, { quantity: 2, lowMinutes: 1, highMinutes: huge })]))).toBe('total_unsafe');
});

it('refuses a baseline whose content no longer matches its digest', () => {
  const broken = structuredClone(frozen().baseline); (broken.coveredContent as { context: { title: string } }).context.title = 'Edited';
  expect(code(() => buildEstimate(broken, []))).toBe('baseline_invalid');
});

it('lists requirements that no row covers', () => {
  const { baseline } = frozen(d => { d.scope.requirements.push({ id: 'req_' + hex(5), status: 'active', shareable: false, statement: 'Nobody covers this', kind: 'business', sourceResponseIds: [] }); });
  expect(buildEstimate(baseline, []).unestimated).toEqual([expect.objectContaining({ ref: { type: 'requirement', id: 'req_' + hex(5) }, label: 'Nobody covers this' })]);
});

it('reads its own file back and refuses an edited one', () => {
  const { baseline } = frozen(); const key = buildEstimate(baseline, []).rows[0].key;
  const text = serializeEstimate(buildEstimate(baseline, [full(key)]));
  expect(parseEstimate(text)?.rows[0]).toMatchObject({ key, total: [90, 135] });
  for (const broken of ['', '{}', text.replace('135', '136'), text.replace('"version":1', '"version":2'), text.replace('"version": 1', '"version": 2')]) if (broken !== text) expect(parseEstimate(broken)).toBeNull();
});

it('carries numbers to a later baseline but asks for a new review, and reports what changed', () => {
  const first = frozen(); const key = buildEstimate(first.baseline, []).rows[0].key;
  const before = buildEstimate(first.baseline, [full(key), full(`configuration:deliverable:${DEL}`)]);
  expect(carryEstimate(before, first.baseline)).toContainEqual(full(key));
  const later = frozen(d => { d.delivery.deliverables[0].status = 'retired'; delete d.delivery.acceptanceCriteria[0].deliverableId; d.links = d.links.filter(link => link.to.id !== DEL); d.scope.inclusions[0].disposition = { kind: 'unresolved', ownerRole: 'a', condition: 'b' }; d.delivery.milestones.push({ id: 'ms_' + hex(1), status: 'active', shareable: false, title: 'Go-live' }); });
  const carried = carryEstimate(before, later.baseline);
  expect(carried).toEqual([expect.objectContaining({ key, quantity: 3, reviewerRef: '' })]);
  const after = buildEstimate(later.baseline, carried.map(row => ({ ...row, highMinutes: 60 })));
  expect(after.rows.find(row => row.key === key)?.status).toBe('needs_review');
  expect(compareEstimates(before, after)).toEqual({ added: [`cutover:milestone:ms_${hex(1)}`], removed: [`configuration:deliverable:${DEL}`], changed: [key] });
});

it('refuses to carry numbers between engagements', () => {
  const before = buildEstimate(frozen().baseline, []);
  expect(code(() => carryEstimate(before, frozen(d => { d.engagementId = 'eng_' + hex(77); }).baseline))).toBe('other_engagement');
});

it('prints a private page with effort, risks and room for decisions, and no money', () => {
  const { baseline } = frozen(d => {
    d.delivery.estimateBasis = 'Based on two earlier projects';
    d.delivery.commercialInputs = { disposition: 'provided', price: 'PRICE-SENTINEL', basis: 'BASIS-SENTINEL', internalNotes: 'MARGIN-SENTINEL' };
    d.scope.assumptions.push({ id: 'as_' + hex(1), status: 'active', statement: 'One legal entity <b>', ownerRole: 'a', condition: 'b', reviewable: true });
    d.scope.dependencies.push({ id: 'dep_' + hex(1), status: 'active', statement: 'Sandbox access' });
  });
  const { html, text } = renderEstimate(buildEstimate(baseline, [full(`configuration:deliverable:${DEL}`)]));
  for (const output of [html, text]) {
    for (const wanted of ['Private', baseline.externalRef, 'Needs estimate', 'Incomplete', 'Based on two earlier projects', 'Sandbox access', 'Protected customer data approval needed', 'Partner decisions', '1 h 30 min to 2 h 15 min']) expect(output).toContain(wanted);
    expect(output).not.toMatch(/SENTINEL|[$€£]/);
  }
  expect(html).toContain('One legal entity &lt;b&gt;'); expect(html).not.toMatch(/<script|<a |<b>/);
});

it('never changes the package a client receives', () => {
  const { document, baseline } = frozen(); const make = () => generatePackage(document, baseline.id, 'external_review', { generatedAt: T0, packageId: 'pkg_0000abcd' });
  const before = make(); const key = buildEstimate(baseline, []).rows[0].key;
  buildEstimate(baseline, [full(key, { rationale: 'ESTIMATE-SENTINEL' })]);
  const after = make();
  expect(after).toEqual(before); expect(Object.keys(after.artifacts)).toHaveLength(5); expect(JSON.stringify(after)).not.toContain('ESTIMATE-SENTINEL');
});

it('is not complete while included work has no deliverable behind its link', () => {
  const { baseline } = frozen(d => { d.links = d.links.filter(link => link.kind !== 'delivers'); });
  const sheet = buildEstimate(baseline, buildEstimate(baseline, []).rows.map(row => full(row.key)));
  expect(sheet.unestimated.map(item => item.ref.id)).toContain('inc_' + hex(1));
  expect(sheet.subtotal.complete).toBe(false);
});
