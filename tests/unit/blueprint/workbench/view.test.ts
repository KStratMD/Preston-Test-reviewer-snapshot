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
  className = '';
  hidden = false;
  attributes: Record<string, string> = {};
  options: { value: string }[] = [];
  form: { dataset: { section: string } } | null = null;
  ownerDocument: ViewDocument;
  constructor(tag: string, doc: ViewDocument) { this.tagName = tag.toUpperCase(); this.ownerDocument = doc; }
  append(child: ViewElement) { this.children.push(child); }
  replaceChildren() { this.children = []; }
  setAttribute(name: string, value: string) { this.attributes[name] = value; }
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
  id = ''; name = ''; type = ''; value = ''; textContent = ''; className = ''; disabled = false;
  parentNode: AuthorElement | null = null;
  dataset: Record<string, string> = {}; attributes: Record<string, string> = {}; children: AuthorElement[] = [];
  elements: (AuthorElement[] & { namedItem?: (name: string) => AuthorElement | undefined }) = [];
  listeners: Record<string, ((event: any) => unknown)[]> = {};
  constructor(public tagName: string, public ownerDocument: AuthorDocument) { this.tagName = tagName.toUpperCase(); }
  get options() { return this.children; }
  get selectedOptions() { return this.children.filter(item => item.value === this.value).slice(0, 1); }
  append(...items: (AuthorElement | string)[]) { for (const item of items) if (typeof item !== 'string') { item.parentNode = this; this.children.push(item); } if (!this.value && this.children.length && this.tagName === 'SELECT') this.value = this.children[0].value; }
  remove() { if (this.parentNode) { this.parentNode.children = this.parentNode.children.filter(item => item !== this); this.parentNode = null; } }
  replaceChildren(...items: AuthorElement[]) { for (const child of this.children) child.parentNode = null; this.children = []; this.value = ''; this.append(...items); }
  setAttribute(name: string, value: string) { this.attributes[name] = value; }
  getAttribute(name: string) { return Object.hasOwn(this.attributes, name) ? this.attributes[name] : null; }
  removeAttribute(name: string) { delete this.attributes[name]; }
  querySelector(selector: string) { return selector === '#readiness-list' ? this : selector === '[data-workbench-status]' ? this.ownerDocument.getElementById('status') : selector.startsWith('#') ? this.ownerDocument.getElementById(selector.slice(1)) : this.ownerDocument.querySelector(selector); }
  querySelectorAll(selector?: string) {
    if (selector === 'select') {
      const out: AuthorElement[] = [];
      const walk = (el: AuthorElement) => { for (const c of el.children) { if (c.tagName === 'SELECT') out.push(c); walk(c); } };
      walk(this);
      return out;
    }
    return this.ownerDocument.forms;
  }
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
    } else if (form && ['input', 'textarea', 'select', 'button'].includes(node.name)) { (el as any).form = form; form.elements.push(el); }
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
  const expected = [`acc_first: Accepted with conditions${suffix}`, `acc_second: Accepted (revoked): <script>untrusted</script>${suffix}`];
  expect(doc.nodes['revoke-select'].children[0].textContent).toBe('Response 1: Accepted with conditions');
  expect(doc.nodes['revoke-select'].children[0].value).toBe('acc_first');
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

test('renders readiness summary tiles, status badges, finding link counts, and hides without a document', () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const doc = new ViewDocument();
  const root = new ViewElement('ul', doc);
  const summarySection = new ViewElement('section', doc);
  summarySection.hidden = true;
  const summaryList = new ViewElement('ul', doc);
  const summaryLink = new ViewElement('a', doc);
  doc.elements['readiness-summary'] = summarySection;
  doc.elements['readiness-summary-list'] = summaryList;
  doc.elements['readiness-summary-link'] = summaryLink;
  doc.elements.status = new ViewElement('p', doc);
  const listeners = new Set<(next: ReturnType<typeof adapter.snapshot>) => void>();
  let currentDoc: Record<string, unknown> | null = { technical: {} };
  let revision = 1;
  let readiness: unknown = {
    stages: {
      draft_preservable: { status: 'met', findings: [], limit: 'Draft limit.' },
      business_review_ready: {
        status: 'blocked',
        findings: [
          { code: 'purpose_missing', message: 'No purpose', nextAction: 'Add purpose' },
          { code: 'outcomes_missing', message: 'No outcome', nextAction: 'Add outcome' },
        ],
        limit: 'Review limit.',
      },
      scope_acceptance_recorded: { status: 'blocked', findings: [] },
      technical_handoff_ready: { status: 'met', findings: [] },
      platform_preparation: { status: 'unavailable', findings: [], limit: 'Unavailable in P2.' },
      custom_stage: { status: 'pending_external', findings: [] },
    },
  };
  const adapter = {
    snapshot: () => ({ document: currentDoc, readiness, pending: {}, revision, dirty: false, blocked: null }),
    subscribe: (listener: (next: ReturnType<typeof adapter.snapshot>) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
  const notify = () => { revision++; const snap = adapter.snapshot(); for (const listener of listeners) listener(snap); };

  const mounted = mount(root, adapter);
  expect(summarySection.hidden).toBe(false);
  expect(summaryList.children).toHaveLength(5);
  expect(summaryList.children.map(tile => {
    const techDetails = tile.children.find(child => child.className === 'bp-tech-details');
    return {
      className: tile.className,
      dataStatus: tile.attributes['data-status'],
      label: tile.children[0].textContent,
      badge: tile.children[1].textContent,
      limit: tile.children.find(child => child.className === 'bp-limit')?.textContent,
      techCollapsed: !!techDetails && !techDetails.hidden && techDetails.children[0]?.textContent === 'Technical details',
      key: techDetails?.children.find(child => child.className === 'bp-key')?.textContent,
    };
  })).toEqual([
    { className: 'bp-stage', dataStatus: 'met', label: 'Draft can be saved', badge: 'Met', limit: 'Draft limit.', techCollapsed: true, key: 'draft_preservable' },
    { className: 'bp-stage', dataStatus: 'blocked', label: 'Business review ready', badge: 'Blocked \u00b7 2', limit: 'Review limit.', techCollapsed: true, key: 'business_review_ready' },
    { className: 'bp-stage', dataStatus: 'blocked', label: 'Scope acceptance recorded', badge: 'Blocked', limit: undefined, techCollapsed: true, key: 'scope_acceptance_recorded' },
    { className: 'bp-stage', dataStatus: 'met', label: 'Technical handoff ready', badge: 'Met', limit: undefined, techCollapsed: true, key: 'technical_handoff_ready' },
    { className: 'bp-stage', dataStatus: 'pending_external', label: 'custom_stage', badge: 'Status: pending_external', limit: undefined, techCollapsed: true, key: 'custom_stage' },
  ]);
  expect(summaryList.children[4].children[1].textContent).not.toBe('Met');
  expect(summaryLink.textContent).toBe('Review 2 findings');

  readiness = { stages: { business_review_ready: { status: 'blocked', findings: [{ code: 'purpose_missing', message: 'No purpose', nextAction: 'Add purpose' }] } } };
  notify();
  expect(summaryLink.textContent).toBe('Review 1 finding');

  readiness = { stages: { draft_preservable: { status: 'met', findings: [] } } };
  notify();
  expect(summaryLink.textContent).toBe('View readiness details');

  currentDoc = null;
  notify();
  expect(summaryList.children).toHaveLength(0);
  expect(summarySection.hidden).toBe(true);
  mounted.unmount();

  const { formatBaselineLabel } = require('../../../../src/blueprint/workbench/ui/view.js');
  const when = new Date(2026, 11, 16, 14, 20);
  expect(formatBaselineLabel({ id: 'bl_001', createdAt: when.toISOString() }, 0, 2)).toBe('Baseline 1 · 16 Dec, 14:20 (older)');
  expect(formatBaselineLabel({ id: 'bl_002', createdAt: when.toISOString() }, 1, 2)).toBe('Baseline 2 · 16 Dec, 14:20 (latest)');
  expect(formatBaselineLabel({ id: 'bl_002', createdAt: 'invalid' }, 1, 2)).toBe('Baseline 2 (latest)');
});

test('renders requirements table empty state and requirement rows with recordRow metadata', () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const emptyFixture = fragmentFixture();
  const emptyAdapter = createTestAdapter({
    document: { context: {}, scope: { requirements: [] }, discovery: {}, technical: {}, delivery: {}, history: {}, decisions: [], capabilities: [], evidence: [], links: [] },
  });
  const mountedEmpty = mount(emptyFixture.root, emptyAdapter);
  const emptyRows = emptyFixture.doc.nodes['requirements-list'].children;
  expect(emptyRows).toHaveLength(1);
  expect(emptyRows[0].tagName).toBe('TR');
  expect(emptyRows[0].dataset.recordId).toBeUndefined();
  expect(emptyRows[0].children).toHaveLength(1);
  expect(emptyRows[0].children[0].tagName).toBe('TD');
  expect(emptyRows[0].children[0].getAttribute('colspan')).toBe('4');
  expect(emptyRows[0].children[0].textContent).toBe('No requirements yet');
  mountedEmpty.unmount();

  const populatedFixture = fragmentFixture();
  const populatedAdapter = createTestAdapter({
    document: {
      context: {},
      scope: {
        requirements: [
          { id: 'req_1', statement: 'Keep orders in sync', kind: 'integration', status: 'active', shareable: true },
          { id: 'req_2', statement: 'Private internal note', kind: 'business', status: 'retired', shareable: false },
        ],
      },
      discovery: {},
      technical: {},
      delivery: {},
      history: {},
      decisions: [],
      capabilities: [],
      evidence: [],
      links: [],
    },
  });
  const mountedPopulated = mount(populatedFixture.root, populatedAdapter);
  const rows = populatedFixture.doc.nodes['requirements-list'].children;
  expect(rows).toHaveLength(2);
  expect(rows[0].tagName).toBe('TR');
  expect(rows[0].dataset.recordId).toBe('req_1');
  expect(rows[0].children.map(cell => [cell.tagName, cell.textContent])).toEqual([
    ['TD', 'Keep orders in sync'],
    ['TD', 'integration'],
    ['TD', 'Active'],
    ['TD', 'Shareable'],
  ]);
  expect(rows[1].dataset.recordId).toBe('req_2');
  expect(rows[1].children.map(cell => cell.textContent)).toEqual([
    'Private internal note', 'business', 'Retired', 'Private',
  ]);
  mountedPopulated.unmount();
});

test('renders mapping field rows with three children and keeps field-edit values behind numbered labels', () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const { root, doc } = fragmentFixture();
  const adapter = createTestAdapter({
    document: {
      context: {},
      scope: {},
      discovery: {},
      technical: {
        mappings: [
          { id: 'map_empty', fieldMappings: [], goldenCases: [] },
          {
            id: 'map_two',
            fieldMappings: [
              { sourceField: 'order.id', targetField: 'externalId', transformationType: 'direct' },
              { sourceField: 'order.status', targetField: 'statusCode', transformationType: 'lookup' },
            ],
            goldenCases: [{ name: 'ex1' }],
          },
        ],
      },
      delivery: {},
      history: {},
      decisions: [],
      capabilities: [],
      evidence: [],
      links: [],
    },
  });
  const mounted = mount(root, adapter);
  const items = doc.nodes['mapping-design-list'].children;
  expect(items).toHaveLength(2);
  expect(items[0].children).toHaveLength(2);
  expect(items[0].children[1].className).toBe('bp-map-id');
  expect(items[0].children[0].className).toBe('bp-map-head');
  expect(items[0].children[0].textContent).toBe('Mapping 1: 0 fields, 0 examples');

  expect(items[1].children).toHaveLength(3);
  expect(items[1].children[0].className).toBe('bp-map-head');
  expect(items[1].children[0].textContent).toBe('Mapping 2: 2 fields, 1 example');
  const rowsWrap = items[1].children[2];
  expect(rowsWrap.className).toBe('bp-map-rows');
  expect(rowsWrap.children).toHaveLength(2);
  for (const row of rowsWrap.children) {
    expect(row.className).toBe('bp-map-row');
    expect(row.children).toHaveLength(3);
  }
  expect(rowsWrap.children[0].children[0].children.map(c => c.textContent)).toEqual(['Source', 'order.id']);
  expect(rowsWrap.children[0].children[1].textContent).toBe('direct');
  expect(rowsWrap.children[0].children[2].children.map(c => c.textContent)).toEqual(['Target', 'externalId']);
  expect(rowsWrap.children[1].children[0].children.map(c => c.textContent)).toEqual(['Source', 'order.status']);
  expect(rowsWrap.children[1].children[1].textContent).toBe('lookup');
  expect(rowsWrap.children[1].children[2].children.map(c => c.textContent)).toEqual(['Target', 'statusCode']);

  expect(doc.nodes['field-edit-choice'].options.map(option => [option.value, option.textContent])).toEqual([
    ['map_two:0', 'Mapping 2: order.id to externalId (direct)'],
    ['map_two:1', 'Mapping 2: order.status to statusCode (lookup)'],
  ]);
  mounted.unmount();
});

test('baseline labels compare only covered fields and keep older versions distinct', () => {
  const { formatBaselineLabel, changedSections } = require('../../../../src/blueprint/workbench/ui/view.js');
  const draft = { context: { purpose: 'Plan', title: 'Northwind' }, attachments: [], revision: { number: 3 } };
  const baseline = { coveredContent: { context: { title: 'Northwind', purpose: 'Plan' }, attachmentDigests: [] } };
  expect(changedSections(draft, baseline)).toEqual([]);
  expect(formatBaselineLabel(baseline, 0, 1, draft)).toBe('Baseline 1 (matches draft)');
  draft.context.purpose = 'Later';
  expect(changedSections(draft, baseline)).toEqual(['Engagement']);
  expect(formatBaselineLabel(baseline, 0, 1, draft)).toBe('Baseline 1 (latest, draft changed)');
  expect(formatBaselineLabel(baseline, 0, 2, draft)).toBe('Baseline 1 (older)');
});

test('describeRecordRef names records by content, truncates long values, escapes via text, and falls back to ID', () => {
  const { describeRecordRef } = require('../../../../src/blueprint/workbench/ui/view.js');
  const longText = 'Sync   every   approved   invoice   from   storefront   to   ERP   without   losing   tax   or   shipping   lines.';
  const emojiLong = `${'a'.repeat(78)}\u{1F680}end`;
  const doc = {
    discovery: {
      questions: [{ id: 'q1', text: 'Who owns refunds?' }],
      contradictions: [{ id: 'c1', questionId: 'q1' }],
    },
    scope: {
      unknowns: [{ id: 'u1', statement: '<script>Order sync owner</script>' }],
      requirements: [{ id: 'r1', statement: longText }, { id: 'r2', statement: emojiLong }],
    },
    delivery: {
      deliverables: [{ id: 'd1', title: '   ' }],
    },
    technical: {
      systems: [{ id: 's1', vendor: 'NetSuite' }],
      objects: [{ id: 'o1', apiObject: 'SalesOrder' }, { id: 'o2', apiObject: 'Order' }],
      mappings: [{ id: 'm1', sourceObjectId: 'o2', targetObjectId: 'o1' }],
      ownership: [{ id: 'own1', objectId: 'o1', ownerSystemId: 's1' }],
    },
  };
  expect(describeRecordRef(doc, { type: 'unknown', id: 'u1' })).toBe('unknown "<script>Order sync owner</script>"');
  const reqLabel = describeRecordRef(doc, { type: 'requirement', id: 'r1' });
  expect(reqLabel.startsWith('requirement "Sync every approved invoice')).toBe(true);
  expect(reqLabel.endsWith('\u2026"')).toBe(true);
  expect(reqLabel.length).toBeLessThanOrEqual('requirement ""'.length + 80);
  expect(describeRecordRef(doc, { type: 'contradiction', id: 'c1' })).toBe('contradiction "Who owns refunds?"');
  expect(describeRecordRef(doc, { type: 'mapping', id: 'm1' })).toBe('mapping "Order \u2192 SalesOrder"');
  expect(describeRecordRef(doc, { type: 'ownership', id: 'own1' })).toBe('ownership "SalesOrder (NetSuite)"');
  expect(describeRecordRef(doc, { type: 'deliverable', id: 'd1' })).toBe('deliverable d1');
  expect(describeRecordRef(doc, { type: 'unknown', id: 'missing' })).toBe('unknown missing');
  const emojiLabel = describeRecordRef(doc, { type: 'requirement', id: 'r2' });
  const lastCodeUnitBeforeEllipsis = emojiLabel.charCodeAt(emojiLabel.indexOf('\u2026') - 1);
  expect(lastCodeUnitBeforeEllipsis < 0xd800 || lastCodeUnitBeforeEllipsis > 0xdbff).toBe(true);

  const collisionDoc = {
    discovery: { contradictions: [{ id: 'rec_12345678' }], questions: [{ id: 'rec_12345678', text: 'Unrelated question' }] },
    technical: {
      systems: [{ id: 'rec_12345678', vendor: 'UnrelatedSystem' }],
      objects: [{ id: 'rec_12345678', apiObject: 'Invoice' }],
      mappings: [{ id: 'rec_12345678' }],
      ownership: [{ id: 'rec_12345678' }],
      transports: [{ id: 'rec_12345678' }],
    },
  };
  expect(describeRecordRef(collisionDoc, { type: 'contradiction', id: 'rec_12345678' })).toBe('contradiction rec_12345678');
  expect(describeRecordRef(collisionDoc, { type: 'mapping', id: 'rec_12345678' })).toBe('mapping rec_12345678');
  expect(describeRecordRef(collisionDoc, { type: 'ownership', id: 'rec_12345678' })).toBe('ownership rec_12345678');
  expect(describeRecordRef(collisionDoc, { type: 'transport', id: 'rec_12345678' })).toBe('transport rec_12345678');
});

test('describeReadinessDelta handles same-count swaps, grouped findings, zero-record swaps, multi-stage unknowns, duplicates, and no-op edits', () => {
  const { describeReadinessDelta } = require('../../../../src/blueprint/workbench/ui/view.js');
  const labels = {
    business_review_ready: 'Business review ready',
    technical_handoff_ready: 'Technical handoff ready',
  };
  const doc = {
    scope: {
      unknowns: [
        { id: 'u1', statement: 'Order sync owner' },
        { id: 'u2', statement: 'ERP timeout policy' },
      ],
      inclusions: [{ id: 'i1', statement: 'Checkout sync' }],
    },
    delivery: {
      deliverables: [
        { id: 'd_inv', title: 'Invoice' },
        { id: 'd_ref', title: 'Refund' },
      ],
    },
  };
  const f1 = { code: 'critical_unknown_unresolved', message: 'Unknown u1 blocks', records: [{ type: 'unknown', id: 'u1' }] };
  const f2 = { code: 'purpose_missing', message: 'Engagement purpose is empty', records: [] };
  const f3 = { code: 'inclusion_unlinked', message: 'Inclusion i1 unlinked', records: [{ type: 'inclusion', id: 'i1' }] };
  const fTech = { code: 'critical_unknown_unresolved', message: 'Unknown u2 blocks technical', records: [{ type: 'unknown', id: 'u2' }] };
  const fTechBiz = { code: 'critical_unknown_unresolved', message: 'Unknown u2 blocks business', records: [{ type: 'unknown', id: 'u2' }] };

  // Same count (2 -> 2) where one blocker clears and another is introduced.
  expect(describeReadinessDelta(
    { stages: { business_review_ready: { status: 'blocked', findings: [f1, f2] } } },
    { stages: { business_review_ready: { status: 'blocked', findings: [f2, f3] } } },
    doc, doc, labels,
  )).toBe('Business review ready: Blocked \u00b7 2 \u2192 Blocked \u00b7 2 (Resolved: unknown "Order sync owner"; New: inclusion "Checkout sync")');

  // Grouped finding: fixing Invoice while Refund remains unowned must only claim Invoice resolved.
  expect(describeReadinessDelta(
    {
      stages: {
        business_review_ready: {
          status: 'blocked',
          findings: [
            { code: 'responsibility_missing', message: 'Responsibility is unassigned', records: [{ type: 'deliverable', id: 'd_inv' }, { type: 'deliverable', id: 'd_ref' }] },
            f2,
          ],
        },
      },
    },
    {
      stages: {
        business_review_ready: {
          status: 'blocked',
          findings: [
            { code: 'responsibility_missing', message: 'Responsibility is unassigned', records: [{ type: 'deliverable', id: 'd_ref' }] },
            f2,
          ],
        },
      },
    },
    doc, doc, labels,
  )).toBe('Business review ready: Blocked \u00b7 2 \u2192 Blocked \u00b7 2 (Resolved: deliverable "Invoice")');

  // Same-count swap among zero-record findings with production message length preserves distinguishing text.
  expect(describeReadinessDelta(
    {
      stages: {
        technical_handoff_ready: {
          status: 'blocked',
          findings: [{ code: 'contract_semantic_issue', message: 'Current technical contract: mapping map_00000001: repeated golden case name "A"', records: [] }],
        },
      },
    },
    {
      stages: {
        technical_handoff_ready: {
          status: 'blocked',
          findings: [{ code: 'contract_semantic_issue', message: 'Current technical contract: mapping map_00000001: repeated golden case name "B"', records: [] }],
        },
      },
    },
    doc, doc, labels,
  )).toBe('Technical handoff ready: Blocked \u00b7 1 \u2192 Blocked \u00b7 1 (Resolved: Current technical contract: mapping map_00000001: repeated golden case name "A"; New: Current technical contract: mapping map_00000001: repeated golden case name "B")');

  // If truncated zero-record labels would still collide identically (1->1, 2->1 retained, 1->2 retained, or 2->0 duplicate), omit ambiguous detail.
  const longSharedPrefix = 'Current technical contract: ' + 'segment_'.repeat(16);
  const longFindingA = { code: 'contract_semantic_issue', message: `${longSharedPrefix}A`, records: [] };
  const longFindingB = { code: 'contract_semantic_issue', message: `${longSharedPrefix}B`, records: [] };
  expect(describeReadinessDelta(
    { stages: { technical_handoff_ready: { status: 'blocked', findings: [longFindingA] } } },
    { stages: { technical_handoff_ready: { status: 'blocked', findings: [longFindingB] } } },
    doc, doc, labels,
  )).toBe('Technical handoff ready: Blocked \u00b7 1 \u2192 Blocked \u00b7 1');
  expect(describeReadinessDelta(
    { stages: { technical_handoff_ready: { status: 'blocked', findings: [longFindingA, longFindingB] } } },
    { stages: { technical_handoff_ready: { status: 'blocked', findings: [longFindingB] } } },
    doc, doc, labels,
  )).toBe('Technical handoff ready: Blocked \u00b7 2 \u2192 Blocked \u00b7 1');
  expect(describeReadinessDelta(
    { stages: { technical_handoff_ready: { status: 'blocked', findings: [longFindingB] } } },
    { stages: { technical_handoff_ready: { status: 'blocked', findings: [longFindingA, longFindingB] } } },
    doc, doc, labels,
  )).toBe('Technical handoff ready: Blocked \u00b7 1 \u2192 Blocked \u00b7 2');
  expect(describeReadinessDelta(
    { stages: { technical_handoff_ready: { status: 'blocked', findings: [longFindingA, longFindingB] } } },
    { stages: { technical_handoff_ready: { status: 'met', findings: [] } } },
    doc, doc, labels,
  )).toBe('Technical handoff ready: Blocked \u00b7 2 \u2192 Met');

  // Same unknown blocking both stages: assumption clears business review while technical handoff stays blocked.
  expect(describeReadinessDelta(
    {
      stages: {
        business_review_ready: { status: 'blocked', findings: [fTechBiz] },
        technical_handoff_ready: { status: 'blocked', findings: [fTech] },
      },
    },
    {
      stages: {
        business_review_ready: { status: 'met', findings: [] },
        technical_handoff_ready: { status: 'blocked', findings: [fTech] },
      },
    },
    doc, doc, labels,
  )).toBe('Business review ready: Blocked \u00b7 1 \u2192 Met (Resolved: unknown "ERP timeout policy")');

  // Non-unique duplicate finding key must not guess which blocker cleared.
  expect(describeReadinessDelta(
    { stages: { business_review_ready: { status: 'blocked', findings: [f1, f1] } } },
    { stages: { business_review_ready: { status: 'blocked', findings: [f1] } } },
    doc, doc, labels,
  )).toBe('Business review ready: Blocked \u00b7 2 \u2192 Blocked \u00b7 1');

  // Unchanged readiness returns empty string.
  expect(describeReadinessDelta(
    { stages: { business_review_ready: { status: 'blocked', findings: [f1] } } },
    { stages: { business_review_ready: { status: 'blocked', findings: [f1] } } },
    doc, doc, labels,
  )).toBe('');
});

test('milestones link to the full list of findings with authoring, change line, return focus and conflict guard', async () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const { root, doc, attributes } = fragmentFixture();
  const baseDoc = {
    engagementId: 'eng_summary_1',
    context: { title: 'Order sync', customerRef: 'CUST-1', responsibleStaffRole: 'Lead', purpose: '' },
    scope: {
      unknowns: [
        { id: 'unk_1', status: 'active', statement: 'Order sync owner <script>inert</script>', critical: true, blocks: ['business_review'], ownerRole: 'Lead', resolutionCondition: 'Confirmed' },
        { id: 'unk_2', status: 'active', statement: 'Inventory source of truth', critical: true, blocks: ['business_review'], ownerRole: 'Lead', resolutionCondition: 'Confirmed' },
      ],
      requirements: [], outcomes: [], inclusions: [], exclusions: [], options: [], assumptions: [], constraints: [], dependencies: [], risks: [],
    },
    discovery: { questions: [], responses: [], contradictions: [], followUps: [], interviewNotes: '' },
    delivery: { deliverables: [], milestones: [], acceptanceCriteria: [], changeRequests: [], commercialInputs: { disposition: 'unknown' } },
    technical: { systems: [], transports: [], objects: [], ownership: [], mappings: [], rules: [], securityRequirements: [], architecture: { summary: '', diagramText: '' }, operatingNotes: '', implementationNotes: '', notApplicable: [], importDispositions: [], v1: { metadata: {}, goals: [], exceptions: [], testPlan: { fixtureSets: [], goldenRecords: [], acceptance: [], tolerances: {} }, adapterRequirements: [], backlog: [], blockers: [], openQuestions: [], exclusions: [], outcomes: [], transformations: [] } },
    history: { baselines: [], acceptances: [] },
    decisions: [{ id: 'dec_1', status: 'active', shareable: false, statement: 'ERP owns orders', rationale: 'System of record', responsibleRole: 'Lead', decidedAt: '2026-01-01T00:00:00Z' }],
    capabilities: [{ id: 'cap_1', capability: 'customer_collaboration', rationale: 'Needed', status: 'active' }],
    evidence: [{ id: 'ev_1', statement: 'Interview note', label: 'reported' }],
    links: [], attachments: [],
  };
  let currentDoc: any = structuredClone(baseDoc);
  let revision = 1;
  let sessionTag = 'sess-1';
  let pending: Record<string, string> = {};
  const listeners = new Set<(snap: any) => void>();
  const findingPurpose = { code: 'purpose_missing', message: 'Engagement purpose is empty', nextAction: 'Record purpose', records: [] };
  const findingUnk1 = { code: 'critical_unknown_unresolved', message: 'Critical unknown unk_1 blocks business review', nextAction: 'Resolve it', records: [{ type: 'unknown', id: 'unk_1' }] };
  const findingUnk2 = { code: 'critical_unknown_unresolved', message: 'Critical unknown unk_2 blocks business review', nextAction: 'Resolve it', records: [{ type: 'unknown', id: 'unk_2' }] };
  const findingComm = { code: 'commercial_inputs_undispositioned', message: 'Commercial inputs have no disposition', nextAction: 'Mark commercial inputs', records: [] };
  let currentReadiness: any = {
    stages: {
      draft_preservable: { status: 'met', findings: [] },
      business_review_ready: { status: 'blocked', findings: [findingUnk1, findingUnk2, findingPurpose, findingComm] },
      platform_preparation: { status: 'unavailable', findings: [] },
    },
  };
  const makeSnapshot = () => ({
    session: { tag: sessionTag, revision },
    document: currentDoc,
    readiness: currentReadiness,
    technicalChecks: null,
    contractValidation: null,
    revision,
    dirty: revision > 1,
    pending: { ...pending },
    pendingVersion: 0,
    busy: false,
    blocked: null,
    editUncertain: false,
    editConflict: false,
    message: '',
  });
  const publish = () => { const snap = makeSnapshot(); for (const listener of [...listeners]) listener(snap); };
  let focusedEl: AuthorElement | null = null;
  const resolveForm = doc.forms.find(f => f.dataset.section === 'resolveUnknown')!;
  (doc.nodes['resolve-unknown'] as any).form = resolveForm;
  for (const el of [...Object.values(doc.nodes), ...Object.values(doc.names), ...doc.forms]) {
    el.focus = () => { focusedEl = el; };
  }
  const origCreate = doc.createElement.bind(doc);
  doc.createElement = (tag: string) => {
    const el = origCreate(tag);
    el.focus = () => { focusedEl = el; };
    return el;
  };
  const adapter = {
    snapshot: makeSnapshot,
    subscribe: (listener: (snap: any) => void) => { listeners.add(listener); return () => listeners.delete(listener); },
    setPending: (k: string, v: string) => { pending[k] = v; },
    discardPending: () => { pending = {}; publish(); },
    editContext: async () => {
      currentDoc = { ...currentDoc, context: { ...currentDoc.context, purpose: pending.purpose ?? '' } };
      revision++;
      pending = {};
      currentReadiness = {
        stages: {
          draft_preservable: { status: 'met', findings: [] },
          business_review_ready: { status: 'blocked', findings: [findingUnk1, findingUnk2, findingComm] },
          platform_preparation: { status: 'unavailable', findings: [] },
        },
      };
      publish();
      return { ok: true };
    },
    applySection: async (section: string) => {
      if (section === 'resolveUnknown') {
        const unkId = pending['resolveUnknown.id'];
        revision++;
        pending = {};
        currentReadiness = {
          stages: {
            draft_preservable: { status: 'met', findings: [] },
            business_review_ready: {
              status: 'blocked',
              findings: currentReadiness.stages.business_review_ready.findings.filter((f: any) => !f.records?.some((r: any) => r.type === 'unknown' && r.id === unkId)),
            },
            platform_preparation: { status: 'unavailable', findings: [] },
          },
        };
        publish();
        return { ok: true };
      }
      return { ok: false };
    },
    recordAcceptance: async () => ({ ok: false }),
    createBaseline: async () => ({ ok: false }),
    addBankQuestion: async () => { revision++; publish(); return { ok: true }; },
    removeEvidence: async () => { revision++; publish(); return { ok: true }; },
    removeIntention: async () => { revision++; publish(); return { ok: true }; },
  };

  const mounted = mount(root, adapter, {
    formatSuccessMessage: message => message.replace('The engagement is unsaved.', 'Save a practice file to keep your changes.'),
  });
  mounted.setQuestionBank([{ path: 'scope/q_new', question: 'What is the retry limit?' }]);
  const changeNotice = doc.nodes['readiness-change'];
  const statusEl = root.querySelector('[data-workbench-status]')!;
  expect(changeNotice.hidden).toBe(true);
  expect(changeNotice.textContent).toBe('');

  const summaryTiles = doc.nodes['readiness-summary-list'].children;
  const bizTile = summaryTiles[1];
  expect(bizTile.attributes['data-stage']).toBe('business_review_ready');
  const tileFindings = doc.nodes['readiness-list'].children[1].children[1];
  expect(tileFindings.children).toHaveLength(4);
  expect(tileFindings.children[0].textContent).toContain('Order sync owner <script>inert</script>');
  expect(tileFindings.children[0].children[0].textContent).toBe('Fix this');
  expect(bizTile.children.find(c => c.className === 'bp-review-stage')?.textContent).toBe('Review 4 findings');
  // Met and unavailable tiles do not render findings lists.
  expect(summaryTiles[0].children.find(c => c.className === 'bp-stage-findings')).toBeUndefined();
  expect(summaryTiles.some(tile => tile.attributes['data-stage'] === 'platform_preparation')).toBe(false);

  // Navigate from blocked tile to unk_2 (second item) -> focuses resolve-unknown & attaches return bar.
  await tileFindings.children[1].children[0].fire('click');
  expect(doc.nodes['resolve-unknown'].value).toBe('unk_2');
  expect(focusedEl).toBe(doc.nodes['resolve-unknown']);
  const returnBar = resolveForm.children.find(c => c.className === 'bp-return-bar')!;
  expect(returnBar).toBeDefined();
  expect(returnBar.children[1].textContent).toBe('Back to readiness summary');

  // Pending draft on resolveUnknown blocks navigating to unk_1 from the tile.
  pending['resolveUnknown.decision'] = 'dec_1';
  const tileFindingsBeforeConflict = doc.nodes['readiness-list'].children[1].children[1];
  await tileFindingsBeforeConflict.children[0].children[0].fire('click');
  expect(doc.nodes['resolve-unknown'].value).toBe('unk_2');
  expect(statusEl.textContent).toContain('pending form');
  expect(focusedEl).toBe(doc.nodes['resolve-unknown']);

  // Submit the resolution -> change notice updates AND formatted save reminder remains visible.
  await resolveForm.fire('submit');
  expect(statusEl.textContent).toContain('Save a practice file to keep your changes.');
  expect(changeNotice.hidden).toBe(false);
  expect(changeNotice.textContent).toBe('Business review ready: Blocked \u00b7 4 \u2192 Blocked \u00b7 3 (Resolved: unknown "Inventory source of truth")');
  expect(returnBar.children[0].textContent).toBe(changeNotice.textContent);

  // Back to readiness summary focuses the exact originating stage tile.
  await returnBar.children[1].fire('click');
  const updatedBizTile = doc.nodes['readiness-summary-list'].children[1];
  expect(focusedEl).toBe(updatedBizTile);

  // Same-engagement replacement at the SAME revision hides the stale change notice.
  currentDoc = structuredClone(baseDoc);
  currentReadiness = {
    stages: {
      draft_preservable: { status: 'met', findings: [] },
      business_review_ready: { status: 'blocked', findings: [findingUnk1, findingUnk2, findingPurpose, findingComm] },
      platform_preparation: { status: 'unavailable', findings: [] },
    },
  };
  publish();
  expect(changeNotice.hidden).toBe(true);
  expect(changeNotice.textContent).toBe('');

  // Produce a fresh delta via context edit, then switch sessions of the SAME engagement & revision -> hides delta.
  const contextForm = doc.nodes['context-form'];
  pending.purpose = 'Reconcile orders';
  await contextForm.fire('submit');
  expect(changeNotice.hidden).toBe(false);
  sessionTag = 'sess-2';
  publish();
  expect(changeNotice.hidden).toBe(true);
  expect(changeNotice.textContent).toBe('');

  // Remove evidence, remove intention, and add bank question all route through formatSuccessMessage.
  const evBtn = doc.nodes['evidence-list'].children[0].children.find((c: AuthorElement) => c.tagName === 'BUTTON')!;
  await evBtn.fire('click');
  expect(statusEl.textContent).toBe('Evidence removed. Save a practice file to keep your changes.');
  const intBtn = doc.nodes['intention-list'].children[0].children.find((c: AuthorElement) => c.tagName === 'BUTTON')!;
  await intBtn.fire('click');
  expect(statusEl.textContent).toBe('Intention removed. Save a practice file to keep your changes.');
  doc.nodes['question-bank'].value = 'scope/q_new';
  await doc.nodes['add-bank-question'].fire('click');
  expect(statusEl.textContent).toBe('Question added; responses remain unchanged. Save a practice file to keep your changes.');

  // Produce a visible delta before unmount, then verify unmount clears/hides #readiness-change and detaches listeners.
  doc.nodes['resolve-unknown'].value = 'unk_1';
  pending['resolveUnknown.id'] = 'unk_1';
  await resolveForm.fire('submit');
  expect(changeNotice.hidden).toBe(false);
  const remainingTileBtn = doc.nodes['readiness-list'].children[1].children[1].children[0].children[0];
  mounted.unmount();
  expect(changeNotice.hidden).toBe(true);
  expect(changeNotice.textContent).toBe('');
  expect(Object.values(remainingTileBtn.listeners).flat()).toHaveLength(0);
  expect(Object.values(returnBar.children[1].listeners).flat()).toHaveLength(0);
  expect(attributes.get(changeNotice)).toMatchObject({ role: 'status', 'aria-live': 'polite' });
});

test('ordinary adapter clears readiness delta and return bar on exact-copy replacement and session switch', async () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const { root, doc } = fragmentFixture();
  const baseDoc = {
    engagementId: 'eng_ord_1',
    context: { title: 'Order sync', customerRef: 'CUST-1', responsibleStaffRole: 'Lead', purpose: '' },
    scope: { unknowns: [], requirements: [], outcomes: [], inclusions: [], exclusions: [], options: [], assumptions: [], constraints: [], dependencies: [], risks: [] },
    discovery: { questions: [], responses: [], contradictions: [], followUps: [], interviewNotes: '' },
    delivery: { deliverables: [], milestones: [], acceptanceCriteria: [], changeRequests: [], commercialInputs: { disposition: 'unknown' } },
    technical: { systems: [], transports: [], objects: [], ownership: [], mappings: [], rules: [], securityRequirements: [], architecture: { summary: '', diagramText: '' }, operatingNotes: '', implementationNotes: '', notApplicable: [], importDispositions: [], v1: { metadata: {}, goals: [], exceptions: [], testPlan: { fixtureSets: [], goldenRecords: [], acceptance: [], tolerances: {} }, adapterRequirements: [], backlog: [], blockers: [], openQuestions: [], exclusions: [], outcomes: [], transformations: [] } },
    history: { baselines: [], acceptances: [] },
    decisions: [], capabilities: [], evidence: [], links: [], attachments: [],
  };
  let revision = 1;
  let generation = 0;
  const sessionId = 'session-a';
  const digest = 'a'.repeat(64);
  const guard = 'b'.repeat(64);
  const serverDoc = structuredClone(baseDoc);
  const purposeFinding = { code: 'purpose_missing', message: 'Engagement purpose is empty', nextAction: 'Record purpose', records: [] };
  const readinessFor = (d: any) => ({
    stages: {
      draft_preservable: { status: 'met', findings: [] },
      business_review_ready: d.context?.purpose ? { status: 'met', findings: [] } : { status: 'blocked', findings: [purposeFinding] },
      platform_preparation: { status: 'unavailable', findings: [] },
    },
  });
  const analysisId = 'c'.repeat(64);
  const life = createLifecycle('secret', async (url: string, options: any) => {
    const body = options?.body ? JSON.parse(options.body) : {};
    if (url.endsWith('/edit')) {
      Object.assign(serverDoc.context, body.edit.patch);
      revision++;
      return { ok: true, status: 200, json: async () => ({ ok: true, session: { sessionId, revision, dirty: false }, snapshot: { digest, generation }, readiness: readinessFor(serverDoc), releaseGuard: guard, mutationEpoch: 1, document: structuredClone(serverDoc) }) };
    }
    if (url.endsWith('/import/analyze')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, analysisId, snapshot: { digest, generation }, report: { warnings: [] }, sourceFormat: 'engagement', readiness: readinessFor(serverDoc), releaseGuard: guard, document: structuredClone(serverDoc), session: { sessionId, revision, dirty: false } }) };
    }
    if (url.endsWith('/import/apply')) {
      if (body.mode === 'replace') {
        generation++;
        return { ok: true, status: 200, json: async () => ({ ok: true, session: { sessionId, revision, dirty: true }, snapshot: { digest, generation }, readiness: readinessFor(serverDoc), releaseGuard: guard, mutationEpoch: 2, document: structuredClone(serverDoc) }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, session: { sessionId: 'session-b', revision, dirty: false }, snapshot: { digest, generation }, readiness: readinessFor(serverDoc), releaseGuard: guard, mutationEpoch: 1, document: structuredClone(serverDoc) }) };
    }
    throw new Error(`Unexpected url ${url}`);
  });
  life.activate({ session: { sessionId, revision, dirty: false }, snapshot: { digest, generation }, readiness: readinessFor(serverDoc), releaseGuard: guard, mutationEpoch: 0, document: structuredClone(serverDoc) });
  const adapter = ordinary.create({ lifecycle: life });
  const contextForm = doc.nodes['context-form'];
  (doc.names.purpose as any).form = contextForm;
  doc.nodes['context-form [name="purpose"]'] = doc.names.purpose;
  const mounted = mount(root, adapter);
  const changeNotice = doc.nodes['readiness-change'];

  // Navigate from blocked summary tile and resolve missing purpose through real context form.
  const tileBtn = doc.nodes['readiness-list'].children[1].children[1].children[0].children[0];
  await tileBtn.fire('click');
  adapter.setPending('purpose', 'Automate order sync');
  await contextForm.fire('submit');
  expect(changeNotice.hidden).toBe(false);
  expect(changeNotice.textContent).toBe('Business review ready: Blocked \u00b7 1 \u2192 Met (Resolved: Engagement purpose is empty)');
  expect(contextForm.children.some(c => c.className === 'bp-return-bar')).toBe(true);

  // Toggling design activation does not wipe the readiness delta.
  life.endDesignActivation();
  expect(changeNotice.hidden).toBe(false);
  expect(contextForm.children.some(c => c.className === 'bp-return-bar')).toBe(true);

  // Exact-copy import replacement (same engagementId, same revision, same document/readiness, snapshot.generation 0 -> 1) clears delta & return bar.
  expect(await life.analyzeImport(new Uint8Array([123, 125]), { kind: 'engagement', filename: 'copy.json' })).toEqual({ ok: true });
  expect(changeNotice.hidden).toBe(false);
  expect(await life.applyImport('replace', { discard: true })).toEqual({ ok: true });
  expect(changeNotice.hidden).toBe(true);
  expect(changeNotice.textContent).toBe('');
  expect(contextForm.children.some(c => c.className === 'bp-return-bar')).toBe(false);

  // Re-block, attach return bar, resolve again, then import an exact copy as a second session and switch -> clears delta & return bar.
  adapter.setPending('purpose', '');
  await contextForm.fire('submit');
  const blockedTileBtn = doc.nodes['readiness-list'].children[1].children[1].children[0].children[0];
  await blockedTileBtn.fire('click');
  expect(contextForm.children.some(c => c.className === 'bp-return-bar')).toBe(true);
  adapter.setPending('purpose', 'Automate order sync v2');
  await contextForm.fire('submit');
  expect(changeNotice.hidden).toBe(false);
  expect(contextForm.children.some(c => c.className === 'bp-return-bar')).toBe(true);

  expect(await life.analyzeImport(new Uint8Array([123, 125]), { kind: 'engagement', filename: 'copy2.json' })).toEqual({ ok: true });
  expect(changeNotice.hidden).toBe(false);
  expect(await life.applyImport('new_session')).toEqual({ ok: true });
  expect(changeNotice.hidden).toBe(false);
  expect(life.switchSession()).toBe(true);
  expect(changeNotice.hidden).toBe(true);
  expect(changeNotice.textContent).toBe('');
  expect(contextForm.children.some(c => c.className === 'bp-return-bar')).toBe(false);

  mounted.unmount();
});

test('pending input avoids document-sized and finding-sized JSON serialization while combined readiness updates and credential withholding still render', async () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const oneMiB = 'x'.repeat(1024 * 1024);
  const oneMiBFindingMsg = 'm'.repeat(1024 * 1024);
  const baseDoc = {
    engagementId: 'eng_perf_1',
    context: { title: 'Order sync', customerRef: 'CUST-1', responsibleStaffRole: 'Lead', purpose: '' },
    scope: { unknowns: [], requirements: [], outcomes: [], inclusions: [], exclusions: [], options: [], assumptions: [], constraints: [], dependencies: [], risks: [] },
    discovery: { questions: [], responses: [], contradictions: [], followUps: [], interviewNotes: oneMiB },
    delivery: { deliverables: [], milestones: [], acceptanceCriteria: [], changeRequests: [], commercialInputs: { disposition: 'unknown' } },
    technical: { systems: [], transports: [], objects: [], ownership: [], mappings: [], rules: [], securityRequirements: [], architecture: { summary: '', diagramText: '' }, operatingNotes: '', implementationNotes: '', notApplicable: [], importDispositions: [], v1: { metadata: {}, goals: [], exceptions: [], testPlan: { fixtureSets: [], goldenRecords: [], acceptance: [], tolerances: {} }, adapterRequirements: [], backlog: [], blockers: [], openQuestions: [], exclusions: [], outcomes: [], transformations: [] } },
    history: { baselines: [], acceptances: [] },
    decisions: [], capabilities: [], evidence: [], links: [], attachments: [],
  };

  // 1) Ordinary adapter (1 MiB doc + 1 MiB finding.message): < 4 KiB JSON.stringify on mount and keystrokes; credential withholding clears rendered readiness.
  const ordFixture = fragmentFixture();
  const life = createLifecycle('secret', async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }));
  const withheldSessionId = 'd'.repeat(64);
  life.activate({
    session: { sessionId: withheldSessionId, revision: 1, dirty: false },
    snapshot: { digest: 'a'.repeat(64), generation: 0 },
    readiness: { stages: { technical_handoff_ready: { status: 'blocked', findings: [{ code: 'mapping_contract_invalid', message: oneMiBFindingMsg, nextAction: 'Repair', records: [{ type: 'mapping', id: 'map_1' }] }] } } },
    releaseGuard: 'b'.repeat(64),
    mutationEpoch: 0,
    document: structuredClone(baseDoc),
  });
  const ordAdapter = ordinary.create({ lifecycle: life });
  const origStringify = JSON.stringify;
  let maxStringifyLen = 0;
  const stringifySpy = jest.spyOn(JSON, 'stringify').mockImplementation((value: any, ...rest: any[]) => {
    const out = origStringify(value, ...rest);
    if (typeof out === 'string' && out.length > maxStringifyLen) maxStringifyLen = out.length;
    return out;
  });
  try {
    const ordMounted = mount(ordFixture.root, ordAdapter);
    ordAdapter.setPending('purpose', 'S');
    ordAdapter.setPending('purpose', 'Sy');
    ordAdapter.setPending('purpose', 'Sync orders');
    expect(maxStringifyLen).toBeLessThan(4096);

    // Credential withholding still clears rendered readiness immediately.
    ordAdapter.setPending('purpose', withheldSessionId);
    expect(ordFixture.doc.nodes['readiness-summary'].hidden).toBe(true);
    expect(ordFixture.doc.nodes['readiness-list'].children).toHaveLength(0);
    ordMounted.unmount();

    // 2) Fallback adapter (1 MiB doc + 1 MiB finding.message + 300-record aggregate finding, no snapshot): < 4 KiB JSON.stringify AND 1-char change detection AND combined blocked->met render.
    const manyDeliverableRefs = Array.from({ length: 300 }, (_, i) => ({ type: 'deliverable', id: `deliv_unowned_${String(i).padStart(4, '0')}` }));
    const respMissingFinding = {
      code: 'responsibility_missing',
      message: 'Unowned deliverables remain',
      nextAction: 'Assign owners',
      records: manyDeliverableRefs,
    };
    const fbFixture = fragmentFixture();
    let fbReadiness: any = {
      stages: {
        technical_handoff_ready: {
          status: 'blocked',
          findings: [{ code: 'mapping_contract_invalid', message: oneMiBFindingMsg, nextAction: 'Repair', records: [{ type: 'mapping', id: 'map_1' }] }],
        },
        business_review_ready: {
          status: 'blocked',
          findings: [
            structuredClone(respMissingFinding),
            { code: 'purpose_missing', message: 'Engagement purpose is empty', nextAction: 'Fill purpose', records: [] },
          ],
        },
      },
    };
    let deliverableIdReads = 0;
    const populatedDeliverables = manyDeliverableRefs.map((r, i) => {
      const row: any = { title: `Deliverable ${i}`, responsibleRole: '' };
      Object.defineProperty(row, 'id', {
        enumerable: true,
        configurable: true,
        get() {
          deliverableIdReads++;
          return r.id;
        },
      });
      return row;
    });
    const attachNotesCounter = (docObj: any, notes: string, onRead: () => void) => {
      const next = {
        ...docObj,
        discovery: { ...docObj.discovery },
        delivery: { ...docObj.delivery, deliverables: populatedDeliverables },
      };
      Object.defineProperty(next.discovery, 'interviewNotes', {
        enumerable: true,
        configurable: true,
        get() {
          onRead();
          return notes;
        },
      });
      return next;
    };
    let fbNotesReads = 0;
    let fbDoc = attachNotesCounter(baseDoc, oneMiB, () => { fbNotesReads++; });
    let fbRevision = 1;
    let fbPending: Record<string, string> = {};
    let fbPendingVer = 0;
    const fbListeners = new Set<(s: any) => void>();
    const fbSnap = () => ({
      document: fbDoc,
      readiness: fbReadiness,
      technicalChecks: null,
      contractValidation: null,
      revision: fbRevision,
      dirty: fbRevision > 1,
      pending: { ...fbPending },
      pendingVersion: fbPendingVer,
      busy: false,
      blocked: null,
      editUncertain: false,
      editConflict: false,
      message: '',
    });
    const fbPublish = () => { const s = fbSnap(); for (const l of [...fbListeners]) l(s); };
    let fbEditSeq = 1;
    const wrappedAdapter = {
      snapshot: fbSnap,
      subscribe: (l: (s: any) => void) => { fbListeners.add(l); return () => fbListeners.delete(l); },
      dispose: () => {},
      setPending: (k: string, v: string) => { fbPending[k] = v; fbPendingVer++; fbPublish(); return true; },
      discardPending: () => { fbPending = {}; fbPendingVer++; fbPublish(); return true; },
      editContext: async () => {
        fbRevision++;
        fbEditSeq++;
        fbPending = {};
        fbReadiness = {
          stages: {
            technical_handoff_ready: {
              status: 'blocked',
              findings: [{ code: 'mapping_contract_invalid', message: `${oneMiBFindingMsg}_v${fbEditSeq}`, nextAction: 'Repair', records: [{ type: 'mapping', id: 'map_1' }] }],
            },
            business_review_ready: {
              status: 'blocked',
              findings: [structuredClone(respMissingFinding)],
            },
          },
        };
        fbPublish();
        return { ok: true };
      },
      applySection: async () => ({ ok: false }),
      removeEvidence: async () => ({ ok: false }),
      removeIntention: async () => ({ ok: false }),
      addBankQuestion: async () => ({ ok: false }),
      recordAcceptance: async () => ({ ok: false }),
      createBaseline: async () => ({ ok: false }),
    };
    maxStringifyLen = 0;
    (fbFixture.doc.names.purpose as any).form = fbFixture.doc.nodes['context-form'];
    fbFixture.doc.nodes['context-form [name="purpose"]'] = fbFixture.doc.names.purpose;
    const fbMounted = mount(fbFixture.root, wrappedAdapter);
    wrappedAdapter.setPending('purpose', 'First keystroke');
    expect(maxStringifyLen).toBeLessThan(4096);

    // Produce a tracked delta via context submit (with production-shaped mapping record ref; delta path must also stay < 4 KiB).
    const fbPurposeBtn = fbFixture.doc.nodes['readiness-list'].children[1].children[1].children[1].children[0];
    await fbPurposeBtn.fire('click');
    expect(fbFixture.doc.nodes['context-form'].children.some(c => c.className === 'bp-return-bar')).toBe(true);
    await fbFixture.doc.nodes['context-form'].fire('submit');
    expect(maxStringifyLen).toBeLessThan(4096);
    expect(fbFixture.doc.nodes['readiness-change'].hidden).toBe(false);

    // Keystrokes while #readiness-change and .bp-return-bar are active reuse the cached document digest without traversing fbDoc.discovery.interviewNotes
    // AND resolve 300 matching deliverables in O(N) via createRecordIndex (<= 300 .id reads per render, never 135k quadratic scans).
    fbNotesReads = 0;
    deliverableIdReads = 0;
    wrappedAdapter.setPending('purpose', 'Active notice keystroke 1');
    expect(deliverableIdReads).toBeLessThanOrEqual(300);
    wrappedAdapter.setPending('purpose', 'Active notice keystroke 2');
    wrappedAdapter.setPending('purpose', 'Active notice keystroke 3');
    expect(fbNotesReads).toBe(0);
    expect(maxStringifyLen).toBeLessThan(4096);

    // Replacing only discovery.interviewNotes silently before a form 'input' must NOT taint lastDocRef with the stale digest: subsequent publish() clears notice & return bar.
    fbDoc = attachNotesCounter(fbDoc, `${oneMiB}_replaced_before_input`, () => { fbNotesReads++; });
    fbNotesReads = 0;
    fbFixture.doc.names.purpose.value = 'Typing after silent replace';
    await fbFixture.doc.nodes['context-form'].fire('input', fbFixture.doc.names.purpose);
    expect(fbNotesReads).toBe(0);
    expect(fbFixture.doc.nodes['readiness-change'].hidden).toBe(false);
    expect(fbFixture.doc.nodes['context-form'].children.some(c => c.className === 'bp-return-bar')).toBe(true);
    fbPublish();
    expect(maxStringifyLen).toBeLessThan(4096);
    expect(fbFixture.doc.nodes['readiness-change'].hidden).toBe(true);
    expect(fbFixture.doc.nodes['readiness-change'].textContent).toBe('');
    expect(fbFixture.doc.nodes['context-form'].children.some(c => c.className === 'bp-return-bar')).toBe(false);

    // Re-produce a tracked delta via context submit, then verify changing 1 char in the 1 MiB finding.message without snapshot still clears delta.
    await fbFixture.doc.nodes['context-form'].fire('submit');
    expect(fbFixture.doc.nodes['readiness-change'].hidden).toBe(false);
    fbReadiness = {
      stages: {
        technical_handoff_ready: {
          status: 'blocked',
          findings: [{ code: 'mapping_contract_invalid', message: `${oneMiBFindingMsg}_v9`, nextAction: 'Repair', records: [{ type: 'mapping', id: 'map_1' }] }],
        },
        business_review_ready: {
          status: 'blocked',
          findings: [structuredClone(respMissingFinding)],
        },
      },
    };
    fbPublish();
    expect(fbFixture.doc.nodes['readiness-change'].hidden).toBe(true);

    // Wrapper combines a blocked -> met readiness transition with a setPending notification at the same revision -> renders met immediately.
    fbReadiness = { stages: { technical_handoff_ready: { status: 'met', findings: [] } } };
    wrappedAdapter.setPending('purpose', 'Second keystroke');
    expect(maxStringifyLen).toBeLessThan(4096);
    const techTile = fbFixture.doc.nodes['readiness-summary-list'].children[0];
    expect(techTile.attributes['data-status']).toBe('met');
    fbMounted.unmount();

    // 3) Snapshot-bearing clone-on-snapshot adapter (ordinary-adapter shape): skips document traversal via design.snapshot digest/generation.
    const snapFixture = fragmentFixture();
    let snapReads = 0;
    let snapGen = 0;
    let snapRev = 1;
    let snapPending: Record<string, string> = {};
    let snapReadiness: any = {
      stages: {
        business_review_ready: {
          status: 'blocked',
          findings: [{ code: 'purpose_missing', message: 'Engagement purpose is empty', nextAction: 'Fill purpose', records: [] }],
        },
      },
    };
    const snapListeners = new Set<(s: any) => void>();
    const snapPublish = () => {
      const s = {
        design: { activation: [1, 0], snapshot: { digest: 'a'.repeat(64), generation: snapGen } },
        document: attachNotesCounter(baseDoc, oneMiB, () => { snapReads++; }),
        readiness: snapReadiness,
        technicalChecks: null,
        contractValidation: null,
        revision: snapRev,
        dirty: snapRev > 1,
        pending: { ...snapPending },
        pendingVersion: snapRev,
        busy: false,
        blocked: null,
        editUncertain: false,
        editConflict: false,
        message: '',
      };
      for (const l of [...snapListeners]) l(s);
    };
    const snapAdapter = {
      snapshot: () => ({
        design: { activation: [1, 0], snapshot: { digest: 'a'.repeat(64), generation: snapGen } },
        document: attachNotesCounter(baseDoc, oneMiB, () => { snapReads++; }),
        readiness: snapReadiness,
        technicalChecks: null,
        contractValidation: null,
        revision: snapRev,
        dirty: snapRev > 1,
        pending: { ...snapPending },
        pendingVersion: snapRev,
        busy: false,
        blocked: null,
        editUncertain: false,
        editConflict: false,
        message: '',
      }),
      subscribe: (l: (s: any) => void) => { snapListeners.add(l); return () => snapListeners.delete(l); },
      dispose: () => {},
      setPending: (k: string, v: string) => { snapPending[k] = v; snapPublish(); return true; },
      discardPending: () => { snapPending = {}; snapPublish(); return true; },
      editContext: async () => {
        snapRev++;
        snapGen++;
        snapReadiness = { stages: { business_review_ready: { status: 'met', findings: [] } } };
        snapPublish();
        return { ok: true };
      },
      applySection: async () => ({ ok: false }),
      removeEvidence: async () => ({ ok: false }),
      removeIntention: async () => ({ ok: false }),
      addBankQuestion: async () => ({ ok: false }),
      recordAcceptance: async () => ({ ok: false }),
      createBaseline: async () => ({ ok: false }),
    };
    const snapMounted = mount(snapFixture.root, snapAdapter);
    await snapFixture.doc.nodes['context-form'].fire('submit');
    expect(snapFixture.doc.nodes['readiness-change'].hidden).toBe(false);
    snapReads = 0;
    snapAdapter.setPending('purpose', 'S1');
    snapAdapter.setPending('purpose', 'S2');
    snapAdapter.setPending('purpose', 'S3');
    expect(snapReads).toBe(0);
    snapGen++;
    snapPublish();
    expect(snapFixture.doc.nodes['readiness-change'].hidden).toBe(true);
    snapMounted.unmount();

    // 4) No-snapshot clone-on-snapshot adapter (practice-adapter shape): input typing skips traversal via pendingInputDepth, external replace still clears.
    const cloneFixture = fragmentFixture();
    let cloneNotes = oneMiB;
    let cloneReads = 0;
    let cloneRev = 1;
    let clonePending: Record<string, string> = {};
    let cloneReadiness: any = {
      stages: {
        business_review_ready: {
          status: 'blocked',
          findings: [{ code: 'purpose_missing', message: 'Engagement purpose is empty', nextAction: 'Fill purpose', records: [] }],
        },
      },
    };
    const cloneListeners = new Set<(s: any) => void>();
    const makeCloneState = () => ({
      document: attachNotesCounter(baseDoc, cloneNotes, () => { cloneReads++; }),
      readiness: cloneReadiness,
      technicalChecks: null,
      contractValidation: null,
      revision: cloneRev,
      dirty: cloneRev > 1,
      pending: { ...clonePending },
      pendingVersion: cloneRev,
      busy: false,
      blocked: null,
      editUncertain: false,
      editConflict: false,
      message: '',
    });
    const clonePublish = () => { const s = makeCloneState(); for (const l of [...cloneListeners]) l(s); };
    const cloneAdapter = {
      snapshot: makeCloneState,
      subscribe: (l: (s: any) => void) => { cloneListeners.add(l); return () => cloneListeners.delete(l); },
      dispose: () => {},
      setPending: (k: string, v: string) => { clonePending[k] = v; clonePublish(); return true; },
      discardPending: () => { clonePending = {}; clonePublish(); return true; },
      editContext: async () => {
        cloneRev++;
        cloneReadiness = { stages: { business_review_ready: { status: 'met', findings: [] } } };
        clonePublish();
        return { ok: true };
      },
      applySection: async () => ({ ok: false }),
      removeEvidence: async () => ({ ok: false }),
      removeIntention: async () => ({ ok: false }),
      addBankQuestion: async () => ({ ok: false }),
      recordAcceptance: async () => ({ ok: false }),
      createBaseline: async () => ({ ok: false }),
    };
    const cloneMounted = mount(cloneFixture.root, cloneAdapter);
    await cloneFixture.doc.nodes['context-form'].fire('submit');
    expect(cloneFixture.doc.nodes['readiness-change'].hidden).toBe(false);
    cloneReads = 0;
    cloneFixture.doc.names.purpose.value = 'Typed';
    await cloneFixture.doc.nodes['context-form'].fire('input', cloneFixture.doc.names.purpose);
    expect(cloneReads).toBe(0);
    cloneNotes = `${oneMiB}_external`;
    clonePublish();
    expect(cloneFixture.doc.nodes['readiness-change'].hidden).toBe(true);
    cloneMounted.unmount();
  } finally {
    stringifySpy.mockRestore();
  }
});

describe('a response is recorded only when a person chose it', () => {
  const target = { 'acceptance.baselineId': 'base', 'acceptance.audience': 'external_review' };
  const answer = { 'acceptance.actorRole': 'Owner', 'acceptance.actorRef': 'Actor', 'acceptance.sourceRef': 'Review call', 'acceptance.disposition': '', 'acceptance.conditions': '' };
  function open(outcome: Record<string, unknown> = { ok: true }, acceptances: unknown[] = []) {
    const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
    const doc = new AuthorDocument();
    doc.form('context', { title: '' }, 'context-form');
    const form = doc.form('acceptance', { ...target, ...answer }, 'acceptance-form');
    const recordAcceptance = jest.fn(async () => outcome);
    const confirm = jest.fn((_message: string) => true);
    doc.defaultView.confirm = confirm;
    const adapter = {
      ...createTestAdapter({ document: { context: {}, scope: {}, discovery: {}, technical: {}, delivery: {}, history: { baselines: [{ id: 'base' }, { id: 'next' }], acceptances }, decisions: [], capabilities: [], evidence: [], links: [] } }),
      recordAcceptance,
    };
    const mounted = mount(doc.createElement('ul'), adapter);
    const set = async (values: Record<string, string>) => { for (const [name, value] of Object.entries(values)) { doc.names[name].value = value; await form.fire('input', doc.names[name]); } };
    return { doc, form, adapter, recordAcceptance, confirm, set, mounted, value: (name: string) => doc.names[name].value, status: () => doc.getElementById('status').textContent };
  }

  test('starts blank and sends nothing until a response is chosen', async () => {
    const { form, value, set, recordAcceptance, confirm, status, mounted } = open();
    expect(value('acceptance.disposition')).toBe('');
    await set({ ...target, ...answer });
    await form.fire('submit');
    expect(confirm).not.toHaveBeenCalled();
    expect(recordAcceptance).not.toHaveBeenCalled();
    expect(status()).toContain('Choose the response');
    mounted.unmount();
  });

  test.each([['acceptance.audience', 'internal_full'], ['acceptance.baselineId', 'next']])('a new %s clears the response, its source, conditions and file', async (name, next) => {
    const { doc, adapter, value, set, mounted } = open();
    await set({ ...target, ...answer, 'acceptance.disposition': 'accepted_with_conditions', 'acceptance.conditions': 'Ten orders match' });
    const file = doc.getElementById('acceptance-package-file') as AuthorElement; file.value = 'package.zip';
    await set({ [name]: next });
    expect(['acceptance.disposition', 'acceptance.conditions', 'acceptance.sourceRef'].map(value)).toEqual(['', '', '']);
    expect(file.value).toBe('');
    expect(value('acceptance.actorRole')).toBe('Owner');
    expect(adapter.snapshot().pending).toMatchObject({ [name]: next, 'acceptance.disposition': '', 'acceptance.conditions': '', 'acceptance.sourceRef': '' });
    mounted.unmount();
  });

  test('keeps a deliberate choice after a recoverable refusal on the same target', async () => {
    const { form, value, set, recordAcceptance, mounted } = open({ ok: false, status: 422, error: 'acceptance_failed' });
    await set({ ...target, ...answer, 'acceptance.disposition': 'rejected' });
    await form.fire('submit');
    expect(recordAcceptance).toHaveBeenCalledTimes(1);
    expect(value('acceptance.disposition')).toBe('rejected');
    await set({ 'acceptance.audience': 'external_review' });
    expect(value('acceptance.disposition')).toBe('rejected');
    mounted.unmount();
  });

  test.each([
    ['accepted_with_conditions', ' ', 'at least one condition'],
    ['accepted', 'Ten orders match', 'Accepted with conditions'],
    ['rejected', 'Ten orders match', 'Accepted with conditions'],
  ])('checks conditions for %s before asking to confirm', async (disposition, conditions, message) => {
    const { form, set, recordAcceptance, confirm, status, mounted } = open();
    await set({ ...target, ...answer, 'acceptance.disposition': disposition, 'acceptance.conditions': conditions });
    await form.fire('submit');
    expect(confirm).not.toHaveBeenCalled();
    expect(recordAcceptance).not.toHaveBeenCalled();
    expect(status()).toContain(message);
    mounted.unmount();
  });

  test('the confirmation names who answered, the source and the conditions', async () => {
    const { form, set, confirm, mounted } = open();
    await set({ ...target, ...answer, 'acceptance.disposition': 'accepted_with_conditions', 'acceptance.conditions': 'Ten orders match\nRefunds added' });
    await form.fire('submit');
    for (const part of ['baseline base', 'External review', 'Owner', 'Actor', 'Review call', '2 conditions']) expect(confirm.mock.calls[0][0]).toContain(part);
    mounted.unmount();
  });
});

test('acceptance form rejects empty audience and honors confirmation cancellation without calling adapter', async () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const doc = new AuthorDocument();
  doc.form('context', { title: '' }, 'context-form');
  const fields = {
    'acceptance.baselineId': 'base',
    'acceptance.actorRole': 'Owner',
    'acceptance.actorRef': 'Actor',
    'acceptance.sourceRef': 'Review',
    'acceptance.audience': '',
    'acceptance.disposition': 'accepted',
    'acceptance.conditions': '',
  };
  const acceptance = doc.form('acceptance', fields, 'acceptance-form');
  const recordAcceptance = jest.fn(async () => ({ ok: true }));
  const adapter = {
    ...createTestAdapter({ document: { context: {}, scope: {}, discovery: {}, technical: {}, delivery: {}, history: { baselines: [{ id: 'base' }], acceptances: [] }, decisions: [], capabilities: [], evidence: [], links: [] } }),
    recordAcceptance,
  };
  const mounted = mount(doc.createElement('ul'), adapter);

  for (const [name, value] of Object.entries(fields)) {
    doc.names[name].value = value;
    await acceptance.fire('input', doc.names[name]);
  }
  await acceptance.fire('submit');
  expect(recordAcceptance).not.toHaveBeenCalled();
  expect(doc.getElementById('status').textContent).toContain('intended recipient');

  doc.names['acceptance.audience'].value = 'external_review';
  await acceptance.fire('input', doc.names['acceptance.audience']);
  const confirmSpy = jest.fn(() => false);
  doc.defaultView.confirm = confirmSpy;
  await acceptance.fire('submit');
  expect(confirmSpy).toHaveBeenCalledTimes(1);
  expect(recordAcceptance).not.toHaveBeenCalled();

  mounted.unmount();
});

test('acceptance form aborts without confirm or mutation if disposition changes while reading verification ZIP', async () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const doc = new AuthorDocument();
  doc.form('context', { title: '' }, 'context-form');
  const fields = {
    'acceptance.baselineId': 'base',
    'acceptance.actorRole': 'Owner',
    'acceptance.actorRef': 'Actor',
    'acceptance.sourceRef': 'Review',
    'acceptance.audience': 'external_review',
    'acceptance.disposition': 'accepted',
    'acceptance.conditions': '',
  };
  const acceptance = doc.form('acceptance', fields, 'acceptance-form');
  const recordAcceptance = jest.fn(async () => ({ ok: true }));
  const confirmSpy = jest.fn(() => true);
  doc.defaultView.confirm = confirmSpy;
  (doc.defaultView as { btoa?: (s: string) => string }).btoa = (s: string) => Buffer.from(s, 'latin1').toString('base64');

  let finishRead: (buf: ArrayBuffer) => void = () => undefined;
  let readStarted: () => void = () => undefined;
  const arrayBufferPromise = new Promise<ArrayBuffer>(resolve => { finishRead = resolve; });
  const startedPromise = new Promise<void>(resolve => { readStarted = resolve; });
  const fileInput = doc.getElementById('acceptance-package-file') as AuthorElement & { files: unknown[] };
  const mockZipFile = {
    name: 'package.zip',
    type: 'application/zip',
    size: 4,
    arrayBuffer: () => {
      readStarted();
      return arrayBufferPromise;
    },
  };
  fileInput.files = [mockZipFile];

  const adapter = {
    ...createTestAdapter({ document: { context: {}, scope: {}, discovery: {}, technical: {}, delivery: {}, history: { baselines: [{ id: 'base' }], acceptances: [] }, decisions: [], capabilities: [], evidence: [], links: [] } }),
    recordAcceptance,
  };
  const mounted = mount(doc.createElement('ul'), adapter);
  for (const [name, value] of Object.entries(fields)) {
    doc.names[name].value = value;
    await acceptance.fire('input', doc.names[name]);
  }

  const submitPromise = acceptance.fire('submit');
  await startedPromise;
  doc.names['acceptance.disposition'].value = 'rejected';
  await acceptance.fire('input', doc.names['acceptance.disposition']);
  finishRead(new Uint8Array([0x50, 0x4b, 0x03, 0x04]).buffer);
  await submitPromise;

  expect(confirmSpy).not.toHaveBeenCalled();
  expect(recordAcceptance).not.toHaveBeenCalled();
  expect(doc.getElementById('status').textContent).toContain('form changed while reading the verification file');

  // Overlapping acceptance submit is ignored cleanly, and swapping file inside window.confirm aborts without mutating.
  doc.names['acceptance.disposition'].value = 'accepted';
  await acceptance.fire('input', doc.names['acceptance.disposition']);
  fileInput.files = [];
  let releaseMutation: (v: { ok: boolean }) => void = () => undefined;
  recordAcceptance.mockImplementationOnce(() => new Promise(resolve => { releaseMutation = resolve; }));
  confirmSpy.mockReturnValueOnce(true);
  const firstSubmit = acceptance.fire('submit');
  const overlappingSubmit = acceptance.fire('submit');
  await overlappingSubmit;
  expect(doc.getElementById('status').textContent).toContain('already in progress');
  releaseMutation({ ok: true });
  await firstSubmit;
  expect(recordAcceptance).toHaveBeenCalledTimes(1);

  confirmSpy.mockImplementationOnce(() => {
    fileInput.files = [mockZipFile];
    return true;
  });
  await acceptance.fire('submit');
  expect(recordAcceptance).toHaveBeenCalledTimes(1);
  expect(doc.getElementById('status').textContent).toContain('verification file changed');
  mounted.unmount();
});

test('workbench section links follow lifecycle order matching vertical heading order in view.html', () => {
  const dir = join(__dirname, '../../../../src/blueprint/workbench/ui');
  const html = readFileSync(join(dir, 'index.html'), 'utf8').replace('<!-- WORKBENCH_VIEW -->', readFileSync(join(dir, 'view.html'), 'utf8'));
  const navMatch = html.match(/<nav class="bp-sections"[\s\S]*?<\/nav>/);
  expect(navMatch).toBeTruthy();
  const hrefs = [...(navMatch?.[0].matchAll(/href="(#[^"]+)"/g) ?? [])].map(m => m[1]);
  const expectedOrder = [
    '#engagement-heading',
    '#discovery-heading',
    '#scope-heading',
    '#technical-heading',
    '#tests-heading',
    '#readiness-heading',
    '#delivery-heading',
    '#save-private-heading',
    '#packages-heading',
  ];
  expect(hrefs).toEqual(expectedOrder);

  const headingIndices = expectedOrder.map(href => html.indexOf(`id="${href.slice(1)}"`));
  expect(headingIndices.every(idx => idx >= 0)).toBe(true);
  for (let i = 1; i < headingIndices.length; i++) {
    expect(headingIndices[i]).toBeGreaterThan(headingIndices[i - 1]);
  }
});

test('PR 1B readiness findings render Fix this and Explain this finding with occurrenceIndex and no automatic AI requests', async () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const { root, doc } = fragmentFixture();
  const explainCalls: any[] = [];
  const dupFindingA = { code: 'duplicate_synthetic', message: 'Same message', nextAction: 'Fix record', records: [{ type: 'requirement', id: 'req_1' }] };
  const dupFindingB = { code: 'duplicate_synthetic', message: 'Same message', nextAction: 'Fix record', records: [{ type: 'requirement', id: 'req_1' }] };
  const stateDoc = {
    context: { title: 'Sync', customerRef: 'C1', responsibleStaffRole: 'Lead', purpose: '' },
    scope: { requirements: [{ id: 'req_1', status: 'active', statement: 'First req', kind: 'business', shareable: false, sourceResponseIds: [] }], outcomes: [], inclusions: [], exclusions: [], options: [], assumptions: [], constraints: [], dependencies: [], risks: [], unknowns: [] },
    discovery: { questions: [], responses: [], contradictions: [], followUps: [] },
    delivery: { deliverables: [], milestones: [], acceptanceCriteria: [], changeRequests: [] },
    technical: { systems: [], transports: [], objects: [], ownership: [], mappings: [], rules: [], securityRequirements: [] },
    history: { baselines: [], acceptances: [] },
    decisions: [], capabilities: [], evidence: [], links: [], attachments: [],
  };
  const inner = createTestAdapter({ document: stateDoc });
  const readiness = { stages: { business_review_ready: { status: 'blocked', findings: [dupFindingA, dupFindingB] } } };
  const adapter = { ...inner, snapshot: () => ({ ...inner.snapshot(), design: { snapshot: { digest: '7'.repeat(64), generation: 1 } }, readiness }) };
  const network = jest.spyOn(global, 'fetch');
  const mounted = mount(root, adapter, { onExplainFinding: identity => { explainCalls.push(identity); } });

  const tileFindings = doc.nodes['readiness-list'].children[0].children[1];
  expect(tileFindings.children[0].children[0].textContent).toBe('Fix this');
  expect(tileFindings.children[0].children[2].children[0].textContent).toBe('Explain this finding');
  expect(tileFindings.children[1].children[1].textContent).toBe('Ask AI to explain');
  await tileFindings.children[1].children[1].fire('click');
  expect(explainCalls).toHaveLength(1);
  expect(explainCalls[0]).toMatchObject({
    sessionSnapshotDigest: '7'.repeat(64),
    stage: 'business_review_ready',
    findingCode: 'duplicate_synthetic',
    message: 'Same message',
    nextAction: 'Fix record',
    recordRefs: [{ type: 'requirement', id: 'req_1' }],
    occurrenceIndex: 1,
  });

  // Detail list (#readiness-list) preserves finding.children[0] as Fix this and appends Explain this finding.
  const detailFindings = doc.nodes['readiness-list'].children[0].children[1];
  expect(detailFindings.children[0].children[0].textContent).toBe('Fix this');
  expect(detailFindings.children[1].children[1].textContent).toBe('Ask AI to explain');
  await detailFindings.children[0].children[1].fire('click');
  expect(explainCalls).toHaveLength(2);
  expect(explainCalls[1].occurrenceIndex).toBe(0);
  expect(network).not.toHaveBeenCalled();

  mounted.unmount();
  network.mockRestore();
});

test('PR 1B readiness dry-run preview displays deltas, preserves pending input, and ignores late replies after input or session change', async () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const { root, doc } = fragmentFixture();
  let baseDoc = {
    engagementId: 'eng_dry_1',
    context: { title: 'Order sync', customerRef: 'C1', responsibleStaffRole: 'Lead', purpose: '' },
    scope: { requirements: [], outcomes: [], inclusions: [], exclusions: [], options: [], assumptions: [], constraints: [], dependencies: [], risks: [], unknowns: [] },
    discovery: { questions: [], responses: [], contradictions: [], followUps: [], interviewNotes: '' },
    delivery: { deliverables: [], milestones: [], acceptanceCriteria: [], changeRequests: [] },
    technical: { systems: [], transports: [], objects: [], ownership: [], mappings: [], rules: [], securityRequirements: [] },
    history: { baselines: [], acceptances: [] },
    decisions: [], capabilities: [], evidence: [], links: [], attachments: [],
  };
  let revision = 1;
  let pending: Record<string, string> = {};
  let pendingVersion = 0;
  const listeners = new Set<(snap: any) => void>();
  let resolveDryRun: (val: any) => void = () => undefined;
  let resolveSlowDryRun: (val: any) => void = () => undefined;
  let callIndex = 0;
  const adapter = {
    ...createTestAdapter({ document: baseDoc }),
    snapshot: () => ({
      document: baseDoc,
      readiness: { stages: { business_review_ready: { status: 'blocked', findings: [{ code: 'purpose_missing', message: 'Engagement purpose is empty', nextAction: 'Add purpose', records: [] }] } } },
      technicalChecks: null, contractValidation: null,
      revision, dirty: false, pending: { ...pending }, pendingVersion,
      busy: false, blocked: null, editUncertain: false, editConflict: false, message: '',
    }),
    subscribe: (l: (s: any) => void) => { listeners.add(l); return () => listeners.delete(l); },
    setPending: (k: string, v: string) => { pending[k] = v; pendingVersion++; return true; },
    previewReadinessDryRun: jest.fn(() => {
      callIndex++;
      if (callIndex === 1) return new Promise(resolve => { resolveDryRun = resolve; });
      return new Promise(resolve => { resolveSlowDryRun = resolve; });
    }),
  };

  const mounted = mount(root, adapter as any);
  const contextForm = doc.nodes['context-form'];
  const previewBtn = [...contextForm.elements, ...contextForm.children].find(el => el.tagName === 'BUTTON' && el.textContent === 'Preview readiness impact')!;
  expect(previewBtn).toBeDefined();

  doc.names.purpose.value = 'Synchronize orders';
  await contextForm.fire('input', doc.names.purpose);
  const firstPreview = previewBtn.fire('click');
  resolveDryRun({
    ok: true,
    beforeReadiness: { stages: { business_review_ready: { status: 'blocked', findings: [{ code: 'purpose_missing', message: 'Engagement purpose is empty', nextAction: 'Add purpose', records: [] }] } } },
    afterReadiness: { stages: { business_review_ready: { status: 'met', findings: [] } } },
    cleared: [{ stage: 'business_review_ready', code: 'purpose_missing', message: 'Engagement purpose is empty', nextAction: 'Add purpose', records: [], occurrenceIndex: 0 }],
    added: [],
    blockers: [],
    pendingSave: true,
  });
  await firstPreview;
  expect(pending.purpose).toBe('Synchronize orders');
  const dryBox = contextForm.children.find(c => c.className === 'bp-dry-run-preview')!;
  expect(dryBox).toBeDefined();
  expect(dryBox.hidden).toBe(false);
  const dryText = dryBox.children.map(c => c.textContent).join('\n');
  expect(dryText).toContain('Business review ready');
  expect(dryText).toContain('Pending save is preserved');

  // Typing after preview clears the preview box; late dry-run reply while input changes is ignored.
  const secondPreview = previewBtn.fire('click');
  doc.names.purpose.value = 'Modified while preview in flight';
  await contextForm.fire('input', doc.names.purpose);
  resolveSlowDryRun({
    ok: true,
    beforeReadiness: { stages: { business_review_ready: { status: 'blocked', findings: [] } } },
    afterReadiness: { stages: { business_review_ready: { status: 'met', findings: [] } } },
    cleared: [{ stage: 'business_review_ready', code: 'purpose_missing', message: 'Stale reply', nextAction: '', records: [], occurrenceIndex: 0 }],
    added: [],
    blockers: [],
    pendingSave: false,
  });
  await secondPreview;
  expect(dryBox.children.map(c => c.textContent).join('\n')).not.toContain('Stale reply');
  expect(dryBox.hidden).toBe(true);

  // Switching to a different engagement while dry-run is in flight also ignores late reply cleanly.
  doc.names.purpose.value = 'Before switch';
  await contextForm.fire('input', doc.names.purpose);
  let resolveThird: (val: any) => void = () => undefined;
  adapter.previewReadinessDryRun.mockImplementationOnce(() => new Promise(resolve => { resolveThird = resolve; }));
  const thirdPreview = previewBtn.fire('click');
  baseDoc = structuredClone(baseDoc);
  baseDoc.engagementId = 'eng_switched';
  revision = 1;
  pending = {};
  pendingVersion++;
  for (const l of listeners) l(adapter.snapshot());
  resolveThird({
    ok: true,
    beforeReadiness: { stages: { business_review_ready: { status: 'blocked', findings: [] } } },
    afterReadiness: { stages: { business_review_ready: { status: 'met', findings: [] } } },
    cleared: [{ stage: 'business_review_ready', code: 'purpose_missing', message: 'Switched-session stale reply', nextAction: '', records: [], occurrenceIndex: 0 }],
    added: [],
    blockers: [],
    pendingSave: false,
  });
  await thirdPreview;
  expect(dryBox.children.map(c => c.textContent).join('\n')).not.toContain('Switched-session stale reply');
  expect(dryBox.hidden).toBe(true);
  mounted.unmount();
});

test('PR 1B deliveryDetails preview keeps normalized untouched sibling fields out of pending across preview and submit', async () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const { root, doc } = fragmentFixture();
  const baseDoc = {
    engagementId: 'eng_delivery_sync',
    context: { title: 'Order sync', customerRef: 'C1', responsibleStaffRole: 'Lead', purpose: 'Sync' },
    scope: { requirements: [], outcomes: [], inclusions: [], exclusions: [], options: [], assumptions: [], constraints: [], dependencies: [], risks: [], unknowns: [] },
    discovery: { questions: [], responses: [], contradictions: [], followUps: [], interviewNotes: '' },
    delivery: { deliverables: [], milestones: [], acceptanceCriteria: [], changeRequests: [], handoffRole: 'Ops\r\nLead', estimateBasis: 'Fixed bid' },
    technical: { systems: [], transports: [], objects: [], ownership: [], mappings: [], rules: [], securityRequirements: [] },
    history: { baselines: [], acceptances: [] },
    decisions: [], capabilities: [], evidence: [], links: [], attachments: [],
  };
  let roleNormValue = '';
  Object.defineProperty(doc.names['deliveryDetails.handoffRole'], 'value', {
    configurable: true,
    get: () => roleNormValue,
    set: (v: unknown) => { roleNormValue = String(v ?? '').replace(/[\r\n]+/g, ''); },
  });
  const pending: Record<string, string> = {};
  let pendingVersion = 0;
  const setCalls: [string, string][] = [];
  let previewPendingKeys: Record<string, string> = {};
  const listeners = new Set<(snap: any) => void>();
  const adapter = {
    ...createTestAdapter({ document: baseDoc }),
    snapshot: () => ({
      document: baseDoc,
      readiness: { stages: {} },
      technicalChecks: null, contractValidation: null,
      revision: 1, dirty: false, pending: { ...pending }, pendingVersion,
      busy: false, blocked: null, editUncertain: false, editConflict: false, message: '',
    }),
    subscribe: (l: (s: any) => void) => { listeners.add(l); return () => listeners.delete(l); },
    setPending: (k: string, v: string) => { setCalls.push([k, v]); pending[k] = v; pendingVersion++; return true; },
    previewReadinessDryRun: jest.fn(async () => {
      previewPendingKeys = { ...pending };
      return { ok: true, beforeReadiness: { stages: {} }, afterReadiness: { stages: {} }, cleared: [], added: [], blockers: [], pendingSave: false };
    }),
    applySection: jest.fn(async () => ({ ok: true })),
  };

  const mounted = mount(root, adapter as any);
  const deliveryForm = doc.forms.find(f => f.dataset?.section === 'deliveryDetails')!;
  expect(deliveryForm).toBeDefined();
  expect(roleNormValue).toBe('OpsLead');
  const previewBtn = [...deliveryForm.elements, ...deliveryForm.children].find(el => el.tagName === 'BUTTON' && el.textContent === 'Preview readiness impact')!;
  const basisInput = doc.names['deliveryDetails.estimateBasis'];
  basisInput.value = 'Revised T&M';
  await deliveryForm.fire('input', basisInput);

  await previewBtn.fire('click');
  expect(previewPendingKeys['deliveryDetails.estimateBasis']).toBe('Revised T&M');
  expect(previewPendingKeys['deliveryDetails.handoffRole']).toBeUndefined();

  setCalls.length = 0;
  await deliveryForm.fire('submit');
  expect(setCalls).toEqual([]);
  expect(adapter.applySection).toHaveBeenCalledWith('deliveryDetails');
  mounted.unmount();
});

test('PR 1B Fix this routes risk_without_disposition to risk-disposition-select and Explain includes technicalEvidenceDigest', async () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const { root, doc } = fragmentFixture();
  const baseDoc = {
    engagementId: 'eng_risk_1',
    context: { title: 'Risk check', customerRef: 'C1', responsibleStaffRole: 'Lead', purpose: 'Sync' },
    scope: {
      requirements: [], outcomes: [], inclusions: [], exclusions: [], options: [], assumptions: [], constraints: [], dependencies: [],
      risks: [{ id: 'risk_1', statement: 'First risk', severity: 'low', status: 'active' }, { id: 'risk_2', statement: 'Second risk', severity: 'high', status: 'active' }],
      unknowns: [],
    },
    discovery: { questions: [], responses: [], contradictions: [], followUps: [], interviewNotes: '' },
    delivery: { deliverables: [], milestones: [], acceptanceCriteria: [], changeRequests: [] },
    technical: { systems: [], transports: [], objects: [], ownership: [], mappings: [], rules: [], securityRequirements: [] },
    history: { baselines: [], acceptances: [] },
    decisions: [], capabilities: [], evidence: [], links: [], attachments: [],
  };
  const explainPayloads: any[] = [];
  const baseAdapter = createTestAdapter({ document: baseDoc });
  const adapter = {
    ...baseAdapter,
    snapshot: () => ({
      ...baseAdapter.snapshot(),
      snapshot: { digest: 'd'.repeat(64), generation: 1 },
      technicalEvidenceDigest: 'e'.repeat(64),
      readiness: {
        stages: {
          scope_acceptance_recorded: {
            status: 'blocked',
            findings: [{
              code: 'risk_without_disposition',
              message: 'Risk lacks disposition',
              nextAction: 'Record disposition',
              records: [{ type: 'risk', id: 'risk_2' }],
            }],
          },
        },
      },
    }),
  };
  const mounted = mount(root, adapter, {
    onExplainFinding: (payload: any) => explainPayloads.push(payload),
  });
  const stageItem = doc.nodes['readiness-list'].children[0];
  const findingRow = stageItem.children[1].children[0];
  const fixBtn = findingRow.children.find((c: any) => c.tagName === 'BUTTON' && c.textContent === 'Fix this');
  const explainBtn = findingRow.children.find((c: any) => c.tagName === 'BUTTON' && c.textContent === 'Ask AI to explain');
  const dispSelect = doc.getElementById('risk-disposition-select');
  let focusedId = '';
  dispSelect.focus = () => { focusedId = 'risk-disposition-select'; };
  await fixBtn.fire('click');
  expect(focusedId).toBe('risk-disposition-select');
  expect(dispSelect.value).toBe('risk_2');
  expect(adapter.snapshot().pending).toEqual({});
  const refreshedRow = doc.nodes['readiness-list'].children[0].children[1].children[0];
  const refreshedExplainBtn = refreshedRow.children.find((c: any) => c.tagName === 'BUTTON' && c.textContent === 'Ask AI to explain');
  await refreshedExplainBtn.fire('click');
  expect(explainPayloads).toEqual([expect.objectContaining({
    sessionSnapshotDigest: 'd'.repeat(64),
    technicalEvidenceDigest: 'e'.repeat(64),
    findingCode: 'risk_without_disposition',
  })]);
  mounted.unmount();
});

test('PR 1B consumerRemove, overrideRemove, and consumerAdd preview readiness on default choices without mutating pending and retain receipt through submit', async () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const { root, doc } = fragmentFixture();
  const baseDoc = {
    engagementId: 'eng_own_1',
    context: { title: 'Ownership sync', customerRef: 'C1', responsibleStaffRole: 'Lead', purpose: 'Sync' },
    scope: { requirements: [], outcomes: [], inclusions: [], exclusions: [], options: [], assumptions: [], constraints: [], dependencies: [], risks: [], unknowns: [] },
    discovery: { questions: [], responses: [], contradictions: [], followUps: [], interviewNotes: '' },
    delivery: { deliverables: [], milestones: [], acceptanceCriteria: [], changeRequests: [] },
    technical: {
      systems: [
        { id: 'sys_1', vendor: 'CRM', status: 'active' },
        { id: 'sys_2', vendor: 'ERP', status: 'active' },
      ],
      objects: [{ id: 'obj_1', systemId: 'sys_1', apiObject: 'Account', status: 'active', keyFields: ['Id'] }],
      ownership: [{
        id: 'own_1',
        objectId: 'obj_1',
        ownerSystemId: 'sys_1',
        consumerSystemIds: ['sys_1', 'sys_2'],
        conflictPolicy: 'source_wins',
        fieldOverrides: [{ field: 'Name', owner: 'sys_2' }],
      }],
      transports: [], mappings: [], rules: [], securityRequirements: [],
    },
    history: { baselines: [], acceptances: [] },
    decisions: [], capabilities: [], evidence: [], links: [], attachments: [],
  };
  const dryRunEdits: any[] = [];
  const committedEdits: any[] = [];
  const fetcher = jest.fn(async (url: string, init?: { body?: string }) => {
    const parsed = init?.body ? JSON.parse(init.body) : undefined;
    if (url.endsWith('/sessions')) {
      return {
        ok: true, status: 200,
        json: async () => ({
          ok: true,
          session: { sessionId: 'b'.repeat(64), revision: 1, dirty: false },
          mutationEpoch: 0,
          snapshot: { digest: 'c'.repeat(64), generation: 0 },
          document: baseDoc,
        }),
      };
    }
    if (url.endsWith('/readiness/dry-run')) {
      dryRunEdits.push(parsed.edit);
      return {
        ok: true, status: 200,
        json: async () => ({
          ok: true, mutationEpoch: 0, snapshot: { digest: 'c'.repeat(64), generation: 0 },
          replacementGeneration: 0, evidenceDigest: 'e'.repeat(64), dryRunDigest: 'f'.repeat(64),
          beforeReadiness: { stages: {} }, afterReadiness: { stages: {} }, cleared: [], added: [], blockers: [],
          pendingSave: false, pendingImport: false,
        }),
      };
    }
    committedEdits.push(parsed);
    return {
      ok: true, status: 200,
      json: async () => ({
        ok: true,
        session: { sessionId: 'b'.repeat(64), revision: 2, dirty: true },
        mutationEpoch: 0,
        snapshot: { digest: 'c'.repeat(64), generation: 0 },
        document: baseDoc,
      }),
    };
  });
  const lifecycle = createLifecycle('launch', fetcher);
  expect((await lifecycle.openExample('northwind')).ok).toBe(true);
  const adapter = ordinary.create({ lifecycle });
  const mounted = mount(root, adapter);

  const previewOf = (section: string) => {
    const form = doc.forms.find(f => f.dataset?.section === section)!;
    const btn = [...form.elements, ...form.children].find(el => el.tagName === 'BUTTON' && el.textContent === 'Preview readiness impact')!;
    return { form, btn };
  };

  // Fresh consumerRemove previews without touching pending, allows switching selection afterward, and retains receipt on submit.
  const removeForm = previewOf('consumerRemove');
  const removeSelect = doc.getElementById('consumer-remove-choice');
  expect(removeSelect.value).toBe('own_1:0');
  await removeForm.btn.fire('click');
  expect(dryRunEdits[0]).toEqual({ op: 'update_record', type: 'ownership', id: 'own_1', patch: { consumerSystemIds: ['sys_2'] } });
  expect(adapter.snapshot().pending).toEqual({});
  removeSelect.value = 'own_1:1';
  await removeForm.btn.fire('click');
  expect(dryRunEdits[1]).toEqual({ op: 'update_record', type: 'ownership', id: 'own_1', patch: { consumerSystemIds: ['sys_1'] } });
  expect(adapter.snapshot().pending).toEqual({});
  await removeForm.form.fire('submit');
  expect(committedEdits[0]).toMatchObject({
    expectedEvidenceDigest: 'e'.repeat(64),
    expectedDryRunDigest: 'f'.repeat(64),
    edit: { op: 'update_record', type: 'ownership', id: 'own_1', patch: { consumerSystemIds: ['sys_1'] } },
  });

  // Fresh overrideRemove and consumerAdd also preview readiness on default choices without polluting pending.
  await previewOf('overrideRemove').btn.fire('click');
  expect(dryRunEdits[2]).toEqual({ op: 'update_record', type: 'ownership', id: 'own_1', patch: { fieldOverrides: [] } });
  expect(adapter.snapshot().pending).toEqual({});
  await previewOf('consumerAdd').btn.fire('click');
  expect(dryRunEdits[3]).toEqual({ op: 'update_record', type: 'ownership', id: 'own_1', patch: { consumerSystemIds: ['sys_1', 'sys_2', 'sys_1'] } });
  expect(adapter.snapshot().pending).toEqual({});

  // Retained consumerRemove pending row with switched selector refuses preview without sending /readiness/dry-run.
  const dryCountBeforeMismatch = dryRunEdits.length;
  lifecycle.setPending('consumerRemove.ownership', 'own_1');
  lifecycle.setPending('consumerRemove.index', '0');
  removeSelect.value = 'own_1:1';
  await removeForm.btn.fire('click');
  expect(dryRunEdits).toHaveLength(dryCountBeforeMismatch);
  const removePreviewBox = removeForm.form.children.find(el => el.className === 'bp-dry-run-preview')!;
  expect(removePreviewBox.hidden).toBe(false);
  expect(removePreviewBox.children[0].textContent).toContain('selected entry is no longer available');

  mounted.unmount();
});

test('PR 1B Fix this routes object_key_missing to object-keys-select and selects referenced object', async () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const { root, doc } = fragmentFixture();
  const baseDoc = {
    engagementId: 'eng_obj_1',
    context: { title: 'Obj sync', customerRef: 'C1', responsibleStaffRole: 'Lead', purpose: 'Sync' },
    scope: { requirements: [], outcomes: [], inclusions: [], exclusions: [], options: [], assumptions: [], constraints: [], dependencies: [], risks: [], unknowns: [] },
    discovery: { questions: [], responses: [], contradictions: [], followUps: [], interviewNotes: '' },
    delivery: { deliverables: [], milestones: [], acceptanceCriteria: [], changeRequests: [] },
    technical: {
      systems: [{ id: 'sys_1', vendor: 'CRM', status: 'active' }],
      objects: [{ id: 'obj_1', systemId: 'sys_1', apiObject: 'Account', status: 'active', keyFields: ['Id'] }, { id: 'obj_2', systemId: 'sys_1', apiObject: 'Order', status: 'active', keyFields: [] }],
      ownership: [], transports: [], mappings: [], rules: [], securityRequirements: [],
    },
    history: { baselines: [], acceptances: [] },
    decisions: [], capabilities: [], evidence: [], links: [], attachments: [],
  };
  const baseAdapter = createTestAdapter({ document: baseDoc });
  const adapter = {
    ...baseAdapter,
    snapshot: () => ({
      ...baseAdapter.snapshot(),
      readiness: {
        stages: {
          technical_handoff_ready: {
            status: 'blocked',
            findings: [{ code: 'object_key_missing', message: 'Key missing', nextAction: 'Add keys', records: [{ type: 'object', id: 'obj_2' }] }],
          },
        },
      },
    }),
  };
  const mounted = mount(root, adapter);
  const keysSelect = doc.getElementById('object-keys-select');
  let focusedId = '';
  keysSelect.focus = () => { focusedId = 'object-keys-select'; };
  const findingRow = doc.nodes['readiness-list'].children[0].children[1].children[0];
  const fixBtn = findingRow.children.find((c: any) => c.tagName === 'BUTTON' && c.textContent === 'Fix this');
  await fixBtn.fire('click');
  expect(focusedId).toBe('object-keys-select');
  expect(keysSelect.value).toBe('obj_2');
  expect(adapter.snapshot().pending).toEqual({});
  mounted.unmount();
});

test('PR 1B editEvidence preview and submit preserve untouched normalized metadata while allowing explicit clear', async () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const { root, doc } = fragmentFixture();
  const baseDoc = {
    engagementId: 'eng_ev_norm',
    context: { title: 'Order sync', customerRef: 'C1', responsibleStaffRole: 'Lead', purpose: 'Sync' },
    scope: { requirements: [], outcomes: [], inclusions: [], exclusions: [], options: [], assumptions: [], constraints: [], dependencies: [], risks: [], unknowns: [] },
    discovery: { questions: [], responses: [], contradictions: [], followUps: [], interviewNotes: '' },
    delivery: { deliverables: [], milestones: [], acceptanceCriteria: [], changeRequests: [] },
    technical: { systems: [], transports: [], objects: [], ownership: [], mappings: [], rules: [], securityRequirements: [] },
    history: { baselines: [], acceptances: [] },
    decisions: [],
    capabilities: [],
    evidence: [{
      id: 'ev_1',
      statement: 'Primary\r\nstatement',
      label: 'reported',
      sourceRef: 'line1\r\nline2',
      observedAt: '2026-01-01',
      environment: 'prod',
      limitations: 'lim1\r\nlim2',
    }],
    links: [],
    attachments: [],
  };
  let sourceNormValue = '';
  let statementNormValue = '';
  let limitationsNormValue = '';
  Object.defineProperty(doc.names['editEvidence.source'], 'value', {
    configurable: true,
    get: () => sourceNormValue,
    set: (v: unknown) => { sourceNormValue = String(v ?? '').replace(/[\r\n]+/g, ''); },
  });
  Object.defineProperty(doc.names['editEvidence.statement'], 'value', {
    configurable: true,
    get: () => statementNormValue,
    set: (v: unknown) => { statementNormValue = String(v ?? '').replace(/\r\n/g, '\n'); },
  });
  Object.defineProperty(doc.names['editEvidence.limitations'], 'value', {
    configurable: true,
    get: () => limitationsNormValue,
    set: (v: unknown) => { limitationsNormValue = String(v ?? '').replace(/\r\n/g, '\n'); },
  });
  const pending: Record<string, string> = {};
  let pendingVersion = 0;
  const setCalls: [string, string][] = [];
  let previewDraftValues: Record<string, string> | undefined;
  const adapter = {
    ...createTestAdapter({ document: baseDoc }),
    snapshot: () => ({
      document: baseDoc,
      readiness: { stages: {} },
      technicalChecks: null, contractValidation: null,
      revision: 1, dirty: false, pending: { ...pending }, pendingVersion,
      busy: false, blocked: null, editUncertain: false, editConflict: false, message: '',
    }),
    subscribe: () => () => {},
    setPending: (k: string, v: string) => { setCalls.push([k, v]); pending[k] = v; pendingVersion++; return true; },
    previewReadinessDryRun: jest.fn(async (_section: string, draftValues?: Record<string, string>) => {
      previewDraftValues = draftValues ? { ...draftValues } : undefined;
      return { ok: true, beforeReadiness: { stages: {} }, afterReadiness: { stages: {} }, cleared: [], added: [], blockers: [], pendingSave: false };
    }),
    applySection: jest.fn(async () => ({ ok: true })),
  };

  const mounted = mount(root, adapter as any);
  expect(sourceNormValue).toBe('line1line2');
  expect(statementNormValue).toBe('Primary\nstatement');
  expect(limitationsNormValue).toBe('lim1\nlim2');

  const editForm = doc.forms.find(f => f.dataset?.section === 'editEvidence')!;
  const previewBtn = [...editForm.elements, ...editForm.children].find(el => el.tagName === 'BUTTON' && el.textContent === 'Preview readiness impact')!;
  const labelSelect = doc.names['editEvidence.label'];
  labelSelect.value = 'inferred';
  await editForm.fire('input', labelSelect);

  await previewBtn.fire('click');
  expect(previewDraftValues).toEqual({
    'editEvidence.id': 'ev_1',
    'editEvidence.label': 'inferred',
  });

  setCalls.length = 0;
  await editForm.fire('submit');
  expect(setCalls).toEqual([]);
  expect(pending['editEvidence.source']).toBeUndefined();
  expect(pending['editEvidence.limitations']).toBeUndefined();
  expect(pending['editEvidence.statement']).toBeUndefined();
  expect(adapter.applySection).toHaveBeenCalledWith('editEvidence');

  // Explicitly clearing source updates pending so submit/lifecycle can clear sourceRef.
  doc.names['editEvidence.source'].value = '';
  await editForm.fire('submit');
  expect(pending['editEvidence.source']).toBe('');
  mounted.unmount();
});

test('PR 1B Fix this switches cleanly across sectionKey selectors without editing, blocks real pending edits, and routes authModel gaps to #system-auth-select', async () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const { root, doc } = fragmentFixture();
  const baseDoc = {
    engagementId: 'eng_nav_seq',
    context: { title: 'Order sync', customerRef: 'C1', responsibleStaffRole: 'Lead', purpose: 'Sync' },
    scope: {
      requirements: [], outcomes: [], inclusions: [], exclusions: [], options: [],
      assumptions: [], constraints: [], dependencies: [], unknowns: [],
      risks: [
        { id: 'risk_1', statement: 'Risk one', status: 'active' },
        { id: 'risk_2', statement: 'Risk two', status: 'active' },
      ],
    },
    discovery: { questions: [], responses: [], contradictions: [], followUps: [], interviewNotes: '' },
    delivery: { deliverables: [], milestones: [], acceptanceCriteria: [], changeRequests: [] },
    technical: {
      systems: [
        { id: 'sys_1', vendor: 'ERP', role: 'erp', authModel: '', status: 'active' },
        { id: 'sys_2', vendor: 'CRM', role: 'commerce', authModel: '', status: 'active' },
      ],
      objects: [
        { id: 'obj_1', systemId: 'sys_1', apiObject: 'Order', status: 'active', keyFields: [] },
        { id: 'obj_2', systemId: 'sys_2', apiObject: 'Customer', status: 'active', keyFields: [] },
      ],
      ownership: [], transports: [], mappings: [], rules: [], securityRequirements: [],
    },
    history: { baselines: [], acceptances: [] },
    decisions: [], capabilities: [], evidence: [], links: [], attachments: [],
  };
  const pending: Record<string, string> = {};
  const readiness = {
    stages: {
      business_review_ready: {
        status: 'blocked',
        findings: [
          { code: 'risk_without_disposition', message: 'Risk 1 missing disposition', nextAction: 'Set disposition', records: [{ type: 'risk', id: 'risk_1' }] },
          { code: 'risk_without_disposition', message: 'Risk 2 missing disposition', nextAction: 'Set disposition', records: [{ type: 'risk', id: 'risk_2' }] },
        ],
      },
      technical_handoff_ready: {
        status: 'blocked',
        findings: [
          { code: 'object_key_missing', message: 'Order key missing', nextAction: 'Add keys', records: [{ type: 'object', id: 'obj_1' }] },
          { code: 'object_key_missing', message: 'Customer key missing', nextAction: 'Add keys', records: [{ type: 'object', id: 'obj_2' }] },
          { code: 'system_incomplete', message: 'Sys 1 auth missing', nextAction: 'Set auth', records: [{ type: 'system', id: 'sys_1' }] },
          { code: 'system_incomplete', message: 'Sys 2 auth missing', nextAction: 'Set auth', records: [{ type: 'system', id: 'sys_2' }] },
        ],
      },
    },
  };
  const baseAdapter = createTestAdapter({ document: baseDoc });
  const adapter = {
    ...baseAdapter,
    snapshot: () => ({ ...baseAdapter.snapshot(), pending: { ...pending }, readiness }),
    setPending: (k: string, v: string) => { pending[k] = v; return true; },
  };
  const statusElement = { textContent: '' };
  const mounted = mount(root, adapter as any, { statusElement });

  const clickFix = async (stageIdx: number, findingIdx: number) => {
    const row = doc.nodes['readiness-list'].children[stageIdx].children[1].children[findingIdx];
    const btn = row.children.find((c: any) => c.tagName === 'BUTTON' && c.textContent === 'Fix this')!;
    await btn.fire('click');
  };

  // Sequential Fix this on risk_without_disposition switches risk_2 -> risk_1 cleanly without dirtying pending, then blocks once edited.
  const riskSelect = doc.getElementById('risk-disposition-select');
  await clickFix(0, 1);
  expect(riskSelect.value).toBe('risk_2');
  expect(pending).toEqual({});
  await clickFix(0, 0);
  expect(riskSelect.value).toBe('risk_1');
  expect(pending).toEqual({});

  // Once a field edit is pending, switching to risk_2 is blocked cleanly.
  pending['riskDisposition.disposition'] = 'accept';
  await clickFix(0, 1);
  expect(statusElement.textContent).toContain('Apply or discard');
  expect(riskSelect.value).toBe('risk_1');

  // Sequential Fix this on object_key_missing switches obj_2 -> obj_1 cleanly without dirtying pending.
  const keysSelect = doc.getElementById('object-keys-select');
  await clickFix(1, 1);
  expect(keysSelect.value).toBe('obj_2');
  expect(pending).not.toHaveProperty('objectKeys.id');
  await clickFix(1, 0);
  expect(keysSelect.value).toBe('obj_1');
  expect(pending).not.toHaveProperty('objectKeys.id');

  // system_incomplete with vendor set and empty authModel routes to #system-auth-select and switches cleanly without dirtying pending.
  const authSelect = doc.getElementById('system-auth-select');
  let focusedId = '';
  authSelect.focus = () => { focusedId = 'system-auth-select'; };
  await clickFix(1, 3);
  expect(focusedId).toBe('system-auth-select');
  expect(authSelect.value).toBe('sys_2');
  expect(pending).not.toHaveProperty('systemAuth.id');
  await clickFix(1, 2);
  expect(authSelect.value).toBe('sys_1');
  expect(pending).not.toHaveProperty('systemAuth.id');

  mounted.unmount();
});

test('PR 1B live ordinary-adapter exposes technicalEvidenceDigest into onExplainFinding payload', async () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const { root, doc } = fragmentFixture();
  const baseDoc = {
    engagementId: 'eng_live_digest',
    context: { title: 'Order sync', customerRef: 'C1', responsibleStaffRole: 'Lead', purpose: 'Sync' },
    scope: { requirements: [], outcomes: [], inclusions: [], exclusions: [], options: [], assumptions: [], constraints: [], dependencies: [], risks: [], unknowns: [] },
    discovery: { questions: [], responses: [], contradictions: [], followUps: [], interviewNotes: '' },
    delivery: { deliverables: [], milestones: [], acceptanceCriteria: [], changeRequests: [] },
    technical: { systems: [], transports: [], objects: [], ownership: [], mappings: [], rules: [], securityRequirements: [] },
    history: { baselines: [], acceptances: [] },
    decisions: [], capabilities: [], evidence: [], links: [], attachments: [],
  };
  const fetcher = jest.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      ok: true,
      session: { sessionId: 'b'.repeat(64), revision: 1, dirty: false },
      mutationEpoch: 0,
      snapshot: { digest: 'd'.repeat(64), generation: 0 },
      technicalEvidenceDigest: 'e'.repeat(64),
      readiness: {
        stages: {
          business_review_ready: {
            status: 'blocked',
            findings: [{ code: 'purpose_missing', message: 'Purpose missing', nextAction: 'Add purpose', records: [] }],
          },
        },
      },
      document: baseDoc,
    }),
  }));
  const lifecycle = createLifecycle('launch', fetcher);
  expect((await lifecycle.openExample('northwind')).ok).toBe(true);
  const adapter = ordinary.create({ lifecycle });
  const explainPayloads: any[] = [];
  const mounted = mount(root, adapter, {
    onExplainFinding: (payload: any) => explainPayloads.push(payload),
  });
  const findingRow = doc.nodes['readiness-list'].children[0].children[1].children[0];
  const explainBtn = findingRow.children.find((c: any) => c.tagName === 'BUTTON' && c.textContent === 'Ask AI to explain')!;
  await explainBtn.fire('click');
  expect(explainPayloads).toEqual([expect.objectContaining({
    sessionSnapshotDigest: 'd'.repeat(64),
    technicalEvidenceDigest: 'e'.repeat(64),
    findingCode: 'purpose_missing',
  })]);
  mounted.unmount();
});

test('PR 1B Fix this switches across vendor-gap systems, selects not_applicable for missing reason, and still focuses #object-system on unresolved system ref', async () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const { root, doc } = fragmentFixture();
  const baseDoc = {
    engagementId: 'eng_nav_gaps',
    context: { title: 'Order sync', customerRef: 'C1', responsibleStaffRole: 'Lead', purpose: 'Sync' },
    scope: { requirements: [], outcomes: [], inclusions: [], exclusions: [], options: [], assumptions: [], constraints: [], dependencies: [], risks: [], unknowns: [] },
    discovery: { questions: [], responses: [], contradictions: [], followUps: [], interviewNotes: '' },
    delivery: {
      deliverables: [
        { id: 'del_1', title: 'Spec', responsibleRole: 'Architect', status: 'active' },
        { id: 'del_2', title: 'Runbook', responsibleRole: '', status: 'active' },
        { id: 'del_3', title: 'Checklist', responsibleRole: '', status: 'active' },
      ],
      milestones: [], acceptanceCriteria: [], changeRequests: [],
    },
    technical: {
      systems: [
        { id: 'sys_1', vendor: '', role: 'erp', authModel: 'oauth', status: 'active' },
        { id: 'sys_2', vendor: '', role: 'commerce', authModel: 'oauth', status: 'active' },
        { id: 'sys_ret', vendor: 'Legacy', role: 'other', authModel: 'none', status: 'retired' },
      ],
      objects: [
        { id: 'obj_missing_sys', systemId: 'sys_missing', apiObject: 'Order', status: 'active', keyFields: ['id'] },
        { id: 'obj_empty_sys', systemId: '', apiObject: 'Invoice', status: 'active', keyFields: ['id'] },
        { id: 'obj_ret_sys', systemId: 'sys_ret', apiObject: 'Payment', status: 'active', keyFields: ['id'] },
      ],
      ownership: [], transports: [],
      mappings: [{ id: 'map_1', sourceObjectId: 'obj_1', targetObjectId: 'obj_2', selectedForDelivery: true, status: 'active', fieldMappings: [], goldenCases: [] }],
      rules: [], securityRequirements: [], notApplicable: [{ section: 'mapping_tests', reason: 'Manual verification' }],
    },
    history: { baselines: [], acceptances: [] },
    decisions: [], capabilities: [], evidence: [], links: [], attachments: [],
  };
  let pending: Record<string, string> = {};
  const readiness = {
    stages: {
      technical_handoff_ready: {
        status: 'blocked',
        findings: [
          { code: 'system_incomplete', message: 'Sys 1 vendor missing', nextAction: 'Set vendor', records: [{ type: 'system', id: 'sys_1' }] },
          { code: 'system_incomplete', message: 'Sys 2 vendor missing', nextAction: 'Set vendor', records: [{ type: 'system', id: 'sys_2' }] },
          { code: 'not_applicable_reason_missing', message: 'Reason missing', nextAction: 'Add reason', records: [] },
          { code: 'object_system_unresolved', message: 'System unresolved', nextAction: 'Pick system', records: [{ type: 'object', id: 'obj_missing_sys' }] },
          { code: 'object_system_unresolved', message: 'System empty', nextAction: 'Pick system', records: [{ type: 'object', id: 'obj_empty_sys' }] },
          { code: 'object_system_unresolved', message: 'System retired', nextAction: 'Pick system', records: [{ type: 'object', id: 'obj_ret_sys' }] },
          { code: 'responsibility_missing', message: 'Deliverable role missing', nextAction: 'Set role', records: [{ type: 'deliverable', id: 'del_2' }] },
          { code: 'no_mapping_selected', message: 'No mapping selected', nextAction: 'Select mapping', records: [] },
          { code: 'mapping_tests_not_applicable_while_selected', message: 'Mapping N/A while selected', nextAction: 'Update selection', records: [{ type: 'mapping', id: 'map_1' }] },
        ],
      },
    },
  };
  const baseAdapter = createTestAdapter({ document: baseDoc });
  const adapter = {
    ...baseAdapter,
    snapshot: () => ({ ...baseAdapter.snapshot(), pending: { ...pending }, readiness }),
    setPending: (k: string, v: string) => { pending[k] = v; return true; },
  };
  const statusElement = { textContent: '' };
  const mounted = mount(root, adapter as any, { statusElement });

  const clickFix = async (findingIdx: number) => {
    const row = doc.nodes['readiness-list'].children[0].children[1].children[findingIdx];
    const btn = row.children.find((c: any) => c.tagName === 'BUTTON' && c.textContent === 'Fix this')!;
    await btn.fire('click');
  };

  // Vendor-gap Fix this switches sys_2 -> sys_1 cleanly without discard, manual change works too, and blocks once edited.
  const sysSelect = doc.getElementById('edit-system-select');
  await clickFix(1);
  expect(sysSelect.value).toBe('sys_2');
  expect(pending['edit.system.id']).toBe('sys_2');
  sysSelect.value = 'sys_1';
  await sysSelect.fire('change');
  expect(pending['edit.system.id']).toBe('sys_1');
  await clickFix(1);
  expect(sysSelect.value).toBe('sys_2');
  pending['edit.system.value'] = 'NetSuite';
  await clickFix(0);
  expect(statusElement.textContent).toContain('Apply or discard');
  expect(sysSelect.value).toBe('sys_2');
  delete pending['edit.system.id'];
  delete pending['edit.system.value'];

  // not_applicable_reason_missing presets UI to integration_design + not_applicable without dirtying pending until typing.
  const reasonEl = doc.names['technicalApplicability.reason'];
  const applicabilityForm = doc.forms.find(f => f.dataset?.section === 'technicalApplicability')!;
  const focused: string[] = [];
  reasonEl.focus = () => { focused.push('reason'); };
  await clickFix(2);
  expect(focused).toContain('reason');
  expect(doc.names['technicalApplicability.section'].value).toBe('integration_design');
  expect(doc.names['technicalApplicability.value'].value).toBe('not_applicable');
  expect(pending).toEqual({});
  reasonEl.value = 'No integration needed';
  await applicabilityForm.fire('input', reasonEl);
  expect(pending['technicalApplicability.section']).toBe('integration_design');
  expect(pending['technicalApplicability.value']).toBe('not_applicable');
  expect(pending['technicalApplicability.reason']).toBe('No integration needed');

  // object_system_unresolved with missing, empty, or retired system focuses #object-system with add-only guidance and does not preselect retired system.
  const objectSysSelect = doc.getElementById('object-system');
  objectSysSelect.focus = () => { focused.push('object-system'); };
  for (const idx of [3, 4, 5]) {
    focused.length = 0;
    statusElement.textContent = '';
    objectSysSelect.value = 'sys_1';
    await clickFix(idx);
    expect(focused).toContain('object-system');
    expect(statusElement.textContent).toContain('add a valid entry below');
    expect(objectSysSelect.value).toBe('sys_1');
  }

  // responsibility_missing on deliverable keeps pending empty on Fix this, then allows manual switching after typing and erasing back to default.
  const delSelect = doc.getElementById('deliverable-role-select');
  const roleInput = doc.names['deliverableRole.responsibleRole'];
  const roleForm = doc.forms.find(f => f.dataset?.section === 'deliverableRole')!;
  await clickFix(6);
  expect(delSelect.value).toBe('del_2');
  expect(pending).not.toHaveProperty('deliverableRole.id');
  roleInput.value = 'Ops';
  await roleForm.fire('input', roleInput);
  expect(pending['deliverableRole.id']).toBe('del_2');
  roleInput.value = '';
  await roleForm.fire('input', roleInput);
  delSelect.value = 'del_3';
  await delSelect.fire('change');
  expect(pending['deliverableRole.id']).toBe('del_3');
  delSelect.value = 'del_1';
  await delSelect.fire('change');
  expect(pending['deliverableRole.id']).toBe('del_1');
  expect(roleInput.value).toBe('Architect');

  // Switching technicalApplicability.section to a saved not_applicable section does not copy previous section's applicable value.
  pending = {};
  const secSelect = doc.names['technicalApplicability.section'];
  const valSelect = doc.names['technicalApplicability.value'];
  secSelect.value = 'integration_design';
  await applicabilityForm.fire('input', secSelect);
  await secSelect.fire('change');
  expect(valSelect.value).toBe('applicable');
  secSelect.value = 'mapping_tests';
  await applicabilityForm.fire('input', secSelect);
  await secSelect.fire('change');
  expect(valSelect.value).toBe('not_applicable');
  expect(reasonEl.value).toBe('Manual verification');

  // no_mapping_selected and mapping_tests_not_applicable_while_selected focus #mapping-delivery-select.
  const mapDeliverySelect = doc.getElementById('mapping-delivery-select');
  mapDeliverySelect.focus = () => { focused.push('mapping-delivery'); };
  await clickFix(7);
  expect(focused).toContain('mapping-delivery');
  focused.length = 0;
  await clickFix(8);
  expect(focused).toContain('mapping-delivery');
  expect(mapDeliverySelect.value).toBe('map_1');

  mounted.unmount();
});

test('PR 1B early Add system submit preserves in-flight dry-run preview box and retains digests for retry', async () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const { root, doc } = fragmentFixture();
  const baseDoc = {
    engagementId: 'eng_early_submit',
    context: { title: 'Order sync', customerRef: 'C1', responsibleStaffRole: 'Lead', purpose: 'Sync' },
    scope: { requirements: [], outcomes: [], inclusions: [], exclusions: [], options: [], assumptions: [], constraints: [], dependencies: [], risks: [], unknowns: [] },
    discovery: { questions: [], responses: [], contradictions: [], followUps: [], interviewNotes: '' },
    delivery: { deliverables: [], milestones: [], acceptanceCriteria: [], changeRequests: [] },
    technical: { systems: [], transports: [], objects: [], ownership: [], mappings: [], rules: [], securityRequirements: [] },
    history: { baselines: [], acceptances: [] },
    decisions: [], capabilities: [], evidence: [], links: [], attachments: [],
  };
  let resolveDryRun!: (v: unknown) => void;
  const sentEdits: any[] = [];
  const fetcher = jest.fn(async (url: string, init?: { body?: string }) => {
    const parsed = init?.body ? JSON.parse(init.body) : undefined;
    if (url.endsWith('/sessions')) {
      return {
        ok: true, status: 200,
        json: async () => ({
          ok: true,
          session: { sessionId: 'e'.repeat(64), revision: 1, dirty: false },
          mutationEpoch: 0,
          evidenceDigest: '7'.repeat(64),
          snapshot: { digest: '8'.repeat(64), generation: 0 },
          document: baseDoc,
        }),
      };
    }
    if (url.endsWith('/readiness/dry-run')) {
      return new Promise(resolve => { resolveDryRun = resolve; });
    }
    sentEdits.push(parsed);
    return {
      ok: true, status: 200,
      json: async () => ({
        ok: true,
        session: { sessionId: 'e'.repeat(64), revision: 2, dirty: true },
        mutationEpoch: 0,
        evidenceDigest: '7'.repeat(64),
        snapshot: { digest: '8'.repeat(64), generation: 0 },
        document: baseDoc,
      }),
    };
  });
  const lifecycle = createLifecycle('launch', fetcher);
  expect((await lifecycle.openExample('northwind')).ok).toBe(true);
  const adapter = ordinary.create({ lifecycle });
  const statusElement = { textContent: '' };
  const mounted = mount(root, adapter, { statusElement });

  const sysForm = doc.forms.find(f => f.dataset?.section === 'system')!;
  const vendorInput = doc.names['system.vendor'];
  const previewBtn = [...sysForm.elements, ...sysForm.children].find(el => el.tagName === 'BUTTON' && el.textContent === 'Preview readiness impact')!;
  const previewBox = sysForm.children.find(el => el.className === 'bp-dry-run-preview')!;

  vendorInput.value = 'ERP';
  await sysForm.fire('input', vendorInput);
  const previewPromise = previewBtn.fire('click');

  // Early submit while dry-run is in flight copies blank defaults without hiding preview or sending edit.
  await sysForm.fire('submit');
  expect(sentEdits).toHaveLength(0);
  expect(statusElement.textContent).toContain('Wait for the readiness preview to finish');

  resolveDryRun({
    ok: true, status: 200,
    json: async () => ({
      ok: true, mutationEpoch: 0, snapshot: { digest: '8'.repeat(64), generation: 0 },
      replacementGeneration: 0, evidenceDigest: '7'.repeat(64), dryRunDigest: '4'.repeat(64),
      beforeReadiness: { stages: { technical_handoff_ready: { status: 'blocked', findings: [{ code: 'systems_missing', message: 'Systems missing' }] } } },
      afterReadiness: { stages: { technical_handoff_ready: { status: 'ready', findings: [] } } },
      cleared: [{ stage: 'technical_handoff_ready', code: 'systems_missing', message: 'Systems missing' }],
      added: [], blockers: [],
    }),
  });
  await previewPromise;
  expect(previewBox.hidden).toBe(false);
  expect(previewBox.children.map((c: any) => c.textContent).join(' ')).toContain('Cleared (1)');

  await sysForm.fire('submit');
  expect(sentEdits).toHaveLength(1);
  expect(sentEdits[0]).toMatchObject({ expectedEvidenceDigest: '7'.repeat(64), expectedDryRunDigest: '4'.repeat(64) });
  mounted.unmount();
});

test('PR 1B Fix this selects second active mapping without blocking save, prepareSave clears preview box, and consumerRemove early submit keeps preview', async () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const { root, doc } = fragmentFixture();
  const baseDoc = {
    engagementId: 'eng_save_confirm_dry',
    context: { title: 'Order sync', customerRef: 'C1', responsibleStaffRole: 'Lead', purpose: 'Sync' },
    scope: { requirements: [], outcomes: [], inclusions: [], exclusions: [], options: [], assumptions: [], constraints: [], dependencies: [], risks: [], unknowns: [] },
    discovery: { questions: [], responses: [], contradictions: [], followUps: [], interviewNotes: '' },
    delivery: { deliverables: [], milestones: [], acceptanceCriteria: [], changeRequests: [] },
    technical: {
      systems: [
        { id: 'sys_1', vendor: 'CRM', status: 'active' },
        { id: 'sys_2', vendor: 'ERP', status: 'active' },
      ],
      objects: [{ id: 'obj_1', systemId: 'sys_1', apiObject: 'Order', status: 'active', keyFields: ['Id'] }],
      ownership: [{
        id: 'own_1',
        objectId: 'obj_1',
        ownerSystemId: 'sys_1',
        consumerSystemIds: ['sys_1', 'sys_2'],
        conflictPolicy: 'source_wins',
        fieldOverrides: [],
      }],
      transports: [],
      mappings: [
        { id: 'map_1', sourceObjectId: 'obj_1', targetObjectId: 'obj_1', selectedForDelivery: true, status: 'active', fieldMappings: [], goldenCases: [] },
        { id: 'map_2', sourceObjectId: 'obj_1', targetObjectId: 'obj_1', selectedForDelivery: true, status: 'active', fieldMappings: [], goldenCases: [] },
      ],
      rules: [], securityRequirements: [],
    },
    history: { baselines: [], acceptances: [] },
    decisions: [], capabilities: [], evidence: [], links: [], attachments: [],
  };
  let resolveDryRun!: (v: unknown) => void;
  let currentEvidenceDigest = '1'.repeat(64);
  const readiness = {
    stages: {
      technical_handoff_ready: {
        status: 'blocked',
        findings: [{ code: 'mapping_tests_not_applicable_while_selected', message: 'Map 2 N/A', nextAction: 'Update', records: [{ type: 'mapping', id: 'map_2' }] }],
      },
    },
  };
  const saveRequests: any[] = [];
  const fetcher = jest.fn(async (url: string, init?: { body?: string }) => {
    const parsed = init?.body ? JSON.parse(init.body) : undefined;
    if (url.endsWith('/sessions')) {
      return {
        ok: true, status: 200,
        json: async () => ({
          ok: true,
          session: { sessionId: 'b'.repeat(64), revision: 1, dirty: false },
          mutationEpoch: 0,
          evidenceDigest: currentEvidenceDigest,
          snapshot: { digest: 'c'.repeat(64), generation: 0 },
          readiness,
          document: baseDoc,
        }),
      };
    }
    if (url.endsWith('/session/save')) {
      saveRequests.push(parsed);
      currentEvidenceDigest = parsed?.confirm ? '3'.repeat(64) : '2'.repeat(64);
      return {
        ok: true, status: 200,
        json: async () => ({
          ok: true,
          session: { sessionId: 'b'.repeat(64), revision: 1, dirty: false },
          mutationEpoch: 0,
          evidenceDigest: currentEvidenceDigest,
          snapshot: { digest: 'c'.repeat(64), generation: 0 },
          readiness,
          ...(parsed?.confirm ? {} : { file: { name: 'eng.json', bytes: '{}', revision: 1, digest: 'd'.repeat(64), saveId: 'e'.repeat(64) } }),
          document: baseDoc,
        }),
      };
    }
    if (url.endsWith('/readiness/dry-run')) {
      return new Promise(resolve => { resolveDryRun = resolve; });
    }
    return {
      ok: true, status: 200,
      json: async () => ({
        ok: true,
        session: { sessionId: 'b'.repeat(64), revision: 2, dirty: true },
        mutationEpoch: 0,
        evidenceDigest: currentEvidenceDigest,
        snapshot: { digest: 'c'.repeat(64), generation: 0 },
        document: baseDoc,
      }),
    };
  });
  const lifecycle = createLifecycle('launch', fetcher);
  expect((await lifecycle.openExample('northwind')).ok).toBe(true);
  const adapter = ordinary.create({ lifecycle });
  const statusElement = { textContent: '' };
  const mounted = mount(root, adapter, { statusElement });

  // Prepare private save -> Fix this on second active mapping leaves pending empty -> confirmStored succeeds!
  expect((await lifecycle.prepareSave()).ok).toBe(true);
  const fixRow = doc.nodes['readiness-list'].children[0].children[1].children[0];
  const fixBtn = fixRow.children.find((c: any) => c.tagName === 'BUTTON' && c.textContent === 'Fix this')!;
  await fixBtn.fire('click');
  expect(doc.getElementById('mapping-delivery-select').value).toBe('map_2');
  expect(adapter.snapshot().pending).toEqual({});
  expect((await lifecycle.confirmStored()).ok).toBe(true);
  expect(saveRequests).toHaveLength(2);

  // Preview on default consumerRemove leaves pending empty, then prepareSave changes evidenceDigest and clears the preview box.
  const removeForm = doc.forms.find(f => f.dataset?.section === 'consumerRemove')!;
  const previewBtn = [...removeForm.elements, ...removeForm.children].find(el => el.tagName === 'BUTTON' && el.textContent === 'Preview readiness impact')!;
  const previewBox = removeForm.children.find(el => el.className === 'bp-dry-run-preview')!;
  const p1 = previewBtn.fire('click');
  resolveDryRun({
    ok: true, status: 200,
    json: async () => ({
      ok: true, mutationEpoch: 0, snapshot: { digest: 'c'.repeat(64), generation: 0 },
      replacementGeneration: 0, evidenceDigest: currentEvidenceDigest, dryRunDigest: '4'.repeat(64),
      beforeReadiness: { stages: {} }, afterReadiness: { stages: {} },
      cleared: [], added: [], blockers: [],
    }),
  });
  await p1;
  expect(previewBox.hidden).toBe(false);
  expect((await lifecycle.prepareSave()).ok).toBe(true);
  expect(previewBox.hidden).toBe(true);
  expect((await lifecycle.confirmStored()).ok).toBe(true);

  // consumerRemove early submit (copies blank consumerRemove.confirm) preserves and renders completed dry-run box.
  const removeDryPromise = previewBtn.fire('click');
  await removeForm.fire('submit');
  expect(statusElement.textContent).toContain('Wait for the readiness preview to finish');
  resolveDryRun({
    ok: true, status: 200,
    json: async () => ({
      ok: true, mutationEpoch: 0, snapshot: { digest: 'c'.repeat(64), generation: 0 },
      replacementGeneration: 0, evidenceDigest: currentEvidenceDigest, dryRunDigest: '5'.repeat(64),
      beforeReadiness: { stages: {} }, afterReadiness: { stages: {} },
      cleared: [], added: [], blockers: [],
    }),
  });
  await removeDryPromise;
  expect(previewBox.hidden).toBe(false);
  mounted.unmount();
});

test('PR 1B Fix this switching objectKeys record clears in-flight dry-run preview so late reply does not render under new record', async () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const { root, doc } = fragmentFixture();
  const baseDoc = {
    engagementId: 'eng_keys_dry_clear',
    context: { title: 'Order sync', customerRef: 'C1', responsibleStaffRole: 'Lead', purpose: 'Sync' },
    scope: { requirements: [], outcomes: [], inclusions: [], exclusions: [], options: [], assumptions: [], constraints: [], dependencies: [], risks: [], unknowns: [] },
    discovery: { questions: [], responses: [], contradictions: [], followUps: [], interviewNotes: '' },
    delivery: { deliverables: [], milestones: [], acceptanceCriteria: [], changeRequests: [] },
    technical: {
      systems: [{ id: 'sys_1', vendor: 'CRM', status: 'active' }],
      objects: [
        { id: 'obj_1', systemId: 'sys_1', apiObject: 'Order', status: 'active', keyFields: ['Id'] },
        { id: 'obj_2', systemId: 'sys_1', apiObject: 'Invoice', status: 'active', keyFields: [] },
      ],
      ownership: [], transports: [], mappings: [], rules: [], securityRequirements: [],
    },
    history: { baselines: [], acceptances: [] },
    decisions: [], capabilities: [], evidence: [], links: [], attachments: [],
  };
  let resolveDryRun!: (v: unknown) => void;
  const readiness = {
    stages: {
      technical_handoff_ready: {
        status: 'blocked',
        findings: [{ code: 'object_key_missing', message: 'Obj 2 key missing', nextAction: 'Add key', records: [{ type: 'object', id: 'obj_2' }] }],
      },
    },
  };
  const fetcher = jest.fn(async (url: string) => {
    if (url.endsWith('/sessions')) {
      return {
        ok: true, status: 200,
        json: async () => ({
          ok: true,
          session: { sessionId: 'b'.repeat(64), revision: 1, dirty: false },
          mutationEpoch: 0,
          evidenceDigest: '1'.repeat(64),
          snapshot: { digest: 'c'.repeat(64), generation: 0 },
          readiness,
          document: baseDoc,
        }),
      };
    }
    if (url.endsWith('/readiness/dry-run')) {
      return new Promise(resolve => { resolveDryRun = resolve; });
    }
    return {
      ok: true, status: 200,
      json: async () => ({
        ok: true,
        session: { sessionId: 'b'.repeat(64), revision: 2, dirty: true },
        mutationEpoch: 0,
        evidenceDigest: '1'.repeat(64),
        snapshot: { digest: 'c'.repeat(64), generation: 0 },
        document: baseDoc,
      }),
    };
  });
  const lifecycle = createLifecycle('launch', fetcher);
  expect((await lifecycle.openExample('northwind')).ok).toBe(true);
  const adapter = ordinary.create({ lifecycle });
  const statusElement = { textContent: '' };
  const mounted = mount(root, adapter, { statusElement });

  const keysForm = doc.forms.find(f => f.dataset?.section === 'objectKeys')!;
  const keysSelect = doc.getElementById('object-keys-select');
  expect(keysSelect.value).toBe('obj_1');
  const previewBtn = [...keysForm.elements, ...keysForm.children].find(el => el.tagName === 'BUTTON' && el.textContent === 'Preview readiness impact')!;
  const previewBox = keysForm.children.find(el => el.className === 'bp-dry-run-preview')!;

  const dryPromise = previewBtn.fire('click');
  const fixRow = doc.nodes['readiness-list'].children[0].children[1].children[0];
  const fixBtn = fixRow.children.find((c: any) => c.tagName === 'BUTTON' && c.textContent === 'Fix this')!;
  await fixBtn.fire('click');
  expect(keysSelect.value).toBe('obj_2');
  expect(previewBox.hidden).toBe(true);

  resolveDryRun({
    ok: true, status: 200,
    json: async () => ({
      ok: true, mutationEpoch: 0, snapshot: { digest: 'c'.repeat(64), generation: 0 },
      replacementGeneration: 0, evidenceDigest: '1'.repeat(64), dryRunDigest: '4'.repeat(64),
      beforeReadiness: { stages: {} }, afterReadiness: { stages: {} },
      cleared: [], added: [], blockers: [],
    }),
  });
  await dryPromise;
  expect(previewBox.hidden).toBe(true);
  expect(previewBox.children).toHaveLength(0);
  mounted.unmount();
});

test('PR 1B keepWorking session renewal clears visible readiness preview box and rejects in-flight preview', async () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const { root, doc } = fragmentFixture();
  const baseDoc = {
    engagementId: 'eng_keep_working_dry',
    context: { title: 'Order sync', customerRef: 'C1', responsibleStaffRole: 'Lead', purpose: 'Sync' },
    scope: { requirements: [], outcomes: [], inclusions: [], exclusions: [], options: [], assumptions: [], constraints: [], dependencies: [], risks: [], unknowns: [] },
    discovery: { questions: [], responses: [], contradictions: [], followUps: [], interviewNotes: '' },
    delivery: { deliverables: [], milestones: [], acceptanceCriteria: [], changeRequests: [] },
    technical: {
      systems: [
        { id: 'sys_1', vendor: 'CRM', status: 'active' },
        { id: 'sys_2', vendor: 'ERP', status: 'active' },
      ],
      objects: [{ id: 'obj_1', systemId: 'sys_1', apiObject: 'Order', status: 'active', keyFields: ['Id'] }],
      ownership: [{
        id: 'own_1',
        objectId: 'obj_1',
        ownerSystemId: 'sys_1',
        consumerSystemIds: ['sys_1', 'sys_2'],
        conflictPolicy: 'source_wins',
        fieldOverrides: [],
      }],
      transports: [], mappings: [], rules: [], securityRequirements: [],
    },
    history: { baselines: [], acceptances: [] },
    decisions: [], capabilities: [], evidence: [], links: [], attachments: [],
  };
  let resolveDryRun!: (v: unknown) => void;
  const fetcher = jest.fn(async (url: string) => {
    if (url.endsWith('/sessions') || url.endsWith('/keep-working')) {
      return {
        ok: true, status: 200,
        json: async () => ({
          ok: true,
          session: { sessionId: 'b'.repeat(64), revision: 1, dirty: false },
          mutationEpoch: 0,
          evidenceDigest: '1'.repeat(64),
          snapshot: { digest: 'c'.repeat(64), generation: 0 },
          readiness: { stages: {} },
          document: baseDoc,
        }),
      };
    }
    if (url.endsWith('/readiness/dry-run')) {
      return new Promise(resolve => { resolveDryRun = resolve; });
    }
    return {
      ok: true, status: 200,
      json: async () => ({
        ok: true,
        session: { sessionId: 'b'.repeat(64), revision: 2, dirty: true },
        mutationEpoch: 0,
        evidenceDigest: '1'.repeat(64),
        snapshot: { digest: 'c'.repeat(64), generation: 0 },
        document: baseDoc,
      }),
    };
  });
  const lifecycle = createLifecycle('launch', fetcher);
  expect((await lifecycle.openExample('northwind')).ok).toBe(true);
  const adapter = ordinary.create({ lifecycle });
  const statusElement = { textContent: '' };
  const mounted = mount(root, adapter, { statusElement });

  const removeForm = doc.forms.find(f => f.dataset?.section === 'consumerRemove')!;
  const previewBtn = [...removeForm.elements, ...removeForm.children].find(el => el.tagName === 'BUTTON' && el.textContent === 'Preview readiness impact')!;
  const previewBox = removeForm.children.find(el => el.className === 'bp-dry-run-preview')!;

  const p1 = previewBtn.fire('click');
  resolveDryRun({
    ok: true, status: 200,
    json: async () => ({
      ok: true, mutationEpoch: 0, snapshot: { digest: 'c'.repeat(64), generation: 0 },
      replacementGeneration: 0, evidenceDigest: '1'.repeat(64), dryRunDigest: '4'.repeat(64),
      beforeReadiness: { stages: {} }, afterReadiness: { stages: {} },
      cleared: [], added: [], blockers: [],
    }),
  });
  await p1;
  expect(previewBox.hidden).toBe(false);

  // Renewing the session clears dryRunChecked in lifecycle and must also clear the displayed preview box.
  expect((await lifecycle.keepWorking()).ok).toBe(true);
  expect(previewBox.hidden).toBe(true);
  expect(previewBox.children).toHaveLength(0);

  // An in-flight preview interrupted by keepWorking() must also be ignored and leave the box hidden.
  const p2 = previewBtn.fire('click');
  expect((await lifecycle.keepWorking()).ok).toBe(true);
  resolveDryRun({
    ok: true, status: 200,
    json: async () => ({
      ok: true, mutationEpoch: 0, snapshot: { digest: 'c'.repeat(64), generation: 0 },
      replacementGeneration: 0, evidenceDigest: '1'.repeat(64), dryRunDigest: '5'.repeat(64),
      beforeReadiness: { stages: {} }, afterReadiness: { stages: {} },
      cleared: [], added: [], blockers: [],
    }),
  });
  await p2;
  expect(previewBox.hidden).toBe(true);
  expect(previewBox.children).toHaveLength(0);
  mounted.unmount();
});

test('PR 1B readiness dry-run delta resolves added finding labels from result.afterDocument when provided', async () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const { root, doc } = fragmentFixture();
  const baseDoc = {
    engagementId: 'eng_dry_after_doc',
    context: { title: 'Order sync', customerRef: 'C1', responsibleStaffRole: 'Lead', purpose: 'Sync' },
    scope: { requirements: [], outcomes: [], inclusions: [], exclusions: [], options: [], assumptions: [], constraints: [], dependencies: [], risks: [], unknowns: [] },
    discovery: { questions: [], responses: [], contradictions: [], followUps: [], interviewNotes: '' },
    delivery: { deliverables: [], milestones: [], acceptanceCriteria: [], changeRequests: [] },
    technical: { systems: [], objects: [], ownership: [], transports: [], mappings: [], rules: [], securityRequirements: [] },
    history: { baselines: [], acceptances: [] },
    decisions: [], capabilities: [], evidence: [], links: [], attachments: [],
  };
  const afterDoc = {
    ...structuredClone(baseDoc),
    technical: {
      ...baseDoc.technical,
      systems: [{ id: 'sys_preview_new', vendor: 'PreviewedNetSuite', authModel: '', status: 'active' }],
    },
  };
  const fetcher = jest.fn(async (url: string) => {
    if (url.endsWith('/readiness/dry-run')) {
      return {
        ok: true, status: 200,
        json: async () => ({
          ok: true,
          mutationEpoch: 0,
          snapshot: { digest: 'c'.repeat(64), generation: 0 },
          replacementGeneration: 0,
          evidenceDigest: '1'.repeat(64),
          dryRunDigest: '4'.repeat(64),
          beforeReadiness: { stages: { technical_handoff_ready: { status: 'blocked', findings: [] } } },
          afterReadiness: {
            stages: {
              technical_handoff_ready: {
                status: 'blocked',
                findings: [{ code: 'system_incomplete', message: 'System incomplete', nextAction: 'Add auth', records: [{ type: 'system', id: 'sys_preview_new' }] }],
              },
            },
          },
          afterDocument: afterDoc,
          cleared: [],
          added: [{ stage: 'technical_handoff_ready', code: 'system_incomplete', message: 'System incomplete' }],
          blockers: [],
        }),
      };
    }
    return {
      ok: true, status: 200,
      json: async () => ({
        ok: true,
        session: { sessionId: 'b'.repeat(64), revision: 1, dirty: false },
        mutationEpoch: 0,
        evidenceDigest: '1'.repeat(64),
        snapshot: { digest: 'c'.repeat(64), generation: 0 },
        readiness: { stages: { technical_handoff_ready: { status: 'blocked', findings: [] } } },
        document: baseDoc,
      }),
    };
  });
  const lifecycle = createLifecycle('launch', fetcher);
  expect((await lifecycle.openExample('northwind')).ok).toBe(true);
  const adapter = ordinary.create({ lifecycle });
  const mounted = mount(root, adapter, { statusElement: { textContent: '' } });

  const sysForm = doc.forms.find(f => f.dataset?.section === 'system')!;
  const vendorInput = sysForm.elements.find(el => el.name === 'system.vendor')!;
  vendorInput.value = 'PreviewedNetSuite';
  await vendorInput.fire('input');
  const previewBtn = [...sysForm.elements, ...sysForm.children].find(el => el.tagName === 'BUTTON' && el.textContent === 'Preview readiness impact')!;
  await previewBtn.fire('click');

  const previewBox = sysForm.children.find(el => el.className === 'bp-dry-run-preview')!;
  expect(previewBox.hidden).toBe(false);
  expect(previewBox.children[0].textContent).toContain('PreviewedNetSuite');
  expect(previewBox.children[0].textContent).not.toContain('sys_preview_new');
  mounted.unmount();
});

test('PR 1C active mapping row shows inline binding prerequisites and Suggest field pairs once both bindings are confirmed', () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const { root, doc } = fragmentFixture();
  let designState = {
    activation: [1, 1],
    snapshot: { digest: 'a'.repeat(64), generation: 0 },
    catalogGeneration: 2,
    bindingsGeneration: 4,
    catalog: null as null | { label: string },
    bindings: null as null | Record<string, { systemKey: string; objectKey: string }>,
    bindingsConfirmed: false,
  };
  const listeners = new Set<(snap: any) => void>();
  const baseDoc = {
    engagementId: 'eng_map_1',
    context: { title: 'Order sync', customerRef: 'C1', responsibleStaffRole: 'Lead', purpose: 'Sync' },
    scope: { requirements: [], outcomes: [], inclusions: [], exclusions: [], options: [], assumptions: [], constraints: [], dependencies: [], risks: [], unknowns: [] },
    discovery: { questions: [], responses: [], contradictions: [], followUps: [], interviewNotes: '' },
    delivery: { deliverables: [], milestones: [], acceptanceCriteria: [], changeRequests: [] },
    technical: {
      systems: [], transports: [], objects: [], ownership: [],
      mappings: [{ id: 'map_active', status: 'active', sourceObjectId: 'obj_src', targetObjectId: 'obj_dst', fieldMappings: [], goldenCases: [] }],
      rules: [], securityRequirements: [],
    },
    history: { baselines: [], acceptances: [] },
    decisions: [], capabilities: [], evidence: [], links: [], attachments: [],
  };
  const baseAdapter = createTestAdapter({ document: baseDoc });
  const adapter = {
    ...baseAdapter,
    snapshot: () => ({ ...baseAdapter.snapshot(), design: designState }),
    subscribe: (l: (s: any) => void) => { listeners.add(l); return () => listeners.delete(l); },
  };
  const suggestCalls: any[] = [];
  const mounted = mount(root, adapter, {
    onSuggestMapping: (payload: any) => suggestCalls.push(payload),
    getMappingAidStatus: () => ({ aiEnabled: true, ready: true }),
  });

  const list = doc.nodes['mapping-design-list'];
  expect(list.children).toHaveLength(1);
  const beforeText = list.children[0].children.map((c: any) => c.textContent).join(' ');
  expect(beforeText).toContain('Missing catalog');
  const beforeBtns = list.children[0].children.filter((c: any) => c.tagName === 'BUTTON');
  expect(beforeBtns).toHaveLength(0);

  designState = {
    ...designState,
    catalog: { label: 'CRM + ERP' },
    bindings: { obj_src: { systemKey: 'crm', objectKey: 'Account' }, obj_dst: { systemKey: 'erp', objectKey: 'Customer' } },
    bindingsConfirmed: true,
    catalogGeneration: 3,
    bindingsGeneration: 5,
  };
  for (const l of listeners) l(adapter.snapshot());

  const suggestBtn = list.children[0].children.find((c: any) => c.tagName === 'BUTTON' && c.textContent === 'Suggest field pairs');
  expect(suggestBtn).toBeDefined();
  suggestBtn.fire('click');
  expect(suggestCalls).toEqual([{ mappingId: 'map_active', catalogGeneration: 3, bindingsGeneration: 5 }]);

  // Cloned catalog/bindings objects during unrelated pending edits must not trigger renderAuthoring() and overwrite input.
  const reqSelect = doc.getElementById('requirement-edit-select');
  baseDoc.scope.requirements.push({ id: 'req_1', statement: 'Original statement', kind: 'business', status: 'active', shareable: false } as any);
  designState = {
    ...designState,
    catalog: { label: 'CRM + ERP' },
    bindings: { obj_src: { systemKey: 'crm', objectKey: 'Account' }, obj_dst: { systemKey: 'erp', objectKey: 'Customer' } },
  };
  for (const l of listeners) l(adapter.snapshot());
  const reqInput = doc.querySelector('[name="requirement.statement"]');
  reqSelect.value = 'req_1';
  reqInput.value = 'Pasted edited statement';
  designState = {
    ...designState,
    catalog: structuredClone(designState.catalog),
    bindings: structuredClone(designState.bindings),
  };
  for (const l of listeners) l({
    ...adapter.snapshot(),
    pending: { 'requirement.statement': 'Pasted edited statement' },
    pendingVersion: 1,
  });
  expect(reqInput.value).toBe('Pasted edited statement');
  suggestBtn.fire('click');
  expect(suggestCalls).toHaveLength(2);

  // When #design-bindings selectors exist and target selector is absent, do not treat saved bindings as confirmed.
  const orphanSelect = doc.createElement('select');
  orphanSelect.dataset.objectId = 'obj_src';
  orphanSelect.value = JSON.stringify(designState.bindings!.obj_src);
  doc.getElementById('design-bindings').append(orphanSelect);
  designState = { ...designState, bindingsConfirmed: true, bindingsGeneration: 6 };
  for (const l of listeners) l(adapter.snapshot());
  const missingSelText = list.children[0].children.map((c: any) => c.textContent).join(' ');
  expect(missingSelText).toContain('Confirm reviewed catalog bindings in Design aids');
  expect(list.children[0].children.filter((c: any) => c.tagName === 'BUTTON')).toHaveLength(0);
  mounted.unmount();
});

test('PR 1C inline mapping prerequisites surface generator/key blockers and suppress Suggest when identifiers are ineligible', () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const { root, doc } = fragmentFixture();
  const baseDoc = {
    engagementId: 'eng_map_aid_status',
    context: { title: 'Order sync', customerRef: 'C1', responsibleStaffRole: 'Lead', purpose: 'Sync' },
    scope: { requirements: [], outcomes: [], inclusions: [], exclusions: [], options: [], assumptions: [], constraints: [], dependencies: [], risks: [], unknowns: [] },
    discovery: { questions: [], responses: [], contradictions: [], followUps: [], interviewNotes: '' },
    delivery: { deliverables: [], milestones: [], acceptanceCriteria: [], changeRequests: [] },
    technical: {
      systems: [], transports: [], objects: [], ownership: [],
      mappings: [{ id: 'map_active', status: 'active', sourceObjectId: 'obj_src', targetObjectId: 'obj_dst', fieldMappings: [], goldenCases: [] }],
      rules: [], securityRequirements: [],
    },
    history: { baselines: [], acceptances: [] },
    decisions: [], capabilities: [], evidence: [], links: [], attachments: [],
  };
  let aidStatus: any = { available: true, eligible: true, generatorReady: false, consentReady: false, reason: 'Enter a generator API key in AI settings' };
  const designState = {
    activation: [1, 1],
    snapshot: { digest: 'a'.repeat(64), generation: 0 },
    catalogGeneration: 2,
    bindingsGeneration: 4,
    catalog: { label: 'CRM + ERP' },
    bindings: { obj_src: { systemKey: 'crm', objectKey: 'Account' }, obj_dst: { systemKey: 'erp', objectKey: 'Customer' } },
    bindingsConfirmed: true,
  };
  const listeners = new Set<(snap: any) => void>();
  const baseAdapter = createTestAdapter({ document: baseDoc });
  const adapter = {
    ...baseAdapter,
    snapshot: () => ({ ...baseAdapter.snapshot(), design: designState }),
    subscribe: (l: (s: any) => void) => { listeners.add(l); return () => listeners.delete(l); },
  };
  const mounted = mount(root, adapter, {
    onSuggestMapping: () => {},
    getMappingAidStatus: () => aidStatus,
  });

  const list = doc.nodes['mapping-design-list'];
  const keyText = list.children[0].children.map((c: any) => c.textContent).join(' ');
  expect(keyText).toContain('Enter a generator API key in AI settings');
  expect(list.children[0].children.some((c: any) => c.tagName === 'BUTTON' && c.textContent === 'Suggest field pairs')).toBe(true);

  aidStatus = { available: true, eligible: false, generatorReady: false, consentReady: false, reason: 'Identifiers outside supported AI format' };
  mounted.render();
  const ineligibleText = list.children[0].children.map((c: any) => c.textContent).join(' ');
  expect(ineligibleText).toContain('Identifiers outside supported AI format');
  expect(list.children[0].children.some((c: any) => c.tagName === 'BUTTON' && c.textContent === 'Suggest field pairs')).toBe(false);
  mounted.unmount();
});

test('Bet 1: buildRowEditPlan targets the exact record ID and formats risk handling prompts while preserving free text', () => {
  const { buildRowEditPlan, formatRiskDispositionDraft } = require('../../../../src/blueprint/workbench/ui/view.js');
  expect(formatRiskDispositionDraft('Mitigate', 'Integration architect', 'Queue retries on timeout')).toBe(
    'Mitigate. Owner: Integration architect. Queue retries on timeout.'
  );

  // Two similar risks: plan for the second targets only risk_2
  const r2 = { id: 'risk_2', statement: 'Vendor outage delays close', disposition: 'Legacy custom note' };
  const riskPlan = buildRowEditPlan('risk', r2, {
    statement: 'Vendor outage delays daily close',
    disposition: 'Mitigate. Owner: Integration architect. Add retry queue.',
  });
  expect(riskPlan.id).toBe('risk_2');
  expect(riskPlan.changes).toHaveLength(2);
  expect(riskPlan.commands).toEqual([
    { section: 'riskDisposition', label: 'risk', fields: { 'riskDisposition.id': 'risk_2', 'riskDisposition.statement': 'Vendor outage delays daily close', 'riskDisposition.disposition': 'Mitigate. Owner: Integration architect. Add retry queue.' } },
  ]);

  // Preserving unchanged free text emits no disposition command when only statement changes
  const stmtOnly = buildRowEditPlan('risk', r2, { statement: 'Updated statement', disposition: 'Legacy custom note' });
  expect(stmtOnly.commands).toEqual([
    { section: 'edit.risk', label: 'risk statement', fields: { 'edit.risk.id': 'risk_2', 'edit.risk.value': 'Updated statement' } },
  ]);

  // Requirement, follow-up, deliverable
  const reqPlan = buildRowEditPlan('requirement', { id: 'req_9', statement: 'Old req' }, { statement: 'New req' });
  expect(reqPlan.commands).toEqual([
    { section: 'requirement', label: 'statement', fields: { 'requirement.id': 'req_9', 'requirement.statement': 'New req' } },
  ]);

  const fuPlan = buildRowEditPlan('follow_up', { id: 'fu_3', text: 'Confirm cutoff', ownerRole: 'Analyst', condition: 'Before freeze' }, { ownerRole: 'Finance lead', condition: 'Before Tuesday' });
  expect(fuPlan.commands).toEqual([
    { section: 'followupEdit', label: 'follow-up', fields: { 'followupEdit.id': 'fu_3', 'followupEdit.ownerRole': 'Finance lead', 'followupEdit.condition': 'Before Tuesday' } },
  ]);

  const delPlan = buildRowEditPlan('deliverable', { id: 'del_4', title: 'Order sync', responsibleRole: 'Analyst' }, { title: 'Paid order sync', responsibleRole: 'Integration architect' });
  expect(delPlan.commands).toEqual([
    { section: 'deliverableRole', label: 'deliverable', fields: { 'deliverableRole.id': 'del_4', 'deliverableRole.title': 'Paid order sync', 'deliverableRole.responsibleRole': 'Integration architect' } },
  ]);
});

test('Bet 2: buildRequirementTraceRows resolves explicit links into readable rows and reports missing links with repair actions without inventing links', () => {
  const { buildRequirementTraceRows } = require('../../../../src/blueprint/workbench/ui/view.js');
  const doc = {
    discovery: {
      responses: [{ id: 'resp_1', text: 'Every paid order must post before 5 pm.', respondentRole: 'Finance lead', sourceRef: 'Kickoff call' }],
    },
    scope: {
      requirements: [
        { id: 'req_1', statement: 'Post every paid order before daily close.', kind: 'integration', status: 'active', shareable: true },
        { id: 'req_2', statement: 'Keep failed orders in a private retry queue.', kind: 'business', status: 'active', shareable: false },
      ],
    },
    delivery: {
      deliverables: [{ id: 'del_1', title: 'Paid order ERP sync', responsibleRole: 'integration_architect', status: 'active' }],
    },
    technical: {
      systems: [{ id: 's1', vendor: 'Storefront' }, { id: 's2', vendor: 'NetSuite' }],
      objects: [{ id: 'o1', systemId: 's1', apiObject: 'Order' }, { id: 'o2', systemId: 's2', apiObject: 'salesorder' }],
      mappings: [{ id: 'map_1', sourceObjectId: 'o1', targetObjectId: 'o2', status: 'active' }],
    },
    evidence: [],
    links: [
      { id: 'lnk_1', kind: 'derived_from', from: { type: 'requirement', id: 'req_1' }, to: { type: 'response', id: 'resp_1' } },
      { id: 'lnk_2', kind: 'satisfied_by', from: { type: 'requirement', id: 'req_1' }, to: { type: 'deliverable', id: 'del_1' } },
      { id: 'lnk_3', kind: 'tested_by', from: { type: 'requirement', id: 'req_1' }, to: { type: 'mapping', id: 'map_1' } },
    ],
  };
  const readiness = {
    stages: {
      scope_review_ready: {
        status: 'blocked',
        findings: [{ code: 'requirement_uncovered', message: 'Requirement has no deliverable/test coverage', records: [{ type: 'requirement', id: 'req_2' }] }],
      },
    },
  };
  const checks = { map_1: { ok: true, goldenPassed: 2, goldenTotal: 2 } };
  const rows = buildRequirementTraceRows(doc, readiness, checks);
  expect(rows).toHaveLength(2);

  // Row 1: all explicit links resolved cleanly without raw IDs
  expect(rows[0].sources[0].label).toContain('Every paid order must post before 5 pm.');
  expect(rows[0].sources[0].label).toContain('Finance lead');
  expect(rows[0].deliverables[0].label).toContain('Paid order ERP sync');
  expect(rows[0].deliverables[0].label).toContain('Integration architect');
  expect(rows[0].tests[0].label).toContain('sales order');
  expect(rows[0].tests[0].label).toContain('passed (2/2 examples)');
  expect(rows[0].missing).toEqual([]);

  // Row 2: zero invented links — reports all three missing links and readiness finding
  expect(rows[1].sources).toEqual([]);
  expect(rows[1].deliverables).toEqual([]);
  expect(rows[1].tests).toEqual([]);
  expect(rows[1].missing).toEqual(['source', 'deliverable', 'test']);
  expect(rows[1].findings).toHaveLength(1);
});

test('R3 Defect 1: buildRowEditPlan reports invalid required fields and command labels for multi-command risk edits', () => {
  const { buildRowEditPlan } = require('../../../../src/blueprint/workbench/ui/view.js');
  const risk = { id: 'risk_2', statement: 'Vendor outage delays close', disposition: 'Old decision' };
  const blankStmt = buildRowEditPlan('risk', risk, { statement: '   ', disposition: 'Mitigate. Owner: Analyst. Retry.' });
  expect(blankStmt.invalidFields).toEqual(['risk statement']);
  expect(blankStmt.commands).toEqual([]);

  const validBoth = buildRowEditPlan('risk', risk, { statement: 'Vendor outage delays daily close', disposition: 'Mitigate. Owner: Analyst. Retry.' });
  expect(validBoth.invalidFields).toEqual([]);
  expect(validBoth.commands.map((c: { label: string }) => c.label)).toEqual(['risk']);
});

test('R3 Defect 1: mounted view exposes pendingRowEdit for text and risk prompt fields and surfaces partial multi-command risk failure', async () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const doc: any = {
    engagementId: 'eng_1',
    revision: { number: 1 },
    context: { title: 'Test', customerRef: 'C1', purpose: 'Sync', responsibleStaffRole: 'analyst', profile: 'business_only' },
    discovery: { questions: [], responses: [], contradictions: [], followUps: [] },
    scope: {
      requirements: [{ id: 'req_1', statement: 'Original requirement', kind: 'business', status: 'active', shareable: false }],
      risks: [{ id: 'risk_1', statement: 'Original risk', severity: 'medium', status: 'active', disposition: '' }],
      outcomes: [], inclusions: [], exclusions: [], options: [], constraints: [], dependencies: [], unknowns: [], assumptions: [],
    },
    delivery: { deliverables: [], milestones: [], acceptanceCriteria: [], commercialInputs: { disposition: 'unknown' } },
    technical: { systems: [], objects: [], transports: [], ownership: [], mappings: [], rules: [], securityRequirements: [], notApplicable: [], architecture: {}, v1: { exceptions: [] } },
    evidence: [], decisions: [], links: [], capabilities: [], attachments: [],
    history: { baselines: [], acceptances: [] },
  };
  let revision = 1;
  const listeners = new Set<(s: any) => void>();
  const makeSnap = () => ({ document: structuredClone(doc), readiness: { stages: {} }, technicalChecks: {}, contractValidation: null, revision, dirty: revision > 1, pending: {}, pendingVersion: 0, busy: false, blocked: null });
  const publish = () => { const s = makeSnap(); listeners.forEach(fn => fn(s)); };
  const calls: Array<{ section: string; fields?: Record<string, string> }> = [];
  const adapter: any = {
    snapshot: makeSnap,
    subscribe: (fn: (s: any) => void) => { listeners.add(fn); return () => listeners.delete(fn); },
    setPending: jest.fn(),
    discardPending: jest.fn(),
    applySection: jest.fn(async (section: string, fields?: Record<string, string>) => {
      calls.push({ section, fields });
      if (section === 'edit.risk') {
        doc.scope.risks[0].statement = fields?.['edit.risk.value'] ?? 'Applied risk';
        revision++;
        publish();
        return { ok: true };
      }
      if (section === 'riskDisposition') {
        return { ok: false, status: 500 };
      }
      return { ok: true };
    }),
  };
  const { root, doc: domDoc } = fragmentFixture();
  const findFirst = (node: any, pred: (n: any) => boolean): any => {
    if (!node) return null;
    if (pred(node)) return node;
    for (const child of node.children ?? []) {
      const found = findFirst(child, pred);
      if (found) return found;
    }
    return null;
  };
  const pendingEvents: any[] = [];
  const mounted = mount(root, adapter, {
    statusElement: domDoc.createElement('p'),
    onPendingRowChange: (info: any) => pendingEvents.push(info),
  });
  expect(typeof mounted.pendingRowEdit).toBe('function');
  expect(mounted.pendingRowEdit()).toBeNull();

  // Open risk row editor and choose only a structured prompt (no disposition text yet)
  const riskList = domDoc.nodes['scope-risk-list'];
  const editBtn = findFirst(riskList, n => n.className?.includes('bp-row-edit-btn'));
  expect(editBtn).toBeTruthy();
  await editBtn.fire('click');
  expect(mounted.pendingRowEdit()).toBeNull();

  const decSel = findFirst(riskList, n => n.dataset?.rowPrompt === 'decision');
  expect(decSel).toBeTruthy();
  decSel.value = 'Mitigate';
  await decSel.fire('change');
  expect(mounted.pendingRowEdit()).toBeTruthy();
  expect(mounted.pendingRowEdit().kind).toBe('risk');
  expect(pendingEvents.at(-1)).toBeTruthy();

  // Now edit BOTH statement and disposition, apply, and fail the atomic riskDisposition command
  const stmtField = findFirst(riskList, n => n.dataset?.rowField === 'statement');
  stmtField.value = 'Updated risk statement';
  await stmtField.fire('input');
  const dispField = findFirst(riskList, n => n.dataset?.rowField === 'disposition');
  dispField.value = 'Mitigate. Owner: Analyst. Queue retries.';
  await dispField.fire('input');
  await findFirst(riskList, n => n.className?.includes('bp-row-clear-prompts')).fire('click');

  const applyBtn = findFirst(riskList, n => n.className?.includes('bp-row-apply'));
  await applyBtn.fire('click');
  await new Promise(resolve => setTimeout(resolve, 0));

  expect(calls.map(c => c.section)).toEqual(['riskDisposition']);
  expect(calls[0].fields).toEqual({
    'riskDisposition.id': 'risk_1',
    'riskDisposition.statement': 'Updated risk statement',
    'riskDisposition.disposition': 'Mitigate. Owner: Analyst. Queue retries.',
  });
  expect(doc.scope.risks[0].statement).toBe('Original risk');
  expect(doc.scope.risks[0].disposition).toBe('');
  expect(mounted.pendingRowEdit()).toBeTruthy();
  const liveMsg = findFirst(riskList, n => n.className?.includes('bp-row-message'))?.textContent ?? '';
  expect(liveMsg).toMatch(/not applied/i);
  expect(adapter.setPending).not.toHaveBeenCalled();
  mounted.unmount();
});

test('R3 Bet 7: explainMappingChecks identifies failing example name, expected/observed result, field to inspect, and states what was actually checked when evidence is missing', () => {
  const view = require('../../../../src/blueprint/workbench/ui/view.js');
  expect(typeof view.explainMappingChecks).toBe('function');
  expect(typeof view.renderMappingDiagnostics).toBe('function');

  const doc = {
    technical: {
      objects: [
        { id: 'obj_src', apiObject: 'Order' },
        { id: 'obj_dst', apiObject: 'SalesOrder' },
      ],
      mappings: [
        {
          id: 'map_00000001',
          status: 'active',
          sourceObjectId: 'obj_src',
          targetObjectId: 'obj_dst',
          fieldMappings: [
            { sourceField: 'order_number', targetField: 'externalId', transformationType: 'direct', isRequired: true },
            { sourceField: 'total_cents', targetField: 'amount', transformationType: 'direct', isRequired: true },
          ],
          goldenCases: [
            { name: 'Paid order', input: { fields: { order_number: 'ORD-1', total_cents: 100 }, metadata: {} }, expected: { fields: { externalId: 'ORD-1', amount: 100 } } },
            { name: 'Discounted order', input: { fields: { order_number: 'ORD-2', total_cents: 80 }, metadata: {} }, expected: { fields: { externalId: 'ORD-2', amount: 85 } } },
          ],
        },
        {
          id: 'map_00000002',
          status: 'active',
          sourceObjectId: 'obj_src',
          targetObjectId: 'obj_dst',
          fieldMappings: [
            { sourceField: 'customer_email', targetField: 'email', transformationType: 'direct', isRequired: true },
          ],
          goldenCases: [],
        },
      ],
    },
  };

  // 1) Failing example with structured expected/observed output
  const explained = view.explainMappingChecks(doc, {
    map_00000001: {
      ok: false,
      goldenPassed: 1,
      goldenTotal: 2,
      issues: ['golden case Discounted order: output mismatch on amount — expected 85, observed 80'],
      coveredDesignDigest: 'a'.repeat(64),
    },
  }, { ok: true, issues: [], reasons: [] });

  expect(explained.mappings).toHaveLength(1);
  const first = explained.mappings[0];
  expect(first.ok).toBe(false);
  expect(first.failures).toHaveLength(1);
  expect(first.failures[0]).toMatchObject({
    exampleName: 'Discounted order',
    exampleIndex: 1,
    fieldName: 'amount',
    fieldIndex: 1,
    expectedText: '85',
    observedText: '80',
  });
  // Unchecked second active mapping reports what was actually checked
  expect(explained.missingEvidence.length).toBeGreaterThanOrEqual(1);
  expect(explained.missingEvidence[0].whatWasChecked).toMatch(/not checked|0 synthetic examples/i);

  // 2) Missing detailed output (e.g. legacy generic issue) states what was actually checked
  const legacy = view.explainMappingChecks(doc, {
    map_00000001: {
      ok: false,
      goldenPassed: 1,
      goldenTotal: 2,
      issues: ['Golden case output mismatch'],
      coveredDesignDigest: 'a'.repeat(64),
    },
  }, null);
  expect(legacy.mappings[0].failures[0].whatWasChecked).toMatch(/2 synthetic examples/i);
  expect(legacy.mappings[0].failures[0].observedText).toMatch(/not captured|not recorded|rerun/i);
});

test('R3 B2-2: mixed risk statement edit with uninserted prompts blocks Apply before dispatching any command, and re-blocks if prompts change after insertion', async () => {
  jest.useRealTimers();
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const calls: any[] = [];
  const doc: any = {
    engagementId: 'eng_b2_2',
    context: { title: 'B2-2', customerRef: 'C1', responsibleStaffRole: 'Lead', purpose: 'P', deliveryProcess: '', currentProcess: '', profile: 'business_only' },
    discovery: { questions: [], responses: [], contradictions: [], followUps: [], interviewNotes: '' },
    scope: { unknowns: [], requirements: [], outcomes: [], inclusions: [], exclusions: [], options: [], assumptions: [], constraints: [], dependencies: [], risks: [{ id: 'risk_1', statement: 'Original risk', severity: 'medium', status: 'active', disposition: '' }] },
    delivery: { deliverables: [], milestones: [], acceptanceCriteria: [], changeRequests: [], commercialInputs: { disposition: 'unknown' } },
    technical: { systems: [], transports: [], objects: [], ownership: [], mappings: [], rules: [], securityRequirements: [], architecture: { summary: '', diagramText: '' }, operatingNotes: '', implementationNotes: '', notApplicable: [], importDispositions: [], v1: { metadata: {}, goals: [], exceptions: [], testPlan: { fixtureSets: [], goldenRecords: [], acceptance: [], tolerances: {} }, adapterRequirements: [], backlog: [], blockers: [], openQuestions: [], exclusions: [], outcomes: [], transformations: [] } },
    history: { baselines: [], acceptances: [] },
    decisions: [], capabilities: [], evidence: [], links: [], attachments: [],
  };
  let revision = 1;
  const listeners = new Set<() => void>();
  const adapter = {
    snapshot: () => ({ session: { sessionId: 's_b2_2', revision, dirty: true }, document: doc, pending: {}, readiness: { stages: {} }, busy: false, blocked: false }),
    subscribe: (fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn); },
    setPending: jest.fn(),
    applySection: jest.fn(async (section: string, fields?: Record<string, string>) => {
      calls.push({ section, fields });
      if (section === 'edit.risk') doc.scope.risks[0].statement = fields?.['edit.risk.value'] ?? doc.scope.risks[0].statement;
      if (section === 'riskDisposition') {
        if (fields && Object.hasOwn(fields, 'riskDisposition.statement')) doc.scope.risks[0].statement = fields['riskDisposition.statement'];
        if (fields && Object.hasOwn(fields, 'riskDisposition.disposition')) doc.scope.risks[0].disposition = fields['riskDisposition.disposition'];
      }
      revision++;
      for (const fn of listeners) (fn as (s: any) => void)(adapter.snapshot());
      return { ok: true };
    }),
  };
  const { root, doc: domDoc } = fragmentFixture();
  const findFirst = (node: any, pred: (n: any) => boolean): any => {
    if (!node) return null;
    if (pred(node)) return node;
    for (const child of node.children ?? []) { const f = findFirst(child, pred); if (f) return f; }
    return null;
  };
  const mounted = mount(root, adapter, { statusElement: domDoc.createElement('p') });
  const riskList = domDoc.nodes['scope-risk-list'];
  await findFirst(riskList, n => n.className?.includes('bp-row-edit-btn')).fire('click');

  // Mixed edit: change statement AND fill risk prompts WITHOUT clicking Use standard wording
  const stmtField = findFirst(riskList, n => n.dataset?.rowField === 'statement');
  stmtField.value = 'Updated statement';
  await stmtField.fire('input');
  const decSel = findFirst(riskList, n => n.dataset?.rowPrompt === 'decision');
  decSel.value = 'Mitigate';
  await decSel.fire('change');
  const ownerSel = findFirst(riskList, n => n.dataset?.rowPrompt === 'owner');
  ownerSel.value = 'Engagement lead';
  await ownerSel.fire('change');
  const ratInput = findFirst(riskList, n => n.dataset?.rowPrompt === 'rationale');
  ratInput.value = 'PENDING_RATIONALE_77';
  await ratInput.fire('input');

  // Click Apply -> MUST block BEFORE dispatching edit.risk so rationale is never discarded!
  await findFirst(riskList, n => n.className?.includes('bp-row-apply')).fire('click');
  await new Promise(r => setTimeout(r, 0));
  expect(calls).toHaveLength(0);
  expect(mounted.pendingRowEdit()).toBeTruthy();

  // Click Use standard wording -> now prompts are inserted, then edit rationale again -> MUST re-block Apply!
  await findFirst(riskList, n => n.className?.includes('bp-row-insert-risk')).fire('click');
  ratInput.value = 'UPDATED_RATIONALE_88';
  await ratInput.fire('input');
  await findFirst(riskList, n => n.className?.includes('bp-row-apply')).fire('click');
  await new Promise(r => setTimeout(r, 0));
  expect(calls).toHaveLength(0);

  // Insert updated wording -> Apply now dispatches BOTH statement and disposition in one atomic update_record!
  await findFirst(riskList, n => n.className?.includes('bp-row-insert-risk')).fire('click');
  await findFirst(riskList, n => n.className?.includes('bp-row-apply')).fire('click');
  await new Promise(r => setTimeout(r, 0));
  expect(calls.map(c => c.section)).toEqual(['riskDisposition']);
  expect(doc.scope.risks[0].statement).toBe('Updated statement');
  expect(doc.scope.risks[0].disposition).toContain('UPDATED_RATIONALE_88');
  mounted.unmount();
});

test('R3 B2-5: retiring a record or completing a follow-up blocks when that same record has a pending inline row edit, focuses the editor, and still allows unrelated records', async () => {
  jest.useRealTimers();
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js');
  const prevConfirm = (globalThis as any).window?.confirm;
  if ((globalThis as any).window) (globalThis as any).window.confirm = () => true;
  const calls: string[] = [];
  const doc: any = {
    engagementId: 'eng_b2_5',
    context: { title: 'B2-5', customerRef: 'C1', responsibleStaffRole: 'Lead', purpose: 'P', deliveryProcess: '', currentProcess: '', profile: 'business_only' },
    discovery: {
      questions: [], responses: [], contradictions: [], interviewNotes: '',
      followUps: [
        { id: 'fu_1', text: 'Check cutoff', ownerRole: 'Finance lead', condition: 'Before UAT', state: 'open' },
        { id: 'fu_2', text: 'Other follow-up', ownerRole: 'Lead', condition: 'Later', state: 'open' },
      ],
    },
    scope: {
      unknowns: [], outcomes: [], inclusions: [], exclusions: [], options: [], assumptions: [], constraints: [], dependencies: [],
      requirements: [
        { id: 'req_1', statement: 'First requirement', kind: 'business', status: 'active', shareable: false, sourceResponseIds: [] },
        { id: 'req_2', statement: 'Second requirement', kind: 'business', status: 'active', shareable: false, sourceResponseIds: [] },
      ],
      risks: [
        { id: 'risk_1', statement: 'First risk', severity: 'medium', status: 'active', disposition: '' },
        { id: 'risk_2', statement: 'Second risk', severity: 'low', status: 'active', disposition: '' },
      ],
    },
    delivery: { deliverables: [], milestones: [], acceptanceCriteria: [], changeRequests: [], commercialInputs: { disposition: 'unknown' } },
    technical: { systems: [], transports: [], objects: [], ownership: [], mappings: [], rules: [], securityRequirements: [], architecture: { summary: '', diagramText: '' }, operatingNotes: '', implementationNotes: '', notApplicable: [], importDispositions: [], v1: { metadata: {}, goals: [], exceptions: [], testPlan: { fixtureSets: [], goldenRecords: [], acceptance: [], tolerances: {} }, adapterRequirements: [], backlog: [], blockers: [], openQuestions: [], exclusions: [], outcomes: [], transformations: [] } },
    history: { baselines: [], acceptances: [] },
    decisions: [], capabilities: [], evidence: [], links: [], attachments: [],
  };
  let revision = 1;
  const listeners = new Set<(s: any) => void>();
  const pending: Record<string, string> = {};
  const adapter = {
    snapshot: () => ({ session: { sessionId: 's_b2_5', revision, dirty: true }, document: doc, pending: { ...pending }, readiness: { stages: {} }, busy: false, blocked: false }),
    subscribe: (fn: (s: any) => void) => { listeners.add(fn); return () => listeners.delete(fn); },
    setPending: jest.fn((k: string, v: string) => { pending[k] = v; }),
    applySection: jest.fn(async (section: string) => {
      calls.push(section);
      if (section === 'retireRequirement') {
        const target = doc.scope.requirements.find((r: any) => r.id === pending['retireRequirement.id']);
        if (target) target.status = 'retired';
      }
      if (section === 'retireScope') {
        const target = doc.scope.risks.find((r: any) => r.id === pending['retireScope.id']);
        if (target) target.status = 'retired';
      }
      if (section === 'completeFollowup') {
        const target = doc.discovery.followUps.find((f: any) => f.id === pending['completeFollowup.id']);
        if (target) target.state = 'done';
      }
      revision++;
      for (const fn of listeners) fn(adapter.snapshot());
      return { ok: true };
    }),
  };
  const { root, doc: domDoc } = fragmentFixture();
  const findFirst = (node: any, pred: (n: any) => boolean): any => {
    if (!node) return null;
    if (pred(node)) return node;
    for (const child of node.children ?? []) { const f = findFirst(child, pred); if (f) return f; }
    return null;
  };
  const statusEl = domDoc.createElement('p');
  const mounted = mount(root, adapter, { statusElement: statusEl });
  try {
    // 1. Pending inline edit on req_1 blocks retiring req_1 and focuses the editor, while retiring unrelated req_2 succeeds
    const reqList = domDoc.nodes['requirements-list'];
    await findFirst(reqList, n => n.className?.includes('bp-row-edit-btn')).fire('click');
    const reqField = findFirst(reqList, n => n.dataset?.rowField === 'statement');
    reqField.value = 'Edited requirement text';
    await reqField.fire('input');
    let focused = false;
    reqField.focus = () => { focused = true; };

    const retireReqForm = findFirst(root, n => n.dataset?.section === 'retireRequirement');
    const retireReqSel = domDoc.nodes['retire-requirement-select'];
    retireReqSel.value = 'req_1';
    await retireReqForm.fire('submit');
    await new Promise(r => setTimeout(r, 0));
    expect(calls).toHaveLength(0);
    expect(doc.scope.requirements[0].status).toBe('active');
    expect(focused).toBe(true);
    expect(mounted.pendingRowEdit()?.label).toMatch(/requirement/i);
    expect(findFirst(reqList, n => n.className?.includes('bp-row-apply'))).toBeTruthy();

    // Unrelated req_2 CAN still be retired
    retireReqSel.value = 'req_2';
    await retireReqForm.fire('submit');
    await new Promise(r => setTimeout(r, 0));
    expect(calls).toEqual(['retireRequirement']);
    expect(doc.scope.requirements[1].status).toBe('retired');
    // Cancel req_1 edit before moving on
    await findFirst(reqList, n => n.className?.includes('bp-row-cancel')).fire('click');

    // 2. Pending inline edit on risk_1 blocks retireScope targeting risk_1, while unrelated risk_2 succeeds
    const riskList = domDoc.nodes['scope-risk-list'];
    await findFirst(riskList, n => n.className?.includes('bp-row-edit-btn')).fire('click');
    const riskField = findFirst(riskList, n => n.dataset?.rowField === 'statement');
    riskField.value = 'Edited risk text';
    await riskField.fire('input');
    const retireScopeForm = findFirst(root, n => n.dataset?.section === 'retireScope');
    const retireScopeSel = domDoc.nodes['retire-scope-select'];
    const risk1Opt = (retireScopeSel.children ?? []).find((o: any) => o.dataset?.id === 'risk_1');
    retireScopeSel.value = risk1Opt.value;
    await retireScopeForm.fire('submit');
    await new Promise(r => setTimeout(r, 0));
    expect(calls).toEqual(['retireRequirement']);
    expect(doc.scope.risks[0].status).toBe('active');
    const risk2Opt = (retireScopeSel.children ?? []).find((o: any) => o.dataset?.id === 'risk_2');
    retireScopeSel.value = risk2Opt.value;
    await retireScopeForm.fire('submit');
    await new Promise(r => setTimeout(r, 0));
    expect(calls).toEqual(['retireRequirement', 'retireScope']);
    await findFirst(riskList, n => n.className?.includes('bp-row-cancel')).fire('click');

    // 3. Pending inline edit on fu_1 blocks completeFollowup targeting fu_1, while unrelated fu_2 succeeds
    const fuList = domDoc.nodes['followup-list'];
    await findFirst(fuList, n => n.className?.includes('bp-row-edit-btn')).fire('click');
    const fuField = findFirst(fuList, n => n.dataset?.rowField === 'condition');
    fuField.value = 'Updated condition';
    await fuField.fire('input');
    const completeFuForm = findFirst(root, n => n.dataset?.section === 'completeFollowup');
    completeFuForm.elements.namedItem('completeFollowup.id').value = 'fu_1';
    await completeFuForm.fire('submit');
    await new Promise(r => setTimeout(r, 0));
    expect(calls).toEqual(['retireRequirement', 'retireScope']);
    expect(doc.discovery.followUps[0].state).toBe('open');
    completeFuForm.elements.namedItem('completeFollowup.id').value = 'fu_2';
    await completeFuForm.fire('submit');
    await new Promise(r => setTimeout(r, 0));
    expect(calls).toEqual(['retireRequirement', 'retireScope', 'completeFollowup']);
  } finally {
    if ((globalThis as any).window) (globalThis as any).window.confirm = prevConfirm;
    mounted.unmount();
  }
});

describe('P2-4: inline row editor locks controls during deferred Apply in Workbench and Practice', () => {
  interface TestNode {
    className?: string;
    dataset?: Record<string, string>;
    value?: string;
    disabled?: boolean;
    textContent?: string;
    children?: TestNode[];
    fire: (event: string) => Promise<void> | void;
  }

  function findNode(node: TestNode | undefined | null, pred: (n: TestNode) => boolean): TestNode | null {
    if (!node) return null;
    if (pred(node)) return node;
    for (const child of node.children ?? []) {
      const hit = findNode(child, pred);
      if (hit) return hit;
    }
    return null;
  }

  function minimalDoc(statement: string, revision = 1) {
    return {
      engagementId: 'eng_p2_4',
      revision: { number: revision },
      context: { title: 'Synthetic', customerRef: 'synthetic', profile: 'business_only', responsibleStaffRole: 'staff', purpose: '' },
      discovery: { interviewNotes: '', questions: [], responses: [], followUps: [], contradictions: [] },
      scope: {
        unknowns: [], outcomes: [], inclusions: [], exclusions: [], options: [], assumptions: [], constraints: [], dependencies: [], risks: [],
        requirements: [{ id: 'req_1', statement, kind: 'business', status: 'active', shareable: false, sourceResponseIds: [] }],
      },
      delivery: { deliverables: [], milestones: [], acceptanceCriteria: [], changeRequests: [], commercialInputs: { disposition: 'unknown' } },
      technical: { systems: [], transports: [], objects: [], ownership: [], mappings: [], rules: [], securityRequirements: [], architecture: { summary: '', diagramText: '' }, operatingNotes: '', implementationNotes: '', notApplicable: [], importDispositions: [] },
      history: { baselines: [], acceptances: [] },
      decisions: [], capabilities: [], evidence: [], links: [], attachments: [],
    };
  }

  test('Workbench ordinary adapter disables inline editor controls for the full deferred Apply request', async () => {
    const { mount } = require('../../../../src/blueprint/workbench/ui/view.js') as {
      mount: (root: unknown, adapter: unknown, opts: { statusElement: unknown }) => { unmount: () => void; pendingRowEdit: () => unknown };
    };
    const { createLifecycle } = require('../../../../src/blueprint/workbench/ui/lifecycle.js') as {
      createLifecycle: (token: string, fetcher: (url: string, init?: { body?: string }) => Promise<unknown>) => {
        activate: (payload: unknown) => boolean;
      };
    };
    const { create: createOrdinaryAdapter } = require('../../../../src/blueprint/workbench/ui/ordinary-adapter.js') as {
      create: (opts: { lifecycle: unknown }) => { dispose: () => void };
    };

    const sessionId = 'a'.repeat(64);
    let doc = minimalDoc('Initial requirement', 1);
    let resolveEdit: ((res: unknown) => void) | null = null;
    const fetcher = jest.fn((_url: string, init?: { body?: string }) => new Promise(resolve => {
      const parsed = init?.body ? (JSON.parse(init.body) as { edit?: { patch?: { statement?: string } } }) : {};
      resolveEdit = (ok: unknown) => {
        if (ok === true) {
          doc = minimalDoc(parsed.edit?.patch?.statement ?? doc.scope.requirements[0].statement, doc.revision.number + 1);
          resolve({
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              session: { sessionId, revision: doc.revision.number, dirty: true },
              mutationEpoch: 0,
              snapshot: { digest: 'c'.repeat(64), generation: 0 },
              document: structuredClone(doc),
              readiness: { stages: {} },
            }),
          });
        } else {
          resolve({ ok: false, status: 422, json: async () => ({ ok: false, error: 'invalid_edit' }) });
        }
      };
    }));

    const life = createLifecycle('synthetic-launch-token-p24', fetcher);
    life.activate({
      session: { sessionId, revision: 1, dirty: false },
      mutationEpoch: 0,
      snapshot: { digest: 'b'.repeat(64), generation: 0 },
      document: structuredClone(doc),
      readiness: { stages: {} },
    });
    const adapter = createOrdinaryAdapter({ lifecycle: life });
    const { root, doc: domDoc } = fragmentFixture();
    const mounted = mount(root, adapter, { statusElement: domDoc.createElement('p') });
    try {
      const reqList = domDoc.nodes['requirements-list'] as TestNode;
      await findNode(reqList, n => Boolean(n.className?.includes('bp-row-edit-btn')))?.fire('click');
      const field = findNode(reqList, n => n.dataset?.rowField === 'statement');
      const applyBtn = findNode(reqList, n => Boolean(n.className?.includes('bp-row-apply')));
      const cancelBtn = findNode(reqList, n => Boolean(n.className?.includes('bp-row-cancel')));
      expect(field && applyBtn && cancelBtn).toBeTruthy();

      field!.value = 'Submitted A';
      await field!.fire('input');

      const clickDone = applyBtn!.fire('click');
      // Request is still deferred: editor controls must be disabled and ignore edits/cancel.
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(field!.disabled).toBe(true);
      expect(applyBtn!.disabled).toBe(true);
      expect(cancelBtn!.disabled).toBe(true);
      field!.value = 'Typed during flight B';
      await field!.fire('input');
      await cancelBtn!.fire('click');
      expect(mounted.pendingRowEdit()).toBeTruthy();

      resolveEdit?.(false);
      await clickDone;
      // On rejection, editor stays open and controls are re-enabled with the submitted draft intact.
      const reopenedField = findNode(reqList, n => n.dataset?.rowField === 'statement');
      const reopenedApply = findNode(reqList, n => Boolean(n.className?.includes('bp-row-apply')));
      const reopenedCancel = findNode(reqList, n => Boolean(n.className?.includes('bp-row-cancel')));
      expect(reopenedField?.value).toBe('Submitted A');
      expect(reopenedField?.disabled).toBe(false);
      expect(reopenedApply?.disabled).toBe(false);
      expect(reopenedCancel?.disabled).toBe(false);

      // Now retry and resolve successfully.
      const secondClick = reopenedApply!.fire('click');
      expect(reopenedField?.disabled).toBe(true);
      resolveEdit?.(true);
      await secondClick;
      expect(mounted.pendingRowEdit()).toBeNull();
      expect(doc.scope.requirements[0].statement).toBe('Submitted A');
    } finally {
      mounted.unmount();
    }
  });

  test('Practice adapter disables inline editor controls for the full deferred Apply request', async () => {
    const { mount } = require('../../../../src/blueprint/workbench/ui/view.js') as {
      mount: (root: unknown, adapter: unknown, opts: { statusElement: unknown }) => { unmount: () => void; pendingRowEdit: () => unknown };
    };
    const { create: createPracticeAdapter } = require('../../../../src/blueprint/practice/ui/practice-adapter.js') as {
      create: (opts: { token: string; sessionId: string; initial: unknown; transport: (path: string, init: { body?: string }) => Promise<unknown> }) => { dispose: () => void };
    };

    const sessionId = '2'.repeat(64);
    let doc = minimalDoc('Initial practice requirement', 1);
    let epoch = 0;
    let resolveEdit: (() => void) | null = null;
    const transport = jest.fn((_path: string, init: { body?: string }) => new Promise(resolve => {
      const parsed = init.body ? (JSON.parse(init.body) as { edit?: { patch?: { statement?: string } } }) : {};
      resolveEdit = () => {
        epoch++;
        doc = minimalDoc(parsed.edit?.patch?.statement ?? doc.scope.requirements[0].statement, doc.revision.number + 1);
        resolve({
          ok: true,
          status: 200,
          body: {
            ok: true,
            session: { sessionId, scenarioId: 'order-to-cash-discovery', path: 'discovery', revision: doc.revision.number, epoch, dirty: true },
            document: structuredClone(doc),
            readiness: { stages: {} },
          },
        });
      };
    }));

    const adapter = createPracticeAdapter({
      token: 'practice-tok',
      sessionId,
      initial: {
        session: { sessionId, scenarioId: 'order-to-cash-discovery', path: 'discovery', revision: 1, epoch: 0, dirty: false },
        lesson: { path: 'discovery', visible: { commands: ['edit'] } },
        document: structuredClone(doc),
        readiness: { stages: {} },
      },
      transport,
    });

    const { root, doc: domDoc } = fragmentFixture();
    const mounted = mount(root, adapter, { statusElement: domDoc.createElement('p') });
    try {
      const reqList = domDoc.nodes['requirements-list'] as TestNode;
      await findNode(reqList, n => Boolean(n.className?.includes('bp-row-edit-btn')))?.fire('click');
      const field = findNode(reqList, n => n.dataset?.rowField === 'statement');
      const applyBtn = findNode(reqList, n => Boolean(n.className?.includes('bp-row-apply')));
      const cancelBtn = findNode(reqList, n => Boolean(n.className?.includes('bp-row-cancel')));
      expect(field && applyBtn && cancelBtn).toBeTruthy();

      field!.value = 'Practice A';
      await field!.fire('input');

      const clickDone = applyBtn!.fire('click');
      expect(transport).toHaveBeenCalledTimes(1);
      expect(field!.disabled).toBe(true);
      expect(applyBtn!.disabled).toBe(true);
      expect(cancelBtn!.disabled).toBe(true);
      field!.value = 'Practice B during flight';
      await field!.fire('input');

      resolveEdit?.();
      await clickDone;
      expect(mounted.pendingRowEdit()).toBeNull();
      expect(doc.scope.requirements[0].statement).toBe('Practice A');
    } finally {
      mounted.unmount();
      adapter.dispose();
    }
  });
});

test('P2-5: Undo restores both fields of a two-field inline edit for risk and deliverable against the real Workbench API', async () => {
  const { createWorkbenchApi } = require('../../../../src/blueprint/workbench/api') as typeof import('../../../../src/blueprint/workbench/api');
  const { SessionStore } = require('../../../../src/blueprint/workbench/sessions') as typeof import('../../../../src/blueprint/workbench/sessions');
  const { defaultAuthoringDeps } = require('../../../../src/blueprint/engagement/authoring') as typeof import('../../../../src/blueprint/engagement/authoring');
  const { createLifecycle } = require('../../../../src/blueprint/workbench/ui/lifecycle.js') as {
    createLifecycle: (
      token: string,
      fetcher: (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{
        ok: boolean;
        status: number;
        json: () => Promise<unknown>;
      }>,
    ) => {
      create: (payload: Record<string, string>) => Promise<{ ok: boolean }>;
      applySection: (section: string, fields?: Record<string, string>) => Promise<{ ok: boolean }>;
      undoLastEdit: () => Promise<{ ok: boolean }>;
      state: () => {
        session: { revision: number };
        document: {
          scope: { risks: Array<Record<string, unknown>> };
          delivery: { deliverables: Array<Record<string, unknown>> };
        };
        lastUndo: unknown;
      };
    };
  };
  const { create: createOrdinaryAdapter } = require('../../../../src/blueprint/workbench/ui/ordinary-adapter.js') as {
    create: (opts: { lifecycle: unknown }) => { dispose: () => void };
  };
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js') as {
    mount: (root: unknown, adapter: unknown, opts: { statusElement: unknown }) => { unmount: () => void };
  };

  interface NodeDouble {
    className?: string;
    dataset?: Record<string, string>;
    value?: string;
    children?: NodeDouble[];
    fire: (event: string) => Promise<void> | void;
  }
  const findNode = (node: NodeDouble | undefined | null, pred: (n: NodeDouble) => boolean): NodeDouble | null => {
    if (!node) return null;
    if (pred(node)) return node;
    for (const child of node.children ?? []) {
      const hit = findNode(child, pred);
      if (hit) return hit;
    }
    return null;
  };

  const store = new SessionStore();
  const api = createWorkbenchApi({
    store,
    runner: { run: async () => ({}), terminateFor: () => undefined },
    authoring: defaultAuthoringDeps,
    now: () => '2026-12-18T12:00:00.000Z',
  });
  const fetcher = async (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => {
    const epochHeader = init?.headers?.['X-Workbench-Epoch'];
    const res = await api.handle({
      method: (init?.method ?? 'GET') as 'GET' | 'POST',
      path: url,
      sessionId: init?.headers?.['X-Workbench-Session'],
      mutationEpoch: epochHeader !== undefined ? Number(epochHeader) : undefined,
      body: init?.body ? (JSON.parse(init.body) as unknown) : undefined,
    });
    return {
      ok: res.status >= 200 && res.status < 300,
      status: res.status,
      json: async () => res.body,
    };
  };

  const life = createLifecycle('synthetic-launch-token-p25', fetcher);
  expect((await life.create({
    title: 'Northwind Synthetic',
    customerRef: 'northwind-synthetic',
    profile: 'business_only',
    responsibleStaffRole: 'staff',
  })).ok).toBe(true);
  expect((await life.applySection('risk', {
    'risk.statement': 'Original synthetic risk statement',
    'risk.severity': 'medium',
  })).ok).toBe(true);
  expect((await life.applySection('deliverable', {
    'deliverable.title': 'Original synthetic deliverable',
    'deliverable.role': 'Integration engineer',
  })).ok).toBe(true);
  const adapter = createOrdinaryAdapter({ lifecycle: life });
  const { root, doc: domDoc } = fragmentFixture();
  const mounted = mount(root, adapter, { statusElement: domDoc.createElement('p') });
  try {
    // 1) Risk: edit statement + handling decision together, then Undo -> restores the exact original risk record
    const originalRisk = structuredClone(life.state().document.scope.risks[0]);
    const revBeforeRisk = life.state().session.revision;
    const riskList = domDoc.nodes['scope-risk-list'] as NodeDouble;
    await findNode(riskList, n => Boolean(n.className?.includes('bp-row-edit-btn')))?.fire('click');
    const riskStmt = findNode(riskList, n => n.dataset?.rowField === 'statement');
    const riskDisp = findNode(riskList, n => n.dataset?.rowField === 'disposition');
    expect(riskStmt && riskDisp).toBeTruthy();
    riskStmt!.value = 'Updated synthetic risk statement';
    await riskStmt!.fire('input');
    riskDisp!.value = 'Mitigate. Owner: Integration architect. Retry failed calls.';
    await riskDisp!.fire('input');
    await findNode(riskList, n => Boolean(n.className?.includes('bp-row-apply')))?.fire('click');

    expect(life.state().document.scope.risks[0].statement).toBe('Updated synthetic risk statement');
    expect(life.state().document.scope.risks[0].disposition).toBe('Mitigate. Owner: Integration architect. Retry failed calls.');

    expect((await life.undoLastEdit()).ok).toBe(true);
    expect(life.state().document.scope.risks[0]).toEqual(originalRisk);
    expect(life.state().session.revision).toBe(revBeforeRisk + 2);

    // 2) Deliverable: edit title + responsibleRole together, then Undo -> restores the exact original deliverable record
    const originalDeliverable = structuredClone(life.state().document.delivery.deliverables[0]);
    const revBeforeDel = life.state().session.revision;
    const delList = domDoc.nodes['deliverables-list'] as NodeDouble;
    await findNode(delList, n => Boolean(n.className?.includes('bp-row-edit-btn')))?.fire('click');
    const delTitle = findNode(delList, n => n.dataset?.rowField === 'title');
    const delRole = findNode(delList, n => n.dataset?.rowField === 'responsibleRole');
    expect(delTitle && delRole).toBeTruthy();
    delTitle!.value = 'Updated synthetic deliverable title';
    await delTitle!.fire('input');
    delRole!.value = 'Finance lead';
    await delRole!.fire('input');
    await findNode(delList, n => Boolean(n.className?.includes('bp-row-apply')))?.fire('click');

    expect(life.state().session.revision).toBe(revBeforeDel + 1);
    expect(life.state().document.delivery.deliverables[0].title).toBe('Updated synthetic deliverable title');
    expect(life.state().document.delivery.deliverables[0].responsibleRole).toBe('Finance lead');

    expect((await life.undoLastEdit()).ok).toBe(true);
    expect(life.state().document.delivery.deliverables[0]).toEqual(originalDeliverable);
  } finally {
    mounted.unmount();
    adapter.dispose();
  }
});

test('P2-6: cancelled and rejected retirement preserve an open unchanged inline editor for requirements and risks', async () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js') as {
    mount: (root: unknown, adapter: unknown, opts: { statusElement: unknown }) => {
      unmount: () => void;
      pendingRowEdit: () => { kind: string; id: string } | null;
    };
  };
  interface NodeDouble {
    className?: string;
    dataset?: Record<string, string>;
    value?: string;
    children?: NodeDouble[];
    fire: (event: string) => Promise<void> | void;
  }
  const findNode = (node: NodeDouble | undefined | null, pred: (n: NodeDouble) => boolean): NodeDouble | null => {
    if (!node) return null;
    if (pred(node)) return node;
    for (const child of node.children ?? []) {
      const hit = findNode(child, pred);
      if (hit) return hit;
    }
    return null;
  };

  const doc = {
    engagementId: 'eng_p2_6',
    revision: { number: 1 },
    context: { title: 'Synthetic', customerRef: 'synthetic', profile: 'business_only', responsibleStaffRole: 'staff', purpose: '' },
    discovery: { interviewNotes: '', questions: [], responses: [], followUps: [], contradictions: [] },
    scope: {
      unknowns: [], outcomes: [], inclusions: [], exclusions: [], options: [], assumptions: [], constraints: [], dependencies: [],
      requirements: [{ id: 'req_1', statement: 'Original requirement', kind: 'business', status: 'active', shareable: false, sourceResponseIds: [] }],
      risks: [{ id: 'risk_1', statement: 'Original risk', severity: 'medium', status: 'active', disposition: '' }],
    },
    delivery: { deliverables: [], milestones: [], acceptanceCriteria: [], changeRequests: [], commercialInputs: { disposition: 'unknown' } },
    technical: { systems: [], transports: [], objects: [], ownership: [], mappings: [], rules: [], securityRequirements: [], architecture: { summary: '', diagramText: '' }, operatingNotes: '', implementationNotes: '', notApplicable: [], importDispositions: [] },
    history: { baselines: [], acceptances: [] },
    decisions: [], capabilities: [], evidence: [], links: [], attachments: [],
  };
  let revision = 1;
  let allowRetire = false;
  const listeners = new Set<(snap: unknown) => void>();
  const pending: Record<string, string> = {};
  const adapter = {
    snapshot: () => ({ session: { sessionId: 's_p2_6', revision, dirty: true }, document: doc, pending: { ...pending }, readiness: { stages: {} }, busy: false, blocked: false }),
    subscribe: (fn: (snap: unknown) => void) => { listeners.add(fn); return () => listeners.delete(fn); },
    setPending: jest.fn((k: string, v: string) => { pending[k] = v; }),
    applySection: jest.fn(async (section: string) => {
      if (!allowRetire) return { ok: false, status: 422 };
      if (section === 'retireRequirement') doc.scope.requirements[0].status = 'retired';
      if (section === 'retireScope') doc.scope.risks[0].status = 'retired';
      revision++;
      for (const fn of listeners) fn(adapter.snapshot());
      return { ok: true };
    }),
  };

  const { root, doc: domDoc } = fragmentFixture();
  let confirmResult = false;
  const confirmSpy = jest.fn(() => confirmResult);
  domDoc.defaultView.confirm = confirmSpy;

  const mounted = mount(root, adapter, { statusElement: domDoc.createElement('p') });
  try {
    // 1. Requirement: cancelled retirement must keep unchanged editor working without calling applySection
    const reqList = domDoc.nodes['requirements-list'] as NodeDouble;
    await findNode(reqList, n => Boolean(n.className?.includes('bp-row-edit-btn')))?.fire('click');
    const reqField = findNode(reqList, n => n.dataset?.rowField === 'statement');
    expect(reqField).toBeTruthy();

    const retireReqForm = findNode(root as NodeDouble, n => n.dataset?.section === 'retireRequirement');
    (domDoc.nodes['retire-requirement-select'] as NodeDouble).value = 'req_1';
    confirmResult = false;
    await retireReqForm?.fire('submit');
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(adapter.applySection).toHaveBeenCalledTimes(0);

    // Typing after cancelled confirmation must NOT throw and must update the live draft.
    reqField!.value = 'Edited after cancelled requirement retirement';
    await reqField!.fire('input');
    expect(mounted.pendingRowEdit()).toMatchObject({ kind: 'requirement', id: 'req_1' });

    // Revert to unchanged, then test REJECTED requirement retirement (confirm = true, server returns ok: false)
    reqField!.value = 'Original requirement';
    await reqField!.fire('input');
    expect(mounted.pendingRowEdit()).toBeNull();
    confirmResult = true;
    allowRetire = false;
    await retireReqForm?.fire('submit');
    expect(confirmSpy).toHaveBeenCalledTimes(2);
    expect(adapter.applySection).toHaveBeenCalledTimes(1);

    const reqFieldAfterReject = findNode(reqList, n => n.dataset?.rowField === 'statement');
    expect(reqFieldAfterReject).toBeTruthy();
    reqFieldAfterReject!.value = 'Edited after rejected requirement retirement';
    await reqFieldAfterReject!.fire('input');
    expect(mounted.pendingRowEdit()).toMatchObject({ kind: 'requirement', id: 'req_1' });

    // Revert to unchanged, then confirmed & succeeding retirement closes the editor cleanly
    reqFieldAfterReject!.value = 'Original requirement';
    await reqFieldAfterReject!.fire('input');
    allowRetire = true;
    await retireReqForm?.fire('submit');
    expect(confirmSpy).toHaveBeenCalledTimes(3);
    expect(adapter.applySection).toHaveBeenCalledTimes(2);
    expect(findNode(reqList, n => n.dataset?.rowField === 'statement')).toBeNull();

    // 2. Risk: cancelled and rejected retirement via retireScope
    const riskList = domDoc.nodes['scope-risk-list'] as NodeDouble;
    await findNode(riskList, n => Boolean(n.className?.includes('bp-row-edit-btn')))?.fire('click');
    const riskField = findNode(riskList, n => n.dataset?.rowField === 'statement');
    expect(riskField).toBeTruthy();

    const retireScopeForm = findNode(root as NodeDouble, n => n.dataset?.section === 'retireScope');
    const retireScopeSel = domDoc.nodes['retire-scope-select'] as NodeDouble;
    const riskOpt = (retireScopeSel.children ?? []).find(o => o.dataset?.id === 'risk_1');
    expect(riskOpt).toBeTruthy();
    retireScopeSel.value = riskOpt!.value;

    confirmResult = false;
    await retireScopeForm?.fire('submit');
    expect(confirmSpy).toHaveBeenCalledTimes(4);
    expect(adapter.applySection).toHaveBeenCalledTimes(2);
    riskField!.value = 'Edited after cancelled risk retirement';
    await riskField!.fire('input');
    expect(mounted.pendingRowEdit()).toMatchObject({ kind: 'risk', id: 'risk_1' });

    // Revert to unchanged, then test REJECTED risk retirement
    riskField!.value = 'Original risk';
    await riskField!.fire('input');
    confirmResult = true;
    allowRetire = false;
    await retireScopeForm?.fire('submit');
    expect(confirmSpy).toHaveBeenCalledTimes(5);
    expect(adapter.applySection).toHaveBeenCalledTimes(3);

    const riskFieldAfterReject = findNode(riskList, n => n.dataset?.rowField === 'statement');
    expect(riskFieldAfterReject).toBeTruthy();
    riskFieldAfterReject!.value = 'Edited after rejected risk retirement';
    await riskFieldAfterReject!.fire('input');
    expect(mounted.pendingRowEdit()).toMatchObject({ kind: 'risk', id: 'risk_1' });

    // Revert to unchanged, then confirmed & succeeding retirement closes the editor cleanly
    riskFieldAfterReject!.value = 'Original risk';
    await riskFieldAfterReject!.fire('input');
    allowRetire = true;
    await retireScopeForm?.fire('submit');
    expect(confirmSpy).toHaveBeenCalledTimes(6);
    expect(adapter.applySection).toHaveBeenCalledTimes(4);
    expect(findNode(riskList, n => n.dataset?.rowField === 'statement')).toBeNull();
  } finally {
    mounted.unmount();
  }
});

describe('P2-1: inline row editor locks controls during deferred retirement and follow-up completion', () => {
  interface NodeDouble {
    className?: string;
    dataset?: Record<string, string>;
    value?: string;
    disabled?: boolean;
    children?: NodeDouble[];
    elements?: { namedItem: (name: string) => NodeDouble | null };
    fire: (event: string) => Promise<void> | void;
  }

  const findNode = (node: NodeDouble | undefined | null, pred: (n: NodeDouble) => boolean): NodeDouble | null => {
    if (!node) return null;
    if (pred(node)) return node;
    for (const child of node.children ?? []) {
      const hit = findNode(child, pred);
      if (hit) return hit;
    }
    return null;
  };

  function makeDeferredHarness() {
    const { mount } = require('../../../../src/blueprint/workbench/ui/view.js') as {
      mount: (root: unknown, adapter: unknown, opts: { statusElement: unknown }) => {
        unmount: () => void;
        pendingRowEdit: () => { kind: string; id: string } | null;
      };
    };

    const doc = {
      engagementId: 'eng_p2_1',
      revision: { number: 1 },
      context: { title: 'Synthetic', customerRef: 'synthetic', profile: 'business_only', responsibleStaffRole: 'staff', purpose: '' },
      discovery: {
        interviewNotes: '', questions: [], responses: [], contradictions: [],
        followUps: [{ id: 'fu_1', text: 'Verify threshold', ownerRole: 'ops_lead', state: 'open', status: 'active', condition: 'Before launch' }],
      },
      scope: {
        unknowns: [], outcomes: [], inclusions: [], exclusions: [], options: [], assumptions: [], constraints: [], dependencies: [],
        requirements: [{ id: 'req_1', statement: 'Original requirement', kind: 'business', status: 'active', shareable: false, sourceResponseIds: [] }],
        risks: [{ id: 'risk_1', statement: 'Original risk', severity: 'medium', status: 'active', disposition: '' }],
      },
      delivery: { deliverables: [], milestones: [], acceptanceCriteria: [], changeRequests: [], commercialInputs: { disposition: 'unknown' } },
      technical: { systems: [], transports: [], objects: [], ownership: [], mappings: [], rules: [], securityRequirements: [], architecture: { summary: '', diagramText: '' }, operatingNotes: '', implementationNotes: '', notApplicable: [], importDispositions: [] },
      history: { baselines: [], acceptances: [] },
      decisions: [], capabilities: [], evidence: [], links: [], attachments: [],
    };
    let revision = 1;
    const listeners = new Set<(snap: unknown) => void>();
    const pending: Record<string, string> = {};
    let resolveInFlight: ((ok: boolean) => void) | null = null;
    const adapter = {
      snapshot: () => ({ session: { sessionId: 's_p2_1', revision, dirty: true }, document: doc, pending: { ...pending }, readiness: { stages: {} }, busy: false, blocked: false }),
      subscribe: (fn: (snap: unknown) => void) => { listeners.add(fn); return () => listeners.delete(fn); },
      setPending: jest.fn((k: string, v: string) => { pending[k] = v; }),
      applySection: jest.fn((section: string) => new Promise<{ ok: boolean; status?: number }>(resolve => {
        resolveInFlight = (ok: boolean) => {
          resolveInFlight = null;
          if (!ok) {
            resolve({ ok: false, status: 422 });
            return;
          }
          if (section === 'retireRequirement') doc.scope.requirements[0].status = 'retired';
          if (section === 'retireScope') doc.scope.risks[0].status = 'retired';
          if (section === 'completeFollowup') doc.discovery.followUps[0].state = 'done';
          revision++;
          for (const fn of listeners) fn(adapter.snapshot());
          resolve({ ok: true });
        };
      })),
    };

    const { root, doc: domDoc } = fragmentFixture();
    let confirmResult = false;
    const confirmSpy = jest.fn(() => confirmResult);
    domDoc.defaultView.confirm = confirmSpy;
    const mounted = mount(root, adapter, { statusElement: domDoc.createElement('p') });

    return {
      doc,
      root: root as NodeDouble,
      domDoc,
      adapter,
      mounted,
      confirmSpy,
      setConfirm: (v: boolean) => { confirmResult = v; },
      resolvePending: (ok: boolean) => {
        expect(resolveInFlight).not.toBeNull();
        resolveInFlight!(ok);
      },
    };
  }

  test('requirements: locks editor during deferred retirement, restores on cancel/failure, closes on success', async () => {
    const h = makeDeferredHarness();
    try {
      const reqList = h.domDoc.nodes['requirements-list'] as NodeDouble;
      await findNode(reqList, n => Boolean(n.className?.includes('bp-row-edit-btn')))?.fire('click');
      const reqField = findNode(reqList, n => n.dataset?.rowField === 'statement')!;
      const applyBtn = findNode(reqList, n => Boolean(n.className?.includes('bp-row-apply')))!;
      const cancelBtn = findNode(reqList, n => Boolean(n.className?.includes('bp-row-cancel')))!;
      expect(reqField.disabled).toBe(false);

      const retireReqForm = findNode(h.root, n => n.dataset?.section === 'retireRequirement')!;
      (h.domDoc.nodes['retire-requirement-select'] as NodeDouble).value = 'req_1';

      // Cancelled confirmation leaves controls unlocked and never dispatches
      h.setConfirm(false);
      await retireReqForm.fire('submit');
      expect(h.adapter.applySection).toHaveBeenCalledTimes(0);
      expect(reqField.disabled).toBe(false);
      expect(applyBtn.disabled).toBe(false);
      expect(cancelBtn.disabled).toBe(false);

      // Confirmed retirement locks controls while in flight; rejection restores them
      h.setConfirm(true);
      const failPromise = retireReqForm.fire('submit');
      expect(h.adapter.applySection).toHaveBeenCalledTimes(1);
      expect(reqField.disabled).toBe(true);
      expect(applyBtn.disabled).toBe(true);
      expect(cancelBtn.disabled).toBe(true);

      // Concurrent input while in flight must be ignored
      reqField.value = 'Typed during in-flight retirement';
      await reqField.fire('input');
      expect(h.mounted.pendingRowEdit()).toBeNull();

      h.resolvePending(false);
      await failPromise;

      const restoredField = findNode(reqList, n => n.dataset?.rowField === 'statement')!;
      const restoredApply = findNode(reqList, n => Boolean(n.className?.includes('bp-row-apply')))!;
      const restoredCancel = findNode(reqList, n => Boolean(n.className?.includes('bp-row-cancel')))!;
      expect(restoredField.disabled).toBe(false);
      expect(restoredApply.disabled).toBe(false);
      expect(restoredCancel.disabled).toBe(false);
      expect(restoredField.value).toBe('Original requirement');

      // Typing after failure still works
      restoredField.value = 'Draft kept after failure';
      await restoredField.fire('input');
      expect(h.mounted.pendingRowEdit()).toMatchObject({ kind: 'requirement', id: 'req_1' });

      // Revert to unchanged, then confirm succeeding retirement: locks in flight and closes on success
      restoredField.value = 'Original requirement';
      await restoredField.fire('input');
      const okPromise = retireReqForm.fire('submit');
      expect(restoredField.disabled).toBe(true);
      expect(restoredApply.disabled).toBe(true);
      expect(restoredCancel.disabled).toBe(true);

      restoredField.value = 'Should not register during success';
      await restoredField.fire('input');
      expect(h.mounted.pendingRowEdit()).toBeNull();

      h.resolvePending(true);
      await okPromise;
      expect(findNode(reqList, n => n.dataset?.rowField === 'statement')).toBeNull();
      expect(h.mounted.pendingRowEdit()).toBeNull();
      expect(h.doc.scope.requirements[0].status).toBe('retired');
    } finally {
      h.mounted.unmount();
    }
  });

  test('risks: locks editor and prompt controls during deferred retirement, restores on cancel/failure, closes on success', async () => {
    const h = makeDeferredHarness();
    try {
      const riskList = h.domDoc.nodes['scope-risk-list'] as NodeDouble;
      await findNode(riskList, n => Boolean(n.className?.includes('bp-row-edit-btn')))?.fire('click');
      const stmtField = findNode(riskList, n => n.dataset?.rowField === 'statement')!;
      const dispField = findNode(riskList, n => n.dataset?.rowField === 'disposition')!;
      const decSel = findNode(riskList, n => n.dataset?.rowPrompt === 'decision')!;
      const applyBtn = findNode(riskList, n => Boolean(n.className?.includes('bp-row-apply')))!;
      const cancelBtn = findNode(riskList, n => Boolean(n.className?.includes('bp-row-cancel')))!;

      const retireScopeForm = findNode(h.root, n => n.dataset?.section === 'retireScope')!;
      const retireScopeSel = h.domDoc.nodes['retire-scope-select'] as NodeDouble;
      const riskOpt = (retireScopeSel.children ?? []).find(o => o.dataset?.id === 'risk_1')!;
      retireScopeSel.value = riskOpt.value;

      // Cancelled confirmation leaves controls unlocked
      h.setConfirm(false);
      await retireScopeForm.fire('submit');
      expect(h.adapter.applySection).toHaveBeenCalledTimes(0);
      expect(stmtField.disabled).toBe(false);
      expect(dispField.disabled).toBe(false);
      expect(decSel.disabled).toBe(false);

      // Confirmed retirement locks all controls during flight; failure restores them
      h.setConfirm(true);
      const failPromise = retireScopeForm.fire('submit');
      expect(stmtField.disabled).toBe(true);
      expect(dispField.disabled).toBe(true);
      expect(decSel.disabled).toBe(true);
      expect(applyBtn.disabled).toBe(true);
      expect(cancelBtn.disabled).toBe(true);

      stmtField.value = 'Typed during risk retirement';
      await stmtField.fire('input');
      expect(h.mounted.pendingRowEdit()).toBeNull();

      h.resolvePending(false);
      await failPromise;

      const restoredStmt = findNode(riskList, n => n.dataset?.rowField === 'statement')!;
      const restoredDisp = findNode(riskList, n => n.dataset?.rowField === 'disposition')!;
      const restoredDec = findNode(riskList, n => n.dataset?.rowPrompt === 'decision')!;
      expect(restoredStmt.disabled).toBe(false);
      expect(restoredDisp.disabled).toBe(false);
      expect(restoredDec.disabled).toBe(false);

      // Succeeding retirement locks while in flight and closes editor on resolution
      const okPromise = retireScopeForm.fire('submit');
      expect(restoredStmt.disabled).toBe(true);
      h.resolvePending(true);
      await okPromise;
      expect(findNode(riskList, n => n.dataset?.rowField === 'statement')).toBeNull();
      expect(h.doc.scope.risks[0].status).toBe('retired');
    } finally {
      h.mounted.unmount();
    }
  });

  test('follow-ups: locks editor during deferred completion, restores on failure, closes on success', async () => {
    const h = makeDeferredHarness();
    try {
      const fuList = h.domDoc.nodes['followup-list'] as NodeDouble;
      await findNode(fuList, n => Boolean(n.className?.includes('bp-row-edit-btn')))?.fire('click');
      const ownerField = findNode(fuList, n => n.dataset?.rowField === 'ownerRole')!;
      const condField = findNode(fuList, n => n.dataset?.rowField === 'condition')!;
      const applyBtn = findNode(fuList, n => Boolean(n.className?.includes('bp-row-apply')))!;
      const cancelBtn = findNode(fuList, n => Boolean(n.className?.includes('bp-row-cancel')))!;

      const completeFuForm = findNode(h.root, n => n.dataset?.section === 'completeFollowup')!;
      completeFuForm.elements!.namedItem('completeFollowup.id')!.value = 'fu_1';

      // Failure locks during flight and restores controls afterward
      const failPromise = completeFuForm.fire('submit');
      expect(h.adapter.applySection).toHaveBeenCalledTimes(1);
      expect(ownerField.disabled).toBe(true);
      expect(condField.disabled).toBe(true);
      expect(applyBtn.disabled).toBe(true);
      expect(cancelBtn.disabled).toBe(true);

      condField.value = 'Typed during completion';
      await condField.fire('input');
      expect(h.mounted.pendingRowEdit()).toBeNull();

      h.resolvePending(false);
      await failPromise;

      const restoredOwner = findNode(fuList, n => n.dataset?.rowField === 'ownerRole')!;
      const restoredCond = findNode(fuList, n => n.dataset?.rowField === 'condition')!;
      const restoredApply = findNode(fuList, n => Boolean(n.className?.includes('bp-row-apply')))!;
      const restoredCancel = findNode(fuList, n => Boolean(n.className?.includes('bp-row-cancel')))!;
      expect(restoredOwner.disabled).toBe(false);
      expect(restoredCond.disabled).toBe(false);
      expect(restoredApply.disabled).toBe(false);
      expect(restoredCancel.disabled).toBe(false);

      restoredCond.value = 'Edited after failed completion';
      await restoredCond.fire('input');
      expect(h.mounted.pendingRowEdit()).toMatchObject({ kind: 'follow_up', id: 'fu_1' });

      // Revert to unchanged, then succeed: locks while in flight and closes editor on resolution
      restoredCond.value = 'Before launch';
      await restoredCond.fire('input');
      const okPromise = completeFuForm.fire('submit');
      expect(restoredOwner.disabled).toBe(true);
      expect(restoredCond.disabled).toBe(true);

      h.resolvePending(true);
      await okPromise;
      expect(findNode(fuList, n => n.dataset?.rowField === 'condition')).toBeNull();
      expect(h.mounted.pendingRowEdit()).toBeNull();
      expect(h.doc.discovery.followUps[0].state).toBe('done');
    } finally {
      h.mounted.unmount();
    }
  });
});

test('P3-2: completed follow-ups (state === "done") hide Edit, clear an open inline editor, and restore Edit when reopened', async () => {
  const { mount } = require('../../../../src/blueprint/workbench/ui/view.js') as {
    mount: (root: unknown, adapter: unknown, opts: { statusElement: unknown }) => {
      unmount: () => void;
      pendingRowEdit: () => { kind: string; id: string } | null;
    };
  };
  interface NodeDouble {
    className?: string;
    dataset?: Record<string, string>;
    value?: string;
    children?: NodeDouble[];
    fire: (event: string) => Promise<void> | void;
  }
  const findNode = (node: NodeDouble | undefined | null, pred: (n: NodeDouble) => boolean): NodeDouble | null => {
    if (!node) return null;
    if (pred(node)) return node;
    for (const child of node.children ?? []) {
      const hit = findNode(child, pred);
      if (hit) return hit;
    }
    return null;
  };

  const doc = {
    engagementId: 'eng_p3_2',
    revision: { number: 1 },
    context: { title: 'Synthetic', customerRef: 'synthetic', profile: 'business_only', responsibleStaffRole: 'staff', purpose: '' },
    discovery: {
      interviewNotes: '', questions: [], responses: [], contradictions: [],
      followUps: [{ id: 'fu_1', text: 'Confirm cutoff', ownerRole: 'ops_lead', state: 'open', status: 'active', condition: 'Before freeze' }],
    },
    scope: { unknowns: [], outcomes: [], inclusions: [], exclusions: [], options: [], assumptions: [], constraints: [], dependencies: [], requirements: [], risks: [] },
    delivery: { deliverables: [], milestones: [], acceptanceCriteria: [], changeRequests: [], commercialInputs: { disposition: 'unknown' } },
    technical: { systems: [], transports: [], objects: [], ownership: [], mappings: [], rules: [], securityRequirements: [], architecture: { summary: '', diagramText: '' }, operatingNotes: '', implementationNotes: '', notApplicable: [], importDispositions: [] },
    history: { baselines: [], acceptances: [] },
    decisions: [], capabilities: [], evidence: [], links: [], attachments: [],
  };
  let revision = 1;
  const listeners = new Set<(snap: unknown) => void>();
  const adapter = {
    snapshot: () => ({ session: { sessionId: 's_p3_2', revision, dirty: true }, revision, dirty: true, document: doc, pending: {}, readiness: { stages: {} }, busy: false, blocked: false }),
    subscribe: (fn: (snap: unknown) => void) => { listeners.add(fn); return () => listeners.delete(fn); },
    setPending: jest.fn(),
    applySection: jest.fn(async () => ({ ok: true })),
  };
  const notify = () => {
    revision++;
    for (const fn of listeners) fn(adapter.snapshot());
  };

  const { root, doc: domDoc } = fragmentFixture();
  const mounted = mount(root, adapter, { statusElement: domDoc.createElement('p') });
  try {
    const fuList = domDoc.nodes['followup-list'] as NodeDouble;
    // Open follow-up renders Edit button and opens inline editor
    const editBtn = findNode(fuList, n => Boolean(n.className?.includes('bp-row-edit-btn')));
    expect(editBtn).toBeTruthy();
    await editBtn!.fire('click');
    const condField = findNode(fuList, n => n.dataset?.rowField === 'condition');
    expect(condField).toBeTruthy();
    condField!.value = 'Draft condition';
    await condField!.fire('input');
    expect(mounted.pendingRowEdit()).toMatchObject({ kind: 'follow_up', id: 'fu_1' });

    // Completing follow-up with canonical schema state 'done' clears editor and hides Edit
    doc.discovery.followUps[0].state = 'done';
    notify();
    expect(mounted.pendingRowEdit()).toBeNull();
    expect(findNode(fuList, n => n.dataset?.rowField === 'condition')).toBeNull();
    expect(findNode(fuList, n => Boolean(n.className?.includes('bp-row-edit-btn')))).toBeNull();

    // Reopening follow-up to 'open' restores the Edit button and allows editing again
    doc.discovery.followUps[0].state = 'open';
    notify();
    const reopenedEditBtn = findNode(fuList, n => Boolean(n.className?.includes('bp-row-edit-btn')));
    expect(reopenedEditBtn).toBeTruthy();
    await reopenedEditBtn!.fire('click');
    expect(findNode(fuList, n => n.dataset?.rowField === 'condition')).toBeTruthy();
  } finally {
    mounted.unmount();
  }
});
