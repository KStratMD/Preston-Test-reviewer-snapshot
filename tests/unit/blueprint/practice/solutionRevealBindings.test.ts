import { createPracticeApi, type ApiResponse } from '../../../../src/blueprint/practice/api';
import { PracticeRunner } from '../../../../src/blueprint/practice/runner';
import { loadScenarioRepository } from '../../../../src/blueprint/practice/scenario';
import { PracticeStore, classifyAttempt, taskProgress, type PracticeSession } from '../../../../src/blueprint/practice/sessions';
import { coveredDigest } from '../../../../src/blueprint/engagement/baselines';
import { LEGACY_ARTIFACT_NAMES } from '../../../../src/blueprint/practice/legacyExports';
import { SIMULATION_ACTIVITIES } from '../../../../src/blueprint/practice/simulations';
import { dScenarioMode } from '../../../../src/blueprint/practice/versionPolicy';
import { SOLUTIONS, type Event } from './solutionManifest';
import { Author, correct, deps, emptyEvidence, T_L, type Solved } from './curriculumAuthoring';
import { ALL_SCENARIOS, built } from './curriculumRegistry';

jest.setTimeout(90000);
const repository = loadScenarioRepository(undefined, { includeD2: true });
const entries = Object.entries(SOLUTIONS).flatMap(([scenario, tasks]) => Object.entries(tasks).map(([task, binding]) => ({ scenario, task, binding })));
function required<T>(value: T | undefined, message: string): T { if (value === undefined) throw new Error(message); return value; }
function body(response: ApiResponse): Record<string, unknown> { expect(response).toMatchObject({ status: 200, body: { ok: true } }); return response.body as Record<string, unknown>; }
function harness() {
  const store = new PracticeStore(() => 9_000_000); const runner = new PracticeRunner({ includeD2: true });
  const api = createPracticeApi({ store, runner, repository, authoring: deps(0xf5000001, T_L), now: () => T_L });
  const active = new Set<string>();
  const adoptResponse = (response: ApiResponse) => { const result = body(response); const id = (result.session as { sessionId: string }).sessionId; active.add(id); return required(store.get(id), 'missing genuinely started session'); };
  const start = async (id: string) => { const scenario = required(repository.get(id, 1), 'missing shipped scenario'); return adoptResponse(await api.handle({ method: 'POST', path: '/api/practice/sessions', body: { scenarioId: scenario.id, scenarioVersion: scenario.version, path: scenario.path, scenarioSchemaVersion: 2, curriculumVersion: 2, graderVersion: 2, practiceSchemaVersion: 2, mode: dScenarioMode(scenario.id, scenario.version, scenario.path) } })); };
  const call = (session: PracticeSession, action: string, extra: Record<string, unknown> = {}) => api.handle({ method: 'POST', path: `/api/practice/sessions/${session.id}/${action}`, sessionId: session.id, body: { expectedRevision: session.state.document.revision.number, expectedEpoch: session.state.epoch, ...extra } });
  const restore = async (raw: string) => adoptResponse(await api.handle({ method: 'POST', path: '/api/practice/sessions', body: { restore: raw } }));
  return { api, runner, start, call, restore, async close() { for (const id of active) await store.release(id); } };
}
function immutable(session: PracticeSession) {
  return structuredClone({ document: session.state.document, checkpoint: session.state.checkpoint,
    progress: session.scenario.tasks.map(t => { const p = taskProgress(session.state, t.id); return { id: t.id, answers: p.answers, attempts: p.attempts, totalAttempts: p.totalAttempts, hintsUsed: p.hintsUsed }; }),
    currentTask: session.state.progress.currentTaskId, evidenceGen: session.evidenceGen, technicalChecks: session.technicalChecks, contractValidation: session.contractValidation,
    packages: session.packages, packageCache: session.packageCache, lastPackage: session.lastPackage, simulations: session.simulations, legacyExport: session.legacyExport, latestAssessment: session.latestAssessment, restoredEvidence: session.restoredEvidence });
}
function pair(event: Event, response: Record<string, unknown>) {
  expect(response.simulation).toMatchObject({ activityId: event.activity, eventId: event.event, choiceId: event.choice, verdict: event.verdict });
}

describe('genuine selected-task reveal routes across all D tasks', () => {
  it.each(entries)('$scenario/$task preserves submitted work and returns only its own authored solution', async ({ scenario, task, binding }) => {
    const h = harness(); const noCompute = jest.spyOn(h.runner, 'acquire');
    try {
      const s = await h.start(scenario); body(await h.call(s, 'task', { taskId: task }));
      const selected = required(s.scenario.tasks.find(t => t.id === task), 'missing selected task'); const before = immutable(s); const epoch = s.state.epoch;
      const response = body(await h.call(s, 'reveal', { taskId: task }));
      expect(response.solution).toEqual({ taskId: task, steps: binding.steps, answers: Object.fromEntries(selected.questions.map(q => [q.id, q.correctChoiceId])) });
      expect(immutable(s)).toEqual(before); expect(s.state.epoch).toBe(epoch + 1);
      for (const other of s.scenario.tasks) expect(taskProgress(s.state, other.id).assisted).toBe(other.id === task);
      const revealedState = structuredClone(s.state); const second = body(await h.call(s, 'reveal', { taskId: task })); expect(second.solution).toEqual(response.solution); expect(s.state).toEqual(revealedState); expect(immutable(s)).toEqual(before);
      expect(await h.call(s, 'reveal', { taskId: 'not-a-task' })).toMatchObject({ status: 422, body: { error: 'unknown_task' } });
      expect(await h.call(s, 'reveal', { taskId: task, expectedEpoch: epoch })).toMatchObject({ status: 409, body: { error: 'stale_epoch' } });
      expect(s.state).toEqual(revealedState); expect(immutable(s)).toEqual(before); expect(noCompute).not.toHaveBeenCalled();
    } finally { noCompute.mockRestore(); await h.close(); }
  });
});

it('first reveal keeps an assessed attempt current and its history intact; repeat reveal is idempotent', async () => {
  const h = harness();
  try {
    const s = await h.start('d-orientation'); const task = 'formats';
    body(await h.call(s, 'answers', { taskId: task, answers: correct(s.scenario, task) }));
    expect(body(await h.call(s, 'check', { taskId: task, answers: correct(s.scenario, task) })).assessment).toMatchObject({ passed: true });
    const attempt = required(taskProgress(s.state, task).attempts.at(-1), 'real assessment did not record attempt'); expect(classifyAttempt(attempt, s)).toBe('passed');
    const before = immutable(s); const epoch = s.state.epoch; const revealed = body(await h.call(s, 'reveal', { taskId: task }));
    // The Blueprint Practice check freshness spec keeps the pass current after a reveal.
    expect(immutable(s)).toEqual(before); expect(s.state.epoch).toBe(epoch + 1); expect(classifyAttempt(attempt, s)).toBe('passed');
    expect(taskProgress(s.state, task).totalAttempts).toBe(1); expect(taskProgress(s.state, task).assisted).toBe(true);
    const once = structuredClone(s.state); expect(body(await h.call(s, 'reveal', { taskId: task })).solution).toEqual(revealed.solution); expect(s.state).toEqual(once); expect(immutable(s)).toEqual(before); expect(classifyAttempt(attempt, s)).toBe('passed');
  } finally { await h.close(); }
});

it('the default catalog discloses no worked solution or answer key', async () => {
  const h = harness();
  try { const response = body(await h.api.handle({ method: 'GET', path: '/api/practice/catalog' })); expect(JSON.stringify(response)).not.toMatch(/"solution"|"correctChoiceId"/); }
  finally { await h.close(); }
});

describe('revealed step to real fixture event pairing; markers alone are not call evidence', () => {
  it.each(entries.filter(e => e.binding.events.length))('$scenario/$task', async ({ scenario, task, binding }) => {
    const h = harness();
    try {
      let s = await h.start(scenario);
      if (scenario === 'd-orientation') { const saved = body(await h.call(s, 'save')); s = await h.restore(String(saved.bytes)); expect(s.restored).toBe(true); }
      body(await h.call(s, 'task', { taskId: task })); const doc = structuredClone(s.state.document);
      const revealed = body(await h.call(s, 'reveal', { taskId: task })); expect(revealed.solution).toMatchObject({ taskId: task, steps: binding.steps });
      const selected = required(s.scenario.tasks.find(t => t.id === task), 'missing task');
      const criteria = selected.criteria.filter(c => c.kind === 'simulation_outcome').map(c => c.args as { activityId: string; eventId: string; outcomeId: string });
      expect(binding.events.map(e => ({ activityId: e.activity, eventId: e.event, outcomeId: e.choice })).sort((a, b) => a.eventId.localeCompare(b.eventId))).toEqual(criteria.sort((a, b) => a.eventId.localeCompare(b.eventId)));
      for (const event of binding.events) {
        expect(binding.steps[event.step - 1]).toBeDefined();
        pair(event, body(await h.call(s, 'simulation', { activityId: event.activity, eventId: event.event, choiceId: event.choice })));
        expect(s.simulations[`${event.activity}:${event.event}`]).toEqual({ activityId: event.activity, eventId: event.event, outcomeId: event.choice, revision: s.state.document.revision.number, coveredDigest: coveredDigest(s.state.document) });
        expect(s.state.document).toEqual(doc);
      }
      body(await h.call(s, 'answers', { taskId: task, answers: correct(s.scenario, task) })); expect(body(await h.call(s, 'check', { taskId: task, answers: correct(s.scenario, task) })).assessment).toMatchObject({ passed: true });
      const last = binding.events[binding.events.length - 1]; const activity = SIMULATION_ACTIVITIES[last.activity as keyof typeof SIMULATION_ACTIVITIES];
      const wrong = required(activity.choices.find(c => c !== last.choice), 'missing wrong boundary choice');
      const response = body(await h.call(s, 'simulation', { activityId: last.activity, eventId: last.event, choiceId: wrong })); expect(response.simulation).toMatchObject({ verdict: last.verdict, choiceId: wrong });
      expect(body(await h.call(s, 'check', { taskId: task, answers: correct(s.scenario, task) })).assessment).toMatchObject({ passed: false });
      pair(last, body(await h.call(s, 'simulation', { activityId: last.activity, eventId: last.event, choiceId: last.choice })));
      expect(body(await h.call(s, 'check', { taskId: task, answers: correct(s.scenario, task) })).assessment).toMatchObject({ passed: true }); expect(s.state.document).toEqual(doc);
    } finally { await h.close(); }
  });
});

it('custody complementary probe saves actual API bytes and restores only through validation', async () => {
  const h = harness();
  try {
    const s = await h.start('d-orientation'); body(await h.call(s, 'answers', { taskId: 'formats', answers: correct(s.scenario, 'formats') }));
    const response = body(await h.call(s, 'save')); const raw = String(response.bytes); const saved = JSON.parse(raw) as { document: unknown };
    const restored = await h.restore(raw); expect(restored.id).not.toBe(s.id); expect(restored.restored).toBe(true); expect(restored.state.document).toEqual(saved.document); expect(taskProgress(restored.state, 'formats').answers).toEqual(taskProgress(s.state, 'formats').answers);
    expect(await h.api.handle({ method: 'POST', path: '/api/practice/sessions', body: { restore: '{}' } })).toMatchObject({ status: 422, body: { error: 'restore_rejected' } });
  } finally { await h.close(); }
});

it('import complementary probe performs actual repairs/checks/projection/five inspections and refuses stale artifacts', async () => {
  const h = harness();
  try {
    const s = await h.start('d-import'); const original = structuredClone(s.state.document.attachments); const { parsed, names } = await built('d-import');
    let state: Solved = { document: parsed.startDocument, evidence: emptyEvidence(), ops: [] };
    for (const taskId of ['inspect-original', 'repair', 'disposition']) {
      const commands: Record<string, unknown>[] = []; Author.recorder = commands;
      try { state = await ALL_SCENARIOS['d-import'].solutions[taskId](names)(parsed, state); } finally { Author.recorder = undefined; }
      for (const recorded of commands) { const { created: _ids, ...edit } = recorded; body(await h.call(s, 'edit', { edit })); }
    }
    body(await h.call(s, 'test-mappings', { mappingIds: [s.state.document.technical.mappings[0].id] }));
    expect(s.technicalChecks[s.state.document.technical.mappings[0].id]).toMatchObject({ ok: true });
    const projection = body(await h.call(s, 'v1-projection')); expect(JSON.stringify(projection)).toContain('mappings[0].goldenCases[1].name'); expect(JSON.stringify(projection)).toContain('ownership[1]');
    const generated = body(await h.call(s, 'legacy-exports', { mode: 'generate' })); const marker = generated.legacyExport as { id: string; inspected: string[]; names: string[]; statement: string };
    expect(marker.names).toEqual([...LEGACY_ARTIFACT_NAMES]); expect(marker.inspected).toEqual([]); expect(marker.statement).toContain('does not approve execution');
    const raw = structuredClone(required(s.legacyExport, 'missing actual export').artifacts);
    for (const artifact of LEGACY_ARTIFACT_NAMES) {
      expect(body(await h.call(s, 'legacy-exports', { mode: 'inspect', exportId: marker.id, artifact })).preview).toEqual({ artifact, text: raw[artifact] });
      expect(s.legacyExport?.artifacts).toEqual(raw);
    }
    expect(s.legacyExport?.inspected).toEqual([...LEGACY_ARTIFACT_NAMES]);
    expect(JSON.parse(raw['blueprint.export.json'])).toMatchObject({ attestations: [], validation: { executable: false } });
    const system = s.state.document.technical.systems[0]; body(await h.call(s, 'edit', { edit: { op: 'update_record', type: 'system', id: system.id, patch: { vendor: 'Updated synthetic vendor after inspection' } } }));
    expect(await h.call(s, 'legacy-exports', { mode: 'inspect', exportId: marker.id, artifact: 'proposal.md' })).toMatchObject({ status: 409, body: { error: 'stale_export' } }); expect(s.state.document.attachments).toEqual(original);
  } finally { Author.recorder = undefined; await h.close(); }
});

it('event pairing rejects a foreign activity/event/choice/verdict or another task solution', () => {
  const event = SOLUTIONS['d-maintainer-v1'].staleness.events[0]; const response = { simulation: { activityId: event.activity, eventId: event.event, choiceId: event.choice, verdict: event.verdict } }; pair(event, response);
  for (const changed of [{ ...event, activity: 'workflow-sequence' }, { ...event, event: 'clean' }, { ...event, choice: 'fresh' }, { ...event, verdict: 'fresh' }]) expect(() => pair(changed, response)).toThrow();
  expect(SOLUTIONS['d-maintainer-v1'].staleness.steps).not.toEqual(SOLUTIONS['d-maintainer-v1'].approvals.steps);
});
