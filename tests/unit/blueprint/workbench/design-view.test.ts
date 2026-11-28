const { createLifecycle } = require('../../../../src/blueprint/workbench/ui/lifecycle.js');
const { proposeDesignBindings, designNotice } = require('../../../../src/blueprint/workbench/ui/view.js');
const ordinary = require('../../../../src/blueprint/workbench/ui/ordinary-adapter.js');
import { proposeBindings } from '../../../../src/blueprint/design/binding';
import { syntheticEngagement } from '../engagement/fixtures';
import { syntheticCatalog } from '../design/fixtures';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const snapshot = { digest: 'a'.repeat(64), generation: 0 };
function envelope(overrides = {}) {
  return { ok: true, session: { sessionId: 'fictional-session', revision: 0 }, document: { technical: { objects: [] as unknown[], mappings: [{ id: 'm', status: 'active', goldenCases: [] as unknown[] }] } }, snapshot, catalogGeneration: 0, bindingsGeneration: 0, ...overrides };
}
function setup(initial = envelope()) {
  const fetcher = jest.fn(); const lifecycle = createLifecycle('fictional-launch', fetcher);
  lifecycle.activate(initial); const adapter = ordinary.create({ lifecycle });
  const respond = (body: unknown, status = 200) => fetcher.mockResolvedValueOnce({ ok: status < 400, status, json: async () => body });
  return { lifecycle, adapter, fetcher, respond };
}
test('does not compute aids on activation; exposes unknown catalog truthfully', () => {
  const f = setup(); expect(f.fetcher).not.toHaveBeenCalled();
  expect(f.adapter.snapshot().design.catalog).toBeNull();
});

test.each(['review', 'catalog'])('preserves displayed check results after %s responses', async action => {
  const technicalChecks = { m: { ok: true, goldenPassed: 1, goldenTotal: 1 } };
  const contractValidation = { ok: true };
  const f = setup(envelope({ results: technicalChecks, contractValidation, releaseReview: { technicalChecks, contractValidation } }));
  expect(f.adapter.snapshot().technicalChecks).toEqual(technicalChecks);
  f.respond(envelope({ releaseReview: { technicalChecks, contractValidation } }));
  const response = action === 'review'
    ? await f.adapter.reviewDesignTests('m', 'Reviewer', 'Reviewed synthetic examples')
    : await f.adapter.clearDesignCatalog();
  expect(response.ok).toBe(true);
  expect(f.adapter.snapshot().technicalChecks).toEqual(technicalChecks);
  expect(f.adapter.snapshot().contractValidation).toEqual(contractValidation);
});
test('enumerates every exact-case candidate identically to the portable binding library', () => {
  const doc = syntheticEngagement(); const catalog = syntheticCatalog();
  catalog.systems.push({ ...structuredClone(catalog.systems[0]), systemKey: 'duplicate' });
  doc.technical.objects[0].apiObject = catalog.systems[0].objects[0].apiObject;
  expect(proposeDesignBindings(doc, catalog)).toEqual(proposeBindings(doc, catalog));
});
test('correlates confirmed import metadata and discards choices after a generation mismatch', async () => {
  const f = setup(); const catalog = syntheticCatalog();
  f.respond(envelope({ catalogGeneration: 1, bindingsGeneration: 1 }));
  expect(await f.adapter.importDesignCatalog(new TextEncoder().encode(JSON.stringify(catalog)))).toEqual({ ok: true });
  expect(f.adapter.snapshot().design.catalog).toEqual(catalog);
  f.respond({ ok: true, snapshot, catalogGeneration: 2, bindingsGeneration: 2, diagnostics: [], omitted: 0 });
  expect((await f.adapter.designDiagnostics()).stale).toBe(true);
  expect(f.adapter.snapshot().design.catalog).toBeNull();
});
test('keeps passive refusals bounded and distinct without retry or manual mutation uncertainty', async () => {
  const f = setup(); f.respond({ ok: false, code: 'design_response_limit' }, 422);
  expect(await f.adapter.designDiagnostics()).toMatchObject({ ok: false, code: 'design_response_limit' });
  expect(f.fetcher).toHaveBeenCalledTimes(1); expect(f.lifecycle.state().mutationUncertain).toBe(false);
});

test('explains traversal-work refusal independently of complete response size', () => {
  expect(designNotice({ code: 'design_diagnostic_work_limit' })).toBe('The diagnostic traversal exceeds its work limit. Continue with the manual editor.');
});
test('rejects late passive completion when pending input changes', async () => {
  const f = setup(); let complete: (value: unknown) => void = () => {};
  f.fetcher.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
  const request = f.adapter.designDrafts('m'); f.lifecycle.setPending('purpose', 'operator edit');
  complete({ ok: true, status: 200, json: async () => ({ ok: true, snapshot, catalogGeneration: 0, bindingsGeneration: 0, drafts: [] as unknown[] }) });
  expect(await request).toMatchObject({ ok: false, stale: true });
});
test('requires explicit expected JSON and preserves the full nested draft through the ordinary edit route', async () => {
  const f = setup(); const input = { fields: { order: { rows: [{ code: 'x' }], flag: true }, other: 3 }, metadata: {} };
  expect((await f.adapter.addDesignDraft('m', 'Example', JSON.stringify(input), '', snapshot)).ok).toBe(false);
  expect(f.fetcher).not.toHaveBeenCalled(); f.respond(envelope());
  expect((await f.adapter.addDesignDraft('m', 'Example', JSON.stringify(input), '{"fields":{"result":"yes"}}', snapshot)).ok).toBe(true);
  const call = f.fetcher.mock.calls[0]; expect(call[0]).toBe('/api/workbench/session/edit');
  expect(JSON.parse(call[1].body).edit.patch.goldenCases[0]).toEqual({ name: 'Example', input, expected: { fields: { result: 'yes' } } });
});
test('maps all five refusal codes to fixed notices independent of hostile payload text', () => {
  for (const code of ['draft_array_index_limit', 'draft_array_property_conflict', 'draft_array_size_limit', 'draft_path_depth_limit', 'design_response_limit', 'design_result_unavailable']) {
    expect(designNotice({ code, message: '<img src=x onerror=alert(1)>' })).toMatch(/manual/i);
    expect(designNotice({ code, message: '<img src=x onerror=alert(1)>' })).not.toContain('<img');
  }
});
test('provides labeled optional advisory controls inside Technical design', () => {
  const html = readFileSync(join(__dirname, '../../../../src/blueprint/workbench/ui/view.html'), 'utf8');
  const technical = html.slice(html.indexOf('<h2 id="technical-heading">'));
  expect(technical).toContain('Design aids'); expect(technical).toContain('catalogs are not saved');
  for (const id of ['design-catalog-file', 'design-mapping', 'design-draft-input', 'design-draft-expected', 'design-review-role', 'design-review-statement']) {
    expect(technical).toContain(`id="${id}"`); expect(technical).toContain(`for="${id}"`);
  }
});
test('does not expose an unconfirmed or refused operator catalog', async () => {
  const f = setup(); f.respond({ ok: false, error: 'invalid_catalog' }, 422);
  expect((await f.adapter.importDesignCatalog(new TextEncoder().encode(JSON.stringify(syntheticCatalog())))).ok).toBe(false);
  expect(f.adapter.snapshot().design.catalog).toBeNull(); expect(f.lifecycle.state().mutationUncertain).toBe(false);
});
test('refuses draft insertion at current ten-case capacity or a stale snapshot', async () => {
  const f = setup();
  const input = '{"fields":{},"metadata":{}}'; const expected = '{"error":"Fictional"}';
  expect((await f.adapter.addDesignDraft('m', 'Example', input, expected, { ...snapshot, generation: 1 })).stale).toBe(true);
  expect(f.fetcher).not.toHaveBeenCalled();
  const full = createLifecycle('fictional-launch', f.fetcher);
  full.activate(envelope({ document: { technical: { mappings: [{ id: 'm', status: 'active', goldenCases: Array(10).fill({}) }] } } }));
  expect((await full.addDesignDraft('m', 'Example', input, expected, snapshot)).capacity).toBe(true);
  expect(f.fetcher).not.toHaveBeenCalled();
});
test('binds and reviews only through strict host routes with current expected tokens', async () => {
  const f = setup(); f.respond(envelope({ bindingsGeneration: 1 }));
  await f.adapter.bindDesignCatalog({ obj: { systemKey: 's', objectKey: 'o' } });
  expect(JSON.parse(f.fetcher.mock.calls[0][1].body)).toEqual({ expectedSnapshot: snapshot, expectedCatalogGeneration: 0, expectedBindingsGeneration: 0, bindings: { obj: { systemKey: 's', objectKey: 'o' } } });
  f.respond(envelope({ bindingsGeneration: 1 })); await f.adapter.reviewDesignTests('m', 'Independent role', 'Reviewed');
  expect(f.fetcher.mock.calls[1][0]).toBe('/api/workbench/session/design/test-review');
  expect(JSON.parse(f.fetcher.mock.calls[1][1].body)).toEqual({ mappingId: 'm', reviewerRole: 'Independent role', statement: 'Reviewed', expectedRevision: 0, expectedSnapshot: snapshot });
});

class AidElement {
  value = ''; textContent = ''; disabled = false; hidden = false; id = ''; type = ''; htmlFor = '';
  children: AidElement[] = []; listeners: Record<string, () => unknown> = {}; files: unknown[] = [];
  dataset: Record<string, string> = {};
  constructor(public tagName = 'DIV') {}
  append(...nodes: AidElement[]) { this.children.push(...nodes); }
  replaceChildren(...nodes: AidElement[]) { this.children = nodes; }
  addEventListener(type: string, handler: () => unknown) { this.listeners[type] = handler; }
  removeEventListener(type: string) { delete this.listeners[type]; }
  setAttribute() {}
  async fire(type = 'click') { return this.listeners[type]?.(); }
}
function panelFixture() {
  const html = readFileSync(join(__dirname, '../../../../src/blueprint/workbench/ui/view.html'), 'utf8');
  const nodes: Record<string, AidElement> = {};
  for (const match of html.matchAll(/id="(design-[^"]+)"/g)) { nodes[match[1]] = new AidElement(); nodes[match[1]].id = match[1]; }
  const root = { ownerDocument: { createElement: (tag: string) => new AidElement(tag.toUpperCase()) }, querySelector: (selector: string) => nodes[selector.slice(1)] ?? null };
  let state = { document: { technical: { objects: [] as unknown[], mappings: [{ id: 'm', status: 'active', goldenCases: [] as unknown[] }] } }, revision: 0, pending: {}, pendingVersion: 0, busy: false, blocked: null as string | null, design: { activation: 1, snapshot, catalogGeneration: 0, bindingsGeneration: 0, catalog: null as unknown, bindings: null as unknown } };
  let listener = () => {};
  const adapter = { snapshot: () => state, subscribe: (fn: () => void) => { listener = fn; return () => { listener = () => {}; }; }, designDiagnostics: jest.fn(), designDrafts: jest.fn(), addDesignDraft: jest.fn(), setPending: jest.fn(), discardDesignDraft: jest.fn() };
  const publish = (patch: object) => { state = { ...state, ...patch }; listener(); };
  return { nodes, root, adapter, publish };
}
test('renders hostile diagnostics as inert text and makes no automatic aid calls', async () => {
  const { mountDesignAids } = require('../../../../src/blueprint/workbench/ui/view.js');
  const f = panelFixture(); const panel = mountDesignAids(f.root, f.adapter);
  expect(f.adapter.designDiagnostics).not.toHaveBeenCalled();
  f.adapter.designDiagnostics.mockResolvedValue({ ok: true, diagnostics: [{ message: '<img src=x onerror=alert(1)>', nextAction: '[x](javascript:alert(1))', code: 'advisory', severity: 'advisory' }], omitted: 0 });
  await f.nodes['design-diagnostics-run'].fire();
  expect(f.nodes['design-diagnostics'].children[0].textContent).toContain('<img src=x');
  expect(f.nodes['design-diagnostics'].children[0].children).toHaveLength(0); panel.unmount();
});
test('preserves nested draft and typed expected input across unrelated publication and invalidates admission on selection change', async () => {
  const { mountDesignAids } = require('../../../../src/blueprint/workbench/ui/view.js');
  const f = panelFixture(); const panel = mountDesignAids(f.root, f.adapter);
  const input = { fields: { nested: { value: 1 }, rows: [{ name: 'a' }] }, metadata: {} };
  f.nodes['design-mapping'].value = 'm';
  f.adapter.designDrafts.mockResolvedValue({ ok: true, drafts: [{ draftId: 'd', reason: 'all_fields', input }] });
  await f.nodes['design-drafts-run'].fire(); await f.nodes['design-drafts'].children[0].children[1].fire();
  expect(JSON.parse(f.nodes['design-draft-input'].value)).toEqual(input); expect(f.nodes['design-draft-expected'].value).toBe('');
  f.nodes['design-draft-expected'].value = '{"fields":{}}'; await f.nodes['design-draft-expected'].fire('input'); f.publish({ busy: true });
  expect(f.nodes['design-draft-expected'].value).toBe('{"fields":{}}');
  f.nodes['design-mapping'].value = 'different'; await f.nodes['design-mapping'].fire('change');
  await f.nodes['design-draft-add'].fire(); expect(f.adapter.addDesignDraft).not.toHaveBeenCalled(); panel.unmount();
});
test('drops late panel completion after teardown without a DOM write or installed listener', async () => {
  const { mountDesignAids } = require('../../../../src/blueprint/workbench/ui/view.js');
  const f = panelFixture(); let resolve: (value: unknown) => void = () => {};
  f.adapter.designDiagnostics.mockReturnValue(new Promise(done => { resolve = done; }));
  const panel = mountDesignAids(f.root, f.adapter); const pending = f.nodes['design-diagnostics-run'].fire();
  panel.unmount(); resolve({ ok: true, diagnostics: [{ message: 'late' }], omitted: 0 }); await pending;
  expect(f.nodes['design-diagnostics'].children).toHaveLength(0); expect(f.nodes['design-diagnostics-run'].listeners).toEqual({});
});
test('teardown of the ordinary adapter invalidates a pending catalog import and local metadata', async () => {
  const f = setup(); let complete: (value: unknown) => void = () => {};
  f.fetcher.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
  const pending = f.adapter.importDesignCatalog(new TextEncoder().encode(JSON.stringify(syntheticCatalog())));
  f.adapter.dispose(); complete({ ok: true, status: 200, json: async () => envelope({ catalogGeneration: 1, bindingsGeneration: 1 }) });
  expect(await pending).toMatchObject({ ok: false, stale: true }); expect(f.lifecycle.designState().catalog).toBeNull();
});
test('keeps newer operator expected JSON when an older example insertion completes', async () => {
  const { mountDesignAids } = require('../../../../src/blueprint/workbench/ui/view.js');
  const f = panelFixture(); const panel = mountDesignAids(f.root, f.adapter); f.nodes['design-mapping'].value = 'm';
  f.adapter.designDrafts.mockResolvedValue({ ok: true, drafts: [{ draftId: 'd', reason: 'all_fields', input: { fields: { x: 1 }, metadata: {} } }] });
  await f.nodes['design-drafts-run'].fire(); await f.nodes['design-drafts'].children[0].children[1].fire();
  f.nodes['design-draft-expected'].value = '{"fields":{"x":1}}';
  let resolve: (value: unknown) => void = () => {};
  f.adapter.addDesignDraft.mockReturnValue(new Promise(done => { resolve = done; }));
  const saving = f.nodes['design-draft-add'].fire(); f.nodes['design-draft-expected'].value = '{"fields":{"x":2}}';
  resolve({ ok: true }); await saving;
  expect(f.nodes['design-draft-expected'].value).toBe('{"fields":{"x":2}}'); panel.unmount();
});
test('preserves a complete multi-field draft larger than 256 KiB without an extra editor-only truncation', async () => {
  const f = setup(); const input = { fields: Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`key${i}${'x'.repeat(19000)}`, 'sample-text'])), metadata: {} };
  f.respond(envelope()); expect((await f.adapter.addDesignDraft('m', 'Full draft', JSON.stringify(input), '{"fields":{}}', snapshot)).ok).toBe(true);
  expect(JSON.parse(f.fetcher.mock.calls[0][1].body).edit.patch.goldenCases[0].input).toEqual(input);
});
test('never presents old local bindings after a foreign binding generation appears', async () => {
  const f = setup(); f.respond(envelope({ catalogGeneration: 1, bindingsGeneration: 1 }));
  await f.adapter.importDesignCatalog(new TextEncoder().encode(JSON.stringify(syntheticCatalog())));
  f.respond(envelope({ catalogGeneration: 1, bindingsGeneration: 2 }));
  await f.adapter.reviewDesignTests('m', 'role', 'statement');
  expect(f.adapter.snapshot().design.bindings).toBeNull(); expect(f.adapter.snapshot().design.catalog).not.toBeNull();
});
test('uses a fixed generic notice for unknown or inherited error-code names', () => {
  for (const code of ['toString', 'constructor', '<img src=x>']) expect(typeof designNotice({ code })).toBe('string');
});
test('discards local catalog metadata when a request context mismatches after submission', async () => {
  const f = setup(); f.respond(envelope({ catalogGeneration: 1, bindingsGeneration: 1 }));
  await f.adapter.importDesignCatalog(new TextEncoder().encode(JSON.stringify(syntheticCatalog())));
  let complete: (value: unknown) => void = () => {};
  f.fetcher.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
  const request = f.adapter.designDiagnostics(); f.lifecycle.setPending('purpose', 'Newer local text');
  complete({ ok: true, status: 200, json: async () => ({ ok: true, snapshot, catalogGeneration: 1, bindingsGeneration: 1, diagnostics: [] as unknown[], omitted: 0 }) });
  expect(await request).toMatchObject({ ok: false, stale: true }); expect(f.adapter.snapshot().design.catalog).toBeNull();
});
test('removes rendered catalog choices immediately when local metadata becomes unknown', () => {
  const { mountDesignAids } = require('../../../../src/blueprint/workbench/ui/view.js');
  const f = panelFixture(); const panel = mountDesignAids(f.root, f.adapter);
  const document = syntheticEngagement(); const design = { ...f.adapter.snapshot().design, catalog: syntheticCatalog() };
  f.publish({ document, design }); expect(f.nodes['design-bindings'].children.length).toBeGreaterThan(0);
  f.publish({ design: { ...design, catalog: null } }); expect(f.nodes['design-bindings'].children).toHaveLength(0); panel.unmount();
});
test('shows the exact locally confirmed binding after tracked completion publishes its new generation first', () => {
  const { mountDesignAids } = require('../../../../src/blueprint/workbench/ui/view.js');
  const f = panelFixture(); const panel = mountDesignAids(f.root, f.adapter);
  const document = syntheticEngagement(); const design = { ...f.adapter.snapshot().design, catalog: syntheticCatalog(), bindingsGeneration: 1 };
  f.publish({ document, design });
  const ref = { systemKey: 'synthetic-source', objectKey: 'synthetic-order' };
  f.publish({ design: { ...design, bindings: { obj_00000001: ref } } });
  expect(f.nodes['design-bindings'].children.find(element => element.tagName === 'SELECT')?.value).toBe(JSON.stringify(ref)); panel.unmount();
});
test('does not dispatch a new aid command through a disposed UI adapter', async () => {
  const f = setup(); f.adapter.dispose();
  expect(await f.adapter.designDiagnostics()).toMatchObject({ ok: false, stale: true }); expect(f.fetcher).not.toHaveBeenCalled();
});

test('marks the session uncertain when typing discards a successful tracked response, keeping the newer input', async () => {
  const f = setup(); let complete: (value: unknown) => void = () => {};
  f.fetcher.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
  const request = f.adapter.reviewDesignTests('m', 'role', 'statement'); f.lifecycle.setPending('purpose', 'Newer local text');
  complete({ ok: true, status: 200, json: async () => envelope({ bindingsGeneration: 1 }) });
  expect(await request).toMatchObject({ ok: false, stale: true });
  expect(f.lifecycle.state().mutationUncertain).toBe(true); expect(f.lifecycle.state().pending).toEqual({ purpose: 'Newer local text' });
});
test('does not mark uncertainty when typing discards a passive result', async () => {
  const f = setup(); let complete: (value: unknown) => void = () => {};
  f.fetcher.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
  const request = f.adapter.designDiagnostics(); f.lifecycle.setPending('purpose', 'Newer local text');
  complete({ ok: true, status: 200, json: async () => ({ ok: true, snapshot, catalogGeneration: 0, bindingsGeneration: 0, diagnostics: [] as unknown[], omitted: 0 }) });
  expect(await request).toMatchObject({ ok: false, stale: true }); expect(f.lifecycle.state().mutationUncertain).toBe(false);
});
test('distinguishes a confirmed binding map from the initial proposal state', async () => {
  const f = setup(); f.respond(envelope({ catalogGeneration: 1, bindingsGeneration: 1 }));
  await f.adapter.importDesignCatalog(new TextEncoder().encode(JSON.stringify(syntheticCatalog())));
  expect(f.adapter.snapshot().design.bindingsConfirmed).toBe(false);
  f.respond(envelope({ catalogGeneration: 1, bindingsGeneration: 2 })); await f.adapter.bindDesignCatalog({});
  expect(f.adapter.snapshot().design.bindingsConfirmed).toBe(true);
  f.respond(envelope({ catalogGeneration: 1, bindingsGeneration: 3 })); await f.adapter.reviewDesignTests('m', 'role', 'statement');
  expect(f.adapter.snapshot().design.bindingsConfirmed).toBe(false);
});
test('renders an object missing from a confirmed binding map as Unbound even with a sole candidate', () => {
  const { mountDesignAids } = require('../../../../src/blueprint/workbench/ui/view.js');
  const f = panelFixture(); const panel = mountDesignAids(f.root, f.adapter);
  const document = syntheticEngagement(); const catalog = syntheticCatalog(); document.technical.objects[0].apiObject = catalog.systems[0].objects[0].apiObject;
  const design = { ...f.adapter.snapshot().design, catalog };
  f.publish({ document, design: { ...design, bindings: {}, bindingsConfirmed: false } });
  const select = () => f.nodes['design-bindings'].children.find(element => element.tagName === 'SELECT');
  expect(select()?.value).not.toBe('');
  f.publish({ design: { ...design, bindings: {}, bindingsConfirmed: true, bindingsGeneration: 1 } });
  expect(select()?.value).toBe(''); panel.unmount();
});
test('removes draft-button handlers when a preview is replaced, invalidated or unmounted', async () => {
  const { mountDesignAids } = require('../../../../src/blueprint/workbench/ui/view.js');
  const f = panelFixture(); const panel = mountDesignAids(f.root, f.adapter); f.nodes['design-mapping'].value = 'm';
  f.adapter.designDrafts.mockResolvedValue({ ok: true, drafts: [{ draftId: 'd', reason: 'all_fields', input: { fields: {}, metadata: {} } }] });
  await f.nodes['design-drafts-run'].fire(); const first = f.nodes['design-drafts'].children[0].children[1];
  expect(Object.keys(first.listeners)).toEqual(['click']);
  await f.nodes['design-drafts-run'].fire(); const second = f.nodes['design-drafts'].children[0].children[1];
  expect(first.listeners).toEqual({}); expect(Object.keys(second.listeners)).toEqual(['click']);
  f.nodes['design-mapping'].value = 'other'; await f.nodes['design-mapping'].fire('change');
  expect(second.listeners).toEqual({});
  f.nodes['design-mapping'].value = 'm'; await f.nodes['design-drafts-run'].fire(); const third = f.nodes['design-drafts'].children[0].children[1];
  panel.unmount(); expect(third.listeners).toEqual({});
});
test('clears the draft editor and admission when the ordinary discard empties pending draft input', async () => {
  const { mountDesignAids } = require('../../../../src/blueprint/workbench/ui/view.js');
  const f = panelFixture(); const panel = mountDesignAids(f.root, f.adapter); f.nodes['design-mapping'].value = 'm';
  f.adapter.designDrafts.mockResolvedValue({ ok: true, drafts: [{ draftId: 'd', reason: 'all_fields', input: { fields: {}, metadata: {} } }] });
  await f.nodes['design-drafts-run'].fire(); await f.nodes['design-drafts'].children[0].children[1].fire();
  f.publish({ pending: { 'designDraft.input': 'x' }, pendingVersion: 1 }); f.nodes['design-draft-expected'].value = '{"fields":{}}';
  f.publish({ pending: {}, pendingVersion: 2 });
  expect(f.nodes['design-draft-input'].value).toBe(''); expect(f.nodes['design-draft-name'].value).toBe(''); expect(f.nodes['design-draft-expected'].value).toBe('');
  await f.nodes['design-draft-add'].fire(); expect(f.adapter.addDesignDraft).not.toHaveBeenCalled(); panel.unmount();
});
test('clears panel-owned draft, review and catalog-file input on a session transition only', async () => {
  const { mountDesignAids } = require('../../../../src/blueprint/workbench/ui/view.js');
  const f = panelFixture(); const panel = mountDesignAids(f.root, f.adapter); f.nodes['design-mapping'].value = 'm';
  f.adapter.designDrafts.mockResolvedValue({ ok: true, drafts: [{ draftId: 'd', reason: 'all_fields', input: { fields: {}, metadata: {} } }] });
  await f.nodes['design-drafts-run'].fire(); await f.nodes['design-drafts'].children[0].children[1].fire();
  f.nodes['design-review-role'].value = 'role'; f.nodes['design-review-statement'].value = 'statement'; f.nodes['design-catalog-file'].value = 'fake-catalog.json';
  f.publish({ design: { ...f.adapter.snapshot().design, snapshot: { ...snapshot, generation: 1 } } });
  expect(f.nodes['design-draft-input'].value).not.toBe(''); expect(f.nodes['design-review-role'].value).toBe('role'); expect(f.nodes['design-catalog-file'].value).not.toBe('');
  f.publish({ design: { ...f.adapter.snapshot().design, activation: 2 } });
  for (const id of ['draft-name', 'draft-input', 'draft-expected', 'review-role', 'review-statement', 'catalog-file']) expect(f.nodes[`design-${id}`].value).toBe('');
  await f.nodes['design-draft-add'].fire(); expect(f.adapter.addDesignDraft).not.toHaveBeenCalled(); panel.unmount();
});
