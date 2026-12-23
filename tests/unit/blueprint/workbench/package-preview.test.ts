import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

// Panel actions have their own tests. No pending intake in this shell fixture.
const panels = Object.fromEntries(['Delivery', 'Materials', 'Intake', 'Resume', 'Agenda'].map(name => [`Workbench${name}`, { mount: () => ({ sync: () => undefined, dateSelection: () => ({ stale: false }), opened: () => undefined, mayLeave: () => true }) }]));
// Keep these shell races independent of the reader. The browser suite exercises
// real checksums, exact ZIP contents, hostile text and both audiences.
const WorkbenchPackageReader = { documents: [['index.html'], ['discovery.md'], ['package-manifest.json']], matches: async () => true, render: () => undefined };

test('keeps the selected artifact when a replacement package finishes after selection', async () => {
  class Element {
    classList = { add: jest.fn(), remove: jest.fn(), toggle: jest.fn() };
    value = ''; textContent = ''; disabled = false; elements: Element[] = []; options: Element[] = [];
    listeners: Record<string, (event?: unknown) => unknown> = {};
    addEventListener(type: string, listener: (event?: unknown) => unknown) { this.listeners[type] = listener; }
    closest() { return { querySelectorAll: () => [], addEventListener: () => {} }; }
    replaceChildren() { this.options = []; this.value = ''; }
    append(option: Element) { this.options.push(option); if (this.options.length === 1) this.value = option.value; }
  }
  const nodes: Record<string, Element> = {};
  const get = (id: string) => nodes[id] ??= new Element();
  const document = { querySelector: () => ({ content: 'launch' }), getElementById: get, createElement: () => new Element(), addEventListener: jest.fn() };
  let finish: (result: unknown) => void = () => {};
  const life = { state: () => ({ session: { sessionId: 'session' }, document: { history: { baselines: [{ id: 'bl_1' }] } } }), generatePackage: () => new Promise(resolve => { finish = resolve; }) };
  const adapter = { snapshot: () => ({}), subscribe: () => {} };
  const window = { fetch: () => {}, WorkbenchLifecycle: { createLifecycle: () => life }, WorkbenchOrdinaryAdapter: { create: () => adapter }, ...panels, WorkbenchPackageReader, WorkbenchView: { pendingFields: require('../../../../src/blueprint/workbench/ui/view.js').pendingFields, changedSections: require('../../../../src/blueprint/workbench/ui/view.js').changedSections, mount: () => ({}) }, addEventListener: () => {} };
  runInNewContext(readFileSync(join(__dirname, '../../../../src/blueprint/workbench/ui/app.js'), 'utf8'), { document, window });

  get('package-audience').value = 'external_review';
  get('package-baseline').value = 'bl_1';
  const manifest = { audience: 'external_review', baselineRef: 'x-000000000001' };
  const manifestJson = JSON.stringify(manifest);
  const first = get('generate-package').listeners.click() as Promise<void>;
  finish({ ok: true, manifest, artifacts: { 'discovery.md': 'old', 'index.html': 'old markup', 'package-manifest.json': manifestJson } }); await first;
  const replacement = get('generate-package').listeners.click() as Promise<void>;
  get('package-artifact').value = 'index.html'; get('package-artifact').listeners.change();
  finish({ ok: true, manifest, artifacts: { 'discovery.md': 'safe', 'index.html': '<script>synthetic()</script>', 'package-manifest.json': manifestJson } }); await replacement;
  expect(get('package-artifact').value).toBe('index.html');
  expect(get('package-preview').textContent).toBe('<script>synthetic()</script>');
});

test('ignores a delayed package response after a newer audience click clears preview and ZIP state', async () => {
  class Element {
    classList = { add: jest.fn(), remove: jest.fn(), toggle: jest.fn() };
    value = ''; textContent = ''; disabled = false; elements: Element[] = []; options: Element[] = [];
    listeners: Record<string, (event?: unknown) => unknown> = {};
    addEventListener(type: string, listener: (event?: unknown) => unknown) { this.listeners[type] = listener; }
    closest() { return { querySelectorAll: () => [], addEventListener: () => {} }; }
    replaceChildren() { this.options = []; this.value = ''; }
    append(option: Element) { this.options.push(option); if (this.options.length === 1) this.value = option.value; }
  }
  const nodes: Record<string, Element> = {};
  const get = (id: string) => nodes[id] ??= new Element();
  const document = { querySelector: () => ({ content: 'launch' }), getElementById: get, createElement: () => new Element(), addEventListener: jest.fn() };
  let finishInternal: (result: unknown) => void = () => {};
  const life = {
    state: () => ({ session: { sessionId: 'session' }, document: { history: { baselines: [{ id: 'bl_1' }] } } }),
    generatePackage: (_b: string, audience: string) => audience === 'internal_full'
      ? new Promise(resolve => { finishInternal = resolve; })
      : Promise.resolve({ ok: false }),
  };
  const adapter = { snapshot: () => ({}), subscribe: () => {} };
  const window = {
    fetch: () => {},
    WorkbenchLifecycle: { createLifecycle: () => life },
    WorkbenchOrdinaryAdapter: { create: () => adapter },
    ...panels, WorkbenchPackageReader, WorkbenchView: { pendingFields: require('../../../../src/blueprint/workbench/ui/view.js').pendingFields, changedSections: require('../../../../src/blueprint/workbench/ui/view.js').changedSections, mount: () => ({}), buildStoredZip: () => new Uint8Array([1]), packageZipName: () => 'blueprint-internal-bl_1.zip' },
    addEventListener: () => {},
  };
  runInNewContext(readFileSync(join(__dirname, '../../../../src/blueprint/workbench/ui/app.js'), 'utf8'), { document, window });

  get('download-package-zip').disabled = true;
  get('package-baseline').value = 'bl_1';
  get('package-audience').value = 'internal_full';
  const staleRequest = get('generate-package').listeners.click() as Promise<void>;
  get('package-audience').value = 'external_review';
  await (get('generate-package').listeners.click() as Promise<void>);
  expect(get('download-package-zip').disabled).toBe(true);

  const intManifest = { audience: 'internal_full', baselineRef: 'bl_1' };
  finishInternal({ ok: true, manifest: intManifest, artifacts: { 'discovery.md': 'int', 'package-manifest.json': JSON.stringify(intManifest) } });
  await staleRequest;
  expect(get('download-package-zip').disabled).toBe(true);
  expect(get('package-audience-banner').textContent).toBe('');
});

test('ignores a delayed package response when #package-audience or #package-baseline changes while pending', async () => {
  class Element {
    classList = { add: jest.fn(), remove: jest.fn(), toggle: jest.fn() };
    value = ''; textContent = ''; disabled = false; elements: Element[] = []; options: Element[] = [];
    listeners: Record<string, (event?: unknown) => unknown> = {};
    addEventListener(type: string, listener: (event?: unknown) => unknown) { this.listeners[type] = listener; }
    closest() { return { querySelectorAll: () => [], addEventListener: () => {} }; }
    replaceChildren() { this.options = []; this.value = ''; }
    append(option: Element) { this.options.push(option); if (this.options.length === 1) this.value = option.value; }
  }
  const nodes: Record<string, Element> = {};
  const get = (id: string) => nodes[id] ??= new Element();
  const document = { querySelector: () => ({ content: 'launch' }), getElementById: get, createElement: () => new Element(), addEventListener: jest.fn() };
  let finish: (result: unknown) => void = () => {};
  const life = {
    state: () => ({ session: { sessionId: 'session' }, document: { history: { baselines: [{ id: 'bl_1' }] } } }),
    generatePackage: () => new Promise(resolve => { finish = resolve; }),
  };
  const adapter = { snapshot: () => ({}), subscribe: () => {} };
  const window = {
    fetch: () => {},
    WorkbenchLifecycle: { createLifecycle: () => life },
    WorkbenchOrdinaryAdapter: { create: () => adapter },
    ...panels, WorkbenchPackageReader, WorkbenchView: { pendingFields: require('../../../../src/blueprint/workbench/ui/view.js').pendingFields, changedSections: require('../../../../src/blueprint/workbench/ui/view.js').changedSections, mount: () => ({}), buildStoredZip: () => new Uint8Array([1]), packageZipName: () => 'blueprint-internal-bl_1.zip' },
    addEventListener: () => {},
  };
  runInNewContext(readFileSync(join(__dirname, '../../../../src/blueprint/workbench/ui/app.js'), 'utf8'), { document, window });

  get('download-package-zip').disabled = true;
  get('package-baseline').value = 'bl_1';
  get('package-audience').value = 'internal_full';
  const req1 = get('generate-package').listeners.click() as Promise<void>;
  get('package-audience').value = 'external_review';
  get('package-audience').listeners.change();
  get('package-audience').value = 'internal_full';
  get('package-audience').listeners.change();
  const intManifest = { audience: 'internal_full', baselineRef: 'bl_1' };
  finish({ ok: true, manifest: intManifest, artifacts: { 'discovery.md': 'stale', 'package-manifest.json': JSON.stringify(intManifest) } });
  await req1;
  expect(get('package-preview').textContent).toBe('');
  expect(get('package-audience-banner').textContent).toBe('');
  expect(get('download-package-zip').disabled).toBe(true);

  const req2 = get('generate-package').listeners.click() as Promise<void>;
  get('package-baseline').value = 'bl_2';
  finish({ ok: true, manifest: intManifest, artifacts: { 'discovery.md': 'stale-baseline', 'package-manifest.json': JSON.stringify(intManifest) } });
  await req2;
  expect(get('package-preview').textContent).toBe('');
  expect(get('package-audience-banner').textContent).toBe('');
  expect(get('download-package-zip').disabled).toBe(true);
});

test('locks #generate-package and ignores clicks while open-file is reading a local engagement', async () => {
  class Element {
    classList = { add: jest.fn(), remove: jest.fn(), toggle: jest.fn() };
    value = ''; textContent = ''; disabled = false; hidden = false;
    elements: Element[] = []; options: Element[] = []; files: unknown[] = [];
    private attrs = new Map<string, string>();
    getAttribute(name: string) { return this.attrs.get(name) ?? null; }
    setAttribute(name: string, value: string) { this.attrs.set(name, value); }
    dataset: Record<string, string> = {};
    listeners: Record<string, (event?: unknown) => unknown> = {};
    addEventListener(type: string, listener: (event?: unknown) => unknown) { this.listeners[type] = listener; }
    closest() { return { querySelectorAll: () => [], addEventListener: () => {} }; }
    replaceChildren() { this.options = []; this.value = ''; }
    append(option: Element) { this.options.push(option); if (this.options.length === 1) this.value = option.value; }
  }
  const nodes: Record<string, Element> = {};
  const get = (id: string) => nodes[id] ??= new Element();
  const document = { querySelector: () => ({ content: 'launch' }), getElementById: get, createElement: () => new Element(), addEventListener: jest.fn() };

  let resolveBuffer: (buf: ArrayBuffer) => void = () => {};
  const generateCalls: unknown[] = [];
  const openCalls: unknown[] = [];
  const file = {
    name: 'engagement.json',
    size: 16,
    arrayBuffer: () => new Promise<ArrayBuffer>(resolve => { resolveBuffer = resolve; }),
  };
  const life = {
    state: () => ({ session: null, busy: false, pending: {}, largeReviewPages: 0 }),
    idleTiming: () => ({ hasSession: false, unsaved: false, remainingMs: null }),
    hasCredentialInRenderPayload: () => false,
    invalidateRepairPreview: () => {},
    largeReviewProgress: () => null,
    openFile: async (bytes: Uint8Array) => { openCalls.push(bytes); return { ok: true }; },
    generatePackage: async (...args: unknown[]) => { generateCalls.push(args); return { ok: false }; },
  };
  const adapter = { snapshot: () => ({}), subscribe: () => {} };
  const window = {
    fetch: () => {},
    clearTimeout: () => {},
    WorkbenchLifecycle: { createLifecycle: () => life },
    WorkbenchOrdinaryAdapter: { create: () => adapter },
    ...panels, WorkbenchPackageReader, WorkbenchView: { pendingFields: require('../../../../src/blueprint/workbench/ui/view.js').pendingFields, changedSections: require('../../../../src/blueprint/workbench/ui/view.js').changedSections, mount: () => ({ clear() {}, clearBankSelection() {}, render() {} }) },
    addEventListener: () => {},
  };
  runInNewContext(readFileSync(join(__dirname, '../../../../src/blueprint/workbench/ui/app.js'), 'utf8'), { document, window });

  get('open-file').files = [file];
  get('package-audience').value = 'external_review';
  get('package-baseline').value = 'bl_1';
  const openPromise = get('open-file-button').listeners.click() as Promise<void>;

  expect(get('generate-package').disabled).toBe(true);
  await (get('generate-package').listeners.click() as Promise<void>);
  expect(generateCalls).toHaveLength(0);

  resolveBuffer(new Uint8Array([123, 125]).buffer);
  await openPromise;
  expect(openCalls).toHaveLength(1);
  // The file lock is released, but this fixture still has no active session or valid baseline.
  expect(get('open-file').disabled).toBe(false);
  expect(get('generate-package').disabled).toBe(true);
  await get('generate-package').listeners.click();
  expect(generateCalls).toHaveLength(0);
});

test('R3 Bet 3: buildRecipientTour builds read-only stops from verified External artifacts only and refuses Internal packages', () => {
  const reader = require('../../../../src/blueprint/workbench/ui/package-reader.js');
  const { createBaseline } = require('../../../../src/blueprint/engagement/baselines');
  const { generatePackage } = require('../../../../src/blueprint/engagement/packages/generate');

  const doc = JSON.parse(readFileSync(join(__dirname, '../../../../src/blueprint/workbench/starter-example.json'), 'utf8'));
  doc.discovery.interviewNotes = 'PRIVATE_NOTE_BET3_UNIT_DO_NOT_LEAK';
  const frozen = createBaseline(doc, { now: () => '2026-12-16T12:00:00.000Z', newId: (p: string) => `${p}_00000001` });
  expect(frozen.ok).toBe(true);
  const ext = generatePackage(frozen.document, frozen.document.history.baselines[0].id, 'external_review', {
    generatedAt: '2026-12-16T12:01:00.000Z',
    packageId: 'pkg_00000001',
  });
  const intl = generatePackage(frozen.document, frozen.document.history.baselines[0].id, 'internal_full', {
    generatedAt: '2026-12-16T12:01:00.000Z',
    packageId: 'pkg_00000002',
  });

  // Refuses Internal packages
  expect(reader.buildRecipientTour(intl.artifacts, intl.manifest)).toBeNull();

  // Builds complete sponsor rehearsal tour from verified External artifacts
  const tour = reader.buildRecipientTour(ext.artifacts, ext.manifest, 'Baseline 1');
  expect(tour).toBeTruthy();
  expect(tour.baselineRef).toBe(ext.manifest.baselineRef);
  expect(tour.baselineLabel).toBe('Baseline 1');
  expect(tour.stops.map((s: any) => s.id)).toEqual(['purpose', 'scope', 'exclusions', 'decisions', 'acceptance']);
  expect(tour.stops.every((s: any) => Array.isArray(s.passages) && s.passages.length > 0)).toBe(true);
  expect(JSON.stringify(tour)).not.toContain('PRIVATE_NOTE_BET3_UNIT_DO_NOT_LEAK');
  expect(intl.artifacts['discovery.md']).toContain('PRIVATE_NOTE_BET3_UNIT_DO_NOT_LEAK');
});

test('R3 Item 4: buildExportCheckCard inspects real package contents rather than assuming zeros for External or Internal', () => {
  const { readFileSync } = require('node:fs');
  const { join } = require('node:path');
  const { createBaseline } = require('../../../../src/blueprint/engagement/baselines');
  const { generatePackage } = require('../../../../src/blueprint/engagement/packages/generate');
  const reader = require('../../../../src/blueprint/workbench/ui/package-reader.js');
  expect(typeof reader.buildExportCheckCard).toBe('function');

  const doc = JSON.parse(readFileSync(join(__dirname, '../../../../src/blueprint/workbench/starter-example.json'), 'utf8'));
  doc.context.purpose = 'Reconcile paid orders at daily close.';
  doc.discovery.interviewNotes = 'Private facilitator note for check card verification.';
  const frozen = createBaseline(doc, { newId: (p: string) => `${p}_00000002`, now: () => '2026-12-16T00:00:00.000Z' });
  expect(frozen.ok).toBe(true);
  const baselineId = frozen.document.history.baselines[0].id;

  const ext = generatePackage(frozen.document, baselineId, 'external_review', { generatedAt: '2026-12-16T00:00:00.000Z', packageId: 'pkg_0000000000000014' });
  const intl = generatePackage(frozen.document, baselineId, 'internal_full', { generatedAt: '2026-12-16T00:00:00.000Z', packageId: 'pkg_0000000000000015' });

  const extCard = reader.buildExportCheckCard(ext.artifacts, ext.manifest, { baselineLabel: 'Baseline 2', isCurrent: true });
  expect(extCard.internalNotesCount).toBe(0);
  expect(extCard.privateQuotesCount).toBe(0);
  expect(extCard.summary).toBe('External · Baseline 2 (current) · 0 internal notes · 0 private quotes');

  const intlCard = reader.buildExportCheckCard(intl.artifacts, intl.manifest, { baselineLabel: 'Baseline 2', isCurrent: true });
  expect(intlCard.internalNotesCount).toBeGreaterThanOrEqual(2); // interview notes + commercial internal notes
  expect(intlCard.privateQuotesCount).toBe(3); // 3 Northwind responses
  expect(intlCard.summary).toContain('Internal · Baseline 2 (current)');
  expect(intlCard.summary).toContain('3 private quotes');

  // Prove it reads real contents rather than assuming External is always 0:
  const tamperedArtifacts = {
    ...ext.artifacts,
    'discovery.md': ext.artifacts['discovery.md'] + '\n## Interview notes\nInjected private note line\n\n## Responses\n| Id | Response |\n| --- | --- |\n| r1 | Injected quote |\n',
  };
  const tamperedCard = reader.buildExportCheckCard(tamperedArtifacts, ext.manifest, { baselineLabel: 'Baseline 2', isCurrent: false });
  expect(tamperedCard.internalNotesCount).toBe(1);
  expect(tamperedCard.privateQuotesCount).toBe(1);
  expect(tamperedCard.summary).toBe('External · Baseline 2 (earlier version) · 1 internal note · 1 private quote');
});

test('R3 Item 5: plain-text summaries for Meeting decisions and packages use readable names with zero IDs or Markdown symbols', () => {
  const { readFileSync } = require('node:fs');
  const { join } = require('node:path');
  const { createBaseline } = require('../../../../src/blueprint/engagement/baselines');
  const { generatePackage } = require('../../../../src/blueprint/engagement/packages/generate');
  const reader = require('../../../../src/blueprint/workbench/ui/package-reader.js');
  const agenda = require('../../../../src/blueprint/workbench/ui/agenda.js');
  const view = require('../../../../src/blueprint/workbench/ui/view.js');

  expect(typeof agenda.formatMeetingPlainText).toBe('function');
  expect(typeof reader.buildPackagePlainTextSummary).toBe('function');

  const meetingText = agenda.formatMeetingPlainText({
    title: 'Northwind Storefront to ERP',
    items: [
      {
        key: 'finding:risk_a000000000000001',
        subject: '## Decide how to handle risk risk_a000000000000001 — **Protected** `contact` fields',
        nextAction: '> Confirm [threshold](https://example.invalid): Hold orders > 500 and quantity * price >= 900 (~5ms tolerance, Order #3).',
        stage: 'business_review',
        owner: 'integration_architect',
      },
      {
        key: 'finding:unassigned_1',
        subject: 'Confirm tax code for x-00000000a001',
        nextAction: 'Confirm before baseline freeze.',
        stage: 'technical_handoff',
        owner: null,
      },
    ],
    notesByKey: new Map([['finding:risk_a000000000000001', { due: '2026-12-20', lastContact: '2026-12-15' }]]),
    displayIdentifier: view.displayIdentifier,
  });
  expect(meetingText).toContain('Integration architect');
  expect(meetingText).toContain('Unassigned');
  expect(meetingText).toContain('2026-12-20');
  expect(meetingText).toContain('Protected contact fields');
  expect(meetingText).toContain('Hold orders > 500');
  expect(meetingText).toContain('quantity * price >= 900');
  expect(meetingText).toContain('(~5ms tolerance, Order #3)');
  expect(meetingText).not.toMatch(/\b(?:req|del|risk|fu|dec|inc|exc|out|ac|ms|map|obj|sys|tr|own|ev|q|resp|contra|bl|acc|pkg|eng|link)_[a-f0-9]{4,}\b/i);
  expect(meetingText).not.toMatch(/\bx-[a-f0-9]{6,}\b/i);
  expect(meetingText).not.toContain('**');
  expect(meetingText).not.toContain('`');
  expect(meetingText).not.toContain('[threshold](');
  expect(meetingText).not.toMatch(/^\s*(?:#{1,6}\s|>\s|\|)/m);

  const doc = JSON.parse(readFileSync(join(__dirname, '../../../../src/blueprint/workbench/starter-example.json'), 'utf8'));
  doc.context.purpose = 'Reconcile paid orders at daily close.';
  doc.scope.requirements.push(
    {
      id: 'req_0000000000000091',
      status: 'active',
      shareable: true,
      externalAlias: 'x-000000000091',
      statement: 'Hold orders > 500',
      kind: 'business',
      sourceResponseIds: [],
    },
    {
      id: 'req_0000000000000092',
      status: 'active',
      shareable: true,
      externalAlias: 'x-000000000092',
      statement: 'quantity * price >= 900 (~5ms tolerance, Order #3)',
      kind: 'business',
      sourceResponseIds: [],
    },
  );
  const frozen = createBaseline(doc, { newId: (p: string) => `${p}_00000003`, now: () => '2026-12-16T00:00:00.000Z' });
  const baselineId = frozen.document.history.baselines[0].id;
  const ext = generatePackage(frozen.document, baselineId, 'external_review', { generatedAt: '2026-12-16T00:00:00.000Z', packageId: 'pkg_0000000000000016' });
  const pkgText = reader.buildPackagePlainTextSummary(ext.artifacts, ext.manifest, { baselineLabel: 'Baseline 1', isCurrent: true });

  expect(pkgText).toContain('External review package summary');
  expect(pkgText).toContain('Baseline 1 (current)');
  expect(pkgText).toContain('Paid storefront order to ERP sales order synchronization');
  expect(pkgText).toContain('Hold orders > 500');
  expect(pkgText).toContain('quantity * price >= 900 (~5ms tolerance, Order #3)');
  expect(pkgText).not.toContain('SYNTHETIC-INTERNAL-NOTE');
  expect(pkgText).not.toMatch(/\b(?:req|del|risk|fu|dec|inc|exc|out|ac|ms|map|obj|sys|tr|own|ev|q|resp|contra|bl|acc|pkg|eng|link)_[a-f0-9]{4,}\b/i);
  expect(pkgText).not.toMatch(/\bx-[a-f0-9]{6,}\b/i);
  expect(pkgText).not.toMatch(/^\s*(?:#{1,6}\s|>\s|\|)/m);
  expect(pkgText).not.toContain('**');
  expect(pkgText).not.toContain('`');
});

test('R3 B2-10: recipient tour decodes HTML entities in summaries and renderRecipientPassage returns null instead of falling back to an unrelated heading', () => {
  const { readFileSync } = require('node:fs');
  const { join } = require('node:path');
  const { createBaseline } = require('../../../../src/blueprint/engagement/baselines');
  const { generatePackage } = require('../../../../src/blueprint/engagement/packages/generate');
  const reader = require('../../../../src/blueprint/workbench/ui/package-reader.js');

  const doc = JSON.parse(readFileSync(join(__dirname, '../../../../src/blueprint/workbench/starter-example.json'), 'utf8'));
  doc.scope.requirements[0].statement = 'Orders #3 & #4 < 10';
  const frozen = createBaseline(doc, { newId: (p: string) => `${p}_00000010`, now: () => '2026-12-16T00:00:00.000Z' });
  const baselineId = frozen.document.history.baselines[0].id;
  const ext = generatePackage(frozen.document, baselineId, 'external_review', { generatedAt: '2026-12-16T00:00:00.000Z', packageId: 'pkg_000000000000001a' });

  const tour = reader.buildRecipientTour(ext.artifacts, ext.manifest, 'Baseline 1');
  const scopeStop = tour.stops.find((s: any) => s.id === 'scope');
  const reqPassage = scopeStop.passages.find((p: any) => p.heading === 'Requirements');
  expect(reqPassage.preview).toContain('Orders #3 & #4 < 10');
  expect(reqPassage.preview).not.toMatch(/&#35;|&amp;|&lt;/);

  // Missing heading must return null and NOT highlight an unrelated first heading
  const nodes: any[] = [];
  const makeNode = (tag: string) => {
    const el: any = {
      localName: tag.toLowerCase(),
      children: [] as any[],
      classList: { added: [] as string[], add(c: string) { this.added.push(c); } },
      append(...items: any[]) { for (const item of items) { if (item?.children && item.isFrag) this.children.push(...item.children); else this.children.push(item); } },
      replaceChildren() { this.children = []; },
      setAttribute() {},
      addEventListener() {},
      get textContent(): string { return this.children.map((c: any) => typeof c === 'string' ? c : c.textContent).join(''); },
      querySelectorAll(sel: string) {
        const tags = sel.split(',').map(s => s.trim().toLowerCase());
        const out: any[] = [];
        const walk = (n: any) => {
          if (n && typeof n === 'object') {
            if (tags.includes(n.localName)) out.push(n);
            for (const c of n.children ?? []) walk(c);
          }
        };
        walk(this);
        return out;
      },
      querySelector(sel: string) { return this.querySelectorAll(sel)[0] ?? null; },
    };
    nodes.push(el);
    return el;
  };
  const fakeDoc = {
    createDocumentFragment: () => ({ isFrag: true, children: [] as any[], append(...items: any[]) { this.children.push(...items); } }),
    createElement: (tag: string) => makeNode(tag),
    createTextNode: (t: string) => String(t),
  };
  const container = makeNode('div');
  const missing = reader.renderRecipientPassage(fakeDoc, container, 'discovery.md', ext.artifacts['discovery.md'], 'Nonexistent Heading B2-10');
  expect(missing).toBeNull();
  expect(nodes.some(n => n.classList.added.includes('bp-passage-target'))).toBe(false);
});

test('P2-2: formatMeetingPlainText preserves leading and post-newline comparison operators and ordinary record text exactly', () => {
  const agenda = require('../../../../src/blueprint/workbench/ui/agenda.js') as {
    formatMeetingPlainText: (opts: {
      title: string;
      items: Array<{
        key: string;
        subject: string;
        nextAction: string;
        stage: string | null;
        owner: string | null;
      }>;
    }) => string;
  };

  const out = agenda.formatMeetingPlainText({
    title: '>= 500 threshold review',
    items: [
      {
        key: 'follow_up:1',
        subject: '>= 500 requires approval',
        nextAction: '> 900 must be blocked',
        stage: 'business_review',
        owner: 'ops_lead',
      },
      {
        key: 'follow_up:2',
        subject: '< 100 auto-approves',
        nextAction: '<= 250 needs review',
        stage: 'technical_handoff',
        owner: 'ops_lead',
      },
      {
        key: 'follow_up:3',
        subject: 'Order rule:\n>= 500 requires approval\n> 900 must be blocked',
        nextAction: 'Lower tiers:\n< 100 auto-approves\n<= 250 needs review',
        stage: 'scope_acceptance',
        owner: 'ops_lead',
      },
      {
        key: 'follow_up:4',
        subject: 'Hold orders > 500',
        nextAction: 'quantity * price >= 900 (~5ms tolerance, Order #3) for req_a000000000000001',
        stage: null,
        owner: null,
      },
    ],
  });

  expect(out).toBe([
    'Internal meeting decisions summary (private — do not send to a client)',
    'Engagement: >= 500 threshold review',
    'Open decisions: 4',
    '',
    'Owner: ops_lead (3)',
    '1. >= 500 requires approval',
    '   Next: > 900 must be blocked',
    '   Blocks business review · No due date',
    '2. < 100 auto-approves',
    '   Next: <= 250 needs review',
    '   Blocks technical handoff · No due date',
    '3. Order rule:',
    '>= 500 requires approval',
    '> 900 must be blocked',
    '   Next: Lower tiers:',
    '< 100 auto-approves',
    '<= 250 needs review',
    '   Needed for recorded acceptance · No due date',
    '',
    'Unassigned (1)',
    '1. Hold orders > 500',
    '   Next: quantity * price >= 900 (~5ms tolerance, Order #3) for',
    '   Blocks no stage · No due date',
  ].join('\n') + '\n');
});

test('P2-A: production buildDecisionQueue() -> formatMeetingPlainText() strips Markdown structure while keeping literal comparisons', () => {
  const { readFileSync } = require('node:fs');
  const { join } = require('node:path');
  const { deriveReadiness } = require('../../../../src/blueprint/engagement/readiness');
  const { buildDecisionQueue } = require('../../../../src/blueprint/engagement/decisionQueue');
  const agenda = require('../../../../src/blueprint/workbench/ui/agenda.js');
  const view = require('../../../../src/blueprint/workbench/ui/view.js');

  const doc = JSON.parse(readFileSync(join(__dirname, '../../../../src/blueprint/workbench/starter-example.json'), 'utf8'));
  doc.context.title = '**Order** review';
  doc.discovery.followUps = [
    {
      id: 'fu_a000000000000011',
      status: 'active',
      state: 'open',
      ownerRole: 'integration_architect',
      text: '## Decide **tax** for `orders`',
      condition: '> Confirm [threshold](https://example.invalid)',
    },
    {
      id: 'fu_a000000000000012',
      status: 'active',
      state: 'open',
      ownerRole: 'integration_architect',
      text: '>= 500 requires approval',
      condition: '> 900 must be blocked',
    },
    {
      id: 'fu_a000000000000013',
      status: 'active',
      state: 'open',
      ownerRole: 'integration_architect',
      text: 'Tier rules:\n> 900 must be blocked\n>= 500 requires approval',
      condition: 'Hold orders > 500 and quantity * price >= 900',
    },
  ];

  const queue = buildDecisionQueue(doc, deriveReadiness(doc, {}));
  expect(queue.every((item: Record<string, unknown>) => !('markdown' in item))).toBe(true);
  const followUpItems = queue.filter((item: { kind: string }) => item.kind === 'follow_up');
  expect(followUpItems).toHaveLength(3);

  const plain = agenda.formatMeetingPlainText({
    title: doc.context.title,
    items: followUpItems,
    displayIdentifier: view.displayIdentifier,
  });

  expect(plain).toBe([
    'Internal meeting decisions summary (private — do not send to a client)',
    'Engagement: Order review',
    'Open decisions: 3',
    '',
    'Owner: Integration architect (3)',
    '1. Decide tax for orders',
    '   Next: Confirm threshold',
    '   Blocks no stage · No due date',
    '2. >= 500 requires approval',
    '   Next: > 900 must be blocked',
    '   Blocks no stage · No due date',
    '3. Tier rules:',
    '> 900 must be blocked',
    '>= 500 requires approval',
    '   Next: Hold orders > 500 and quantity * price >= 900',
    '   Blocks no stage · No due date',
  ].join('\n') + '\n');
});

test('P2-3: multiple spaces or tabs after > do not backtrack and eat literal comparisons in production buildDecisionQueue() -> formatMeetingPlainText()', () => {
  const { readFileSync } = require('node:fs');
  const { join } = require('node:path');
  const { deriveReadiness } = require('../../../../src/blueprint/engagement/readiness');
  const { buildDecisionQueue } = require('../../../../src/blueprint/engagement/decisionQueue');
  const agenda = require('../../../../src/blueprint/workbench/ui/agenda.js');
  const view = require('../../../../src/blueprint/workbench/ui/view.js');

  const doc = JSON.parse(readFileSync(join(__dirname, '../../../../src/blueprint/workbench/starter-example.json'), 'utf8'));
  doc.context.title = 'Threshold review';
  doc.discovery.followUps = [
    {
      id: 'fu_a000000000000021',
      status: 'active',
      state: 'open',
      ownerRole: 'integration_architect',
      text: '>  900 must be blocked',
      condition: '>   = 5',
    },
    {
      id: 'fu_a000000000000022',
      status: 'active',
      state: 'open',
      ownerRole: 'integration_architect',
      text: '>  Confirm the plan',
      condition: '>  $500',
    },
    {
      id: 'fu_a000000000000023',
      status: 'active',
      state: 'open',
      ownerRole: 'integration_architect',
      text: 'Rules:\n>  900 must be blocked\n>\t\t$500\n>   = 5',
      condition: '>\tConfirm the escalation',
    },
  ];

  const queue = buildDecisionQueue(doc, deriveReadiness(doc, {}));
  const followUpItems = queue.filter((item: { kind: string }) => item.kind === 'follow_up');
  expect(followUpItems).toHaveLength(3);

  const plain = agenda.formatMeetingPlainText({
    title: doc.context.title,
    items: followUpItems,
    displayIdentifier: view.displayIdentifier,
  });

  expect(plain).toBe([
    'Internal meeting decisions summary (private — do not send to a client)',
    'Engagement: Threshold review',
    'Open decisions: 3',
    '',
    'Owner: Integration architect (3)',
    '1. > 900 must be blocked',
    '   Next: > = 5',
    '   Blocks no stage · No due date',
    '2. Confirm the plan',
    '   Next: > $500',
    '   Blocks no stage · No due date',
    '3. Rules:',
    '> 900 must be blocked',
    '> $500',
    '> = 5',
    '   Next: Confirm the escalation',
    '   Blocks no stage · No due date',
  ].join('\n') + '\n');
});
