import { canonicalDestination } from '../../../../src/blueprint/ai/destination';
import { createSecretRegistry } from '../../../../src/blueprint/ai/credentials';
import { serializeTurn } from '../../../../src/blueprint/ai/generator';
import { buildCoachTurn, projectCoach, validateCoach, type CoachQuestion } from '../../../../src/blueprint/practice/coach';
import type { Attempt, TaskAnswers } from '../../../../src/blueprint/practice/contracts';
import { assessTask } from '../../../../src/blueprint/practice/grader';
import { findTask, loadScenarioRepository, type Scenario } from '../../../../src/blueprint/practice/scenario';
import { attemptFrom, initialState, proposeHint, taskProgress, type PracticeSession } from '../../../../src/blueprint/practice/sessions';

const repository = loadScenarioRepository(undefined, { includeD2: true });
const cases = repository.list().map(scenario => [scenario.id, scenario] as const);
const menu: readonly CoachQuestion[] = ['Why did this check fail?', 'Explain this step', 'Give me a hint'];
const destination = canonicalDestination({ role: 'generator', kind: 'openai_compatible', requestedModel: 'fixture-model', canonicalBaseUrl: 'http://127.0.0.1:31127/v1' });
const evidenceGeneration = 70152;

function sessionFor(scenario: Scenario, taskId = scenario.tasks[0].id): PracticeSession {
  const state = initialState(scenario);
  state.progress.currentTaskId = taskId;
  state.epoch = 72141;
  return {
    id: 'private-session-sentinel', scenario, restored: false, state, evidenceGen: 9, dirty: false, lastActivity: 0,
    technicalChecks: {}, simulations: {}, packages: {}, opTicket: 0, latestTicket: {}, released: false,
  };
}

function putAttempt(session: PracticeSession, attempt: Attempt, answers: TaskAnswers): void {
  session.state.progress.tasks[attempt.taskId] = {
    ...taskProgress(session.state, attempt.taskId), answers, attempts: [attempt], totalAttempts: 1,
  };
}

async function check(session: PracticeSession, answers: TaskAnswers): Promise<Attempt> {
  const taskId = session.state.progress.currentTaskId;
  const assessment = await assessTask(session.scenario, session.state.document, taskId, answers, {});
  const attempt = attemptFrom(session.scenario, assessment, {
    at: '2026-12-04T00:00:00.000Z', answers, epoch: session.state.epoch, evidenceGen: session.evidenceGen, hintsUsed: 0, assisted: false,
  });
  putAttempt(session, attempt, answers);
  return attempt;
}

function installed(id = 'order-to-cash-discovery'): Scenario {
  const scenario = repository.latest(id);
  if (!scenario) throw new Error('installed fixture missing');
  return scenario;
}

describe('Practice coach projection', () => {
  test.each(cases)('%s can use every installed task with each allowed hint count', (_id, scenario) => {
    for (const task of scenario.tasks) {
      const session = sessionFor(scenario, task.id);
      let priorDigest: string | undefined;
      for (let count = 0; count <= task.hints.length; count++) {
        for (const question of menu) {
          const projection = projectCoach(session, question, scenario, evidenceGeneration);
          expect(projection).toMatchObject({
            question, lesson: task.objective, revealedHints: task.hints.slice(0, count), criterionResults: [],
            taskId: task.id, epoch: session.state.epoch, evidenceGeneration,
            projectionDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
          });
          expect(() => validateCoach(projection, scenario)).not.toThrow();
          expect(() => serializeTurn(destination, buildCoachTurn(projection), 'json_schema')).not.toThrow();
          if (question === 'Give me a hint') {
            expect(projection.projectionDigest).not.toBe(priorDigest);
            priorDigest = projection.projectionDigest;
          }
        }
        if (count < task.hints.length) {
          const hint = proposeHint(scenario, session.state, task.id);
          if (!hint.ok) throw new Error('installed hint could not be revealed');
          session.state = hint.state;
        }
      }
    }
  });

  test('rebuilds the lesson from the installed copy and never sends repeated solution instructions', () => {
    const scenario = structuredClone(installed());
    const task = scenario.tasks[0];
    const repeated = 'Only the reference solution contains this sentence.';
    task.instructions.unshift(repeated);
    task.solution.unshift(repeated);
    const tampered = structuredClone(scenario);
    tampered.tasks[0].objective = 'Untrusted lesson sentinel';
    tampered.tasks[0].reflectionPrompt = 'Private reflection sentinel';
    const session = sessionFor(tampered, task.id);
    const projection = projectCoach(session, 'Explain this step', scenario, evidenceGeneration);
    const body = serializeTurn(destination, buildCoachTurn(projection), 'json_schema').toString('utf8');
    expect(projection.lesson).toBe(task.objective);
    for (const withheld of [repeated, tampered.tasks[0].objective, tampered.tasks[0].reflectionPrompt, ...task.hints]) {
      expect(body).not.toContain(withheld);
    }
  });

  test('the normalized 12-character solution match applies even when the same text is in a trusted field', () => {
    const scenario = structuredClone(installed());
    const task = scenario.tasks[0];
    task.objective = 'Alpha  BravoX';
    task.hints[0] = 'alpha bravox';
    task.solution = ['  Alpha\tBravoX  '];
    const session = sessionFor(scenario);
    const hint = proposeHint(scenario, session.state, task.id);
    if (!hint.ok) throw new Error('hint fixture failed');
    session.state = hint.state;
    const projection = projectCoach(session, 'Give me a hint', scenario, evidenceGeneration);
    expect(() => validateCoach(projection, scenario)).not.toThrow();
    expect(() => validateCoach({ ...projection, criterionResults: [{ id: 'ALPHA    BRAVOX', status: 'pass' }] }, scenario))
      .toThrow('solution_disclosure');
  });

  test('the guard blocks a correct choice in a non-exempt field, even if an installed lesson repeats it', () => {
    const scenario = structuredClone(installed());
    const task = scenario.tasks[0];
    const choice = task.questions[0].choices.find(entry => entry.id === task.questions[0].correctChoiceId);
    if (!choice) throw new Error('missing correct installed fixture');
    task.objective = choice.text;
    const projection = projectCoach(sessionFor(scenario), 'Explain this step', scenario, evidenceGeneration);
    expect(() => validateCoach({ ...projection, criterionResults: [{ id: choice.text.toUpperCase(), status: 'pass' }] }, scenario))
      .toThrow('solution_disclosure');
  });

  test('the short-string rule still requires an installed criterion ID', async () => {
    const scenario = structuredClone(installed());
    const task = scenario.tasks[0];
    const short = 'abcdefghijk';
    task.criteria[0].id = short;
    task.solution = [short.toUpperCase()];
    const session = sessionFor(scenario);
    await check(session, { choices: {} });
    const projection = projectCoach(session, 'Explain this step', scenario, evidenceGeneration);
    expect(projection.criterionResults).toEqual([
      { id: short, status: 'not-yet' }, { id: 'current-process-recorded', status: 'not-yet' },
    ]);
    expect(() => validateCoach({ ...projection, criterionResults: [{ id: 'short-leak', status: 'pass' }] }, scenario))
      .toThrow('invalid_coach_projection');
    const twelve = short + 'l';
    task.solution = [twelve.toUpperCase()];
    expect(() => validateCoach({ ...projection, criterionResults: [{ id: twelve, status: 'pass' }] }, scenario))
      .toThrow('solution_disclosure');
  });

  test.each([false, true])('rejects a synthetic credential pattern even in trusted prose (escaped=%s)', escaped => {
    const scenario = structuredClone(installed());
    const prefix = escaped ? ['\\u0073', 'k', '-'].join('') : ['s', 'k', '-'].join('');
    scenario.tasks[0].objective = 'Credential fixture ' + prefix + 'z'.repeat(36);
    expect(() => projectCoach(sessionFor(scenario), 'Explain this step', scenario, evidenceGeneration)).toThrow('secret_detected');
  });

  test('also refuses an exact registered host secret before sending or displaying a preview', () => {
    const scenario = structuredClone(installed());
    const registry = createSecretRegistry(() => undefined);
    const value = 'synthetic-registered-local-token-FA99';
    registry.registerLocal('session', value, 'test-owner');
    scenario.tasks[0].objective = 'Injected local value ' + value;
    const projection = projectCoach(sessionFor(scenario), 'Explain this step', scenario, evidenceGeneration);
    expect(() => validateCoach(projection, scenario, registry)).toThrow('secret_detected');
  });

  test('refuses off-menu questions and undeclared fields', () => {
    const scenario = installed();
    const session = sessionFor(scenario);
    expect(() => projectCoach(session, 'Type your own request' as CoachQuestion, scenario, evidenceGeneration))
      .toThrow('invalid_coach_projection');
    const projection = projectCoach(session, 'Why did this check fail?', scenario, evidenceGeneration);
    const extra = { ...projection, note: 'untrusted prose' };
    expect(() => validateCoach(extra, scenario)).toThrow('invalid_coach_projection');
  });

  test('absent, stale, restored and wrong-task attempts contribute no criteria', async () => {
    const scenario = installed();
    const session = sessionFor(scenario);
    const ask = () => projectCoach(session, 'Why did this check fail?', scenario, evidenceGeneration).criterionResults;
    expect(ask()).toEqual([]);
    const answers = { choices: {} };
    const attempt = await check(session, answers);
    attempt.criteria[0].status = 'met';
    expect(ask()).toEqual([
      { id: 'purpose-recorded', status: 'pass' }, { id: 'current-process-recorded', status: 'not-yet' },
    ]);
    const progress = taskProgress(session.state, attempt.taskId);
    for (const bad of [
      { ...attempt, evidenceGen: attempt.evidenceGen - 1 }, { ...attempt, revision: attempt.revision + 1 },
      { ...attempt, coveredDigest: '0'.repeat(64) }, { ...attempt, restored: true }, { ...attempt, taskId: scenario.tasks[1].id },
    ]) {
      progress.attempts = [bad];
      expect(ask()).toEqual([]);
    }
  });

  test('neither two-choice outcome discloses either option or verdict in serializer bytes', async () => {
    const scenario = installed('d-orientation');
    const task = findTask(scenario, 'two-roles');
    const question = task?.questions.find(entry => entry.choices.length === 2);
    if (!task || !question) throw new Error('the two-choice control must exist');
    const bodies: Buffer[] = [];
    for (const choice of question.choices) {
      const session = sessionFor(scenario, task.id);
      const attempt = await check(session, { choices: { [question.id]: choice.id } });
      const expected = choice.id === question.correctChoiceId ? 'correct' : 'incorrect';
      expect(attempt.questions).toContainEqual({ id: question.id, status: expected });
      attempt.criteria.push({ id: 'untrusted-injected-criterion', status: 'met' });
      const projection = projectCoach(session, 'Why did this check fail?', scenario, evidenceGeneration);
      expect(projection.criterionResults.map(entry => entry.id)).toEqual(task.criteria.map(entry => entry.id));
      const body = serializeTurn(destination, buildCoachTurn(projection), 'json_schema');
      const text = body.toString('utf8');
      for (const withheld of [
        ...question.choices.map(entry => entry.text), question.id, '"correct"', '"incorrect"', 'selectedChoices',
        'untrusted-injected-criterion', session.id, task.id, String(session.state.epoch), String(evidenceGeneration), projection.projectionDigest,
      ]) expect(text).not.toContain(withheld);
      bodies.push(body);
    }
    expect(bodies[0]).toEqual(bodies[1]);
  });

  test('PR 1C focusCriterionId is included in projection body and accepted only for a failed current criterion', async () => {
    const scenario = installed();
    const session = sessionFor(scenario);
    const attempt = await check(session, { choices: {} });
    attempt.criteria[0].status = 'met';
    attempt.criteria[1].status = 'not_met';

    const focused = projectCoach(session, 'Why did this check fail?', scenario, evidenceGeneration, attempt.criteria[1].id);
    expect(focused.focusCriterionId).toBe(attempt.criteria[1].id);
    expect(() => validateCoach(focused, scenario)).not.toThrow();
    const serialized = serializeTurn(destination, buildCoachTurn(focused), 'json_schema').toString('utf8');
    expect(serialized).toContain('focusCriterionId');
    expect(serialized).toContain(attempt.criteria[1].id);

    expect(() => projectCoach(session, 'Why did this check fail?', scenario, evidenceGeneration, attempt.criteria[0].id))
      .toThrow('invalid_coach_projection');
    expect(() => projectCoach(session, 'Why did this check fail?', scenario, evidenceGeneration, 'nonexistent-criterion'))
      .toThrow('invalid_coach_projection');
  });
});
