const { createLifecycle } = require('../../../../src/blueprint/workbench/ui/lifecycle.js');
const ordinary = require('../../../../src/blueprint/workbench/ui/ordinary-adapter.js');

test('publishes a shell-driven activation exactly once', () => {
  const lifecycle = createLifecycle('secret', jest.fn());
  const adapter = ordinary.create({ lifecycle });
  const listener = jest.fn();
  adapter.subscribe(listener);
  lifecycle.activate({ session: { sessionId: 'session', revision: 0 }, document: {} });
  expect(listener).toHaveBeenCalledTimes(1);
  expect(listener.mock.calls[0][0].document).toEqual({});
});

const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { createTestAdapter } = require('../../../fixtures/blueprint-workbench/test-adapter.js');
import { q7Actions, q7Cases, q7Setup } from './q7-support';

class ViewElement {
  tagName: string;
  textContent = '';
  children: ViewElement[] = [];
  listeners: Record<string, () => void> = {};
  id = '';
  type = '';
  value = '';
  name = '';
  disabled = false;
  options: { value: string }[] = [];
  form: { dataset: { section: string } } | null = null;
  ownerDocument: ViewDocument;
  constructor(tag: string, doc: ViewDocument) { this.tagName = tag.toUpperCase(); this.ownerDocument = doc; }
  append(child: ViewElement) { this.children.push(child); }
  replaceChildren() { this.children = []; }
  querySelector(selector: string) { return selector === '#readiness-list' ? this : selector === '[data-workbench-status]' ? this.ownerDocument.elements.status ?? null : this.ownerDocument.querySelector(selector) ?? (selector.startsWith('#') ? this.ownerDocument.getElementById(selector.slice(1)) : null); }
  querySelectorAll() { return []; }
  addEventListener(type: string, listener: () => void) { this.listeners[type] = listener; }
  removeEventListener(type: string) { delete this.listeners[type]; }
  closest() { return null; }
  hasAttribute() { return false; }
  focus() { this.ownerDocument.focused = this; }
  scrollIntoView() {}
  click() { this.listeners.click?.(); }
}
class ViewDocument {
  elements: Record<string, ViewElement> = {};
  focused: ViewElement | null = null;
  createElement(tag: string) { return new ViewElement(tag, this); }
  getElementById(id: string) { return this.elements[id] ?? null; }
  querySelector(selector: string) { return this.elements[selector] ?? null; }
}

function viewFixture() {
  const doc = new ViewDocument();
  const root = new ViewElement('ul', doc);
  const heading = new ViewElement('h2', doc);
  const status = new ViewElement('p', doc);
  const select = new ViewElement('select', doc);
  select.name = 'resolveUnknown.id';
  select.form = { dataset: { section: 'resolveUnknown' } };
  select.options = [{ value: 'old' }, { value: 'u2' }]; select.value = 'old';
  doc.elements['readiness-heading'] = heading; doc.elements.status = status; doc.elements['#resolve-unknown'] = select;
  const inner = createTestAdapter({ document: { technical: {} } });
  let readiness: unknown = { stages: { draft: { status: 'blocked', findings: [{ code: 'critical_unknown_unresolved', message: 'Unknown needs resolution', nextAction: 'Resolve it', records: [{ type: 'unknown', id: 'u2' }] }] } } };
  const setPending = jest.fn((key: string, value: string) => inner.setPending(key, value));
  const adapter = { ...inner, setPending, snapshot: () => ({ ...inner.snapshot(), readiness }) };
  return { doc, root, select, status, inner, adapter, setPending, setReadiness: (value: unknown) => { readiness = value; } };
}

test('renders readiness and navigates using the test adapter without network access', () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const f = viewFixture();
  const network = jest.spyOn(global, 'fetch');
  const mounted = mount(f.root, f.adapter);
  const stage = f.root.children[0];
  expect(stage.children[0].textContent).toBe('draft: blocked');
  const finding = stage.children[1].children[0];
  expect(finding.textContent).toContain('Unknown needs resolution');
  finding.children[0].click();
  expect(f.setPending).toHaveBeenCalledTimes(1);
  expect(f.setPending).toHaveBeenCalledWith('resolveUnknown.id', 'u2');
  expect(f.doc.focused).toBe(f.select);
  expect(network).not.toHaveBeenCalled();
  mounted.unmount(); network.mockRestore();
});

test('keeps a pending draft when a finding points at another record', () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const f = viewFixture();
  f.inner.setPending('resolveUnknown.decision', 'draft');
  const mounted = mount(f.root, f.adapter);
  f.root.children[0].children[1].children[0].children[0].click();
  expect(f.setPending).not.toHaveBeenCalled();
  expect(f.select.value).toBe('old');
  expect(f.status.textContent).toContain('pending form');
  mounted.unmount();
});

test('unmount detaches listeners and stops rendering, including repeated unmount', () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const f = viewFixture();
  const mounted = mount(f.root, f.adapter);
  const button = f.root.children[0].children[1].children[0].children[0];
  mounted.unmount(); mounted.unmount();
  f.setReadiness(null); f.inner.setPending('other', 'changed');
  expect(f.root.children).toHaveLength(1);
  button.click(); expect(f.setPending).not.toHaveBeenCalled();
});

test('acceptance findings choose the latest baseline unless acceptance input is pending', () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  for (const conflict of [false, true]) {
    const f = viewFixture();
    const select = new ViewElement('select', f.doc);
    select.id = 'acceptance-baseline';
    select.name = 'acceptance.baselineId';
    select.form = { dataset: { section: 'acceptance' } };
    select.options = [{ value: 'first' }, { value: 'latest' }]; select.value = 'first';
    f.doc.elements['#acceptance-baseline'] = select;
    const inner = createTestAdapter({ document: { technical: {}, history: { baselines: [{ id: 'first' }, { id: 'latest' }] } } });
    if (conflict) inner.setPending('acceptance.actorRole', 'draft');
    const setPending = jest.fn((key: string, value: string) => inner.setPending(key, value));
    const adapter = { ...inner, setPending, snapshot: () => ({ ...inner.snapshot(), readiness: { stages: { acceptance: { status: 'blocked', findings: [{ code: 'none_recorded', message: 'Missing', nextAction: 'Accept' }] } } } }) };
    const mounted = mount(f.root, adapter);
    f.root.children[0].children[1].children[0].children[0].click();
    if (conflict) { expect(setPending).not.toHaveBeenCalled(); expect(select.value).toBe('first'); expect(f.status.textContent).toContain('pending form'); }
    else { expect(setPending).toHaveBeenCalledWith('acceptance.baselineId', 'latest'); expect(select.value).toBe('latest'); }
    mounted.unmount();
  }
});

test('records the latest baseline even when the select already shows it', () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const f = viewFixture(); const select = new ViewElement('select', f.doc);
  select.id = 'acceptance-baseline'; select.name = 'acceptance.baselineId'; select.value = 'latest'; select.options = [{ value: 'latest' }];
  f.doc.elements['#acceptance-baseline'] = select;
  const inner = createTestAdapter({ document: { technical: {}, history: { baselines: [{ id: 'latest' }] } } });
  const setPending = jest.fn((key: string, value: string) => inner.setPending(key, value));
  const adapter = { ...inner, setPending, snapshot: () => ({ ...inner.snapshot(), readiness: { stages: { acceptance: { status: 'blocked', findings: [{ code: 'none_recorded', message: 'Missing', nextAction: 'Accept' }] } } } }) };
  const mounted = mount(f.root, adapter);
  f.root.children[0].children[1].children[0].children[0].click();
  expect(setPending).toHaveBeenCalledWith('acceptance.baselineId', 'latest');
  mounted.unmount();
});

test('ignores a publication already queued when unmounted', () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const f = viewFixture();
  let queued: () => void = () => {};
  const adapter = { ...f.adapter, subscribe: (listener: () => void) => { queued = listener; return () => {}; } };
  const mounted = mount(f.root, adapter);
  mounted.unmount(); f.setReadiness(null); queued();
  expect(f.root.children).toHaveLength(1);
});

test('view source does not include shell authority or credentials', () => {
  const source = readFileSync(join(__dirname, '../../../../src/blueprint/workbench/ui/view.js'), 'utf8');
  for (const forbidden of ['token', 'fetch', 'sessionId', 'recovery', 'largeReview', 'large-review', 'fenceRecovery', 'inspectSession', 'adoptReviewed', 'startLargeReview', 'release']) expect(source).not.toContain(forbidden);
});

test('authoring forms are bound by the view rather than the shell', () => {
  const source = readFileSync(join(__dirname, '../../../../src/blueprint/workbench/ui/app.js'), 'utf8');
  expect(source).not.toContain("form.addEventListener('submit'");
  expect(source).not.toContain("contextForm.addEventListener('submit'");
  expect(source).not.toContain("acceptanceForm.addEventListener('submit'");
});

class AuthorElement {
  id = ''; name = ''; type = ''; value = ''; textContent = ''; disabled = false;
  dataset: Record<string, string> = {}; children: AuthorElement[] = [];
  elements: (AuthorElement[] & { namedItem?: (name: string) => AuthorElement | undefined }) = [];
  listeners: Record<string, ((event: any) => unknown)[]> = {};
  constructor(public tagName: string, public ownerDocument: AuthorDocument) { this.tagName = tagName.toUpperCase(); }
  get options() { return this.children; }
  get selectedOptions() { return this.children.filter(item => item.value === this.value).slice(0, 1); }
  append(...items: (AuthorElement | string)[]) { for (const item of items) if (typeof item !== 'string') this.children.push(item); if (!this.value && this.children.length && this.tagName === 'SELECT') this.value = this.children[0].value; }
  replaceChildren(...items: AuthorElement[]) { this.children = []; this.value = ''; this.append(...items); }
  querySelector(selector: string) { return selector === '#readiness-list' ? this : selector === '[data-workbench-status]' ? this.ownerDocument.getElementById('status') : selector.startsWith('#') ? this.ownerDocument.getElementById(selector.slice(1)) : this.ownerDocument.querySelector(selector); }
  querySelectorAll() { return this.ownerDocument.forms; }
  addEventListener(type: string, handler: (event: any) => unknown) { (this.listeners[type] ??= []).push(handler); }
  removeEventListener(type: string, handler: (event: any) => unknown) { this.listeners[type] = (this.listeners[type] ?? []).filter(item => item !== handler); }
  async fire(type: string, target = this) { await Promise.all((this.listeners[type] ?? []).map(handler => handler({target, preventDefault() {}}))); }
  dispatchEvent() { return true; }
  cloneNode() { const copy = new AuthorElement(this.tagName, this.ownerDocument); copy.value = this.value; copy.textContent = this.textContent; return copy; }
  reset() {}
  closest() { return null; }
  hasAttribute() { return false; }
  focus() {}
  scrollIntoView() {}
}
class AuthorDocument {
  nodes: Record<string, AuthorElement> = {}; names: Record<string, AuthorElement> = {};
  forms: AuthorElement[] = [];
  defaultView = { confirm: () => true, Event: class { constructor(public type: string) {} }, Option: class { value: string; textContent: string; constructor(text: string, value: string) { this.textContent = text; this.value = value; } } };
  createElement(tag: string) { return new AuthorElement(tag, this); }
  createTextNode(text: string) { const node = this.createElement('text'); node.textContent = text; return node; }
  getElementById(id: string) { return this.nodes[id] ??= this.createElement(id.endsWith('list') ? 'ul' : 'select'); }
  querySelector(selector: string) { const match = selector.match(/^\[name="(.+)"\]$/); return match ? (this.names[match[1]] ??= this.createElement('input')) : this.nodes[selector.startsWith('#') ? selector.slice(1) : selector] ?? null; }
  querySelectorAll() { return this.forms; }
  form(section: string, fields: Record<string, string>, id?: string) {
    const form = this.createElement('form'); form.dataset.section = section;
    for (const [name, value] of Object.entries(fields)) { const input = this.createElement('input'); input.name = name; input.value = value; this.names[name] = input; form.elements.push(input); }
    form.elements.namedItem = name => form.elements.find(item => item.name === name);
    if (id) this.nodes[id] = form; else this.forms.push(form);
    return form;
  }
}

// Build the test controls from the same fragment the server inserts into the shell.
function fragmentFixture() {
  const { parseDocument } = require('htmlparser2');
  const fragment = readFileSync(join(__dirname, '../../../../src/blueprint/workbench/ui/view.html'), 'utf8');
  const doc = new AuthorDocument();
  const root = doc.createElement('div');
  const attributes = new Map<AuthorElement, Record<string, string>>();
  function add(node: any, parent: AuthorElement, form?: AuthorElement) {
    if (node.type !== 'tag') return;
    const el = doc.createElement(node.name);
    const attrs: Record<string, string> = node.attribs;
    attributes.set(el, attrs);
    el.id = attrs.id ?? ''; el.name = attrs.name ?? ''; el.type = attrs.type ?? '';
    el.value = attrs.value ?? '';
    if (attrs['data-section'] !== undefined) el.dataset.section = attrs['data-section'];
    if (el.id) doc.nodes[el.id] = el;
    if (el.name) doc.names[el.name] = el;
    if (node.name === 'form') {
      form = el;
      if (attrs['data-section'] !== undefined) doc.forms.push(el);
      el.elements.namedItem = name => el.elements.find(item => item.name === name);
    } else if (form && ['input', 'textarea', 'select', 'button'].includes(node.name)) form.elements.push(el);
    parent.append(el);
    for (const child of node.children ?? []) add(child, el, form);
  }
  for (const node of parseDocument(fragment).children) add(node, root);
  root.querySelector = (selector: string) => {
    if (selector === '[data-workbench-status]') return [...attributes].find(([, attrs]) => Object.hasOwn(attrs, 'data-workbench-status'))?.[0] ?? null;
    return selector.startsWith('#') ? doc.nodes[selector.slice(1)] ?? null : doc.querySelector(selector);
  };
  root.querySelectorAll = () => doc.forms;
  return { root, doc, attributes };
}

test.each([undefined, 'Recorded external acceptance \u2014 not authenticated by this application'])('acceptance history retains its status and uses only the host-provided label (%s)', acceptanceLabel => {
  const { root, doc } = fragmentFixture();
  const acceptances = [
    { id: 'acc_first', disposition: 'accepted_with_conditions', conditions: [], supersededById: 'acc_second' },
    { id: 'acc_second', disposition: 'accepted', conditions: [], revokedAt: '2026-10-31T01:00:00Z', revokedReason: '<script>untrusted</script>' },
  ];
  const adapter = createTestAdapter({ document: { context: {}, scope: {}, discovery: {}, technical: {}, delivery: {}, history: { acceptances }, decisions: [], capabilities: [], evidence: [], links: [] } });
  const mounted = require('../../../../src/blueprint/workbench/ui/view.js').mount(root, adapter, { acceptanceLabel });
  const suffix = acceptanceLabel ? ` - ${acceptanceLabel}` : '';
  const expected = [`acc_first: accepted_with_conditions${suffix}`, `acc_second: accepted (revoked): <script>untrusted</script>${suffix}`];
  expect(doc.nodes['acceptance-list'].children.map(item => item.textContent)).toEqual(expected);
  expect(doc.nodes['acceptance-list'].children.every(item => item.children.length === 0)).toBe(true);
  adapter.setPending('purpose', 'Unsubmitted text');
  expect(doc.nodes['acceptance-list'].children.map(item => item.textContent)).toEqual(expected);
  mounted.unmount();
});

describe.each(q7Cases)('Q7 $section editor in the ordinary shared fragment', entry => {
  function setup() {
    const f = fragmentFixture(); const server = q7Setup();
    const mounted = require('../../../../src/blueprint/workbench/ui/view.js').mount(f.root, server.adapter);
    const fields = { ...entry.fields };
    if (entry.section === 'acceptance') {
      fields['acceptance.baselineId'] = server.document().history.baselines[0].id;
      fields['acceptance.supersedes'] = server.document().history.acceptances[0].id;
    }
    const form = entry.section === 'acceptance' ? f.doc.nodes['acceptance-form'] : f.doc.forms.find(item => item.dataset.section === entry.section)!;
    const fill = async () => {
      for (const [name, value] of Object.entries(fields)) {
        expect(f.doc.names[name]).toBeDefined(); f.doc.names[name].value = value;
        await form.fire('input', f.doc.names[name]);
      }
    };
    return { ...f, ...server, mounted, fields, form, fill };
  }
  test('submits the named operation and updates the document', async () => {
    const f = setup(); await f.fill(); await f.form.fire('submit');
    expect(f.calls).toHaveLength(1);
    if (entry.edit) expect(f.calls[0].edit).toMatchObject(entry.edit);
    else {
      expect(f.calls[0].supersedes).toBe(f.fields['acceptance.supersedes']);
      expect(f.document().history.acceptances[0].supersededById).toBe(f.document().history.acceptances[1].id);
    }
    expect(f.adapter.snapshot().pending).toEqual({});
    expect(f.root.querySelector('[data-workbench-status]')!.textContent).toContain(entry.edit ? 'Edit applied' : 'Acceptance recorded');
    f.mounted.unmount();
  });
  test('keeps every input and the draft after refusal', async () => {
    const f = setup(); const before = f.adapter.snapshot().document;
    f.respond(async () => ({ ok: false, status: 422, json: async () => ({ ok: false, error: 'rejected' }) }));
    await f.fill(); await f.form.fire('submit');
    expect(f.adapter.snapshot().document).toEqual(before);
    expect(f.adapter.snapshot().pending).toMatchObject(f.fields);
    for (const [name, value] of Object.entries(f.fields)) expect(f.doc.names[name].value).toBe(value);
    f.mounted.unmount();
  });
  const pendingFields = Object.keys(entry.fields).filter(key => entry.section === 'acceptance' ? key === 'acceptance.supersedes' : !key.endsWith('.section'));
  test.each(pendingFields)('preserves %s changed during an in-flight edit', async name => {
    const f = setup(); await f.fill();
    let release: () => void = () => {};
    f.hold(() => new Promise<void>(resolve => { release = resolve; }));
    const saving = f.form.fire('submit');
    const updated = name === 'acceptance.supersedes' ? '' : name.endsWith('.reviewable') ? 'yes' : name.endsWith('.selectedForDelivery') ? 'no' : name === 'technicalApplicability.value' ? 'applicable' : 'New pending input';
    f.doc.names[name].value = updated; await f.form.fire('input', f.doc.names[name]);
    release(); await saving;
    expect(f.adapter.snapshot().pending[name]).toBe(updated);
    expect(f.doc.names[name].value).toBe(updated);
    if (entry.select && entry.section !== 'acceptance') expect(f.adapter.snapshot().pending[`${entry.section}.id`]).toBeTruthy();
    f.mounted.unmount();
  });
});

test.each(q7Actions)('the shared fragment submits $section through its public control', async entry => {
  const f = fragmentFixture(); const server = q7Setup();
  const before = structuredClone(server.document());
  const mounted = require('../../../../src/blueprint/workbench/ui/view.js').mount(f.root, server.adapter);
  const form = f.doc.forms.find(item => item.dataset.section === entry.section)!;
  const fields = entry.fields(before);
  if (entry.section === 'sharing') {
    f.doc.nodes['sharing-record'].value = `milestone:${before.delivery.milestones[0].id}`;
    await f.doc.nodes['sharing-record'].fire('change');
  }
  for (const [key, value] of Object.entries(fields)) {
    // Target bindings are set by the public selection, never by filling hidden fields.
    if (f.doc.names[key].type === 'hidden') continue;
    f.doc.names[key].value = value; await form.fire('input', f.doc.names[key]);
  }
  await form.fire('submit');
  expect(server.calls).toHaveLength(1);
  expect(server.calls[0].edit).toMatchObject(entry.edit(before));
  expect(server.adapter.snapshot().pending).toEqual({}); mounted.unmount();
});

test('new field labels keep existing ordinary authoring controls unambiguous', () => {
  const { parseDocument } = require('htmlparser2');
  const tree = parseDocument(readFileSync(join(__dirname, '../../../../src/blueprint/workbench/ui/view.html'), 'utf8'));
  const text = node => node.type === 'text' ? node.data : (node.children ?? []).map(text).join('');
  const labels: string[] = [];
  const visit = node => { if (node.name === 'label') labels.push(text(node).replace(/\s+/g, ' ').toLowerCase()); for (const child of node.children ?? []) visit(child); };
  visit(tree);
  for (const name of ['Assumption owner role', 'Assumption review condition', 'Reviewable assumption', 'Unknown owner role', 'Unknown resolution condition', 'Follow-up owner role', 'Follow-up condition', 'System authentication model', 'Not applicable reason']) expect(labels.filter(label => label.includes(name.toLowerCase()))).toHaveLength(1);
});

test.each(['baseline', 'context'])('the actual standalone fragment completes %s authoring with an announcement', async command => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const { root, doc, attributes } = fragmentFixture();
  const adapter = createTestAdapter({ document: { context: {}, scope: {}, discovery: {}, technical: {}, delivery: {}, history: {}, decisions: [], capabilities: [], evidence: [], links: [] } });
  const mounted = mount(root, adapter);
  if (command === 'baseline') {
    await doc.nodes['create-baseline'].fire('click');
    expect(adapter.snapshot().document.history.baselines).toHaveLength(1);
  } else {
    doc.names.title.value = 'A title';
    await doc.nodes['context-form'].fire('input', doc.names.title);
    await doc.nodes['context-form'].fire('submit');
    expect(adapter.snapshot().document.context.title).toBe('A title');
  }
  const status = root.querySelector('[data-workbench-status]');
  expect(status).not.toBeNull();
  expect(attributes.get(status!)).toMatchObject({ role: 'status', 'aria-live': 'polite' });
  expect(status!.textContent).toContain(command === 'baseline' ? 'Baseline frozen' : 'Context applied');
  mounted.unmount();
});

test('a host status target takes precedence over the fragment live region', async () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const { root, doc } = fragmentFixture();
  const adapter = createTestAdapter({ document: { context: {}, scope: {}, discovery: {}, technical: {}, delivery: {}, history: {}, decisions: [], capabilities: [], evidence: [], links: [] } });
  const hostStatus = doc.createElement('p');
  const localStatus = root.querySelector('[data-workbench-status]');
  const mounted = mount(root, adapter, { statusElement: hostStatus });
  await doc.nodes['create-baseline'].fire('click');
  expect(adapter.snapshot().document.history.baselines).toHaveLength(1);
  expect(hostStatus.textContent).toContain('Baseline frozen');
  expect(localStatus!.textContent).toBe('');
  mounted.unmount();
});

test('authoring completes when no status target is available', async () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const { root, doc, attributes } = fragmentFixture();
  const localStatus = root.querySelector('[data-workbench-status]');
  if (localStatus) attributes.delete(localStatus);
  const adapter = createTestAdapter({ document: { context: {}, scope: {}, discovery: {}, technical: {}, delivery: {}, history: {}, decisions: [], capabilities: [], evidence: [], links: [] } });
  const mounted = mount(root, adapter);
  await doc.nodes['create-baseline'].fire('click');
  expect(adapter.snapshot().document.history.baselines).toHaveLength(1);
  mounted.unmount();
});

test('standalone finding navigation submits the newly selected mapping field values', async () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const doc = new AuthorDocument();
  doc.form('context', {}, 'context-form'); doc.form('acceptance', {}, 'acceptance-form');
  const form = doc.form('fieldEdit', {'fieldEdit.mapping':'','fieldEdit.index':'','fieldEdit.source':'','fieldEdit.target':''});
  const inner = createTestAdapter({ document: { context:{}, scope:{}, discovery:{}, technical:{ mappings:[
    {id:'map-a',fieldMappings:[{sourceField:'a.source',targetField:'a.target',transformationType:'direct'}],goldenCases:[]},
    {id:'map-b',fieldMappings:[{sourceField:'b.source',targetField:'b.target',transformationType:'direct'}],goldenCases:[]},
  ] }, delivery:{}, history:{}, decisions:[], capabilities:[], evidence:[], links:[] } });
  const adapter = {...inner, snapshot: () => ({...inner.snapshot(), readiness:{stages:{draft:{status:'blocked',findings:[{code:'mapping_contract_invalid',message:'Invalid',nextAction:'Edit',records:[{type:'mapping',id:'map-b'}]}]}}}})};
  const root = doc.createElement('ul'); const mounted = mount(root, adapter);
  expect(doc.names['fieldEdit.source'].value).toBe('a.source');
  await root.children[0].children[1].children[0].children[0].fire('click');
  expect(doc.names['fieldEdit.source'].value).toBe('b.source');
  expect(doc.names['fieldEdit.target'].value).toBe('b.target');
  doc.names['fieldEdit.source'].value = 'b.updated';
  await form.fire('input', doc.names['fieldEdit.source']);
  await form.fire('submit');
  expect(inner.snapshot().document.technical.mappings[1].fieldMappings[0]).toMatchObject({sourceField:'b.updated',targetField:'b.target'});
  expect(inner.snapshot().pending).toEqual({});
  mounted.unmount();
});

test('mount leaves host forms outside the authoring container untouched', async () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const doc = new AuthorDocument();
  doc.form('context', {}, 'context-form'); doc.form('acceptance', {}, 'acceptance-form');
  const local = doc.form('discovery', {'discovery.notes':''});
  const host = doc.form('outcome', {'outcome.statement':'host draft'});
  const root = doc.createElement('div');
  (root as any).querySelectorAll = () => [local];
  const adapter = createTestAdapter({ document:{context:{},scope:{},discovery:{},technical:{},delivery:{},history:{},decisions:[],capabilities:[],evidence:[],links:[]} });
  const mounted = mount(root, adapter);
  expect(host.elements[0].value).toBe('host draft');
  await host.fire('input', host.elements[0]); await host.fire('submit');
  expect(adapter.snapshot().pending).toEqual({});
  expect(host.elements[0].value).toBe('host draft');
  expect(Object.values(host.listeners).flat()).toHaveLength(0);
  mounted.unmount();
});

test('discarding pending context restores the displayed saved value', async () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const doc = new AuthorDocument();
  const context = doc.form('context', {title:''}, 'context-form'); doc.form('acceptance', {}, 'acceptance-form');
  const adapter = createTestAdapter({document:{context:{title:'Saved'},scope:{},discovery:{},technical:{},delivery:{},history:{},decisions:[],capabilities:[],evidence:[],links:[]}});
  const mounted = mount(doc.createElement('div'), adapter);
  doc.names.title.value = 'Draft'; await context.fire('input', doc.names.title);
  adapter.discardPending();
  expect(adapter.snapshot().pending).toEqual({});
  expect(doc.names.title.value).toBe('Saved');
  mounted.unmount();
});

test('incremental publications during submission preserve remaining form values', async () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const doc = new AuthorDocument();
  doc.form('context', {}, 'context-form'); doc.form('acceptance', {}, 'acceptance-form');
  const form = doc.form('decision', {'decision.statement':'','decision.rationale':'','decision.role':'','decision.at':''});
  const adapter = createTestAdapter({document:{context:{},scope:{},discovery:{},technical:{},delivery:{},history:{},decisions:[],capabilities:[],evidence:[],links:[]}});
  const mounted = mount(doc.createElement('div'), adapter);
  doc.names['decision.statement'].value='Choose'; doc.names['decision.rationale'].value='Reason';
  doc.names['decision.role'].value='Owner'; doc.names['decision.at'].value='2026-01-01';
  await form.fire('submit');
  expect(adapter.snapshot().document.decisions[0]).toMatchObject({statement:'Choose',rationale:'Reason',responsibleRole:'Owner',decidedAt:'2026-01-01'});
  mounted.unmount();
});

test.each([
  ['scope', 'outcome', { 'outcome.statement': 'A result' }, (d: any) => d.scope.outcomes[0].statement, 'A result'],
  ['discovery', 'discovery', { 'discovery.notes': 'Interview' }, (d: any) => d.discovery.interviewNotes, 'Interview'],
  ['technical', 'technical', { 'technical.operatingNotes': 'Operations' }, (d: any) => d.technical.operatingNotes, 'Operations'],
  ['delivery', 'delivery', { 'delivery.supportRole': 'Support' }, (d: any) => d.delivery.supportRole, 'Support'],
  ['capability intentions', 'intention', { 'intention.capability': 'customer_collaboration', 'intention.rationale': 'Useful' }, (d: any) => d.capabilities[0].rationale, 'Useful'],
  ['decision history', 'decision', { 'decision.statement': 'Choose', 'decision.rationale': 'Reason', 'decision.role': 'Owner', 'decision.at': '2026-01-01' }, (d: any) => d.decisions[0].statement, 'Choose'],
])('applies a %s form through the test adapter', async (_label, section, fields, read, expected) => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const doc = new AuthorDocument();
  doc.form('context', {}, 'context-form'); doc.form('acceptance', {}, 'acceptance-form');
  const form = doc.form(section, fields);
  const adapter = createTestAdapter({ document: { context: {}, scope: { outcomes: [] }, discovery: { questions: [], interviewNotes: '' }, technical: {}, delivery: {}, history: { baselines: [], acceptances: [] }, decisions: [], capabilities: [], evidence: [], links: [] } });
  const root = doc.createElement('ul'); const mounted = mount(root, adapter);
  for (const [name, value] of Object.entries(fields)) { const input = doc.names[name]; input.value = value; await form.fire('input', input); }
  await form.fire('submit');
  expect(read(adapter.snapshot().document)).toBe(expected);
  mounted.unmount();
});

test('applies context and acceptance forms through the test adapter', async () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const doc = new AuthorDocument();
  const context = doc.form('context', { title: '' }, 'context-form');
  const fields = { 'acceptance.baselineId': 'base', 'acceptance.actorRole': 'Owner', 'acceptance.actorRef': 'Actor', 'acceptance.sourceRef': 'Review', 'acceptance.audience': 'internal_full', 'acceptance.disposition': 'accepted', 'acceptance.conditions': '' };
  const acceptance = doc.form('acceptance', fields, 'acceptance-form');
  const adapter = createTestAdapter({ document: { context: {}, scope: {}, discovery: {}, technical: {}, delivery: {}, history: { baselines: [{ id: 'base' }], acceptances: [] }, decisions: [], capabilities: [], evidence: [], links: [] } });
  const mounted = mount(doc.createElement('ul'), adapter);
  doc.names.title.value = 'Updated'; await context.fire('input', doc.names.title); await context.fire('submit');
  expect(adapter.snapshot().document.context.title).toBe('Updated');
  for (const [name, value] of Object.entries(fields)) { doc.names[name].value = value; await acceptance.fire('input', doc.names[name]); }
  await acceptance.fire('submit');
  expect(adapter.snapshot().document.history.acceptances[0]).toMatchObject({ baselineId: 'base', actorRole: 'Owner' });
  mounted.unmount();
});

test('records an import disposition and revokes an acceptance through the test adapter', async () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const doc = new AuthorDocument(); doc.form('context', {}, 'context-form'); doc.form('acceptance', {}, 'acceptance-form');
  const disposition = doc.form('importDisposition', { 'importDisposition.id':'attachment-1', 'importDisposition.statement':'Reviewed' });
  const revoke = doc.form('revoke', { 'revoke.acceptance':'acceptance-1', 'revoke.reason':'Withdrawn' });
  doc.nodes['import-disposition'] = doc.names['importDisposition.id']; doc.names['importDisposition.id'].tagName = 'SELECT';
  doc.nodes['revoke-select'] = doc.names['revoke.acceptance']; doc.names['revoke.acceptance'].tagName = 'SELECT';
  const adapter = createTestAdapter({ document: { context:{}, scope:{}, discovery:{}, technical:{}, delivery:{}, history:{baselines:[],acceptances:[{id:'acceptance-1',disposition:'accepted',conditions:[]}]}, attachments:[{id:'attachment-1',findings:['Finding']}], decisions:[],capabilities:[],evidence:[],links:[] } });
  const mounted = mount(doc.createElement('ul'), adapter);
  doc.names['importDisposition.statement'].value = 'Reviewed'; await disposition.fire('input', doc.names['importDisposition.statement']); await disposition.fire('submit');
  expect(adapter.snapshot().document.technical.importDispositions[0].statement).toBe('Reviewed');
  doc.names['revoke.reason'].value = 'Withdrawn'; await revoke.fire('input', doc.names['revoke.reason']); await revoke.fire('submit');
  expect(adapter.snapshot().document.history.acceptances[0].revokedReason).toBe('Withdrawn');
  mounted.unmount();
});

test('unmount detaches form, selector and rendered record handlers', async () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const doc = new AuthorDocument();
  const context = doc.form('context', { title: '' }, 'context-form'); doc.form('acceptance', {}, 'acceptance-form');
  const form = doc.form('discovery', { 'discovery.notes': '' });
  const adapter = createTestAdapter({ document: { context: {}, scope: {}, discovery: {}, technical: {}, delivery: {}, history: {}, decisions: [], capabilities: [], evidence: [{id:'e1',statement:'Evidence',label:'reported'}], links: [] } });
  const mounted = mount(doc.createElement('ul'), adapter);
  const remove = doc.getElementById('evidence-list').children[0].children[0];
  const selector = doc.getElementById('edit-evidence-select');
  mounted.unmount();
  await context.fire('input', doc.names.title); await form.fire('submit'); await selector.fire('change'); await remove.fire('click');
  expect(adapter.snapshot().pending).toEqual({});
  expect(adapter.snapshot().document.evidence).toHaveLength(1);
  expect(Object.values(context.listeners).flat()).toHaveLength(0);
  expect(Object.values(form.listeners).flat()).toHaveLength(0);
  expect(Object.values(selector.listeners).flat()).toHaveLength(0);
  expect(Object.values(remove.listeners).flat()).toHaveLength(0);
});

test('ignores an authoring command completion after unmount', async () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const doc = new AuthorDocument();
  const context = doc.form('context', { title: '' }, 'context-form'); doc.form('acceptance', {}, 'acceptance-form');
  const inner = createTestAdapter({ document: { context: {}, scope: {}, discovery: {}, technical: {}, delivery: {}, history: {}, decisions: [], capabilities: [], evidence: [], links: [] } });
  let finish: (value: {ok: boolean}) => void = () => {};
  const adapter = { ...inner, editContext: () => new Promise<{ok: boolean}>(resolve => { finish = resolve; }) };
  const mounted = mount(doc.createElement('ul'), adapter);
  const submission = context.fire('submit');
  mounted.unmount(); const status = doc.getElementById('status'); status.textContent = 'Closed';
  finish({ok:true}); await submission;
  expect(status.textContent).toBe('Closed');
});

test('removes rendered findings when the adapter withholds unsafe render data', () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const lifecycle = createLifecycle('secret-value', jest.fn());
  lifecycle.activate({ session: { sessionId: 'session-value', revision: 0 }, document: {}, readiness: { stages: { draft: { status: 'blocked', findings: [{ code: 'purpose_missing', message: 'Missing purpose', nextAction: 'Add it' }] } } } });
  const adapter = ordinary.create({ lifecycle });
  const doc = new ViewDocument(); const root = new ViewElement('ul', doc);
  doc.elements.status = new ViewElement('p', doc);
  const mounted = mount(root, adapter);
  expect(root.children).toHaveLength(1);
  lifecycle.setPending('purpose', 'secret-value');
  expect(root.children).toHaveLength(0);
  mounted.unmount(); adapter.dispose();
});
