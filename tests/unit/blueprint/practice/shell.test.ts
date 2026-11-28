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
