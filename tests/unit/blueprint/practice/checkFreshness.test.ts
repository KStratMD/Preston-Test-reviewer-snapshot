import { coveredDigest } from '../../../../src/blueprint/engagement/baselines';
import type { Attempt } from '../../../../src/blueprint/practice/contracts';
import { loadScenarioRepository } from '../../../../src/blueprint/practice/scenario';
import {
  attemptFrom, classifyAttempt, initialState, proposeAnswers, proposeAttempts, proposeDocument,
  proposeHint, proposeReveal, proposeSelectTask, type Transition,
} from '../../../../src/blueprint/practice/sessions';
import { counterDeps, edit, T_LEARNER } from './support';

const scenario = loadScenarioRepository().get('order-to-cash-discovery', 1)!;
const [task, other] = scenario.tasks;
const choices = { first: 'a', second: 'a' };
const changedChoices = { ...choices, first: 'b' };

function accepted(result: Transition) {
  if (!result.ok) throw new Error(result.code);
  return result.state;
}

function checked() {
  const state = accepted(proposeAnswers(scenario, initialState(scenario), task.id, { choices }));
  const attempt = attemptFrom(scenario, {
    taskId: task.id, passed: true, revision: state.document.revision.number,
    coveredDigest: coveredDigest(state.document), criteria: [], anchors: [], failedAnchors: [], questions: [],
  }, { at: T_LEARNER, epoch: state.epoch, evidenceGen: 0, answers: { choices }, hintsUsed: 0, assisted: false });
  return { attempt, state: accepted(proposeAttempts(scenario, state, [attempt])), evidenceGen: 0 };
}

it('keeps a check current when selecting another task', () => {
  const session = checked();
  const state = accepted(proposeSelectTask(scenario, session.state, other.id));
  expect(classifyAttempt(session.attempt, { ...session, state })).toBe('passed');
});

it('keeps a check current when showing a hint', () => {
  const session = checked();
  const state = accepted(proposeHint(scenario, session.state, task.id));
  expect(classifyAttempt(session.attempt, { ...session, state })).toBe('passed');
});

it('keeps a check current on the first reveal', () => {
  const session = checked();
  const state = accepted(proposeReveal(scenario, session.state, task.id));
  expect(classifyAttempt(session.attempt, { ...session, state })).toBe('passed');
});

it('keeps a check current when saving another task’s answers', () => {
  const session = checked();
  const state = accepted(proposeAnswers(scenario, session.state, other.id, { choices: changedChoices }));
  expect(classifyAttempt(session.attempt, { ...session, state })).toBe('passed');
});

it('keeps a check current when saving only a reflection change', () => {
  const session = checked();
  const state = accepted(proposeAnswers(scenario, session.state, task.id, { choices, reflection: 'A reflection.' }));
  expect(classifyAttempt(session.attempt, { ...session, state })).toBe('passed');
});

it('keeps a check current when choices have the same keys in a different order', () => {
  const session = checked();
  const reordered = { second: 'a', first: 'a' };
  expect(proposeAnswers(scenario, session.state, task.id, { choices: reordered })).toMatchObject({ ok: true, changed: false });
  expect(classifyAttempt({ ...session.attempt, selectedChoices: reordered }, session)).toBe('passed');
});

it('stales a check when a document edit is applied', () => {
  const session = checked();
  const document = edit(session.state.document, { op: 'set_context', patch: { purpose: 'A new purpose' } }, counterDeps(0xa0000001, T_LEARNER));
  const state = accepted(proposeDocument(scenario, session.state, document));
  expect(classifyAttempt(session.attempt, { ...session, state })).toBe('stale');
});

it('stales a check when the revision changes without a covered edit', () => {
  const session = checked();
  expect(classifyAttempt({ ...session.attempt, revision: session.attempt.revision + 1 }, session)).toBe('stale');
});

it('stales a check when the covered digest changes at the same revision', () => {
  const session = checked();
  const { document } = session.state;
  const state = accepted(proposeDocument(scenario, session.state, { ...document, context: { ...document.context, purpose: 'Different content' } }));
  expect(state.document.revision.number).toBe(session.attempt.revision);
  expect(classifyAttempt(session.attempt, { ...session, state })).toBe('stale');
});

it('stales a check when evidence changes', () => {
  const session = checked();
  expect(classifyAttempt(session.attempt, { ...session, evidenceGen: 1 })).toBe('stale');
});

it('stales a check when its own choices change', () => {
  const session = checked();
  const state = accepted(proposeAnswers(scenario, session.state, task.id, { choices: changedChoices }));
  expect(classifyAttempt(session.attempt, { ...session, state })).toBe('stale');
});

it('makes a check current again when choices return to the graded values', () => {
  const session = checked();
  const changed = accepted(proposeAnswers(scenario, session.state, task.id, { choices: changedChoices }));
  expect(classifyAttempt(session.attempt, { ...session, state: changed })).toBe('stale');
  const state = accepted(proposeAnswers(scenario, changed, task.id, { choices }));
  expect(classifyAttempt(session.attempt, { ...session, state })).toBe('passed');
});

it('stales a restored check', () => {
  const session = checked();
  expect(classifyAttempt({ ...session.attempt, restored: true }, session)).toBe('stale');
});

it('stales a check when the graded choices are missing', () => {
  const session = checked();
  const { selectedChoices: _omitted, ...attempt } = session.attempt;
  expect(classifyAttempt(attempt as Attempt, session)).toBe('stale');
});

it.each([null, 'first', ['a'], { first: 1, second: 'a' }])('stales a check with malformed graded choices (%j)', (selectedChoices) => {
  const session = checked();
  const attempt = { ...session.attempt, selectedChoices } as Attempt;
  expect(classifyAttempt(attempt, session)).toBe('stale');
});
