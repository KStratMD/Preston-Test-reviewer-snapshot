import { createPracticeApi } from '../../../../src/blueprint/practice/api';
import { assessTask } from '../../../../src/blueprint/practice/grader';
import { PracticeRunner } from '../../../../src/blueprint/practice/runner';
import { loadScenarioRepository } from '../../../../src/blueprint/practice/scenario';
import { PracticeStore, taskProgress } from '../../../../src/blueprint/practice/sessions';
import { correct, deps, emptyEvidence, T_L } from './curriculumAuthoring';

type Target = { scenario: string; task: string; slots: Record<number, string[]> };
const mappingWarning = ['Equivalent target paths such as a.b and a[b] collide.', '__proto__, constructor and prototype path segments are forbidden.', 'Opening hints or a solution does not pass the task.'];
const TARGETS: Target[] = [
  { scenario: 'd-orientation', task: 'formats', slots: { 0: ['Reference only: a raw legacy Blueprint has numeric schemaVersion 1, not the string "1"; practice-save versions are separate.'] } },
  { scenario: 'd-orientation', task: 'authority', slots: { 2: ['Setting metadata.evidenceLevel to approved does not create GitHub-derived attestations or execution authority.'] } },
  { scenario: 'd-discovery', task: 'promote', slots: { 1: ['Promotion adds derived_from; delivery coverage is a separate link.', 'Legacy reference: a measurable flag is a declaration, not proof of measurement; a measurable criterion describes the records, interval and acceptable result.'] } },
  { scenario: 'd-landscape', task: 'landscape', slots: { 0: ['Describe the authentication method; never paste an access token.'], 1: ["Path endpoints refer to declared system IDs; this fixture's target is the ERP system, corresponding to legacy netsuite."] } },
  { scenario: 'd-landscape', task: 'keys-and-owners', slots: { 0: ["An object's systemId refers to systems[].id, not a vendor name."], 1: ['Ownership objectId refers to objects[].id; owner and consumer IDs refer to systems[].id.'], 2: ['ERP owner, storefront consumer, source_wins'] } },
  ...['direct', 'lookup', 'calculation', 'concatenation'].map(task => ({ scenario: 'd-mappings', task, slots: { 1: ['Changing the expected result to match a broken mapping never passes.', ...mappingWarning] } })),
  { scenario: 'd-handoff', task: 'declarations', slots: { 0: ['Rules are declarations: golden cases execute canonical field mappings with an empty rules array. A described exception disposition is not a write callback.'] } },
  { scenario: 'd-handoff', task: 'technical-handoff', slots: { 0: ['Never delete a real blocker for a green badge; practice findings are synthetic.'], 2: ['A green badge is not evidence; checks and packages must describe the current document.'] } },
  { scenario: 'd-maintainer-v1', task: 'approvals', slots: { 0: ['The PR author is excluded even if registered; metadata.author cannot bypass it.'], 1: ['Two reviews by one principal are not two distinct approvers.'] } },
  { scenario: 'd-maintainer-v1', task: 'staleness', slots: { 0: ['A later withdrawal changes review-state hash, so the recorded envelope is stale and cannot authorize execution.'] } },
  { scenario: 'd-maintainer-v1', task: 'failures', slots: { 0: ['Fail closed when the API is unavailable; never reuse cached approval.'], 1: ['An invalid spec path is a usage error, thrown before checks.'] } },
  { scenario: 'd-maintainer-v1', task: 'merged', slots: { 0: ['Merged content and registry come from the current canonical branch.'], 1: ['For an open pull, use its recorded base.sha registry, not a newer base-tip registry.'] } },
  { scenario: 'd-maintainer-v1', task: 'cli-reference', slots: { 0: ['The trusted CLI verifier requires GITHUB_TOKEN, GITHUB_REPOSITORY, --pull with a positive pull number and --head with a full 40-character hexadecimal SHA.'], 1: ['Never enter these credentials or coordinates into this synthetic lesson.'], 2: ['No CLI execution is offered here.'] } },
  { scenario: 'd-scope-delivery', task: 'delivery', slots: { 2: ['Legacy SOW section names are stored declarations, not guaranteed visible proposal headings.'] } },
  { scenario: 'd-scope-delivery', task: 'change', slots: { 0: ['A prose owner is not a trusted approver; operator-recorded external acceptance is not an execution attestation.'] } },
  { scenario: 'd-capstone-discovery', task: 'review', slots: { 0: ['Never delete a real blocker for a green result.'] } },
  { scenario: 'd-capstone-discovery', task: 'export', slots: { 1: ['Reference only: legacy evidence rungs 1 through 6 and approved metadata are labels, not local execution approval.'] } },
  { scenario: 'd-capstone-technical', task: 'handoff', slots: { 0: ['Reference only: legacy system evidence rungs are integers 1 through 6; approved metadata grants no execution approval. Never delete a real blocker for a green result.'] } },
  { scenario: 'd-capstone-combined', task: 'review-export', slots: { 0: ['Reference only: legacy evidence rungs 1 through 6 and approved metadata grant no local execution approval. Never delete a real blocker for a green result.'] } },
];
const repository = loadScenarioRepository(undefined, { includeD2: true });

describe('S4a graduated hint teaching and assistance boundaries', () => {
  it.each(TARGETS)('$scenario/$task teaches the approved clauses in their graduated slots', ({ scenario: id, task: taskId, slots }) => {
    const scenario = repository.get(id, 1);
    const task = scenario?.tasks.find(entry => entry.id === taskId);
    if (!task) throw new Error(`missing ${id}/${taskId}`);
    expect(task.hints).toHaveLength(3);
    for (const [slot, clauses] of Object.entries(slots)) for (const clause of clauses) expect(task.hints[Number(slot)]).toContain(clause);
  });

  it.each(TARGETS)('$scenario/$task reveals hints and answer keys without submitting answers or credit', async ({ scenario: id, task: taskId }) => {
    const scenario = repository.get(id, 1);
    if (!scenario) throw new Error(id);
    const task = scenario.tasks.find(entry => entry.id === taskId);
    if (!task) throw new Error(taskId);
    const store = new PracticeStore(() => 9_000_000);
    const api = createPracticeApi({ store, repository, runner: new PracticeRunner({ includeD2: true }), authoring: deps(0xf4000001, T_L), now: () => T_L });
    const started = await api.handle({ method: 'POST', path: '/api/practice/sessions', body: {
      scenarioId: id, scenarioVersion: 1, path: scenario.path, scenarioSchemaVersion: 2, practiceSchemaVersion: 2, curriculumVersion: 2, graderVersion: 2,
      ...(id === 'd-maintainer-v1' ? { mode: 'simulation' } : {}),
    } });
    expect(started.status).toBe(200);
    const sessionId = (started.body as { session: { sessionId: string } }).session.sessionId;
    const session = store.get(sessionId);
    if (!session) throw new Error('missing session');
    const act = (action: string, extra: Record<string, unknown> = {}) => api.handle({ method: 'POST', path: `/api/practice/sessions/${sessionId}/${action}`, sessionId,
      body: { expectedRevision: session.state.document.revision.number, expectedEpoch: session.state.epoch, ...extra } });
    try {
      expect((await act('task', { taskId })).status).toBe(200);
      const before = structuredClone({ document: session.state.document, checkpoint: session.state.checkpoint, answers: taskProgress(session.state, taskId).answers,
        attempts: taskProgress(session.state, taskId).attempts, packages: session.packages, simulations: session.simulations, technicalChecks: session.technicalChecks });
      for (let i = 0; i < 3; i++) expect(await act('hint', { taskId })).toMatchObject({ status: 200, body: { hint: task.hints[i] } });
      expect(await act('hint', { taskId })).toMatchObject({ status: 200, body: { hint: null } });
      expect(await act('reveal', { taskId })).toMatchObject({ status: 200, body: { solution: { taskId, answers: Object.fromEntries(task.questions.map(question => [question.id, question.correctChoiceId])) } } });
      expect({ document: session.state.document, checkpoint: session.state.checkpoint, answers: taskProgress(session.state, taskId).answers,
        attempts: taskProgress(session.state, taskId).attempts, packages: session.packages, simulations: session.simulations, technicalChecks: session.technicalChecks }).toEqual(before);
      expect(taskProgress(session.state, taskId)).toMatchObject({ hintsUsed: 3, assisted: true, totalAttempts: 0 });
      expect(session.latestAssessment).toBeUndefined();
      expect((await assessTask(scenario, session.state.document, taskId, { choices: {} }, emptyEvidence())).passed).toBe(false);
      if ('kind' in task && task.kind === 'artifact') {
        const original = await assessTask(scenario, before.document, taskId, correct(scenario, taskId), emptyEvidence());
        const current = await assessTask(scenario, session.state.document, taskId, correct(scenario, taskId), emptyEvidence());
        expect(current).toEqual(original);
      }
      const saved = await act('save'); expect(saved.status).toBe(200);
      const restored = await api.handle({ method: 'POST', path: '/api/practice/sessions', body: { restore: (saved.body as { bytes: string }).bytes } });
      expect(restored.status).toBe(200);
      const restoredId = (restored.body as { session: { sessionId: string } }).session.sessionId;
      const reopened = store.get(restoredId);
      if (!reopened) throw new Error('missing restored session');
      expect(reopened.scenario).toMatchObject({ version: 1, scenarioSchemaVersion: 2, curriculumVersion: 2, graderVersion: 2 });
      expect(taskProgress(reopened.state, taskId)).toMatchObject({ hintsUsed: 3, assisted: true, totalAttempts: 0, answers: before.answers });
      expect(reopened.state.document).toEqual(before.document); expect(reopened.restored).toBe(true);
      expect(reopened.latestAssessment?.passed ?? false).toBe(false);
      await store.release(restoredId);
    } finally { await store.release(sessionId); }
  }, 60000);
});
