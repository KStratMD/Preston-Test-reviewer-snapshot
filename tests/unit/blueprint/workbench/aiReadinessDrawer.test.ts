import { randomBytes } from 'node:crypto';
import { promises as fs, readFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { A7_LIMITS } from '../../../../src/blueprint/ai/limits';
import { createEngagement, defaultAuthoringDeps } from '../../../../src/blueprint/engagement/authoring';
import { serializeEngagement } from '../../../../src/blueprint/engagement/serialize';
import { createWorkbenchAiHost } from '../../../../src/blueprint/workbench/aiHost';
import { createWorkbenchApi } from '../../../../src/blueprint/workbench/api';
import { createWorkbenchServer } from '../../../../src/blueprint/workbench/server';
import { SessionStore } from '../../../../src/blueprint/workbench/sessions';

type EventHandler = (event: FakeEvent) => void;

interface FakeEvent {
  type: string;
  target: FakeElement;
  preventDefault(): void;
}

class FakeClassList {
  private readonly items = new Set<string>();
  add(...tokens: string[]): void {
    for (const token of tokens) this.items.add(token);
  }
  remove(...tokens: string[]): void {
    for (const token of tokens) this.items.delete(token);
  }
  contains(token: string): boolean {
    return this.items.has(token);
  }
}

class FakeElement {
  id = '';
  readonly tagName: string;
  className = '';
  readonly classList = new FakeClassList();
  readonly dataset: Record<string, string> = {};
  readonly attributes: Record<string, string> = {};
  hidden = false;
  open = false;
  disabled = false;
  checked = false;
  readOnly = false;
  required = false;
  private _value = '';
  get value(): string { return this._value; }
  set value(next: string | number) { this._value = next === null || next === undefined ? '' : String(next); }
  get valueAsNumber(): number { return this._value === '' ? NaN : Number(this._value); }
  set valueAsNumber(next: number) { this._value = Number.isNaN(next) ? '' : String(next); }
  type = '';
  name = '';
  autocomplete = '';
  href = '';
  target = '';
  rel = '';
  rows = 0;
  minLength = 0;
  maxLength = 0;
  spellcheck = false;
  files: unknown[] = [];
  focused = false;
  scrolled = false;
  elements: Record<string, FakeElement> = {};
  readonly children: FakeElement[] = [];
  readonly listeners: Record<string, EventHandler[]> = {};
  private _text = '';
  readonly ownerDocument: FakeDocument;
  parent: FakeElement | null = null;
  get parentElement(): FakeElement | null { return this.parent; }

  constructor(tag: string, ownerDocument: FakeDocument) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = ownerDocument;
  }

  get textContent(): string {
    if (this.children.length === 0) return this._text;
    return [this._text, ...this.children.map(child => child.textContent)].filter(Boolean).join(' ');
  }

  set textContent(next: string) {
    this._text = next;
    this.children.length = 0;
  }

  get childElementCount(): number {
    return this.children.length;
  }

  get options(): FakeElement[] {
    return this.children.filter(child => child.tagName === 'OPTION');
  }

  append(...nodes: Array<FakeElement | string>): void {
    for (const node of nodes) {
      if (typeof node === 'string') {
        this._text += node;
      } else {
        node.parent = this;
        this.children.push(node);
        if (this.tagName === 'SELECT' && node.tagName === 'OPTION' && this.children.length === 1 && !this.value) {
          this.value = node.value;
        }
      }
    }
  }

  prepend(...nodes: Array<FakeElement | string>): void {
    for (const node of [...nodes].reverse()) {
      if (typeof node === 'string') {
        this._text = node + this._text;
      } else {
        node.parent = this;
        this.children.unshift(node);
      }
    }
  }

  replaceChildren(...nodes: Array<FakeElement | string>): void {
    this._text = '';
    this.children.length = 0;
    this.append(...nodes);
  }

  after(...nodes: Array<FakeElement | string>): void {
    const host = this.parent ?? this.ownerDocument.root;
    host.append(...nodes);
  }

  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
  }

  getAttribute(name: string): string | null {
    return Object.hasOwn(this.attributes, name) ? this.attributes[name] : null;
  }

  addEventListener(type: string, handler: EventHandler): void {
    (this.listeners[type] ??= []).push(handler);
  }

  dispatchEvent(event: { type: string; target?: FakeElement }): void {
    const payload: FakeEvent = {
      type: event.type,
      target: event.target ?? this,
      preventDefault() { /* no-op */ },
    };
    for (const handler of this.listeners[event.type] ?? []) handler(payload);
  }

  click(): void {
    if (this.disabled) return;
    this.dispatchEvent({ type: 'click', target: this });
  }

  focus(): void {
    this.focused = true;
    this.ownerDocument.activeElement = this;
  }

  scrollIntoView(): void {
    this.scrolled = true;
  }

  reset(): void {
    for (const el of this.querySelectorAll('input')) {
      el.checked = false;
      el.value = '';
    }
  }

  matchesSimple(selector: string): boolean {
    if (selector === ':checked') return this.checked;
    if (selector.startsWith('#')) return this.id === selector.slice(1);
    if (selector.startsWith('.')) {
      const cls = selector.slice(1);
      return this.classList.contains(cls) || this.className.split(/\s+/).includes(cls);
    }
    let rest = selector;
    let requireChecked = false;
    if (rest.endsWith(':checked')) {
      requireChecked = true;
      rest = rest.slice(0, -':checked'.length);
    }
    const attrMatches: Array<[string, string | null]> = [];
    rest = rest.replace(/\[([^\]=]+)(?:="([^"]*)")?\]/g, (_m, attr: string, val?: string) => {
      attrMatches.push([attr, val ?? null]);
      return '';
    });
    if (rest && this.tagName !== rest.toUpperCase()) return false;
    if (requireChecked && !this.checked) return false;
    for (const [attr, val] of attrMatches) {
      let actual: string | undefined;
      if (attr === 'name') actual = this.name;
      else if (attr === 'type') actual = this.type;
      else if (attr.startsWith('data-')) {
        const camel = attr.slice(5).replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase());
        actual = this.dataset[camel];
      } else {
        actual = this.attributes[attr];
      }
      if (val === null) {
        if (actual === undefined || actual === '') return false;
      } else if (actual !== val) {
        return false;
      }
    }
    return true;
  }

  private descendants(): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (node: FakeElement): void => {
      for (const child of node.children) {
        out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }

  querySelectorAll(selector: string): FakeElement[] {
    const parts = selector.trim().split(/\s+/);
    let scope: FakeElement[] = [this];
    for (const part of parts) {
      const next: FakeElement[] = [];
      for (const container of scope) {
        for (const desc of container.descendants()) {
          if (desc.matchesSimple(part) && !next.includes(desc)) next.push(desc);
        }
      }
      scope = next;
    }
    return scope;
  }

  querySelector(selector: string): FakeElement | null {
    if (selector.startsWith('#') && !selector.includes(' ')) {
      const byId = this.ownerDocument.elements[selector.slice(1)];
      if (byId) return byId;
    }
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

class FakeDocument {
  readonly elements: Record<string, FakeElement> = {};
  readonly root: FakeElement;
  activeElement: FakeElement | null = null;

  constructor() {
    this.root = new FakeElement('main', this);
  }

  createElement(tag: string): FakeElement {
    return new FakeElement(tag, this);
  }

  /** Document-level lookup used only for page `<meta>` opt-ins; this harness page carries none (flags off). */
  querySelector(_selector: string): FakeElement | null {
    return null;
  }

  register(id: string, tag: string, parent: FakeElement = this.root): FakeElement {
    const el = new FakeElement(tag, this);
    el.id = id;
    this.elements[id] = el;
    parent.append(el);
    return el;
  }
}

interface SettingsState {
  enabled: boolean;
  generator: {
    kind: string;
    canonicalBaseUrl: string;
    requestedModel: string;
    destinationClass: 'local' | 'hosted' | 'custom_remote';
    consentAvailable: boolean;
    generation: number;
    keyPresent: boolean;
  } | null;
  screener: SettingsState['generator'];
  caps: { requests: number; bodyBytes: number; estimatedTokens: number };
  remaining?: { requests: number; bodyBytes: number; estimatedTokens: number };
}

interface MountedWorkbenchAi {
  observe(session: unknown, design?: unknown): void;
  cancelForSessionSwitch(): Promise<void>;
  openVerificationForFinding(identity: unknown): Promise<void>;
  openMappingForId(mappingId: string, expected?: Record<string, unknown>): Promise<void>;
  taskReadiness(task: string, options?: Record<string, unknown>): {
    task: string;
    ready: boolean;
    sessionOpen: boolean;
    items: Array<{ id: string; group: string; label: string; detail: string; actionLabel?: string; focusTarget?: string }>;
    advisories?: Array<{ id: string; group: string; label: string; detail: string; actionLabel?: string; focusTarget?: string }>;
  };
  openTaskReadiness(task: string, options?: Record<string, unknown>): {
    task: string;
    ready: boolean;
    sessionOpen: boolean;
    items: Array<{ id: string; group: string; label: string; detail: string; actionLabel?: string; focusTarget?: string }>;
    advisories?: Array<{ id: string; group: string; label: string; detail: string; actionLabel?: string; focusTarget?: string }>;
  };
  closeTaskReadiness(options?: { restoreFocus?: boolean }): void;
}

function flush(): Promise<void> {
  return new Promise(resolve => setImmediate(resolve));
}

function createHarness(initialSettings: SettingsState) {
  const doc = new FakeDocument();
  const workbenchAi = doc.register('workbench-ai', 'div');
  workbenchAi.hidden = true;
  doc.register('workbench-ai-banner', 'p');

  const drawer = doc.register('ai-readiness-drawer', 'section', workbenchAi);
  drawer.hidden = true;
  doc.register('ai-readiness-drawer-title', 'h3', drawer);
  doc.register('ai-readiness-close', 'button', drawer);
  doc.register('ai-readiness-summary', 'p', drawer);
  doc.register('ai-readiness-items', 'ul', drawer);
  doc.register('ai-readiness-actions', 'div', drawer);
  doc.register('ai-readiness-note', 'p', drawer).textContent =
    'Complete recipient disclosure and exact payload preview remain required at Gate 1 before sending. Connection tests stay separate under AI settings.';

  const triggers = doc.register('ai-task-triggers', 'div', workbenchAi);
  triggers.hidden = true;
  doc.register('ai-ready-discovery', 'button', triggers);
  doc.register('ai-ready-qa', 'button', triggers);

  const settingsDetails = doc.register('ai-settings', 'details', workbenchAi);
  settingsDetails.append(new FakeElement('summary', doc));
  doc.register('ai-settings-notice', 'p', settingsDetails);
  const settingsForm = doc.register('ai-settings-form', 'form', settingsDetails);
  const enabledInput = Object.assign(new FakeElement('input', doc), { type: 'checkbox', name: 'enabled' });
  const withScreenerInput = Object.assign(new FakeElement('input', doc), { type: 'checkbox', name: 'withScreener' });
  const requestsInput = Object.assign(new FakeElement('input', doc), { type: 'number', name: 'requests', valueAsNumber: 10 });
  const bodyBytesInput = Object.assign(new FakeElement('input', doc), { type: 'number', name: 'bodyBytes', valueAsNumber: 100000 });
  const tokensInput = Object.assign(new FakeElement('input', doc), { type: 'number', name: 'estimatedTokens', valueAsNumber: 100000 });
  settingsForm.append(enabledInput, withScreenerInput, requestsInput, bodyBytesInput, tokensInput);
  const staticSettingsElements: Record<string, FakeElement> = {
    enabled: enabledInput,
    withScreener: withScreenerInput,
    requests: requestsInput,
    bodyBytes: bodyBytesInput,
    estimatedTokens: tokensInput,
  };
  settingsForm.elements = new Proxy(staticSettingsElements, {
    get(target, prop) {
      if (typeof prop === 'string' && prop in target) return target[prop];
      if (typeof prop === 'string') return settingsForm.querySelector(`[name="${prop}"]`) ?? undefined;
      return undefined;
    },
  });
  doc.register('ai-generator-config', 'div', settingsForm);
  const screenerCfg = doc.register('ai-screener-config', 'div', settingsForm);
  screenerCfg.append(new FakeElement('fieldset', doc));
  doc.register('ai-save-preferences', 'button', settingsDetails);
  doc.register('ai-settings-status', 'p', settingsDetails);
  const enabledControls = doc.register('ai-enabled-controls', 'div', settingsDetails);
  enabledControls.hidden = true;
  doc.register('ai-keys', 'div', enabledControls);
  doc.register('ai-prepare-probes', 'button', enabledControls);
  doc.register('ai-launch-log', 'button', enabledControls);
  doc.register('ai-probes', 'div', enabledControls);
  doc.register('ai-probe-status', 'p', enabledControls);

  const consentDetails = doc.register('ai-consent', 'details', workbenchAi);
  consentDetails.hidden = true;
  consentDetails.append(new FakeElement('summary', doc));
  const consentForm = doc.register('ai-consent-form', 'form', consentDetails);
  const authorizerInput = Object.assign(new FakeElement('input', doc), { name: 'authorizer' });
  const basisInput = Object.assign(new FakeElement('input', doc), { name: 'basis' });
  consentForm.append(authorizerInput, basisInput);
  consentForm.elements = { authorizer: authorizerInput, basis: basisInput };
  doc.register('ai-consent-features', 'div', consentForm);
  doc.register('ai-consent-recipients', 'div', consentForm);
  doc.register('ai-revoke-consent', 'button', consentDetails);
  doc.register('ai-session-log', 'button', consentDetails);
  doc.register('ai-consent-status', 'p', consentDetails);

  doc.register('discovery-heading', 'h2', doc.register('discovery-section', 'section'));
  doc.register('ai-evidence', 'section');
  doc.register('ai-mapping-attributions', 'ul');
  doc.register('ai-evidence-warnings', 'ul');
  doc.register('ai-evidence-review', 'div');
  doc.register('ai-evidence-status', 'p');

  let currentSettings: SettingsState = structuredClone(initialSettings);
  const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
  let customFetch: ((url: string, body: Record<string, unknown>) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }> | null) | null = null;

  const aiFetch = jest.fn(async (url: string, init?: { body?: string }) => {
    const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    requests.push({ url, body });
    if (customFetch) {
      const override = customFetch(url, body);
      if (override) return override;
    }
    if (url.endsWith('/ai/settings')) {
      if (body.action === 'apply') {
        currentSettings = {
          ...currentSettings,
          enabled: Boolean(body.enabled),
        };
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, settings: structuredClone(currentSettings) }) };
    }
    if (url.endsWith('/ai/key')) {
      if (currentSettings.generator && (body.binding as { role?: string })?.role === 'generator') {
        currentSettings.generator.keyPresent = body.action === 'set';
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
    if (url.endsWith('/ai/consent')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, consentId: 'consent-1' }) };
    }
    if (url.endsWith('/ai/verification/findings')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          verificationConsented: false,
          documentRevision: 1,
          snapshotDigest: 's'.repeat(64),
          sessionSnapshotDigest: 'a'.repeat(64),
          technicalEvidenceDigest: 't'.repeat(64),
          findings: [{
            handle: 'f01',
            stage: 'business_review_ready',
            explanation: 'Purpose is empty',
            findingCode: 'purpose_missing',
            message: 'Purpose is empty',
            nextAction: 'Add purpose',
            recordRefs: [],
            occurrenceIndex: 0,
            snapshotDigest: 's'.repeat(64),
            sessionSnapshotDigest: 'a'.repeat(64),
            technicalEvidenceDigest: 't'.repeat(64),
            documentRevision: 1,
          }],
        }),
      };
    }
    if (url.endsWith('/ai/verification/preview')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          preview: { handle: 'ver-prev-1', sha256: 'c'.repeat(64), body: '{"finding":"f01"}' },
          recipient: currentSettings.generator,
          usedD3: false,
        }),
      };
    }
    if (url.endsWith('/ai/uploads/list')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, uploads: [], questions: [] }) };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  });

  const aiWindow: Record<string, unknown> = {
    fetch: aiFetch,
    confirm: () => true,
    setTimeout,
    clearTimeout,
  };
  const source = readFileSync(require.resolve('../../../../src/blueprint/workbench/ui/ai.js'), 'utf8');
  vm.runInNewContext(source, { document: doc, window: aiWindow, URL });
  const wbAi = aiWindow.WorkbenchAi as { mount: (...args: unknown[]) => MountedWorkbenchAi };
  const mounted = wbAi.mount(doc.root, 'launch-token', jest.fn(), jest.fn(), jest.fn(), jest.fn());

  const makeSession = (sessionId: string, overrides: Record<string, unknown> = {}) => ({
    session: { sessionId, revision: 1 },
    snapshot: { digest: 'a'.repeat(64), generation: 0 },
    technicalEvidenceDigest: 't'.repeat(64),
    mutationEpoch: 0,
    aiIdentifiersEligible: true,
    document: {
      revision: { number: 1 },
      evidence: [],
      discovery: { questions: [] },
      technical: {
        objects: [
          { id: 'obj_src', apiObject: 'Order' },
          { id: 'obj_dst', apiObject: 'SalesOrder' },
          { id: 'obj_inv', apiObject: 'Invoice' },
        ],
        mappings: [
          { id: 'map_1', status: 'active', sourceObjectId: 'obj_src', targetObjectId: 'obj_dst' },
          { id: 'map_2', status: 'active', sourceObjectId: 'obj_inv', targetObjectId: 'obj_dst' },
        ],
      },
    },
    releaseReview: { technicalChecks: {}, contractValidation: null },
    aiEvidenceWarnings: [],
    ...overrides,
  });

  const design = {
    activation: 'act-1',
    catalogGeneration: 1,
    bindingsGeneration: 1,
    bindingsConfirmed: true,
    catalog: {
      systems: [{
        systemKey: 'sys',
        objects: [
          { objectKey: 'Order', fields: [{ path: 'status', enumValues: ['open'], description: 'Order status' }] },
          { objectKey: 'SalesOrder', fields: [{ path: 'state', enumValues: ['open'], description: 'ERP status' }] },
          { objectKey: 'Invoice', fields: [{ path: 'total', enumValues: null, description: null }] },
        ],
      }],
    },
    bindings: {
      obj_src: { systemKey: 'sys', objectKey: 'Order' },
      obj_dst: { systemKey: 'sys', objectKey: 'SalesOrder' },
      obj_inv: { systemKey: 'sys', objectKey: 'Invoice' },
    },
  };

  function submitConsent(
    featureKey: string,
    dataClasses: string[],
    optIns: string[] = [],
    { localNonForwarding = true }: { localNonForwarding?: boolean } = {},
  ): void {
    authorizerInput.value = 'Lead';
    basisInput.value = 'Synthetic authorization';
    for (const group of consentForm.querySelectorAll('[data-feature]')) {
      const featureBox = group.querySelector('input[name="feature"]');
      if (featureBox) featureBox.checked = group.dataset.feature === featureKey;
      for (const box of group.querySelectorAll('input[name="classes"]')) {
        box.checked = group.dataset.feature === featureKey && dataClasses.includes(box.value);
      }
      for (const box of group.querySelectorAll('input[name="optIns"]')) {
        box.checked = group.dataset.feature === featureKey && optIns.includes(box.value);
      }
    }
    for (const group of consentForm.querySelectorAll('[data-role]')) {
      for (const name of ['processing', 'provider', 'onwardTransfer']) {
        const sel = group.querySelector(`select[name="${name}"]`);
        if (sel) sel.value = 'no restriction';
      }
      const nonForward = group.querySelector('input[name="nonForwardingConfirmed"]');
      if (nonForward) nonForward.checked = localNonForwarding;
      const op = group.querySelector('input[name="operator"]');
      if (op) op.value = 'Custom Operator';
      const ret = group.querySelector('input[name="retention"]');
      if (ret) ret.value = 'Zero retention';
      const trn = group.querySelector('input[name="training"]');
      if (trn) trn.value = 'No training';
    }
    consentForm.dispatchEvent({ type: 'submit', target: consentForm });
  }

  return {
    doc,
    mounted,
    requests,
    makeSession,
    design,
    submitConsent,
    setSettings(next: SettingsState) {
      currentSettings = structuredClone(next);
    },
    setCustomFetch(fn: typeof customFetch) {
      customFetch = fn;
    },
    drawerIds(): string[] {
      return doc.elements['ai-readiness-items'].children
        .map(item => item.dataset.prereq)
        .filter((id): id is string => Boolean(id));
    },
    advisoryIds(): string[] {
      return doc.elements['ai-readiness-items'].children
        .map(item => item.dataset.advisory)
        .filter((id): id is string => Boolean(id));
    },
  };
}

describe('PR 1E task-specific AI Readiness drawer', () => {
  it('shows only missing prerequisites per task for remote, local keyless, and custom_remote destinations without bundling probes', async () => {
    const h = createHarness({
      enabled: true,
      generator: {
        kind: 'openai',
        canonicalBaseUrl: 'https://api.openai.com',
        requestedModel: 'gpt-5.2',
        destinationClass: 'hosted',
        consentAvailable: true,
        generation: 1,
        keyPresent: false,
      },
      screener: null,
      caps: { requests: 10, bodyBytes: 100000, estimatedTokens: 100000 },
    });
    await flush();
    h.mounted.observe(h.makeSession('sess-1'), h.design);
    await flush();

    // Remote generator without key + no Mapping consent: shows generator_key + task_consent + transfer_restrictions ONLY (no ai_disabled, no local_non_forwarding).
    await h.mounted.openMappingForId('map_1', { catalogGeneration: 1, bindingsGeneration: 1 });
    expect(h.doc.elements['ai-readiness-drawer'].hidden).toBe(false);
    expect(h.doc.elements['ai-readiness-drawer'].dataset.task).toBe('mapping');
    expect(h.drawerIds()).toEqual(['generator_key', 'task_consent', 'transfer_restrictions']);
    expect(h.requests.some(req => req.url.includes('/probes/'))).toBe(false);
    expect(h.requests.some(req => req.url.endsWith('/mapping/preview'))).toBe(false);

    // Entering the generator key removes generator_key reactively while keeping only the missing consent items.
    const keyForm = h.doc.elements['ai-keys'].querySelector('form')!;
    const keyInput = keyForm.querySelector('input[type="password"]')!;
    keyInput.value = 'example-key-placeholder-remote';
    keyForm.dispatchEvent({ type: 'submit', target: keyForm });
    await flush();
    expect(h.drawerIds()).toEqual(['task_consent', 'transfer_restrictions']);

    // Granting Mapping consent (D1) clears and closes the drawer automatically for Mapping.
    h.submitConsent('mapping', ['D1']);
    await flush();
    expect(h.doc.elements['ai-readiness-drawer'].hidden).toBe(true);
    expect(h.drawerIds()).toEqual([]);

    // Triggering Verification while only Mapping is consented shows ONLY Verification consent + transfer_restrictions (no ai_disabled, no generator_key).
    await h.mounted.openVerificationForFinding({
      sessionSnapshotDigest: 'a'.repeat(64),
      technicalEvidenceDigest: 't'.repeat(64),
      stage: 'business_review_ready',
      findingCode: 'purpose_missing',
      message: 'Purpose is empty',
      nextAction: 'Add purpose',
      recordRefs: [],
      occurrenceIndex: 0,
    });
    expect(h.doc.elements['ai-readiness-drawer'].hidden).toBe(false);
    expect(h.doc.elements['ai-readiness-drawer'].dataset.task).toBe('verification');
    expect(h.drawerIds()).toEqual(['task_consent', 'transfer_restrictions']);
    expect(h.doc.elements['ai-consent-status'].textContent).toBe('Grant Verification consent (D1) before previewing an explanation request.');
    expect(h.requests.some(req => req.url.includes('/probes/'))).toBe(false);

    // Custom remote destination requires custom_remote_terms alongside key + consent + transfer_restrictions.
    const customHarness = createHarness({
      enabled: true,
      generator: {
        kind: 'openai_compatible',
        canonicalBaseUrl: 'https://custom-endpoint.example/v1',
        requestedModel: 'custom-model',
        destinationClass: 'custom_remote',
        consentAvailable: true,
        generation: 3,
        keyPresent: false,
      },
      screener: null,
      caps: { requests: 10, bodyBytes: 100000, estimatedTokens: 100000 },
    });
    await flush();
    customHarness.mounted.observe(customHarness.makeSession('sess-custom'), customHarness.design);
    await flush();
    customHarness.mounted.openTaskReadiness('qa');
    expect(customHarness.drawerIds()).toEqual(['generator_key', 'task_consent', 'custom_remote_terms', 'transfer_restrictions']);
    expect(customHarness.requests.some(req => req.url.includes('/probes/'))).toBe(false);
  });

  it('supports keyless local loopback parity, data-class scope gaps across Discovery/Q&A/Verification/Mapping, and Gate 1 preview isolation', async () => {
    const h = createHarness({
      enabled: true,
      generator: {
        kind: 'openai_compatible',
        canonicalBaseUrl: 'http://127.0.0.1:41234/v1',
        requestedModel: 'local-model',
        destinationClass: 'local',
        consentAvailable: true,
        generation: 2,
        keyPresent: false,
      },
      screener: null,
      caps: { requests: 10, bodyBytes: 100000, estimatedTokens: 100000 },
    });
    await flush();
    h.mounted.observe(h.makeSession('sess-local'), h.design);
    await flush();

    // Keyless local generator for Discovery must NOT demand generator_key, and MUST demand discovery_sources + local_non_forwarding + D2/D3 consent + transfer_restrictions.
    h.doc.elements['ai-ready-discovery'].focus();
    h.doc.elements['ai-ready-discovery'].click();
    expect(h.doc.elements['ai-readiness-drawer'].hidden).toBe(false);
    expect(h.doc.elements['ai-readiness-drawer'].dataset.task).toBe('discovery');
    expect(h.doc.activeElement).toBe(h.doc.elements['ai-readiness-drawer-title']);
    expect(h.drawerIds()).toEqual(['discovery_sources', 'task_consent', 'local_non_forwarding', 'transfer_restrictions']);

    // Re-syncing with identical prerequisites avoids churning action buttons.
    const firstActionBtn = h.doc.elements['ai-readiness-actions'].children[0];
    h.mounted.observe(h.makeSession('sess-local'), h.design);
    await flush();
    expect(h.doc.elements['ai-readiness-actions'].children[0]).toBe(firstActionBtn);

    // Closing via Close button restores focus to the triggering element.
    h.doc.elements['ai-readiness-close'].click();
    expect(h.doc.elements['ai-readiness-drawer'].hidden).toBe(true);
    expect(h.doc.activeElement).toBe(h.doc.elements['ai-ready-discovery']);

    // Re-open with a selected staged source; granting Discovery with D2 only leaves ONLY the missing D3 data-class scope prerequisite.
    h.mounted.openTaskReadiness('discovery', { discoveryOccurrenceIds: ['occ-1'] });
    h.submitConsent('discovery', ['D2']);
    await flush();
    expect(h.doc.elements['ai-readiness-drawer'].hidden).toBe(false);
    expect(h.drawerIds()).toEqual(['task_data_classes']);
    expect(h.doc.elements['ai-readiness-items'].textContent).toContain('D3');

    // Granting Discovery with D2 + D3 closes the drawer when a source is selected.
    h.submitConsent('discovery', ['D2', 'D3']);
    await flush();
    expect(h.doc.elements['ai-readiness-drawer'].hidden).toBe(true);
    expect(h.doc.elements['ai-ready-qa'].hidden).toBe(false);

    // Document Q&A: custom question without private opt-in requires qa_private_question_opt_in + D3/commercialFields; granting Q&A consent preserves typed question & opt-in.
    const questionArea = h.doc.root.querySelectorAll('textarea').find(el => el.name === 'engagementQuestion')!;
    const questionPrivateBox = h.doc.root.querySelectorAll('input').find(el => el.name === 'questionPrivate')!;
    questionArea.value = 'Custom private stakeholder question?';
    questionArea.dispatchEvent({ type: 'input', target: questionArea });
    const customQaReadiness = h.mounted.openTaskReadiness('qa');
    expect(customQaReadiness.items.map(item => item.id)).toEqual(['qa_private_question_opt_in', 'task_consent', 'local_non_forwarding', 'transfer_restrictions']);
    questionPrivateBox.checked = true;
    questionPrivateBox.dispatchEvent({ type: 'change', target: questionPrivateBox });
    expect(h.drawerIds()).toEqual(['task_consent', 'local_non_forwarding', 'transfer_restrictions']);
    h.submitConsent('qa', ['D3'], ['commercialFields']);
    await flush();
    expect(h.doc.elements['ai-readiness-drawer'].hidden).toBe(true);
    expect(questionArea.value).toBe('Custom private stakeholder question?');
    expect(questionPrivateBox.checked).toBe(true);

    // Default public question with private checkbox checked STILL requires D2 (in addition to D3/commercialFields).
    questionArea.value = 'What evidence supports the requirements?';
    questionArea.dispatchEvent({ type: 'input', target: questionArea });
    const publicWithPrivateOptIn = h.mounted.taskReadiness('qa');
    expect(publicWithPrivateOptIn.ready).toBe(false);
    expect(publicWithPrivateOptIn.items.map(item => item.id)).toEqual(['task_data_classes']);
    expect(publicWithPrivateOptIn.items[0].label).toContain('D2');

    // Document Q&A consented with D2 only, then opting into sourcePassages shows ONLY task_data_classes (D3 + sourcePassages).
    questionPrivateBox.checked = false;
    questionPrivateBox.dispatchEvent({ type: 'change', target: questionPrivateBox });
    h.submitConsent('qa', ['D2']);
    await flush();
    expect(h.mounted.taskReadiness('qa', { qaOptIns: [] }).ready).toBe(true);
    const qaWithPassages = h.mounted.openTaskReadiness('qa', { qaOptIns: ['sourcePassages'] });
    expect(qaWithPassages.ready).toBe(false);
    expect(qaWithPassages.items.map(item => item.id)).toEqual(['task_data_classes']);
    expect(h.doc.elements['ai-readiness-items'].textContent).toContain('D3');
    expect(h.doc.elements['ai-readiness-items'].textContent).toContain('Selected source passages');

    // Verification consented with D1 opens Gate 1 preview cleanly without dispatching or probing.
    h.submitConsent('verification', ['D1']);
    await flush();
    await h.mounted.openVerificationForFinding({
      sessionSnapshotDigest: 'a'.repeat(64),
      technicalEvidenceDigest: 't'.repeat(64),
      stage: 'business_review_ready',
      findingCode: 'purpose_missing',
      message: 'Purpose is empty',
      nextAction: 'Add purpose',
      recordRefs: [],
      occurrenceIndex: 0,
    });
    await flush();
    expect(h.doc.elements['ai-readiness-drawer'].hidden).toBe(true);
    expect(h.requests.some(req => req.url.endsWith('/verification/preview'))).toBe(true);
    expect(h.requests.some(req => req.url.endsWith('/verification/dispatch'))).toBe(false);
    expect(h.requests.some(req => req.url.includes('/probes/'))).toBe(false);

    // P1: cancelForSessionSwitch revokes the departing session's live host consent before switching.
    const revokeCountBefore = h.requests.filter(req => req.url.endsWith('/ai/consent') && req.body.action === 'revoke').length;
    await h.mounted.cancelForSessionSwitch();
    expect(h.requests.filter(req => req.url.endsWith('/ai/consent') && req.body.action === 'revoke').length).toBe(revokeCountBefore + 1);

    // Switching engagement / session resets consent, restores not-yet-determined defaults + unchecked local attestation, and closes any open drawer.
    h.mounted.openTaskReadiness('discovery');
    h.mounted.observe(h.makeSession('sess-other'), h.design);
    await flush();
    expect(h.doc.elements['ai-readiness-drawer'].hidden).toBe(true);
    expect(h.mounted.taskReadiness('verification').ready).toBe(false);
    const nonForward = h.doc.elements['ai-consent-recipients'].querySelector('input[name="nonForwardingConfirmed"]')!;
    expect(nonForward.checked).toBe(false);
    for (const field of ['processing', 'provider', 'onwardTransfer']) {
      const sel = h.doc.elements['ai-consent-recipients'].querySelector(`select[name="${field}"]`)!;
      expect(sel.value).toBe('not yet determined');
    }
  });

  it('tracks named screener prerequisites, exhausted launch allowance, and Mapping draft switches cleanly', async () => {
    const h = createHarness({
      enabled: true,
      generator: {
        kind: 'openai_compatible',
        canonicalBaseUrl: 'http://127.0.0.1:41234/v1',
        requestedModel: 'local-gen',
        destinationClass: 'local',
        consentAvailable: true,
        generation: 1,
        keyPresent: false,
      },
      screener: {
        kind: 'local_decisions',
        canonicalBaseUrl: 'http://127.0.0.1:41235',
        requestedModel: 'local-screen',
        destinationClass: 'local',
        consentAvailable: true,
        generation: 1,
        keyPresent: false,
      },
      caps: { requests: 10, bodyBytes: 100000, estimatedTokens: 100000 },
      remaining: { requests: 10, bodyBytes: 100000, estimatedTokens: 100000 },
    });
    await flush();
    h.mounted.observe(h.makeSession('sess-screen'), h.design);
    await flush();

    // Selecting the named local screener in Discovery consent adds screener attestation + transfer restrictions live.
    h.mounted.openTaskReadiness('discovery', { discoveryOccurrenceIds: ['occ-1'] });
    expect(h.drawerIds()).toEqual(['task_consent', 'local_non_forwarding', 'transfer_restrictions']);
    const screeningBox = h.doc.elements['ai-consent-features'].querySelector('input[name="screening"]')!;
    screeningBox.checked = true;
    h.doc.elements['ai-consent-features'].dispatchEvent({ type: 'change', target: screeningBox });
    expect(h.drawerIds()).toContain('screener_local_non_forwarding');
    expect(h.drawerIds()).toContain('screener_transfer_restrictions');

    // Remote screener without API key surfaces optional screener_key advisory in UI (without blocking generator-only readiness) and screener_key when explicitly selected.
    const remoteScreenerHarness = createHarness({
      enabled: true,
      generator: {
        kind: 'openai_compatible',
        canonicalBaseUrl: 'http://127.0.0.1:41234/v1',
        requestedModel: 'local-gen',
        destinationClass: 'local',
        consentAvailable: true,
        generation: 1,
        keyPresent: false,
      },
      screener: {
        kind: 'openai_decisions',
        canonicalBaseUrl: 'https://api.openai.com',
        requestedModel: 'o-decision',
        destinationClass: 'hosted',
        consentAvailable: false,
        generation: 1,
        keyPresent: false,
      },
      caps: { requests: 10, bodyBytes: 100000, estimatedTokens: 100000 },
      remaining: { requests: 0, bodyBytes: 100000, estimatedTokens: 100000 },
    });
    await flush();
    remoteScreenerHarness.mounted.observe(remoteScreenerHarness.makeSession('sess-exhausted'), remoteScreenerHarness.design);
    await flush();
    const exhausted = remoteScreenerHarness.mounted.taskReadiness('discovery', { discoveryOccurrenceIds: ['occ-1'], useScreener: true });
    expect(exhausted.items.map(item => item.id)).toContain('launch_budget_exhausted');
    expect(exhausted.items.map(item => item.id)).toContain('screener_key');
    remoteScreenerHarness.mounted.openTaskReadiness('discovery', { discoveryOccurrenceIds: ['occ-1'] });
    expect(remoteScreenerHarness.advisoryIds()).toEqual(['screener_key_optional']);
    expect(remoteScreenerHarness.doc.elements['ai-readiness-actions'].children.some(btn => btn.dataset.actionKey === 'screener_key')).toBe(true);

    // Selecting more than 12 discovery sources surfaces discovery_sources_limit.
    const tooManySources = h.mounted.taskReadiness('discovery', {
      discoveryOccurrenceIds: Array.from({ length: 13 }, (_, idx) => `occ-${idx + 1}`),
    });
    expect(tooManySources.items.map(item => item.id)).toContain('discovery_sources_limit');

    // Recorded generator-only Discovery grant is NOT blocked by an unsaved screening checkbox toggle.
    screeningBox.checked = false;
    h.submitConsent('discovery', ['D2', 'D3']);
    await flush();
    expect(h.mounted.taskReadiness('discovery', { discoveryOccurrenceIds: ['occ-1'] }).ready).toBe(true);
    screeningBox.checked = true;
    h.doc.elements['ai-consent-features'].dispatchEvent({ type: 'change', target: screeningBox });
    expect(h.mounted.taskReadiness('discovery', { discoveryOccurrenceIds: ['occ-1'] }).ready).toBe(true);

    // Switching Mapping draft from draft A (with enum checked) to draft B clears stale D2/mappingEnums prerequisite.
    h.submitConsent('mapping', ['D1']);
    await flush();
    const mappingDraft = h.doc.root.querySelectorAll('select').find(el => el.name === 'mappingDraft')!;
    mappingDraft.value = 'map_1';
    mappingDraft.dispatchEvent({ type: 'change', target: mappingDraft });
    const enumBox = h.doc.root.querySelectorAll('input').find(el => el.name === 'mappingOption' && el.dataset.option === 'enum')!;
    enumBox.checked = true;
    h.mounted.openTaskReadiness('mapping');
    expect(h.drawerIds()).toEqual(['task_data_classes']);
    mappingDraft.value = 'map_2';
    mappingDraft.dispatchEvent({ type: 'change', target: mappingDraft });
    expect(h.doc.elements['ai-readiness-drawer'].hidden).toBe(true);
  });

  it('guards concurrent consent submit during session switch, handles expired-session revoke, classifies legacy questions as private, and preserves surviving button focus on partial refresh', async () => {
    const h = createHarness({
      enabled: true,
      generator: {
        kind: 'openai',
        canonicalBaseUrl: 'https://api.openai.com',
        requestedModel: 'gpt-5.2',
        destinationClass: 'hosted',
        consentAvailable: true,
        generation: 1,
        keyPresent: false,
      },
      screener: null,
      caps: { requests: 10, bodyBytes: 100000, estimatedTokens: 100000 },
    });
    await flush();
    const sessionWithLegacyQuestion = h.makeSession('sess-race', {
      document: {
        revision: { number: 1 },
        evidence: [],
        discovery: {
          questions: [{ id: 'q_legacy_1', status: 'active', text: 'Imported v1 legacy question?', legacy: { from: 'v1' } }],
        },
        technical: { objects: [], mappings: [] },
      },
    });
    h.mounted.observe(sessionWithLegacyQuestion, h.design);
    await flush();

    // P2 #1: imported question with record-level legacy metadata requires private question opt-in + D3/commercialFields.
    const legacyQa = h.mounted.taskReadiness('qa', { questionText: 'Imported v1 legacy question?', qaOptIns: [] });
    expect(legacyQa.items.map(item => item.id)).toContain('qa_private_question_opt_in');

    // P2 #5: partial drawer refresh keeps focus on surviving action button and falls back to title when focused action is resolved.
    h.mounted.openTaskReadiness('mapping', { mappingOptions: [] });
    const consentActionBtn = h.doc.elements['ai-readiness-actions'].children.find(btn => btn.dataset.actionKey === 'consent_feature:mapping')!;
    consentActionBtn.focus();
    const keyForm = h.doc.elements['ai-keys'].querySelector('form')!;
    const keyInput = keyForm.querySelector('input[type="password"]')!;
    keyInput.value = 'example-key-placeholder-focus';
    keyForm.dispatchEvent({ type: 'submit', target: keyForm });
    await flush();
    expect(h.doc.elements['ai-readiness-actions'].children.find(btn => btn.dataset.actionKey === 'consent_feature:mapping')).toBe(consentActionBtn);
    expect(h.doc.activeElement).toBe(consentActionBtn);

    // P1 #1: concurrent consent submit racing cancelForSessionSwitch() is awaited, blocked from installing, and revoked on the host.
    let resolveInFlightGrant!: () => void;
    const events: string[] = [];
    h.setCustomFetch((url, body) => {
      if (url.endsWith('/ai/consent') && body.action === 'grant') {
        events.push('grant:start');
        return new Promise(resolve => {
          resolveInFlightGrant = () => {
            events.push('grant:resolve');
            resolve({ ok: true, status: 200, json: async () => ({ ok: true, consentId: 'c-race' }) });
          };
        });
      }
      if (url.endsWith('/ai/consent') && body.action === 'revoke') {
        events.push('revoke');
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true }) });
      }
      return null;
    });
    h.submitConsent('verification', ['D1']);
    const switchPromise = h.mounted.cancelForSessionSwitch();
    // Attempting a second consent submit while switching is blocked.
    h.submitConsent('mapping', ['D1']);
    resolveInFlightGrant();
    await switchPromise;
    await flush();
    expect(events[0]).toBe('grant:start');
    expect(events[1]).toBe('grant:resolve');
    expect(events.slice(2)).toContain('revoke');
    expect(h.mounted.taskReadiness('verification').ready).toBe(false);

    // P2 #6: expired departing session returning 403 on revoke does not abort switching to a live parked session.
    h.setCustomFetch((url, body) => {
      if (url.endsWith('/ai/consent') && body.action === 'revoke') {
        return Promise.resolve({ ok: false, status: 403, json: async () => ({ ok: false, error: 'ai_request_refused' }) });
      }
      return null;
    });
    await expect(h.mounted.cancelForSessionSwitch()).resolves.toBeUndefined();
  });

  it('handles duplicate-wording D3/D2 Q&A questions, keeps optional remote screener advisory reachable when generator-only Discovery is ready, and tolerates 403 on expired-session Discovery cancel during switch', async () => {
    const h = createHarness({
      enabled: true,
      generator: {
        kind: 'openai_compatible',
        canonicalBaseUrl: 'http://127.0.0.1:41234/v1',
        requestedModel: 'local-gen',
        destinationClass: 'local',
        consentAvailable: true,
        generation: 1,
        keyPresent: false,
      },
      screener: {
        kind: 'openai_decisions',
        canonicalBaseUrl: 'https://api.openai.com',
        requestedModel: 'o-decision',
        destinationClass: 'hosted',
        consentAvailable: false,
        generation: 1,
        keyPresent: false,
      },
      caps: { requests: 10, bodyBytes: 100000, estimatedTokens: 100000 },
      remaining: { requests: 10, bodyBytes: 100000, estimatedTokens: 100000 },
    });
    await flush();
    const sessionWithDuplicateWording = h.makeSession('sess-round4', {
      document: {
        revision: { number: 1 },
        evidence: [{
          id: 'ev_d3',
          sourceRef: 'blueprint-ai-attribution:v1:discovery:question:q_d3:' + 'a'.repeat(64) + ':openai_compatible:http%3A%2F%2F127.0.0.1%3A41234%2Fv1:local-model:matched:::::' + 'b'.repeat(64) + ':c_1',
          statement: 'blueprint-ai-discovery:v1:true:q_d3',
        }],
        discovery: {
          questions: [
            { id: 'q_d3', status: 'active', text: 'Shared wording question?' },
            { id: 'q_d2', status: 'active', text: 'Shared wording question?' },
          ],
        },
        technical: { objects: [], mappings: [] },
      },
    });
    h.setCustomFetch((url) => {
      if (url.endsWith('/ai/uploads/list')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            uploads: [{
              uploadId: 'u1',
              name: 'doc.txt',
              bytes: 12,
              sha256: 'a'.repeat(64),
              archive: false,
              members: [{ occurrenceId: 'occ-1', path: 'doc.txt', format: 'txt', bytes: 12 }],
            }],
            questions: [],
          }),
        });
      }
      if (url.endsWith('/ai/manifest/preview')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            handle: 'm-prev-1',
            digest: 'd'.repeat(64),
            confirmations: [],
            display: {
              approvalCopy: 'Generator only',
              recipients: [],
              sources: [],
              questions: [],
              dataClasses: ['D2', 'D3'],
              exposedFields: [],
              caps: { requests: 10, bodyBytes: 100000, estimatedTokens: 100000 },
              tools: [],
              decisions: [],
            },
          }),
        });
      }
      if (url.endsWith('/ai/manifest/approve')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ ok: true, startHandle: 'start-1', digest: 'd'.repeat(64) }),
        });
      }
      if (url.endsWith('/ai/run/start')) {
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true, runId: 'run-1' }) });
      }
      if (url.endsWith('/ai/run/review')) {
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true, status: 'pending' }) });
      }
      return null;
    });
    h.mounted.observe(sessionWithDuplicateWording, h.design);
    await flush();

    // 1. D3-marked question preceding an ordinary D2 question with identical text is classified as public D2 (matching aiQuestions.ts:148).
    const dupQa = h.mounted.taskReadiness('qa', { questionText: 'Shared wording question?', qaOptIns: [] });
    expect(dupQa.items.map(item => item.id)).not.toContain('qa_private_question_opt_in');

    // 2. When generator-only Discovery is completely ready (D2+D3 consent + staged source selected + remaining budget > 0),
    // the optional remote screener key advisory remains reachable via trigger & drawer without blocking generator-only preview.
    const sourceBox = h.doc.root.querySelectorAll('input').find(el => el.name === 'discoverySource')!;
    sourceBox.checked = true;
    sourceBox.parent?.parent?.parent?.parent?.dispatchEvent({ type: 'change', target: sourceBox });
    h.submitConsent('discovery', ['D2', 'D3']);
    await flush();
    const readyDisc = h.mounted.taskReadiness('discovery');
    expect(readyDisc.ready).toBe(true);
    expect(readyDisc.advisories?.map(a => a.id)).toEqual(['screener_key_optional']);
    expect(h.doc.elements['ai-ready-discovery'].hidden).toBe(false);

    h.doc.elements['ai-ready-discovery'].click();
    expect(h.doc.elements['ai-readiness-drawer'].hidden).toBe(false);
    expect(h.doc.elements['ai-readiness-summary'].textContent).toContain('Discovery intake is ready (generator-only)');
    expect(h.advisoryIds()).toEqual(['screener_key_optional']);
    expect(h.doc.elements['ai-readiness-actions'].children.some(btn => btn.dataset.actionKey === 'screener_key')).toBe(true);

    // Generator-only Discovery preview, approve, and run start are NOT blocked by the optional advisory.
    const previewBtn = h.doc.root.querySelectorAll('button').find(b => b.textContent === 'Preview discovery manifest')!;
    const approveBtn = h.doc.root.querySelectorAll('button').find(b => b.textContent === 'Approve discovery manifest')!;
    const startBtn = h.doc.root.querySelectorAll('button').find(b => b.textContent === 'Start approved discovery run')!;
    previewBtn.click();
    await flush();
    expect(h.requests.some(req => req.url.endsWith('/manifest/preview'))).toBe(true);
    approveBtn.click();
    await flush();
    startBtn.click();
    await flush();
    expect(h.requests.some(req => req.url.endsWith('/run/start'))).toBe(true);

    // 3. Switching away from an expired departing session with an unfinished Discovery run (403 on run/cancel and consent/revoke) succeeds cleanly.
    h.setCustomFetch((url, body) => {
      if (url.endsWith('/ai/run/cancel') || (url.endsWith('/ai/consent') && body.action === 'revoke')) {
        return Promise.resolve({ ok: false, status: 403, json: async () => ({ ok: false, error: 'ai_request_refused' }) });
      }
      return null;
    });
    await expect(h.mounted.cancelForSessionSwitch()).resolves.toBeUndefined();
    expect(h.requests.some(req => req.url.endsWith('/ai/run/cancel'))).toBe(true);
    expect(h.requests.some(req => req.url.endsWith('/ai/consent') && req.body.action === 'revoke')).toBe(true);
  });

  it('maintains host classifyRecords Q&A parity and handles expired-session races during pending launch and manual cancel', async () => {
    // 1. Q&A parity with real aiHost.describeDraft(doc) AND fallback when aiApprovedQuestionTexts is absent.
    const doc = createEngagement(defaultAuthoringDeps, {
      title: 'Q&A Parity Test',
      customerRef: 'customer',
      profile: 'business_only',
      responsibleStaffRole: 'staff',
    });
    const citedQuestionId = 'q_0123456789abcdef';
    const d3QuestionId = 'q_1123456789abcdef';
    const d2DuplicateId = 'q_2123456789abcdef';
    const idProseQuestionId1 = 'q_3123456789abcdef';
    const idProseQuestionId2 = 'q_4123456789abcdef';
    const followUpId = 'fu_0123456789abcdef';
    const citedQuestionText = 'Which ERP objects are in scope?';
    const duplicateWordingText = 'What rollout phase comes first?';
    const idBearingQuestionText = 'What is the status of req_0123456789abcdef?';
    const mutableDoc = structuredClone(doc);
    mutableDoc.discovery.questions.push(
      { id: citedQuestionId, status: 'active', questionId: 'Q-1', text: citedQuestionText, applicability: 'applicable' },
      { id: d3QuestionId, status: 'active', questionId: 'Q-2', text: duplicateWordingText, applicability: 'applicable' },
      { id: d2DuplicateId, status: 'active', questionId: 'Q-3', text: duplicateWordingText, applicability: 'applicable' },
      { id: idProseQuestionId1, status: 'active', questionId: 'Q-4', text: idBearingQuestionText, applicability: 'applicable' },
      { id: idProseQuestionId2, status: 'active', questionId: 'Q-5', text: idBearingQuestionText, applicability: 'applicable' },
    );
    mutableDoc.discovery.followUps.push({
      id: followUpId,
      status: 'active',
      text: 'Saved Q&A follow-up citing ' + citedQuestionId,
      ownerRole: 'staff',
      condition: 'review',
      state: 'open',
    });
    const digest = 'a'.repeat(64);
    mutableDoc.evidence.push(
      // Q&A attribution targeting follow_up that cites citedQuestionId in its statement (must NOT mark citedQuestionId D3).
      {
        id: 'ev_0123456789abcdef',
        status: 'active',
        label: 'inferred',
        observedAt: defaultAuthoringDeps.now(),
        sourceRef: 'blueprint-ai-attribution:v1:qa:follow_up:' + followUpId + ':' + digest + ':openai:https%3A%2F%2Fapi.openai.com:gpt-5.2:matched:::::' + digest + ':consent_1',
        statement: 'blueprint-ai-qa:v1:true:cites:' + citedQuestionId,
      },
      // Discovery attribution targeting d3QuestionId directly (marks d3QuestionId D3, leaving d2DuplicateId D2).
      {
        id: 'ev_1123456789abcdef',
        status: 'active',
        label: 'inferred',
        observedAt: defaultAuthoringDeps.now(),
        sourceRef: 'blueprint-ai-attribution:v1:discovery:question:' + d3QuestionId + ':' + digest + ':openai:https%3A%2F%2Fapi.openai.com:gpt-5.2:matched:::::' + digest + ':consent_1',
        statement: 'blueprint-ai-discovery:v1:true:proposal',
      },
    );

    const store = new SessionStore();
    const host = createWorkbenchAiHost({
      store,
      launchToken: randomBytes(32).toString('hex'),
      diagnosticsSafe: true,
      environment: {},
    });
    try {
      const described = host.describeDraft(mutableDoc) as {
        aiQuestionClassification?: { allPrivate?: true; privateIds?: string[]; publicIds?: string[] };
      };
      // Zero question prose duplication: only compact IDs (complement) are emitted.
      expect(JSON.stringify(described)).not.toContain(citedQuestionText);
      expect(JSON.stringify(described)).not.toContain(duplicateWordingText);
      expect(JSON.stringify(described)).not.toContain(idBearingQuestionText);
      expect(described.aiQuestionClassification).toBeDefined();

      const h = createHarness({
        enabled: true,
        generator: {
          kind: 'openai_compatible',
          canonicalBaseUrl: 'http://127.0.0.1:41234/v1',
          requestedModel: 'local-model',
          destinationClass: 'local',
          consentAvailable: true,
          generation: 1,
          keyPresent: false,
        },
        screener: null,
        caps: { requests: 10, bodyBytes: 100000, estimatedTokens: 100000 },
        remaining: { requests: 10, bodyBytes: 100000, estimatedTokens: 100000 },
      });
      await flush();

      for (const includeHostSummary of [true, false]) {
        const session = h.makeSession(includeHostSummary ? 'sess-host-parity' : 'sess-fallback-parity', {
          document: mutableDoc as unknown as Record<string, unknown>,
          ...(includeHostSummary ? { aiQuestionClassification: described.aiQuestionClassification } : {}),
        });
        h.mounted.observe(session, h.design);
        await flush();

        // Cited D2 question stays public D2 (no private opt-in demanded).
        const citedReadiness = h.mounted.taskReadiness('qa', { questionText: citedQuestionText, qaOptIns: [] });
        expect(citedReadiness.items.map(i => i.id)).not.toContain('qa_private_question_opt_in');

        // Duplicate wording with D3 preceding D2 stays public D2.
        const dupReadiness = h.mounted.taskReadiness('qa', { questionText: duplicateWordingText, qaOptIns: [] });
        expect(dupReadiness.items.map(i => i.id)).not.toContain('qa_private_question_opt_in');

        // Duplicate question text containing an engagement ID is classified D3 by host; demands D3/commercialFields and NOT extra D2.
        const idProseWithoutOptIn = h.mounted.taskReadiness('qa', { questionText: idBearingQuestionText, qaOptIns: [] });
        expect(idProseWithoutOptIn.items.map(i => i.id)).toContain('qa_private_question_opt_in');
        h.submitConsent('qa', ['D3'], ['commercialFields']);
        await flush();
        const idProseWithD3Consent = h.mounted.taskReadiness('qa', { questionText: idBearingQuestionText, qaOptIns: ['commercialFields'] });
        expect(idProseWithD3Consent.ready).toBe(true);
        expect(idProseWithD3Consent.items).toEqual([]);

        // Under an active D3-only + commercialFields grant, a saved D2 question (non-default) with commercialFields checked is READY (matching aiHost.ts:1234-1242).
        const savedD2WithD3OnlyGrant = h.mounted.taskReadiness('qa', { questionText: citedQuestionText, qaOptIns: ['commercialFields'] });
        expect(savedD2WithD3OnlyGrant.ready).toBe(true);
        expect(savedD2WithD3OnlyGrant.items).toEqual([]);

        // Clicking Preview question request on that saved D2 question with commercialFields checked proceeds directly to /ai/qa/preview without blocking in the drawer.
        const questionArea = h.doc.root.querySelectorAll('textarea').find(el => el.name === 'engagementQuestion')!;
        const questionPrivateBox = h.doc.root.querySelectorAll('input').find(el => el.name === 'questionPrivate')!;
        const qaPreviewBtn = h.doc.root.querySelectorAll('button').find(b => b.textContent === 'Preview question request')!;
        questionArea.value = citedQuestionText;
        questionArea.dispatchEvent({ type: 'input', target: questionArea });
        questionPrivateBox.checked = true;
        questionPrivateBox.dispatchEvent({ type: 'change', target: questionPrivateBox });
        const previewBefore = h.requests.filter(r => r.url.endsWith('/ai/question/preview')).length;
        qaPreviewBtn.click();
        await flush();
        expect(h.requests.filter(r => r.url.endsWith('/ai/question/preview')).length).toBe(previewBefore + 1);

        // With commercialFields UNCHECKED, the saved D2 question still requires D2 under the D3-only grant.
        const savedD2WithoutCommercial = h.mounted.taskReadiness('qa', { questionText: citedQuestionText, qaOptIns: [] });
        expect(savedD2WithoutCommercial.ready).toBe(false);
        expect(savedD2WithoutCommercial.items.map(i => i.id)).toEqual(['task_data_classes']);
        expect(savedD2WithoutCommercial.items[0].label).toContain('D2');

        // Default question ALWAYS requires D2 even with commercialFields checked under a D3-only grant.
        const defaultWithD3Only = h.mounted.taskReadiness('qa', {
          questionText: 'What evidence supports the requirements?',
          qaOptIns: ['commercialFields'],
        });
        expect(defaultWithD3Only.ready).toBe(false);
        expect(defaultWithD3Only.items.map(i => i.id)).toEqual(['task_data_classes']);
        expect(defaultWithD3Only.items[0].label).toContain('D2');
      }
    } finally {
      host.dispose();
    }

    // 1b. Large (~4.45 MB) valid engagement opens cleanly (HTTP 200) under credential scanner work budget with both AI on and AI off.
    // Pin the complete admitted document. A missing savedAt or a random engagement ID
    // changes the bytes and their digest on every run of this boundary test.
    const pinnedAt = '2026-12-16T10:15:00.000Z';
    const authoring = { now: () => pinnedAt, newId: (prefix: string) => prefix + '_1200000000000001' };
    const largeDoc = createEngagement(authoring, {
      title: 'Large Valid Engagement',
      customerRef: 'customer',
      profile: 'business_only',
      responsibleStaffRole: 'staff',
    });
    const largeMutable = structuredClone(largeDoc);
    const chunk = 'What governance controls apply to this workflow step? '.repeat(330); // ~17,490 chars (<= 20,000 MAX_STRING_CHARS)
    for (let i = 0; i < 255; i++) {
      largeMutable.discovery.questions.push({
        id: 'q_' + i.toString(16).padStart(16, '0'),
        status: 'active',
        questionId: `Q-${i}`,
        text: `${i}: ${chunk}`,
        applicability: 'applicable',
      });
    }
    const largeBytes = serializeEngagement(largeMutable, pinnedAt);
    expect(JSON.parse(largeBytes).revision).toMatchObject({ updatedAt: pinnedAt, savedAt: pinnedAt });
    expect(Buffer.byteLength(largeBytes, 'utf8')).toBeGreaterThan(4_400_000);
    for (const aiOff of [false, true]) {
      const largeStore = new SessionStore(() => Date.parse(pinnedAt));
      const largeHost = createWorkbenchAiHost({
        store: largeStore,
        launchToken: randomBytes(32).toString('hex'),
        diagnosticsSafe: true,
        environment: aiOff ? { BLUEPRINT_AI: 'off' } : {},
      });
      const largeApi = createWorkbenchApi({
        store: largeStore,
        aiHost: largeHost,
        authoring,
        now: authoring.now,
        runner: { run: async () => { throw new Error('Unexpected compute'); }, terminateFor: async () => undefined },
      });
      try {
        const res = await largeApi.handle({
          method: 'POST',
          path: '/api/workbench/sessions',
          body: { fileBase64: Buffer.from(largeBytes, 'utf8').toString('base64') },
        });
        const body = res.body as Record<string, unknown>;
        expect({ status: res.status, error: body.error, aiOff }).toEqual({ status: 200, error: undefined, aiOff });
        if (aiOff) {
          expect('aiQuestionClassification' in body).toBe(false);
        } else {
          expect(body.aiQuestionClassification).toEqual({ privateIds: [] });
        }
      } finally {
        largeHost.dispose();
      }
    }

    // 2. Expired-session switch races (Race A: pending run/start in discoveryLaunch; Race B: in-flight manual cancelDiscovery).
    const setupDiscoveryHarness = async (sessionId: string) => {
      const h = createHarness({
        enabled: true,
        generator: {
          kind: 'openai_compatible',
          canonicalBaseUrl: 'http://127.0.0.1:41234/v1',
          requestedModel: 'local-model',
          destinationClass: 'local',
          consentAvailable: true,
          generation: 1,
          keyPresent: false,
        },
        screener: null,
        caps: { requests: 10, bodyBytes: 100000, estimatedTokens: 100000 },
        remaining: { requests: 10, bodyBytes: 100000, estimatedTokens: 100000 },
      });
      await flush();
      h.setCustomFetch(url => {
        if (url.endsWith('/ai/uploads/list')) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              uploads: [{
                uploadId: 'u1',
                name: 'doc.txt',
                bytes: 12,
                sha256: 'a'.repeat(64),
                archive: false,
                members: [{ occurrenceId: 'occ-1', path: 'doc.txt', format: 'txt', bytes: 12 }],
              }],
              questions: [],
            }),
          });
        }
        if (url.endsWith('/ai/manifest/preview')) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              handle: 'm-prev-1',
              digest: 'd'.repeat(64),
              confirmations: [],
              display: {
                approvalCopy: 'Local',
                recipients: [],
                sources: [],
                questions: [],
                dataClasses: ['D2', 'D3'],
                exposedFields: [],
                caps: { requests: 10, bodyBytes: 100000, estimatedTokens: 100000 },
                tools: [],
                decisions: [],
              },
            }),
          });
        }
        if (url.endsWith('/ai/manifest/approve')) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({ ok: true, startHandle: 'start-1', digest: 'd'.repeat(64) }),
          });
        }
        return null;
      });
      h.mounted.observe(h.makeSession(sessionId), h.design);
      await flush();
      const sourceBox = h.doc.root.querySelectorAll('input').find(el => el.name === 'discoverySource')!;
      sourceBox.checked = true;
      sourceBox.parent?.parent?.parent?.parent?.dispatchEvent({ type: 'change', target: sourceBox });
      h.submitConsent('discovery', ['D2', 'D3']);
      await flush();
      const previewBtn = h.doc.root.querySelectorAll('button').find(b => b.textContent === 'Preview discovery manifest')!;
      const approveBtn = h.doc.root.querySelectorAll('button').find(b => b.textContent === 'Approve discovery manifest')!;
      const startBtn = h.doc.root.querySelectorAll('button').find(b => b.textContent === 'Start approved discovery run')!;
      const cancelBtn = h.doc.root.querySelectorAll('button').find(b => b.textContent === 'Cancel discovery run')!;
      previewBtn.click();
      await flush();
      approveBtn.click();
      await flush();
      return { h, startBtn, cancelBtn };
    };

    // Race A: pending run/start rejects (403), discoveryLaunch attempts stopDiscovery (403) while cancelForSessionSwitch awaits discoveryLaunch.
    {
      const { h, startBtn } = await setupDiscoveryHarness('sess-race-a');
      let resolveStart!: (res: { ok: boolean; status: number; json: () => Promise<unknown> }) => void;
      h.setCustomFetch((url, body) => {
        if (url.endsWith('/ai/run/start')) {
          return new Promise(resolve => { resolveStart = resolve; });
        }
        if (url.endsWith('/ai/run/cancel') || (url.endsWith('/ai/consent') && body.action === 'revoke')) {
          return Promise.resolve({ ok: false, status: 403, json: async () => ({ ok: false, error: 'ai_request_refused' }) });
        }
        return null;
      });
      startBtn.click();
      await flush();
      const switchPromise = h.mounted.cancelForSessionSwitch();
      resolveStart({ ok: false, status: 403, json: async () => ({ ok: false, error: 'ai_request_refused' }) });
      await expect(switchPromise).resolves.toBeUndefined();
      expect(h.requests.some(req => req.url.endsWith('/ai/run/cancel'))).toBe(true);
      expect(h.requests.some(req => req.url.endsWith('/ai/consent') && req.body.action === 'revoke')).toBe(true);
    }

    // Race A fail-closed: 500 on run/cancel during pending discoveryLaunch still rejects cancelForSessionSwitch.
    {
      const { h, startBtn } = await setupDiscoveryHarness('sess-race-a-500');
      let resolveStart!: (res: { ok: boolean; status: number; json: () => Promise<unknown> }) => void;
      h.setCustomFetch(url => {
        if (url.endsWith('/ai/run/start')) {
          return new Promise(resolve => { resolveStart = resolve; });
        }
        if (url.endsWith('/ai/run/cancel')) {
          return Promise.resolve({ ok: false, status: 500, json: async () => ({ ok: false, error: 'internal_error' }) });
        }
        return null;
      });
      startBtn.click();
      await flush();
      const switchPromise = h.mounted.cancelForSessionSwitch();
      resolveStart({ ok: false, status: 500, json: async () => ({ ok: false, error: 'internal_error' }) });
      await expect(switchPromise).rejects.toThrow('Workbench refused the request.');
    }

    // Race B: manual cancelDiscovery() starts run.cancelRequest with allowExpired:false; cancelForSessionSwitch joins it and succeeds on 403.
    {
      const { h, startBtn, cancelBtn } = await setupDiscoveryHarness('sess-race-b');
      let resolveCancel!: (res: { ok: boolean; status: number; json: () => Promise<unknown> }) => void;
      let cancelCalls = 0;
      h.setCustomFetch((url, body) => {
        if (url.endsWith('/ai/run/start')) {
          return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true, runId: 'run-b' }) });
        }
        if (url.endsWith('/ai/run/review')) {
          return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true, status: 'pending' }) });
        }
        if (url.endsWith('/ai/run/cancel')) {
          cancelCalls += 1;
          if (cancelCalls === 1) {
            return new Promise(resolve => { resolveCancel = resolve; });
          }
          return Promise.resolve({ ok: false, status: 403, json: async () => ({ ok: false, error: 'ai_request_refused' }) });
        }
        if (url.endsWith('/ai/consent') && body.action === 'revoke') {
          return Promise.resolve({ ok: false, status: 403, json: async () => ({ ok: false, error: 'ai_request_refused' }) });
        }
        return null;
      });
      startBtn.click();
      await flush();
      cancelBtn.click();
      await flush();
      const switchPromise = h.mounted.cancelForSessionSwitch();
      resolveCancel({ ok: false, status: 403, json: async () => ({ ok: false, error: 'ai_request_refused' }) });
      await expect(switchPromise).resolves.toBeUndefined();
      expect(h.requests.some(req => req.url.endsWith('/ai/consent') && req.body.action === 'revoke')).toBe(true);
    }
  });

  it('preserves AI-off default and empty key state across host restart with saved destination preferences', async () => {
    const dir = await fs.mkdtemp(join(tmpdir(), 'bp-pr1e-host-restart-'));
    const token = randomBytes(32).toString('hex');
    const postJson = (port: number, route: string, payload: unknown): Promise<{ status: number; body: Record<string, unknown> }> =>
      new Promise((resolve, reject) => {
        const data = Buffer.from(JSON.stringify(payload), 'utf8');
        const req = http.request({
          host: '127.0.0.1',
          port,
          path: route,
          method: 'POST',
          agent: false,
          headers: {
            Origin: `http://127.0.0.1:${port}`,
            'Sec-Fetch-Site': 'same-origin',
            'X-Workbench-Token': token,
            'Content-Type': 'application/json',
            'Content-Length': String(data.length),
          },
        }, res => {
          let text = '';
          res.setEncoding('utf8');
          res.on('data', chunk => { text += chunk; });
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(text) as Record<string, unknown> }));
        });
        req.on('error', reject);
        req.end(data);
      });
    const startHost = async () => {
      const store = new SessionStore();
      const host = createWorkbenchAiHost({
        store,
        launchToken: token,
        diagnosticsSafe: true,
        preferencesDirectory: dir,
        environment: {},
      });
      const api = createWorkbenchApi({
        store,
        aiHost: host,
        authoring: defaultAuthoringDeps,
        now: () => new Date().toISOString(),
        runner: { run: async () => { throw new Error('Unexpected compute'); }, terminateFor: async () => undefined },
      });
      const server = createWorkbenchServer({ api, diagnosticsSafe: true, ai: { launchToken: token, host } });
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('Unexpected server address');
      return {
        port: addr.port,
        async dispose() {
          await new Promise<void>(resolve => server.close(() => resolve()));
          host.dispose();
        },
      };
    };
    let first: Awaited<ReturnType<typeof startHost>> | undefined;
    let second: Awaited<ReturnType<typeof startHost>> | undefined;
    try {
      first = await startHost();
      const applyRes = await postJson(first.port, '/api/workbench/ai/settings', {
        action: 'apply',
        enabled: true,
        preferences: {
          generator: {
            kind: 'openai',
            canonicalBaseUrl: 'https://api.openai.com',
            requestedModel: 'gpt-5.2',
          },
          caps: { requests: 10, bodyBytes: 100000, estimatedTokens: 100000 },
        },
      });
      expect(applyRes.status).toBe(200);
      const readRes = await postJson(first.port, '/api/workbench/ai/settings', { action: 'read' });
      const firstSettings = readRes.body.settings as { generator: { generation: number } };
      const keyRes = await postJson(first.port, '/api/workbench/ai/key', {
        action: 'set',
        binding: { role: 'generator', kind: 'openai', canonicalBaseUrl: 'https://api.openai.com', generation: firstSettings.generator.generation },
        key: 'example-key-placeholder-host',
      });
      expect(keyRes.status).toBe(200);
      const saveRes = await postJson(first.port, '/api/workbench/ai/settings', { action: 'save' });
      expect(saveRes.status).toBe(200);
      await first.dispose();
      first = undefined;

      // Restart host against the same preferences directory.
      second = await startHost();
      const restartedRead = await postJson(second.port, '/api/workbench/ai/settings', { action: 'read' });
      expect(restartedRead.status).toBe(200);
      expect(restartedRead.body).toMatchObject({
        ok: true,
        settings: {
          enabled: false,
          remaining: { requests: 10, bodyBytes: 100000, estimatedTokens: 100000 },
          generator: {
            kind: 'openai',
            canonicalBaseUrl: 'https://api.openai.com',
            requestedModel: 'gpt-5.2',
            keyPresent: false,
          },
        },
      });
    } finally {
      await first?.dispose();
      await second?.dispose();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('requires verification grant scope details for D3 opt-ins when hydrated from verification/findings', async () => {
    const baseSettings: SettingsState = {
      enabled: true,
      generator: {
        kind: 'openai_compatible',
        canonicalBaseUrl: 'http://127.0.0.1:41234/v1',
        requestedModel: 'local-model',
        destinationClass: 'local',
        consentAvailable: true,
        generation: 1,
        keyPresent: false,
      },
      screener: null,
      caps: { requests: 10, bodyBytes: 100000, estimatedTokens: 100000 },
    };

    // Case 1: verificationConsented: true without verificationGrant only establishes baseline D1; D3 opt-ins must still be blocked.
    {
      const h = createHarness(baseSettings);
      await flush();
      h.setCustomFetch(url => {
        if (url.endsWith('/ai/verification/findings')) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              verificationConsented: true,
              documentRevision: 1,
              snapshotDigest: 's'.repeat(64),
              sessionSnapshotDigest: 'a'.repeat(64),
              technicalEvidenceDigest: 't'.repeat(64),
              findings: [],
            }),
          });
        }
        return null;
      });
      h.mounted.observe(h.makeSession('sess-ver-no-scope'), h.design);
      await flush();

      expect(h.mounted.taskReadiness('verification', { verificationOptIns: [] }).ready).toBe(true);
      const withCommercial = h.mounted.taskReadiness('verification', { verificationOptIns: ['commercialFields'] });
      expect(withCommercial.ready).toBe(false);
      expect(withCommercial.items.map(item => item.id)).toContain('task_data_classes');
      const withQuotes = h.mounted.taskReadiness('verification', { verificationOptIns: ['acceptedQuotes'] });
      expect(withQuotes.ready).toBe(false);
      expect(withQuotes.items.map(item => item.id)).toContain('task_data_classes');
    }

    // Case 2: verificationConsented: true with server verificationGrant hydrates exact D3/opt-in scope.
    {
      const h = createHarness(baseSettings);
      await flush();
      h.setCustomFetch(url => {
        if (url.endsWith('/ai/verification/findings')) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              verificationConsented: true,
              verificationGrant: {
                roles: ['generator'],
                dataClasses: ['D1', 'D3'],
                optIns: ['commercialFields'],
              },
              documentRevision: 1,
              snapshotDigest: 's'.repeat(64),
              sessionSnapshotDigest: 'a'.repeat(64),
              technicalEvidenceDigest: 't'.repeat(64),
              findings: [],
            }),
          });
        }
        return null;
      });
      h.mounted.observe(h.makeSession('sess-ver-with-scope'), h.design);
      await flush();

      expect(h.mounted.taskReadiness('verification', { verificationOptIns: [] }).ready).toBe(true);
      expect(h.mounted.taskReadiness('verification', { verificationOptIns: ['commercialFields'] }).ready).toBe(true);
      const missingQuotes = h.mounted.taskReadiness('verification', { verificationOptIns: ['acceptedQuotes'] });
      expect(missingQuotes.ready).toBe(false);
      expect(missingQuotes.items.map(item => item.id)).toContain('task_data_classes');
    }
  });

  it('preserves exact bodyBytes on settings render-then-submit for small, 1 MiB, and default caps', async () => {
    const html = readFileSync(require.resolve('../../../../src/blueprint/workbench/ui/index.html'), 'utf8');
    const inputMatch = html.match(/<input\b[^>]*\bname="bodyBytes"[^>]*>/);
    expect(inputMatch).not.toBeNull();
    const inputTag = inputMatch![0];
    expect(inputTag).toMatch(/\bstep="any"/);
    const minMatch = inputTag.match(/\bmin="([^"]+)"/);
    expect(minMatch).not.toBeNull();
    const minAttr = Number(minMatch![1]);

    for (const bodyBytes of [1, 1000, 5242, 5243, 1_048_576, A7_LIMITS.launch.bodyBytes]) {
      const h = createHarness({
        enabled: true,
        generator: {
          kind: 'openai',
          canonicalBaseUrl: 'https://api.openai.com',
          requestedModel: 'gpt-5.2',
          destinationClass: 'hosted',
          consentAvailable: true,
          generation: 1,
          keyPresent: false,
        },
        screener: null,
        caps: { requests: 10, bodyBytes, estimatedTokens: 100_000 },
      });
      await flush();

      const settingsForm = h.doc.elements['ai-settings-form'];
      const rendered = settingsForm.elements.bodyBytes.value;
      expect(rendered).not.toMatch(/[eE]/);
      expect(Number(rendered)).toBeGreaterThanOrEqual(minAttr);

      settingsForm.dispatchEvent({ type: 'submit', target: settingsForm });
      await flush();

      const applyCall = h.requests.find(req => req.url.endsWith('/ai/settings') && req.body.action === 'apply');
      expect(applyCall).toBeDefined();
      const prefs = applyCall!.body.preferences as { caps: { requests: number; bodyBytes: number; estimatedTokens: number } };
      expect(prefs.caps.bodyBytes).toBe(bodyBytes);
    }
  });
});
