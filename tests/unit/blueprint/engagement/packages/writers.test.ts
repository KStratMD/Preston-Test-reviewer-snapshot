import { createHash } from 'node:crypto';
import { renderMarkdown } from '../../../../../src/blueprint/engagement/packages/markdownWriter';
import { renderHtmlDocument, PACKAGE_STYLESHEET, PACKAGE_STYLESHEET_CSP_HASH } from '../../../../../src/blueprint/engagement/packages/htmlWriter';
import { buildDiscoveryBlocks, buildScopeProposalBlocks, buildTechnicalHandoffBlocks, type Block } from '../../../../../src/blueprint/engagement/packages/blocks';
import { projectBaseline } from '../../../../../src/blueprint/engagement/packages/projection';
import { syntheticEngagement, hex, T0 } from '../fixtures';
import { freeze } from '../freeze';
import { execFileSync } from 'node:child_process';
import { SENTINELS, sentinelEngagement, sentinelV1 } from './sentinels';
import { digestCanonical } from '../../../../../src/blueprint/engagement/canonical';
import { applyEdit } from '../../../../../src/blueprint/engagement/authoring';
import { importRawV1 } from '../../../../../src/blueprint/engagement/interchange/v1Import';

const cellMarkup = (html: string) => html.replace(/<td data-label="[^"<>]*">/g, '<td>');

it('renders the current customer reference in internal Discovery without sharing it externally', () => {
  const doc = syntheticEngagement();
  doc.context.customerRef = 'PRIVATE current <customer> ref';
  const deps = { newId: (p: string) => `${p}_${hex(1017)}`, now: () => T0 };
  const { baseline } = freeze(doc, deps);
  const internal = buildDiscoveryBlocks(projectBaseline(baseline, 'internal_full'), T0);
  const current = internal.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Current customer reference'));
  expect(current?.rows[0]).toEqual(['PRIVATE current <customer> ref']);
  for (const output of [rendered(renderMarkdown(internal)).text, rendered(renderHtmlDocument('Discovery', [{ id: 'discovery', heading: 'Discovery', blocks: internal }])).text]) expect(output).toContain('PRIVATE current <customer> ref');
  const external = buildDiscoveryBlocks(projectBaseline(baseline, 'external_review'), T0);
  expect(renderMarkdown(external) + renderHtmlDocument('Discovery', [{ id: 'discovery', heading: 'Discovery', blocks: external }])).not.toContain('PRIVATE current');
});

it('keeps coverage justification beside a retired deliverable link in the internal matrix', () => {
  const doc = syntheticEngagement();
  doc.scope.requirements[0].coverageJustification = 'PRIVATE acceptance by manual reconciliation';
  const deliverable = doc.delivery.deliverables[0];
  const deps = { newId: (p: string) => `${p}_${hex(1018)}`, now: () => T0 };
  const retired = applyEdit(doc, doc.revision.number, { op: 'retire_record', type: 'deliverable', id: deliverable.id, reason: 'PRIVATE withdrawn' }, deps);
  if (!retired.ok) throw new Error(retired.message);
  const { baseline } = freeze(retired.document, deps);
  const internal = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'internal_full'), T0);
  const matrix = internal.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Requirement') && b.headers.includes('Delivered by'));
  expect(matrix?.rows[0][matrix.headers.indexOf('Delivered by')]).toContain('retired: PRIVATE withdrawn');
  expect(matrix?.rows[0][matrix.headers.indexOf('Coverage justification')]).toBe('PRIVATE acceptance by manual reconciliation');
  for (const output of [rendered(renderMarkdown(internal)).text, rendered(renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks: internal }])).text]) {
    expect(output).toContain('retired: PRIVATE withdrawn');
    expect(output).toContain('PRIVATE acceptance by manual reconciliation');
  }
  const external = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'external_review'), T0);
  expect(renderMarkdown(external) + renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks: external }])).not.toContain('PRIVATE');
});

it('labels a retired deliverable referenced by an internal acceptance criterion', () => {
  const doc = syntheticEngagement(); const id = doc.delivery.deliverables[0].id;
  const deps = { newId: (p: string) => `${p}_${hex(980)}`, now: () => T0 };
  const retired = applyEdit(doc, doc.revision.number, { op: 'retire_record', type: 'deliverable', id, reason: 'PRIVATE withdrawn deliverable' }, deps);
  if (!retired.ok) throw new Error(retired.message);
  const { baseline } = freeze(retired.document, deps);
  const internal = buildScopeProposalBlocks(projectBaseline(baseline, 'internal_full'), T0);
  const acceptance = internal.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Criterion'));
  expect(acceptance?.rows[0][acceptance.headers.indexOf('Deliverable')]).toContain('retired: PRIVATE withdrawn deliverable');
  for (const output of [rendered(renderMarkdown(internal)).text, rendered(renderHtmlDocument('Scope', [{ id: 'scope', heading: 'Scope', blocks: internal }])).text]) expect(output).toContain('retired: PRIVATE withdrawn deliverable');
  const external = buildScopeProposalBlocks(projectBaseline(baseline, 'external_review'), T0);
  expect(renderMarkdown(external) + renderHtmlDocument('Scope', [{ id: 'scope', heading: 'Scope', blocks: external }])).not.toContain('PRIVATE withdrawn deliverable');
});

it('labels references to retired systems and objects in the internal technical handoff', () => {
  const doc = syntheticEngagement(); const system = doc.technical.systems[0]; const object = doc.technical.objects[0];
  system.legacy = { alias: 'shopfront', index: 0, refs: {} };
  object.legacy = { alias: 'order', index: 0, refs: {} };
  doc.technical.objects[1].systemId = system.id;
  let n = 981; const deps = { newId: (p: string) => `${p}_${hex(n++)}`, now: () => T0 };
  let current = doc;
  for (const [type, id, reason] of [['system', system.id, 'PRIVATE retired system'], ['object', object.id, 'PRIVATE retired object']] as const) {
    const result = applyEdit(current, current.revision.number, { op: 'retire_record', type, id, reason }, deps);
    if (!result.ok) throw new Error(result.message);
    current = result.document;
  }
  const { baseline } = freeze(current, deps);
  const internal = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'internal_full'), T0);
  const transport = internal.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Squire role'));
  const objects = internal.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Key fields'));
  const mapping = internal.find((b): b is Extract<Block, { kind: 'heading' }> => b.kind === 'heading' && b.text.startsWith('Mapping '));
  expect(transport?.rows[0][1]).toContain('retired: PRIVATE retired system');
  expect(objects?.rows.some(row => row.includes('shopfront (retired: PRIVATE retired system)'))).toBe(true);
  expect(mapping?.text).toContain('order (retired: PRIVATE retired object)');
  for (const output of [rendered(renderMarkdown(internal)).text, rendered(renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks: internal }])).text]) {
    expect(output).toContain('retired: PRIVATE retired system'); expect(output).toContain('retired: PRIVATE retired object');
  }
  const external = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'external_review'), T0);
  expect(renderMarkdown(external) + renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks: external }])).not.toContain('PRIVATE retired');
});

it('disambiguates internal handoff labels when bindings switch between duplicate legacy aliases', async () => {
  let n = 995; const deps = { newId: (p: string) => `${p}_${hex(n++)}`, now: () => T0 };
  const spec = sentinelV1();
  spec.systems.push({ ...spec.systems[0] });
  spec.objects.push({ ...spec.objects[0] });
  const imported = await importRawV1(JSON.stringify(spec), deps);
  if (!imported.ok) throw new Error(imported.errors.join('; '));
  const systems = imported.document.technical.systems;
  const objects = imported.document.technical.objects;
  const read = (doc: typeof imported.document) => {
    const blocks = buildTechnicalHandoffBlocks(projectBaseline(freeze(doc, deps).baseline, 'internal_full'), T0);
    const objectTable = blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Key fields'));
    const mapping = blocks.find((b): b is Extract<Block, { kind: 'heading' }> => b.kind === 'heading' && b.text.startsWith('Mapping '));
    if (!objectTable || !mapping) throw new Error('missing internal technical references');
    return { system: objectTable.rows[0][1], mapping: mapping.text, outputs: [rendered(renderMarkdown(blocks)).text, rendered(renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks }])).text] };
  };
  const before = read(imported.document);
  const edited = structuredClone(imported.document);
  edited.technical.objects[0].systemId = systems.at(-1)?.id;
  edited.technical.mappings[0].sourceObjectId = objects.at(-1)?.id;
  const after = read(edited);
  expect(before.system).toBe(`shopify (${systems[0].id})`);
  expect(after.system).toBe(`shopify (${systems.at(-1)?.id})`);
  expect(before.mapping).toContain(`order (${objects[0].id})`);
  expect(after.mapping).toContain(`order (${objects.at(-1)?.id})`);
  for (const output of before.outputs) { expect(output).toContain(before.system); expect(output).toContain(`order (${objects[0].id})`); }
  for (const output of after.outputs) { expect(output).toContain(after.system); expect(output).toContain(`order (${objects.at(-1)?.id})`); }
  const external = buildTechnicalHandoffBlocks(projectBaseline(freeze(edited, deps).baseline, 'external_review'), T0);
  expect(renderMarkdown(external) + renderHtmlDocument('External', [{ id: 'external', heading: 'External', blocks: external }])).not.toContain(systems.at(-1)?.id);
});

it('disambiguates duplicate imported consumer and tested-by mapping targets after link edits', async () => {
  let n = 1010; const deps = { newId: (p: string) => `${p}_${hex(n++)}`, now: () => T0 };
  const spec = sentinelV1();
  spec.systems.push({ ...spec.systems[0] });
  spec.mappings.push({ ...spec.mappings[0] });
  const imported = await importRawV1(JSON.stringify(spec), deps);
  if (!imported.ok) throw new Error(imported.errors.join('; '));
  const doc = imported.document;
  const [firstSystem, secondSystem] = doc.technical.systems.filter(s => s.legacy?.alias === 'shopify');
  const [firstMapping, secondMapping] = doc.technical.mappings.filter(m => m.legacy?.alias === spec.mappings[0].id);
  if (!firstSystem || !secondSystem || !firstMapping || !secondMapping) throw new Error('missing duplicate imported targets');
  doc.scope.requirements.push({ ...syntheticEngagement().scope.requirements[0], id: 'req_' + hex(1010) });
  doc.links.push({ id: 'link_' + hex(1010), kind: 'tested_by', from: { type: 'requirement', id: doc.scope.requirements[0].id }, to: { type: 'mapping', id: firstMapping.id } });
  const read = (current: typeof doc) => {
    const blocks = buildTechnicalHandoffBlocks(projectBaseline(freeze(current, deps).baseline, 'internal_full'), T0);
    const ownership = blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Conflict policy'));
    const matrix = blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Tested by mapping'));
    if (!ownership || !matrix) throw new Error('missing internal target tables');
    return { consumer: ownership.rows[1][2], mapping: matrix.rows[0][1], outputs: [rendered(renderMarkdown(blocks)).text, rendered(renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks }])).text] };
  };
  const before = read(doc);
  const edited = structuredClone(doc);
  edited.technical.ownership[1].consumerSystemIds = [secondSystem.id];
  edited.links[edited.links.length - 1].to.id = secondMapping.id;
  const after = read(edited);
  expect(before.consumer).toContain(`shopify (${firstSystem.id})`);
  expect(after.consumer).toContain(`shopify (${secondSystem.id})`);
  expect(before.mapping).toContain(`${spec.mappings[0].id} (${firstMapping.id})`);
  expect(after.mapping).toContain(`${spec.mappings[0].id} (${secondMapping.id})`);
  for (const output of before.outputs) { expect(output).toContain(before.consumer); expect(output).toContain(before.mapping); }
  for (const output of after.outputs) { expect(output).toContain(after.consumer); expect(output).toContain(after.mapping); }
});

it('disambiguates acceptance targets with duplicate deliverable titles', () => {
  const doc = syntheticEngagement();
  const first = doc.delivery.deliverables[0];
  const second = { ...first, id: 'del_' + hex(1011), responsibleRole: 'different_role', externalAlias: 'x-0000000000d2' };
  doc.delivery.deliverables.push(second);
  const deps = { newId: (p: string) => `${p}_${hex(1012)}`, now: () => T0 };
  const read = (current: typeof doc) => {
    const model = projectBaseline(freeze(current, deps).baseline, 'internal_full');
    const blocks = buildScopeProposalBlocks(model, T0);
    const technical = buildTechnicalHandoffBlocks(model, T0);
    const acceptance = blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Criterion'));
    const matrix = technical.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Tested by mapping'));
    if (!acceptance || !matrix) throw new Error('missing target tables');
    return { target: acceptance.rows[0][2], technicalTarget: matrix.rows[0][2], outputs: [rendered(renderMarkdown(blocks)).text, rendered(renderHtmlDocument('Scope', [{ id: 'scope', heading: 'Scope', blocks }])).text, rendered(renderMarkdown(technical)).text, rendered(renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks: technical }])).text] };
  };
  const before = read(doc);
  const edited = structuredClone(doc);
  edited.delivery.acceptanceCriteria[0].deliverableId = second.id;
  const satisfiedBy = edited.links.find(link => link.kind === 'satisfied_by');
  if (!satisfiedBy) throw new Error('missing requirement link');
  satisfiedBy.to.id = second.id;
  const after = read(edited);
  expect(before.target).toBe(`${first.title} (${first.id})`);
  expect(after.target).toBe(`${second.title} (${second.id})`);
  expect(before.technicalTarget).toBe(before.target);
  expect(after.technicalTarget).toBe(after.target);
  for (const output of before.outputs) expect(output).toContain(before.target);
  for (const output of after.outputs) expect(output).toContain(after.target);
});

it('shows stable question IDs when duplicate prompts have different response bindings', () => {
  const doc = syntheticEngagement();
  const first = doc.discovery.questions[0];
  const second = { ...first, id: 'q_' + hex(1013) };
  doc.discovery.questions.push(second);
  const deps = { newId: (p: string) => `${p}_${hex(1014)}`, now: () => T0 };
  const read = (current: typeof doc) => {
    const blocks = buildDiscoveryBlocks(projectBaseline(freeze(current, deps).baseline, 'internal_full'), T0);
    const questions = blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Applicability'));
    const responses = blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Respondent'));
    if (!questions || !responses) throw new Error('missing discovery tables');
    return { questions, responses, outputs: [rendered(renderMarkdown(blocks)).text, rendered(renderHtmlDocument('Discovery', [{ id: 'discovery', heading: 'Discovery', blocks }])).text] };
  };
  const before = read(doc);
  const edited = structuredClone(doc);
  edited.discovery.responses[0].questionId = second.id;
  const after = read(edited);
  expect(before.questions.rows.map(row => row[0])).toEqual([first.id, second.id]);
  expect(before.responses.rows[0]).toContain(first.id);
  expect(after.responses.rows[0]).toContain(second.id);
  for (const output of before.outputs) expect(output).toContain(first.id);
  for (const output of after.outputs) expect(output).toContain(second.id);
});

it('renders the question binding of a contradiction in both internal formats', () => {
  const doc = syntheticEngagement(); const first = doc.discovery.questions[0];
  const second = { ...first, id: 'q_' + hex(1015), text: 'Which process owns the exception?' };
  doc.discovery.questions.push(second);
  const contradiction = doc.discovery.contradictions[0];
  const deps = { newId: (p: string) => `${p}_${hex(1016)}`, now: () => T0 };
  const render = (current: typeof doc) => {
    const blocks = buildDiscoveryBlocks(projectBaseline(freeze(current, deps).baseline, 'internal_full'), T0);
    const table = blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Responses') && b.headers.includes('Decision'));
    if (!table) throw new Error('Contradictions table missing');
    return { question: table.rows[0][table.headers.indexOf('Question ID')], markdown: renderMarkdown(blocks), html: renderHtmlDocument('Discovery', [{ id: 'discovery', heading: 'Discovery', blocks }]) };
  };
  const before = render(doc);
  const edited = structuredClone(doc); edited.discovery.contradictions[0].questionId = second.id;
  const after = render(edited);
  expect(before.question).toBe(first.id); expect(after.question).toBe(second.id);
  expect(before.markdown).toContain(`| ${contradiction.id} | ${first.id} |`);
  expect(after.markdown).toContain(`| ${contradiction.id} | ${second.id} |`);
  expect(cellMarkup(before.html)).toContain(`<td>${contradiction.id}</td><td>${first.id}</td>`);
  expect(cellMarkup(after.html)).toContain(`<td>${contradiction.id}</td><td>${second.id}</td>`);
});

it('labels retired requirement matrix targets with their retirement reasons', () => {
  const doc = syntheticEngagement(); let n = 970;
  const deps = { newId: (p: string) => `${p}_${hex(n++)}`, now: () => T0 };
  let current = doc;
  for (const [type, id, reason] of [
    ['mapping', doc.technical.mappings[0].id, 'PRIVATE mapping retired'],
    ['deliverable', doc.delivery.deliverables[0].id, 'PRIVATE deliverable retired'],
  ] as const) {
    const result = applyEdit(current, current.revision.number, { op: 'retire_record', type, id, reason }, deps);
    if (!result.ok) throw new Error(result.message);
    current = result.document;
  }
  const { baseline } = freeze(current, deps);
  const internal = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'internal_full'), T0);
  const matrix = internal.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Tested by mapping'));
  expect(matrix?.rows[0][1]).toContain('retired: PRIVATE mapping retired');
  expect(matrix?.rows[0][2]).toContain('retired: PRIVATE deliverable retired');
  for (const output of [rendered(renderMarkdown(internal)).text, rendered(renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks: internal }])).text]) {
    expect(output).toContain('retired: PRIVATE mapping retired');
    expect(output).toContain('retired: PRIVATE deliverable retired');
  }
  const external = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'external_review'), T0);
  expect(renderMarkdown(external) + renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks: external }])).not.toContain('PRIVATE mapping retired');
});

it('keeps an internal option linked to the selected recorded decision', () => {
  const doc = syntheticEngagement();
  const first = 'dec_' + hex(951); const second = 'dec_' + hex(952);
  for (const id of [first, second]) doc.decisions.push({ id, status: 'active', shareable: false, statement: `PRIVATE decision ${id}`, rationale: 'Synthetic rationale', responsibleRole: 'lead', decidedAt: T0 });
  doc.scope.options.push({ id: 'opt_' + hex(951), status: 'active', statement: 'PRIVATE option', decisionId: first });
  const render = (decisionId: string) => {
    const variant = structuredClone(doc); variant.scope.options[0].decisionId = decisionId;
    const { baseline } = freeze(variant, { newId: p => `${p}_${hex(953)}`, now: () => T0 });
    const blocks = buildScopeProposalBlocks(projectBaseline(baseline, 'internal_full'), T0);
    return { markdown: rendered(renderMarkdown(blocks)).text, html: rendered(renderHtmlDocument('Scope', [{ id: 'scope', heading: 'Scope', blocks }])).text };
  };
  const a = render(first); const b = render(second);
  for (const text of [...Object.values(a), ...Object.values(b)]) expect(text).toContain(doc.scope.options[0].id);
  expect(a.markdown).toContain(`decision: ${first}`); expect(b.markdown).toContain(`decision: ${second}`);
  expect(a.html).toContain(`decision: ${first}`); expect(b.html).toContain(`decision: ${second}`);
  expect(a.markdown).not.toBe(b.markdown);
});

it('prints engagement IDs beside technical aliases and transport rows for internal traceability', () => {
  const doc = syntheticEngagement();
  const system = doc.technical.systems[0]; const transport = doc.technical.transports[0]; const mapping = doc.technical.mappings[0];
  system.legacy = { alias: 'shopfront', index: 0, refs: {} };
  mapping.legacy = { alias: 'order-map', index: 0, refs: {} };
  doc.evidence.push({ id: 'ev_' + hex(954), status: 'active', label: 'reported', statement: 'PRIVATE technical evidence' });
  for (const [type, id] of [['system', system.id], ['transport', transport.id]] as const) doc.links.push({ id: 'link_' + hex(type === 'system' ? 954 : 955), kind: 'evidenced_by', from: { type, id }, to: { type: 'evidence', id: doc.evidence[1].id } });
  doc.links.push({ id: 'link_' + hex(956), kind: 'tested_by', from: { type: 'acceptance_criterion', id: doc.delivery.acceptanceCriteria[0].id }, to: { type: 'mapping', id: mapping.id } });
  const { baseline } = freeze(doc, { newId: p => `${p}_${hex(957)}`, now: () => T0 });
  const model = projectBaseline(baseline, 'internal_full'); const technical = buildTechnicalHandoffBlocks(model, T0); const scope = buildScopeProposalBlocks(model, T0);
  const systems = technical.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('System') && b.headers.includes('Vendor'));
  const transports = technical.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Squire role'));
  expect(systems?.headers[0]).toBe('Id'); expect(systems?.rows[0]).toEqual(expect.arrayContaining([system.id, 'shopfront']));
  expect(transports?.headers[0]).toBe('Id'); expect(transports?.rows[0]).toContain(transport.id);
  const linkRows = scope.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Link'))?.rows;
  for (const [type, id] of [['system', system.id], ['transport', transport.id]] as const) expect(linkRows).toContainEqual([`${type} ${id}`, 'evidenced_by', `evidence ${doc.evidence[1].id}`]);
  expect(linkRows).toContainEqual([`acceptance_criterion ${doc.delivery.acceptanceCriteria[0].id}`, 'tested_by', `mapping ${mapping.id}`]);
  for (const text of [rendered(renderMarkdown(technical)).text, rendered(renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks: technical }])).text]) {
    for (const id of [system.id, transport.id, mapping.id]) expect(text).toContain(id);
    expect(text).toContain('shopfront'); expect(text).toContain('order-map');
  }
});

it('retains retired blockers and their disposition context in internal packages', () => {
  const doc = syntheticEngagement();
  doc.delivery.changeRequests.push({ id: 'cr_' + hex(930), status: 'active', statement: 'PRIVATE change request', state: 'open' });
  let n = 940; const deps = { newId: (p: string) => `${p}_${hex(n++)}`, now: () => T0 };
  let current = doc;
  for (const [type, id] of [['contradiction', doc.discovery.contradictions[0].id], ['unknown', doc.scope.unknowns[0].id], ['change_request', doc.delivery.changeRequests[0].id]] as const) {
    const result = applyEdit(current, current.revision.number, { op: 'retire_record', type, id, reason: `PRIVATE retired ${type}` }, deps);
    if (!result.ok) throw new Error(result.message);
    current = result.document;
  }
  const { baseline } = freeze(current, deps);
  const internal = projectBaseline(baseline, 'internal_full');
  const discovery = buildDiscoveryBlocks(internal, T0); const scope = buildScopeProposalBlocks(internal, T0);
  const contradictions = discovery.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Responses'));
  const unknowns = discovery.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Potential blocking stages'));
  const changes = scope.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Disposition') && b.headers.includes('State') && b.headers.includes('Statement'));
  for (const [tableBlock, reason] of [[contradictions, 'PRIVATE retired contradiction'], [unknowns, 'PRIVATE retired unknown'], [changes, 'PRIVATE retired change_request']] as const) {
    expect(tableBlock?.headers).toEqual(expect.arrayContaining(['Status', 'Retired reason']));
    expect(tableBlock?.rows[0]).toContain('retired');
    expect(tableBlock?.rows[0]).toContain(reason);
  }
  expect(contradictions?.rows[0]).toContain('open');
  expect(unknowns?.rows[0]).toContain('Unresolved');
  expect(changes?.rows[0]).toContain('open');
  for (const output of [rendered(renderMarkdown(discovery) + renderMarkdown(scope)).text, rendered(renderHtmlDocument('Internal', [{ id: 'discovery', heading: 'Discovery', blocks: discovery }, { id: 'scope', heading: 'Scope', blocks: scope }])).text]) {
    expect(output).toContain('PRIVATE retired contradiction'); expect(output).toContain('PRIVATE retired unknown'); expect(output).toContain('PRIVATE retired change_request');
  }
  const external = buildDiscoveryBlocks(projectBaseline(baseline, 'external_review'), T0);
  expect(renderMarkdown(external)).not.toContain('PRIVATE retired');
});

it('makes internal risk-to-decision traceability resolvable by risk ID', () => {
  const doc = syntheticEngagement(); const first = doc.scope.risks[0];
  doc.scope.risks.push({ id: 'risk_' + hex(931), status: 'active', statement: 'PRIVATE second risk', severity: 'high' });
  doc.decisions.push({ id: 'dec_' + hex(931), status: 'active', shareable: false, statement: 'PRIVATE risk decision', rationale: 'Synthetic rationale', responsibleRole: 'lead', decidedAt: T0 });
  doc.links.push({ id: 'link_' + hex(931), kind: 'decided_by', from: { type: 'risk', id: doc.scope.risks[1].id }, to: { type: 'decision', id: doc.decisions[0].id } });
  const { baseline } = freeze(doc, { newId: p => `${p}_${hex(932)}`, now: () => T0 });
  const internal = projectBaseline(baseline, 'internal_full'); const discovery = buildDiscoveryBlocks(internal, T0); const scope = buildScopeProposalBlocks(internal, T0);
  const risks = discovery.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Severity'));
  const links = scope.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Link') && b.headers.includes('From'));
  expect(risks?.headers[0]).toBe('Id');
  expect(risks?.rows.map(row => [row[0], row[risks.headers.indexOf('Statement')]])).toEqual([[first.id, first.statement], [doc.scope.risks[1].id, 'PRIVATE second risk']]);
  expect(links?.rows).toContainEqual([`risk ${doc.scope.risks[1].id}`, 'decided_by', `decision ${doc.decisions[0].id}`]);
  for (const output of [rendered(renderMarkdown(discovery)).text, rendered(renderHtmlDocument('Discovery', [{ id: 'discovery', heading: 'Discovery', blocks: discovery }])).text]) expect(output).toContain(doc.scope.risks[1].id);
});

it.each(['integration_design', 'business_only'] as const)('renders recorded not-applicable reasons internally for %s profile', profile => {
  const doc = syntheticEngagement(); doc.context.profile = profile;
  doc.technical.notApplicable.push({ section: 'mapping_tests', reason: 'PRIVATE pending sandbox availability' });
  const { baseline } = freeze(doc, { newId: p => `${p}_${hex(933)}`, now: () => T0 });
  const internal = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'internal_full'), T0);
  for (const output of [rendered(renderMarkdown(internal)).text, rendered(renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks: internal }])).text]) expect(output).toContain('mapping_tests: PRIVATE pending sandbox availability');
  const external = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'external_review'), T0);
  expect(renderMarkdown(external) + renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks: external }])).not.toContain('PRIVATE pending sandbox availability');
});

it('renders the complete synthetic golden-case input internally and omits it externally', () => {
  const doc = syntheticEngagement();
  const input = doc.technical.mappings[0].goldenCases[0].input;
  input.id = 'PRIVATE synthetic input id';
  input.externalId = 'PRIVATE synthetic external id';
  input.metadata = { source: 'PRIVATE synthetic metadata' };
  const { baseline } = freeze(doc, { newId: p => `${p}_${hex(920)}`, now: () => T0 });
  const internal = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'internal_full'), T0);
  const golden = internal.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Test example'));
  expect(golden?.headers).toContain('Input');
  expect(JSON.parse(golden?.rows[0][1] ?? 'null')).toEqual(input);
  for (const output of [renderMarkdown(internal), renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks: internal }])]) {
    expect(output).toContain('PRIVATE synthetic input id');
    expect(output).toContain('PRIVATE synthetic external id');
    expect(output).toContain('PRIVATE synthetic metadata');
  }
  const external = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'external_review'), T0);
  const externalOutput = renderMarkdown(external) + renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks: external }]);
  expect(externalOutput).not.toContain('PRIVATE synthetic');
});

it('keeps unresolved imported ownership consumers visible until the consumer IDs are edited', async () => {
  let n = 910; const deps = { newId: (p: string) => `${p}_${hex(n++)}`, now: () => T0 };
  const spec = sentinelV1();
  spec.ownership[0].consumers = ['unknown-consumer'];
  spec.ownership[1].consumers = ['shopify', 'unknown-second'];
  const imported = await importRawV1(JSON.stringify(spec), deps);
  if (!imported.ok) throw new Error(imported.errors.join('; '));
  const render = (doc: typeof imported.document) => {
    const { baseline } = freeze(doc, deps);
    const blocks = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'internal_full'), T0);
    const ownership = blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Conflict policy'));
    if (!ownership) throw new Error('missing internal ownership table');
    return { ownership, markdown: rendered(renderMarkdown(blocks)).text, html: rendered(renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks }])).text };
  };
  const initial = render(imported.document);
  expect(initial.ownership.rows[0][2]).toBe('unresolved: unknown-consumer');
  expect(initial.ownership.rows[1][2]).toBe('shopify, unresolved: unknown-second');
  for (const output of [initial.markdown, initial.html]) {
    expect(output).toContain('unresolved: unknown-consumer');
    expect(output).toContain('shopify, unresolved: unknown-second');
  }
  const edited = structuredClone(imported.document);
  const shopify = edited.technical.systems.find(s => s.legacy?.alias === 'shopify');
  if (!shopify) throw new Error('missing imported shopify system');
  edited.technical.ownership[0].consumerSystemIds = [shopify.id];
  edited.technical.ownership[1].consumerSystemIds = [];
  const after = render(edited);
  expect(after.ownership.rows[0][2]).toBe('shopify');
  expect(after.ownership.rows[1][2]).toBe('');
  expect(after.markdown + after.html).not.toMatch(/unknown-consumer|unknown-second/);
  const { baseline } = freeze(imported.document, deps);
  const external = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'external_review'), T0);
  expect(renderMarkdown(external) + renderHtmlDocument('External', [{ id: 'external', heading: 'External', blocks: external }])).not.toMatch(/unknown-consumer|unknown-second/);
});

it('renders an explicitly emptied ownership consumer list when no imported alias resolved', async () => {
  let n = 1100; const deps = { newId: (p: string) => `${p}_${hex(n++)}`, now: () => T0 };
  const spec = sentinelV1(); spec.ownership[0].consumers = ['PRIVATE unresolved consumer'];
  const imported = await importRawV1(JSON.stringify(spec), deps);
  if (!imported.ok) throw new Error(imported.errors.join('; '));
  const row = imported.document.technical.ownership[0];
  expect(row.consumerSystemIds).toEqual([]);
  const cleared = applyEdit(imported.document, imported.document.revision.number, { op: 'update_record', type: 'ownership', id: row.id, patch: { consumerSystemIds: [] } }, deps);
  if (!cleared.ok) throw new Error(cleared.message);
  const { baseline } = freeze(cleared.document, deps);
  const blocks = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'internal_full'), T0);
  const ownership = blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Conflict policy'));
  expect(ownership?.rows[0][ownership.headers.indexOf('Consumers')]).toBe('');
  expect(renderMarkdown(blocks)).not.toContain('unresolved: PRIVATE unresolved consumer');
});

it('does not display an explicitly cleared imported object binding as an unresolved original alias', async () => {
  let n = 1130; const deps = { newId: (p: string) => `${p}_${hex(n++)}`, now: () => T0 };
  const spec = sentinelV1(); spec.objects[0].system = 'PRIVATE unresolved original';
  const imported = await importRawV1(JSON.stringify(spec), deps);
  if (!imported.ok) throw new Error(imported.errors.join('; '));
  const row = imported.document.technical.objects[0];
  const selected = applyEdit(imported.document, imported.document.revision.number, { op: 'update_record', type: 'object', id: row.id, patch: { systemId: imported.document.technical.systems[0].id } }, deps);
  if (!selected.ok) throw new Error(selected.message);
  const cleared = applyEdit(selected.document, selected.document.revision.number, { op: 'update_record', type: 'object', id: row.id, patch: {}, clear: ['systemId'] }, deps);
  if (!cleared.ok) throw new Error(cleared.message);
  const { baseline } = freeze(cleared.document, deps);
  const blocks = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'internal_full'), T0);
  const output = renderMarkdown(blocks);
  expect(output).toContain('unresolved');
  expect(output).not.toContain('PRIVATE unresolved original');
  const external = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'external_review'), T0);
  expect(renderMarkdown(external)).not.toContain('PRIVATE unresolved original');
});

it('does not restore a cleared imported consumer after its original system is deleted', async () => {
  let n = 1022; const deps = { newId: (p: string) => `${p}_${hex(n++)}`, now: () => T0 };
  const spec = sentinelV1(); spec.ownership[0].consumers = ['shopify_payments'];
  const imported = await importRawV1(JSON.stringify(spec), deps);
  if (!imported.ok) throw new Error(imported.errors.join('; '));
  const target = imported.document.technical.systems.find(s => s.legacy?.alias === 'shopify_payments');
  if (!target) throw new Error('missing original consumer system');
  const cleared = applyEdit(imported.document, imported.document.revision.number, { op: 'update_record', type: 'ownership', id: imported.document.technical.ownership[0].id, patch: { consumerSystemIds: [] } }, deps);
  if (!cleared.ok) throw new Error(cleared.message);
  const deleted = applyEdit(cleared.document, cleared.document.revision.number, { op: 'delete_record', type: 'system', id: target.id }, deps);
  if (!deleted.ok) throw new Error(deleted.message);
  const { baseline } = freeze(deleted.document, deps);
  const blocks = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'internal_full'), T0);
  const ownership = blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Conflict policy'));
  expect(ownership?.rows[0][ownership.headers.indexOf('Consumers')]).toBe('');
  for (const output of [rendered(renderMarkdown(blocks)).text, rendered(renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks }])).text]) expect(output).not.toContain('unresolved: shopify_payments');
  const external = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'external_review'), T0);
  expect(renderMarkdown(external) + renderHtmlDocument('External', [{ id: 'external', heading: 'External', blocks: external }])).not.toContain('shopify_payments');
});

it('preserves unresolved ownership consumers and retirement context after a system is retired', async () => {
  let n = 990; const deps = { newId: (p: string) => `${p}_${hex(n++)}`, now: () => T0 };
  const spec = sentinelV1();
  spec.ownership[1].consumers = ['shopify', 'unknown-second'];
  const imported = await importRawV1(JSON.stringify(spec), deps);
  if (!imported.ok) throw new Error(imported.errors.join('; '));
  const shopify = imported.document.technical.systems.find(s => s.legacy?.alias === 'shopify');
  if (!shopify) throw new Error('missing imported shopify system');
  const retired = applyEdit(imported.document, imported.document.revision.number, { op: 'retire_record', type: 'system', id: shopify.id, reason: 'PRIVATE retired consumer' }, deps);
  if (!retired.ok) throw new Error(retired.message);
  const render = (doc: typeof retired.document) => {
    const { baseline } = freeze(doc, deps);
    const blocks = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'internal_full'), T0);
    const ownership = blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Conflict policy'));
    if (!ownership) throw new Error('missing ownership table');
    const external = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'external_review'), T0);
    expect(renderMarkdown(external) + renderHtmlDocument('External', [{ id: 'external', heading: 'External', blocks: external }])).not.toMatch(/PRIVATE retired consumer|unknown-second/);
    return { consumers: ownership.rows[1][2], outputs: [rendered(renderMarkdown(blocks)).text, rendered(renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks }])).text] };
  };
  const mixed = render(retired.document);
  expect(mixed.consumers).toBe('shopify (retired: PRIVATE retired consumer), unresolved: unknown-second');
  for (const output of mixed.outputs) expect(output).toContain(mixed.consumers);

  const edited = structuredClone(retired.document);
  edited.technical.ownership[1].consumerSystemIds = [shopify.id, shopify.id];
  const changed = render(edited);
  expect(changed.consumers).toBe('shopify (retired: PRIVATE retired consumer), shopify (retired: PRIVATE retired consumer)');
});

it('shows unresolved imported technical endpoints and prefers subsequently edited IDs', async () => {
  let n = 930; const deps = { newId: (p: string) => `${p}_${hex(n++)}`, now: () => T0 };
  const spec = sentinelV1();
  spec.integrationPaths[0].from = 'unknown-from'; spec.integrationPaths[0].to = 'unknown-to';
  spec.objects[0].system = 'unknown-system';
  spec.ownership[0].entity = 'unknown-entity'; spec.ownership[0].owner = 'unknown-owner';
  spec.mappings[0].sourceObject = 'unknown-source'; spec.mappings[0].targetObject = 'unknown-target';
  const imported = await importRawV1(JSON.stringify(spec), deps);
  if (!imported.ok) throw new Error(imported.errors.join('; '));
  const build = (doc: typeof imported.document) => buildTechnicalHandoffBlocks(projectBaseline(freeze(doc, deps).baseline, 'internal_full'), T0);
  const initial = build(imported.document);
  const transport = initial.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Squire role'));
  const objects = initial.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Key fields'));
  const ownership = initial.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Conflict policy'));
  expect(transport?.rows[0].slice(1, 3)).toEqual(['unresolved: unknown-from', 'unresolved: unknown-to']);
  expect(objects?.rows[0][1]).toBe('unresolved: unknown-system');
  expect(ownership?.rows[0].slice(0, 2)).toEqual(['unresolved: unknown-entity', 'unresolved: unknown-owner']);
  for (const text of [rendered(renderMarkdown(initial)).text, rendered(renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks: initial }])).text]) {
    for (const ref of ['unknown-from', 'unknown-to', 'unknown-system', 'unknown-entity', 'unknown-owner', 'unknown-source', 'unknown-target']) expect(text).toContain(`unresolved: ${ref}`);
  }
  const edited = structuredClone(imported.document);
  const system = edited.technical.systems[0]; const object = edited.technical.objects[0];
  edited.technical.transports[0].fromSystemId = system.id; edited.technical.transports[0].toSystemId = system.id;
  edited.technical.objects[0].systemId = system.id;
  edited.technical.ownership[0].objectId = object.id; edited.technical.ownership[0].ownerSystemId = system.id;
  edited.technical.mappings[0].sourceObjectId = object.id; edited.technical.mappings[0].targetObjectId = object.id;
  const after = rendered(renderMarkdown(build(edited))).text;
  expect(after).not.toMatch(/unknown-from|unknown-to|unknown-system|unknown-entity|unknown-owner|unknown-source|unknown-target/);
  const external = buildTechnicalHandoffBlocks(projectBaseline(freeze(imported.document, deps).baseline, 'external_review'), T0);
  expect(renderMarkdown(external) + renderHtmlDocument('External', [{ id: 'external', heading: 'External', blocks: external }])).not.toMatch(/unknown-from|unknown-to|unknown-system|unknown-entity|unknown-owner|unknown-source|unknown-target/);
});

it('resolves an unknown to one of multiple assumption rows in internal Markdown and HTML', () => {
  const doc = syntheticEngagement();
  doc.scope.assumptions.push(
    { id: 'assm_' + hex(91), status: 'active', statement: 'PRIVATE first assumption', ownerRole: 'lead', condition: 'Review first', reviewable: true },
    { id: 'assm_' + hex(92), status: 'active', statement: 'PRIVATE target assumption <two>', ownerRole: 'sponsor', condition: 'Review second', reviewable: true },
  );
  doc.scope.unknowns[0].resolution = { kind: 'assumption', assumptionId: doc.scope.assumptions[1].id };
  const { baseline } = freeze(doc, { newId: p => `${p}_${hex(903)}`, now: () => T0 });
  const internal = buildDiscoveryBlocks(projectBaseline(baseline, 'internal_full'), T0);
  const assumptions = internal.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Reviewable'));
  const unknowns = internal.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Resolution condition'));
  expect(assumptions?.headers[0]).toBe('Id');
  expect(assumptions?.rows.map(row => row[0])).toEqual(doc.scope.assumptions.map(a => a.id));
  expect(unknowns?.rows[0][unknowns.headers.indexOf('Resolution')]).toBe(`assumption: ${doc.scope.assumptions[1].id}`);
  const markdown = renderMarkdown(internal);
  const html = renderHtmlDocument('Discovery', [{ id: 'discovery', heading: 'Discovery', blocks: internal }]);
  expect(rendered(markdown).text).toContain(`${doc.scope.assumptions[1].id}\nactive`);
  expect(rendered(markdown).text).toContain('PRIVATE target assumption <two>');
  expect(cellMarkup(html)).toContain(`<td>${doc.scope.assumptions[1].id}</td><td>active</td><td></td><td>PRIVATE target assumption &lt;two&gt;</td>`);
  const external = buildDiscoveryBlocks(projectBaseline(baseline, 'external_review'), T0);
  expect(renderMarkdown(external) + renderHtmlDocument('External', [{ id: 'external', heading: 'External', blocks: external }])).not.toMatch(/assm_0000005[b-c]|PRIVATE first assumption|PRIVATE target assumption/);
});

it('resolves internal contradiction, requirement-source and evidence-link references to readable source rows', () => {
  const doc = syntheticEngagement();
  doc.scope.requirements[0].sourceResponseIds = [doc.discovery.responses[0].id];
  doc.discovery.responses[0].text = 'PRIVATE response <source>';
  doc.evidence[0].statement = 'PRIVATE evidence <source>';
  doc.links.push({ id: 'link_' + hex(900), kind: 'evidenced_by', from: { type: 'requirement', id: doc.scope.requirements[0].id }, to: { type: 'evidence', id: doc.evidence[0].id } });
  const { baseline } = freeze(doc, { newId: p => `${p}_${hex(901)}`, now: () => T0 });
  const model = projectBaseline(baseline, 'internal_full');
  const discovery = buildDiscoveryBlocks(model, T0); const scope = buildScopeProposalBlocks(model, T0);
  const responses = discovery.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Respondent'));
  const evidence = discovery.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Observed at'));
  expect(responses?.headers[0]).toBe('Id'); expect(evidence?.headers[0]).toBe('Id');
  for (const id of doc.discovery.contradictions[0].responseIds) expect(responses?.rows.some(row => row[0] === id)).toBe(true);
  expect(responses?.rows[0][0]).toBe(doc.scope.requirements[0].sourceResponseIds[0]);
  expect(evidence?.rows[0][0]).toBe(doc.links[doc.links.length - 1].to.id);
  const blocks = [...discovery, ...scope];
  for (const text of [rendered(renderMarkdown(blocks)).text, rendered(renderHtmlDocument('Internal', [{ id: 'internal', heading: 'Internal', blocks }])).text]) {
    expect(text).toContain('resp_00000001'); expect(text).toContain('resp_00000002'); expect(text).toContain('ev_00000001');
    expect(text).toContain('PRIVATE response <source>'); expect(text).toContain('PRIVATE evidence <source>');
  }
  const html = renderHtmlDocument('Internal', [{ id: 'internal', heading: 'Internal', blocks: discovery }]);
  expect(cellMarkup(html)).toContain('<td>resp_00000001</td>'); expect(cellMarkup(html)).toContain('<td>ev_00000001</td>'); expect(html).not.toContain('<source>');
  const externalModel = projectBaseline(baseline, 'external_review');
  const external = [...buildDiscoveryBlocks(externalModel, T0), ...buildScopeProposalBlocks(externalModel, T0)];
  expect(renderMarkdown(external) + renderHtmlDocument('External', [{ id: 'external', heading: 'External', blocks: external }])).not.toMatch(/PRIVATE|resp_00000001|resp_00000002|ev_00000001|evidenced_by/);
});

it('retains referenced retired responses and questions in internal Discovery provenance', () => {
  const doc = syntheticEngagement();
  const response = doc.discovery.responses[0]; const question = doc.discovery.questions[0];
  doc.scope.requirements[0].sourceResponseIds = [response.id];
  let n = 975; const deps = { newId: (p: string) => `${p}_${hex(n++)}`, now: () => T0 };
  let current = doc;
  for (const [type, id, reason] of [['response', response.id, 'PRIVATE response withdrawn'], ['question', question.id, 'PRIVATE question withdrawn']] as const) {
    const result = applyEdit(current, current.revision.number, { op: 'retire_record', type, id, reason }, deps);
    if (!result.ok) throw new Error(result.message);
    current = result.document;
  }
  const { baseline } = freeze(current, deps);
  const blocks = buildDiscoveryBlocks(projectBaseline(baseline, 'internal_full'), T0);
  const responses = blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Respondent'));
  const questions = blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Applicability'));
  expect(responses?.rows[0]).toEqual(expect.arrayContaining([response.id, 'retired', 'PRIVATE response withdrawn', response.text]));
  expect(questions?.rows[0]).toEqual(expect.arrayContaining([question.id, 'retired', 'PRIVATE question withdrawn', question.text]));
  for (const output of [rendered(renderMarkdown(blocks)).text, rendered(renderHtmlDocument('Discovery', [{ id: 'discovery', heading: 'Discovery', blocks }])).text]) {
    expect(output).toContain('PRIVATE response withdrawn'); expect(output).toContain('PRIVATE question withdrawn');
  }
  const external = buildDiscoveryBlocks(projectBaseline(baseline, 'external_review'), T0);
  expect(renderMarkdown(external) + renderHtmlDocument('Discovery', [{ id: 'discovery', heading: 'Discovery', blocks: external }])).not.toContain('PRIVATE response withdrawn');
});

it('retains linked retired evidence and risk provenance in internal Discovery', () => {
  const doc = syntheticEngagement(); const evidence = doc.evidence[0]; const risk = doc.scope.risks[0];
  doc.links.push({ id: 'link_' + hex(978), kind: 'evidenced_by', from: { type: 'risk', id: risk.id }, to: { type: 'evidence', id: evidence.id } });
  let n = 979; const deps = { newId: (p: string) => `${p}_${hex(n++)}`, now: () => T0 };
  let current = doc;
  for (const [type, id, reason] of [['evidence', evidence.id, 'PRIVATE evidence withdrawn'], ['risk', risk.id, 'PRIVATE risk withdrawn']] as const) {
    const result = applyEdit(current, current.revision.number, { op: 'retire_record', type, id, reason }, deps);
    if (!result.ok) throw new Error(result.message);
    current = result.document;
  }
  const { baseline } = freeze(current, deps);
  const blocks = buildDiscoveryBlocks(projectBaseline(baseline, 'internal_full'), T0);
  const evidenceTable = blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Observed at'));
  const risks = blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Severity'));
  expect(evidenceTable?.rows[0]).toEqual(expect.arrayContaining([evidence.id, 'retired', 'PRIVATE evidence withdrawn', evidence.statement]));
  expect(risks?.rows[0]).toEqual(expect.arrayContaining([risk.id, 'retired', 'PRIVATE risk withdrawn', risk.statement]));
  for (const output of [rendered(renderMarkdown(blocks)).text, rendered(renderHtmlDocument('Discovery', [{ id: 'discovery', heading: 'Discovery', blocks }])).text]) {
    expect(output).toContain('PRIVATE evidence withdrawn'); expect(output).toContain('PRIVATE risk withdrawn');
  }
  const external = buildDiscoveryBlocks(projectBaseline(baseline, 'external_review'), T0);
  expect(renderMarkdown(external) + renderHtmlDocument('Discovery', [{ id: 'discovery', heading: 'Discovery', blocks: external }])).not.toContain('PRIVATE evidence withdrawn');
});

it('retains a retired response cited only by a promoted decision link', () => {
  const doc = syntheticEngagement(); const response = doc.discovery.responses[0];
  doc.discovery.contradictions = [];
  let n = 982; const deps = { newId: (p: string) => `${p}_${hex(n++)}`, now: () => T0 };
  const promoted = applyEdit(doc, doc.revision.number, { op: 'promote_response', responseId: response.id, kind: 'decision', statement: 'PRIVATE decision from response' }, deps);
  if (!promoted.ok) throw new Error(promoted.message);
  const retired = applyEdit(promoted.document, promoted.document.revision.number, { op: 'retire_record', type: 'response', id: response.id, reason: 'PRIVATE linked response withdrawn' }, deps);
  if (!retired.ok) throw new Error(retired.message);
  const { baseline } = freeze(retired.document, deps);
  const blocks = buildDiscoveryBlocks(projectBaseline(baseline, 'internal_full'), T0);
  const responses = blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Respondent'));
  expect(responses?.rows[0]).toEqual(expect.arrayContaining([response.id, 'retired', 'PRIVATE linked response withdrawn', response.text]));
  for (const output of [rendered(renderMarkdown(blocks)).text, rendered(renderHtmlDocument('Discovery', [{ id: 'discovery', heading: 'Discovery', blocks }])).text]) expect(output).toContain('PRIVATE linked response withdrawn');
  const external = buildDiscoveryBlocks(projectBaseline(baseline, 'external_review'), T0);
  expect(renderMarkdown(external) + renderHtmlDocument('Discovery', [{ id: 'discovery', heading: 'Discovery', blocks: external }])).not.toContain('PRIVATE linked response withdrawn');
});

it('retains a retired assumption cited only by an evidence link', () => {
  const doc = syntheticEngagement();
  const assumption = { id: 'asm_' + hex(987), status: 'active' as const, statement: 'PRIVATE link-only assumption', ownerRole: 'PRIVATE owner', condition: 'Confirm later', reviewable: true };
  doc.scope.assumptions.push(assumption);
  let n = 988; const deps = { newId: (p: string) => `${p}_${hex(n++)}`, now: () => T0 };
  const linked = applyEdit(doc, doc.revision.number, { op: 'add_link', kind: 'evidenced_by', from: { type: 'assumption', id: assumption.id }, to: { type: 'evidence', id: doc.evidence[0].id } }, deps);
  if (!linked.ok) throw new Error(linked.message);
  const retired = applyEdit(linked.document, linked.document.revision.number, { op: 'retire_record', type: 'assumption', id: assumption.id, reason: 'PRIVATE linked assumption withdrawn' }, deps);
  if (!retired.ok) throw new Error(retired.message);
  const { baseline } = freeze(retired.document, deps);
  const blocks = buildDiscoveryBlocks(projectBaseline(baseline, 'internal_full'), T0);
  const assumptions = blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Reviewable'));
  expect(assumptions?.rows[0]).toEqual(expect.arrayContaining([assumption.id, 'retired', 'PRIVATE linked assumption withdrawn', assumption.statement]));
  for (const output of [rendered(renderMarkdown(blocks)).text, rendered(renderHtmlDocument('Discovery', [{ id: 'discovery', heading: 'Discovery', blocks }])).text]) expect(output).toContain('PRIVATE linked assumption withdrawn');
  const external = buildDiscoveryBlocks(projectBaseline(baseline, 'external_review'), T0);
  expect(renderMarkdown(external) + renderHtmlDocument('Discovery', [{ id: 'discovery', heading: 'Discovery', blocks: external }])).not.toContain('PRIVATE linked assumption withdrawn');
});

it('shows linked retired scope records in a labeled historical table, outside current scope', () => {
  const doc = syntheticEngagement();
  const option = { id: 'opt_' + hex(991), status: 'active' as const, statement: 'PRIVATE historical option' };
  const decision = { id: 'dec_' + hex(992), status: 'active' as const, shareable: false, statement: 'PRIVATE option decision', rationale: '', responsibleRole: 'lead', decidedAt: T0 };
  doc.scope.options.push(option); doc.decisions.push(decision);
  doc.links.push({ id: 'link_' + hex(993), kind: 'decided_by', from: { type: 'option', id: option.id }, to: { type: 'decision', id: decision.id } });
  doc.links.push({ id: 'link_' + hex(994), kind: 'accepts', from: { type: 'acceptance_criterion', id: doc.delivery.acceptanceCriteria[0].id }, to: { type: 'deliverable', id: doc.delivery.deliverables[0].id } });
  let n = 995; const deps = { newId: (p: string) => `${p}_${hex(n++)}`, now: () => T0 };
  let current = doc;
  for (const [type, id] of [
    ['inclusion', doc.scope.inclusions[0].id], ['requirement', doc.scope.requirements[0].id],
    ['option', option.id], ['acceptance_criterion', doc.delivery.acceptanceCriteria[0].id], ['deliverable', doc.delivery.deliverables[0].id],
  ] as const) {
    const result = applyEdit(current, current.revision.number, { op: 'retire_record', type, id, reason: `PRIVATE ${type} retired` }, deps);
    if (!result.ok) throw new Error(result.message);
    current = result.document;
  }
  const { baseline } = freeze(current, deps);
  const blocks = buildScopeProposalBlocks(projectBaseline(baseline, 'internal_full'), T0);
  const history = blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Retired reason') && b.headers.includes('Record type'));
  for (const [type, id] of [
    ['inclusion', doc.scope.inclusions[0].id], ['requirement', doc.scope.requirements[0].id], ['option', option.id],
    ['acceptance_criterion', doc.delivery.acceptanceCriteria[0].id], ['deliverable', doc.delivery.deliverables[0].id],
  ]) expect(history?.rows).toContainEqual(expect.arrayContaining([type, id, 'retired', `PRIVATE ${type} retired`]));
  const internalText = rendered(renderMarkdown(blocks)).text + rendered(renderHtmlDocument('Scope', [{ id: 'scope', heading: 'Scope', blocks }])).text;
  expect(internalText).toContain('PRIVATE historical option');
  const external = buildScopeProposalBlocks(projectBaseline(baseline, 'external_review'), T0);
  expect(renderMarkdown(external) + renderHtmlDocument('Scope', [{ id: 'scope', heading: 'Scope', blocks: external }])).not.toContain('PRIVATE');
});

it('retains a retired deliverable cited only by an acceptance criterion field', () => {
  const doc = syntheticEngagement(); const deliverable = doc.delivery.deliverables[0];
  doc.links = doc.links.filter(l => l.to.type !== 'deliverable' || l.to.id !== deliverable.id);
  deliverable.description = 'PRIVATE field-only deliverable context';
  const deps = { newId: (p: string) => `${p}_${hex(999)}`, now: () => T0 };
  const retired = applyEdit(doc, doc.revision.number, { op: 'retire_record', type: 'deliverable', id: deliverable.id, reason: 'PRIVATE field-only deliverable retired' }, deps);
  if (!retired.ok) throw new Error(retired.message);
  const { baseline } = freeze(retired.document, deps);
  const blocks = buildScopeProposalBlocks(projectBaseline(baseline, 'internal_full'), T0);
  const history = blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Record type') && b.headers.includes('Retired reason'));
  expect(history?.rows).toContainEqual(expect.arrayContaining(['deliverable', deliverable.id, 'retired', 'PRIVATE field-only deliverable retired']));
  expect(rendered(renderMarkdown(blocks)).text).toContain('PRIVATE field-only deliverable context');
  const external = buildScopeProposalBlocks(projectBaseline(baseline, 'external_review'), T0);
  expect(renderMarkdown(external) + renderHtmlDocument('Scope', [{ id: 'scope', heading: 'Scope', blocks: external }])).not.toContain('PRIVATE');
});

it('retains evidenced retired systems and transports and linked retired mapping context internally', () => {
  const doc = syntheticEngagement();
  const system = { id: 'sys_' + hex(1001), status: 'active' as const, role: 'erp' as const, vendor: 'PRIVATE archived system' };
  const transport = { id: 'tr_' + hex(1002), status: 'active' as const, fromSystemId: system.id, toSystemId: doc.technical.systems[0].id, product: 'PRIVATE archived transport' };
  doc.technical.systems.push(system); doc.technical.transports.push(transport);
  for (const [type, id, num] of [['system', system.id, 1003], ['transport', transport.id, 1004]] as const) doc.links.push({ id: 'link_' + hex(num), kind: 'evidenced_by', from: { type, id }, to: { type: 'evidence', id: doc.evidence[0].id } });
  let n = 1005; const deps = { newId: (p: string) => `${p}_${hex(n++)}`, now: () => T0 };
  let current = doc;
  for (const [type, id] of [['system', system.id], ['transport', transport.id], ['mapping', doc.technical.mappings[0].id]] as const) {
    const result = applyEdit(current, current.revision.number, { op: 'retire_record', type, id, reason: `PRIVATE ${type} retired` }, deps);
    if (!result.ok) throw new Error(result.message);
    current = result.document;
  }
  const { baseline } = freeze(current, deps);
  const blocks = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'internal_full'), T0);
  const systems = blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Vendor'));
  const transports = blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Product'));
  const mappings = blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Mapping ID') && b.headers.includes('Retired reason'));
  expect(systems?.rows).toContainEqual(expect.arrayContaining([system.id, 'PRIVATE archived system', 'retired', 'PRIVATE system retired']));
  expect(transports?.rows).toContainEqual(expect.arrayContaining([transport.id, 'PRIVATE archived transport', 'retired', 'PRIVATE transport retired']));
  expect(mappings?.rows).toContainEqual(expect.arrayContaining([doc.technical.mappings[0].id, 'retired', 'PRIVATE mapping retired']));
  const internalText = rendered(renderMarkdown(blocks)).text + rendered(renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks }])).text;
  expect(internalText).toContain('PRIVATE archived system'); expect(internalText).toContain('PRIVATE archived transport');
  const external = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'external_review'), T0);
  expect(renderMarkdown(external) + renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks: external }])).not.toContain('PRIVATE');
});

it('retains catalog details for retired systems and objects cited only by typed fields', () => {
  const doc = syntheticEngagement();
  const system = doc.technical.systems[0]; const object = doc.technical.objects[0];
  system.vendor = 'PRIVATE field-referenced vendor'; system.apiVersion = 'PRIVATE API version';
  object.apiObject = 'PRIVATE field-referenced object'; object.keyFields = ['PRIVATE key'];
  let n = 1011; const deps = { newId: (p: string) => `${p}_${hex(n++)}`, now: () => T0 };
  let current = doc;
  for (const [type, id] of [['system', system.id], ['object', object.id]] as const) {
    const result = applyEdit(current, current.revision.number, { op: 'retire_record', type, id, reason: `PRIVATE ${type} field retirement` }, deps);
    if (!result.ok) throw new Error(result.message);
    current = result.document;
  }
  const { baseline } = freeze(current, deps);
  const blocks = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'internal_full'), T0);
  const systems = blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Vendor'));
  const objects = blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Key fields'));
  expect(systems?.rows).toContainEqual(expect.arrayContaining([system.id, 'PRIVATE field-referenced vendor', 'PRIVATE API version', 'retired', 'PRIVATE system field retirement']));
  expect(objects?.rows).toContainEqual(expect.arrayContaining(['PRIVATE field-referenced object', 'PRIVATE key', 'retired', 'PRIVATE object field retirement']));
  for (const output of [rendered(renderMarkdown(blocks)).text, rendered(renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks }])).text]) {
    expect(output).toContain('PRIVATE field-referenced vendor'); expect(output).toContain('PRIVATE field-referenced object');
  }
  const external = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'external_review'), T0);
  expect(renderMarkdown(external) + renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks: external }])).not.toContain('PRIVATE');
});

function retainedDraft(): ReturnType<typeof syntheticEngagement>['technical']['v1'] {
  return {
    metadata: { id: 'PRIVATE metadata id', name: 'PRIVATE metadata <name>', version: '0.3.0', customerRef: 'PRIVATE customer', author: 'PRIVATE author', createdAt: 'PRIVATE date', evidenceLevel: 'approved' },
    goals: [{ id: 'PRIVATE goal', statement: 'PRIVATE goal <statement>', successCriteria: ['PRIVATE success <criterion>'], measurable: false }],
    exceptions: [{ id: 'PRIVATE exception', type: 'amount_mismatch', description: 'PRIVATE mismatch <description>', severity: 'high', disposition: 'escalate' }],
    approvals: { separationOfDuties: true, requiredApprovers: 3, roles: ['PRIVATE approver <role>'] },
    dlp: { posture: 'block', allowPII: false, sensitiveFields: ['PRIVATE sensitive'] },
    testPlan: { fixtureSets: ['PRIVATE fixture'], goldenRecords: ['PRIVATE golden'], acceptance: ['PRIVATE acceptance <term>'], tolerances: { amountMinorUnits: 0 } },
    adapterRequirements: [{ system: 'PRIVATE adapter', capabilities: ['PRIVATE read', 'PRIVATE write'] }],
    backlog: [{ id: 'PRIVATE backlog id', title: 'PRIVATE backlog', phase: 'sandbox', estimateDays: 2 }],
    blockers: [{ id: 'PRIVATE blocker id', statement: 'PRIVATE blocker', owner: 'PRIVATE blocker owner' }],
    openQuestions: ['PRIVATE open <question>'], exclusions: ['PRIVATE exclusion'],
    proposalInputs: { phases: ['PRIVATE phase'], pricingPlaceholder: 'PRIVATE pricing', sowSections: ['PRIVATE SOW <section>'] },
    outcomes: [{ id: 'PRIVATE outcome', unit: 'PRIVATE unit', verification: 'PRIVATE verification', attributionRule: 'PRIVATE attribution' }],
    transformations: [{ declaration: 'PRIVATE transform <script>alert(1)</script>', settings: { zero: 0, disabled: false, empty: '', missing: null } }],
  };
}

it.each(['entered', 'imported'] as const)('renders every retained %s v1 draft field internally without interpreting it as execution or approval', async source => {
  let n = 800; const deps = { newId: (p: string) => `${p}_${hex(n++)}`, now: () => T0 };
  const draft = retainedDraft(); let doc = syntheticEngagement();
  if (source === 'entered') doc.technical.v1 = draft;
  else {
    const spec = Object.assign(sentinelV1(), draft);
    const imported = await importRawV1(JSON.stringify(spec), deps);
    if (!imported.ok) throw new Error(imported.errors.join('; '));
    doc = imported.document;
  }
  const { baseline } = freeze(doc, deps);
  const blocks = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'internal_full'), T0);
  const markdown = rendered(renderMarkdown(blocks));
  const html = renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks }]);
  const htmlText = rendered(html);
  for (const text of [markdown.text, htmlText.text]) {
    expect(text).toContain('Retained v1 declarations (draft; not executed or approved)');
    expect(text).toContain('Recorded metadata and approval settings are assertions, not current verification or approval.');
    for (const value of ['PRIVATE metadata id', 'PRIVATE metadata <name>', '0.3.0', 'PRIVATE customer', 'PRIVATE author', 'PRIVATE date', 'approved',
      'PRIVATE goal', 'PRIVATE goal <statement>', 'PRIVATE success <criterion>', 'false',
      'PRIVATE exception', 'amount_mismatch', 'PRIVATE mismatch <description>', 'high', 'escalate',
      'Separation of duties', 'true', 'Required approvers', '3', 'PRIVATE approver <role>',
      'PRIVATE fixture', 'PRIVATE golden', 'PRIVATE acceptance <term>', 'Amount tolerance (minor units)', '0',
      'PRIVATE adapter', 'PRIVATE read', 'PRIVATE write', 'PRIVATE backlog id', 'PRIVATE blocker id', 'PRIVATE blocker owner',
      'PRIVATE open <question>', 'PRIVATE exclusion', 'PRIVATE phase', 'PRIVATE pricing', 'PRIVATE SOW <section>',
      'PRIVATE outcome', 'PRIVATE unit', 'PRIVATE verification', 'PRIVATE attribution',
      'PRIVATE transform <script>alert(1)</script>', '"zero": 0', '"disabled": false', '"empty": ""', '"missing": null']) expect(text).toContain(value);
  }
  for (const tags of [markdown.tags, htmlText.tags]) expect(tags).not.toContain('script');
  expect(html).toContain('PRIVATE transform &lt;script&gt;alert(1)&lt;/script&gt;');
  const terms = blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Test-plan term'));
  expect(terms?.rows).toContainEqual(['Amount tolerance (minor units)', '0']);
  const external = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'external_review'), T0);
  expect(renderMarkdown(external) + renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks: external }])).not.toMatch(/PRIVATE|Retained v1|Separation of duties|Amount tolerance|amount_mismatch|escalate/);
});

it('distinguishes absent v1 optional settings from explicit empty and zero draft values', () => {
  const doc = syntheticEngagement();
  const output = () => {
    const { baseline } = freeze(doc, { newId: p => `${p}_${hex(850)}`, now: () => T0 });
    return buildTechnicalHandoffBlocks(projectBaseline(baseline, 'internal_full'), T0);
  };
  const missing = output();
  expect(missing.flatMap(b => b.kind === 'table' ? b.rows : [])).toContainEqual(['Amount tolerance (minor units)', 'Not recorded.']);
  expect(missing).toContainEqual({ kind: 'code', text: '[]' });
  for (const text of [rendered(renderMarkdown(missing)).text, rendered(renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks: missing }])).text]) {
    expect(text).toContain('No explicit approval settings recorded.');
    expect(text).toContain('No explicit proposal inputs recorded.');
  }
  doc.technical.v1.metadata.author = '';
  doc.technical.v1.approvals = { separationOfDuties: true, requiredApprovers: 1, roles: [] };
  doc.technical.v1.proposalInputs = { phases: [], pricingPlaceholder: '', sowSections: [] };
  doc.technical.v1.testPlan.tolerances.amountMinorUnits = 0;
  const explicit = output();
  const rows = explicit.flatMap(b => b.kind === 'table' ? b.rows : []);
  expect(rows).toEqual(expect.arrayContaining([['author', ''], ['Amount tolerance (minor units)', '0'], ['Fixture sets', '[]'], ['Golden records', '[]'], ['Acceptance terms', '[]'], ['true', '1', '[]'], ['[]', '', '[]']]));
  for (const text of [rendered(renderMarkdown(explicit)).text, rendered(renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks: explicit }])).text]) {
    expect(text).not.toContain('No explicit approval settings recorded.');
    expect(text).not.toContain('No explicit proposal inputs recorded.');
    expect(text).toContain('[]');
  }
});

it.each([
  { posture: 'block' as const, sensitiveFields: ['PRIVATE <customer>.email', 'PRIVATE taxId'], allowPII: false },
  { posture: 'autoRedact' as const, sensitiveFields: [], allowPII: true },
  undefined,
])('renders the explicit DLP v1 draft %j separately from security requirements and omits it externally', policy => {
  const doc = syntheticEngagement();
  if (policy) doc.technical.v1.dlp = policy;
  doc.technical.securityRequirements.push({ id: 'sec_' + hex(1), status: 'active', statement: 'PRIVATE additional access restriction' });
  const { baseline } = freeze(doc, { newId: p => `${p}_${hex(750)}`, now: () => T0 });
  const blocks = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'internal_full'), T0);
  const markdown = rendered(renderMarkdown(blocks)).text;
  const html = renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks }]);
  for (const text of [markdown, html]) {
    expect(text).toContain('DLP policy (v1 draft; not executed)');
    expect(text).toContain('Security and access requirements');
    expect(text).toContain('PRIVATE additional access restriction');
    if (policy) {
      expect(text).toContain(policy.posture);
      expect(text).toContain(String(policy.allowPII));
      expect(text).toContain('Sensitive fields');
    } else expect(text).toContain('No explicit DLP policy recorded.');
  }
  if (policy) {
    const dlp = blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('DLP posture'));
    expect(dlp?.rows).toEqual([[policy.posture, String(policy.allowPII), policy.sensitiveFields.join(', ') || 'None recorded.']]);
    for (const field of policy.sensitiveFields) expect(markdown).toContain(field);
    expect(html).not.toContain('<customer>');
    if (policy.sensitiveFields.length) expect(html).toContain('PRIVATE &lt;customer&gt;.email, PRIVATE taxId');
  }
  const external = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'external_review'), T0);
  expect(renderMarkdown(external) + renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks: external }])).not.toMatch(/PRIVATE|DLP|allowPII|autoRedact|Sensitive fields|Security and access requirements/);
});

it('renders a blocking DLP policy retained by raw-v1 import in the internal technical handoff', async () => {
  let n = 760; const deps = { newId: (p: string) => `${p}_${hex(n++)}`, now: () => T0 };
  const spec = sentinelV1(); spec.dlp = { posture: 'block', sensitiveFields: ['PRIVATE imported <account>'], allowPII: false };
  const imported = await importRawV1(JSON.stringify(spec), deps);
  if (!imported.ok) throw new Error(imported.errors.join('; '));
  expect(imported.document.technical.securityRequirements).toEqual([]);
  const { baseline } = freeze(imported.document, deps);
  const blocks = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'internal_full'), T0);
  const markdown = rendered(renderMarkdown(blocks)).text;
  expect(markdown).toContain('DLP policy (v1 draft; not executed)');
  expect(markdown).toContain('block'); expect(markdown).toContain('false'); expect(markdown).toContain('PRIVATE imported <account>');
  const html = renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks }]);
  expect(cellMarkup(html)).toContain('<td>block</td><td>false</td><td>PRIVATE imported &lt;account&gt;</td>');
  const external = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'external_review'), T0);
  expect(renderMarkdown(external) + renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks: external }])).not.toMatch(/PRIVATE|DLP|Sensitive fields/);
});

it.each([
  ['PRIVATE <staff> role', 'PRIVATE delivery process', 'PRIVATE <staff> role', 'PRIVATE delivery process'],
  ['', '', 'Not recorded.', 'Not recorded.'],
  [' ', '\t', 'Not recorded.', 'Not recorded.'],
] as const)('renders internal responsible staff %j and delivery process %j', (role, process, expectedRole, expectedProcess) => {
  const doc = syntheticEngagement(); doc.context.responsibleStaffRole = role; doc.context.deliveryProcess = process;
  const { baseline } = freeze(doc, { newId: p => `${p}_${hex(730)}`, now: () => T0 });
  const blocks = buildDiscoveryBlocks(projectBaseline(baseline, 'internal_full'), T0);
  const context = blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Responsible staff role'));
  expect(context).toEqual({ kind: 'table', headers: ['Responsible staff role', 'Delivery process'], rows: [[expectedRole, expectedProcess]] });
  const markdown = rendered(renderMarkdown(blocks)).text;
  expect(markdown).toContain(expectedRole); expect(markdown).toContain(expectedProcess);
  const html = renderHtmlDocument('Discovery', [{ id: 'discovery', heading: 'Discovery', blocks }]);
  expect(cellMarkup(html)).toContain(`<td>${expectedRole.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</td><td>${expectedProcess}</td>`);
  const external = buildDiscoveryBlocks(projectBaseline(baseline, 'external_review'), T0);
  expect(renderMarkdown(external) + renderHtmlDocument('Discovery', [{ id: 'discovery', heading: 'Discovery', blocks: external }])).not.toMatch(/PRIVATE|Responsible staff role|Delivery process/);
});

it('renders recorded import dispositions internally without sharing attachment references or disposition content', async () => {
  let n = 740; const deps = { newId: (p: string) => `${p}_${hex(n++)}`, now: () => T0 };
  const imported = await importRawV1(JSON.stringify(sentinelV1()), deps);
  if (!imported.ok) throw new Error(imported.errors.join('; '));
  imported.document.technical.importDispositions.push({ attachmentId: imported.attachmentId, statement: 'PRIVATE disposition <review>', decidedAt: T0 });
  const { baseline } = freeze(imported.document, deps);
  const blocks = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'internal_full'), T0);
  const dispositions = blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Attachment'));
  expect(dispositions).toEqual({ kind: 'table', headers: ['Attachment', 'Disposition', 'Decided'], rows: [[imported.attachmentId, 'PRIVATE disposition <review>', T0]] });
  const markdown = rendered(renderMarkdown(blocks)).text;
  expect(markdown).toContain(imported.attachmentId); expect(markdown).toContain('PRIVATE disposition <review>');
  const html = renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks }]);
  expect(cellMarkup(html)).toContain(`<td>${imported.attachmentId}</td><td>PRIVATE disposition &lt;review&gt;</td><td>${T0}</td>`);
  const external = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'external_review'), T0);
  const publicText = renderMarkdown(external) + renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks: external }]);
  expect(publicText).not.toContain(imported.attachmentId); expect(publicText).not.toMatch(/PRIVATE|Disposition|Attachment/);
});

it.each([
  ['provided', 'PRIVATE <enterprise> edition', 'PRIVATE <enterprise> edition'],
  ['absent', undefined, 'Not recorded.'],
  ['blank', ' ', 'Not recorded.'],
] as const)('renders %s system edition internally and omits it externally', (_label, edition, expected) => {
  const doc = syntheticEngagement();
  if (edition !== undefined) doc.technical.systems[0].edition = edition;
  const { baseline } = freeze(doc, { newId: p => `${p}_${hex(720)}`, now: () => T0 });
  const blocks = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'internal_full'), T0);
  const systems = blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Vendor'));
  expect(systems?.headers).toContain('Edition');
  expect(systems?.rows[0][systems.headers.indexOf('Edition')]).toBe(expected);
  expect(rendered(renderMarkdown(blocks)).text).toContain(expected);
  const html = renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks }]);
  expect(cellMarkup(html)).toContain(`<td>${expected.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</td>`);
  const external = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'external_review'), T0);
  expect(renderMarkdown(external) + renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks: external }])).not.toMatch(/PRIVATE|Edition/);
});

it.each([
  ['not_applicable', 'PRIVATE exemption <review>', 'PRIVATE exemption <review>'],
  ['not_applicable', undefined, 'Not recorded.'],
  ['not_applicable', ' ', 'Not recorded.'],
  ['applicable', undefined, 'Not recorded.'],
] as const)('renders mapping tests applicability %s with reason %j internally and omits it externally', (applicability, reason, expected) => {
  const doc = syntheticEngagement(); doc.technical.mappings[0].testsApplicability = applicability;
  if (reason !== undefined) doc.technical.mappings[0].testsNotApplicableReason = reason;
  const { baseline } = freeze(doc, { newId: p => `${p}_${hex(721)}`, now: () => T0 });
  const blocks = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'internal_full'), T0);
  const tests = blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Tests applicability'));
  expect(tests).toEqual({ kind: 'table', headers: ['Tests applicability', 'Not-applicable reason'], rows: [[applicability, expected]] });
  const markdown = rendered(renderMarkdown(blocks)).text;
  expect(markdown).toContain(applicability); expect(markdown).toContain(expected);
  const html = renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks }]);
  expect(cellMarkup(html)).toContain(`<td>${applicability}</td><td>${expected.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</td>`);
  const external = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'external_review'), T0);
  expect(renderMarkdown(external) + renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks: external }])).not.toMatch(/PRIVATE|Tests applicability|Not-applicable reason/);
});

it.each(['unresolved', 'decision', 'assumption'] as const)('renders an unknown with %s disposition and labels its stages as potential blockers', kind => {
  const doc = sentinelEngagement();
  let expected = 'Unresolved';
  if (kind === 'decision') {
    doc.scope.unknowns[0].resolution = { kind, decisionId: doc.decisions[0].id };
    expected = 'decision: dec_00000001';
  }
  if (kind === 'assumption') {
    doc.scope.assumptions.push({ id: 'assm_' + hex(1), status: 'active', statement: 'PRIVATE assumption', ownerRole: 'lead', condition: 'Review', reviewable: true });
    doc.scope.unknowns[0].resolution = { kind, assumptionId: doc.scope.assumptions[0].id };
    expected = 'assumption: assm_00000001';
  }
  const { baseline } = freeze(doc, { newId: p => `${p}_${hex(710)}`, now: () => T0 });
  const blocks = buildDiscoveryBlocks(projectBaseline(baseline, 'internal_full'), T0);
  const unknowns = blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Resolution condition'));
  expect(unknowns?.headers).toContain('Resolution');
  expect(unknowns?.rows[0][unknowns.headers.indexOf('Resolution')]).toBe(expected);
  expect(unknowns?.headers).toContain('Potential blocking stages');
  expect(unknowns?.headers).not.toContain('Blocks');
  expect(rendered(renderMarkdown(blocks)).text).toContain(expected);
  const html = renderHtmlDocument('Discovery', [{ id: 'discovery', heading: 'Discovery', blocks }]);
  expect(cellMarkup(html)).toContain(`<td>${expected}</td>`);
  expect(html).toContain('Potential blocking stages');
  const external = buildDiscoveryBlocks(projectBaseline(baseline, 'external_review'), T0);
  expect(renderMarkdown(external) + renderHtmlDocument('Discovery', [{ id: 'discovery', heading: 'Discovery', blocks: external }])).not.toMatch(/dec_00000001|assm_00000001|Potential blocking stages|Amount tolerance for tie/);
});

it.each([
  ['provided', 'PRIVATE observed date', 'PRIVATE <environment>', 'PRIVATE observed date', 'PRIVATE <environment>'],
  ['absent', undefined, undefined, 'Not recorded.', 'Not recorded.'],
  ['blank', ' ', '\t', 'Not recorded.', 'Not recorded.'],
] as const)('renders %s evidence observation context internally and omits it externally', (_label, observedAt, environment, expectedAt, expectedEnvironment) => {
  const doc = syntheticEngagement();
  if (observedAt !== undefined) doc.evidence[0].observedAt = observedAt;
  if (environment !== undefined) doc.evidence[0].environment = environment;
  const { baseline } = freeze(doc, { newId: p => `${p}_${hex(711)}`, now: () => T0 });
  const blocks = buildDiscoveryBlocks(projectBaseline(baseline, 'internal_full'), T0);
  const provenance = blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Limitations'));
  expect(provenance?.headers).toContain('Observed at');
  expect(provenance?.headers).toContain('Environment');
  expect(provenance?.rows[0][provenance.headers.indexOf('Observed at')]).toBe(expectedAt);
  expect(provenance?.rows[0][provenance.headers.indexOf('Environment')]).toBe(expectedEnvironment);
  const markdown = rendered(renderMarkdown(blocks)).text;
  expect(markdown).toContain(expectedAt); expect(markdown).toContain(expectedEnvironment);
  const html = renderHtmlDocument('Discovery', [{ id: 'discovery', heading: 'Discovery', blocks }]);
  expect(cellMarkup(html)).toContain(`<td>${expectedAt}</td><td>${expectedEnvironment.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</td>`);
  const external = buildDiscoveryBlocks(projectBaseline(baseline, 'external_review'), T0);
  expect(renderMarkdown(external) + renderHtmlDocument('Discovery', [{ id: 'discovery', heading: 'Discovery', blocks: external }])).not.toMatch(/PRIVATE|Observed at|Environment/);
});

it.each([
  ['provided', 'PRIVATE mitigation <review>', 'PRIVATE mitigation <review>'],
  ['absent', undefined, 'Not recorded.'],
  ['blank', '   ', 'Not recorded.'],
] as const)('renders %s risk mitigation internally and omits it externally', (_label, mitigation, expected) => {
  const doc = syntheticEngagement();
  if (mitigation !== undefined) doc.scope.risks[0].mitigation = mitigation;
  const { baseline } = freeze(doc, { newId: p => `${p}_${hex(680)}`, now: () => T0 });
  const blocks = buildDiscoveryBlocks(projectBaseline(baseline, 'internal_full'), T0);
  const risks = blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Severity'));
  expect(risks?.headers).toContain('Mitigation');
  expect(risks?.rows[0][risks.headers.indexOf('Mitigation')]).toBe(expected);
  expect(rendered(renderMarkdown(blocks)).text).toContain(expected);
  const html = renderHtmlDocument('Discovery', [{ id: 'discovery', heading: 'Discovery', blocks }]);
  expect(cellMarkup(html)).toContain(`<td>${expected.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</td>`);
  const external = buildDiscoveryBlocks(projectBaseline(baseline, 'external_review'), T0);
  expect(renderMarkdown(external) + renderHtmlDocument('Discovery', [{ id: 'discovery', heading: 'Discovery', blocks: external }])).not.toMatch(/PRIVATE|Mitigation|Protected customer data/);
});

it('renders a selected-value-only resolution after explicit sharing without exposing its private rationale', () => {
  const doc = syntheticEngagement(); let n = 690;
  const deps = { newId: (p: string) => `${p}_${hex(n++)}`, now: () => T0 };
  const resolved = applyEdit(doc, doc.revision.number, { op: 'resolve_contradiction', contradictionId: doc.discovery.contradictions[0].id,
    decision: { statement: ' ', selectedValue: 'ERP <customer> owner', rationale: 'PRIVATE rationale', responsibleRole: 'lead' }, affectedLinks: [] }, deps);
  if (!resolved.ok) throw new Error(resolved.message);
  const shared = applyEdit(resolved.document, resolved.document.revision.number, { op: 'mark_shareable', type: 'decision', id: resolved.document.decisions[0].id, shareable: true }, deps);
  if (!shared.ok) throw new Error(shared.message);
  const { baseline } = freeze(shared.document, deps);
  const blocks = buildScopeProposalBlocks(projectBaseline(baseline, 'external_review'), T0);
  expect(rendered(renderMarkdown(blocks)).text).toContain('ERP <customer> owner');
  const html = renderHtmlDocument('Scope', [{ id: 'scope', heading: 'Scope', blocks }]);
  expect(cellMarkup(html)).toContain('<td>ERP &lt;customer&gt; owner</td>');
  expect(renderMarkdown(blocks) + html).not.toMatch(/PRIVATE|<customer>|dec_[0-9a-f]/);
});

it.each([
  ['present', { supportRole: 'PRIVATE support <team>', handoffRole: 'PRIVATE handoff <lead>' }, 'PRIVATE support <team>', 'PRIVATE handoff <lead>'],
  ['absent', {}, 'Not recorded.', 'Not recorded.'],
  ['blank', { supportRole: '', handoffRole: '' }, 'Not recorded.', 'Not recorded.'],
] as const)('renders %s support and handoff responsibilities internally in Markdown and HTML while omitting them externally', (_label, roles, support, handoff) => {
  const doc = syntheticEngagement(); Object.assign(doc.delivery, roles);
  const { baseline } = freeze(doc, { newId: p => `${p}_${hex(663)}`, now: () => T0 });
  const blocks = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'internal_full'), T0);
  const responsibilities = blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Support role'));
  expect(responsibilities).toEqual({ kind: 'table', headers: ['Support role', 'Handoff role'], rows: [[support, handoff]] });
  const markdown = rendered(renderMarkdown(blocks));
  expect(markdown.text).toContain('Support role'); expect(markdown.text).toContain('Handoff role');
  expect(markdown.text).toContain(support); expect(markdown.text).toContain(handoff);
  const html = renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks }]);
  expect(cellMarkup(html)).toContain(`<td>${support.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</td><td>${handoff.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</td>`);
  expect(html).not.toMatch(/<team>|<lead>/);
  const external = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'external_review'), T0);
  const externalText = renderMarkdown(external) + renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks: external }]);
  expect(externalText).not.toMatch(/PRIVATE|Support role|Handoff role/);
});

it('renders internal ownership field overrides as field and owner pairs without sharing them externally', () => {
  const doc = syntheticEngagement();
  doc.technical.ownership[0].fieldOverrides = [{ field: 'PRIVATE status <field>', owner: 'PRIVATE storefront' }, { field: 'PRIVATE balance', owner: 'PRIVATE ERP' }];
  const { baseline } = freeze(doc, { newId: p => `${p}_${hex(660)}`, now: () => T0 });
  const blocks = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'internal_full'), T0);
  const ownership = blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Conflict policy'));
  expect(ownership?.headers).toContain('Field overrides');
  expect(ownership?.rows[0][ownership.headers.indexOf('Field overrides')]).toBe('PRIVATE status <field>: PRIVATE storefront, PRIVATE balance: PRIVATE ERP');
  expect(rendered(renderMarkdown(blocks)).text).toContain('PRIVATE status <field>: PRIVATE storefront, PRIVATE balance: PRIVATE ERP');
  const html = renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks }]);
  expect(html).toContain('PRIVATE status &lt;field&gt;: PRIVATE storefront');
  expect(html).not.toContain('<field>');
  const external = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'external_review'), T0);
  expect(renderMarkdown(external) + renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks: external }])).not.toContain('PRIVATE');
});

it('labels a retired system referenced only by an internal field override', () => {
  const doc = syntheticEngagement();
  const payroll = { id: 'sys_' + hex(930), status: 'active' as const, legacy: { alias: 'payroll', index: 2, refs: {} }, role: 'erp' as const, vendor: 'PRIVATE payroll vendor', authModel: 'oauth2_m2m' as const };
  doc.technical.systems.push(payroll);
  doc.technical.ownership[0].conflictPolicy = 'merge_field_level';
  doc.technical.ownership[0].fieldOverrides = [{ field: 'email', owner: 'payroll' }];
  const deps = { newId: (p: string) => `${p}_${hex(931)}`, now: () => T0 };
  const retired = applyEdit(doc, doc.revision.number, { op: 'retire_record', type: 'system', id: payroll.id, reason: 'PRIVATE payroll retired' }, deps);
  if (!retired.ok) throw new Error(retired.message);
  const { baseline } = freeze(retired.document, deps);
  const blocks = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'internal_full'), T0);
  const ownership = blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Field overrides'));
  expect(ownership?.rows[0][ownership.headers.indexOf('Field overrides')]).toBe('email: payroll (retired: PRIVATE payroll retired)');
  for (const output of [rendered(renderMarkdown(blocks)).text, rendered(renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks }])).text]) expect(output).toContain('email: payroll (retired: PRIVATE payroll retired)');
  const external = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'external_review'), T0);
  expect(renderMarkdown(external) + renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks: external }])).not.toContain('PRIVATE payroll');
});

it('reports an ambiguous field override owner when an import alias collides with another engagement ID', async () => {
  const makeDeps = () => { let n = 950; return { newId: (p: string) => `${p}_${hex(n++)}`, now: () => T0 }; };
  const raw = sentinelV1();
  const probe = await importRawV1(JSON.stringify(raw), makeDeps());
  if (!probe.ok) throw new Error(probe.errors.join('; '));
  const collision = probe.document.technical.systems[0].id;
  raw.systems[2].id = collision;
  raw.ownership[0].conflictPolicy = 'merge_field_level';
  raw.ownership[0].fieldOverrides = [{ field: 'email', owner: collision }];
  const imported = await importRawV1(JSON.stringify(raw), makeDeps());
  if (!imported.ok) throw new Error(imported.errors.join('; '));
  const { baseline } = freeze(imported.document, makeDeps());
  const blocks = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'internal_full'), T0);
  const ownership = blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Field overrides'));
  const label = ownership?.rows[0][ownership.headers.indexOf('Field overrides')];
  expect(label).toContain(`email: ambiguous owner ${collision}`);
  expect(label).toContain(imported.document.technical.systems[2].id);
  for (const output of [rendered(renderMarkdown(blocks)).text, rendered(renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks }])).text]) expect(output).toContain(label);
});

it('retains a retired assumption that a critical unknown still references', () => {
  const doc = syntheticEngagement();
  const assumption = { id: 'asm_' + hex(965), status: 'active' as const, statement: 'PRIVATE assumption behind the unknown', ownerRole: 'PRIVATE owner', condition: 'Confirm later', reviewable: true };
  doc.scope.assumptions.push(assumption);
  doc.scope.unknowns[0].blocks = ['business_review'];
  doc.scope.unknowns[0].resolution = { kind: 'assumption', assumptionId: assumption.id };
  const deps = { newId: (p: string) => `${p}_${hex(966)}`, now: () => T0 };
  const retired = applyEdit(doc, doc.revision.number, { op: 'retire_record', type: 'assumption', id: assumption.id, reason: 'PRIVATE assumption withdrawn' }, deps);
  if (!retired.ok) throw new Error(retired.message);
  const { baseline } = freeze(retired.document, deps);
  const blocks = buildDiscoveryBlocks(projectBaseline(baseline, 'internal_full'), T0);
  const assumptions = blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Reviewable'));
  expect(assumptions?.rows[0]).toEqual(expect.arrayContaining([assumption.id, 'retired', 'PRIVATE assumption withdrawn', assumption.statement]));
  for (const output of [rendered(renderMarkdown(blocks)).text, rendered(renderHtmlDocument('Discovery', [{ id: 'discovery', heading: 'Discovery', blocks }])).text]) {
    expect(output).toContain('PRIVATE assumption withdrawn');
    expect(output).toContain(assumption.id);
  }
  const external = buildDiscoveryBlocks(projectBaseline(baseline, 'external_review'), T0);
  expect(renderMarkdown(external) + renderHtmlDocument('Discovery', [{ id: 'discovery', heading: 'Discovery', blocks: external }])).not.toContain('PRIVATE assumption');
});

it.each([0, false, '', null, { missing: false }, ['fallback', 0]])('renders the complete internal canonical mapping settings with default %j', defaultValue => {
  const doc = syntheticEngagement();
  const transformationConfig = { type: 'direct', defaultValue: false, required: false, separator: '' };
  const cardinality = { resolution: 'select_one' as const, orderBy: [{ field: 'updatedAt', direction: 'desc' as const }], tieBreak: { field: 'id', direction: 'asc' as const } };
  Object.assign(doc.technical.mappings[0].fieldMappings[0], { transformationConfig, defaultValue, cardinality });
  const { baseline } = freeze(doc, { newId: p => `${p}_${hex(661)}`, now: () => T0 });
  const blocks = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'internal_full'), T0);
  const mappings = blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Canonical settings'));
  const settings = mappings?.rows[0][mappings.headers.indexOf('Canonical settings')];
  expect(JSON.parse(settings ?? '{}')).toEqual({ transformationConfig, defaultValue, cardinality });
  expect(rendered(renderMarkdown(blocks)).text).toContain(settings);
  const external = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'external_review'), T0);
  expect(renderMarkdown(external) + renderHtmlDocument('Technical', [{ id: 'technical', heading: 'Technical', blocks: external }])).not.toContain('updatedAt');
});

it('renders cardinality without a transformation config or default and keeps absent canonical settings blank', () => {
  const doc = syntheticEngagement();
  const cardinality = { resolution: 'aggregate' as const, operator: 'join' as const, separator: '|' };
  doc.technical.mappings[0].fieldMappings.push({ sourceField: 'items', targetField: 'items', transformationType: 'direct', isRequired: false, cardinality });
  const { baseline } = freeze(doc, { newId: p => `${p}_${hex(662)}`, now: () => T0 });
  const blocks = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'internal_full'), T0);
  const mappings = blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('Canonical settings'));
  expect(mappings?.rows[0][4]).toBe('');
  expect(mappings?.rows[1][4]).toContain('cardinality');
  expect(JSON.parse(mappings?.rows[1][4] ?? '{}')).toEqual({ cardinality });
  expect(rendered(renderMarkdown(blocks)).text).toContain(JSON.stringify({ cardinality }));
});

it.each(['superseded', 'revoked', 'retired'] as const)('labels %s internal decisions while keeping the old statement out of external decisions', state => {
  const doc = sentinelEngagement(); const prior = doc.decisions[0];
  if (state === 'superseded') {
    prior.supersededById = 'dec_00000099';
    doc.decisions.push({ id: 'dec_00000099', status: 'active', shareable: false, statement: 'PRIVATE replacement decision', rationale: 'PRIVATE replacement rationale', responsibleRole: 'lead', decidedAt: T0 });
  } else if (state === 'revoked') prior.revokedReason = 'PRIVATE withdrawal reason';
  else { prior.status = 'retired'; prior.retiredReason = 'Historical decision'; }
  const { baseline } = freeze(doc, { newId: p => `${p}_${hex(650)}`, now: () => T0 });
  const internalBlocks = buildScopeProposalBlocks(projectBaseline(baseline, 'internal_full'), T0);
  const externalBlocks = buildScopeProposalBlocks(projectBaseline(baseline, 'external_review'), T0);
  const internalMd = renderMarkdown(internalBlocks); const externalMd = renderMarkdown(externalBlocks);
  const internalHtml = renderHtmlDocument('Scope', [{ id: 'scope', heading: 'Scope', blocks: internalBlocks }]);
  const externalHtml = renderHtmlDocument('Scope', [{ id: 'scope', heading: 'Scope', blocks: externalBlocks }]);
  expect(internalMd).toContain(prior.statement); expect(internalMd).toContain(`| ${state} |`);
  expect(internalMd).toContain(`omitted from external review (${state})`);
  expect(internalMd).toContain('persisted alias x-0000000000e1');
  expect(internalMd).not.toContain('shared as x-0000000000e1');
  expect(cellMarkup(internalHtml)).toContain(`<td>${state}</td>`);
  expect(externalMd + externalHtml).not.toContain(prior.statement);
  expect(externalMd + externalHtml).not.toContain('PRIVATE');
  if (state === 'superseded') expect(internalMd).toContain('PRIVATE replacement decision');
  if (state === 'revoked') expect(internalMd).toContain('PRIVATE withdrawal reason');
});

it('labels an active unsuperseded unrevoked decision current and accurately shared', () => {
  const { baseline } = freeze(sentinelEngagement(), { newId: p => `${p}_${hex(651)}`, now: () => T0 });
  const blocks = buildScopeProposalBlocks(projectBaseline(baseline, 'internal_full'), T0);
  const decisions = blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.headers.includes('State'));
  expect(decisions?.rows[0][decisions.headers.indexOf('State')]).toBe('current');
  expect(decisions?.rows[0][decisions.headers.indexOf('Sharing')]).toBe('shared as x-0000000000e1');
  expect(cellMarkup(renderHtmlDocument('Scope', [{ id: 'scope', heading: 'Scope', blocks }]))).toContain('<td>current</td>');
  expect(projectBaseline(baseline, 'external_review').decisions).toHaveLength(1);
});

function rendered(markdown: string): { html: string; text: string; tags: string[] } {
  return JSON.parse(execFileSync(process.execPath, ['-e', `
    const html = require('marked').marked.parse(require('node:fs').readFileSync(0, 'utf8'));
    const fragment = require('parse5').parseFragment(html);
    const tags = [];
    const text = node => { if (node.tagName) tags.push(node.tagName); return node.nodeName === '#text' ? node.value : (node.childNodes || []).map(text).join(''); };
    const plain = text(fragment);
    process.stdout.write(JSON.stringify({ html, text: plain, tags }));
  `], { input: markdown, encoding: 'utf8', timeout: 15000 }));
}

it('proves the real renderer recognizes links, blocks, paragraphs and tables', () => {
  const control = rendered('https://evil.example www.evil.example evil@example.com\n\n-- --\n\n- - nested\n\n    code\n\nOrdinary paragraph\n\n| Header |\n| --- |\n| Ordinary cell |');
  expect(control.tags.filter(t => t === 'a')).toHaveLength(3);
  expect(control.tags).toEqual(expect.arrayContaining(['hr', 'ul', 'p', 'table', 'th', 'td']));
  expect(rendered('    code').tags).toEqual(['pre', 'code']);
  expect(control.text).toContain('Ordinary paragraph');
  expect(cellMarkup(control.html)).toContain('<td>Ordinary cell</td>');
});

it('P-P2B-2: writers escape every text context', () => {
  const attack = '<script>alert(1)</script> <img src=x onerror=alert(1)> [link](https://evil.example) https://evil.example HTTP://evil.example ftp://evil.example www.evil.example WWW.evil.example evil@example.com abchttps://evil.example abcwww.evil.example <https://evil.example> &#60;iframe&#62;';
  const contexts: Block[] = [
    { kind: 'heading', level: 1, text: attack }, { kind: 'paragraph', text: attack },
    { kind: 'note', text: attack }, { kind: 'list', items: [attack] },
    { kind: 'table', headers: [attack], rows: [[attack]] },
    { kind: 'paragraph', text: 'Ordinary paragraph' }, { kind: 'table', headers: ['Header'], rows: [['Ordinary cell']] },
  ];
  const output = rendered(renderMarkdown(contexts));
  expect(output.tags).not.toEqual(expect.arrayContaining(['a']));
  expect(output.tags.every(t => ['h1', 'p', 'blockquote', 'ul', 'li', 'table', 'thead', 'tbody', 'tr', 'th', 'td'].includes(t))).toBe(true);
  expect(output.text.split(attack)).toHaveLength(7); // every hostile heading, paragraph, note, item, header and cell remains readable text
  expect(output.html).toContain('<p>Ordinary paragraph</p>');
  expect(cellMarkup(output.html)).toContain('<td>Ordinary cell</td>');
  const html = renderHtmlDocument(attack, [{ id: '\" onclick=\"alert(1)', heading: attack, blocks: contexts }]);
  expect(html).not.toMatch(/<(?:a|img|script|iframe|object|embed|svg|form)\b/i);
  expect(html).not.toContain('id="\"');
  expect(html).toContain('<p>Ordinary paragraph</p>');
  const code = rendered(renderMarkdown([{ kind: 'code', text: attack + '\n```\n````' }]));
  expect(code.tags).toEqual(['pre', 'code']);
  expect(code.text).toContain(attack + '\n```\n````');
});

it.each(['- item', '+ item', '1. item', '1) item', '-- --', '---', '***', '___', '    code', '\tcode', '\n- nested\n\n---'])('keeps leading block syntax inert in each text context: %j', attack => {
  const contexts: Block[] = [
    { kind: 'heading', level: 2, text: attack }, { kind: 'paragraph', text: attack },
    { kind: 'note', text: attack }, { kind: 'list', items: [attack] },
    { kind: 'table', headers: [attack], rows: [[attack]] },
  ];
  const output = rendered(renderMarkdown(contexts));
  expect(output.tags).not.toEqual(expect.arrayContaining(['hr']));
  expect(output.tags).not.toEqual(expect.arrayContaining(['pre']));
  expect(output.tags).not.toEqual(expect.arrayContaining(['code']));
  expect(output.tags.filter(t => t === 'ul')).toHaveLength(1);
  expect(output.tags.filter(t => t === 'li')).toHaveLength(1);
  expect(output.tags.filter(t => t === 'blockquote')).toHaveLength(1);
  expect(output.tags.filter(t => t === 'table')).toHaveLength(1);
});

it('keeps private context sentinels absent through all external block builders and writers', () => {
  const { baseline: stored } = freeze(sentinelEngagement(), { newId: p => `${p}_${hex(610)}`, now: () => T0 });
  const baseline = structuredClone(stored);
  const content = baseline.coveredContent as { context: { title: string; purpose: string } };
  content.context.title = SENTINELS.notes; content.context.purpose = SENTINELS.url;
  baseline.digest = digestCanonical(content); // direct-call control, independent of authoring gates
  const model = projectBaseline(baseline, 'external_review');
  const sections = [buildDiscoveryBlocks, buildScopeProposalBlocks, buildTechnicalHandoffBlocks].map((build, i) => ({ id: 'section-' + i, heading: 'Review', blocks: build(model, T0) }));
  const external = sections.map(s => renderMarkdown(s.blocks)).join('\n') + renderHtmlDocument(model.title, sections);
  for (const sentinel of Object.values(SENTINELS)) expect(external).not.toContain(sentinel);
  expect(external).toContain('Paid orders create ERP sales orders with the external key');
});

const hostile = '<script>alert(1)</script> <img src=x onerror=alert(1)> [link](https://evil.example) https://evil.example `code` ~~~\n# heading\n- item\n| pipe |';
const blocks: Block[] = [
  { kind: 'heading', level: 1, text: hostile }, { kind: 'paragraph', text: hostile }, { kind: 'list', items: [hostile] },
  { kind: 'table', headers: ['H ' + hostile], rows: [[hostile]] }, { kind: 'code', text: hostile + '\n```\n````' }, { kind: 'note', text: 'Links are shown as text.' },
];
it('markdown writer keeps hostile text inert in every block kind', () => {
  const md = renderMarkdown(blocks);
  const outsideFences = md.replace(/^(`{3,})text\n[\s\S]*?\n\1$/gm, '[fenced code]'); // inside a fence Markdown shows the bytes literally (that is the inert form for code); the fence itself cannot be closed early, asserted below
  expect(outsideFences).not.toMatch(/<script|<img|\]\(https/); expect(outsideFences).not.toMatch(/^# heading$/m); expect(outsideFences).not.toMatch(/^- item$/m);
  expect(outsideFences).toContain('[fenced code]'); expect(md).toContain('\n<script>alert(1)</script> <img src=x onerror=alert(1)> [link](https://evil.example)'); // the code block keeps its bytes verbatim, inside the fence only (executing the test showed the earlier whole-document assertion contradicted the fence)
  expect(md).toContain('&lt;script&gt;'); expect(md).toContain('&#124; pipe &#124;');
  expect(md).toMatch(/^`{5}text\n/m); // fence longer than any run inside the code block
  expect(md.endsWith('\n')).toBe(true);
});
it('renders a bounded large inert transformation list without overflowing fence calculation', () => {
  const doc = syntheticEngagement();
  doc.technical.v1.transformations = Array.from({ length: 150000 }, () => '`');
  const { baseline } = freeze(doc, { newId: p => `${p}_${hex(912)}`, now: () => T0 });
  const blocks = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'internal_full'), T0);
  const markdown = renderMarkdown(blocks);
  expect(markdown).toContain('Transformation declarations (inert; not executed)');
  expect(markdown).toMatch(/\n```text\n\[\n  "`"/);
  expect(markdown).toMatch(/\n```\n$/);
});
it('renders large supported open-question lists and tables without argument-limit failures', () => {
  const doc = syntheticEngagement();
  doc.technical.v1.openQuestions = Array.from({ length: 150000 }, () => 'q');
  const { baseline } = freeze(doc, { newId: p => `${p}_${hex(913)}`, now: () => T0 });
  const blocks = buildTechnicalHandoffBlocks(projectBaseline(baseline, 'internal_full'), T0);
  const markdown = renderMarkdown(blocks);
  expect(markdown).toContain('Open questions');
  expect(markdown.match(/^- q$/gm)).toHaveLength(150000);
  const rows = Array.from({ length: 150000 }, () => ['x']);
  const tableMarkdown = renderMarkdown([{ kind: 'table', headers: ['Value'], rows }]);
  expect(tableMarkdown.match(/^\| x \|$/gm)).toHaveLength(150000);
});
it('html writer escapes text and attributes, embeds only the fixed hashed stylesheet and no script, link or external resource', () => {
  const html = renderHtmlDocument('T ' + hostile, [{ id: 'one', heading: hostile, blocks }]);
  // Markup is judged tag by tag, never by substring: an escaped "onerror=" inside text is data. Every tag must be structural and carry only allowlisted attributes; every "<" in the file must open such a tag (the doctype is the one exception), so no stray angle bracket survives escaping.
  const STRUCTURAL = new Set(['html', 'head', 'meta', 'title', 'style', 'body', 'nav', 'ul', 'ol', 'li', 'section', 'h1', 'h2', 'h3', 'h4', 'p', 'table', 'caption', 'thead', 'tbody', 'tr', 'th', 'td', 'blockquote', 'pre', 'code', 'br', 'hr', 'em', 'strong', 'main', 'header', 'footer', 'article', 'aside', 'div', 'time', 'span', 'dl', 'dt', 'dd']);
  const TAG = /<\/?([a-zA-Z][\w-]*)((?:\s+[^\s"'>/=]+="[^"]*")*)\s*\/?>/g; const tags = [...html.matchAll(TAG)];
  for (const [, name, attrs] of tags) { expect(STRUCTURAL.has(name.toLowerCase())).toBe(true); if (name === 'td' && /^ data-label="[^"<>]*"$/.test(attrs)) continue; if (name === 'div' && /^ class="table-wrap(?: references)?" tabindex="0"$/.test(attrs)) continue; expect(attrs).toMatch(/^(\s+(lang|charset|name|content|http-equiv|id|aria-label|scope|class|role|colspan|headers)="[^"<>]*")*$/); }
  expect(html.split('<').length - 1).toBe(tags.length + 1); expect(html.startsWith('<!doctype html>')).toBe(true);
  expect(html).not.toMatch(/<(script|img|a|link|iframe|object|embed|svg|form|input|button|base|video|audio|source|template)\b/i); expect(PACKAGE_STYLESHEET).not.toMatch(/url\(|@import|expression\(/i);
  expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  expect(html).toContain('https://evil.example'); // shown as text only
  expect((html.match(/<style>/g) ?? []).length).toBe(1); expect(html).toContain(`<style>${PACKAGE_STYLESHEET}</style>`);
  expect(PACKAGE_STYLESHEET_CSP_HASH).toBe(`'sha256-${createHash('sha256').update(PACKAGE_STYLESHEET, 'utf8').digest('base64')}'`);
  expect(html).toContain(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${PACKAGE_STYLESHEET_CSP_HASH}">`);
  expect(html).toMatch(/^<!doctype html>\n<html lang="en">/);
});
it('block builders cover the three documents for both audiences without private content in the external one', () => {
  const doc = syntheticEngagement(); doc.delivery.commercialInputs = { disposition: 'provided', price: 'PRIVATE-PRICE-SENTINEL' }; doc.discovery.interviewNotes = 'PRIVATE-NOTE-SENTINEL';
  const { baseline } = freeze(doc, { newId: p => `${p}_${hex(600)}`, now: () => T0 });
  const external = projectBaseline(baseline, 'external_review'); const internal = projectBaseline(baseline, 'internal_full');
  for (const build of [buildDiscoveryBlocks, buildScopeProposalBlocks, buildTechnicalHandoffBlocks]) {
    const ext = renderMarkdown(build(external, T0)); const int = renderMarkdown(build(internal, T0));
    expect(ext).not.toMatch(/SENTINEL|req_|del_|eng_/); expect(ext).toContain('Draft'); expect(ext).toContain(`generated ${T0}`); expect(int.length).toBeGreaterThan(ext.length);
  }
  expect(renderMarkdown(buildScopeProposalBlocks(external, T0))).toContain('x-0000000000a1');
  expect(renderMarkdown(buildTechnicalHandoffBlocks(external, T0))).toContain('not included in the external review package');
  expect(renderMarkdown(buildTechnicalHandoffBlocks(internal, T0))).toContain('| name | externalId | direct |');
  expect(renderMarkdown(buildDiscoveryBlocks(internal, T0))).toContain('The storefront owns the customer record');
});
it('renders every unshared record in the internal full scope document and none of them externally (Codex R8)', () => {
  const doc = syntheticEngagement();
  doc.scope.requirements.push({ id: 'req_' + hex(2), status: 'active', shareable: false, statement: 'INTERNAL-ONLY requirement', kind: 'business', sourceResponseIds: [] });
  doc.delivery.deliverables.push({ id: 'del_' + hex(2), status: 'active', shareable: false, title: 'INTERNAL-ONLY deliverable', responsibleRole: 'ops' });
  doc.scope.inclusions.push({ id: 'inc_' + hex(2), status: 'active', shareable: false, statement: 'INTERNAL-ONLY inclusion', disposition: { kind: 'unresolved', ownerRole: 'lead', condition: 'decide' } });
  doc.scope.exclusions.push({ id: 'exc_' + hex(2), status: 'active', shareable: false, statement: 'INTERNAL-ONLY exclusion' });
  doc.delivery.acceptanceCriteria.push({ id: 'ac_' + hex(2), status: 'active', shareable: false, statement: 'INTERNAL-ONLY criterion', tolerance: { required: false } });
  doc.decisions.push({ id: 'dec_' + hex(2), status: 'active', shareable: false, statement: 'INTERNAL-ONLY decision', rationale: 'because', responsibleRole: 'lead', decidedAt: T0 });
  doc.scope.requirements.push({ id: 'req_' + hex(3), status: 'retired', retiredReason: 'dropped', shareable: false, statement: 'RETIRED requirement', kind: 'business', sourceResponseIds: [] });
  const { baseline } = freeze(doc, { newId: p => `${p}_${hex(601)}`, now: () => T0 });
  const internal = renderMarkdown(buildScopeProposalBlocks(projectBaseline(baseline, 'internal_full'), T0)); const external = renderMarkdown(buildScopeProposalBlocks(projectBaseline(baseline, 'external_review'), T0));
  for (const s of ['INTERNAL-ONLY requirement', 'INTERNAL-ONLY deliverable', 'INTERNAL-ONLY inclusion', 'INTERNAL-ONLY exclusion', 'INTERNAL-ONLY criterion', 'INTERNAL-ONLY decision']) { expect(internal).toContain(s); expect(external).not.toContain(s); }
  expect(internal).toContain('| internal |'); expect(internal).toContain('shared as x-0000000000a1'); expect(internal).not.toContain('RETIRED requirement'); // retired rows are history, not scope
  expect(internal).toContain('REQUIRED — not yet stated'); // the acceptance matrix shows the tolerance term, not yes/no; the Markdown escaper touches only ASCII markup characters, so the em dash is emitted as itself (executing the test corrected the entity expectation)
});
it('renders the stated tolerance term in the acceptance matrix for both audiences, not a yes/no flag (Codex R14, rendered path)', () => {
  const doc = syntheticEngagement(); doc.delivery.acceptanceCriteria[0].tolerance = { required: true, value: '0.01 minor units' };
  const { baseline } = freeze(doc, { newId: p => `${p}_${hex(602)}`, now: () => T0 });
  for (const audience of ['external_review', 'internal_full'] as const) expect(renderMarkdown(buildScopeProposalBlocks(projectBaseline(baseline, audience), T0))).toContain('| 0.01 minor units |');
});
it('renders the shared inclusion-to-deliverable relationship inertly in the external traceability table, with no internal IDs (Codex B1)', () => {
  const doc = syntheticEngagement(); doc.scope.inclusions[0].statement = '<script>alert(1)</script> [x](https://evil.example)';
  const model = projectBaseline(freeze(doc, { newId: p => `${p}_${hex(603)}`, now: () => T0 }).baseline, 'external_review');
  const md = renderMarkdown(buildScopeProposalBlocks(model, T0)); const html = renderHtmlDocument('Scope', [{ id: 'scope-proposal', heading: 'Scope and proposal', blocks: buildScopeProposalBlocks(model, T0) }]);
  expect(md).toContain('| Delivered in | x-00000000ff02 | x-0000000000d1 |'); expect(cellMarkup(html)).toContain('<td>Delivered in</td><td>x-00000000ff02</td><td>x-0000000000d1</td>');
  expect(md).not.toMatch(/<script|\]\(https/); expect(html).not.toMatch(/<script|<a[\s>]|href=/); // Markdown link syntax is escaped; in HTML the bracket text is inert escaped text
  expect(md + html).not.toMatch(/\b(inc|del|req)_[0-9a-f]{8}\b/);
});
it('attributes requirement tests to the requirement type only in the internal handoff matrix, even when another type shares its ID', () => {
  const doc = syntheticEngagement(); // IDs are unique within a type: an acceptance criterion may carry the requirement's ID and its own tested_by link
  doc.delivery.acceptanceCriteria.push({ id: 'req_' + hex(1), status: 'active', shareable: false, statement: 'Criterion sharing the requirement id', tolerance: { required: false } });
  doc.links.push({ id: 'link_' + hex(9), kind: 'tested_by', from: { type: 'acceptance_criterion', id: 'req_' + hex(1) }, to: { type: 'mapping', id: 'map_' + hex(1) } });
  const internal = renderMarkdown(buildTechnicalHandoffBlocks(projectBaseline(freeze(doc, { newId: p => `${p}_${hex(604)}`, now: () => T0 }).baseline, 'internal_full'), T0));
  expect(internal).not.toContain('map_00000001, map_00000001');
  expect(internal).toMatch(/\| Paid orders create ERP sales orders with the external key \| map_00000001 \|/);
});
