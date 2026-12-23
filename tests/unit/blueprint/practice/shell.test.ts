import { createPracticeApi } from '../../../../src/blueprint/practice/api';
import type { PracticeSessionDTO } from '../../../../src/blueprint/practice/contracts';
import { loadScenarioRepository } from '../../../../src/blueprint/practice/scenario';
import { PracticeStore } from '../../../../src/blueprint/practice/sessions';
import { HoldableRunner } from './holdableRunner';
import { counterDeps, T_LEARNER } from './support';
import { VERSION_POLICIES } from '../../../../src/blueprint/practice/versionPolicy';

const practiceAdapter = require('../../../../src/blueprint/practice/ui/practice-adapter.js');
const shellState = require('../../../../src/blueprint/practice/ui/practice-shell-state.js');
const courseUI = require('../../../../src/blueprint/practice/ui/course.js');

test('event_change_clears_all_prior_result_fields', async () => {
  class Element {
    textContent = ''; value = ''; disabled = false; children: Element[] = []; type = '';
    onclick?: () => Promise<void>; onchange?: () => void;
    append(...nodes: Element[]) { this.children.push(...nodes); if (!this.value && nodes[0]?.value) this.value = nodes[0].value; }
    replaceChildren(...nodes: Element[]) { this.children = []; this.textContent = ''; this.append(...nodes); }
    setAttribute() { /* accessibility metadata */ }
  }
  const root = new Element(); let finish!: (v: unknown) => void;
  const mounted = courseUI.mountSimulation({ document: { createElement: () => new Element() }, root,
    activity: { activityId: 'legacy-verification', label: 'Fixture simulation', events: [{ id: 'clean', label: 'Clean' }, { id: 'missing', label: 'Missing' }], choices: [{ id: 'fresh', label: 'Fresh' }] },
    run: () => new Promise(resolve => { finish = resolve; }) });
  const pending = mounted.run.onclick();
  mounted.event.value = 'missing'; mounted.event.onchange();
  finish({ verdict: 'fresh', explanation: 'OLD', executable: true, initialEligibility: true, reasons: ['OLD'], differences: ['OLD'], status: { state: 'OLD' } });
  await pending;
  for (const field of Object.values(mounted.results) as Element[]) expect(field.textContent).toBe('');
  const fresh = mounted.run.onclick(); finish({ verdict: 'blueprint_not_in_pull', explanation: 'Missing', executable: false, initialEligibility: true, reasons: [], differences: [], status: { state: 'success' } }); await fresh;
  expect(mounted.results.verdict.textContent).toContain('blueprint_not_in_pull');
  expect(mounted.results.executable.textContent).toContain('false');
  expect(mounted.results.initialEligibility).toBeDefined();
  expect(mounted.results.initialEligibility.textContent).toBe('Synthetic initial eligibility: true. No live authority.');
  mounted.event.value = 'clean'; mounted.event.onchange();
  for (const field of Object.values(mounted.results) as Element[]) expect(field.textContent).toBe('');
  const ineligible = mounted.run.onclick(); finish({ verdict: 'not_executable', explanation: 'Author excluded', executable: false, initialEligibility: false }); await ineligible;
  expect(mounted.results.initialEligibility.textContent).toBe('Synthetic initial eligibility: false. No live authority.');
  mounted.event.value = 'missing'; mounted.event.onchange();
  for (const field of Object.values(mounted.results) as Element[]) expect(field.textContent).toBe('');
});

function shellHarness() {
  let version = 0; let pending = 1; let current: any = { id: 'old', root: {} }; const released: string[] = [];
  const state = shellState.create({ fingerprint: () => `${version}:${pending}`, needsConsent: () => true,
    open: async (request: any) => request(), mount: (candidate: any) => { if (candidate.fail) throw new Error('mount'); return candidate; },
    current: () => current, adopt: (candidate: any) => { current = candidate; }, release: (candidate: any) => { released.push(candidate.id); },
    hasPending: () => pending > 0, persistAnswers: async () => true, save: async () => true, reload: jest.fn() });
  return { state, released, current: () => current, type: () => { version++; }, clear: () => { pending = 0; } };
}

test('new typing invalidates replacement consent even when pending count is unchanged', async () => {
  const h = shellHarness(); h.state.consent(); h.type();
  expect(await h.state.replace(async () => ({ id: 'new' }))).toBe(false); expect(h.current().id).toBe('old');
});
test('switch_requires_consent_and_cancel_preserves_pending_input', async () => {
  const h = shellHarness(); const old = h.current(); const open = jest.fn(async () => ({ id: 'new' }));
  expect(await h.state.replace(open)).toBe(false);
  expect(open).not.toHaveBeenCalled(); expect(h.current()).toBe(old);
  h.state.consent(); h.state.invalidate();
  expect(await h.state.replace(open)).toBe(false);
  expect(open).not.toHaveBeenCalled(); expect(h.current()).toBe(old);
  expect(await h.state.save()).toBe(false);
  h.state.consent(); expect(await h.state.replace(open)).toBe(true);
  expect(h.released).toEqual(['old']);
});
test('overlapping or failed opens preserve the old draft', async () => {
  const h = shellHarness(); h.state.consent(); let finish: (value: any) => void = () => {};
  const first = h.state.replace(() => new Promise(resolve => { finish = resolve; }));
  expect(await h.state.replace(async () => ({ id: 'second' }))).toBe(false);
  h.type(); finish({ id: 'candidate' }); expect(await first).toBe(false);
  expect(h.current().id).toBe('old'); expect(h.released).toEqual(['candidate']);
  h.state.consent(); expect(await h.state.replace(async () => { throw new Error('open'); })).toBe(false); expect(h.current().id).toBe('old');
});
test('mount failure restores the same root and releases only the candidate', async () => {
  const h = shellHarness(); const old = h.current(); h.state.consent();
  expect(await h.state.replace(async () => ({ id: 'candidate', fail: true }))).toBe(false);
  expect(h.current()).toBe(old); expect(h.released).toEqual(['candidate']);
});
test('rejected open or failed mount clears replacement consent until fresh consent is granted', async () => {
  type Candidate = { id: string; root?: object; fail?: boolean };
  let current: Candidate = { id: 'old', root: {} };
  const released: string[] = [];
  const open = jest.fn(async (request: () => Promise<Candidate>) => request());
  const state = shellState.create({
    fingerprint: () => '0:1',
    needsConsent: () => true,
    open,
    mount: (candidate: Candidate) => { if (candidate.fail) throw new Error('mount'); return candidate; },
    current: () => current,
    adopt: (candidate: Candidate) => { current = candidate; },
    release: (candidate: Candidate) => { released.push(candidate.id); },
    hasPending: () => true,
    persistAnswers: async () => true,
    save: async () => true,
    reload: jest.fn(),
  });

  state.consent();
  expect(await state.replace(async () => { throw new Error('open failed'); })).toBe(false);
  expect(open).toHaveBeenCalledTimes(1);
  expect(current.id).toBe('old');

  const second = jest.fn(async () => ({ id: 'new' }));
  expect(await state.replace(second)).toBe(false);
  expect(open).toHaveBeenCalledTimes(1);
  expect(second).not.toHaveBeenCalled();
  expect(current.id).toBe('old');

  state.consent();
  expect(await state.replace(async () => ({ id: 'bad-mount', fail: true }))).toBe(false);
  expect(open).toHaveBeenCalledTimes(2);
  expect(released).toEqual(['bad-mount']);
  expect(await state.replace(second)).toBe(false);
  expect(open).toHaveBeenCalledTimes(2);
  expect(second).not.toHaveBeenCalled();

  state.consent();
  expect(await state.replace(second)).toBe(true);
  expect(open).toHaveBeenCalledTimes(3);
  expect(second).toHaveBeenCalledTimes(1);
  expect(current.id).toBe('new');
  expect(released).toEqual(['bad-mount', 'old']);
});
test('exceptions from fingerprint or needsConsent clear replacement consent while keeping overlap guard intact', async () => {
  type Candidate = { id: string; root?: object };
  let current: Candidate = { id: 'old', root: {} };
  const released: string[] = [];
  let throwOnFingerprint = false;
  let throwOnNeedsConsent = false;
  const open = jest.fn(async (request: () => Promise<Candidate>) => request());
  const state = shellState.create({
    fingerprint: () => {
      if (throwOnFingerprint) throw new Error('fingerprint boom');
      return '0:1';
    },
    needsConsent: () => {
      if (throwOnNeedsConsent) throw new Error('needsConsent boom');
      return true;
    },
    open,
    mount: (candidate: Candidate) => candidate,
    current: () => current,
    adopt: (candidate: Candidate) => { current = candidate; },
    release: (candidate: Candidate) => { released.push(candidate.id); },
    hasPending: () => true,
    persistAnswers: async () => true,
    save: async () => true,
    reload: jest.fn(),
  });

  // 1) Throwing fingerprint() clears consent so a same-fingerprint retry fails without fresh consent.
  state.consent();
  throwOnFingerprint = true;
  expect(await state.replace(async () => ({ id: 'never-1' }))).toBe(false);
  expect(open).not.toHaveBeenCalled();
  throwOnFingerprint = false;
  expect(await state.replace(async () => ({ id: 'retry-1' }))).toBe(false);
  expect(open).not.toHaveBeenCalled();
  expect(current.id).toBe('old');

  // 2) Throwing needsConsent() clears consent so a same-fingerprint retry fails without fresh consent.
  state.consent();
  throwOnNeedsConsent = true;
  expect(await state.replace(async () => ({ id: 'never-2' }))).toBe(false);
  expect(open).not.toHaveBeenCalled();
  throwOnNeedsConsent = false;
  expect(await state.replace(async () => ({ id: 'retry-2' }))).toBe(false);
  expect(open).not.toHaveBeenCalled();
  expect(current.id).toBe('old');

  // 3) Overlapping call still returns false without touching the active attempt's consent.
  state.consent();
  let finish!: (candidate: Candidate) => void;
  const first = state.replace(() => new Promise<Candidate>(resolve => { finish = resolve; }));
  const overlap = jest.fn(async () => ({ id: 'overlap' }));
  expect(await state.replace(overlap)).toBe(false);
  expect(overlap).not.toHaveBeenCalled();
  finish({ id: 'active-winner' });
  expect(await first).toBe(true);
  expect(current.id).toBe('active-winner');
  expect(released).toEqual(['old']);
});
test('save refuses unsubmitted shared forms and preserves shell answers', async () => {
  let pending = true; const answers = 'typed answer'; const written: string[] = [];
  const state = shellState.create({ hasPending: () => pending, persistAnswers: async () => { written.push(answers); return true; }, save: async () => { written.push('file'); return true; } });
  expect(await state.save()).toBe(false); expect(written).toEqual([]); expect(answers).toBe('typed answer');
  pending = false; expect(await state.save()).toBe(true); expect(written).toEqual(['typed answer', 'file']);
});
test('pagehide releases once and persisted pageshow reloads', () => {
  const h = shellHarness(); h.state.pagehide(h.current()); h.state.pagehide(h.current());
  expect(h.released).toEqual(['old']); expect(h.state.pageshow(true)).toBe(true); expect(h.state.pageshow(false)).toBe(false);
});

test('a lesson answer can be followed by a shared workbench edit', async () => {
  const repository = loadScenarioRepository();
  const api = createPracticeApi({ store: new PracticeStore(), runner: new HoldableRunner(() => repository), repository, authoring: counterDeps(0xd1000001, T_LEARNER), now: () => T_LEARNER });
  const opened = await api.handle({ method: 'POST', path: '/api/practice/sessions', body: { scenarioId: 'order-to-cash-discovery', path: 'discovery' } });
  expect(opened.status).toBe(200);
  const initial = opened.body as PracticeSessionDTO;
  const id = initial.session.sessionId as string;
  const adapter = practiceAdapter.create({ token: 'launch-token', sessionId: id, initial, transport: async (path: string, options: { body: string }) => {
    const response = await api.handle({ method: 'POST', path, sessionId: id, body: JSON.parse(options.body) });
    return { ok: response.status === 200, status: response.status, body: response.body };
  } });
  try {
    const answers = await api.handle({ method: 'POST', path: `/api/practice/sessions/${id}/answers`, sessionId: id, body: { expectedRevision: initial.session.revision, expectedEpoch: initial.session.epoch, taskId: initial.lesson.currentTaskId, answers: { choices: {}, reflection: 'My reflection' } } });
    expect(answers.status).toBe(200);
    expect(adapter.adoptLessonEnvelope((answers.body as PracticeSessionDTO).session)).toBe(true);
    adapter.setPending('purpose', 'Practice purpose');
    expect(await adapter.editContext()).toEqual({ ok: true });
  } finally {
    adapter.dispose();
    await api.handle({ method: 'POST', path: `/api/practice/sessions/${id}/release`, sessionId: id, body: {} });
  }
});

test('solution_follows_selected_mapping_exercise_and_marks_assisted', async () => {
  const repository = loadScenarioRepository(undefined, { includeD2: true });
  const scenario = repository.get('d-mappings', 1)!;
  const store = new PracticeStore();
  const api = createPracticeApi({ store, runner: new HoldableRunner(() => repository), repository, authoring: counterDeps(0xd1000001, T_LEARNER), now: () => T_LEARNER });
  const opened = await api.handle({ method: 'POST', path: '/api/practice/sessions', body: { scenarioId: scenario.id, scenarioVersion: scenario.version, path: scenario.path, ...VERSION_POLICIES.d2 } });
  expect(opened.status).toBe(200);
  const session = store.get((opened.body as PracticeSessionDTO).session.sessionId)!;
  const invoke = (action: string, taskId: string) => api.handle({ method: 'POST', path: `/api/practice/sessions/${session.id}/${action}`, sessionId: session.id, body: { expectedRevision: session.state.document.revision.number, expectedEpoch: session.state.epoch, taskId } });
  expect((await invoke('reveal', 'not-a-task')).status).toBe(422);
  expect((await invoke('task', 'lookup')).status).toBe(200);
  const result = await invoke('reveal', session.state.progress.currentTaskId);
  expect(result.status).toBe(200);
  expect(result.body).toMatchObject({ solution: { taskId: 'lookup', steps: scenario.tasks.find(task => task.id === 'lookup')!.solution }, lesson: { currentTaskId: 'lookup', progress: expect.arrayContaining([expect.objectContaining({ taskId: 'lookup', assisted: true }), expect.objectContaining({ taskId: 'direct', assisted: false })]) } });
  const documentBefore = JSON.stringify(session.state.document);
  for (const task of scenario.tasks) {
    expect((await invoke('task', task.id)).status).toBe(200);
    const revealed = await invoke('reveal', session.state.progress.currentTaskId);
    expect(revealed.body).toMatchObject({ solution: { taskId: task.id, steps: task.solution }, lesson: { currentTaskId: task.id, progress: expect.arrayContaining([expect.objectContaining({ taskId: task.id, assisted: true })]) } });
  }
  expect(JSON.stringify(session.state.document)).toBe(documentBefore);
});

test('playground_is_distinct_ungraded_and_retains_its_own_draft', async () => {
  const repository = loadScenarioRepository(undefined, { includeD2: true }); const store = new PracticeStore(() => 100000);
  const api = createPracticeApi({ store, runner: new HoldableRunner(() => repository), repository, authoring: counterDeps(0xd1000001, T_LEARNER), now: () => T_LEARNER });
  const start = (path: string, body: unknown) => api.handle({ method: 'POST', path, body });
  const c = await start('/api/practice/sessions', { scenarioId: 'order-to-cash-discovery', path: 'discovery' });
  const original = structuredClone(c.body);
  const opened = await start('/api/practice/playground', { scenarioId: 'd-profile-comparison', scenarioVersion: 1, path: 'shared', ...VERSION_POLICIES.d2 });
  expect(opened.status).toBe(200);
  let dto = opened.body as PracticeSessionDTO;
  expect(dto.session).toMatchObject({ mode: 'playground' });
  const invoke = async (action: string, extra = {}) => {
    const response = await api.handle({ method: 'POST', path: `/api/practice/sessions/${dto.session.sessionId}/${action}`, sessionId: dto.session.sessionId, body: { expectedRevision: dto.session.revision, expectedEpoch: dto.session.epoch, ...extra } });
    if (response.status === 200) dto = { ...dto, ...response.body as object };
    return response;
  };
  const before = JSON.stringify(store.get(dto.session.sessionId)!.state);
  for (const action of ['check', 'check-all', 'report']) expect((await invoke(action)).status).toBe(403);
  expect(JSON.stringify(store.get(dto.session.sessionId)!.state)).toBe(before);
  expect((await invoke('edit', { edit: { op: 'set_context', patch: { purpose: 'My separate playground draft' } } })).status).toBe(200);
  const saved = await invoke('save');
  const file = saved.body as { bytes: string; fileName: string };
  expect(file.fileName).toMatch(/^playground-/);
  expect(JSON.parse(file.bytes)).toMatchObject({ mode: 'playground', progress: { tasks: {} } });
  expect((await invoke('hint', { taskId: dto.lesson.currentTaskId })).status).toBe(200);
  expect((await invoke('reveal', { taskId: dto.lesson.currentTaskId })).status).toBe(200);
  expect((await invoke('reset', { mode: 'task', confirm: true })).status).toBe(200);
  expect(dto.session).toMatchObject({ mode: 'playground' });
  expect(dto.lesson.progress.find(t => t.taskId === dto.lesson.currentTaskId)).toMatchObject({ hintsUsed: 1, assisted: true, totalAttempts: 0 });
  expect((await invoke('reset', { mode: 'course', confirm: true })).status).toBe(200);
  expect(dto.session).toMatchObject({ mode: 'playground' });
  expect(dto.lesson.progress.every(t => t.totalAttempts === 0 && !t.assisted)).toBe(true);
  expect((await start('/api/practice/sessions', { restore: file.bytes })).status).toBe(200);
  const restored = await start('/api/practice/sessions', { restore: file.bytes });
  expect(restored.status).toBe(200);
  expect(restored.body).toMatchObject({ session: { mode: 'playground' }, document: { context: { purpose: 'My separate playground draft' } } });
  const cId = (c.body as PracticeSessionDTO).session.sessionId;
  expect((await api.handle({ method: 'GET', path: `/api/practice/sessions/${cId}`, sessionId: cId })).body).toEqual(original);
});

describe('P2-7: Practice replacement invalidates stale discard consent on inline row draft changes', () => {
  interface DomEl {
    id: string;
    tagName: string;
    className: string;
    value: string;
    textContent: string;
    checked: boolean;
    files?: Array<{ text: () => Promise<string> }>;
    hidden: boolean;
    disabled: boolean;
    inert: boolean;
    open: boolean;
    offsetHeight: number;
    dataset: Record<string, string>;
    style: { setProperty: () => void };
    attrs: Record<string, string>;
    children: DomEl[];
    parentElement: DomEl | null;
    classList: { contains: () => boolean; add: () => void; remove: () => void; toggle: () => void };
    listeners: Record<string, Array<(e?: unknown) => void>>;
    onclick?: (e?: unknown) => unknown;
    onchange?: (e?: unknown) => unknown;
    oninput?: (e?: unknown) => unknown;
    onsubmit?: (e?: unknown) => unknown;
    addEventListener: (type: string, fn: (e?: unknown) => void) => void;
    removeEventListener: () => void;
    dispatchEvent: (event: { type: string; target?: DomEl }) => void;
    append: (...items: DomEl[]) => void;
    replaceChildren: (...items: DomEl[]) => void;
    replaceWith: (next: DomEl) => void;
    insertAdjacentElement: () => void;
    remove: () => void;
    cloneNode: () => DomEl;
    contains: (other: DomEl | null) => boolean;
    closest: (selector: string) => DomEl | null;
    querySelector: (selector: string) => DomEl | null;
    querySelectorAll: (selector: string) => DomEl[];
    getAttribute: (name: string) => string | null;
    setAttribute: (name: string, val: string) => void;
    removeAttribute: (name: string) => void;
    toggleAttribute: () => boolean;
    getBoundingClientRect: () => { top: number; bottom: number; height: number };
    focus: () => void;
    blur: () => void;
    scrollIntoView: () => void;
  }

  function makeEl(id = '', tagName = 'DIV'): DomEl {
    const el: DomEl = {
      id,
      tagName,
      className: '',
      value: '',
      textContent: '',
      checked: false,
      hidden: false,
      disabled: false,
      inert: false,
      open: false,
      offsetHeight: 0,
      dataset: {},
      style: { setProperty: () => undefined },
      attrs: {},
      children: [],
      parentElement: null,
      classList: { contains: () => false, add: () => undefined, remove: () => undefined, toggle: () => undefined },
      listeners: {},
      addEventListener(type, fn) {
        (this.listeners[type] ??= []).push(fn);
      },
      removeEventListener() {},
      dispatchEvent(event) {
        const payload = { ...event, target: event.target ?? this };
        for (const fn of this.listeners[event.type] ?? []) fn(payload);
      },
      append(...items) {
        for (const item of items) {
          if (item && item !== this) {
            item.parentElement = this;
            this.children.push(item);
          }
        }
      },
      replaceChildren(...items) {
        this.children = [];
        this.append(...items);
      },
      replaceWith() {},
      insertAdjacentElement() {},
      remove() {},
      cloneNode() {
        const clone = makeEl(this.id, this.tagName);
        clone.className = this.className;
        return clone;
      },
      contains(other) {
        if (!other) return false;
        const seen = new Set<DomEl>();
        let cur: DomEl | null = other;
        while (cur && !seen.has(cur)) {
          seen.add(cur);
          if (cur === this) return true;
          cur = cur.parentElement;
        }
        return false;
      },
      closest(selector) {
        const seen = new Set<DomEl>();
        let cur: DomEl | null = this;
        while (cur && !seen.has(cur)) {
          seen.add(cur);
          if (selector === 'form' && cur.tagName === 'FORM') return cur;
          if (selector === '.bp-row-editor' && cur.className.split(/\s+/).includes('bp-row-editor')) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      querySelector() { return makeEl(); },
      querySelectorAll() { return []; },
      getAttribute(name) { return Object.hasOwn(this.attrs, name) ? this.attrs[name] : null; },
      setAttribute(name, val) { this.attrs[name] = String(val); },
      removeAttribute(name) { delete this.attrs[name]; },
      toggleAttribute() { return false; },
      getBoundingClientRect() { return { top: 0, bottom: 0, height: 0 }; },
      focus() {},
      blur() {},
      scrollIntoView() {},
    };
    return el;
  }

  function sessionDto(sessionId: string): PracticeSessionDTO {
    return {
      ok: true,
      session: {
        sessionId,
        scenarioId: 'order-to-cash-discovery',
        path: 'discovery',
        revision: 1,
        epoch: 0,
        dirty: false,
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
        warnInMs: 300_000,
        expiresInMs: 600_000,
        serverNow: new Date().toISOString(),
      },
      lesson: {
        scenarioId: 'order-to-cash-discovery',
        scenarioVersion: 1,
        path: 'discovery',
        title: 'Discovery',
        currentTaskId: 't1',
        tasks: [{ id: 't1', title: 'Task 1', objective: 'Objective', reflectionPrompt: 'Reflection', prompt: 'Prompt', instructions: [], questions: [] }],
        progress: [{ taskId: 't1', current: 'not_started', passed: false, hintsUsed: 0, hints: [], attempts: [], assisted: false, totalAttempts: 0, answers: { choices: {}, reflection: '' } }],
        visible: { sections: ['section-scope'], commands: ['edit'] },
      },
      document: {
        engagementId: `eng_${sessionId.slice(0, 8)}`,
        revision: { number: 1 },
        context: { title: 'Practice', customerRef: 'cust', profile: 'business_only', responsibleStaffRole: 'staff', purpose: '' },
        discovery: { interviewNotes: '', questions: [], responses: [], followUps: [], contradictions: [] },
        scope: {
          unknowns: [], outcomes: [], inclusions: [], exclusions: [], options: [], assumptions: [], constraints: [], dependencies: [], risks: [],
          requirements: [{ id: 'req_1', statement: 'Original', kind: 'business', status: 'active', shareable: false, sourceResponseIds: [] }],
        },
        delivery: { deliverables: [], milestones: [], acceptanceCriteria: [], changeRequests: [], commercialInputs: { disposition: 'unknown' } },
        technical: { systems: [], transports: [], objects: [], ownership: [], mappings: [], rules: [], securityRequirements: [], architecture: { summary: '', diagramText: '' }, operatingNotes: '', implementationNotes: '', notApplicable: [], importDispositions: [] },
        history: { baselines: [], acceptances: [] },
        decisions: [], capabilities: [], evidence: [], links: [], attachments: [],
      },
      readiness: { stages: {} },
    } as unknown as PracticeSessionDTO;
  }

  test('inline draft edits invalidate replacement consent both before replacement and while replacement is in flight', async () => {
    jest.useRealTimers();
    const { readFileSync } = require('node:fs') as typeof import('node:fs');
    const { join } = require('node:path') as typeof import('node:path');
    const { runInNewContext } = require('node:vm') as typeof import('node:vm');

    const nodes: Record<string, DomEl> = {};
    const get = (id: string) => {
      if (!nodes[id]) {
        const el = makeEl(id);
        el.parentElement = makeEl(`${id}-parent`);
        nodes[id] = el;
      }
      return nodes[id];
    };
    const doc = {
      documentElement: makeEl('html'),
      body: makeEl('body'),
      activeElement: null,
      getElementById: get,
      querySelector: (sel: string) => (sel.includes('practice-token') ? { content: 'practice-launch-token' } : makeEl()),
      querySelectorAll: () => [],
      createElement: (tag: string) => makeEl('', tag.toUpperCase()),
      addEventListener: () => undefined,
    };

    const s1 = 'a'.repeat(64);
    const s2 = 'b'.repeat(64);
    const s3 = 'c'.repeat(64);
    const postCalls: Array<{ path: string; body: unknown }> = [];
    let nextOpenPromise: (() => Promise<PracticeSessionDTO>) | null = null;
    let openCount = 0;

    const fetchStub = jest.fn(async (path: string, init?: { method?: string; body?: string }) => {
      if (path === '/api/practice/course') {
        return { ok: true, status: 200, json: async () => ({ ok: true, course: { paths: [], modules: [], glossary: [], references: [], referenceDetails: [] } }) };
      }
      const parsed = init?.body ? (JSON.parse(init.body) as unknown) : {};
      postCalls.push({ path, body: parsed });
      if (path === '/api/practice/sessions') {
        openCount++;
        const dto = nextOpenPromise ? await nextOpenPromise() : sessionDto(openCount === 1 ? s1 : s2);
        return { ok: true, status: 200, json: async () => dto };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    });

    let activeMountedRoot: DomEl | null = null;
    let capturedOnPendingRowChange: ((info: unknown) => void) | null = null;
    let inlineDraftText = '';

    const win = {
      fetch: fetchStub,
      performance: { now: () => 1000 },
      location: { protocol: 'http:', origin: 'http://127.0.0.1:4100', reload: jest.fn() },
      history: { replaceState: () => undefined },
      getComputedStyle: () => ({ position: 'static' }),
      CSS: { escape: (v: string) => v },
      ResizeObserver: class { observe() {} disconnect() {} },
      MutationObserver: class { observe() {} disconnect() {} },
      addEventListener: () => undefined,
      requestAnimationFrame: () => 0,
      setTimeout: () => 0,
      clearTimeout: () => undefined,
      WorkbenchPracticeAdapter: practiceAdapter,
      PracticeShellState: shellState,
      PracticeCourse: { mount: () => undefined, trainingReference: (v: string) => v, lessonText: (v: string) => v },
      PracticeCoach: { mount: () => ({ update: () => undefined }) },
      WorkbenchView: {
        mountCompanion: () => undefined,
        mount: (root: DomEl, _adapter: unknown, opts: { onPendingRowChange?: (info: unknown) => void }) => {
          activeMountedRoot = root;
          capturedOnPendingRowChange = opts.onPendingRowChange ?? null;
          return {
            unmount: () => undefined,
            openSection: () => undefined,
            pendingRowEdit: () => (inlineDraftText ? { kind: 'requirement', id: 'req_1', fields: ['Statement'] } : null),
          };
        },
      },
    };

    runInNewContext(readFileSync(join(__dirname, '../../../../src/blueprint/practice/ui/practice.js'), 'utf8'), {
      document: doc,
      window: win,
      location: win.location,
      fetch: fetchStub,
      setTimeout: win.setTimeout,
      clearTimeout: win.clearTimeout,
      WorkbenchPracticeAdapter: win.WorkbenchPracticeAdapter,
      PracticeShellState: win.PracticeShellState,
      PracticeCourse: win.PracticeCourse,
      PracticeCoach: win.PracticeCoach,
      WorkbenchView: win.WorkbenchView,
    });

    // Helper: simulate typing inside an inline .bp-row-editor (outside any <form>)
    const typeInlineDraft = (text: string) => {
      inlineDraftText = text;
      const editor = makeEl('row-editor', 'DIV');
      editor.className = 'bp-row-editor';
      const textarea = makeEl('row-field', 'TEXTAREA');
      textarea.value = text;
      editor.append(textarea);
      activeMountedRoot?.append(editor);
      activeMountedRoot?.dispatchEvent({ type: 'input', target: textarea });
      capturedOnPendingRowChange?.({ kind: 'requirement', id: 'req_1', fields: ['Statement'] });
    };

    // 1) Start initial session s1
    await get('start').onclick?.();
    await new Promise(r => setTimeout(r, 0));
    expect(openCount).toBe(1);
    expect(get('notice').textContent).toBe('Practice opened.');

    // 2) Type initial inline draft, grant replacement consent, then type MORE inline input BEFORE clicking Start
    typeInlineDraft('Draft 1');
    get('replace-consent').checked = true;
    get('replace-consent').onchange?.({ target: get('replace-consent') });

    // Edit inline draft again after consent was granted
    typeInlineDraft('Draft 2 (newer inline text)');
    expect(get('replace-consent').checked).toBe(false);

    // Attempt replacement with stale consent -> must be refused without opening a new session!
    await get('start').onclick?.();
    await new Promise(r => setTimeout(r, 0));
    expect(openCount).toBe(1);
    expect(get('notice').textContent).toMatch(/not opened/i);

    // 3) Re-grant consent, start replacement with a DEFERRED open response, then type inline input WHILE in flight
    get('replace-consent').checked = true;
    get('replace-consent').onchange?.({ target: get('replace-consent') });
    let resolveOpen: ((dto: PracticeSessionDTO) => void) | null = null;
    nextOpenPromise = () => new Promise<PracticeSessionDTO>(resolve => { resolveOpen = resolve; });

    const inFlight = get('start').onclick?.();
    await new Promise(r => setTimeout(r, 0));
    expect(openCount).toBe(2);

    // Type newer inline input while the replacement request is still outstanding!
    typeInlineDraft('Draft 3 (typed during replacement request)');
    expect(get('replace-consent').checked).toBe(false);

    // Now resolve the outstanding replacement request with s3 -> replacement MUST abort and release s3!
    resolveOpen?.(sessionDto(s3));
    await inFlight;
    await new Promise(r => setTimeout(r, 0));

    expect(postCalls.some(c => c.path === `/api/practice/sessions/${s3}/release`)).toBe(true);
    expect(postCalls.some(c => c.path === `/api/practice/sessions/${s1}/release`)).toBe(false);
    expect(get('notice').textContent).toMatch(/not opened/i);
  });

  function mountPracticeUi() {
    jest.useRealTimers();
    const { readFileSync } = require('node:fs') as typeof import('node:fs');
    const { join } = require('node:path') as typeof import('node:path');
    const { runInNewContext } = require('node:vm') as typeof import('node:vm');

    const nodes: Record<string, DomEl> = {};
    const get = (id: string) => {
      if (!nodes[id]) {
        const el = makeEl(id);
        el.parentElement = makeEl(`${id}-parent`);
        nodes[id] = el;
      }
      return nodes[id];
    };
    const doc = {
      documentElement: makeEl('html'),
      body: makeEl('body'),
      activeElement: null,
      getElementById: get,
      querySelector: (sel: string) => (sel.includes('practice-token') ? { content: 'practice-launch-token' } : makeEl()),
      querySelectorAll: () => [],
      createElement: (tag: string) => makeEl('', tag.toUpperCase()),
      addEventListener: () => undefined,
    };

    const sessionIds = ['1'.repeat(64), '2'.repeat(64), '3'.repeat(64), '4'.repeat(64)];
    let openCount = 0;
    let nextOpenResponse: (() => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>) | null = null;
    let nextHintResponse: (() => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>) | null = null;
    const postCalls: Array<{ path: string; body: unknown }> = [];

    const fetchStub = jest.fn(async (path: string, init?: { method?: string; body?: string }) => {
      if (path === '/api/practice/course') {
        return { ok: true, status: 200, json: async () => ({ ok: true, course: { paths: [], modules: [], glossary: [], references: [], referenceDetails: [] } }) };
      }
      const parsed = init?.body ? (JSON.parse(init.body) as unknown) : {};
      postCalls.push({ path, body: parsed });
      if (path === '/api/practice/sessions') {
        openCount++;
        if (nextOpenResponse) {
          const handler = nextOpenResponse;
          nextOpenResponse = null;
          return handler();
        }
        const dto = sessionDto(sessionIds[Math.min(openCount - 1, sessionIds.length - 1)]);
        return { ok: true, status: 200, json: async () => dto };
      }
      if (path.endsWith('/hint') && nextHintResponse) {
        const handler = nextHintResponse;
        nextHintResponse = null;
        return handler();
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    });

    const win = {
      fetch: fetchStub,
      performance: { now: () => 1000 },
      location: { protocol: 'http:', origin: 'http://127.0.0.1:4100', reload: jest.fn() },
      history: { replaceState: () => undefined },
      getComputedStyle: () => ({ position: 'static' }),
      CSS: { escape: (v: string) => v },
      ResizeObserver: class { observe() {} disconnect() {} },
      MutationObserver: class { observe() {} disconnect() {} },
      addEventListener: () => undefined,
      requestAnimationFrame: () => 0,
      setTimeout: () => 0,
      clearTimeout: () => undefined,
      WorkbenchPracticeAdapter: practiceAdapter,
      PracticeShellState: shellState,
      PracticeCourse: { mount: () => undefined, trainingReference: (v: string) => v, lessonText: (v: string) => v },
      PracticeCoach: { mount: () => ({ update: () => undefined }) },
      WorkbenchView: {
        mountCompanion: () => undefined,
        mount: () => ({
          unmount: () => undefined,
          openSection: () => undefined,
          pendingRowEdit: () => null,
        }),
      },
    };

    runInNewContext(readFileSync(join(__dirname, '../../../../src/blueprint/practice/ui/practice.js'), 'utf8'), {
      document: doc,
      window: win,
      location: win.location,
      fetch: fetchStub,
      setTimeout: win.setTimeout,
      clearTimeout: win.clearTimeout,
      WorkbenchPracticeAdapter: win.WorkbenchPracticeAdapter,
      PracticeShellState: win.PracticeShellState,
      PracticeCourse: win.PracticeCourse,
      PracticeCoach: win.PracticeCoach,
      WorkbenchView: win.WorkbenchView,
    });

    const flush = async () => {
      await new Promise(r => setTimeout(r, 0));
      await new Promise(r => setTimeout(r, 0));
    };
    const grantConsent = () => {
      const box = get('replace-consent');
      box.checked = true;
      box.onchange?.({ target: box });
    };
    const enterUnsavedReflection = (text: string) => {
      get('reflection').value = text;
      get('answers').oninput?.();
    };

    return {
      get,
      sessionIds,
      postCalls,
      openCount: () => openCount,
      setNextOpenResponse: (fn: (() => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>) | null) => { nextOpenResponse = fn; },
      setNextHintResponse: (fn: (() => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>) | null) => { nextHintResponse = fn; },
      flush,
      grantConsent,
      enterUnsavedReflection,
    };
  }

  test('abandoned replacement attempts (no file, picker cancel, read failure, busy early return) clear consent and checkbox', async () => {
    const ui = mountPracticeUi();
    const { get, flush, grantConsent, enterUnsavedReflection } = ui;

    // Start initial session s1 and enter an unsaved reflection.
    get('start').onclick?.();
    await flush();
    expect(ui.openCount()).toBe(1);
    expect(get('notice').textContent).toBe('Practice opened.');

    enterUnsavedReflection('My unsaved reflection');

    // 1a) Grant consent, click Restore with no file chosen -> clears consent & unchecks checkbox;
    //     subsequent Start must not discard unsaved work.
    get('restore-file').files = [];
    grantConsent();
    await get('restore').onclick?.();
    expect(get('notice').textContent).toBe('Choose a saved practice file to restore.');
    expect(get('replace-consent').checked).toBe(false);

    get('start').onclick?.();
    await flush();
    expect(ui.openCount()).toBe(1);
    expect(get('notice').textContent).toMatch(/not opened/i);
    expect(get('reflection').value).toBe('My unsaved reflection');

    // 1b) Grant consent, cancel file picker -> clears consent & unchecks checkbox.
    grantConsent();
    get('restore-file').dispatchEvent({ type: 'cancel', target: get('restore-file') });
    expect(get('replace-consent').checked).toBe(false);
    get('start').onclick?.();
    await flush();
    expect(ui.openCount()).toBe(1);

    // 1c) Grant consent, clear file input via change with empty files -> clears consent & unchecks checkbox.
    grantConsent();
    get('restore-file').files = [];
    get('restore-file').dispatchEvent({ type: 'change', target: get('restore-file') });
    expect(get('replace-consent').checked).toBe(false);
    get('start').onclick?.();
    await flush();
    expect(ui.openCount()).toBe(1);

    // 1d) Grant consent, select a file that fails to read -> clears consent & unchecks checkbox.
    grantConsent();
    get('restore-file').files = [{ text: async () => { throw new Error('disk error'); } }];
    get('restore-file').dispatchEvent({ type: 'change', target: get('restore-file') });
    expect(get('replace-consent').checked).toBe(true);
    await get('restore').onclick?.();
    expect(get('notice').textContent).toBe('The selected file could not be read. Choose it again. Current work is unchanged.');
    expect(get('replace-consent').checked).toBe(false);
    get('start').onclick?.();
    await flush();
    expect(ui.openCount()).toBe(1);

    // 1e) Early return in replace() when an operation is active -> clears consent & unchecks checkbox.
    let resolveHint!: () => void;
    ui.setNextHintResponse(() => new Promise(resolve => {
      resolveHint = () => resolve({ ok: true, status: 200, json: async () => ({ ok: true, session: sessionDto(ui.sessionIds[0]).session }) });
    }));
    get('hint').onclick?.();
    await flush();
    grantConsent();
    get('start').onclick?.();
    await flush();
    expect(get('notice').textContent).toBe('Wait for the current action to finish, then try again.');
    expect(get('replace-consent').checked).toBe(false);
    resolveHint();
    await flush();
    get('start').onclick?.();
    await flush();
    expect(ui.openCount()).toBe(1);
  });

  test('rejected open clears consent checkbox while overlapping attempts preserve active consent', async () => {
    const ui = mountPracticeUi();
    const { get, flush, grantConsent, enterUnsavedReflection } = ui;

    // Start initial session s1 and enter an unsaved reflection.
    get('start').onclick?.();
    await flush();
    expect(ui.openCount()).toBe(1);
    enterUnsavedReflection('My unsaved reflection');

    // 2a) Rejected open clears internal consent AND unchecks the consent checkbox.
    grantConsent();
    ui.setNextOpenResponse(async () => { throw new Error('network down'); });
    get('start').onclick?.();
    await flush();
    expect(ui.openCount()).toBe(2);
    expect(get('replace-consent').checked).toBe(false);
    expect(get('notice').textContent).toMatch(/not opened/i);
    // Retry without rechecking must fail without issuing another request.
    get('start').onclick?.();
    await flush();
    expect(ui.openCount()).toBe(2);

    // 2b) Overlapping attempt must not clear the active attempt's consent or checkbox;
    //     when the active attempt completes (here succeeding), checkbox clears.
    grantConsent();
    let resolveActiveOpen!: () => void;
    ui.setNextOpenResponse(() => new Promise(resolve => {
      resolveActiveOpen = () => resolve({ ok: true, status: 200, json: async () => sessionDto(ui.sessionIds[2]) });
    }));
    get('start').onclick?.();
    await flush();
    expect(ui.openCount()).toBe(3);
    // Overlapping Start while active open is in flight:
    get('start').onclick?.();
    await flush();
    expect(ui.openCount()).toBe(3);
    expect(get('replace-consent').checked).toBe(true);
    // Resolve the active attempt -> it must still succeed (its consent was preserved) and then clear the checkbox.
    resolveActiveOpen();
    await flush();
    expect(get('notice').textContent).toBe('Practice opened.');
    expect(get('replace-consent').checked).toBe(false);
    expect(ui.postCalls.some(c => c.path === `/api/practice/sessions/${ui.sessionIds[0]}/release`)).toBe(true);

    // 2c) Overlapping attempt followed by active attempt rejection leaves checkbox unchecked once active attempt finishes.
    enterUnsavedReflection('Reflection in s3');
    grantConsent();
    let rejectActiveOpen!: () => void;
    ui.setNextOpenResponse(() => new Promise((_, reject) => {
      rejectActiveOpen = () => reject(new Error('server rejected'));
    }));
    get('start').onclick?.();
    await flush();
    expect(ui.openCount()).toBe(4);
    get('start').onclick?.();
    await flush();
    expect(get('replace-consent').checked).toBe(true);
    rejectActiveOpen();
    await flush();
    expect(get('replace-consent').checked).toBe(false);
    expect(get('notice').textContent).toMatch(/not opened/i);
    // Retry without fresh consent must be refused.
    get('start').onclick?.();
    await flush();
    expect(ui.openCount()).toBe(4);
  });
});
