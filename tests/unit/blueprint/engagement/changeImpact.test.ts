import { buildStructuredChangeReview, compareDelivery, ImpactError, renderImpact, revisedWorkCsv } from '../../../../src/blueprint/engagement/changeImpact';
import { parseCsv } from '../../../../src/blueprint/engagement/deliveryCsv';
import { buildDeliveryPack, itemKey } from '../../../../src/blueprint/engagement/deliveryPack';
import type { BaselineRecord, EngagementDocument } from '../../../../src/blueprint/engagement/document';
import { RESERVED_SOURCE_REF_PREFIXES } from '../../../../src/blueprint/engagement/authoring';
import { buildEstimate } from '../../../../src/blueprint/engagement/estimateWorksheet';
import { deriveReadiness } from '../../../../src/blueprint/engagement/readiness';
import { hex, syntheticEngagement, T0 } from './fixtures';
import { freeze } from './freeze';

const id = (prefix: string, n: number) => `${prefix}_${hex(n)}`;
const MAP = id('map', 1);
const cutoffCaseId = `acceptance_criterion:${id('ac', 10)}:criterion`;
const unrelatedCaseId = `acceptance_criterion:${id('ac', 11)}:criterion`;

/** Acme closes the order day at 23:00 UTC. A decision sets it, one requirement follows it, and one test proves it. Labels repeat on purpose. */
function acme(): EngagementDocument {
  const doc = syntheticEngagement();
  doc.context.customerRef = 'acme';
  doc.decisions.push({ id: id('dec', 10), status: 'active', shareable: true, externalAlias: 'x-0000000000e1', statement: 'Order day closes', rationale: 'Finance', responsibleRole: 'finance_lead', decidedAt: T0, selectedValue: '23:00 UTC' });
  for (const [n, alias] of [[10, 'a'], [11, 'b']] as const) {
    doc.scope.requirements.push({ id: id('req', n), status: 'active', shareable: true, externalAlias: `x-0000000000${alias}7`, statement: 'Post orders by day', kind: 'business', sourceResponseIds: [] });
    doc.delivery.deliverables.push({ id: id('del', n), status: 'active', shareable: true, externalAlias: `x-0000000000${alias}8`, title: 'Daily posting', responsibleRole: 'finance_lead' });
    doc.delivery.acceptanceCriteria.push({ id: id('ac', n), status: 'active', shareable: true, externalAlias: `x-0000000000${alias}9`, statement: 'Orders land on the right day', deliverableId: id('del', n), tolerance: { required: false } });
    doc.links.push({ id: id('link', n), kind: 'satisfied_by', from: { type: 'requirement', id: id('req', n) }, to: { type: 'deliverable', id: id('del', n) } });
  }
  doc.links.push({ id: id('link', 20), kind: 'decided_by', from: { type: 'requirement', id: id('req', 10) }, to: { type: 'decision', id: id('dec', 10) } });
  return doc;
}
let next = 800;
function pair(change: (doc: EngagementDocument) => void, start: (doc: EngagementDocument) => void = () => undefined) {
  const deps = () => { const n = next++; return { newId: (p: string) => `${p}_${hex(n)}`, now: () => T0 }; };
  const doc = acme(); start(doc);
  const before = freeze(doc, deps()); const edited = structuredClone(before.document) as EngagementDocument; change(edited);
  const after = freeze(edited, deps());
  return { before: before.baseline, after: after.baseline, document: after.document };
}
const compare = (change: (doc: EngagementDocument) => void, start?: (doc: EngagementDocument) => void) => { const p = pair(change, start); return compareDelivery(p.before, p.after); };
const errorOf = (run: () => unknown) => { try { run(); return undefined; } catch (error) { return error instanceof ImpactError ? error.code : String(error); } };

it('retests what follows a changed close time, and nothing else', () => {
  const impact = compare(d => { d.decisions[0].selectedValue = '22:00 UTC'; });
  expect(impact.changed).toEqual([`decision:${id('dec', 10)}`]);
  expect(impact.retest).toContain(cutoffCaseId);
  expect(impact.retest).not.toContain(unrelatedCaseId);
  expect(impact.estimates).toContain(`configuration:deliverable:${id('del', 10)}`);
  expect(impact.estimates).not.toContain(`configuration:deliverable:${id('del', 11)}`);
  expect(impact.externalScopeChanged).toBe(true);
  expect(impact.uncertain).toEqual([]);
});

it('follows a link that the change removed', () => {
  const impact = compare(d => { d.decisions[0].selectedValue = '22:00 UTC'; d.links = d.links.filter(link => link.kind !== 'decided_by'); });
  expect(impact.retest).toContain(cutoffCaseId);
  expect(impact.changedLinks.removed).toEqual([`requirement:${id('req', 10)} decided_by decision:${id('dec', 10)}`]);
});

it('treats a revoked decision as a change', () => {
  expect(compare(d => { d.decisions[0].revokedReason = 'Finance withdrew it'; }).retest).toContain(cutoffCaseId);
});

it('ends when records refer to each other in a circle', () => {
  const circle = (d: EngagementDocument) => {
    d.decisions.push({ ...d.decisions[0], id: id('dec', 12), externalAlias: 'x-0000000000e2', supersededById: id('dec', 10) }); d.decisions[0].supersededById = id('dec', 12);
  };
  expect(compare(d => { d.decisions[0].selectedValue = '22:00 UTC'; }, circle).retest).toContain(cutoffCaseId);
});

it('follows a response into the requirement that cites it', () => {
  const impact = compare(d => { d.discovery.responses[0].text = 'We close at 22:00'; }, d => { d.scope.requirements.find(row => row.id === id('req', 10))!.sourceResponseIds = [id('resp', 1)]; });
  expect(impact.retest).toContain(cutoffCaseId); expect(impact.retest).not.toContain(unrelatedCaseId);
});

it('retests one golden case when only that case changed, and all of them when the mapping changed', () => {
  const second = (d: EngagementDocument) => { d.technical.mappings[0].goldenCases.push({ name: 'second', input: { fields: { name: '2' }, metadata: {} }, expected: { fields: { externalId: '2' } } }); };
  const one = compare(d => { d.technical.mappings[0].goldenCases[1].expected = { fields: { externalId: '3' } }; }, second);
  expect(one.retest).toEqual([`mapping:${MAP}:golden:second`]);
  expect(one.estimates).toEqual([`testing:mapping:${MAP}`]);
  const all = compare(d => { d.technical.mappings[0].fieldMappings[0].isRequired = false; }, second);
  expect(all.retest).toEqual([`mapping:${MAP}:golden:paid order maps key`, `mapping:${MAP}:golden:second`]);
});

it('separates a new reference from a business change', () => {
  const impact = compare(d => { d.delivery.deliverables[1].externalAlias = 'x-0000000000aa'; });
  expect(impact).toMatchObject({ added: [], changed: [], removed: [], retest: [], estimates: [], externalScopeChanged: false });
  expect(impact.metadataOnly).toEqual([`deliverable:${id('del', 10)}`]);
  const same = compare(() => undefined);
  expect(same).toMatchObject({ changed: [], externalScopeChanged: false, newResponseNeeded: true });
});

it('ignores the order in which records are stored', () => {
  expect(compare(d => { d.scope.requirements.reverse(); d.delivery.deliverables.reverse(); d.links.reverse(); })).toMatchObject({ changed: [], externalScopeChanged: false, changedLinks: { added: [], removed: [] } });
});

it('reports added and retired records with the work they bring or end', () => {
  const impact = compare(d => {
    d.delivery.deliverables[1].status = 'retired';
    d.delivery.milestones.push({ id: id('ms', 1), status: 'active', shareable: false, title: 'Go-live' });
  });
  expect(impact.removed).toEqual([`deliverable:${id('del', 10)}`]); expect(impact.added).toEqual([`milestone:${id('ms', 1)}`]);
  expect(impact.work.find(row => row.key === `cutover:milestone:${id('ms', 1)}`)?.change).toBe('added');
  expect(impact.work.find(row => row.key === `configuration:deliverable:${id('del', 10)}`)?.change).toBe('removed');
  expect(impact.externalScopeChanged).toBe(true);
});

it('asks a person when nothing links a change to any work', () => {
  const impact = compare(d => { d.scope.constraints.push({ id: id('con', 1), status: 'active', statement: 'No work on Fridays' }); d.context.purpose = 'Another purpose'; });
  expect(impact.uncertain.map(item => item.key)).toEqual(expect.arrayContaining([`constraint:${id('con', 1)}`, 'engagement:purpose']));
});

it('refuses snapshots that it cannot compare', () => {
  const { before, after } = pair(d => { d.decisions[0].selectedValue = '22:00 UTC'; });
  expect(errorOf(() => compareDelivery(before, before))).toBe('same_baseline');
  const broken = structuredClone(after) as BaselineRecord; (broken.coveredContent as { context: { title: string } }).context.title = 'Edited';
  expect(errorOf(() => compareDelivery(before, broken))).toBe('baseline_invalid');
  const otherClient = pair(d => { d.context.customerRef = 'another-client'; });
  expect(errorOf(() => compareDelivery(otherClient.before, otherClient.after))).toBe('other_client');
  const otherEngagement = pair(d => { d.engagementId = id('eng', 99); });
  expect(errorOf(() => compareDelivery(otherEngagement.before, otherEngagement.after))).toBe('other_engagement');
});

it('uses the same item keys as the delivery pack, every time', () => {
  const { before, after, document } = pair(d => { d.decisions[0].selectedValue = '22:00 UTC'; });
  const csv = revisedWorkCsv(compareDelivery(before, after));
  expect(revisedWorkCsv(compareDelivery(before, after))).toBe(csv);
  const pack = buildDeliveryPack(after, { state: 'unverified', reasons: [] }, deriveReadiness(document, {}));
  const known = new Set([...parseCsv(pack.files['work-items.csv']), ...parseCsv(pack.files['uat.csv'])].map(row => row[0]));
  const keys = parseCsv(csv).slice(1).map(row => row[0]);
  expect(keys.length).toBeGreaterThan(2);
  for (const key of keys) expect(known.has(key)).toBe(true);
  expect(keys).toContain(itemKey(document.engagementId, 'acceptance_criterion', id('ac', 10), 'uat', 'criterion'));
});

it('writes a private report that asks for new confirmations and claims no remote change', () => {
  const { before, after } = pair(d => { d.decisions[0].selectedValue = '22:00 UTC'; });
  const { html, text } = renderImpact(compareDelivery(before, after));
  for (const output of [html, text]) {
    for (const wanted of ['Private', before.externalRef, after.externalRef, 'New client response', 'New estimate', 'Expected results', 'No task was created, changed or closed']) expect(output).toContain(wanted);
    expect(output).not.toContain('PRIVATE-MARGIN-SENTINEL');
  }
});

it('leaves earlier estimates usable for comparison', () => {
  const { before, after } = pair(d => { d.decisions[0].selectedValue = '22:00 UTC'; });
  const keys = new Set(buildEstimate(after, []).rows.map(row => row.key));
  for (const key of compareDelivery(before, after).estimates) expect(keys.has(key)).toBe(true);
});

// Findings of the Phase C review.
const AC1 = id('ac', 1);
const tested = (d: EngagementDocument) => { d.links.push({ id: id('link', 30), kind: 'tested_by', from: { type: 'acceptance_criterion', id: AC1 }, to: { type: 'mapping', id: MAP } }); };
it.each<[string, (d: EngagementDocument) => void, (d: EngagementDocument) => void]>([
  ['its field mapping', d => { d.technical.mappings[0].fieldMappings[0].sourceField = 'orderName'; }, tested],
  ['the keys of its target', d => { d.technical.objects[1].keyFields = ['externalId']; }, tested],
  ['its delivery choice', d => { d.technical.mappings[0].selectedForDelivery = false; }, tested],
  ['an added test link', tested, () => undefined],
  ['a removed test link', d => { d.links = d.links.filter(link => link.id !== id('link', 30)); }, tested],
])('retests the criterion that a mapping proves, after a change to %s', (_label, change, start) => {
  const impact = compare(change, start);
  expect(impact.retest).toContain(`acceptance_criterion:${AC1}:criterion`);
  expect(impact.retest).not.toContain(cutoffCaseId);
});
it('asks about a requirement whose mapping changed, without spreading to its other work', () => {
  const impact = compare(d => { d.technical.mappings[0].fieldMappings[0].sourceField = 'orderName'; });
  expect(impact.uncertain).toEqual([{ key: `requirement:${id('req', 1)}`, reason: expect.stringContaining('mapping') }]);
  expect(impact.estimates).not.toContain(`configuration:deliverable:${id('del', 1)}`);
});
it('asks about a changed link that leads to no work', () => {
  const link = (d: EngagementDocument) => { d.links.push({ id: id('link', 31), kind: 'decided_by', from: { type: 'risk', id: id('risk', 1) }, to: { type: 'decision', id: id('dec', 10) } }); };
  const impact = compare(d => { d.links = d.links.filter(item => item.id !== id('link', 31)); }, link);
  expect(impact.uncertain.map(item => item.key)).toEqual([`risk:${id('risk', 1)}`]);
});
it('does not ask for a retest because a test review was recorded', () => {
  const impact = compare(d => {
    d.evidence.push({ id: id('ev', 9), status: 'active', label: 'synthetic_test', statement: 'Reviewed', sourceRef: `${RESERVED_SOURCE_REF_PREFIXES[0]}v1:${'0'.repeat(64)}` });
    d.links.push({ id: id('link', 32), kind: 'evidenced_by', from: { type: 'mapping', id: MAP }, to: { type: 'evidence', id: id('ev', 9) } });
  });
  expect(impact).toMatchObject({ added: [`evidence:${id('ev', 9)}`], retest: [], work: [], uncertain: [] });
});
it('lists tests that left the scope, with the keys they had in the pack', () => {
  const { before, after, document } = pair(d => { d.technical.mappings[0].goldenCases = [{ name: 'new case', input: { fields: {}, metadata: {} }, expected: { fields: {} } }]; d.delivery.acceptanceCriteria[0].status = 'retired'; });
  const impact = compareDelivery(before, after);
  expect(impact.removedTests).toEqual([`acceptance_criterion:${AC1}:criterion`, `mapping:${MAP}:golden:paid order maps key`]);
  const table = parseCsv(revisedWorkCsv(impact));
  for (const [type, record, test] of [['acceptance_criterion', AC1, 'criterion'], ['mapping', MAP, 'golden:paid order maps key']]) expect(table.find(row => row[0] === itemKey(document.engagementId, type, record, 'uat', test))?.[1]).toBe('No longer in scope');
  expect(renderImpact(impact).text).toContain('Tests no longer in scope');
});
it('puts a label in front of wording that starts like a formula', () => {
  const { before, after } = pair(d => { d.delivery.milestones[0].status = 'retired'; }, d => { d.delivery.milestones.push({ id: id('ms', 3), status: 'active', shareable: false, title: '- Go live' }); });
  expect(revisedWorkCsv(compareDelivery(before, after))).toContain('"Text: - Go live"');
});

it('R3 Bet 6: buildStructuredChangeReview returns named before/after rows across client-visible, tests to repeat, removed tests, estimates, and uncertainty', () => {
  const mod = require('../../../../src/blueprint/engagement/changeImpact');
  expect(typeof mod.buildStructuredChangeReview).toBe('function');

  const { before, after } = pair(d => {
    // Client-visible change with linked work + test to repeat
    d.decisions[0].selectedValue = '22:00 UTC';
    // Removed test (retire acceptance criterion + rename golden case)
    d.delivery.acceptanceCriteria[0].status = 'retired';
    d.technical.mappings[0].goldenCases = [{ name: 'renamed paid order case', input: { fields: { name: '1' }, metadata: {} }, expected: { fields: { externalId: '1' } } }];
    // Private unlinked risk -> unresolved uncertainty
    d.scope.risks.push({ id: id('risk', 99), status: 'active', statement: 'PRIVATE_RISK_BET6_UNIT', severity: 'high' });
  });
  const impact = compareDelivery(before, after);
  const review = mod.buildStructuredChangeReview(before, after, impact);

  expect(review.newResponseNeeded).toBe(true);
  expect(review.externalScopeChanged).toBe(true);
  expect(review.clientVisibleChanges.length).toBeGreaterThan(0);
  expect(review.clientVisibleChanges.some((r: any) => r.beforeSummary.includes('23:00 UTC') && r.afterSummary.includes('22:00 UTC'))).toBe(true);
  expect(review.testsToRepeat.length).toBeGreaterThan(0);
  expect(review.removedTests.some((r: any) => r.name.includes('paid order maps key'))).toBe(true);
  expect(review.estimatesToRevisit.length).toBeGreaterThan(0);
  expect(review.unresolvedUncertainty.some((r: any) => r.name.includes('PRIVATE_RISK_BET6_UNIT'))).toBe(true);
  expect(review.clientVisibleChanges.some((r: any) => r.name.includes('PRIVATE_RISK_BET6_UNIT'))).toBe(false);

  // Even when external scope is unchanged, newResponseNeeded remains true
  const privateOnly = pair(d => { d.discovery.interviewNotes = 'Updated private note only'; });
  const privateReview = mod.buildStructuredChangeReview(privateOnly.before, privateOnly.after, compareDelivery(privateOnly.before, privateOnly.after));
  expect(privateReview.externalScopeChanged).toBe(false);
  expect(privateReview.newResponseNeeded).toBe(true);
  expect(privateReview.clientVisibleChanges).toEqual([]);
  expect(privateReview.unresolvedUncertainty.length).toBeGreaterThan(0);
});

it('R3 B2-4: derives clientVisibleChanges strictly from External projection (title/purpose, private justification, unshared+renamed, removed shared link, projection failure)', () => {
  const mod = require('../../../../src/blueprint/engagement/changeImpact');

  // 1. Private title and purpose change -> 0 client-visible rows (External projection uses fixed title/purpose)
  const titlePurpose = pair(d => {
    d.context.title = 'PRIVATE_TITLE_B2_4';
    d.context.purpose = 'PRIVATE_PURPOSE_B2_4';
  });
  const titleReview = mod.buildStructuredChangeReview(titlePurpose.before, titlePurpose.after, compareDelivery(titlePurpose.before, titlePurpose.after));
  expect(titleReview.externalScopeChanged).toBe(false);
  expect(titleReview.externalScopeStatus).toBe('unchanged');
  expect(titleReview.clientVisibleChanges).toEqual([]);
  expect(JSON.stringify(titleReview.clientVisibleChanges)).not.toContain('PRIVATE_TITLE_B2_4');
  expect(JSON.stringify(titleReview.clientVisibleChanges)).not.toContain('PRIVATE_PURPOSE_B2_4');

  // 2. Shared requirement's private coverageJustification change -> 0 client-visible rows and clientVisible=false
  const covJust = pair(d => {
    const req = d.scope.requirements.find(r => r.id === id('req', 10))!;
    req.coverageJustification = 'PRIVATE_JUSTIFICATION_B2_4';
  });
  const covReview = mod.buildStructuredChangeReview(covJust.before, covJust.after, compareDelivery(covJust.before, covJust.after));
  expect(covReview.externalScopeChanged).toBe(false);
  expect(covReview.clientVisibleChanges).toEqual([]);
  const covRecordRow = covReview.recordChanges.find((r: any) => r.recordId === id('req', 10));
  expect(covRecordRow?.clientVisible).toBe(false);

  // 3. Shared requirement made private AND renamed -> client-visible REMOVED row with ONLY old shared wording
  const unshared = pair(d => {
    const req = d.scope.requirements.find(r => r.id === id('req', 10))!;
    req.shareable = false;
    req.statement = 'PRIVATE_RENAMED_REQ_B2_4';
  });
  const unsharedReview = mod.buildStructuredChangeReview(unshared.before, unshared.after, compareDelivery(unshared.before, unshared.after));
  expect(unsharedReview.externalScopeChanged).toBe(true);
  expect(unsharedReview.externalScopeStatus).toBe('changed');
  const removedReqRow = unsharedReview.clientVisibleChanges.find((r: any) => r.recordType === 'requirement' && r.recordId === id('req', 10));
  expect(removedReqRow).toBeDefined();
  expect(removedReqRow.change).toBe('removed');
  expect(removedReqRow.name).toContain('Post orders by day');
  expect(removedReqRow.beforeSummary).toContain('Post orders by day');
  expect(JSON.stringify(unsharedReview.clientVisibleChanges)).not.toContain('PRIVATE_RENAMED_REQ_B2_4');

  // 4. Removed shared satisfied_by link -> client-visible REMOVED row for traceability link
  const removedLink = pair(d => {
    d.links = d.links.filter(l => !(l.kind === 'satisfied_by' && l.from.id === id('req', 10)));
  });
  const linkReview = mod.buildStructuredChangeReview(removedLink.before, removedLink.after, compareDelivery(removedLink.before, removedLink.after));
  expect(linkReview.externalScopeChanged).toBe(true);
  expect(linkReview.clientVisibleChanges.some((r: any) => r.change === 'removed' && /traceability|satisfied by/i.test(r.name))).toBe(true);

  // 5. Projection failure -> explicit unknown state
  const projectionMod = require('../../../../src/blueprint/engagement/packages/projection');
  const brokenProj = pair(d => { d.decisions[0].selectedValue = '22:00 UTC'; });
  const realProject = projectionMod.projectBaseline;
  const spy = jest.spyOn(projectionMod, 'projectBaseline').mockImplementation((baseline: any, audience: any) => {
    if (audience === 'external_review') throw new Error('simulated external projection failure');
    return realProject(baseline, audience);
  });
  try {
    const unknownImpact = compareDelivery(brokenProj.before, brokenProj.after);
    const unknownReview = mod.buildStructuredChangeReview(brokenProj.before, brokenProj.after, unknownImpact);
    expect(unknownReview.externalScopeChanged).toBe(true);
    expect(unknownReview.externalScopeStatus).toBe('unknown');
    expect(unknownReview.clientVisibleChanges).toEqual([]);
  } finally {
    spy.mockRestore();
  }
});

it('R3 B2-7: provides field-specific before/after evidence for same-name golden case edits, removed cases, and engagement context fields', () => {
  const mod = require('../../../../src/blueprint/engagement/changeImpact');

  // 1. Same-name golden case expected value change (#1001 -> NEW) with unchanged counts
  const sameName = pair(
    d => {
      d.technical.mappings[0].goldenCases[0].expected = { fields: { externalId: 'NEW' } };
    },
    d => {
      d.technical.mappings[0].goldenCases[0].expected = { fields: { externalId: '#1001' } };
    },
  );
  const sameImpact = compareDelivery(sameName.before, sameName.after);
  const sameReview = mod.buildStructuredChangeReview(sameName.before, sameName.after, sameImpact);
  expect(sameReview.testsToRepeat.length).toBe(1);
  const testRow = sameReview.testsToRepeat[0];
  expect(testRow.beforeSummary).toContain('expected.fields.externalId');
  expect(testRow.beforeSummary).toContain('#1001');
  expect(testRow.afterSummary).toContain('expected.fields.externalId');
  expect(testRow.afterSummary).toContain('NEW');

  // 2. Removed golden case shows its earlier input/expected evidence
  const removedCase = pair(
    d => {
      d.technical.mappings[0].goldenCases = [{ name: 'replacement case', input: { fields: { name: '2' }, metadata: {} }, expected: { fields: { externalId: '2' } } }];
    },
    d => {
      d.technical.mappings[0].goldenCases[0].input = { fields: { name: '#1001' }, metadata: {} };
      d.technical.mappings[0].goldenCases[0].expected = { fields: { externalId: 'EXT-1001' } };
    },
  );
  const remReview = mod.buildStructuredChangeReview(removedCase.before, removedCase.after, compareDelivery(removedCase.before, removedCase.after));
  const remRow = remReview.removedTests.find((r: any) => r.name.includes('paid order maps key'));
  expect(remRow).toBeDefined();
  expect(remRow.beforeSummary).toContain('#1001');
  expect(remRow.beforeSummary).toContain('EXT-1001');

  // 3. Changed engagement context field identifies actual field and shows real before/after values
  const ctxChange = pair(d => {
    d.context.purpose = 'UPDATED_PURPOSE_VALUE_B2_7';
    d.discovery.interviewNotes = 'UPDATED_INTERVIEW_NOTES_B2_7';
  });
  const ctxReview = mod.buildStructuredChangeReview(ctxChange.before, ctxChange.after, compareDelivery(ctxChange.before, ctxChange.after));
  const purposeRow = ctxReview.unresolvedUncertainty.find((r: any) => r.recordType === 'engagement' && r.recordId === 'purpose');
  expect(purposeRow).toBeDefined();
  expect(purposeRow.beforeSummary).not.toBe('Earlier baseline context');
  expect(purposeRow.afterSummary).toContain('UPDATED_PURPOSE_VALUE_B2_7');
  const notesRow = ctxReview.unresolvedUncertainty.find((r: any) => r.recordType === 'engagement' && r.recordId === 'interviewNotes');
  expect(notesRow).toBeDefined();
  expect(notesRow.afterSummary).toContain('UPDATED_INTERVIEW_NOTES_B2_7');
});

it('R3 B2-12: uses the same human-readable object formatter (sales order, never salesorder) in both mapping title and evidence summary', () => {
  const mod = require('../../../../src/blueprint/engagement/changeImpact');
  const mappingEdit = pair(
    d => { d.technical.mappings[0].fieldMappings[0].isRequired = false; },
    d => { d.technical.objects[1].apiObject = 'salesorder'; },
  );
  const review = mod.buildStructuredChangeReview(mappingEdit.before, mappingEdit.after, compareDelivery(mappingEdit.before, mappingEdit.after));
  const mapRow = review.recordChanges.find((r: any) => r.recordType === 'mapping');
  expect(mapRow).toBeDefined();
  expect(mapRow.name).toContain('sales order');
  expect(mapRow.name).not.toContain('salesorder');
  expect(mapRow.beforeSummary).toContain('sales order');
  expect(mapRow.beforeSummary).not.toContain('salesorder');
  expect(mapRow.afterSummary).toContain('sales order');
  expect(mapRow.afterSummary).not.toContain('salesorder');
});

it('P2-8: reports truncated accurately at 100 and 101 row boundaries, including when only a later category exceeds 100 rows', () => {
  // 1) Exactly 100 added requirements -> not truncated
  const atLimit = pair(d => {
    for (let i = 0; i < 100; i++) {
      d.scope.requirements.push({
        id: id('req', 1000 + i),
        status: 'active',
        shareable: false,
        statement: `Synthetic requirement ${i + 1}`,
        kind: 'business',
        sourceResponseIds: [],
      });
    }
  });
  const atLimitReview = buildStructuredChangeReview(atLimit.before, atLimit.after, compareDelivery(atLimit.before, atLimit.after));
  expect(atLimitReview.recordChanges).toHaveLength(100);
  expect(atLimitReview.truncated).toBe(false);

  // 2) 101 added requirements -> capped at 100 and truncated === true
  const overLimit = pair(d => {
    for (let i = 0; i < 101; i++) {
      d.scope.requirements.push({
        id: id('req', 2000 + i),
        status: 'active',
        shareable: false,
        statement: `Synthetic requirement ${i + 1}`,
        kind: 'business',
        sourceResponseIds: [],
      });
    }
  });
  const overLimitReview = buildStructuredChangeReview(overLimit.before, overLimit.after, compareDelivery(overLimit.before, overLimit.after));
  expect(overLimitReview.recordChanges).toHaveLength(100);
  expect(overLimitReview.truncated).toBe(true);

  // 3) Only a later category (removedTests) exceeds 100 rows while recordChanges has only 1 row
  const makeCases = (count: number) => Array.from({ length: count }, (_, i) => ({
    name: `synthetic case ${i + 1}`,
    input: { fields: { id: String(i + 1) }, metadata: {} },
    expected: { fields: { externalId: String(i + 1) } },
  }));

  const laterAtLimit = pair(
    d => { d.technical.mappings[0].goldenCases = []; },
    d => { d.technical.mappings[0].goldenCases = makeCases(100); },
  );
  const laterAtLimitReview = buildStructuredChangeReview(laterAtLimit.before, laterAtLimit.after, compareDelivery(laterAtLimit.before, laterAtLimit.after));
  expect(laterAtLimitReview.recordChanges).toHaveLength(1);
  expect(laterAtLimitReview.removedTests).toHaveLength(100);
  expect(laterAtLimitReview.truncated).toBe(false);

  const laterOverLimit = pair(
    d => { d.technical.mappings[0].goldenCases = []; },
    d => { d.technical.mappings[0].goldenCases = makeCases(101); },
  );
  const laterOverLimitReview = buildStructuredChangeReview(laterOverLimit.before, laterOverLimit.after, compareDelivery(laterOverLimit.before, laterOverLimit.after));
  expect(laterOverLimitReview.recordChanges).toHaveLength(1);
  expect(laterOverLimitReview.removedTests).toHaveLength(100);
  expect(laterOverLimitReview.truncated).toBe(true);
});
