import { projectBaseline, audienceProjectionDigest, externalGapSummary, ProjectionError, CoveredContentSchema } from '../../../../../src/blueprint/engagement/packages/projection';
import { createBaseline } from '../../../../../src/blueprint/engagement/baselines';
import { hex, T0 } from '../fixtures';
import { freeze } from '../freeze';
import { SENTINELS, sentinelEngagement } from './sentinels';
import { digestCanonical } from '../../../../../src/blueprint/engagement/canonical';
import type { BaselineRecord } from '../../../../../src/blueprint/engagement/document';
import { applyEdit } from '../../../../../src/blueprint/engagement/authoring';
import { buildDiscoveryBlocks, buildScopeProposalBlocks } from '../../../../../src/blueprint/engagement/packages/blocks';
import { renderMarkdown } from '../../../../../src/blueprint/engagement/packages/markdownWriter';
import { renderHtmlDocument } from '../../../../../src/blueprint/engagement/packages/htmlWriter';

const baselineOf = (doc = sentinelEngagement(), n = 500) => freeze(doc, { newId: p => `${p}_${hex(n)}`, now: () => T0 }); // a later freeze of a document that already holds a baseline passes its own counter start, or the fixed id would collide (executing the test showed the duplicate-id refusal)

const prerequisiteWarning = 'Shared scope has an unresolved prerequisite requiring review';

it.each(['shared', 'linked', 'unknown'] as const)('retains predecessor response provenance for a %s successor', dependency => {
  const initial = sentinelEngagement();
  initial.delivery.acceptanceCriteria[0].tolerance = { required: false };
  let n = 2200;
  const deps = { newId: (p: string) => `${p}_${hex(n++)}`, now: () => T0 };
  const promoted = applyEdit(initial, initial.revision.number, { op: 'promote_response', responseId: initial.discovery.responses[0].id, kind: 'decision', statement: 'PRIVATE predecessor', rationale: 'PRIVATE rationale', responsibleRole: 'lead' }, deps);
  if (!promoted.ok) throw new Error(promoted.message);
  const predecessor = promoted.document.decisions.at(-1)!;
  const shared = applyEdit(promoted.document, promoted.document.revision.number, { op: 'mark_shareable', type: 'decision', id: predecessor.id, shareable: true }, deps);
  if (!shared.ok) throw new Error(shared.message);
  let doc = shared.document;
  if (dependency === 'linked') {
    const linked = applyEdit(doc, doc.revision.number, { op: 'add_link', kind: 'decided_by', from: { type: 'requirement', id: doc.scope.requirements[0].id }, to: { type: 'decision', id: predecessor.id } }, deps);
    if (!linked.ok) throw new Error(linked.message);
    doc = linked.document;
  }
  if (dependency === 'unknown') {
    const unknown = doc.scope.unknowns[0];
    unknown.resolution = { kind: 'decision', decisionId: predecessor.id };
    doc.links.push({ id: 'link_' + hex(2299), kind: 'blocks', from: { type: 'unknown', id: unknown.id }, to: { type: 'requirement', id: doc.scope.requirements[0].id } });
  }
  for (let generation = 0; generation < 2; generation++) {
    const prior = doc.decisions.at(-1)!;
    const superseded = applyEdit(doc, doc.revision.number, { op: 'supersede_decision', decisionId: prior.id, decision: { statement: generation ? 'Shared successor' : 'PRIVATE intermediate', rationale: 'PRIVATE successor rationale', responsibleRole: 'lead' } }, deps);
    if (!superseded.ok) throw new Error(superseded.message);
    doc = superseded.document;
  }
  const successor = doc.decisions.at(-1)!;
  const model = () => projectBaseline(baselineOf(doc, 2300).baseline, 'external_review');
  expect(model().gaps).toEqual(dependency === 'shared' ? [] : [prerequisiteWarning]);
  if (dependency === 'shared') {
    const marked = applyEdit(doc, doc.revision.number, { op: 'mark_shareable', type: 'decision', id: successor.id, shareable: true }, deps);
    if (!marked.ok) throw new Error(marked.message);
    doc = marked.document;
  }
  const projected = model();
  expect(projected.gaps).toEqual([prerequisiteWarning]);
  const blocks = [...buildDiscoveryBlocks(projected, T0), ...buildScopeProposalBlocks(projected, T0)];
  for (const output of [JSON.stringify(projected), renderMarkdown(blocks), renderHtmlDocument('Review', [{ id: 'review', heading: 'Review', blocks }])]) {
    expect(output).toContain(prerequisiteWarning);
    for (const secret of ['PRIVATE predecessor', 'PRIVATE intermediate', 'PRIVATE rationale', initial.discovery.responses[0].text, predecessor.id, initial.discovery.responses[0].id, initial.discovery.contradictions[0].id]) expect(output).not.toContain(secret);
  }
  doc.discovery.contradictions[0].state = 'resolved';
  doc.discovery.contradictions[0].decisionId = successor.id;
  expect(model().gaps).toEqual([]);
});

it('bounds traversal of cyclic supersession references without including unrelated private decisions', () => {
  const doc = sentinelEngagement();
  doc.delivery.acceptanceCriteria[0].tolerance = { required: false };
  const content = CoveredContentSchema.parse(baselineOf(doc).baseline.coveredContent);
  const first = content.decisions[0];
  const second = { ...first, id: 'dec_' + hex(2400), shareable: false, externalAlias: undefined, supersededById: first.id };
  first.supersededById = second.id;
  content.decisions.push(second);
  content.links.push({ id: 'link_' + hex(2401), kind: 'decided_by', from: { type: 'requirement', id: content.scope.requirements[0].id }, to: { type: 'decision', id: first.id } });
  content.links.push({ id: 'link_' + hex(2402), kind: 'derived_from', from: { type: 'decision', id: second.id }, to: { type: 'response', id: content.discovery.responses[0].id } });
  const included = { requirements: new Set([content.scope.requirements[0].id]), deliverables: new Set([content.delivery.deliverables[0].id]) };
  expect(externalGapSummary(content, included)).toEqual([prerequisiteWarning]);
  content.links = content.links.filter(link => link.id !== 'link_' + hex(2401));
  expect(externalGapSummary(content, included)).toEqual([]);
});

it.each(['requirement', 'inclusion'] as const)('tracks a promoted private decision behind shared %s', type => {
  const initial = sentinelEngagement();
  initial.delivery.acceptanceCriteria[0].tolerance = { required: false };
  let counter = 2000;
  const deps = { newId: (p: string) => `${p}_${hex(counter++)}`, now: () => T0 };
  const promoted = applyEdit(initial, initial.revision.number, { op: 'promote_response', responseId: initial.discovery.responses[0].id, kind: 'decision', statement: 'PRIVATE promoted decision', rationale: 'PRIVATE rationale', responsibleRole: 'lead' }, deps);
  if (!promoted.ok) throw new Error(promoted.message);
  const decision = promoted.document.decisions.at(-1)!;
  expect(projectBaseline(baselineOf(promoted.document).baseline, 'external_review').gaps).toEqual([]);
  const linked = applyEdit(promoted.document, promoted.document.revision.number, { op: 'add_link', kind: 'decided_by', from: { type, id: type === 'requirement' ? initial.scope.requirements[0].id : initial.scope.inclusions[0].id }, to: { type: 'decision', id: decision.id } }, deps);
  if (!linked.ok) throw new Error(linked.message);
  const doc = linked.document;
  const model = () => projectBaseline(baselineOf(doc).baseline, 'external_review');
  const projected = model();
  expect(projected.gaps).toEqual([prerequisiteWarning]);
  const blocks = [...buildDiscoveryBlocks(projected, T0), ...buildScopeProposalBlocks(projected, T0)];
  for (const output of [JSON.stringify(projected), renderMarkdown(blocks), renderHtmlDocument('Review', [{ id: 'review', heading: 'Review', blocks }])]) {
    expect(output).not.toContain(decision.id);
    expect(output).not.toContain(initial.discovery.responses[0].id);
    expect(output).not.toContain(initial.discovery.contradictions[0].id);
    expect(output).not.toContain('PRIVATE promoted decision');
    expect(output).not.toContain(initial.discovery.responses[0].text);
  }
  doc.discovery.contradictions[0].state = 'resolved'; doc.discovery.contradictions[0].decisionId = decision.id;
  expect(model().gaps).toEqual([]);
  doc.discovery.contradictions[0].state = 'open'; delete doc.discovery.contradictions[0].decisionId;
  const successorId = 'dec_' + hex(2099);
  doc.decisions.find(d => d.id === decision.id)!.supersededById = successorId;
  doc.decisions.push({ id: successorId, status: 'active', shareable: false, statement: 'PRIVATE successor', rationale: 'PRIVATE rationale', responsibleRole: 'lead', decidedAt: T0 });
  expect(model().gaps).toEqual([prerequisiteWarning]);
  if (type === 'requirement') doc.scope.requirements[0].shareable = false; else doc.scope.inclusions[0].shareable = false;
  expect(model().gaps).toEqual([]);
});

it.each(['requirement', 'deliverable', 'mapping'] as const)('tracks a private resolution decision for a critical unknown blocking shared %s', type => {
  const doc = sentinelEngagement(); doc.delivery.acceptanceCriteria[0].tolerance = { required: false };
  const decision = doc.decisions[0]; decision.shareable = false;
  const unknown = doc.scope.unknowns[0]; unknown.resolution = { kind: 'decision', decisionId: decision.id };
  const id = type === 'requirement' ? doc.scope.requirements[0].id : type === 'deliverable' ? doc.delivery.deliverables[0].id : doc.technical.mappings[0].id;
  doc.links.push({ id: 'link_' + hex(2100), kind: 'blocks', from: { type: 'unknown', id: unknown.id }, to: { type, id } });
  doc.links.push({ id: 'link_' + hex(2101), kind: 'derived_from', from: { type: 'decision', id: decision.id }, to: { type: 'response', id: doc.discovery.responses[0].id } });
  const gaps = () => projectBaseline(baselineOf(doc).baseline, 'external_review').gaps;
  expect(gaps()).toEqual([prerequisiteWarning]);
  doc.discovery.contradictions[0].state = 'resolved'; doc.discovery.contradictions[0].decisionId = decision.id;
  expect(gaps()).toEqual([]);
  doc.discovery.contradictions[0].state = 'open'; delete doc.discovery.contradictions[0].decisionId;
  unknown.critical = false;
  expect(gaps()).toEqual([]);
  unknown.critical = true;
  if (type === 'requirement') doc.scope.requirements[0].shareable = false;
  else if (type === 'deliverable') doc.delivery.deliverables[0].shareable = false;
  else doc.technical.mappings[0].selectedForDelivery = false;
  expect(gaps()).not.toContain(prerequisiteWarning);
});

it('tracks a contradiction explicitly linked to a shared-scope decision', () => {
  const doc = sentinelEngagement(); doc.delivery.acceptanceCriteria[0].tolerance = { required: false };
  const decision = doc.decisions[0]; decision.shareable = false;
  const contradiction = doc.discovery.contradictions[0];
  doc.links.push({ id: 'link_' + hex(2110), kind: 'decided_by', from: { type: 'requirement', id: doc.scope.requirements[0].id }, to: { type: 'decision', id: decision.id } });
  doc.links.push({ id: 'link_' + hex(2111), kind: 'decided_by', from: { type: 'contradiction', id: contradiction.id }, to: { type: 'decision', id: decision.id } });
  const gaps = () => projectBaseline(baselineOf(doc).baseline, 'external_review').gaps;
  expect(gaps()).toEqual([prerequisiteWarning]);
  contradiction.state = 'resolved'; contradiction.decisionId = decision.id;
  expect(gaps()).toEqual([]);
  contradiction.state = 'open'; delete contradiction.decisionId;
  doc.links.pop();
  expect(gaps()).toEqual([]);
  doc.links.push({ id: 'link_' + hex(2111), kind: 'decided_by', from: { type: 'contradiction', id: contradiction.id }, to: { type: 'decision', id: decision.id } });
  doc.scope.requirements[0].shareable = false;
  expect(gaps()).toEqual([]);
});

it('reports an unresolved critical blocker of shared work without exposing private source details', () => {
  const doc = sentinelEngagement();
  doc.delivery.acceptanceCriteria[0].tolerance = { required: false };
  const unknown = doc.scope.unknowns[0];
  unknown.statement = 'PRIVATE prerequisite <payment account>';
  doc.links.push({ id: 'link_' + hex(1019), kind: 'blocks', from: { type: 'unknown', id: unknown.id }, to: { type: 'requirement', id: doc.scope.requirements[0].id } });
  const warning = 'Shared scope has an unresolved prerequisite requiring review';
  const model = projectBaseline(baselineOf(doc).baseline, 'external_review');
  expect(model.gaps).toEqual([warning]);
  const blocks = [...buildDiscoveryBlocks(model, T0), ...buildScopeProposalBlocks(model, T0)];
  for (const output of [renderMarkdown(blocks), renderHtmlDocument('Review', [{ id: 'review', heading: 'Review', blocks }])]) {
    expect(output).toContain(warning);
    expect(output).not.toContain('No open items in the shared scope.');
    expect(output).not.toMatch(/PRIVATE prerequisite|payment account|unk_00000001|req_00000001/);
  }
  unknown.resolution = { kind: 'decision', decisionId: doc.decisions[0].id };
  expect(projectBaseline(baselineOf(doc, 501).baseline, 'external_review').gaps).toEqual([]);
  delete unknown.resolution;
  doc.scope.requirements[0].shareable = false;
  expect(projectBaseline(baselineOf(doc, 502).baseline, 'external_review').gaps).toEqual([]);
});

it('reports a private blocker of a selected mapping that tests shared scope', () => {
  const doc = sentinelEngagement();
  doc.delivery.acceptanceCriteria[0].tolerance = { required: false };
  const unknown = doc.scope.unknowns[0];
  unknown.statement = 'PRIVATE mapping prerequisite';
  const mapping = doc.technical.mappings[0];
  doc.links.push({ id: 'link_' + hex(1023), kind: 'blocks', from: { type: 'unknown', id: unknown.id }, to: { type: 'mapping', id: mapping.id } });
  const warning = 'Shared scope has an unresolved prerequisite requiring review';
  const model = projectBaseline(baselineOf(doc).baseline, 'external_review');
  expect(model.gaps).toEqual([warning]);
  const blocks = [...buildDiscoveryBlocks(model, T0), ...buildScopeProposalBlocks(model, T0)];
  for (const output of [renderMarkdown(blocks), renderHtmlDocument('Review', [{ id: 'review', heading: 'Review', blocks }])]) {
    expect(output).toContain(warning);
    expect(output).not.toContain('No open items in the shared scope.');
    expect(output).not.toContain('PRIVATE mapping prerequisite');
  }
  unknown.resolution = { kind: 'decision', decisionId: doc.decisions[0].id };
  expect(projectBaseline(baselineOf(doc, 501).baseline, 'external_review').gaps).toEqual([]);
  delete unknown.resolution;
  mapping.selectedForDelivery = false;
  expect(projectBaseline(baselineOf(doc, 502).baseline, 'external_review').gaps).toEqual([]);
  mapping.selectedForDelivery = true;
  doc.scope.requirements[0].shareable = false;
  expect(projectBaseline(baselineOf(doc, 503).baseline, 'external_review').gaps).toEqual([]);
  doc.links.push({ id: 'link_' + hex(1024), kind: 'tested_by', from: { type: 'acceptance_criterion', id: doc.delivery.acceptanceCriteria[0].id }, to: { type: 'mapping', id: mapping.id } });
  expect(projectBaseline(baselineOf(doc, 504).baseline, 'external_review').gaps).toEqual([warning]);
  doc.delivery.acceptanceCriteria[0].shareable = false;
  expect(projectBaseline(baselineOf(doc, 505).baseline, 'external_review').gaps).toEqual([]);
});

it.each(['private', 'retired'] as const)('reports an omitted %s deliverable reached only by a criterion accepts link', status => {
  const doc = sentinelEngagement();
  doc.delivery.acceptanceCriteria[0].tolerance = { required: false };
  const criterion = doc.delivery.acceptanceCriteria[0];
  delete criterion.deliverableId;
  const target = { id: 'del_' + hex(1025), status: status === 'private' ? 'active' as const : 'retired' as const,
    shareable: status === 'retired', ...(status === 'retired' ? { externalAlias: 'x-000000000401', retiredReason: 'PRIVATE retired reason' } : {}),
    title: 'PRIVATE target', responsibleRole: 'PRIVATE owner' };
  doc.delivery.deliverables.push(target);
  doc.links.push({ id: 'link_' + hex(1026), kind: 'accepts', from: { type: 'acceptance_criterion', id: criterion.id }, to: { type: 'deliverable', id: target.id } });
  const warning = '1 shared acceptance criterion targets an item not included in this review package';
  const model = projectBaseline(baselineOf(doc).baseline, 'external_review');
  expect(model.gaps).toEqual([warning]);
  const blocks = [...buildDiscoveryBlocks(model, T0), ...buildScopeProposalBlocks(model, T0)];
  for (const output of [renderMarkdown(blocks), renderHtmlDocument('Review', [{ id: 'review', heading: 'Review', blocks }])]) {
    expect(output).toContain(warning);
    expect(output).not.toContain('No open items in the shared scope.');
    expect(output).not.toMatch(/PRIVATE target|PRIVATE owner|PRIVATE retired reason/);
  }
  criterion.deliverableId = target.id;
  expect(projectBaseline(baselineOf(doc, 501).baseline, 'external_review').gaps).toEqual([warning]);
  criterion.deliverableId = doc.delivery.deliverables[0].id;
  doc.links.pop();
  expect(projectBaseline(baselineOf(doc, 502).baseline, 'external_review').gaps).toEqual([]);
});

it('renders a link-only shared acceptance target and changes its digest when retargeted', () => {
  const doc = sentinelEngagement();
  const criterion = doc.delivery.acceptanceCriteria[0];
  delete criterion.deliverableId;
  criterion.tolerance = { required: false };
  const first = doc.delivery.deliverables[0];
  const second = { id: 'del_' + hex(1028), status: 'active' as const, shareable: true,
    externalAlias: 'x-000000000402', title: 'Second shared deliverable', responsibleRole: 'integration_architect' };
  doc.delivery.deliverables.push(second);
  const link = { id: 'link_' + hex(1029), kind: 'accepts' as const,
    from: { type: 'acceptance_criterion', id: criterion.id }, to: { type: 'deliverable', id: first.id } };
  doc.links.push(link);
  const before = projectBaseline(baselineOf(doc).baseline, 'external_review');
  expect(before.acceptanceCriteria[0].deliverableRefs).toEqual([first.externalAlias]);
  const beforeText = renderMarkdown(buildScopeProposalBlocks(before, T0));
  expect(beforeText).toContain(`| ${criterion.statement} | not required | ${first.externalAlias} | ${criterion.externalAlias} |`);
  link.to.id = second.id;
  const after = projectBaseline(baselineOf(doc, 501).baseline, 'external_review');
  expect(after.acceptanceCriteria[0].deliverableRefs).toEqual([second.externalAlias]);
  const withoutBaselineRef = (m: typeof before) => ({ ...m, baselineRef: 'x-000000000000' });
  expect(audienceProjectionDigest(withoutBaselineRef(after))).not.toBe(audienceProjectionDigest(withoutBaselineRef(before)));
  expect(renderMarkdown(buildScopeProposalBlocks(after, T0))).toContain(`| ${criterion.statement} | not required | ${second.externalAlias} | ${criterion.externalAlias} |`);
  criterion.deliverableId = first.id;
  const both = projectBaseline(baselineOf(doc, 502).baseline, 'external_review');
  expect(both.acceptanceCriteria[0].deliverableRefs).toEqual([first.externalAlias, second.externalAlias]);
  expect(renderMarkdown(buildScopeProposalBlocks(both, T0))).toContain(`${first.externalAlias}, ${second.externalAlias}`);
});

it('reports an unresolved contradiction behind a shared requirement source without exposing the response', () => {
  const doc = sentinelEngagement();
  doc.delivery.acceptanceCriteria[0].tolerance = { required: false };
  const requirement = doc.scope.requirements[0];
  requirement.sourceResponseIds = [doc.discovery.responses[0].id];
  const warning = 'Shared scope has an unresolved prerequisite requiring review';
  const model = projectBaseline(baselineOf(doc).baseline, 'external_review');
  expect(model.gaps).toEqual([warning]);
  const blocks = [...buildDiscoveryBlocks(model, T0), ...buildScopeProposalBlocks(model, T0)];
  for (const output of [renderMarkdown(blocks), renderHtmlDocument('Review', [{ id: 'review', heading: 'Review', blocks }])]) {
    expect(output).toContain(warning);
    expect(output).not.toContain('No open items in the shared scope.');
    expect(output).not.toContain(doc.discovery.responses[0].text);
  }
  doc.discovery.contradictions[0].state = 'resolved';
  doc.discovery.contradictions[0].decisionId = doc.decisions[0].id;
  expect(projectBaseline(baselineOf(doc, 501).baseline, 'external_review').gaps).toEqual([]);
  doc.discovery.contradictions[0].state = 'open';
  delete doc.discovery.contradictions[0].decisionId;
  requirement.sourceResponseIds = [];
  doc.links.push({ id: 'link_' + hex(1027), kind: 'derived_from', from: { type: 'requirement', id: requirement.id }, to: { type: 'response', id: doc.discovery.responses[0].id } });
  expect(projectBaseline(baselineOf(doc, 502).baseline, 'external_review').gaps).toEqual([warning]);
  requirement.shareable = false;
  expect(projectBaseline(baselineOf(doc, 503).baseline, 'external_review').gaps).toEqual([]);
});

it('reports an unresolved contradiction behind a current shared decision source without exposing the response', () => {
  const doc = sentinelEngagement();
  doc.delivery.acceptanceCriteria[0].tolerance = { required: false };
  const decision = doc.decisions[0];
  doc.links.push({ id: 'link_' + hex(1030), kind: 'derived_from',
    from: { type: 'decision', id: decision.id }, to: { type: 'response', id: doc.discovery.responses[0].id } });
  const warning = 'Shared scope has an unresolved prerequisite requiring review';
  const projected = projectBaseline(baselineOf(doc).baseline, 'external_review');
  expect(projected.gaps).toEqual([warning]);
  const blocks = [...buildDiscoveryBlocks(projected, T0), ...buildScopeProposalBlocks(projected, T0)];
  for (const output of [renderMarkdown(blocks), renderHtmlDocument('Review', [{ id: 'review', heading: 'Review', blocks }])]) {
    expect(output).toContain(warning);
    expect(output).not.toContain('No open items in the shared scope.');
    expect(output).not.toContain(doc.discovery.responses[0].text);
  }
  decision.shareable = false;
  expect(projectBaseline(baselineOf(doc, 501).baseline, 'external_review').gaps).toEqual([]);
  decision.shareable = true;
  decision.revokedReason = 'Withdrawn';
  expect(projectBaseline(baselineOf(doc, 502).baseline, 'external_review').gaps).toEqual([]);
  delete decision.revokedReason;
  decision.supersededById = 'dec_' + hex(1031);
  doc.decisions.push({ id: decision.supersededById, status: 'active', shareable: false,
    statement: 'Private successor', rationale: 'Private rationale', responsibleRole: 'lead', decidedAt: T0 });
  expect(projectBaseline(baselineOf(doc, 503).baseline, 'external_review').gaps).toEqual([]);
  delete decision.supersededById;
  doc.decisions.pop();
  doc.discovery.contradictions[0].state = 'resolved';
  doc.discovery.contradictions[0].decisionId = decision.id;
  expect(projectBaseline(baselineOf(doc, 504).baseline, 'external_review').gaps).toEqual([]);
});

it('checks a contradiction resolved directly by a current shared decision without exposing private details', () => {
  const doc = sentinelEngagement();
  doc.delivery.acceptanceCriteria[0].tolerance = { required: false };
  const decision = doc.decisions[0];
  const contradiction = doc.discovery.contradictions[0];
  contradiction.state = 'resolved';
  contradiction.decisionId = decision.id;
  const warning = 'Shared scope has an unresolved prerequisite requiring review';
  expect(projectBaseline(baselineOf(doc).baseline, 'external_review').gaps).toEqual([]);
  decision.rationale = '  ';
  const invalid = projectBaseline(baselineOf(doc, 501).baseline, 'external_review');
  expect(invalid.gaps).toEqual([warning]);
  const output = renderMarkdown(buildDiscoveryBlocks(invalid, T0));
  expect(output).not.toContain(doc.discovery.responses[0].text);
  decision.rationale = 'PRIVATE rationale';
  decision.responsibleRole = '';
  expect(projectBaseline(baselineOf(doc, 502).baseline, 'external_review').gaps).toEqual([warning]);
  decision.shareable = false;
  expect(projectBaseline(baselineOf(doc, 503).baseline, 'external_review').gaps).toEqual([]);
});

it.each(['requirement', 'inclusion'] as const)('reports an invalid private decision linked to shared %s, including its successor', type => {
  const doc = sentinelEngagement();
  doc.delivery.acceptanceCriteria[0].tolerance = { required: false };
  const decision = doc.decisions[0];
  decision.shareable = false;
  decision.statement = 'PRIVATE decision';
  const contradiction = doc.discovery.contradictions[0];
  contradiction.state = 'resolved'; contradiction.decisionId = decision.id;
  doc.links.push({ id: 'link_' + hex(1040), kind: 'decided_by',
    from: { type, id: type === 'requirement' ? doc.scope.requirements[0].id : doc.scope.inclusions[0].id },
    to: { type: 'decision', id: decision.id } });
  const warning = 'Shared scope has an unresolved prerequisite requiring review';
  const gaps = () => projectBaseline(baselineOf(doc).baseline, 'external_review');
  expect(gaps().gaps).toEqual([]);
  decision.rationale = ' ';
  const invalid = gaps();
  expect(invalid.gaps).toEqual([warning]);
  expect(JSON.stringify(invalid)).not.toMatch(/PRIVATE decision|dec_00000001|contra_00000001/);
  decision.rationale = 'PRIVATE rationale'; decision.responsibleRole = '';
  expect(gaps().gaps).toEqual([warning]);
  decision.responsibleRole = 'lead';
  const successorId = 'dec_' + hex(1041);
  decision.supersededById = successorId;
  doc.decisions.push({ id: successorId, status: 'active', shareable: false, statement: 'PRIVATE successor', rationale: '', responsibleRole: 'lead', decidedAt: T0 });
  contradiction.decisionId = successorId;
  expect(gaps().gaps).toEqual([warning]);
  doc.decisions[1].rationale = 'PRIVATE successor rationale';
  expect(gaps().gaps).toEqual([]);
  doc.links.pop();
  doc.decisions[1].rationale = '';
  expect(gaps().gaps).toEqual([]);
});

it('reports a retired critical prerequisite of shared work while ignoring unknowns that block no stage', () => {
  const doc = sentinelEngagement();
  doc.delivery.acceptanceCriteria[0].tolerance = { required: false };
  const unknown = doc.scope.unknowns[0];
  unknown.status = 'retired';
  unknown.retiredReason = 'PRIVATE retirement';
  unknown.statement = 'PRIVATE retired prerequisite';
  doc.links.push({ id: 'link_' + hex(1022), kind: 'blocks', from: { type: 'unknown', id: unknown.id }, to: { type: 'requirement', id: doc.scope.requirements[0].id } });
  const warning = 'Shared scope has an unresolved prerequisite requiring review';
  const blocked = projectBaseline(baselineOf(doc).baseline, 'external_review');
  expect(blocked.gaps).toContain(warning);
  const blocks = buildScopeProposalBlocks(blocked, T0);
  for (const output of [renderMarkdown(blocks), renderHtmlDocument('Scope', [{ id: 'scope', heading: 'Scope', blocks }])]) {
    expect(output).toContain(warning);
    expect(output).not.toMatch(/PRIVATE retirement|PRIVATE retired prerequisite|unk_00000001/);
  }
  unknown.blocks = [];
  expect(projectBaseline(baselineOf(doc, 501).baseline, 'external_review').gaps).not.toContain(warning);
});

it('uses the stricter technical resolution rule for a linked critical unknown', () => {
  const doc = sentinelEngagement();
  doc.delivery.acceptanceCriteria[0].tolerance = { required: false };
  const unknown = doc.scope.unknowns[0];
  doc.links.push({ id: 'link_' + hex(1020), kind: 'blocks', from: { type: 'unknown', id: unknown.id }, to: { type: 'deliverable', id: doc.delivery.deliverables[0].id } });
  doc.scope.assumptions.push({ id: 'assm_' + hex(1021), status: 'active', statement: 'PRIVATE reviewed assumption', ownerRole: 'reviewer', condition: 'Until confirmed', reviewable: true });
  unknown.resolution = { kind: 'assumption', assumptionId: doc.scope.assumptions[0].id };
  unknown.blocks = ['business_review'];
  expect(projectBaseline(baselineOf(doc).baseline, 'external_review').gaps).toEqual([]);
  unknown.blocks = ['technical_handoff'];
  expect(projectBaseline(baselineOf(doc, 501).baseline, 'external_review').gaps).toEqual(['Shared scope has an unresolved prerequisite requiring review']);
});

it.each([
  ['blank title', '', 'integration_architect'],
  ['whitespace title', '  ', 'integration_architect'],
  ['blank responsible role', 'Integration design', ''],
  ['whitespace responsible role', 'Integration design', '  '],
] as const)('reports an incomplete shared deliverable with %s in external draft renderings', (_case, title, role) => {
  const doc = sentinelEngagement();
  doc.delivery.acceptanceCriteria[0].tolerance = { required: false };
  doc.delivery.deliverables[0].title = title;
  doc.delivery.deliverables[0].responsibleRole = role;
  const model = projectBaseline(baselineOf(doc).baseline, 'external_review');
  expect(model.gaps).toEqual(['1 shared deliverable awaits a title or responsible role']);
  const blocks = buildScopeProposalBlocks(model, T0);
  for (const output of [renderMarkdown(blocks), renderHtmlDocument('Scope', [{ id: 'scope', heading: 'Scope', blocks }])]) {
    expect(output).toContain('1 shared deliverable awaits a title or responsible role');
    expect(output).not.toContain('No open items in the shared scope.');
  }
  doc.delivery.deliverables[0].title = 'Integration design';
  doc.delivery.deliverables[0].responsibleRole = 'integration_architect';
  const complete = projectBaseline(baselineOf(doc, 501).baseline, 'external_review');
  expect(complete.gaps).toEqual([]);
});

it.each(['retired target', 'missing link'] as const)('reports an uncovered linked inclusion after its %s without exposing private targets', state => {
  const doc = sentinelEngagement();
  doc.delivery.acceptanceCriteria[0].tolerance = { required: false };
  const link = doc.links.find(l => l.kind === 'delivers');
  if (!link) throw new Error('fixture delivers link missing');
  if (state === 'retired target') {
    doc.delivery.deliverables.push({ id: 'del_' + hex(90), externalAlias: 'x-00000000005a', title: 'PRIVATE retired target', responsibleRole: 'PRIVATE owner', shareable: true, status: 'retired', retiredReason: 'PRIVATE retirement' });
    link.to.id = 'del_' + hex(90);
  } else doc.links = doc.links.filter(l => l !== link);
  const model = projectBaseline(baselineOf(doc).baseline, 'external_review');
  expect(model.gaps).toEqual(['1 shared inclusion has no shared deliverable']);
  expect(model.links).not.toContainEqual(expect.objectContaining({ kind: 'delivers' }));
  expect(JSON.stringify(model)).not.toMatch(/PRIVATE|del_0000005a|x-00000000005a/);
  doc.scope.inclusions[0].shareable = false;
  expect(projectBaseline(baselineOf(doc).baseline, 'external_review').gaps).toEqual([]);
});

it('reports an active private inclusion target only as an omitted dependency', () => {
  const doc = sentinelEngagement();
  doc.delivery.acceptanceCriteria[0].tolerance = { required: false };
  doc.delivery.deliverables.push({ id: 'del_' + hex(90), title: 'PRIVATE target', responsibleRole: 'PRIVATE owner', shareable: false, status: 'active' });
  const link = doc.links.find(l => l.kind === 'delivers');
  if (!link) throw new Error('fixture delivers link missing');
  link.to.id = 'del_' + hex(90);
  const model = projectBaseline(baselineOf(doc).baseline, 'external_review');
  expect(model.gaps).toEqual(['1 shared inclusion depends on an item not included in this review package']);
  expect(JSON.stringify(model)).not.toMatch(/PRIVATE|del_0000005a/);
});

it.each(['private', 'retired'] as const)('reports a generic gap for a shared acceptance criterion targeting a %s deliverable', state => {
  const doc = sentinelEngagement();
  doc.delivery.deliverables.push({ id: 'del_' + hex(90), externalAlias: 'x-00000000005a', title: 'PRIVATE target deliverable', responsibleRole: 'PRIVATE owner', shareable: state === 'retired',
    status: state === 'retired' ? 'retired' : 'active', ...(state === 'retired' ? { retiredReason: 'PRIVATE retirement' } : {}) });
  doc.delivery.acceptanceCriteria[0].deliverableId = 'del_' + hex(90);
  const model = projectBaseline(baselineOf(doc).baseline, 'external_review');
  expect(model.gaps).toContain('1 shared acceptance criterion targets an item not included in this review package');
  expect(model.acceptanceCriteria[0]).not.toHaveProperty('deliverableRefs');
  expect(JSON.stringify(model)).not.toMatch(/PRIVATE|del_0000005a|x-00000000005a/);
  doc.delivery.acceptanceCriteria[0].shareable = false;
  expect(projectBaseline(baselineOf(doc).baseline, 'external_review').gaps).not.toContain('1 shared acceptance criterion targets an item not included in this review package');
});

it.each(['', '   '])('reports a generic gap for a shared acceptance criterion with blank statement %j', statement => {
  const doc = sentinelEngagement();
  doc.delivery.acceptanceCriteria[0].statement = statement;
  doc.delivery.acceptanceCriteria[0].tolerance = { required: false };
  const model = projectBaseline(baselineOf(doc).baseline, 'external_review');
  expect(model.gaps).toEqual(['1 shared acceptance criterion awaits a statement']);
  const blocks = buildScopeProposalBlocks(model, T0);
  for (const output of [renderMarkdown(blocks), renderHtmlDocument('Scope', [{ id: 'scope', heading: 'Scope', blocks }])]) {
    expect(output).toContain('1 shared acceptance criterion awaits a statement');
    expect(output).not.toContain('No open items in the shared scope.');
    expect(output).not.toContain(SENTINELS.notes);
  }
  doc.delivery.acceptanceCriteria[0].statement = 'Golden cases pass for paid orders';
  expect(projectBaseline(baselineOf(doc, 501).baseline, 'external_review').gaps).toEqual([]);
});

it.each(['requirement', 'inclusion', 'outcome', 'exclusion', 'milestone', 'decision'] as const)('reports a blank shared %s text field as an external gap', type => {
  const doc = sentinelEngagement();
  doc.delivery.acceptanceCriteria[0].tolerance = { required: false };
  const setText = (value: string) => {
    switch (type) {
      case 'requirement': doc.scope.requirements[0].statement = value; break;
      case 'inclusion': doc.scope.inclusions[0].statement = value; break;
      case 'outcome': doc.scope.outcomes[0].statement = value; break;
      case 'exclusion': doc.scope.exclusions[0].statement = value; break;
      case 'milestone': doc.delivery.milestones[0].title = value; break;
      case 'decision': doc.decisions[0].statement = value; break;
    }
  };
  if (type === 'milestone') doc.delivery.milestones.push({ id: 'mile_' + hex(1), status: 'active', shareable: true, externalAlias: 'x-0000000000f1', title: 'Complete discovery' });
  setText('   ');
  const model = projectBaseline(baselineOf(doc).baseline, 'external_review');
  const gap = `1 shared ${type} awaits a ${type === 'milestone' ? 'title' : 'statement'}`;
  expect(model.gaps).toEqual([gap]);
  const blocks = [...buildDiscoveryBlocks(model, T0), ...buildScopeProposalBlocks(model, T0)];
  for (const output of [renderMarkdown(blocks), renderHtmlDocument('Review', [{ id: 'review', heading: 'Review', blocks }])]) {
    expect(output).toContain(gap); expect(output).not.toContain('No open items in the shared scope.'); expect(output).not.toContain(SENTINELS.notes);
  }
  setText('Completed shared term');
  expect(projectBaseline(baselineOf(doc, 501).baseline, 'external_review').gaps).toEqual([]);
});

it('shares a current decision selected value and covers changes in the audience digest', () => {
  const doc = sentinelEngagement(); doc.decisions[0].statement = ' '; doc.decisions[0].selectedValue = 'ERP <customer> owner';
  doc.delivery.acceptanceCriteria[0].tolerance = { required: false };
  const before = projectBaseline(baselineOf(doc).baseline, 'external_review');
  expect(before.decisions[0]).toMatchObject({ selectedValue: 'ERP <customer> owner' });
  expect(before.gaps).toEqual([]);
  doc.decisions[0].selectedValue = 'Storefront';
  const after = projectBaseline(baselineOf(doc).baseline, 'external_review');
  const fixedRef = (model: typeof before) => ({ ...model, baselineRef: 'x-000000000000' });
  expect(audienceProjectionDigest(fixedRef(after))).not.toBe(audienceProjectionDigest(fixedRef(before)));
});

it.each(['private', 'retired', 'superseded', 'revoked'] as const)('omits the selected value of a %s decision', state => {
  const doc = sentinelEngagement(); const decision = doc.decisions[0]; decision.selectedValue = 'PRIVATE selected value';
  if (state === 'private') decision.shareable = false;
  if (state === 'retired') { decision.status = 'retired'; decision.retiredReason = 'Retired'; }
  if (state === 'revoked') decision.revokedReason = 'Revoked';
  if (state === 'superseded') {
    decision.supersededById = 'dec_' + hex(2);
    doc.decisions.push({ id: decision.supersededById, status: 'active', shareable: false, statement: 'Replacement', rationale: 'Private', responsibleRole: 'lead', decidedAt: T0 });
  }
  const model = projectBaseline(baselineOf(doc).baseline, 'external_review');
  expect(model.decisions).toEqual([]);
  expect(JSON.stringify(model)).not.toContain('PRIVATE selected value');
});

it('counts uncovered shared requirements individually when another requirement has both shared and omitted deliverables', () => {
  const doc = sentinelEngagement();
  doc.scope.requirements.push({ id: 'req_' + hex(3), status: 'active', shareable: true, externalAlias: 'x-0000000000b3', statement: 'Another shared requirement', kind: 'business', sourceResponseIds: [] });
  doc.delivery.deliverables.push({ id: 'del_' + hex(2), status: 'active', shareable: false, title: SENTINELS.notes, responsibleRole: SENTINELS.ref });
  doc.links.push({ id: 'link_' + hex(10), kind: 'satisfied_by', from: { type: 'requirement', id: doc.scope.requirements[0].id }, to: { type: 'deliverable', id: 'del_' + hex(2) } });
  const model = projectBaseline(baselineOf(doc, 550).baseline, 'external_review');
  expect(model.gaps).toContain('1 shared requirement depends on an item not included in this review package');
  expect(model.gaps).toContain('1 shared requirement has no shared deliverable');
  for (const sentinel of Object.values(SENTINELS)) expect(JSON.stringify(model)).not.toContain(sentinel);
  // Omitted-only coverage gets the dependency summary, not a second uncovered count.
  doc.links = doc.links.filter(l => !(l.kind === 'satisfied_by' && l.to.id === 'del_' + hex(1)));
  const omittedOnly = projectBaseline(baselineOf(doc, 551).baseline, 'external_review');
  expect(omittedOnly.gaps).toEqual(model.gaps);
});

it.each(['superseded', 'revoked', 'revoked with blank reason'] as const)('omits a %s decision from the current shared contract and changes its audience digest', state => {
  const initial = sentinelEngagement(); const before = projectBaseline(baselineOf(initial).baseline, 'external_review');
  let changed = structuredClone(initial);
  if (state === 'superseded') {
    let n = 1500;
    const edited = applyEdit(initial, initial.revision.number, { op: 'supersede_decision', decisionId: initial.decisions[0].id,
      decision: { statement: 'PRIVATE replacement decision', rationale: SENTINELS.notes, responsibleRole: 'lead' } }, { newId: p => `${p}_${hex(n++)}`, now: () => T0 });
    if (!edited.ok) throw new Error(edited.message); changed = edited.document;
    expect(changed.decisions[0]).toMatchObject({ status: 'active', shareable: true });
    expect(changed.decisions[1].shareable).toBe(false);
  } else changed.decisions[0].revokedReason = state === 'revoked' ? 'PRIVATE withdrawal reason' : '';
  const after = projectBaseline(baselineOf(changed, 1505).baseline, 'external_review');
  expect(before.decisions).toHaveLength(1); expect(after.decisions).toEqual([]);
  expect(JSON.stringify(after)).not.toContain(initial.decisions[0].statement);
  expect(JSON.stringify(after)).not.toContain('PRIVATE');
  const fixedRef = (model: typeof before) => ({ ...model, baselineRef: 'x-000000000000' });
  expect(audienceProjectionDigest(fixedRef(after))).not.toBe(audienceProjectionDigest(fixedRef(before)));
});

it('shares only the current successor after supersession and an explicit sharing change', () => {
  const initial = sentinelEngagement(); let n = 1700;
  const deps = { newId: (p: string) => `${p}_${hex(n++)}`, now: () => T0 };
  const superseded = applyEdit(initial, initial.revision.number, { op: 'supersede_decision', decisionId: initial.decisions[0].id,
    decision: { statement: 'Current shared successor', rationale: 'PRIVATE rationale', responsibleRole: 'lead' } }, deps);
  if (!superseded.ok) throw new Error(superseded.message);
  const privateModel = projectBaseline(baselineOf(superseded.document, 1710).baseline, 'external_review');
  expect(privateModel.decisions).toEqual([]);
  const successorId = superseded.document.decisions[1].id;
  const shared = applyEdit(superseded.document, superseded.document.revision.number, { op: 'mark_shareable', type: 'decision', id: successorId, shareable: true }, deps);
  if (!shared.ok) throw new Error(shared.message);
  const model = projectBaseline(baselineOf(shared.document, 1711).baseline, 'external_review');
  expect(model.decisions).toEqual([{ ref: shared.document.decisions[1].externalAlias, statement: 'Current shared successor', decidedAt: T0 }]);
  expect(JSON.stringify(model)).not.toContain(initial.decisions[0].statement);
  expect(JSON.stringify(model)).not.toContain('PRIVATE');
  const fixedRef = (m: typeof model) => ({ ...m, baselineRef: 'x-000000000000' });
  expect(audienceProjectionDigest(fixedRef(model))).not.toBe(audienceProjectionDigest(fixedRef(privateModel)));
});

it('parses covered content back into a typed model', () => {
  const { baseline } = baselineOf();
  expect(CoveredContentSchema.safeParse(baseline.coveredContent).success).toBe(true);
});
it('external review projection contains only allowlisted shareable fields and aliases', () => {
  const { baseline, document } = baselineOf();
  const model = projectBaseline(baseline, 'external_review');
  const json = JSON.stringify(model);
  for (const sentinel of Object.values(SENTINELS)) expect(json).not.toContain(sentinel);
  expect(json).not.toContain(document.engagementId); expect(json).not.toMatch(/\b(req|del|dec|ac|inc|exc|out|bl)_[0-9a-f]{8}\b/);
  expect(json).not.toContain(baseline.id); expect(json).not.toContain(baseline.digest);
  expect(model).toMatchObject({ audience: 'external_review', profile: 'integration_design', baselineRef: baseline.externalRef, title: 'Engagement scope review', purpose: 'Review the shared scope and delivery terms.' });
  expect(model.requirements).toEqual([{ ref: 'x-0000000000a1', statement: 'Paid orders create ERP sales orders with the external key', kind: 'integration' }]);
  expect(model.deliverables).toEqual([{ ref: 'x-0000000000d1', title: 'Order-to-sales-order integration design', responsibleRole: 'integration_architect' }]);
  expect(model.decisions).toEqual([{ ref: 'x-0000000000e1', statement: 'ERP owns the customer record', decidedAt: T0 }]);
  expect(model.acceptanceCriteria).toEqual([{ ref: 'x-0000000000c1', statement: 'Golden cases pass for paid orders', deliverableRefs: ['x-0000000000d1'], tolerance: { required: true } }]);
  expect(model.links).toEqual([{ kind: 'delivers', from: 'x-00000000ff02', to: 'x-0000000000d1' }, { kind: 'satisfied_by', from: 'x-0000000000a1', to: 'x-0000000000d1' }]); // Codex B1: the shared inclusion-to-deliverable relationship is part of the shared scope contract
  expect(model.internal).toBeUndefined();
  expect(model.gaps).toEqual(['1 acceptance criterion awaits a tolerance value']);
});
it('carries the shareable tolerance term into the audience contract and digest (Codex R14)', () => {
  const doc = sentinelEngagement(); doc.delivery.acceptanceCriteria[0].tolerance = { required: true, value: '0.01 minor units' };
  const first = baselineOf(doc); const a = projectBaseline(first.baseline, 'external_review');
  expect(a.acceptanceCriteria[0].tolerance).toEqual({ required: true, value: '0.01 minor units' });
  const changed = structuredClone(doc); changed.delivery.acceptanceCriteria[0].tolerance = { required: true, value: '10000 minor units' };
  const second = freeze(changed, { newId: p => `${p}_${hex(501)}`, now: () => T0 }); const b = projectBaseline(second.baseline, 'external_review');
  const fixedRef = (m: ReturnType<typeof projectBaseline>) => ({ ...m, baselineRef: 'x-000000000000' }); // hold the random baseline reference fixed to isolate term coverage
  expect(audienceProjectionDigest(fixedRef(a))).not.toBe(audienceProjectionDigest(fixedRef(b)));
  const unshared = structuredClone(doc); unshared.delivery.acceptanceCriteria[0].shareable = false;
  expect(projectBaseline(freeze(unshared, { newId: p => `${p}_${hex(502)}`, now: () => T0 }).baseline, 'external_review').acceptanceCriteria).toEqual([]);
});
it('internal projection carries the full covered content, master digest and internal record IDs', () => {
  const { baseline } = baselineOf();
  const model = projectBaseline(baseline, 'internal_full');
  expect(model.baselineRef).toBe(baseline.id); expect(model.internal?.masterDigest).toBe(baseline.digest);
  expect(model.title).toBe('Synthetic order-to-cash assurance');
  expect(model.purpose).toBe('Every paid order is invoiced in the ERP within 24h');
  expect(JSON.stringify(model)).toContain(SENTINELS.notes);
});
it('fails closed on a shareable record without a persisted alias: the commit refuses the baseline, and the projection refuses a baseline that carries one anyway without mutating it', () => {
  const doc = sentinelEngagement(); delete doc.scope.outcomes[0].externalAlias; doc.scope.outcomes[0].shareable = true;
  const refused = createBaseline(doc, { newId: p => `${p}_${hex(700)}`, now: () => T0 }); // P2A validateReferences: shareable implies a persisted alias (executing the suites showed the unguarded document reaching the projection as an uncaught error)
  expect(refused.ok).toBe(false); if (refused.ok === true) return; expect(refused.message).toContain('outcome out_00000001 is shareable but has no external alias');
  const { baseline } = baselineOf(); const stripped = structuredClone(baseline); delete (stripped.coveredContent as { scope: { outcomes: { externalAlias?: string }[] } }).scope.outcomes[0].externalAlias; const before = JSON.stringify(stripped); // defence in depth: a hand-built baseline record
  expect(() => projectBaseline(stripped, 'external_review')).toThrow(ProjectionError);
  expect(JSON.stringify(stripped)).toBe(before);
});
it('audience digest is stable across regeneration time and audience-specific, and changes with sharing classification', () => {
  const { baseline, document } = baselineOf();
  const a = audienceProjectionDigest(projectBaseline(baseline, 'external_review'));
  expect(a).toBe(audienceProjectionDigest(projectBaseline(structuredClone(baseline), 'external_review')));
  expect(a).not.toBe(audienceProjectionDigest(projectBaseline(baseline, 'internal_full')));
  const reclassified = structuredClone(document); reclassified.scope.requirements[0].shareable = false;
  const second = baselineOf(reclassified, 501).baseline;
  expect(audienceProjectionDigest(projectBaseline(second, 'external_review'))).not.toBe(a);
  const omitted = structuredClone(document); omitted.delivery.deliverables[0].shareable = false;
  const model = projectBaseline(baselineOf(omitted, 502).baseline, 'external_review');
  expect(model.gaps).toContain('1 shared requirement depends on an item not included in this review package');
  expect(JSON.stringify(model)).not.toContain('Order-to-sales-order integration design');
});
it('projects each allowed shared relationship by typed endpoint and never exposes a link to an omitted, retired or private endpoint (Codex B1)', () => {
  const external = (doc: ReturnType<typeof sentinelEngagement>, n: number) => projectBaseline(baselineOf(doc, n).baseline, 'external_review');
  const delivers = { kind: 'delivers', from: 'x-00000000ff02', to: 'x-0000000000d1' }; const satisfied = { kind: 'satisfied_by', from: 'x-0000000000a1', to: 'x-0000000000d1' };
  expect(external(sentinelEngagement(), 510).links).toEqual([delivers, satisfied]);
  const privateInclusion = sentinelEngagement(); privateInclusion.scope.inclusions[0].shareable = false; // its persisted alias stays in the record and must not surface
  const m1 = external(privateInclusion, 511); expect(m1.links).toEqual([satisfied]); expect(JSON.stringify(m1)).not.toContain('x-00000000ff02');
  const retiredInclusion = sentinelEngagement(); Object.assign(retiredInclusion.scope.inclusions[0], { status: 'retired', retiredReason: 'dropped from scope' });
  const m2 = external(retiredInclusion, 512); expect(m2.links).toEqual([satisfied]); expect(JSON.stringify(m2)).not.toContain('x-00000000ff02');
  const privateDeliverable = sentinelEngagement(); privateDeliverable.delivery.deliverables[0].shareable = false;
  const m3 = external(privateDeliverable, 513); expect(m3.links).toEqual([]); expect(JSON.stringify(m3)).not.toContain('x-0000000000d1');
  expect(m3.gaps).toEqual(expect.arrayContaining(['1 shared requirement depends on an item not included in this review package', '1 shared inclusion depends on an item not included in this review package']));
  const retiredDeliverable = sentinelEngagement(); Object.assign(retiredDeliverable.delivery.deliverables[0], { status: 'retired', retiredReason: 'superseded' });
  expect(external(retiredDeliverable, 514).links).toEqual([]);
});
it('resolves link endpoints and aliases by record type, never by a bare ID shared across types (Codex B1)', () => {
  const collide = sentinelEngagement(); // IDs are unique only within a type: a requirement may carry the inclusion's ID
  collide.scope.requirements.push({ id: 'inc_' + hex(1), status: 'active', shareable: true, externalAlias: 'x-0000000000b7', statement: 'Requirement whose id equals the inclusion id', kind: 'business', sourceResponseIds: [] });
  const shared = projectBaseline(baselineOf(collide, 520).baseline, 'external_review');
  expect(shared.links).toEqual([{ kind: 'delivers', from: 'x-00000000ff02', to: 'x-0000000000d1' }, { kind: 'satisfied_by', from: 'x-0000000000a1', to: 'x-0000000000d1' }]); // the inclusion's alias, not the same-ID requirement's
  const hidden = structuredClone(collide); hidden.scope.inclusions[0].shareable = false;
  const model = projectBaseline(baselineOf(hidden, 521).baseline, 'external_review');
  expect(model.links).toEqual([{ kind: 'satisfied_by', from: 'x-0000000000a1', to: 'x-0000000000d1' }]); // a shared same-ID requirement does not make the private inclusion's link shareable
  expect(JSON.stringify(model)).not.toContain('x-00000000ff02');
});
it('changes the external audience digest when a shared relationship changes (Codex B1)', () => {
  const fixedRef = (m: ReturnType<typeof projectBaseline>) => ({ ...m, baselineRef: 'x-000000000000' });
  const linked = projectBaseline(baselineOf(sentinelEngagement(), 530).baseline, 'external_review');
  const unlinkedDoc = sentinelEngagement(); unlinkedDoc.links = unlinkedDoc.links.filter(l => l.kind !== 'delivers');
  const unlinked = projectBaseline(baselineOf(unlinkedDoc, 531).baseline, 'external_review');
  expect(audienceProjectionDigest(fixedRef(linked))).not.toBe(audienceProjectionDigest(fixedRef(unlinked)));
});
it('ignores links whose endpoint types do not match their shared kind in a hand-built baseline, for both links and gap summaries (Codex B1, defence in depth)', () => {
  const { baseline } = baselineOf(sentinelEngagement(), 540); // a committed baseline cannot hold these links (P2A LINK_RULES); the projection must not rely on that
  const forged = structuredClone(baseline); const c = forged.coveredContent as { links: unknown[]; delivery: { deliverables: unknown[] } };
  c.delivery.deliverables.push({ id: 'del_' + hex(2), status: 'active', shareable: false, title: 'Private deliverable', responsibleRole: 'ops' });
  c.links.push({ id: 'link_' + hex(20), kind: 'satisfied_by', from: { type: 'inclusion', id: 'inc_' + hex(1) }, to: { type: 'deliverable', id: 'del_' + hex(1) } }); // shared endpoints, wrong source type for the kind
  c.links.push({ id: 'link_' + hex(21), kind: 'satisfied_by', from: { type: 'inclusion', id: 'req_' + hex(1) }, to: { type: 'deliverable', id: 'del_' + hex(2) } }); // same id as the shared requirement, pointing at a private deliverable
  forged.digest = digestCanonical(forged.coveredContent);
  const model = projectBaseline(forged, 'external_review');
  expect(model.links).toEqual([{ kind: 'delivers', from: 'x-00000000ff02', to: 'x-0000000000d1' }, { kind: 'satisfied_by', from: 'x-0000000000a1', to: 'x-0000000000d1' }]);
  expect(model.gaps.join('\n')).not.toContain('shared requirement depends on');
  expect(JSON.stringify(model)).not.toContain('Private deliverable');
});

type Content = ReturnType<typeof CoveredContentSchema.parse>;
function handBuilt(mutate: (baseline: BaselineRecord, content: Content) => void): BaselineRecord {
  const baseline = structuredClone(baselineOf().baseline);
  const content = baseline.coveredContent as Content;
  mutate(baseline, content);
  baseline.digest = digestCanonical(content);
  return baseline;
}
function expectExternalRefusal(baseline: BaselineRecord, audience: Parameters<typeof projectBaseline>[1] = 'external_review'): void {
  expect(() => projectBaseline(baseline, audience)).toThrow(ProjectionError);
  try { projectBaseline(baseline, audience); } catch (error) {
    expect(error).toMatchObject({ name: 'ProjectionError', message: 'The baseline cannot be projected for this audience.' });
    const diagnostic = String(error) + JSON.stringify(error);
    for (const sentinel of Object.values(SENTINELS)) expect(diagnostic).not.toContain(sentinel);
    expect(diagnostic).not.toContain(baseline.id);
    expect(diagnostic).not.toContain('req_00000001');
  }
}
it('refuses direct projection of stale covered content before producing a model', () => {
  const baseline = structuredClone(baselineOf().baseline);
  (baseline.coveredContent as Content).scope.requirements[0].statement = SENTINELS.notes;
  expectExternalRefusal(baseline);
  expect(() => projectBaseline(baseline, 'internal_full')).toThrow(ProjectionError);
});
it.each([
  ['invalid baseline id', (b: BaselineRecord) => { b.id = SENTINELS.notes; }],
  ['unknown baseline field', (b: BaselineRecord) => { Object.assign(b, { privateField: SENTINELS.notes }); }],
  ['mismatched profile', (b: BaselineRecord) => { b.profile = 'business_only'; }],
  ['malformed external ref', (b: BaselineRecord) => { b.externalRef = SENTINELS.notes; }],
  ['colliding baseline ref', (b: BaselineRecord) => { b.externalRef = 'x-0000000000a1'; }],
  ['duplicate external aliases', (_b: BaselineRecord, c: Content) => { c.delivery.deliverables[0].externalAlias = c.scope.requirements[0].externalAlias; }],
  ['private alias collision', (_b: BaselineRecord, c: Content) => { c.scope.requirements[1].externalAlias = c.scope.requirements[0].externalAlias; }],
  ['duplicate typed IDs', (_b: BaselineRecord, c: Content) => { c.scope.requirements.push({ ...c.scope.requirements[0], externalAlias: 'x-000000000099' }); }],
  ['duplicate private typed IDs', (_b: BaselineRecord, c: Content) => { c.technical.systems.push({ ...c.technical.systems[0] }); }],
  ['missing persisted alias', (_b: BaselineRecord, c: Content) => { delete c.scope.requirements[0].externalAlias; }],
  ['malformed covered content', (_b: BaselineRecord, c: Content) => { Object.assign(c.context, { [SENTINELS.notes]: SENTINELS.url }); }],
  ['malformed attachment digest', (_b: BaselineRecord, c: Content) => { c.attachmentDigests.push({ id: 'att_00000001', kind: 'raw_v1_import', sha256: SENTINELS.notes }); }],
] as const)('refuses digest-valid hand-built baselines with %s without private diagnostics', (_name, mutate) => {
  expectExternalRefusal(handBuilt(mutate));
});
it('validates the audience discriminator at the public projection boundary', () => {
  expectExternalRefusal(baselineOf().baseline, SENTINELS.notes as 'external_review');
});
it('P-P2B-1: audience digest isolates confidential fields', () => {
  const baseline = handBuilt((_b, c) => {
    c.context.title = SENTINELS.notes; c.context.purpose = SENTINELS.url;
    c.scope.requirements[1].externalAlias = 'x-000000000098';
    c.links.push({ id: 'link_00000099', kind: 'satisfied_by', from: { type: 'requirement', id: c.scope.requirements[1].id }, to: { type: 'deliverable', id: c.delivery.deliverables[0].id } });
    c.attachmentDigests.push({ id: 'att_00000001', kind: 'raw_v1_import', sha256: 'a'.repeat(64) });
  });
  const projected = projectBaseline(baseline, 'external_review');
  expect(JSON.stringify(projected)).not.toContain('x-000000000098');
  expect(JSON.stringify(projected)).not.toContain('att_00000001');
  expect(projected.links).toHaveLength(2); // the private linked requirement adds no public relationship
  for (const sentinel of Object.values(SENTINELS)) expect(JSON.stringify(projected)).not.toContain(sentinel);
  const privateChange = structuredClone(baseline);
  const c = privateChange.coveredContent as Content;
  c.context.title = 'Changed private title'; c.context.purpose = 'Changed private purpose';
  c.discovery.interviewNotes = 'Changed private notes';
  c.attachmentDigests[0].sha256 = 'b'.repeat(64);
  privateChange.digest = digestCanonical(c);
  const digest = audienceProjectionDigest(projected);
  expect(audienceProjectionDigest(projectBaseline(privateChange, 'external_review'))).toBe(digest);
  c.scope.requirements[0].statement = 'Changed permitted scope';
  privateChange.digest = digestCanonical(c);
  expect(audienceProjectionDigest(projectBaseline(privateChange, 'external_review'))).not.toBe(digest);
  expect(projectBaseline(baseline, 'internal_full')).toMatchObject({ title: SENTINELS.notes, purpose: SENTINELS.url });
});
