import 'reflect-metadata';
import { runSimulation, SimulationRequestSchema } from '../../../../src/blueprint/practice/simulations';
import { createPracticeApi } from '../../../../src/blueprint/practice/api';
import { loadCurriculum } from '../../../../src/blueprint/practice/curriculum';
import { loadScenarioRepository } from '../../../../src/blueprint/practice/scenario';
import { PracticeStore } from '../../../../src/blueprint/practice/sessions';
import { VERSION_POLICIES } from '../../../../src/blueprint/practice/versionPolicy';
import { assessAll } from '../../../../src/blueprint/practice/grader';
import { HoldableRunner } from './holdableRunner';
import { counterDeps, T_LEARNER } from './support';

const repository = () => loadScenarioRepository(undefined, { includeD2: true });
function host(concurrent = false) {
  const repo = repository(); let now = 100000;
  const store = new PracticeStore(() => now); const runner = new HoldableRunner(() => repo, concurrent);
  const api = createPracticeApi({ store, runner, repository: repo, curriculum: loadCurriculum(undefined, repo), authoring: counterDeps(0xf1000001, T_LEARNER), now: () => new Date(now).toISOString() });
  const start = async (id: string, mode: 'practice' | 'simulation' = 'simulation') => {
    const response = await api.handle({ method: 'POST', path: '/api/practice/sessions', body: { scenarioId: id, scenarioVersion: 1, path: id === 'd-maintainer-v1' ? 'maintainer' : 'optional', mode, ...VERSION_POLICIES.d2 } });
    expect(response.status).toBe(200);
    return (response.body as { session: { sessionId: string } }).session.sessionId;
  };
  const post = (id: string, action: string, extra: Record<string, unknown> = {}) => api.handle({ method: 'POST', path: `/api/practice/sessions/${id}/${action}`, sessionId: id,
    body: { expectedRevision: store.get(id)!.state.document.revision.number, expectedEpoch: store.get(id)!.state.epoch, ...extra } });
  return { store, runner, api, start, post, tick: () => { now += 1000; } };
}

it('simulation_rejects_unknown_ids_and_network_or_file_inputs', async () => {
  const good = { activityId: 'legacy-verification', eventId: 'clean' };
  for (const input of [
    { ...good, activityId: '__proto__' }, { ...good, eventId: 'https://example.invalid' }, { ...good, eventId: '../clean' },
    ...['url', 'path', 'assetDir', 'raw', 'envelope', 'token', 'owner', 'file'].map(key => ({ ...good, [key]: 'file:///outside.json' })),
  ]) {
    expect(SimulationRequestSchema.safeParse(input).success).toBe(false);
    await expect(runSimulation(input)).rejects.toThrow();
  }
  // The runtime function itself accepts IDs only, including JavaScript callers bypassing TypeScript.
  await expect((runSimulation as Function)(good, 'file:///outside')).rejects.toThrow();
  const h = host(); const id = await h.start('d-maintainer-v1'); const before = h.store.get(id)!.lastActivity; h.tick();
  for (const input of [{ ...good, choiceId: 'fresh', url: 'https://example.invalid' }, { ...good, eventId: 'unknown', choiceId: 'fresh' }, { ...good, choiceId: 'unknown' }]) expect((await h.post(id, 'simulation', input)).status).toBe(422);
  expect(h.store.get(id)!.lastActivity).toBe(before);
  expect((await h.post(id, 'simulation', { activityId: 'workflow-sequence', eventId: 'status-refresh', choiceId: 'no-task-created' })).status).toBe(403);
});

it('connector_intention_removal_preserves_requirements', async () => {
  const h = host(); const id = await h.start('d-optional-connectors'); const session = h.store.get(id)!;
  const requirements = structuredClone(session.state.document.scope.requirements);
  const result = await h.post(id, 'edit', { edit: { op: 'remove_capability_intention', id: session.state.document.capabilities[0].id } });
  expect(result.status).toBe(200); expect(session.state.document.capabilities).toEqual([]);
  expect(session.state.document.scope.requirements).toEqual(requirements);
});

it('optional_off_does_not_change_core_capstone', async () => {
  const repo = repository(); const core = repo.list().filter(s => s.id.startsWith('d-capstone-'));
  const before = await Promise.all(core.map(s => assessAll(s, s.startDocument, () => ({ choices: {} }), {})));
  const h = host(); const id = await h.start('d-optional-connectors');
  await h.post(id, 'edit', { edit: { op: 'remove_capability_intention', id: h.store.get(id)!.state.document.capabilities[0].id } });
  expect(await Promise.all(core.map(s => assessAll(s, s.startDocument, () => ({ choices: {} }), {})))).toEqual(before);
  for (const s of core) expect(s.tasks.flatMap(t => t.criteria).some(c => c.kind === 'simulation_outcome')).toBe(false);
});

it('simulation markers require actual results, expire on edits and are not restored from a save', async () => {
  const h = host(); const id = await h.start('d-optional-workflow'); const s = h.store.get(id)!;
  const response = await h.post(id, 'simulation', { activityId: 'workflow-sequence', eventId: 'status-refresh', choiceId: 'no-task-created' });
  expect(response.status).toBe(200); expect(s.simulations['workflow-sequence:status-refresh']).toBeDefined();
  const saved = await h.post(id, 'save');
  const raw = (saved.body as { bytes: string }).bytes; expect(raw).not.toContain('"simulations"');
  expect((await h.api.handle({ method: 'POST', path: '/api/practice/sessions', body: { restore: JSON.stringify({ ...JSON.parse(raw), mode: 'playground' }) } })).status).toBe(422);
  const restored = await h.api.handle({ method: 'POST', path: '/api/practice/sessions', body: { restore: raw } });
  expect(restored.status).toBe(200);
  const restoredId = (restored.body as { session: { sessionId: string } }).session.sessionId;
  expect(h.store.get(restoredId)!.simulations).toEqual({});
  expect((await h.post(id, 'reset', { mode: 'course', confirm: true })).status).toBe(200);
  expect(s.simulations).toEqual({});
});

it('late simulation cannot publish after reset or timeout', async () => {
  const h = host(true); const id = await h.start('d-maintainer-v1'); const held = h.runner.hold('simulation');
  const pending = h.post(id, 'simulation', { activityId: 'legacy-verification', eventId: 'clean', choiceId: 'fresh' });
  await held.started; await h.post(id, 'reset', { mode: 'course', confirm: true }); held.release();
  expect((await pending).status).toBe(409); expect(h.store.get(id)!.simulations).toEqual({});
  h.runner.failNext('simulation', 'compute_timeout');
  expect((await h.post(id, 'simulation', { activityId: 'legacy-verification', eventId: 'clean', choiceId: 'fresh' })).status).toBe(408);
  expect(h.store.get(id)!.simulations).toEqual({});
});

it.each([
  ['ai-suggestion', 'order-total', 'golden_mismatch'], ['ai-suggestion', 'customer-email', 'golden_match'],
  ['connector-boundary', 'prepare-requirement', 'proposal_only'], ['connector-boundary', 'bind-credentials', 'separate_authorization'],
  ['connector-boundary', 'review-design', 'proposal_only'], ['connector-boundary', 'stage-sandbox', 'separate_authorization'],
  ['connector-boundary', 'activate-connection', 'separate_authorization'], ['connector-boundary', 'unsupported-need', 'not_in_card'],
  ['reconciliation-classify', 'amount-mismatch', 'tolerance_unknown'], ['reconciliation-classify', 'missing-target', 'missing_target'],
  ['reconciliation-classify', 'within-tolerance', 'within_tolerance'], ['workflow-sequence', 'correction-proposed', 'approval_pending'],
  ['workflow-sequence', 'correction-approved', 'approved'], ['workflow-sequence', 'status-refresh', 'no_correction'],
])('synthetic %s/%s produces %s without operating a service', async (activityId, eventId, verdict) => {
  expect(await runSimulation({ activityId, eventId })).toMatchObject({ activityId, eventId, verdict });
});

it('simulation grading requires every observed event and the correct boundary choice', async () => {
  const h = host(); const id = await h.start('d-optional-workflow'); const s = h.store.get(id)!;
  const choices = { 'wf-approved': 'record' };
  const grade = () => h.post(id, 'check', { taskId: 'classify-sequence', answers: { choices } });
  expect((await grade()).body).toMatchObject({ assessment: { passed: false } });
  const judgements = [['correction-proposed', 'wait-for-human-approval'], ['correction-approved', 'record-approval-only'], ['status-refresh', 'no-task-created']];
  for (const [eventId, choiceId] of judgements) expect((await h.post(id, 'simulation', { activityId: 'workflow-sequence', eventId, choiceId })).status).toBe(200);
  expect((await grade()).body).toMatchObject({ assessment: { passed: true } });
  await h.post(id, 'simulation', { activityId: 'workflow-sequence', eventId: 'correction-approved', choiceId: 'no-task-created' });
  expect((await grade()).body).toMatchObject({ assessment: { passed: false } });
  expect((await h.post(id, 'edit', { edit: { op: 'set_context', patch: { purpose: 'A changed synthetic workflow example' } } })).status).toBe(200);
  expect(s.simulations).toEqual({});
  expect((await grade()).body).toMatchObject({ assessment: { passed: false } });
});

it('optional AI requires a repaired manual mapping as well as golden evidence', async () => {
  const h = host(); const id = await h.start('d-optional-ai'); const s = h.store.get(id)!;
  const mapping = s.state.document.technical.mappings[0];
  const grade = () => h.post(id, 'check', { taskId: 'repair-manually', answers: { choices: { 'ai-evidence': 'golden' } } });
  await h.post(id, 'test-mappings', { mappingIds: [mapping.id] });
  expect((await grade()).body).toMatchObject({ assessment: { passed: false } });
  expect((await h.post(id, 'edit', { edit: { op: 'update_record', type: 'mapping', id: mapping.id, patch: { fieldMappings: [{ ...mapping.fieldMappings[0], sourceField: 'total' }] } } })).status).toBe(200);
  expect((await grade()).body).toMatchObject({ assessment: { passed: false } });
  expect((await h.post(id, 'test-mappings', { mappingIds: [mapping.id] })).status).toBe(200);
  expect((await grade()).body).toMatchObject({ assessment: { passed: true } });
});

it('optional customer practice compares actual audience packages without offering a portal', async () => {
  const h = host(); const id = await h.start('d-optional-customer', 'practice');
  const grade = () => h.post(id, 'check', { taskId: 'compare-projections', answers: { choices: { 'cust-private': 'requirement' } } });
  expect((await grade()).body).toMatchObject({ assessment: { passed: false } });
  expect((await h.post(id, 'baseline')).status).toBe(200);
  const baselineId = h.store.get(id)!.state.document.history.baselines[0].id;
  const internal = await h.post(id, 'packages', { baselineId, audience: 'internal_full' });
  expect(internal.status).toBe(200); expect((await grade()).body).toMatchObject({ assessment: { passed: false } });
  const external = await h.post(id, 'packages', { baselineId, audience: 'external_review' });
  expect(external.status).toBe(200);
  for (const sentinel of ['PRIVATE-INTERVIEW-SENTINEL-E5', 'PRIVATE-MARGIN-SENTINEL-E5']) {
    expect(JSON.stringify((internal.body as { artifacts: unknown }).artifacts)).toContain(sentinel);
    expect(JSON.stringify((external.body as { artifacts: unknown }).artifacts)).not.toContain(sentinel);
  }
  expect((await grade()).body).toMatchObject({ assessment: { passed: true } });
  expect((await h.post(id, 'check', { taskId: 'portal-boundary', answers: { choices: { 'cust-auth': 'assertion', 'cust-portal': 'planned' } } })).body).toMatchObject({ assessment: { passed: true } });
});

it.each(['d-optional-connectors', 'd-optional-reconciliation'])('optional blocker meaning cannot be rewritten in %s', async scenarioId => {
  const h = host(); const id = await h.start(scenarioId); const s = h.store.get(id)!;
  const unknown = s.state.document.scope.unknowns.find(u => u.critical)!;
  const patches: Record<string, unknown>[] = [{ statement: 'An unrelated question' }, { critical: false }, { blocks: [] }];
  for (const patch of patches) {
    const before = JSON.stringify(s.state); const activity = s.lastActivity; h.tick();
    expect((await h.post(id, 'edit', { edit: { op: 'update_record', type: 'unknown', id: unknown.id, patch } })).body).toMatchObject({ error: 'edit_rejected', reason: 'scenario_invariant' });
    expect(JSON.stringify(s.state)).toBe(before); expect(s.lastActivity).toBe(activity);
  }
  expect((await h.post(id, 'edit', { edit: { op: 'update_record', type: 'unknown', id: unknown.id, patch: { ownerRole: 'controller', resolutionCondition: 'The responsible reviewer decides' } } })).status).toBe(200);
});
