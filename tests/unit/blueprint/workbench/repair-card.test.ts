import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const { createLifecycle } = require('../../../../src/blueprint/workbench/ui/lifecycle.js');
const ordinary = require('../../../../src/blueprint/workbench/ui/ordinary-adapter.js');
const viewModule = require('../../../../src/blueprint/workbench/ui/view.js');

class DomElement {
    classList = { add: jest.fn(), remove: jest.fn(), toggle: jest.fn() };
  tagName: string;
  id = '';
  className = '';
  textContent = '';
  hidden = false;
  disabled = false;
  open = false;
  type = '';
  name = '';
  value = '';
  tabIndex = 0;
  children: DomElement[] = [];
  options: DomElement[] = [];
  dataset: Record<string, string> = {};
  attributes: Record<string, string> = {};
  listeners: Record<string, ((event?: unknown) => unknown)[]> = {};
  ownerDocument: DomDocument;
  elements: Record<string, DomElement> = {};

  constructor(tag: string, doc: DomDocument) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = doc;
  }

  get files() {
    return [] as unknown[];
  }

  append(...nodes: Array<DomElement | string>) {
    for (const node of nodes) {
      if (typeof node === 'string') {
        const textNode = new DomElement('#TEXT', this.ownerDocument);
        textNode.textContent = node;
        this.children.push(textNode);
      } else {
        this.children.push(node);
        if (this.tagName === 'SELECT' && node.tagName === 'OPTION') {
          this.options.push(node);
          if (this.options.length === 1 && !this.value) this.value = node.value;
        }
      }
    }
  }

  prepend(...nodes: Array<DomElement | string>) {
    for (const node of [...nodes].reverse()) {
      if (typeof node === 'string') {
        const textNode = new DomElement('#TEXT', this.ownerDocument);
        textNode.textContent = node;
        this.children.unshift(textNode);
      } else {
        this.children.unshift(node);
      }
    }
  }

  replaceChildren(...nodes: Array<DomElement | string>) {
    this.children = [];
    if (this.tagName === 'SELECT') {
      this.options = [];
      this.value = '';
    }
    this.append(...nodes);
  }

  after() {}
  setAttribute(name: string, value: string) {
    this.attributes[name] = value;
  }
  hasAttribute(name: string) {
    return Object.hasOwn(this.attributes, name);
  }
  getAttribute(name: string) {
    return this.attributes[name] ?? null;
  }
  closest() {
    return null;
  }
  focus() {}
  scrollIntoView() {}
  addEventListener(type: string, listener: (event?: unknown) => unknown) {
    (this.listeners[type] ??= []).push(listener);
  }
  dispatchEvent(event: { type: string; preventDefault?: () => void }) {
    for (const listener of this.listeners[event.type] ?? []) listener(event);
  }
  click() {
    this.dispatchEvent({ type: 'click', preventDefault() {} });
  }
  querySelector(selector: string): DomElement | null {
    if (selector.startsWith('#')) return this.findById(selector.slice(1)) ?? this.ownerDocument.getElementById(selector.slice(1));
    const matchClass = selector.startsWith('.') ? selector.slice(1) : null;
    if (matchClass) return this.findAll(el => el.className.split(/\s+/).includes(matchClass))[0] ?? null;
    return null;
  }
  querySelectorAll(selector: string): DomElement[] {
    if (selector.startsWith('.')) {
      const cls = selector.slice(1);
      return this.findAll(el => el.className.split(/\s+/).includes(cls));
    }
    const tag = selector.toUpperCase();
    return this.findAll(el => el.tagName === tag);
  }
  findById(id: string): DomElement | null {
    if (this.id === id) return this;
    for (const child of this.children) {
      const found = child.findById(id);
      if (found) return found;
    }
    return null;
  }
  findAll(predicate: (el: DomElement) => boolean): DomElement[] {
    const out: DomElement[] = [];
    const visit = (node: DomElement) => {
      if (predicate(node)) out.push(node);
      for (const child of node.children) visit(child);
    };
    visit(this);
    return out;
  }
  fullText(): string {
    const attrValues = Object.entries(this.attributes).map(([k, v]) => `${k}=${v}`).join(' ');
    const dataValues = Object.entries(this.dataset).map(([k, v]) => `data-${k}=${v}`).join(' ');
    const own = [this.textContent, attrValues, dataValues, this.value].filter(Boolean).join(' ');
    if (this.children.length === 0) return own;
    return [own, ...this.children.map(child => child.fullText())].filter(Boolean).join(' ');
  }
}

class DomDocument {
  elements: Record<string, DomElement> = {};
  meta = new Map<string, string>();
  listeners: Record<string, unknown[]> = {};

  addEventListener(type: string, listener: unknown) {
    (this.listeners[type] ??= []).push(listener);
  }
  createElement(tag: string) {
    return new DomElement(tag, this);
  }
  register(id: string, tag = 'div') {
    const el = new DomElement(tag, this);
    el.id = id;
    this.elements[id] = el;
    return el;
  }
  getElementById(id: string) {
    return this.elements[id] ?? null;
  }
  querySelector(selector: string) {
    if (selector === 'meta[name="workbench-token"]') return { content: this.meta.get('workbench-token') ?? '' };
    if (selector === 'meta[name="workbench-ai"]') return this.meta.has('workbench-ai') ? { content: this.meta.get('workbench-ai')! } : null;
    if (selector.startsWith('#')) return this.getElementById(selector.slice(1));
    return null;
  }
}

function mountAppHarness(fetcher: jest.Mock, token = 'launch-secret-token') {
  const doc = new DomDocument();
  doc.meta.set('workbench-token', token);
  for (const [id, tag] of [
    ['status', 'p'], ['create-form', 'form'], ['context-form', 'form'], ['context-section', 'section'],
    ['switch-start', 'button'], ['start-panel', 'section'], ['context-heading', 'h2'], ['next-reason', 'p'],
    ['next-step', 'button'], ['home-review', 'button'], ['home-blockers', 'button'],
    ['find-task', 'button'], ['task-finder', 'dialog'], ['task-query', 'input'],
    ['task-results', 'div'], ['task-count', 'p'], ['task-close', 'button'],
    ['confirm-save', 'button'], ['cancel-save', 'button'], ['retry-cleanup', 'button'], ['switch-session', 'button'],
    ['import-file', 'input'], ['import-result', 'pre'], ['cancel-import', 'button'], ['replace-import', 'button'],
    ['new-import', 'button'], ['acceptance-form', 'form'], ['package-artifact', 'select'], ['readiness-list', 'ul'],
    ['repair-panel', 'section'], ['reopen-repair', 'button'], ['clear-repair-draft', 'button'], ['repair-fields', 'ul'], ['repair-size', 'p'], ['repair-path', 'select'],
    ['repair-value', 'textarea'], ['repair-preview-button', 'button'], ['repair-preview', 'div'],
    ['repair-preview-meta', 'p'], ['repair-before', 'pre'], ['repair-after', 'pre'], ['repair-confirm', 'button'],
    ['repair-cancel', 'button'], ['repair-message', 'p'], ['fence-recovery', 'button'],
    ['release-state-review-section', 'details'], ['release-state-review', 'pre'], ['adopt-release-state', 'button'],
    ['large-state-review-section', 'details'], ['prepare-large-review', 'button'], ['large-review-progress', 'p'],
    ['large-review-page', 'pre'], ['previous-large-review', 'button'], ['next-large-review', 'button'],
    ['adopt-large-review', 'button'], ['cancel-large-review', 'button'], ['release-review-section', 'details'],
    ['release-review', 'pre'], ['clear-release-evidence', 'button'], ['cancel-reviewed-save', 'button'],
    ['cancel-reviewed-import', 'button'], ['stale-save-receipt-section', 'div'], ['stale-save-receipt', 'pre'],
    ['stale-import-section', 'div'], ['package-baseline', 'select'], ['package-preview', 'pre'],
    ['package-freeze', 'button'], ['package-use-earlier', 'button'], ['package-version', 'div'],
    ['package-version-text', 'strong'], ['package-version-actions', 'div'], ['package-changes', 'details'],
    ['package-differences', 'p'], ['download-version', 'p'],
    ['package-reader', 'div'], ['reader-guide', 'div'], ['package-document', 'article'],
    ['reader-previous', 'button'], ['reader-next', 'button'], ['reader-status', 'p'],
    ['save-state', 'span'], ['save-reminder', 'div'], ['idle-save-now', 'button'],
    ['reminder-save-now', 'button'], ['reminder-later', 'button'],
    ['dates-reminder', 'button'], ['estimate-reminder', 'button'], ['intake-reminder', 'button'],
    ['pending-chip', 'button'], ['pending-fields', 'div'], ['pending-actions', 'div'], ['save-message', 'p'], ['save-step', 'p'],
    ['external-review-card', 'section'], ['external-review-heading', 'h3'], ['package-includes', 'p'], ['package-file-label', 'span'],
    ['download-artifact', 'button'], ['revision', 'p'], ['record-summary', 'p'], ['session-timing', 'p'],
    ['conflict-guidance', 'p'], ['conflict-review-section', 'details'], ['conflict-review', 'pre'],
    ['idle-warning', 'p'], ['load-question-bank', 'button'], ['keep-working', 'button'],
    ['inspect-session', 'button'], ['adopt-reviewed', 'button'], ['discard-pending', 'button'],
    ['discard-session', 'button'], ['test-mapping', 'button'], ['mapping-select', 'select'],
    ['mapping-result', 'p'], ['generate-package', 'button'], ['package-audience', 'select'],
    ['download', 'button'], ['discard-stale-save-receipt', 'button'], ['analyze-import', 'button'],
    ['discard-stale-import', 'button'],
  ]) {
    doc.register(id, tag);
  }
  const authoringRoot = new DomElement('main', doc);
  authoringRoot.querySelectorAll = () => [];
  doc.elements['readiness-list'].closest = () => authoringRoot;
  doc.elements['repair-before'].tabIndex = 0;
  doc.elements['repair-after'].tabIndex = 0;
  doc.elements['repair-preview'].append(
    doc.elements['repair-preview-meta'],
    doc.elements['repair-before'],
    doc.elements['repair-after'],
    doc.elements['repair-confirm'],
  );
  doc.elements['repair-preview'].hidden = true;
  doc.elements['repair-panel'].hidden = true;
  doc.elements['reopen-repair'].hidden = true;
  doc.elements['clear-repair-draft'].hidden = true;
  for (const formId of ['create-form', 'context-form', 'acceptance-form']) {
    (doc.elements[formId] as unknown as { elements: DomElement[] }).elements = [];
  }

  const authoring = { clear: jest.fn(), clearBankSelection: jest.fn(), render: jest.fn(), setQuestionBank: jest.fn() };
  let activeLifecycle: ReturnType<typeof createLifecycle> | null = null;
  let stateSpy: jest.Mock | null = null;
  const wrappedLifecycle = {
    createLifecycle: (tokenArg: string, customFetch: typeof fetch) => {
      const created = createLifecycle(tokenArg, customFetch);
      const realState = created.state;
      stateSpy = jest.fn(() => realState());
      activeLifecycle = { ...created, state: stateSpy };
      return activeLifecycle;
    },
  };
  const windowObj: Record<string, unknown> = {
    WorkbenchLifecycle: wrappedLifecycle,
    WorkbenchOrdinaryAdapter: ordinary,
    WorkbenchView: { mount: () => authoring, pendingFields: require('../../../../src/blueprint/workbench/ui/view.js').pendingFields, changedSections: require('../../../../src/blueprint/workbench/ui/view.js').changedSections },
    // These panels have their own tests. The shell only mounts and syncs them.
    ...Object.fromEntries(['Delivery', 'Materials', 'Intake', 'Resume', 'Agenda'].map(name => [`Workbench${name}`, { mount: () => ({ sync: () => undefined, dateSelection: () => ({ stale: false }), mayLeave: () => true }) }])),
    confirm: () => true,
    fetch: fetcher,
    setTimeout: () => 0,
    clearTimeout: () => undefined,
    addEventListener: () => undefined,
  };
  const source = readFileSync(require.resolve('../../../../src/blueprint/workbench/ui/app.js'), 'utf8');
  vm.runInNewContext(source, {
    document: doc,
    window: windowObj,
    FormData: class {},
    Worker: class {},
    Blob: class {},
    URL: { createObjectURL: () => '', revokeObjectURL: () => undefined },
    TextEncoder,
    performance,
    crypto,
  });
  return { doc, lifecycle: activeLifecycle!, viewModule, stateSpy: stateSpy!, windowObj };
}

describe('Before-and-after repair card UI', () => {
  beforeEach(() => {
    jest.useRealTimers();
  });

  it('renders UTF-16 code unit delta, full inert text, and clears on cancel/input without leaking credentials', async () => {
    const fetcher = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }));
    const { doc, lifecycle } = mountAppHarness(fetcher);
    const oldPurpose = 'Current 😀 \n\t<b>keep literal</b>\nFINAL-LINE-MARKER';
    const nextPurpose = 'Short 😀 <b>ok</b>';
    lifecycle.activate({
      session: { sessionId: 'session-secret-alpha', revision: 1, dirty: false },
      snapshot: { digest: 'a'.repeat(64), generation: 0 },
      releaseGuard: 'b'.repeat(64),
      mutationEpoch: 0,
      document: {
        revision: { number: 1, savedAt: '2026-01-01T00:00:00.000Z' },
        context: {
          customerRef: 'cust',
          title: 'title',
          purpose: oldPurpose,
          responsibleStaffRole: 'staff',
          deliveryProcess: 'delivery',
          currentProcess: 'current',
        },
        discovery: { interviewNotes: 'notes' },
        technical: { operatingNotes: 'ops' },
      },
    });

    doc.elements['readiness-list'].dispatchEvent({ type: 'workbench-repair' });
    expect(doc.elements['repair-panel'].hidden).toBe(false);
    expect(doc.elements['repair-path'].options.map(option => option.value)).toEqual([
      'context.customerRef', 'context.title', 'context.purpose', 'context.responsibleStaffRole',
      'context.deliveryProcess', 'context.currentProcess', 'discovery.interviewNotes', 'technical.operatingNotes',
    ]);
    expect(doc.elements['repair-path'].options[2].textContent).toBe('Purpose (context.purpose)');

    doc.elements['repair-path'].value = 'context.purpose';
    doc.elements['repair-value'].value = nextPurpose;
    doc.elements['repair-value'].dispatchEvent({ type: 'input' });
    doc.elements['repair-preview-button'].click();

    const expectedRemoved = oldPurpose.length - nextPurpose.length;
    expect(doc.elements['repair-preview'].hidden).toBe(false);
    expect(doc.elements['repair-preview-meta'].textContent).toBe(
      `Purpose (context.purpose) · ${oldPurpose.length} → ${nextPurpose.length} UTF-16 code units (${expectedRemoved} UTF-16 code units removed)`,
    );
    expect(doc.elements['repair-before'].textContent).toBe(oldPurpose);
    expect(doc.elements['repair-after'].textContent).toBe(nextPurpose);
    expect(doc.elements['repair-before'].children).toHaveLength(0);
    expect(doc.elements['repair-preview'].fullText()).not.toContain('session-secret-alpha');
    expect(doc.elements['repair-preview'].fullText()).not.toContain('launch-secret-token');
    expect(doc.elements['repair-preview'].fullText()).not.toContain('b'.repeat(64));

    // Credential or lone surrogate refusal leaves preview hidden and cleared.
    doc.elements['repair-value'].value = 'bad session-secret-alpha';
    doc.elements['repair-value'].dispatchEvent({ type: 'input' });
    expect(doc.elements['repair-preview'].hidden).toBe(true);
    expect(doc.elements['repair-preview-meta'].textContent).toBe('');
    expect(doc.elements['repair-before'].textContent).toBe('');
    expect(doc.elements['repair-after'].textContent).toBe('');
    doc.elements['repair-preview-button'].click();
    expect(doc.elements['repair-preview'].hidden).toBe(true);
    expect(doc.elements['repair-message'].textContent).toContain('credentials');
    expect(doc.elements['repair-before'].textContent).toBe('');

    doc.elements['repair-value'].value = '\ud800';
    doc.elements['repair-value'].dispatchEvent({ type: 'input' });
    doc.elements['repair-preview-button'].click();
    expect(doc.elements['repair-preview'].hidden).toBe(true);
    expect(doc.elements['repair-message'].textContent).toContain('surrogate');
    expect(fetcher).not.toHaveBeenCalled();

    doc.elements['repair-value'].value = nextPurpose;
    doc.elements['repair-value'].dispatchEvent({ type: 'input' });
    doc.elements['repair-preview-button'].click();
    doc.elements['repair-cancel'].click();
    expect(doc.elements['repair-panel'].hidden).toBe(true);
    expect(doc.elements['repair-preview'].hidden).toBe(true);
    expect(doc.elements['repair-preview-meta'].textContent).toBe('');
    expect(doc.elements['repair-value'].value).toBe(nextPurpose);
    expect(doc.elements['reopen-repair'].hidden).toBe(false);
    expect(doc.elements['status'].textContent).toContain('Reopen repair draft');
    doc.elements['reopen-repair'].click();
    expect(doc.elements['repair-panel'].hidden).toBe(false);
    expect(doc.elements['reopen-repair'].hidden).toBe(true);
    expect(doc.elements['status'].textContent).toBe('Review the repair panel. Your input was kept.');
    doc.elements['repair-cancel'].click();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('keeps newer preview message/card intact when an earlier deferred-digest Apply settles', async () => {
    let finishDigest: (value: ArrayBuffer) => void = () => undefined;
    const digestSpy = jest.spyOn(crypto.subtle, 'digest').mockImplementation(
      () => new Promise<ArrayBuffer>(resolve => { finishDigest = resolve; }),
    );
    try {
      const fetcher = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }));
      const { doc, lifecycle } = mountAppHarness(fetcher);
      lifecycle.activate({
        session: { sessionId: 'sess-race', revision: 1, dirty: false },
        snapshot: { digest: 'a'.repeat(64), generation: 0 },
        releaseGuard: 'b'.repeat(64),
        mutationEpoch: 0,
        document: { revision: { number: 1 }, context: { purpose: 'Original sufficiently long purpose' } },
      });

      doc.elements['readiness-list'].dispatchEvent({ type: 'workbench-repair' });
      doc.elements['repair-path'].value = 'context.purpose';
      doc.elements['repair-value'].value = 'First';
      doc.elements['repair-value'].dispatchEvent({ type: 'input' });
      doc.elements['repair-preview-button'].click();
      doc.elements['repair-confirm'].click();
      expect(doc.elements['repair-preview'].hidden).toBe(true);

      // While first digest is in flight, user enters a new value and opens a newer preview.
      doc.elements['repair-value'].value = 'Second';
      doc.elements['repair-value'].dispatchEvent({ type: 'input' });
      doc.elements['repair-preview-button'].click();
      expect(doc.elements['repair-preview'].hidden).toBe(false);
      expect(doc.elements['repair-after'].textContent).toBe('Second');
      expect(doc.elements['repair-message'].textContent).toBe('Review both complete values before applying.');

      finishDigest(new ArrayBuffer(32));
      await new Promise(resolve => setTimeout(resolve, 0));

      expect(fetcher).not.toHaveBeenCalled();
      expect(doc.elements['repair-preview'].hidden).toBe(false);
      expect(doc.elements['repair-after'].textContent).toBe('Second');
      expect(doc.elements['repair-message'].textContent).toBe('Review both complete values before applying.');
    } finally {
      digestSpy.mockRestore();
    }
  });

  it('clears repair card on session switch and restores pending repair draft when returning to session A', async () => {
    const docA = { revision: { number: 1 }, context: { purpose: 'Session A long purpose string' } };
    const docB = { revision: { number: 1 }, context: { purpose: 'Session B long purpose string' } };
    const fetcher = jest.fn(async (url: string) => {
      if (url === '/api/workbench/session/import/analyze') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            analysisId: 'e'.repeat(64),
            session: { sessionId: 'sess-a', revision: 1, dirty: false },
            snapshot: { digest: 'a'.repeat(64), generation: 0 },
            releaseGuard: 'b'.repeat(64),
            mutationEpoch: 0,
            document: docA,
          }),
        };
      }
      if (url === '/api/workbench/session/import/apply') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            session: { sessionId: 'sess-b', revision: 1, dirty: false },
            snapshot: { digest: 'c'.repeat(64), generation: 0 },
            releaseGuard: 'd'.repeat(64),
            mutationEpoch: 0,
            document: docB,
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, pendingSave: null }) };
    });
    const { doc, lifecycle } = mountAppHarness(fetcher);
    lifecycle.activate({
      session: { sessionId: 'sess-a', revision: 1, dirty: false },
      snapshot: { digest: 'a'.repeat(64), generation: 0 },
      releaseGuard: 'b'.repeat(64),
      mutationEpoch: 0,
      document: docA,
    });

    doc.elements['readiness-list'].dispatchEvent({ type: 'workbench-repair' });
    doc.elements['repair-path'].value = 'context.purpose';
    doc.elements['repair-value'].value = 'Draft A';
    doc.elements['repair-value'].dispatchEvent({ type: 'input' });
    doc.elements['repair-preview-button'].click();
    expect(doc.elements['repair-before'].textContent).toBe('Session A long purpose string');

    // Open session B as parked via import, then click #switch-session in UI.
    expect(await lifecycle.analyzeImport(new Uint8Array([123, 125]))).toMatchObject({ ok: true });
    expect(await lifecycle.applyImport('new_session', { discard: false })).toMatchObject({ ok: true });
    doc.elements['switch-session'].click();
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(lifecycle.state().session.sessionId).toBe('sess-b');
    expect(doc.elements['repair-panel'].hidden).toBe(true);
    expect(doc.elements['repair-preview'].hidden).toBe(true);
    expect(doc.elements['repair-before'].textContent).toBe('');
    expect(doc.elements['repair-after'].textContent).toBe('');
    expect(doc.elements['repair-value'].value).toBe('');

    doc.elements['readiness-list'].dispatchEvent({ type: 'workbench-repair' });
    expect(doc.elements['repair-value'].value).toBe('');
    doc.elements['repair-path'].value = 'context.title';
    doc.elements['repair-path'].dispatchEvent({ type: 'change' });

    doc.elements['switch-session'].click();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(lifecycle.state().session.sessionId).toBe('sess-a');
    expect(doc.elements['reopen-repair'].hidden).toBe(false);
    doc.elements['readiness-list'].dispatchEvent({ type: 'workbench-repair' });
    expect(doc.elements['reopen-repair'].hidden).toBe(true);
    expect(doc.elements['repair-value'].value).toBe('Draft A');
    expect(doc.elements['repair-path'].value).toBe('context.purpose');
    doc.elements['repair-preview-button'].click();
    expect(doc.elements['repair-preview-meta'].textContent).toContain('Purpose (context.purpose)');

    // Round trip A -> B -> A and discard pending BEFORE reopening repair must also drop A's saved field selection.
    doc.elements['repair-cancel'].click();
    expect(doc.elements['reopen-repair'].hidden).toBe(false);
    doc.elements['switch-session'].click();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(lifecycle.state().session.sessionId).toBe('sess-b');
    doc.elements['switch-session'].click();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(lifecycle.state().session.sessionId).toBe('sess-a');
    doc.elements['discard-pending'].click();
    expect(doc.elements['reopen-repair'].hidden).toBe(true);
    doc.elements['readiness-list'].dispatchEvent({ type: 'workbench-repair' });
    expect(doc.elements['repair-value'].value).toBe('');
    expect(doc.elements['repair-path'].value).toBe('context.customerRef');
  });

  it('reports applied repair outcome even when Cancel is clicked while the edit POST is in flight', async () => {
    let finishEdit: (value: unknown) => void = () => undefined;
    let signalPostStarted: () => void = () => undefined;
    const postStarted = new Promise<void>(resolve => { signalPostStarted = resolve; });
    const fetcher = jest.fn(
      () => {
        signalPostStarted();
        return new Promise(resolve => { finishEdit = resolve; });
      },
    );
    const { doc, lifecycle } = mountAppHarness(fetcher);
    lifecycle.activate({
      session: { sessionId: 'sess-inflight', revision: 1, dirty: false },
      snapshot: { digest: 'a'.repeat(64), generation: 0 },
      releaseGuard: 'b'.repeat(64),
      mutationEpoch: 0,
      document: {
        revision: { number: 1, savedAt: '2026-01-01T00:00:00.000Z' },
        context: { purpose: 'Long original purpose text before repair' },
      },
    });

    doc.elements['readiness-list'].dispatchEvent({ type: 'workbench-repair' });
    doc.elements['repair-path'].value = 'context.purpose';
    doc.elements['repair-value'].value = 'Short';
    doc.elements['repair-value'].dispatchEvent({ type: 'input' });
    doc.elements['repair-preview-button'].click();
    const confirmDone = doc.elements['repair-confirm'].listeners.click[0]();

    // Wait deterministically for async digest to complete and POST /edit to start in flight.
    await postStarted;
    expect(fetcher).toHaveBeenCalledTimes(1);

    doc.elements['repair-cancel'].click();
    finishEdit({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        session: { sessionId: 'sess-inflight', revision: 2, dirty: true },
        snapshot: { digest: 'c'.repeat(64), generation: 1 },
        releaseGuard: 'd'.repeat(64),
        mutationEpoch: 0,
        document: {
          revision: { number: 2, savedAt: '2026-01-01T00:00:00.000Z' },
          context: { purpose: 'Short' },
        },
      }),
    });
    await confirmDone;
    expect(lifecycle.state().session.revision).toBe(2);
    expect(doc.elements['status'].textContent).toBe('Repair applied. The engagement is unsaved.');
    expect(doc.elements['repair-message'].textContent).toBe('Repair applied. The engagement is unsaved.');
    expect(doc.elements['repair-panel'].hidden).toBe(true);
  });

  it('respects Cancel during in-flight POST even when another draft exists, and never blames A digest for B uncertainty', async () => {
    let finishDigest: (v: ArrayBuffer) => void = () => undefined;
    let delayDigest = false;
    const digestSpy = jest.spyOn(crypto.subtle, 'digest').mockImplementation(
      () => (delayDigest
        ? new Promise<ArrayBuffer>(resolve => { finishDigest = resolve; })
        : Promise.resolve(new ArrayBuffer(32))),
    );
    let finishEdit: (value: unknown) => void = () => undefined;
    let signalFirstEditStart: () => void = () => undefined;
    const firstEditStarted = new Promise<void>(resolve => { signalFirstEditStart = resolve; });
    const fetcher = jest.fn(async (url: string) => {
      if (url === '/api/workbench/session/import/analyze') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            analysisId: 'e'.repeat(64),
            session: { sessionId: 'sess-a', revision: 1, dirty: false },
            snapshot: { digest: 'a'.repeat(64), generation: 0 },
            releaseGuard: 'b'.repeat(64),
            mutationEpoch: 0,
            document: { revision: { number: 1 }, context: { title: 'Title A', purpose: 'Long original purpose A' } },
          }),
        };
      }
      if (url === '/api/workbench/session/import/apply') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            session: { sessionId: 'sess-b', revision: 1, dirty: false },
            snapshot: { digest: 'c'.repeat(64), generation: 0 },
            releaseGuard: 'd'.repeat(64),
            mutationEpoch: 0,
            document: { revision: { number: 1 }, context: { title: 'Title B', purpose: 'Purpose B' } },
          }),
        };
      }
      if (url === '/api/workbench/session/edit') {
        signalFirstEditStart();
        return await new Promise(resolve => { finishEdit = resolve; });
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    });
    try {
      const { doc, lifecycle } = mountAppHarness(fetcher);
      lifecycle.activate({
        session: { sessionId: 'sess-a', revision: 1, dirty: false },
        snapshot: { digest: 'a'.repeat(64), generation: 0 },
        releaseGuard: 'b'.repeat(64),
        mutationEpoch: 0,
        document: { revision: { number: 1 }, context: { title: 'Long existing title value A', purpose: 'Long original purpose A' } },
      });

      // Switch to Title + enter newer draft, then click Cancel while Purpose POST is in flight.
      doc.elements['readiness-list'].dispatchEvent({ type: 'workbench-repair' });
      doc.elements['repair-path'].value = 'context.purpose';
      doc.elements['repair-value'].value = 'Short A';
      doc.elements['repair-value'].dispatchEvent({ type: 'input' });
      doc.elements['repair-preview-button'].click();
      const firstConfirmDone = doc.elements['repair-confirm'].listeners.click[0]();
      await firstEditStarted;
      doc.elements['repair-path'].value = 'context.title';
      doc.elements['repair-path'].dispatchEvent({ type: 'change' });
      doc.elements['repair-value'].value = 'Title draft during POST';
      doc.elements['repair-value'].dispatchEvent({ type: 'input' });
      doc.elements['repair-cancel'].click();
      expect(doc.elements['repair-panel'].hidden).toBe(true);

      finishEdit({
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          session: { sessionId: 'sess-a', revision: 2, dirty: true },
          snapshot: { digest: 'f'.repeat(64), generation: 1 },
          releaseGuard: 'b'.repeat(64),
          mutationEpoch: 0,
          document: { revision: { number: 2 }, context: { title: 'Long existing title value A', purpose: 'Short A' } },
        }),
      });
      await firstConfirmDone;
      expect(doc.elements['repair-panel'].hidden).toBe(true);
      expect(doc.elements['reopen-repair'].hidden).toBe(false);
      expect(doc.elements['status'].textContent).toContain('Reopen repair draft');
      doc.elements['reopen-repair'].click();
      expect(doc.elements['repair-panel'].hidden).toBe(false);
      expect(doc.elements['reopen-repair'].hidden).toBe(true);
      expect(doc.elements['repair-path'].value).toBe('context.title');
      expect(doc.elements['repair-value'].value).toBe('Title draft during POST');
      doc.elements['repair-cancel'].click();
      expect(doc.elements['reopen-repair'].hidden).toBe(false);
      doc.elements['discard-pending'].click();
      expect(doc.elements['reopen-repair'].hidden).toBe(true);

      // Now hold digest for A -> switch to B -> trigger 503 on B's ordinary edit -> release A digest: B's status must not say repair uncertain.
      expect(await lifecycle.analyzeImport(new Uint8Array([123, 125]))).toMatchObject({ ok: true });
      expect(await lifecycle.applyImport('new_session', { discard: false })).toMatchObject({ ok: true });
      doc.elements['readiness-list'].dispatchEvent({ type: 'workbench-repair' });
      doc.elements['repair-path'].value = 'context.purpose';
      doc.elements['repair-value'].value = 'Short';
      doc.elements['repair-value'].dispatchEvent({ type: 'input' });
      doc.elements['repair-preview-button'].click();
      delayDigest = true;
      doc.elements['repair-confirm'].click();

      doc.elements['switch-session'].click();
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(lifecycle.state().session.sessionId).toBe('sess-b');

      lifecycle.setPending('title', 'Ordinary edit on B');
      const bEdit = lifecycle.editContext();
      finishEdit({ ok: false, status: 503, json: async () => ({ ok: false }) });
      await bEdit;
      expect(lifecycle.state().mutationUncertain).toBe(true);
      doc.elements['status'].textContent = 'Session B custom status';

      delayDigest = false;
      finishDigest(new ArrayBuffer(32));
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(doc.elements['status'].textContent).toBe('Session B custom status');
    } finally {
      digestSpy.mockRestore();
    }
  });

  it('keeps concurrent newer field and draft aligned when an earlier Apply succeeds and surfaces 503 uncertainty after newer typing', async () => {
    let finishEdit: (value: unknown) => void = () => undefined;
    let onPostStart: () => void = () => undefined;
    const waitNextPost = () => new Promise<void>(resolve => { onPostStart = resolve; });
    const fetcher = jest.fn(
      () => {
        onPostStart();
        return new Promise(resolve => { finishEdit = resolve; });
      },
    );
    const { doc, lifecycle } = mountAppHarness(fetcher);
    lifecycle.activate({
      session: { sessionId: 'sess-concurrent', revision: 1, dirty: false },
      snapshot: { digest: 'a'.repeat(64), generation: 0 },
      releaseGuard: 'b'.repeat(64),
      mutationEpoch: 0,
      document: {
        revision: { number: 1, savedAt: '2026-01-01T00:00:00.000Z' },
        context: { title: 'Long existing title value', purpose: 'Long original purpose text before repair' },
      },
    });

    doc.elements['readiness-list'].dispatchEvent({ type: 'workbench-repair' });
    doc.elements['repair-path'].value = 'context.purpose';
    doc.elements['repair-path'].dispatchEvent({ type: 'change' });
    doc.elements['repair-value'].value = 'Short purpose';
    doc.elements['repair-value'].dispatchEvent({ type: 'input' });
    doc.elements['repair-preview-button'].click();
    const firstPostStarted = waitNextPost();
    const firstConfirmDone = doc.elements['repair-confirm'].listeners.click[0]();

    await firstPostStarted;
    expect(fetcher).toHaveBeenCalledTimes(1);

    // While Purpose POST is in flight, switch path to Title, type Draft, then match Purpose's text ("Short purpose").
    doc.elements['repair-path'].value = 'context.title';
    doc.elements['repair-path'].dispatchEvent({ type: 'change' });
    doc.elements['repair-value'].value = 'Draft';
    doc.elements['repair-value'].dispatchEvent({ type: 'input' });
    doc.elements['repair-value'].value = 'Short purpose';
    doc.elements['repair-value'].dispatchEvent({ type: 'input' });

    finishEdit({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        session: { sessionId: 'sess-concurrent', revision: 2, dirty: true },
        snapshot: { digest: 'c'.repeat(64), generation: 1 },
        releaseGuard: 'd'.repeat(64),
        mutationEpoch: 0,
        document: {
          revision: { number: 2, savedAt: '2026-01-01T00:00:00.000Z' },
          context: { title: 'Long existing title value', purpose: 'Short purpose' },
        },
      }),
    });
    await firstConfirmDone;

    // Repair panel must remain open with refreshed Revision 2 state and the Title draft ready to resume.
    expect(doc.elements['repair-panel'].hidden).toBe(false);
    expect(doc.elements['repair-value'].value).toBe('Short purpose');
    expect(doc.elements['repair-path'].value).toBe('context.title');
    expect(doc.elements['repair-message'].textContent).toContain('Repair applied.');
    expect(doc.elements['repair-message'].textContent).toContain('remaining repair draft');

    // Confirming "Discard unsubmitted input" must clear the repair editor, preview, and saved path selection.
    doc.elements['discard-pending'].click();
    expect(lifecycle.state().pending['repair.value']).toBeUndefined();
    expect(doc.elements['repair-panel'].hidden).toBe(true);
    expect(doc.elements['repair-value'].value).toBe('');
    expect(doc.elements['repair-message'].textContent).toBe('');
    doc.elements['readiness-list'].dispatchEvent({ type: 'workbench-repair' });
    expect(doc.elements['repair-value'].value).toBe('');
    expect(doc.elements['repair-path'].value).toBe('context.customerRef');
    doc.elements['repair-path'].value = 'context.title';
    doc.elements['repair-path'].dispatchEvent({ type: 'change' });
    doc.elements['repair-value'].value = 'Second apply draft';
    doc.elements['repair-value'].dispatchEvent({ type: 'input' });

    // Now test older held digest settling AFTER a newer Apply returned 503 uncertainty.
    const digestQueue: Array<(v: ArrayBuffer) => void> = [];
    const digestSpy = jest.spyOn(crypto.subtle, 'digest').mockImplementation(
      () => new Promise<ArrayBuffer>(resolve => { digestQueue.push(resolve); }),
    );
    try {
      doc.elements['repair-preview-button'].click();
      const heldConfirmDone = doc.elements['repair-confirm'].listeners.click[0]();
      doc.elements['repair-value'].value = 'Second apply draft';
      doc.elements['repair-value'].dispatchEvent({ type: 'input' });
      doc.elements['repair-preview-button'].click();
      const secondPostStarted = waitNextPost();
      const secondConfirmDone = doc.elements['repair-confirm'].listeners.click[0]();

      // Release second digest -> POST #2 fires -> return HTTP 503.
      expect(digestQueue.length).toBeGreaterThanOrEqual(2);
      digestQueue[1](new ArrayBuffer(32));
      await secondPostStarted;
      expect(fetcher).toHaveBeenCalledTimes(2);
      finishEdit({ ok: false, status: 503, json: async () => ({ ok: false }) });
      await secondConfirmDone;

      expect(lifecycle.state().mutationUncertain).toBe(true);
      expect(doc.elements['status'].textContent).toContain('uncertain');
      expect(doc.elements['repair-message'].textContent).toContain('uncertain');

      // Now release first held digest -> must NOT overwrite the 503 uncertainty warning.
      digestQueue[0](new ArrayBuffer(32));
      await heldConfirmDone;

      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(doc.elements['status'].textContent).toContain('uncertain');
      expect(doc.elements['repair-message'].textContent).toContain('uncertain');
      expect(doc.elements['repair-value'].value).toBe('Second apply draft');

      // A fresh Preview -> Apply while mutationUncertain is already true must still report uncertainty.
      doc.elements['repair-preview-button'].click();
      await doc.elements['repair-confirm'].listeners.click[0]();
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(doc.elements['status'].textContent).toContain('uncertain');
      expect(doc.elements['repair-message'].textContent).toContain('uncertain');
    } finally {
      digestSpy.mockRestore();
    }
  });

  it('renders structured AI evidence repair card with narrow changes disclosure and A -> B -> A delayed guard', async () => {
    const doc = new DomDocument();
    doc.meta.set('workbench-token', 'ai-launch-token');
    for (const [id, tag] of [
      ['workbench-ai', 'section'],
      ['workbench-ai-banner', 'p'],
      ['ai-evidence', 'section'],
      ['ai-mapping-attributions', 'ul'],
      ['ai-discovery-attributions', 'div'],
      ['ai-question-attributions', 'div'],
      ['ai-evidence-warnings', 'ul'],
      ['ai-evidence-review', 'div'],
      ['ai-evidence-status', 'p'],
      ['ai-consent', 'section'],
      ['ai-consent-form', 'form'],
      ['ai-consent-features', 'div'],
      ['ai-consent-recipients', 'div'],
      ['ai-consent-status', 'p'],
      ['ai-revoke-consent', 'button'],
      ['ai-mapping', 'section'],
      ['ai-discovery', 'section'],
      ['ai-verification', 'section'],
      ['ai-question', 'section'],
      ['ai-settings', 'section'],
      ['ai-settings-form', 'form'],
      ['ai-settings-status', 'p'],
      ['ai-settings-notice', 'p'],
      ['ai-enabled-controls', 'div'],
      ['ai-save-preferences', 'button'],
      ['ai-keys', 'div'],
      ['ai-generator-config', 'div'],
      ['ai-screener-config', 'div'],
      ['ai-probes', 'div'],
      ['ai-prepare-probes', 'button'],
      ['ai-probe-status', 'p'],
      ['ai-launch-log', 'button'],
      ['ai-session-log', 'button'],
    ]) {
      doc.register(id, tag);
    }
    const root = new DomElement('main', doc);
    root.querySelector = (selector: string) => doc.querySelector(selector);
    const addConsent = new DomElement('input', doc);
    doc.elements['ai-mapping-attributions'].after = () => undefined;
    doc.elements['ai-consent-form'].reset = () => undefined;
    doc.elements['ai-consent-form'].elements = { authorizer: addConsent, basis: addConsent };
    doc.elements['ai-settings-form'].elements = {
      enabled: new DomElement('input', doc),
      withScreener: new DomElement('input', doc),
      requests: new DomElement('input', doc),
      bodyBytes: new DomElement('input', doc),
      estimatedTokens: new DomElement('input', doc),
    };
    doc.elements['ai-screener-config'].querySelector = () => new DomElement('fieldset', doc);

    const commitSpy = jest.fn(async () => ({ ok: true }));
    let resolveDelayedPreview: (value: unknown) => void = () => undefined;
    let delayNext = false;
    const handleSecret = 'repair-handle-only-token';
    const changesPayload = [{
      id: 'ev_a000000000000001',
      before: { status: 'retired', limitations: '<i>old limit</i>', retiredReason: 'Retired using an earlier Workbench' },
      after: { status: 'active', limitations: '<i>new limit</i>', retiredReason: '' },
    }];
    const fetchMock = jest.fn(async (url: string) => {
      if (url.endsWith('/ai/settings')) {
        return { ok: true, status: 200, json: async () => ({ settings: { enabled: false, caps: { requests: 1, bodyBytes: 1, estimatedTokens: 1 } } }) };
      }
      if (url.endsWith('/ai/repairs/preview')) {
        if (delayNext) {
          return { ok: true, status: 200, json: () => new Promise(resolve => { resolveDelayedPreview = resolve; }) };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true, handle: handleSecret, revision: 2, mode: 'restore_visibility', changes: changesPayload }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    });

    const aiWindow: Record<string, unknown> = { fetch: fetchMock, confirm: () => true };
    const aiSource = readFileSync(require.resolve('../../../../src/blueprint/workbench/ui/ai.js'), 'utf8');
    vm.runInNewContext(aiSource, { document: doc, window: aiWindow });
    const mounted = (aiWindow.WorkbenchAi as { mount: Function }).mount(
      root, 'ai-launch-token', commitSpy, jest.fn(), jest.fn(), jest.fn(),
    );
    await new Promise(resolve => setTimeout(resolve, 0));

    const sessionA = {
      session: { sessionId: 'sess-ai-a', revision: 2 },
      snapshot: { digest: 'a'.repeat(64), generation: 1 },
      mutationEpoch: 0,
      document: { evidence: [{ sourceRef: 'blueprint-ai-verification:v1:ok' }] },
      aiEvidenceWarnings: [
        { kind: 'notes', label: 'Saved AI consent is missing', attribution: { type: 'evidence', id: 'ev_a000000000000001' } },
        { kind: 'visibility', label: 'AI attribution was retired by an earlier Workbench', attribution: { type: 'evidence', id: 'ev_a000000000000001' } },
      ],
    };
    const sessionB = {
      session: { sessionId: 'sess-ai-b', revision: 1 },
      snapshot: { digest: 'e'.repeat(64), generation: 1 },
      mutationEpoch: 0,
      document: { evidence: [{ sourceRef: 'blueprint-ai-verification:v1:ok' }] },
      aiEvidenceWarnings: [],
    };
    mounted.observe(sessionA);

    const buttons = doc.elements['ai-evidence-warnings'].querySelectorAll('button');
    expect(buttons.map(b => b.textContent)).toEqual(['Update AI evidence notes', 'Restore AI attribution visibility']);
    buttons[1].click();
    await new Promise(resolve => setTimeout(resolve, 0));

    const review = doc.elements['ai-evidence-review'];
    const cardText = review.fullText();
    expect(cardText).toContain('Restore AI attribution visibility');
    expect(cardText).toContain('AI attribution was retired by an earlier Workbench');
    expect(cardText).toContain('Attribution ev_a000000000000001');
    expect(cardText).toContain('Status');
    expect(cardText).toContain('Limitations');
    expect(cardText).toContain('Retired reason');
    expect(cardText).toContain('Changed');
    expect(cardText).toContain('(empty)');
    expect(cardText).toContain('<i>old limit</i>');
    expect(cardText).toContain('Inspect complete changes');
    expect(cardText).toContain(JSON.stringify(changesPayload, null, 2));
    expect(cardText).not.toContain(handleSecret);
    expect(cardText).not.toContain('ai-launch-token');
    expect(cardText).not.toContain('sess-ai-a');

    // Cancel clears review and triggers 0 commits.
    const cancelBtn = review.querySelectorAll('button').find(b => b.textContent === 'Cancel repair preview')!;
    cancelBtn.click();
    expect(review.children).toHaveLength(0);
    expect(commitSpy).not.toHaveBeenCalled();

    // Delayed response across A -> B -> unchanged A must leave #ai-evidence-review empty and send 0 commits.
    delayNext = true;
    buttons[0].click();
    await new Promise(resolve => setTimeout(resolve, 0));
    mounted.observe(sessionB);
    mounted.observe(sessionA);
    delayNext = false;
    resolveDelayedPreview({ ok: true, handle: handleSecret, revision: 2, mode: 'repair_notes', changes: changesPayload });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(doc.elements['ai-evidence-review'].children).toHaveLength(0);
    expect(commitSpy).not.toHaveBeenCalled();

    // Delayed rejected preview across A -> B -> unchanged A must not overwrite current #ai-evidence-status.
    let rejectPreviewFetch: (err: unknown) => void = () => undefined;
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/ai/repairs/preview')) {
        return await new Promise((_, reject) => { rejectPreviewFetch = reject; });
      }
      return { ok: true, status: 200, json: async () => ({}) };
    });
    doc.elements['ai-evidence-warnings'].querySelectorAll('button')[0].click();
    await new Promise(resolve => setTimeout(resolve, 0));
    mounted.observe(sessionB);
    mounted.observe(sessionA);
    doc.elements['ai-evidence-status'].textContent = 'Clean status before race';
    rejectPreviewFetch(new Error('delayed rejection'));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(doc.elements['ai-evidence-status'].textContent).toBe('Clean status before race');
    expect(doc.elements['ai-evidence-review'].children).toHaveLength(0);
    expect(commitSpy).not.toHaveBeenCalled();

    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/ai/repairs/preview')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, handle: handleSecret, revision: 2, mode: 'restore_visibility', changes: changesPayload }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    });

    // Apply on current preview invokes commitEvidenceRepair once with reviewed handle & snapshot.
    doc.elements['ai-evidence-warnings'].querySelectorAll('button')[1].click();
    await new Promise(resolve => setTimeout(resolve, 0));
    const applyBtn = doc.elements['ai-evidence-review'].querySelectorAll('button').find(b => b.textContent === 'Apply this repair')!;
    applyBtn.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(commitSpy).toHaveBeenCalledTimes(1);
    expect(commitSpy).toHaveBeenCalledWith(handleSecret, sessionA.snapshot);
    expect(doc.elements['ai-evidence-status'].textContent).toBe('Repair applied. Freeze a new baseline when ready to export.');
  });

  it('does not misreport an ordinary edit 503 as a repair failure when a held digest resolves or rejects', async () => {
    for (const mode of ['discard_resolve', 'cancel_resolve', 'cancel_reject'] as const) {
      let finishDigest: (v: ArrayBuffer) => void = () => undefined;
      let rejectDigest: (err: unknown) => void = () => undefined;
      let delayDigest = false;
      const digestSpy = jest.spyOn(crypto.subtle, 'digest').mockImplementation(
        () => (delayDigest
          ? new Promise<ArrayBuffer>((resolve, reject) => {
            finishDigest = resolve;
            rejectDigest = reject;
          })
          : Promise.resolve(new ArrayBuffer(32))),
      );
      const fetcher = jest.fn(async () => ({ ok: false, status: 503, json: async () => ({ ok: false }) }));
      try {
        const { doc, lifecycle } = mountAppHarness(fetcher);
        lifecycle.activate({
          session: { sessionId: `sess-${mode}`, revision: 1, dirty: false },
          snapshot: { digest: 'a'.repeat(64), generation: 0 },
          releaseGuard: 'b'.repeat(64),
          mutationEpoch: 0,
          document: { revision: { number: 1 }, context: { purpose: 'Long original purpose text before repair' } },
        });

        doc.elements['readiness-list'].dispatchEvent({ type: 'workbench-repair' });
        doc.elements['repair-path'].value = 'context.purpose';
        doc.elements['repair-value'].value = 'Short';
        doc.elements['repair-value'].dispatchEvent({ type: 'input' });
        doc.elements['repair-preview-button'].click();
        delayDigest = true;
        doc.elements['repair-confirm'].click();

        if (mode === 'discard_resolve') {
          doc.elements['discard-pending'].click();
        } else {
          doc.elements['repair-cancel'].click();
        }

        lifecycle.setPending('title', 'Ordinary edit hitting 503');
        await lifecycle.editContext();
        expect(lifecycle.state().mutationUncertain).toBe(true);
        const marker = `Ordinary 503 (${mode})`;
        doc.elements['status'].textContent = marker;

        delayDigest = false;
        if (mode === 'cancel_reject') {
          rejectDigest(new Error('digest failed'));
        } else {
          finishDigest(new ArrayBuffer(32));
        }
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(doc.elements['status'].textContent).toBe(marker);
        expect(fetcher).toHaveBeenCalledTimes(1);
      } finally {
        digestSpy.mockRestore();
      }
    }
  });

  it('preserves prior ordinary-edit or session-release warnings across Apply and Cancel', async () => {
    const fetcher = jest.fn(async (url: string) => {
      if (url === '/api/workbench/session/edit' || url === '/api/workbench/session/release') {
        return { ok: false, status: 503, json: async () => ({ ok: false }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    });
    const { doc, lifecycle } = mountAppHarness(fetcher);
    lifecycle.activate({
      session: { sessionId: 'sess-prior-warn', revision: 1, dirty: false },
      snapshot: { digest: 'a'.repeat(64), generation: 0 },
      releaseGuard: 'b'.repeat(64),
      mutationEpoch: 0,
      document: { revision: { number: 1 }, context: { purpose: 'Long original purpose text before repair' } },
    });

    // Ordinary edit 503 happens BEFORE Apply; clicking Apply must preserve prior #status and report blocked-before-submission in #repair-message.
    lifecycle.setPending('title', 'Ordinary edit failing');
    await lifecycle.editContext();
    expect(lifecycle.state().mutationUncertain).toBe(true);
    doc.elements['status'].textContent = 'Edit outcome is uncertain; your input was kept.';

    doc.elements['readiness-list'].dispatchEvent({ type: 'workbench-repair' });
    doc.elements['repair-path'].value = 'context.purpose';
    doc.elements['repair-value'].value = 'Short';
    doc.elements['repair-value'].dispatchEvent({ type: 'input' });
    doc.elements['repair-preview-button'].click();
    await doc.elements['repair-confirm'].listeners.click[0]();

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(doc.elements['status'].textContent).toBe('Edit outcome is uncertain; your input was kept.');
    expect(doc.elements['repair-message'].textContent).toContain('not submitted');
    expect(doc.elements['repair-message'].textContent).toContain('uncertain');

    // Release 503 (releaseUncertain) with open repair draft -> Cancel must preserve release warning while exposing #reopen-repair.
    const { doc: docRel, lifecycle: lifeRel } = mountAppHarness(fetcher);
    lifeRel.activate({
      session: { sessionId: 'sess-release-warn', revision: 1, dirty: false },
      snapshot: { digest: 'a'.repeat(64), generation: 0 },
      releaseGuard: 'b'.repeat(64),
      mutationEpoch: 0,
      document: { revision: { number: 1 }, context: { purpose: 'Long original purpose text before repair' } },
    });
    docRel.elements['readiness-list'].dispatchEvent({ type: 'workbench-repair' });
    docRel.elements['repair-path'].value = 'context.purpose';
    docRel.elements['repair-value'].value = 'Short';
    docRel.elements['repair-value'].dispatchEvent({ type: 'input' });
    await docRel.elements['discard-session'].listeners.click[0]();
    expect(lifeRel.state().releaseUncertain).toBe(true);
    const releaseWarning = docRel.elements['status'].textContent;
    expect(releaseWarning).toContain('Session release could not be confirmed');

    docRel.elements['repair-cancel'].click();
    expect(docRel.elements['reopen-repair'].hidden).toBe(false);
    expect(docRel.elements['status'].textContent).toBe(releaseWarning);
  });

  it('disables repair controls during session release and surfaces definite or uncertain dispatched POST failures', async () => {
    // 1) Release in flight disables #repair-value & #repair-path and reverts rejected switching edits cleanly.
    let finishRelease: (value: unknown) => void = () => undefined;
    const relFetcher = jest.fn(
      () => new Promise(resolve => { finishRelease = resolve; }),
    );
    const { doc: docRel, lifecycle: lifeRel } = mountAppHarness(relFetcher);
    lifeRel.activate({
      session: { sessionId: 'sess-rel-lock', revision: 1, dirty: false },
      snapshot: { digest: 'a'.repeat(64), generation: 0 },
      releaseGuard: 'b'.repeat(64),
      mutationEpoch: 0,
      document: { revision: { number: 1 }, context: { purpose: 'Long original purpose text before repair' } },
    });
    docRel.elements['readiness-list'].dispatchEvent({ type: 'workbench-repair' });
    docRel.elements['repair-path'].value = 'context.purpose';
    docRel.elements['repair-value'].value = 'draft one';
    docRel.elements['repair-value'].dispatchEvent({ type: 'input' });

    docRel.elements['discard-session'].click();
    expect(docRel.elements['discard-session'].disabled).toBe(true);
    expect(docRel.elements['discard-pending'].disabled).toBe(true);
    expect(docRel.elements['repair-cancel'].disabled).toBe(true);
    expect(docRel.elements['repair-value'].disabled).toBe(true);
    expect(docRel.elements['repair-path'].disabled).toBe(true);
    docRel.elements['status'].textContent = 'Release in flight status';
    // #repair-cancel and #discard-pending must also ignore synthetic clicks while transition lock is held.
    docRel.elements['repair-cancel'].click();
    docRel.elements['discard-pending'].click();
    expect(docRel.elements['repair-panel'].hidden).toBe(false);
    expect(docRel.elements['status'].textContent).toBe('Release in flight status');
    // A second release attempt while the first is pending must keep controls locked and send 0 extra requests.
    docRel.elements['discard-session'].click();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(relFetcher).toHaveBeenCalledTimes(1);
    expect(docRel.elements['repair-value'].disabled).toBe(true);
    expect(docRel.elements['repair-path'].disabled).toBe(true);
    expect(docRel.elements['repair-cancel'].disabled).toBe(true);
    expect(docRel.elements['discard-pending'].disabled).toBe(true);
    // Even synthetic input/change events fired while disabled/switching must keep 'draft one' and 'context.purpose'.
    docRel.elements['repair-path'].value = 'context.title';
    docRel.elements['repair-path'].dispatchEvent({ type: 'change' });
    docRel.elements['repair-value'].value = 'draft two';
    docRel.elements['repair-value'].dispatchEvent({ type: 'input' });
    expect(docRel.elements['repair-path'].value).toBe('context.purpose');
    expect(docRel.elements['repair-value'].value).toBe('draft one');

    finishRelease({ ok: false, status: 409, json: async () => ({ ok: false, error: 'session_changed' }) });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(docRel.elements['discard-session'].disabled).toBe(false);
    expect(docRel.elements['discard-pending'].disabled).toBe(false);
    expect(docRel.elements['repair-cancel'].disabled).toBe(false);
    expect(docRel.elements['repair-value'].disabled).toBe(false);
    docRel.elements['repair-cancel'].click();
    docRel.elements['reopen-repair'].click();
    expect(docRel.elements['repair-path'].value).toBe('context.purpose');
    expect(docRel.elements['repair-value'].value).toBe('draft one');

    // 2) Typing after Apply while POST returns 409 repair_blocker_present still reports refusal in #status without losing newer typing.
    let finishPost: (value: unknown) => void = () => undefined;
    let signalBlockerPostStarted: () => void = () => undefined;
    const blockerPostStarted = new Promise<void>(resolve => { signalBlockerPostStarted = resolve; });
    const blockerFetcher = jest.fn(
      () => {
        signalBlockerPostStarted();
        return new Promise(resolve => { finishPost = resolve; });
      },
    );
    const { doc: docBlk, lifecycle: lifeBlk } = mountAppHarness(blockerFetcher);
    lifeBlk.activate({
      session: { sessionId: 'sess-blk', revision: 1, dirty: false },
      snapshot: { digest: 'a'.repeat(64), generation: 0 },
      releaseGuard: 'b'.repeat(64),
      mutationEpoch: 0,
      document: { revision: { number: 1 }, context: { purpose: 'Long original purpose text before repair' } },
    });
    docBlk.elements['readiness-list'].dispatchEvent({ type: 'workbench-repair' });
    docBlk.elements['repair-path'].value = 'context.purpose';
    docBlk.elements['repair-value'].value = 'Short';
    docBlk.elements['repair-value'].dispatchEvent({ type: 'input' });
    docBlk.elements['repair-preview-button'].click();
    const confirmDone = docBlk.elements['repair-confirm'].listeners.click[0]();
    await blockerPostStarted;
    expect(blockerFetcher).toHaveBeenCalledTimes(1);

    docBlk.elements['repair-value'].value = 'Newer typed draft';
    docBlk.elements['repair-value'].dispatchEvent({ type: 'input' });
    finishPost({ ok: false, status: 409, json: async () => ({ ok: false, error: 'repair_blocker_present' }) });
    await confirmDone;

    expect(docBlk.elements['status'].textContent).toContain('staged save or import');
    expect(docBlk.elements['repair-value'].value).toBe('Newer typed draft');
    expect(lifeBlk.state().pending['repair.value']).toBe('Newer typed draft');

    // 3) Dispatched repair POST returning 503 with error: 'session_changed' marks mutationUncertain and reports repair uncertainty.
    const uncertainFetcher = jest.fn(async () => ({
      ok: false,
      status: 503,
      json: async () => ({ ok: false, error: 'session_changed' }),
    }));
    const { doc: docUnc, lifecycle: lifeUnc } = mountAppHarness(uncertainFetcher);
    lifeUnc.activate({
      session: { sessionId: 'sess-503-str', revision: 1, dirty: false },
      snapshot: { digest: 'a'.repeat(64), generation: 0 },
      releaseGuard: 'b'.repeat(64),
      mutationEpoch: 0,
      document: { revision: { number: 1 }, context: { purpose: 'Long original purpose text before repair' } },
    });
    docUnc.elements['readiness-list'].dispatchEvent({ type: 'workbench-repair' });
    docUnc.elements['repair-path'].value = 'context.purpose';
    docUnc.elements['repair-value'].value = 'Short';
    docUnc.elements['repair-value'].dispatchEvent({ type: 'input' });
    docUnc.elements['repair-preview-button'].click();
    await docUnc.elements['repair-confirm'].listeners.click[0]();

    expect(uncertainFetcher).toHaveBeenCalledTimes(1);
    expect(lifeUnc.state().mutationUncertain).toBe(true);
    expect(docUnc.elements['status'].textContent).toContain('The repair outcome is uncertain');
    expect(docUnc.elements['repair-message'].textContent).toContain('The repair outcome is uncertain');

    // 4) Credential-bearing pending repair draft must never expose #reopen-repair or re-populate #repair-value.
    for (const secret of ['launch-secret-token', 'sess-cred-reopen']) {
      const credFetcher = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }));
      const { doc: docCred, lifecycle: lifeCred } = mountAppHarness(credFetcher);
      lifeCred.activate({
        session: { sessionId: 'sess-cred-reopen', revision: 1, dirty: false },
        snapshot: { digest: 'a'.repeat(64), generation: 0 },
        releaseGuard: 'b'.repeat(64),
        mutationEpoch: 0,
        document: { revision: { number: 1 }, context: { purpose: 'Long original purpose text before repair' } },
      });
      docCred.elements['readiness-list'].dispatchEvent({ type: 'workbench-repair' });
      docCred.elements['repair-value'].value = `prefix ${secret} suffix`;
      docCred.elements['repair-value'].dispatchEvent({ type: 'input' });
      docCred.elements['repair-cancel'].click();

      expect(docCred.elements['repair-panel'].hidden).toBe(true);
      expect(docCred.elements['reopen-repair'].hidden).toBe(true);
      expect(docCred.elements['clear-repair-draft'].hidden).toBe(false);
      expect(docCred.elements['status'].textContent).toContain('Clear repair draft');
      docCred.elements['readiness-list'].dispatchEvent({ type: 'workbench-repair' });
      expect(docCred.elements['repair-value'].value).toBe('');
      expect(docCred.elements['reopen-repair'].hidden).toBe(true);
      expect(docCred.elements['clear-repair-draft'].hidden).toBe(true);
      docCred.elements['repair-cancel'].click();
      expect(docCred.elements['clear-repair-draft'].hidden).toBe(false);
      docCred.elements['clear-repair-draft'].click();
      expect(docCred.elements['clear-repair-draft'].hidden).toBe(true);
      expect(lifeCred.state().pending['repair.value']).toBeUndefined();
      expect(docCred.elements['status'].textContent).toContain('Repair draft cleared');
    }

    // 5) Open-panel Apply completion must withhold an in-progress credential draft from #repair-value, guide to Clear repair draft without clobbering pending['repair.value'], and clear cleanly on #clear-repair-draft.
    let finishApplyOpen: (v: unknown) => void = () => undefined;
    let signalOpenPost: () => void = () => undefined;
    const openPostStarted = new Promise<void>(resolve => { signalOpenPost = resolve; });
    const openFetcher = jest.fn(() => {
      signalOpenPost();
      return new Promise(resolve => { finishApplyOpen = resolve; });
    });
    const { doc: docOpenCred, lifecycle: lifeOpenCred } = mountAppHarness(openFetcher);
    lifeOpenCred.activate({
      session: { sessionId: 'sess-open-cred', revision: 1, dirty: false },
      snapshot: { digest: 'a'.repeat(64), generation: 0 },
      releaseGuard: 'b'.repeat(64),
      mutationEpoch: 0,
      document: { revision: { number: 1 }, context: { title: 'Long existing title value', purpose: 'Long original purpose text before repair' } },
    });
    docOpenCred.elements['readiness-list'].dispatchEvent({ type: 'workbench-repair' });
    docOpenCred.elements['repair-path'].value = 'context.purpose';
    docOpenCred.elements['repair-value'].value = 'Short';
    docOpenCred.elements['repair-value'].dispatchEvent({ type: 'input' });
    docOpenCred.elements['repair-preview-button'].click();
    const openDone = docOpenCred.elements['repair-confirm'].listeners.click[0]();
    await openPostStarted;

    docOpenCred.elements['repair-path'].value = 'context.title';
    docOpenCred.elements['repair-path'].dispatchEvent({ type: 'change' });
    docOpenCred.elements['repair-value'].value = 'secret sess-open-cred text';
    docOpenCred.elements['repair-value'].dispatchEvent({ type: 'input' });
    finishApplyOpen({
      ok: true, status: 200,
      json: async () => ({
        ok: true, session: { sessionId: 'sess-open-cred', revision: 2, dirty: true },
        snapshot: { digest: 'c'.repeat(64), generation: 1 }, releaseGuard: 'd'.repeat(64), mutationEpoch: 0,
        document: { revision: { number: 2 }, context: { title: 'Long existing title value', purpose: 'Short' } },
      }),
    });
    await openDone;
    expect(docOpenCred.elements['repair-value'].value).toBe('');
    expect(docOpenCred.elements['repair-message'].textContent).toContain('credentials');
    expect(docOpenCred.elements['repair-message'].textContent).toContain('Clear repair draft');
    expect(lifeOpenCred.state().pending['repair.value']).toBe('secret sess-open-cred text');
    docOpenCred.elements['repair-preview-button'].click();
    expect(docOpenCred.elements['repair-preview'].hidden).toBe(true);
    expect(docOpenCred.elements['repair-message'].textContent).toContain('Clear repair draft');
    expect(lifeOpenCred.state().pending['repair.value']).toBe('secret sess-open-cred text');
    docOpenCred.elements['repair-cancel'].click();
    expect(docOpenCred.elements['reopen-repair'].hidden).toBe(true);
    expect(docOpenCred.elements['clear-repair-draft'].hidden).toBe(false);
    docOpenCred.elements['clear-repair-draft'].click();
    expect(lifeOpenCred.state().pending['repair.value']).toBeUndefined();

    // Same-text other-field draft restored after Cancel during POST must announce Reopen repair draft.
    let finishSameText: (v: unknown) => void = () => undefined;
    let signalSamePost: () => void = () => undefined;
    const samePostStarted = new Promise<void>(resolve => { signalSamePost = resolve; });
    const sameFetcher = jest.fn(() => {
      signalSamePost();
      return new Promise(resolve => { finishSameText = resolve; });
    });
    const { doc: docSame, lifecycle: lifeSame } = mountAppHarness(sameFetcher);
    lifeSame.activate({
      session: { sessionId: 'sess-same-reopen', revision: 1, dirty: false },
      snapshot: { digest: 'a'.repeat(64), generation: 0 },
      releaseGuard: 'b'.repeat(64),
      mutationEpoch: 0,
      document: { revision: { number: 1 }, context: { title: 'Long existing title value', purpose: 'Long original purpose text before repair' } },
    });
    docSame.elements['readiness-list'].dispatchEvent({ type: 'workbench-repair' });
    docSame.elements['repair-path'].value = 'context.purpose';
    docSame.elements['repair-value'].value = 'Short';
    docSame.elements['repair-value'].dispatchEvent({ type: 'input' });
    docSame.elements['repair-preview-button'].click();
    const sameDone = docSame.elements['repair-confirm'].listeners.click[0]();
    await samePostStarted;

    docSame.elements['repair-path'].value = 'context.title';
    docSame.elements['repair-path'].dispatchEvent({ type: 'change' });
    docSame.elements['repair-cancel'].click();
    finishSameText({
      ok: true, status: 200,
      json: async () => ({
        ok: true, session: { sessionId: 'sess-same-reopen', revision: 2, dirty: true },
        snapshot: { digest: 'c'.repeat(64), generation: 1 }, releaseGuard: 'd'.repeat(64), mutationEpoch: 0,
        document: { revision: { number: 2 }, context: { title: 'Long existing title value', purpose: 'Short' } },
      }),
    });
    await sameDone;
    expect(docSame.elements['reopen-repair'].hidden).toBe(false);
    expect(docSame.elements['clear-repair-draft'].hidden).toBe(true);
    expect(docSame.elements['status'].textContent).toContain('Reopen repair draft');
    docSame.elements['reopen-repair'].click();
    expect(docSame.elements['repair-path'].value).toBe('context.title');
    expect(docSame.elements['repair-value'].value).toBe('Short');
  });

  it('clears a withheld credential repair draft via #clear-repair-draft even on a reviewLocked large session without dropping unrelated pending input', async () => {
    const largeNotes = 'L'.repeat(50000);
    const largeServerPayload = {
      ok: true, session: { sessionId: 'sess-large-cred', revision: 2, dirty: true },
      snapshot: { digest: 'c'.repeat(64), generation: 1 }, releaseGuard: 'd'.repeat(64), mutationEpoch: 0,
      releaseReview: { technicalChecks: {}, contractValidation: null, pendingImport: null, pendingSave: null },
      document: {
        revision: { number: 2 },
        context: { title: 'Long existing title value', purpose: 'Short' },
        discovery: { interviewNotes: largeNotes },
      },
    };
    let finishLargeApply: (v: unknown) => void = () => undefined;
    let signalLargePost: () => void = () => undefined;
    const largePostStarted = new Promise<void>(resolve => { signalLargePost = resolve; });
    const largeFetcher = jest.fn((url: string, init?: { method?: string }) => {
      if (init?.method === 'GET' || !init?.method) {
        return Promise.resolve({ ok: true, status: 200, json: async () => largeServerPayload });
      }
      signalLargePost();
      return new Promise(resolve => { finishLargeApply = resolve; });
    });
    const { doc, lifecycle } = mountAppHarness(largeFetcher);
    lifecycle.activate({
      session: { sessionId: 'sess-large-cred', revision: 1, dirty: false },
      snapshot: { digest: 'a'.repeat(64), generation: 0 },
      releaseGuard: 'b'.repeat(64),
      mutationEpoch: 0,
      document: {
        revision: { number: 1 },
        context: { title: 'Long existing title value', purpose: 'Long original purpose text before repair' },
        discovery: { interviewNotes: largeNotes },
      },
    });
    expect(lifecycle.state().releaseReviewIsLarge).toBe(true);

    // Unrelated pending input on a large session where reviewLocked() blocks discardPending().
    lifecycle.setPending('title', 'Keep me');
    expect(lifecycle.discardPending()).toBe(false);

    // Dismissed repair panel during in-flight Apply #1 with a credential draft on another field.
    doc.elements['readiness-list'].dispatchEvent({ type: 'workbench-repair' });
    doc.elements['repair-path'].value = 'context.purpose';
    doc.elements['repair-value'].value = 'Short';
    doc.elements['repair-value'].dispatchEvent({ type: 'input' });
    doc.elements['repair-preview-button'].click();
    const applyDone = doc.elements['repair-confirm'].listeners.click[0]();
    await largePostStarted;

    doc.elements['repair-path'].value = 'discovery.interviewNotes';
    doc.elements['repair-path'].dispatchEvent({ type: 'change' });
    doc.elements['repair-value'].value = 'leak launch-secret-token here';
    doc.elements['repair-value'].dispatchEvent({ type: 'input' });
    doc.elements['repair-cancel'].click();

    // P2: While Apply POST is still in flight, Clear repair draft is visible but disabled.
    expect(doc.elements['clear-repair-draft'].hidden).toBe(false);
    expect(doc.elements['clear-repair-draft'].disabled).toBe(true);
    expect(doc.elements['status'].textContent).toContain('once it finishes');
    doc.elements['clear-repair-draft'].click();
    expect(lifecycle.state().pending['repair.value']).toBe('leak launch-secret-token here');

    finishLargeApply({ ok: true, status: 200, json: async () => largeServerPayload });
    await applyDone;

    expect(doc.elements['repair-panel'].hidden).toBe(true);
    expect(doc.elements['reopen-repair'].hidden).toBe(true);
    expect(doc.elements['clear-repair-draft'].hidden).toBe(false);
    expect(doc.elements['clear-repair-draft'].disabled).toBe(false);
    expect(doc.elements['status'].textContent).toContain('Clear repair draft');
    expect(doc.elements['status'].textContent).not.toContain('discard unsubmitted input');
    expect(lifecycle.discardPending()).toBe(false);

    // P1a + P2: Inspecting on a reviewLocked large session does not offer discard unsubmitted input or lock #context-section,
    // AND holding inspection open disables #clear-repair-draft while busy=true then re-enables on settlement.
    let finishInspect: (v: unknown) => void = () => undefined;
    largeFetcher.mockImplementationOnce(() => new Promise(resolve => { finishInspect = resolve; }));
    const inspectPromise = doc.elements['inspect-session'].listeners.click[0]();
    expect(lifecycle.state().busy).toBe(true);
    expect(doc.elements['clear-repair-draft'].hidden).toBe(false);
    expect(doc.elements['clear-repair-draft'].disabled).toBe(true);
    doc.elements['clear-repair-draft'].click();
    expect(lifecycle.state().pending['repair.value']).toBe('leak launch-secret-token here');
    finishInspect({ ok: true, status: 200, json: async () => largeServerPayload });
    await inspectPromise;
    expect(lifecycle.hasCredentialInRenderPayload()).toBe(false);
    expect(doc.elements['context-section'].hidden).toBe(false);
    expect(doc.elements['clear-repair-draft'].hidden).toBe(false);
    expect(doc.elements['clear-repair-draft'].disabled).toBe(false);
    expect(lifecycle.state().largeReviewAvailable).toBe(false);
    expect(lifecycle.state().releaseReviewCandidateText).toBe('');
    expect(doc.elements['status'].textContent).toContain('Clear repair draft');
    expect(doc.elements['status'].textContent).not.toContain('discard unsubmitted input');

    doc.elements['clear-repair-draft'].click();

    expect(doc.elements['clear-repair-draft'].hidden).toBe(true);
    expect(doc.elements['reopen-repair'].hidden).toBe(true);
    expect(lifecycle.state().pending['repair.value']).toBeUndefined();
    expect(lifecycle.state().pending['title']).toBe('Keep me');
    expect(doc.elements['status'].textContent).toContain('Repair draft cleared');

    // Subsequent inspection proceeds normally now that the credential repair draft is gone.
    await doc.elements['inspect-session'].listeners.click[0]();
    expect(lifecycle.state().largeReviewAvailable).toBe(true);
  });

  it('withholds review candidates when inspecting a small session with a credential repair draft, while locking down on server-body credentials even with empty pending input', async () => {
    let serverPurpose = 'Clean server purpose';
    const fetcher = jest.fn(async () => ({
      ok: true, status: 200,
      json: async () => ({
        ok: true,
        session: { sessionId: 'sess-small-insp', revision: 2, dirty: false },
        snapshot: { digest: 'c'.repeat(64), generation: 1 },
        releaseGuard: 'd'.repeat(64),
        mutationEpoch: 0,
        releaseReview: { technicalChecks: {}, contractValidation: null, pendingImport: null, pendingSave: null },
        document: { revision: { number: 2 }, context: { purpose: serverPurpose } },
      }),
    }));
    const { doc, lifecycle } = mountAppHarness(fetcher);
    lifecycle.activate({
      session: { sessionId: 'sess-small-insp', revision: 1, dirty: false },
      snapshot: { digest: 'a'.repeat(64), generation: 0 },
      releaseGuard: 'b'.repeat(64),
      mutationEpoch: 0,
      document: { revision: { number: 1 }, context: { purpose: 'Long original purpose text before repair' } },
    });

    doc.elements['readiness-list'].dispatchEvent({ type: 'workbench-repair' });
    doc.elements['repair-value'].value = 'leak launch-secret-token small';
    doc.elements['repair-value'].dispatchEvent({ type: 'input' });
    doc.elements['repair-cancel'].click();

    // P1b: Clean server response must not serialize the withheld credential draft into #release-state-review.
    await doc.elements['inspect-session'].listeners.click[0]();
    expect(lifecycle.hasCredentialInRenderPayload()).toBe(false);
    expect(doc.elements['context-section'].hidden).toBe(false);
    expect(doc.elements['release-state-review'].textContent).toBe('');
    expect(lifecycle.state().releaseReviewCandidateText).toBe('');
    expect(doc.elements['clear-repair-draft'].hidden).toBe(false);

    // P2 #1: Clear the pending draft first, then test server-body credential alone (empty pending input).
    doc.elements['clear-repair-draft'].click();
    expect(lifecycle.state().pending).toEqual({});
    serverPurpose = 'Compromised launch-secret-token value';
    await doc.elements['inspect-session'].listeners.click[0]();
    expect(lifecycle.hasCredentialInRenderPayload()).toBe(true);
    expect(lifecycle.state().releaseReviewCandidateText).toBe('');
    expect(lifecycle.adoptReleaseReview()).toBe(false);
    expect(doc.elements['context-section'].hidden).toBe(true);
    expect(doc.elements['status'].textContent).toContain('Restart the workbench');
  });

  it('updates status text when clearing a credential repair draft during a conflict without leaving stale Clear guidance', async () => {
    const fetcher = jest.fn(async (url: string) => {
      if (url.endsWith('/session/edit')) {
        return {
          ok: false, status: 409,
          json: async () => ({
            ok: false, error: 'session_changed',
            releaseGuard: 'e'.repeat(64), releaseStateFingerprint: 'f'.repeat(64),
          }),
        };
      }
      return {
        ok: true, status: 200,
        json: async () => ({
          ok: true,
          session: { sessionId: 'sess-conflict-clear', revision: 2, dirty: false },
          snapshot: { digest: 'c'.repeat(64), generation: 1 },
          releaseGuard: 'd'.repeat(64),
          mutationEpoch: 0,
          releaseReview: { technicalChecks: {}, contractValidation: null, pendingImport: null, pendingSave: null },
          document: { revision: { number: 2 }, context: { purpose: 'Server purpose' } },
        }),
      };
    });
    const { doc, lifecycle } = mountAppHarness(fetcher);
    lifecycle.activate({
      session: { sessionId: 'sess-conflict-clear', revision: 1, dirty: false },
      snapshot: { digest: 'a'.repeat(64), generation: 0 },
      releaseGuard: 'b'.repeat(64),
      mutationEpoch: 0,
      document: { revision: { number: 1 }, context: { purpose: 'Long original purpose text before repair' } },
    });

    lifecycle.setPending('title', 'Stale edit');
    await lifecycle.editContext();
    expect(lifecycle.state().conflict).toBe(true);

    doc.elements['readiness-list'].dispatchEvent({ type: 'workbench-repair' });
    doc.elements['repair-value'].value = 'leak launch-secret-token conflict';
    doc.elements['repair-value'].dispatchEvent({ type: 'input' });
    doc.elements['repair-cancel'].click();

    await doc.elements['inspect-session'].listeners.click[0]();
    expect(doc.elements['status'].textContent).toContain('Clear repair draft');
    expect(doc.elements['clear-repair-draft'].hidden).toBe(false);

    doc.elements['clear-repair-draft'].click();
    expect(lifecycle.state().pending['repair.value']).toBeUndefined();
    expect(doc.elements['clear-repair-draft'].hidden).toBe(true);
    expect(doc.elements['status'].textContent).toContain('Repair draft cleared');
    expect(doc.elements['status'].textContent).toContain('Check the server session again');
    expect(doc.elements['conflict-guidance'].textContent).toContain('Editing is blocked');
  });

  it('disables #clear-repair-draft during held clearEvidence and fenceRecovery requests and updates post-fence status when clearing', async () => {
    let finishEvidence: (v: unknown) => void = () => undefined;
    let finishFence: (v: unknown) => void = () => undefined;
    let editShouldFail = false;
    const fetcher = jest.fn(async (url: string) => {
      if (url.endsWith('/session/edit') && editShouldFail) throw new Error('lost response');
      if (url.endsWith('/clear-evidence')) return new Promise(resolve => { finishEvidence = resolve; });
      if (url.endsWith('/recovery-fence')) return new Promise(resolve => { finishFence = resolve; });
      return {
        ok: true, status: 200,
        json: async () => ({
          ok: true,
          session: { sessionId: 'sess-busy-fence', revision: 1, dirty: false },
          snapshot: { digest: 'a'.repeat(64), generation: 0 },
          releaseGuard: 'b'.repeat(64),
          mutationEpoch: 0,
          releaseReview: { technicalChecks: { m1: { passed: true } }, contractValidation: null, pendingImport: null, pendingSave: null },
          document: { revision: { number: 1 }, context: { purpose: 'Long original purpose text before repair' } },
        }),
      };
    });
    const { doc, lifecycle } = mountAppHarness(fetcher);
    lifecycle.activate({
      session: { sessionId: 'sess-busy-fence', revision: 1, dirty: false },
      snapshot: { digest: 'a'.repeat(64), generation: 0 },
      releaseGuard: 'b'.repeat(64),
      mutationEpoch: 0,
      releaseReview: { technicalChecks: { m1: { passed: true } }, contractValidation: null, pendingImport: null, pendingSave: null },
      document: { revision: { number: 1 }, context: { purpose: 'Long original purpose text before repair' } },
    });

    doc.elements['readiness-list'].dispatchEvent({ type: 'workbench-repair' });
    doc.elements['repair-value'].value = 'leak launch-secret-token busy';
    doc.elements['repair-value'].dispatchEvent({ type: 'input' });
    doc.elements['repair-cancel'].click();
    expect(doc.elements['clear-repair-draft'].hidden).toBe(false);
    expect(doc.elements['clear-repair-draft'].disabled).toBe(false);

    // P2 #1: Held clearEvidence must immediately disable #clear-repair-draft.
    const evidencePromise = lifecycle.clearEvidence();
    expect(lifecycle.state().busy).toBe(true);
    expect(doc.elements['clear-repair-draft'].disabled).toBe(true);
    doc.elements['clear-repair-draft'].click();
    expect(lifecycle.state().pending['repair.value']).toBe('leak launch-secret-token busy');
    finishEvidence({
      ok: true, status: 200,
      json: async () => ({
        ok: true,
        session: { sessionId: 'sess-busy-fence', revision: 1, dirty: false },
        snapshot: { digest: 'a'.repeat(64), generation: 0 },
        releaseGuard: 'b'.repeat(64),
        mutationEpoch: 0,
        releaseReview: { technicalChecks: {}, contractValidation: null, pendingImport: null, pendingSave: null },
        document: { revision: { number: 1 }, context: { purpose: 'Long original purpose text before repair' } },
      }),
    });
    await evidencePromise;
    expect(doc.elements['clear-repair-draft'].disabled).toBe(false);

    // Trigger uncertain edit, then hold fenceRecovery open.
    lifecycle.setPending('title', 'Uncertain edit');
    editShouldFail = true;
    await lifecycle.editContext();
    expect(lifecycle.state().mutationUncertain).toBe(true);

    const fencePromise = lifecycle.fenceRecovery();
    expect(lifecycle.state().busy).toBe(true);
    expect(doc.elements['clear-repair-draft'].disabled).toBe(true);
    doc.elements['clear-repair-draft'].click();
    expect(lifecycle.state().pending['repair.value']).toBe('leak launch-secret-token busy');
    finishFence({ ok: true, status: 200, json: async () => ({ ok: true, mutationEpoch: 1 }) });
    await fencePromise;
    expect(lifecycle.state().recoveryFenced).toBe(true);
    expect(doc.elements['clear-repair-draft'].disabled).toBe(false);

    // P2 #2: Inspect post-fence (reports Clear repair draft), then clear and check updated status + preserved uncertainty.
    await doc.elements['inspect-session'].listeners.click[0]();
    expect(doc.elements['status'].textContent).toContain('Clear repair draft');

    doc.elements['clear-repair-draft'].click();
    expect(lifecycle.state().pending['repair.value']).toBeUndefined();
    expect(doc.elements['clear-repair-draft'].hidden).toBe(true);
    expect(doc.elements['status'].textContent).toContain('Repair draft cleared');
    expect(doc.elements['status'].textContent).toContain('remains uncertain');
    expect(doc.elements['status'].textContent).toContain('check the server session again');
    expect(doc.elements['status'].textContent).not.toContain('discard unsubmitted input');
    expect(doc.elements['status'].textContent).not.toContain('choose Clear repair draft');
  });

  it('omits discard unsubmitted input from ordinary-draft Cancel and Apply messages on unacknowledged large sessions', async () => {
    const largeNotes = 'L'.repeat(50000);
    let finishApply: (v: unknown) => void = () => undefined;
    let signalPost: () => void = () => undefined;
    const postStarted = new Promise<void>(resolve => { signalPost = resolve; });
    const fetcher = jest.fn(() => {
      signalPost();
      return new Promise(resolve => { finishApply = resolve; });
    });
    const { doc, lifecycle } = mountAppHarness(fetcher);
    lifecycle.activate({
      session: { sessionId: 'sess-large-ordinary', revision: 1, dirty: false },
      snapshot: { digest: 'a'.repeat(64), generation: 0 },
      releaseGuard: 'b'.repeat(64),
      mutationEpoch: 0,
      document: {
        revision: { number: 1 },
        context: { title: 'Long existing title value', purpose: 'Long original purpose text before repair' },
        discovery: { interviewNotes: largeNotes },
      },
    });
    expect(lifecycle.state().releaseReviewIsLarge).toBe(true);
    expect(lifecycle.state().releaseReviewAcknowledged).toBe(false);

    // 1) Ordinary draft Cancel on large session omits 'discard unsubmitted input'.
    doc.elements['readiness-list'].dispatchEvent({ type: 'workbench-repair' });
    doc.elements['repair-value'].value = 'Ordinary short';
    doc.elements['repair-value'].dispatchEvent({ type: 'input' });
    doc.elements['repair-cancel'].click();
    expect(doc.elements['reopen-repair'].hidden).toBe(false);
    expect(doc.elements['status'].textContent).toContain('Reopen repair draft');
    expect(doc.elements['status'].textContent).not.toContain('discard unsubmitted input');

    // 2) Dismissed Apply completion with ordinary other-field draft omits 'discard unsubmitted input'.
    doc.elements['reopen-repair'].click();
    doc.elements['repair-path'].value = 'context.purpose';
    doc.elements['repair-value'].value = 'Short';
    doc.elements['repair-value'].dispatchEvent({ type: 'input' });
    doc.elements['repair-preview-button'].click();
    const applyDismissed = doc.elements['repair-confirm'].listeners.click[0]();
    await postStarted;

    doc.elements['repair-path'].value = 'discovery.interviewNotes';
    doc.elements['repair-path'].dispatchEvent({ type: 'change' });
    doc.elements['repair-value'].value = 'Ordinary notes draft';
    doc.elements['repair-value'].dispatchEvent({ type: 'input' });
    doc.elements['repair-cancel'].click();

    finishApply({
      ok: true, status: 200,
      json: async () => ({
        ok: true, session: { sessionId: 'sess-large-ordinary', revision: 2, dirty: true },
        snapshot: { digest: 'c'.repeat(64), generation: 1 }, releaseGuard: 'd'.repeat(64), mutationEpoch: 0,
        document: {
          revision: { number: 2 },
          context: { title: 'Long existing title value', purpose: 'Short' },
          discovery: { interviewNotes: largeNotes },
        },
      }),
    });
    await applyDismissed;
    expect(doc.elements['status'].textContent).toContain('Reopen repair draft');
    expect(doc.elements['status'].textContent).not.toContain('discard unsubmitted input');

    // 3) Open-panel Apply completion with ordinary other-field draft omits 'discard unsubmitted input'.
    const postStarted2 = new Promise<void>(resolve => { signalPost = resolve; });
    doc.elements['reopen-repair'].click();
    doc.elements['repair-path'].value = 'context.title';
    doc.elements['repair-value'].value = 'Tiny';
    doc.elements['repair-value'].dispatchEvent({ type: 'input' });
    doc.elements['repair-preview-button'].click();
    const applyOpen = doc.elements['repair-confirm'].listeners.click[0]();
    await postStarted2;

    doc.elements['repair-path'].value = 'discovery.interviewNotes';
    doc.elements['repair-path'].dispatchEvent({ type: 'change' });
    doc.elements['repair-value'].value = 'Second ordinary notes draft';
    doc.elements['repair-value'].dispatchEvent({ type: 'input' });

    finishApply({
      ok: true, status: 200,
      json: async () => ({
        ok: true, session: { sessionId: 'sess-large-ordinary', revision: 3, dirty: true },
        snapshot: { digest: 'e'.repeat(64), generation: 2 }, releaseGuard: 'f'.repeat(64), mutationEpoch: 0,
        document: {
          revision: { number: 3 },
          context: { title: 'Tiny', purpose: 'Short' },
          discovery: { interviewNotes: largeNotes },
        },
      }),
    });
    await applyOpen;
    expect(doc.elements['repair-message'].textContent).toContain('Resume your remaining repair draft below');
    expect(doc.elements['repair-message'].textContent).not.toContain('discard unsubmitted input');
  });

  it('omits discard unsubmitted input when Cancel runs while busy or when Apply restore pushes pending over reviewFits', async () => {
    let finishApply: (v: unknown) => void = () => undefined;
    let signalPost: () => void = () => undefined;
    const postStarted = new Promise<void>(resolve => { signalPost = resolve; });
    const fetcher = jest.fn(() => {
      signalPost();
      return new Promise(resolve => { finishApply = resolve; });
    });
    const { doc, lifecycle } = mountAppHarness(fetcher);
    lifecycle.activate({
      session: { sessionId: 'sess-boundary-restore', revision: 1, dirty: false },
      snapshot: { digest: 'a'.repeat(64), generation: 0 },
      releaseGuard: 'b'.repeat(64),
      mutationEpoch: 0,
      document: {
        revision: { number: 1 },
        context: { title: 'Long existing title value', purpose: 'P'.repeat(6000) },
      },
    });
    expect(lifecycle.state().releaseReviewIsLarge).toBe(false);

    const repairText = 'R'.repeat(5000);
    doc.elements['readiness-list'].dispatchEvent({ type: 'workbench-repair' });
    doc.elements['repair-path'].value = 'context.purpose';
    doc.elements['repair-value'].value = repairText;
    doc.elements['repair-value'].dispatchEvent({ type: 'input' });
    doc.elements['repair-preview-button'].click();
    const applyDone = doc.elements['repair-confirm'].listeners.click[0]();
    await postStarted;

    // P3: While below reviewFits budget, switch target field without typing (keeps 5000-char text) and Cancel while busy.
    doc.elements['repair-path'].value = 'context.title';
    doc.elements['repair-path'].dispatchEvent({ type: 'change' });
    doc.elements['repair-cancel'].click();
    expect(lifecycle.state().busy).toBe(true);
    expect(lifecycle.state().releaseReviewIsLarge).toBe(false);
    expect(doc.elements['status'].textContent).toContain('Reopen repair draft');
    expect(doc.elements['status'].textContent).not.toContain('discard unsubmitted input');

    // Add two 20k pending fields so after Apply deletes repair.value (dropping pending under 256 KiB),
    // restoring the 5000-char draft pushes post-restore pending back over the reviewFits budget.
    lifecycle.setPending('title', 'T'.repeat(20000));
    lifecycle.setPending('customerRef', 'C'.repeat(20000));

    // P2: Settling Apply restores the 5000-char draft and pushes pending over 256 KiB budget.
    finishApply({
      ok: true, status: 200,
      json: async () => ({
        ok: true, session: { sessionId: 'sess-boundary-restore', revision: 2, dirty: true },
        snapshot: { digest: 'c'.repeat(64), generation: 1 }, releaseGuard: 'd'.repeat(64), mutationEpoch: 0,
        document: {
          revision: { number: 2 },
          context: { title: 'Long existing title value', purpose: repairText },
        },
      }),
    });
    await applyDone;
    expect(lifecycle.state().releaseReviewIsLarge).toBe(true);
    expect(lifecycle.state().releaseReviewAcknowledged).toBe(false);
    expect(lifecycle.discardPending()).toBe(false);
    expect(doc.elements['status'].textContent).toContain('Reopen repair draft');
    expect(doc.elements['status'].textContent).not.toContain('discard unsubmitted input');
  });

  it('preserves confirmed-missing session discard instructions when clearing a credential repair draft after 404 unknown_session', async () => {
    const fetcher = jest.fn(async (url: string) => {
      if (url.endsWith('/session/edit')) {
        throw new Error('lost repair response');
      }
      if (url.endsWith('/session')) {
        return { ok: false, status: 404, json: async () => ({ ok: false, error: 'unknown_session' }) };
      }
      throw new Error(`Unexpected request to ${url}`);
    });
    const { doc, lifecycle } = mountAppHarness(fetcher);
    lifecycle.activate({
      session: { sessionId: 'sess-missing-clear', revision: 1, dirty: false },
      snapshot: { digest: 'a'.repeat(64), generation: 0 },
      releaseGuard: 'b'.repeat(64),
      mutationEpoch: 0,
      document: {
        revision: { number: 1 },
        context: { purpose: 'Long original purpose text before repair' },
      },
    });

    // Lost ordinary edit sets mutationUncertain=true, then withhold credential draft and inspect -> 404 unknown_session.
    lifecycle.setPending('title', 'Lost edit');
    await lifecycle.editContext();
    expect(lifecycle.state().mutationUncertain).toBe(true);

    doc.elements['readiness-list'].dispatchEvent({ type: 'workbench-repair' });
    doc.elements['repair-value'].value = 'leak launch-secret-token missing';
    doc.elements['repair-value'].dispatchEvent({ type: 'input' });
    doc.elements['repair-cancel'].click();

    await doc.elements['inspect-session'].listeners.click[0]();
    expect(lifecycle.state().sessionMissing).toBe(true);
    expect(doc.elements['status'].textContent).toContain('unavailable');
    expect(doc.elements['clear-repair-draft'].hidden).toBe(false);

    const callsBeforeClear = fetcher.mock.calls.length;
    doc.elements['clear-repair-draft'].click();

    expect(lifecycle.state().pending['repair.value']).toBeUndefined();
    expect(doc.elements['clear-repair-draft'].hidden).toBe(true);
    expect(doc.elements['status'].textContent).toContain('Repair draft cleared');
    expect(doc.elements['status'].textContent).toContain('unavailable');
    expect(doc.elements['status'].textContent).toContain('explicitly discard');
    expect(doc.elements['status'].textContent).toContain('remains uncertain');
    expect(doc.elements['status'].textContent).not.toContain('stays blocked until fenced');

    expect(await lifecycle.discardSession()).toEqual({ ok: true, alreadyGone: true });
    expect(fetcher.mock.calls.length).toBe(callsBeforeClear);
  });

  it('withholds short injected launch tokens, preserves confirmed-404 status on Cancel/Reopen, and skips state() clones during ordinary typing', async () => {
    // 1) Short 2-char token is withheld just like previewRepair rejects it.
    const { doc: docShort, lifecycle: lifeShort } = mountAppHarness(jest.fn(), 'tk');
    lifeShort.activate({
      session: { sessionId: 'sess-short-tok', revision: 1, dirty: false },
      snapshot: { digest: 'a'.repeat(64), generation: 0 },
      releaseGuard: 'b'.repeat(64),
      mutationEpoch: 0,
      document: { revision: { number: 1 }, context: { purpose: 'Long original purpose text before repair' } },
    });
    docShort.elements['readiness-list'].dispatchEvent({ type: 'workbench-repair' });
    docShort.elements['repair-path'].value = 'context.purpose';
    docShort.elements['repair-path'].dispatchEvent({ type: 'change' });
    docShort.elements['repair-value'].value = 'prefix tk suffix';
    docShort.elements['repair-value'].dispatchEvent({ type: 'input' });
    docShort.elements['repair-preview-button'].click();
    expect(docShort.elements['repair-message'].textContent).toContain('credentials');
    docShort.elements['repair-cancel'].click();
    expect(docShort.elements['reopen-repair'].hidden).toBe(true);
    expect(docShort.elements['clear-repair-draft'].hidden).toBe(false);

    // 2) Cancel and Reopen preserve confirmed-404 status, and ordinary typing avoids state() cloning.
    const fetcher = jest.fn(async (url: string) => {
      if (url.endsWith('/session')) return { ok: false, status: 404, json: async () => ({ ok: false, error: 'unknown_session' }) };
      throw new Error(`Unexpected request to ${url}`);
    });
    const { doc, lifecycle, stateSpy } = mountAppHarness(fetcher);
    lifecycle.activate({
      session: { sessionId: 'sess-cancel-404', revision: 1, dirty: false },
      snapshot: { digest: 'a'.repeat(64), generation: 0 },
      releaseGuard: 'b'.repeat(64),
      mutationEpoch: 0,
      document: { revision: { number: 1 }, context: { title: 'Title', purpose: 'Long original purpose text before repair' } },
    });
    stateSpy.mockClear();
    expect(lifecycle.repairDraftState()).toEqual({ hasDraft: false, busy: false, hasSession: true });
    for (let i = 0; i < 5; i++) lifecycle.setPending('title', `Ordinary ${i}`);
    // Only ordinary-adapter's 1 state() call per change runs; app.js's repair listener runs 0 state() calls.
    expect(stateSpy).toHaveBeenCalledTimes(5);

    doc.elements['readiness-list'].dispatchEvent({ type: 'workbench-repair' });
    doc.elements['repair-value'].value = 'Short ordinary draft';
    doc.elements['repair-value'].dispatchEvent({ type: 'input' });
    await doc.elements['inspect-session'].listeners.click[0]();
    expect(lifecycle.state().sessionMissing).toBe(true);
    expect(doc.elements['status'].textContent).toContain('unavailable');
    expect(doc.elements['status'].textContent).toContain('explicitly discard');

    doc.elements['repair-cancel'].click();
    expect(doc.elements['reopen-repair'].hidden).toBe(false);
    expect(doc.elements['status'].textContent).toContain('unavailable');
    expect(doc.elements['status'].textContent).not.toContain('Repair panel closed');

    doc.elements['reopen-repair'].click();
    expect(doc.elements['status'].textContent).toContain('unavailable');
    expect(doc.elements['status'].textContent).not.toContain('Review the repair panel');
  });

  it('does not overwrite a withheld credential repair draft when Preview repair is clicked without typing', () => {
    const { doc, lifecycle } = mountAppHarness(jest.fn());
    lifecycle.activate({
      session: { sessionId: 'sess-withheld-preview', revision: 1, dirty: false },
      snapshot: { digest: 'a'.repeat(64), generation: 0 },
      releaseGuard: 'b'.repeat(64),
      mutationEpoch: 0,
      document: {
        revision: { number: 1 },
        context: { purpose: 'Long original purpose text before repair' },
      },
    });

    doc.elements['readiness-list'].dispatchEvent({ type: 'workbench-repair' });
    doc.elements['repair-path'].value = 'context.purpose';
    doc.elements['repair-value'].value = 'secret launch-secret-token draft';
    doc.elements['repair-value'].dispatchEvent({ type: 'input' });
    doc.elements['repair-cancel'].click();
    expect(lifecycle.state().pending['repair.value']).toBe('secret launch-secret-token draft');

    // Reopening via workbench-repair withholds the textarea value to '', and clicking Preview repair must keep the draft untouched.
    doc.elements['readiness-list'].dispatchEvent({ type: 'workbench-repair' });
    expect(doc.elements['repair-value'].value).toBe('');
    doc.elements['repair-preview-button'].click();
    expect(doc.elements['repair-preview'].hidden).toBe(true);
    expect(lifecycle.state().pending['repair.value']).toBe('secret launch-secret-token draft');
    expect(doc.elements['repair-message'].textContent).toContain('Clear repair draft');

    // Canceling again still exposes #clear-repair-draft, whereas typing an explicit replacement clears the withheld flag.
    doc.elements['repair-cancel'].click();
    expect(doc.elements['clear-repair-draft'].hidden).toBe(false);
    doc.elements['readiness-list'].dispatchEvent({ type: 'workbench-repair' });
    doc.elements['repair-value'].value = 'Short';
    doc.elements['repair-value'].dispatchEvent({ type: 'input' });
    doc.elements['repair-preview-button'].click();
    expect(doc.elements['repair-preview'].hidden).toBe(false);
    expect(lifecycle.state().pending['repair.value']).toBe('Short');
  });

  it('refuses Apply without posting and preserves explicit discard instructions after confirmed 404 unknown_session', async () => {
    const fetcher = jest.fn(async (url: string) => {
      if (url.endsWith('/session')) return { ok: false, status: 404, json: async () => ({ ok: false, error: 'unknown_session' }) };
      throw new Error(`Unexpected request to ${url}`);
    });
    const { doc, lifecycle } = mountAppHarness(fetcher);
    lifecycle.activate({
      session: { sessionId: 'sess-apply-404', revision: 1, dirty: false },
      snapshot: { digest: 'a'.repeat(64), generation: 0 },
      releaseGuard: 'b'.repeat(64),
      mutationEpoch: 0,
      document: {
        revision: { number: 1 },
        context: { purpose: 'Long original purpose text before repair' },
      },
    });

    await doc.elements['inspect-session'].listeners.click[0]();
    expect(lifecycle.state().sessionMissing).toBe(true);
    const inspectCalls = fetcher.mock.calls.length;

    doc.elements['readiness-list'].dispatchEvent({ type: 'workbench-repair' });
    doc.elements['repair-path'].value = 'context.purpose';
    doc.elements['repair-value'].value = 'Short';
    doc.elements['repair-value'].dispatchEvent({ type: 'input' });
    doc.elements['repair-preview-button'].click();
    expect(doc.elements['repair-preview'].hidden).toBe(false);

    await doc.elements['repair-confirm'].listeners.click[0]();
    expect(fetcher.mock.calls.length).toBe(inspectCalls);
    expect(doc.elements['status'].textContent).toContain('unavailable');
    expect(doc.elements['status'].textContent).toContain('explicitly discard');
    expect(doc.elements['status'].textContent).not.toContain('Repair was refused');
    expect(doc.elements['repair-message'].textContent).toContain('unavailable');
    expect(doc.elements['repair-message'].textContent).toContain('explicitly discard');
  });

  it('guides open-panel inspect away from clearing an already blank textarea when a credential draft is withheld', async () => {
    const largeNotes = 'L'.repeat(50000);
    const fetcher = jest.fn(async () => ({
      ok: true, status: 200,
      json: async () => ({
        ok: true, session: { sessionId: 'sess-withheld-inspect', revision: 1, dirty: false },
        snapshot: { digest: 'a'.repeat(64), generation: 0 }, releaseGuard: 'b'.repeat(64), mutationEpoch: 0,
        releaseReview: { technicalChecks: {}, contractValidation: null, pendingImport: null, pendingSave: null },
        document: {
          revision: { number: 1 },
          context: { purpose: 'Long original purpose text before repair' },
          discovery: { interviewNotes: largeNotes },
        },
      }),
    }));
    const { doc, lifecycle } = mountAppHarness(fetcher);
    lifecycle.activate({
      session: { sessionId: 'sess-withheld-inspect', revision: 1, dirty: false },
      snapshot: { digest: 'a'.repeat(64), generation: 0 },
      releaseGuard: 'b'.repeat(64),
      mutationEpoch: 0,
      document: {
        revision: { number: 1 },
        context: { purpose: 'Long original purpose text before repair' },
        discovery: { interviewNotes: largeNotes },
      },
    });
    expect(lifecycle.state().releaseReviewIsLarge).toBe(true);
    expect(lifecycle.state().releaseReviewAcknowledged).toBe(false);

    doc.elements['readiness-list'].dispatchEvent({ type: 'workbench-repair' });
    doc.elements['repair-path'].value = 'context.purpose';
    doc.elements['repair-value'].value = 'leak launch-secret-token open-inspect';
    doc.elements['repair-value'].dispatchEvent({ type: 'input' });
    doc.elements['repair-cancel'].click();

    // Reopen with withheld textarea (value=''), then inspect before typing.
    doc.elements['readiness-list'].dispatchEvent({ type: 'workbench-repair' });
    expect(doc.elements['repair-value'].value).toBe('');

    await doc.elements['inspect-session'].listeners.click[0]();
    expect(doc.elements['status'].textContent).toContain('enter replacement text or cancel and choose Clear repair draft');
    expect(doc.elements['status'].textContent).not.toContain('clear the repair input');
    expect(doc.elements['status'].textContent).not.toContain('discard unsubmitted input');
  });

  it('gives confirmed 404 unknown_session precedence over prior 503 uncertainty during repair Apply without posting', async () => {
    let phase: 'edit503' | 'inspect404' = 'edit503';
    const fetcher = jest.fn(async (url: string) => {
      if (url.endsWith('/session/edit') && phase === 'edit503') {
        return { ok: false, status: 503, json: async () => ({ ok: false, error: 'temporary_failure' }) };
      }
      if (url.endsWith('/session') && phase === 'inspect404') {
        return { ok: false, status: 404, json: async () => ({ ok: false, error: 'unknown_session' }) };
      }
      throw new Error(`Unexpected request to ${url} in phase ${phase}`);
    });
    const { doc, lifecycle } = mountAppHarness(fetcher);
    lifecycle.activate({
      session: { sessionId: 'sess-503-404', revision: 1, dirty: false },
      snapshot: { digest: 'a'.repeat(64), generation: 0 },
      releaseGuard: 'b'.repeat(64),
      mutationEpoch: 0,
      document: {
        revision: { number: 1 },
        context: { purpose: 'Long original purpose text before repair' },
      },
    });

    doc.elements['readiness-list'].dispatchEvent({ type: 'workbench-repair' });
    doc.elements['repair-path'].value = 'context.purpose';
    doc.elements['repair-value'].value = 'Short';
    doc.elements['repair-value'].dispatchEvent({ type: 'input' });
    doc.elements['repair-preview-button'].click();
    await doc.elements['repair-confirm'].listeners.click[0]();
    expect(lifecycle.state().mutationUncertain).toBe(true);

    phase = 'inspect404';
    await doc.elements['inspect-session'].listeners.click[0]();
    expect(lifecycle.state().sessionMissing).toBe(true);
    const callsAfterInspect = fetcher.mock.calls.length;

    doc.elements['repair-preview-button'].click();
    expect(doc.elements['repair-preview'].hidden).toBe(false);
    await doc.elements['repair-confirm'].listeners.click[0]();

    expect(fetcher.mock.calls.length).toBe(callsAfterInspect);
    expect(doc.elements['status'].textContent).toContain('unavailable');
    expect(doc.elements['status'].textContent).toContain('explicitly discard');
    expect(doc.elements['repair-message'].textContent).toContain('unavailable');
    expect(doc.elements['repair-message'].textContent).toContain('explicitly discard');
    expect(doc.elements['repair-message'].textContent).not.toContain('earlier request outcome is uncertain');
  });

  it('invalidates delayed AI evidence repair preview when an identical-digest import advances snapshot.generation', async () => {
    const doc = new DomDocument();
    doc.meta.set('workbench-token', 'ai-launch-token');
    for (const [id, tag] of [
      ['workbench-ai', 'section'], ['workbench-ai-banner', 'p'], ['ai-evidence', 'section'],
      ['ai-mapping-attributions', 'ul'], ['ai-discovery-attributions', 'div'], ['ai-question-attributions', 'div'],
      ['ai-evidence-warnings', 'ul'], ['ai-evidence-review', 'div'], ['ai-evidence-status', 'p'],
      ['ai-consent', 'section'], ['ai-consent-form', 'form'], ['ai-consent-features', 'div'],
      ['ai-consent-recipients', 'div'], ['ai-consent-status', 'p'], ['ai-revoke-consent', 'button'],
      ['ai-mapping', 'section'], ['ai-discovery', 'section'], ['ai-verification', 'section'],
      ['ai-question', 'section'], ['ai-settings', 'section'], ['ai-settings-form', 'form'],
      ['ai-settings-status', 'p'], ['ai-settings-notice', 'p'], ['ai-enabled-controls', 'div'],
      ['ai-save-preferences', 'button'], ['ai-keys', 'div'], ['ai-generator-config', 'div'],
      ['ai-screener-config', 'div'], ['ai-probes', 'div'], ['ai-prepare-probes', 'button'],
      ['ai-probe-status', 'p'], ['ai-launch-log', 'button'], ['ai-session-log', 'button'],
    ]) {
      doc.register(id, tag);
    }
    const root = new DomElement('main', doc);
    root.querySelector = (selector: string) => doc.querySelector(selector);
    const addConsent = new DomElement('input', doc);
    doc.elements['ai-mapping-attributions'].after = () => undefined;
    doc.elements['ai-consent-form'].reset = () => undefined;
    doc.elements['ai-consent-form'].elements = { authorizer: addConsent, basis: addConsent };
    doc.elements['ai-settings-form'].elements = {
      enabled: new DomElement('input', doc), withScreener: new DomElement('input', doc),
      requests: new DomElement('input', doc), bodyBytes: new DomElement('input', doc), estimatedTokens: new DomElement('input', doc),
    };
    doc.elements['ai-screener-config'].querySelector = () => new DomElement('fieldset', doc);

    let resolveDelayedPreview: (value: unknown) => void = () => undefined;
    const commitSpy = jest.fn(async () => ({ ok: true }));
    const fetchMock = jest.fn(async (url: string) => {
      if (url.endsWith('/ai/settings')) {
        return { ok: true, status: 200, json: async () => ({ settings: { enabled: false, caps: { requests: 1, bodyBytes: 1, estimatedTokens: 1 } } }) };
      }
      if (url.endsWith('/ai/repairs/preview')) {
        return { ok: true, status: 200, json: () => new Promise(resolve => { resolveDelayedPreview = resolve; }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    });

    const aiWindow: Record<string, unknown> = { fetch: fetchMock, confirm: () => true };
    const aiSource = readFileSync(require.resolve('../../../../src/blueprint/workbench/ui/ai.js'), 'utf8');
    vm.runInNewContext(aiSource, { document: doc, window: aiWindow });
    const mounted = (aiWindow.WorkbenchAi as { mount: Function }).mount(
      root, 'ai-launch-token', commitSpy, jest.fn(), jest.fn(), jest.fn(),
    );
    await new Promise(resolve => setTimeout(resolve, 0));

    const digest = 'd'.repeat(64);
    const warnings = [{ kind: 'notes', label: 'Saved AI consent is missing', attribution: { type: 'evidence', id: 'ev_gen000000000001' } }];
    mounted.observe({
      session: { sessionId: 'sess-ai-gen', revision: 1 },
      snapshot: { digest, generation: 0 },
      mutationEpoch: 0,
      document: { evidence: [{ sourceRef: 'blueprint-ai-verification:v1:ok' }] },
      aiEvidenceWarnings: warnings,
    });

    const notesBtn = doc.elements['ai-evidence-warnings'].querySelectorAll('button')[0];
    notesBtn.click();
    await new Promise(resolve => setTimeout(resolve, 0));

    // Identical digest and mutationEpoch, only snapshot.generation incremented from 0 -> 1.
    mounted.observe({
      session: { sessionId: 'sess-ai-gen', revision: 1 },
      snapshot: { digest, generation: 1 },
      mutationEpoch: 0,
      document: { evidence: [{ sourceRef: 'blueprint-ai-verification:v1:ok' }] },
      aiEvidenceWarnings: warnings,
    });

    resolveDelayedPreview({
      ok: true,
      handle: 'stale-gen-handle',
      revision: 1,
      mode: 'repair_notes',
      changes: [{
        id: 'ev_gen000000000001',
        before: { status: 'active', limitations: 'old', retiredReason: '' },
        after: { status: 'active', limitations: 'new', retiredReason: '' },
      }],
    });
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(doc.elements['ai-evidence-review'].children).toHaveLength(0);
    expect(commitSpy).not.toHaveBeenCalled();
  });

  it('refreshes inline inspection-owned repair messages across 404 -> Apply -> 503 -> 200 and 404 -> Apply -> 200 -> 404 sequences', async () => {
    let mode: '404' | '503' | '200' = '404';
    const fetcher = jest.fn(async () => {
      if (mode === '200') {
        return {
          ok: true, status: 200,
          json: async () => ({
            ok: true,
            session: { sessionId: 'sess-404-seq', revision: 1, dirty: false },
            snapshot: { digest: 'a'.repeat(64), generation: 0 },
            releaseGuard: 'b'.repeat(64),
            mutationEpoch: 0,
            releaseReview: { technicalChecks: {}, contractValidation: null, pendingImport: null, pendingSave: null },
            document: { revision: { number: 1 }, context: { purpose: 'Long original purpose text before repair' } },
          }),
        };
      }
      return {
        ok: false,
        status: mode === '404' ? 404 : 503,
        json: async () => ({ ok: false, error: mode === '404' ? 'unknown_session' : 'temporary_failure' }),
      };
    });
    const { doc, lifecycle } = mountAppHarness(fetcher);
    lifecycle.activate({
      session: { sessionId: 'sess-404-seq', revision: 1, dirty: false },
      snapshot: { digest: 'a'.repeat(64), generation: 0 },
      releaseGuard: 'b'.repeat(64),
      mutationEpoch: 0,
      document: {
        revision: { number: 1 },
        context: { purpose: 'Long original purpose text before repair' },
      },
    });

    // Sequence 1: 404 -> Apply -> 503 -> 200
    await doc.elements['inspect-session'].listeners.click[0]();
    doc.elements['readiness-list'].dispatchEvent({ type: 'workbench-repair' });
    doc.elements['repair-path'].value = 'context.purpose';
    doc.elements['repair-value'].value = 'Short';
    doc.elements['repair-value'].dispatchEvent({ type: 'input' });
    doc.elements['repair-preview-button'].click();
    await doc.elements['repair-confirm'].listeners.click[0]();
    expect(doc.elements['repair-message'].textContent).toContain('explicitly discard');

    mode = '503';
    await doc.elements['inspect-session'].listeners.click[0]();
    expect(lifecycle.state().sessionMissing).toBe(false);
    expect(doc.elements['status'].textContent).toContain('could not be checked');
    expect(doc.elements['repair-message'].textContent).toContain('could not be rechecked');
    expect(doc.elements['repair-message'].textContent).not.toContain('explicitly discard');

    mode = '200';
    await doc.elements['inspect-session'].listeners.click[0]();
    expect(lifecycle.state().sessionMissing).toBe(false);
    expect(doc.elements['status'].textContent).toContain('Server reports revision 1');
    expect(doc.elements['repair-message'].textContent).toContain('Session rechecked');
    expect(doc.elements['repair-message'].textContent).not.toContain('could not be rechecked');

    // Sequence 2: 404 -> Apply -> 200 -> 404 (panel still open from above; confirm again after fresh 404)
    mode = '404';
    await doc.elements['inspect-session'].listeners.click[0]();
    expect(lifecycle.state().sessionMissing).toBe(true);
    expect(doc.elements['repair-message'].textContent).toContain('explicitly discard');
    expect(doc.elements['repair-message'].textContent).not.toContain('Session rechecked');

    mode = '200';
    await doc.elements['inspect-session'].listeners.click[0]();
    expect(lifecycle.state().sessionMissing).toBe(false);
    expect(doc.elements['repair-message'].textContent).toContain('Session rechecked');
    expect(doc.elements['repair-message'].textContent).not.toContain('explicitly discard');

    mode = '404';
    await doc.elements['inspect-session'].listeners.click[0]();
    expect(lifecycle.state().sessionMissing).toBe(true);
    expect(doc.elements['status'].textContent).toContain('unavailable');
    expect(doc.elements['repair-message'].textContent).toContain('explicitly discard');
    expect(doc.elements['repair-message'].textContent).not.toContain('Session rechecked');
  });

  it('reports confirmed 404 unknown_session when a deferred repairDigest fails after Inspect confirms 404', async () => {
    let rejectDigest: (reason?: unknown) => void = () => undefined;
    const digestSpy = jest.spyOn(crypto.subtle, 'digest').mockImplementation(
      () => new Promise<ArrayBuffer>((_resolve, reject) => { rejectDigest = reject; }),
    );
    try {
      const fetcher = jest.fn(async (url: string) => {
        if (url.endsWith('/session')) {
          return { ok: false, status: 404, json: async () => ({ ok: false, error: 'unknown_session' }) };
        }
        throw new Error(`Unexpected request to ${url}`);
      });
      const { doc, lifecycle } = mountAppHarness(fetcher);
      lifecycle.activate({
        session: { sessionId: 'sess-digest-404', revision: 1, dirty: false },
        snapshot: { digest: 'a'.repeat(64), generation: 0 },
        releaseGuard: 'b'.repeat(64),
        mutationEpoch: 0,
        document: {
          revision: { number: 1 },
          context: { purpose: 'Long original purpose text before repair' },
        },
      });

      doc.elements['readiness-list'].dispatchEvent({ type: 'workbench-repair' });
      doc.elements['repair-path'].value = 'context.purpose';
      doc.elements['repair-value'].value = 'Short';
      doc.elements['repair-value'].dispatchEvent({ type: 'input' });
      doc.elements['repair-preview-button'].click();
      const applyPromise = doc.elements['repair-confirm'].listeners.click[0]();

      await doc.elements['inspect-session'].listeners.click[0]();
      expect(lifecycle.state().sessionMissing).toBe(true);

      rejectDigest(new Error('digest unavailable'));
      await applyPromise;

      expect(doc.elements['status'].textContent).toContain('unavailable');
      expect(doc.elements['repair-message'].textContent).toContain('explicitly discard');
      expect(doc.elements['repair-message'].textContent).not.toContain('digest');
      expect(fetcher).toHaveBeenCalledTimes(1);
    } finally {
      digestSpy.mockRestore();
    }
  });

  it('rejects AI evidence repair previews with missing, empty, or malformed changes without rendering Apply', async () => {
    const malformedPayloads: Array<{ label: string; body: unknown }> = [
      { label: 'missing changes', body: { ok: true, handle: 'h-missing' } },
      { label: 'empty changes', body: { ok: true, handle: 'h-empty', changes: [] } },
      { label: 'null before', body: { ok: true, handle: 'h-null-before', changes: [{ id: 'ev_1', before: null, after: { status: 'active', limitations: '', retiredReason: '' } }] } },
      { label: 'non-string field', body: { ok: true, handle: 'h-bad-field', changes: [{ id: 'ev_1', before: { status: 123, limitations: '', retiredReason: '' }, after: { status: 'active', limitations: '', retiredReason: '' } }] } },
      { label: 'empty handle', body: { ok: true, handle: '', changes: [{ id: 'ev_1', before: { status: 'retired', limitations: 'old', retiredReason: '' }, after: { status: 'active', limitations: 'new', retiredReason: '' } }] } },
      { label: 'extra property on change', body: { ok: true, handle: 'h-extra-change', changes: [{ id: 'ev_1', sessionId: 'secret-sess', before: { status: 'retired', limitations: 'old', retiredReason: '' }, after: { status: 'active', limitations: 'new', retiredReason: '' } }] } },
      { label: 'extra property on before', body: { ok: true, handle: 'h-extra-before', changes: [{ id: 'ev_1', before: { status: 'retired', limitations: 'old', retiredReason: '', token: 'secret-tok' }, after: { status: 'active', limitations: 'new', retiredReason: '' } }] } },
    ];

    for (const { body } of malformedPayloads) {
      const doc = new DomDocument();
      doc.meta.set('workbench-token', 'ai-launch-token');
      for (const [id, tag] of [
        ['workbench-ai', 'section'], ['workbench-ai-banner', 'p'], ['ai-evidence', 'section'],
        ['ai-mapping-attributions', 'ul'], ['ai-discovery-attributions', 'div'], ['ai-question-attributions', 'div'],
        ['ai-evidence-warnings', 'ul'], ['ai-evidence-review', 'div'], ['ai-evidence-status', 'p'],
        ['ai-consent', 'section'], ['ai-consent-form', 'form'], ['ai-consent-features', 'div'],
        ['ai-consent-recipients', 'div'], ['ai-consent-status', 'p'], ['ai-revoke-consent', 'button'],
        ['ai-mapping', 'section'], ['ai-discovery', 'section'], ['ai-verification', 'section'],
        ['ai-question', 'section'], ['ai-settings', 'section'], ['ai-settings-form', 'form'],
        ['ai-settings-status', 'p'], ['ai-settings-notice', 'p'], ['ai-enabled-controls', 'div'],
        ['ai-save-preferences', 'button'], ['ai-keys', 'div'], ['ai-generator-config', 'div'],
        ['ai-screener-config', 'div'], ['ai-probes', 'div'], ['ai-prepare-probes', 'button'],
        ['ai-probe-status', 'p'], ['ai-launch-log', 'button'], ['ai-session-log', 'button'],
      ]) {
        doc.register(id, tag);
      }
      const root = new DomElement('main', doc);
      root.querySelector = (selector: string) => doc.querySelector(selector);
      const addConsent = new DomElement('input', doc);
      doc.elements['ai-mapping-attributions'].after = () => undefined;
      doc.elements['ai-consent-form'].reset = () => undefined;
      doc.elements['ai-consent-form'].elements = { authorizer: addConsent, basis: addConsent };
      doc.elements['ai-settings-form'].elements = {
        enabled: new DomElement('input', doc), withScreener: new DomElement('input', doc),
        requests: new DomElement('input', doc), bodyBytes: new DomElement('input', doc), estimatedTokens: new DomElement('input', doc),
      };
      doc.elements['ai-screener-config'].querySelector = () => new DomElement('fieldset', doc);

      const commitSpy = jest.fn(async () => ({ ok: true }));
      const fetchMock = jest.fn(async (url: string) => {
        if (url.endsWith('/ai/settings')) {
          return { ok: true, status: 200, json: async () => ({ settings: { enabled: false, caps: { requests: 1, bodyBytes: 1, estimatedTokens: 1 } } }) };
        }
        if (url.endsWith('/ai/repairs/preview')) {
          return { ok: true, status: 200, json: async () => body };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      });

      const aiWindow: Record<string, unknown> = { fetch: fetchMock, confirm: () => true };
      const aiSource = readFileSync(require.resolve('../../../../src/blueprint/workbench/ui/ai.js'), 'utf8');
      vm.runInNewContext(aiSource, { document: doc, window: aiWindow });
      const mounted = (aiWindow.WorkbenchAi as { mount: Function }).mount(
        root, 'ai-launch-token', commitSpy, jest.fn(), jest.fn(), jest.fn(),
      );
      await new Promise(resolve => setTimeout(resolve, 0));

      mounted.observe({
        session: { sessionId: 'sess-ai-invalid', revision: 1 },
        snapshot: { digest: 'b'.repeat(64), generation: 0 },
        mutationEpoch: 0,
        document: { evidence: [{ sourceRef: 'blueprint-ai-verification:v1:ok' }] },
        aiEvidenceWarnings: [{ kind: 'notes', label: 'Saved AI consent is missing', attribution: { type: 'evidence', id: 'ev_1' } }],
      });

      doc.elements['ai-evidence-warnings'].querySelectorAll('button')[0].click();
      await new Promise(resolve => setTimeout(resolve, 0));

      expect(doc.elements['ai-evidence-review'].children).toHaveLength(0);
      expect(doc.elements['ai-evidence-review'].querySelectorAll('button')).toHaveLength(0);
      expect(doc.elements['ai-evidence-review'].fullText()).not.toContain('secret-sess');
      expect(doc.elements['ai-evidence-review'].fullText()).not.toContain('secret-tok');
      expect(doc.elements['ai-evidence-status'].textContent).toBe(
        'Repair preview was incomplete or invalid. Check the session and try again.',
      );
      expect(commitSpy).not.toHaveBeenCalled();
    }
  });

  it('rejects AI evidence repair previews whose projected values expose launch token, session ID, or handle', async () => {
    const secretCases: Array<{ secret: string; body: unknown }> = [
      {
        secret: 'ai-launch-token',
        body: {
          ok: true,
          handle: 'safe-handle-1',
          changes: [{
            id: 'ev_1',
            before: { status: 'retired', limitations: 'leaks ai-launch-token here', retiredReason: '' },
            after: { status: 'active', limitations: 'clean', retiredReason: '' },
          }],
        },
      },
      {
        secret: 'sess-ai-secret',
        body: {
          ok: true,
          handle: 'safe-handle-2',
          changes: [{
            id: 'ev_1',
            before: { status: 'retired', limitations: 'old', retiredReason: '' },
            after: { status: 'active', limitations: 'new', retiredReason: 'for sess-ai-secret only' },
          }],
        },
      },
      {
        secret: 'handle-secret-value',
        body: {
          ok: true,
          handle: 'handle-secret-value',
          changes: [{
            id: 'ev_1',
            before: { status: 'retired', limitations: 'old', retiredReason: '' },
            after: { status: 'active', limitations: 'reuses handle-secret-value', retiredReason: '' },
          }],
        },
      },
    ];

    for (const { secret, body } of secretCases) {
      const doc = new DomDocument();
      doc.meta.set('workbench-token', 'ai-launch-token');
      for (const [id, tag] of [
        ['workbench-ai', 'section'], ['workbench-ai-banner', 'p'], ['ai-evidence', 'section'],
        ['ai-mapping-attributions', 'ul'], ['ai-discovery-attributions', 'div'], ['ai-question-attributions', 'div'],
        ['ai-evidence-warnings', 'ul'], ['ai-evidence-review', 'div'], ['ai-evidence-status', 'p'],
        ['ai-consent', 'section'], ['ai-consent-form', 'form'], ['ai-consent-features', 'div'],
        ['ai-consent-recipients', 'div'], ['ai-consent-status', 'p'], ['ai-revoke-consent', 'button'],
        ['ai-mapping', 'section'], ['ai-discovery', 'section'], ['ai-verification', 'section'],
        ['ai-question', 'section'], ['ai-settings', 'section'], ['ai-settings-form', 'form'],
        ['ai-settings-status', 'p'], ['ai-settings-notice', 'p'], ['ai-enabled-controls', 'div'],
        ['ai-save-preferences', 'button'], ['ai-keys', 'div'], ['ai-generator-config', 'div'],
        ['ai-screener-config', 'div'], ['ai-probes', 'div'], ['ai-prepare-probes', 'button'],
        ['ai-probe-status', 'p'], ['ai-launch-log', 'button'], ['ai-session-log', 'button'],
      ]) {
        doc.register(id, tag);
      }
      const root = new DomElement('main', doc);
      root.querySelector = (selector: string) => doc.querySelector(selector);
      const addConsent = new DomElement('input', doc);
      doc.elements['ai-mapping-attributions'].after = () => undefined;
      doc.elements['ai-consent-form'].reset = () => undefined;
      doc.elements['ai-consent-form'].elements = { authorizer: addConsent, basis: addConsent };
      doc.elements['ai-settings-form'].elements = {
        enabled: new DomElement('input', doc), withScreener: new DomElement('input', doc),
        requests: new DomElement('input', doc), bodyBytes: new DomElement('input', doc), estimatedTokens: new DomElement('input', doc),
      };
      doc.elements['ai-screener-config'].querySelector = () => new DomElement('fieldset', doc);

      const commitSpy = jest.fn(async () => ({ ok: true }));
      const fetchMock = jest.fn(async (url: string) => {
        if (url.endsWith('/ai/settings')) {
          return { ok: true, status: 200, json: async () => ({ settings: { enabled: false, caps: { requests: 1, bodyBytes: 1, estimatedTokens: 1 } } }) };
        }
        if (url.endsWith('/ai/repairs/preview')) {
          return { ok: true, status: 200, json: async () => body };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      });

      const aiWindow: Record<string, unknown> = { fetch: fetchMock, confirm: () => true };
      const aiSource = readFileSync(require.resolve('../../../../src/blueprint/workbench/ui/ai.js'), 'utf8');
      vm.runInNewContext(aiSource, { document: doc, window: aiWindow });
      const mounted = (aiWindow.WorkbenchAi as { mount: Function }).mount(
        root, 'ai-launch-token', commitSpy, jest.fn(), jest.fn(), jest.fn(),
      );
      await new Promise(resolve => setTimeout(resolve, 0));

      mounted.observe({
        session: { sessionId: 'sess-ai-secret', revision: 1 },
        snapshot: { digest: 'b'.repeat(64), generation: 0 },
        mutationEpoch: 0,
        document: { evidence: [{ sourceRef: 'blueprint-ai-verification:v1:ok' }] },
        aiEvidenceWarnings: [{ kind: 'notes', label: 'Saved AI consent is missing', attribution: { type: 'evidence', id: 'ev_1' } }],
      });

      doc.elements['ai-evidence-warnings'].querySelectorAll('button')[0].click();
      await new Promise(resolve => setTimeout(resolve, 0));

      expect(doc.elements['ai-evidence-review'].children).toHaveLength(0);
      expect(doc.elements['ai-evidence-review'].querySelectorAll('button')).toHaveLength(0);
      expect(doc.elements['ai-evidence-review'].fullText()).not.toContain(secret);
      expect(doc.elements['ai-evidence-status'].textContent).toBe(
        'Repair preview contains current session credentials and cannot be displayed.',
      );
      expect(commitSpy).not.toHaveBeenCalled();
    }
  });

  it('keeps withheld credential draft out of #repair-value when a disabled or rejected input event fires', () => {
    const fetcher = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }));
    const { doc, lifecycle } = mountAppHarness(fetcher);
    lifecycle.activate({
      session: { sessionId: 'sess-locked-cred', revision: 1, dirty: false },
      snapshot: { digest: 'a'.repeat(64), generation: 0 },
      releaseGuard: 'b'.repeat(64),
      mutationEpoch: 0,
      document: { revision: { number: 1 }, context: { purpose: 'Long original purpose text before repair' } },
    });

    expect(lifecycle.setPending('repair.value', 'draft with sess-locked-cred token')).toBe(true);
    doc.elements['readiness-list'].dispatchEvent({ type: 'workbench-repair' });
    expect(doc.elements['repair-value'].value).toBe('');

    doc.elements['repair-value'].disabled = true;
    doc.elements['repair-value'].value = 'stale input text';
    doc.elements['repair-value'].dispatchEvent({ type: 'input' });

    expect(doc.elements['repair-value'].value).toBe('');
    expect(lifecycle.state().pending['repair.value']).toBe('draft with sess-locked-cred token');

    doc.elements['repair-value'].disabled = false;
    doc.elements['repair-preview-button'].click();
    expect(doc.elements['repair-preview'].hidden).toBe(true);
    expect(doc.elements['repair-message'].textContent).toContain('Clear repair draft');
    expect(lifecycle.state().pending['repair.value']).toBe('draft with sess-locked-cred token');
  });

  it('canceling confirmation aborts oversized repair and AI-evidence repair without committing', async () => {
    const fetcher = jest.fn(async (url: string) => {
      if (url.endsWith('/ai/settings')) {
        return { ok: true, status: 200, json: async () => ({ settings: { enabled: false, caps: { requests: 1, bodyBytes: 1, estimatedTokens: 1 } } }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    });
    const { doc, lifecycle, windowObj } = mountAppHarness(fetcher);
    windowObj.confirm = () => false;
    lifecycle.activate({
      session: { sessionId: 'sess-cancel-confirm', revision: 1, dirty: false },
      snapshot: { digest: 'a'.repeat(64), generation: 0 },
      releaseGuard: 'b'.repeat(64),
      mutationEpoch: 0,
      document: { revision: { number: 1 }, context: { purpose: 'Original purpose value for confirmation check' } },
    });
    doc.elements['readiness-list'].dispatchEvent({ type: 'workbench-repair' });
    doc.elements['repair-path'].value = 'context.purpose';
    doc.elements['repair-value'].value = 'Proposed replacement';
    doc.elements['repair-value'].dispatchEvent({ type: 'input' });
    doc.elements['repair-preview-button'].click();
    await doc.elements['repair-confirm'].listeners.click[0]();
    expect(fetcher.mock.calls.filter(call => String(call[0]).endsWith('/edit'))).toHaveLength(0);

    // AI evidence repair cancel path
    const aiDoc = new DomDocument();
    aiDoc.meta.set('workbench-token', 'ai-launch-token');
    for (const [id, tag] of [
      ['workbench-ai', 'section'], ['workbench-ai-banner', 'p'], ['ai-evidence', 'section'],
      ['ai-mapping-attributions', 'ul'], ['ai-discovery-attributions', 'div'], ['ai-question-attributions', 'div'],
      ['ai-evidence-warnings', 'ul'], ['ai-evidence-review', 'div'], ['ai-evidence-status', 'p'],
      ['ai-consent', 'section'], ['ai-consent-form', 'form'], ['ai-consent-features', 'div'],
      ['ai-consent-recipients', 'div'], ['ai-consent-status', 'p'], ['ai-revoke-consent', 'button'],
      ['ai-mapping', 'section'], ['ai-discovery', 'section'], ['ai-verification', 'section'],
      ['ai-question', 'section'], ['ai-settings', 'section'], ['ai-settings-form', 'form'],
      ['ai-settings-status', 'p'], ['ai-settings-notice', 'p'], ['ai-enabled-controls', 'div'],
      ['ai-save-preferences', 'button'], ['ai-keys', 'div'], ['ai-generator-config', 'div'],
      ['ai-screener-config', 'div'], ['ai-probes', 'div'], ['ai-prepare-probes', 'button'],
      ['ai-probe-status', 'p'], ['ai-launch-log', 'button'], ['ai-session-log', 'button'],
    ]) {
      aiDoc.register(id, tag);
    }
    const root = new DomElement('main', aiDoc);
    root.querySelector = (selector: string) => aiDoc.querySelector(selector);
    const addConsent = new DomElement('input', aiDoc);
    aiDoc.elements['ai-mapping-attributions'].after = () => undefined;
    aiDoc.elements['ai-consent-form'].reset = () => undefined;
    aiDoc.elements['ai-consent-form'].elements = { authorizer: addConsent, basis: addConsent };
    aiDoc.elements['ai-settings-form'].elements = {
      enabled: new DomElement('input', aiDoc), withScreener: new DomElement('input', aiDoc),
      requests: new DomElement('input', aiDoc), bodyBytes: new DomElement('input', aiDoc), estimatedTokens: new DomElement('input', aiDoc),
    };
    aiDoc.elements['ai-screener-config'].querySelector = () => new DomElement('fieldset', aiDoc);

    const commitSpy = jest.fn(async () => ({ ok: true }));
    const aiFetch = jest.fn(async (url: string) => {
      if (url.endsWith('/ai/settings')) {
        return { ok: true, status: 200, json: async () => ({ settings: { enabled: false, caps: { requests: 1, bodyBytes: 1, estimatedTokens: 1 } } }) };
      }
      if (url.endsWith('/ai/repairs/preview')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, handle: 'safe-cancel-handle', revision: 1, mode: 'repair_notes', changes: [{ id: 'ev_1', before: { status: 'active', limitations: 'old', retiredReason: '' }, after: { status: 'active', limitations: 'updated', retiredReason: '' } }] }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    });
    const aiWindow: Record<string, unknown> = { fetch: aiFetch, confirm: () => false };
    vm.runInNewContext(readFileSync(require.resolve('../../../../src/blueprint/workbench/ui/ai.js'), 'utf8'), { document: aiDoc, window: aiWindow });
    const mounted = (aiWindow.WorkbenchAi as { mount: Function }).mount(root, 'ai-launch-token', commitSpy, jest.fn(), jest.fn(), jest.fn());
    await new Promise(resolve => setTimeout(resolve, 0));
    mounted.observe({
      session: { sessionId: 'sess-ai-cancel', revision: 1 },
      snapshot: { digest: 'a'.repeat(64), generation: 0 },
      mutationEpoch: 0,
      document: { evidence: [{ sourceRef: 'blueprint-ai-verification:v1:ok' }] },
      aiEvidenceWarnings: [{ kind: 'notes', label: 'Saved AI consent is missing', attribution: { type: 'evidence', id: 'ev_1' } }],
    });
    aiDoc.elements['ai-evidence-warnings'].querySelectorAll('button')[0].click();
    await new Promise(resolve => setTimeout(resolve, 0));
    const applyBtn = aiDoc.elements['ai-evidence-review'].querySelectorAll('button').find(b => b.textContent === 'Apply this repair')!;
    applyBtn.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(commitSpy).not.toHaveBeenCalled();
  });

  it('PR 1B queues rapid Explain this finding clicks while busy and keeps Engagement Q&A intact when evidenceDigest changes on save', async () => {
    const aiDoc = new DomDocument();
    aiDoc.meta.set('workbench-token', 'ai-launch-token');
    for (const [id, tag] of [
      ['workbench-ai', 'section'], ['workbench-ai-banner', 'p'], ['ai-evidence', 'section'],
      ['ai-mapping-attributions', 'ul'], ['ai-discovery-attributions', 'div'], ['ai-question-attributions', 'div'],
      ['ai-evidence-warnings', 'ul'], ['ai-evidence-review', 'div'], ['ai-evidence-status', 'p'],
      ['ai-consent', 'section'], ['ai-consent-form', 'form'], ['ai-consent-features', 'div'],
      ['ai-consent-recipients', 'div'], ['ai-consent-status', 'p'], ['ai-revoke-consent', 'button'],
      ['ai-mapping', 'section'], ['ai-discovery', 'section'], ['ai-verification', 'section'],
      ['ai-question', 'section'], ['ai-settings', 'section'], ['ai-settings-form', 'form'],
      ['ai-settings-status', 'p'], ['ai-settings-notice', 'p'], ['ai-enabled-controls', 'div'],
      ['ai-save-preferences', 'button'], ['ai-keys', 'div'], ['ai-generator-config', 'div'],
      ['ai-screener-config', 'div'], ['ai-probes', 'div'], ['ai-prepare-probes', 'button'],
      ['ai-probe-status', 'p'], ['ai-launch-log', 'button'], ['ai-session-log', 'button'],
    ]) {
      aiDoc.register(id, tag);
    }
    const root = new DomElement('main', aiDoc);
    root.querySelector = (selector: string) => (selector.startsWith('#') ? root.findById(selector.slice(1)) : null) ?? aiDoc.querySelector(selector);
    const afterToRoot = (el: DomElement) => {
      el.after = (...nodes: Array<DomElement | string>) => {
        root.append(...nodes);
        for (const node of nodes) if (node instanceof DomElement) afterToRoot(node);
      };
    };
    afterToRoot(aiDoc.elements['ai-consent']);
    afterToRoot(aiDoc.elements['ai-mapping-attributions']);
    const addConsent = new DomElement('input', aiDoc);
    aiDoc.elements['ai-consent-form'].reset = () => undefined;
    aiDoc.elements['ai-consent-form'].elements = { authorizer: addConsent, basis: addConsent };
    aiDoc.elements['ai-settings-form'].elements = {
      enabled: new DomElement('input', aiDoc), withScreener: new DomElement('input', aiDoc),
      requests: new DomElement('input', aiDoc), bodyBytes: new DomElement('input', aiDoc), estimatedTokens: new DomElement('input', aiDoc),
    };
    aiDoc.elements['ai-screener-config'].querySelector = () => new DomElement('fieldset', aiDoc);

    let resolveFirstPreview!: (v: unknown) => void;
    const previewRequests: string[] = [];
    const previewBodies: Array<{ optIns?: string[] }> = [];
    const findingsList = [
      {
        handle: 'f_1',
        explanation: 'First finding',
        stage: 'business_review_ready',
        findingCode: 'purpose_missing',
        message: 'Purpose 1 missing',
        nextAction: 'Add purpose',
        recordRefs: [],
        occurrenceIndex: 0,
        snapshotDigest: 's'.repeat(64),
        sessionSnapshotDigest: 'a'.repeat(64),
        technicalEvidenceDigest: 't'.repeat(64),
        documentRevision: 1,
      },
      {
        handle: 'f_2',
        explanation: 'Second finding',
        stage: 'business_review_ready',
        findingCode: 'outcomes_missing',
        message: 'Outcomes missing',
        nextAction: 'Add outcome',
        recordRefs: [],
        occurrenceIndex: 0,
        snapshotDigest: 's'.repeat(64),
        sessionSnapshotDigest: 'a'.repeat(64),
        technicalEvidenceDigest: 't'.repeat(64),
        documentRevision: 1,
      },
    ];
    const aiFetch = jest.fn(async (url: string, init?: { body?: string }) => {
      const parsed = init?.body ? JSON.parse(init.body) : {};
      if (url.endsWith('/ai/settings')) {
        return {
          ok: true, status: 200,
          json: async () => ({
            ok: true,
            settings: {
              enabled: true,
              generator: { kind: 'openai_compatible', canonicalBaseUrl: 'http://127.0.0.1:4010', requestedModel: 'gpt-4.1', destinationClass: 'local' },
              caps: { requests: 10, bodyBytes: 100000, estimatedTokens: 100000 },
            },
          }),
        };
      }
      if (url.endsWith('/ai/consent')) {
        return { ok: true, status: 200, json: async () => ({ grantedFeatures: ['verification'], authorizer: 'Lead', basis: 'Test', recipients: [] }) };
      }
      if (url.endsWith('/ai/verification/findings')) {
        return {
          ok: true, status: 200,
          json: async () => ({
            ok: true,
            findings: findingsList,
            verificationConsented: true,
            documentRevision: 1,
            snapshotDigest: 's'.repeat(64),
            sessionSnapshotDigest: 'a'.repeat(64),
            technicalEvidenceDigest: 't'.repeat(64),
          }),
        };
      }
      if (url.endsWith('/ai/verification/preview')) {
        const code = parsed.findingIdentities?.[0]?.findingCode ?? 'unknown';
        previewRequests.push(code);
        previewBodies.push(parsed);
        if (code === 'purpose_missing') {
          return { ok: true, status: 200, json: () => new Promise(resolve => { resolveFirstPreview = resolve; }) };
        }
        return {
          ok: true, status: 200,
          json: async () => ({
            ok: true,
            preview: { handle: 'prev-2', sha256: 'b'.repeat(64), body: '{"finding":"outcomes_missing"}' },
            recipient: { kind: 'openai_compatible', canonicalBaseUrl: 'http://127.0.0.1:4010', requestedModel: 'gpt-4.1', destinationClass: 'local' },
            usedD3: false,
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    });

    const aiWindow: Record<string, unknown> = { fetch: aiFetch, confirm: () => true };
    vm.runInNewContext(readFileSync(require.resolve('../../../../src/blueprint/workbench/ui/ai.js'), 'utf8'), { document: aiDoc, window: aiWindow });
    const mounted = (aiWindow.WorkbenchAi as { mount: Function }).mount(root, 'ai-launch-token', jest.fn(), jest.fn(), jest.fn(), jest.fn());
    await new Promise(resolve => setTimeout(resolve, 0));

    const baseSession = {
      session: { sessionId: 'sess-ai-pr1b', revision: 1 },
      snapshot: { digest: 'a'.repeat(64), generation: 0 },
      evidenceDigest: 'e1'.repeat(32),
      technicalEvidenceDigest: 't'.repeat(64),
      mutationEpoch: 0,
      document: { revision: { number: 1 }, evidence: [] },
      releaseReview: { technicalChecks: {}, contractValidation: null },
      aiEvidenceWarnings: [],
    };
    mounted.observe(baseSession);
    await new Promise(resolve => setTimeout(resolve, 0));

    // Edit Engagement Q&A text, then simulate preparing a private save (changes evidenceDigest only).
    const questionArea = root.querySelectorAll('textarea').find(el => el.name === 'engagementQuestion')!;
    expect(questionArea).toBeDefined();
    questionArea.value = 'Custom Q&A draft before private save';
    mounted.observe({ ...baseSession, evidenceDigest: 'e2'.repeat(32) });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(questionArea.value).toBe('Custom Q&A draft before private save');

    // Click Explain A (first preview hangs with busy=true), then immediately click Explain B.
    const explainA = mounted.openVerificationForFinding({
      sessionSnapshotDigest: 'a'.repeat(64),
      technicalEvidenceDigest: 't'.repeat(64),
      stage: 'business_review_ready',
      findingCode: 'purpose_missing',
      message: 'Purpose 1 missing',
      nextAction: 'Add purpose',
      recordRefs: [],
      occurrenceIndex: 0,
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    const verificationInputs = root.querySelectorAll('input').filter(el => el.name === 'verificationCommercial' || el.name === 'verificationQuotes');
    expect(verificationInputs).toHaveLength(2);
    for (const box of verificationInputs) (box as unknown as { checked: boolean }).checked = true;
    const explainB = mounted.openVerificationForFinding({
      sessionSnapshotDigest: 'a'.repeat(64),
      technicalEvidenceDigest: 't'.repeat(64),
      stage: 'business_review_ready',
      findingCode: 'outcomes_missing',
      message: 'Outcomes missing',
      nextAction: 'Add outcome',
      recordRefs: [],
      occurrenceIndex: 0,
    });
    await Promise.all([explainA, explainB]);
    expect(previewRequests).toEqual(['purpose_missing']);
    expect(verificationInputs.every(box => !(box as unknown as { checked: boolean }).checked)).toBe(true);

    resolveFirstPreview({
      ok: true, status: 200,
      json: async () => ({
        ok: true,
        preview: { handle: 'prev-1', sha256: '1'.repeat(64), body: '{"finding":"purpose_missing"}' },
        recipient: { kind: 'openai_compatible', canonicalBaseUrl: 'http://127.0.0.1:4010', requestedModel: 'gpt-4.1', destinationClass: 'local' },
        usedD3: false,
      }),
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(previewRequests).toEqual(['purpose_missing', 'outcomes_missing']);
    expect(previewBodies[1]?.optIns).toEqual([]);
    expect(root.fullText()).toContain('SHA-256 ' + 'b'.repeat(64));
    expect(root.fullText()).not.toContain('SHA-256 ' + '1'.repeat(64));
  });
});
