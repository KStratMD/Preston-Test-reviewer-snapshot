import { coveredDigest } from '../../../../src/blueprint/engagement/baselines';
import { LIMITS, type Attempt, type PracticeState } from '../../../../src/blueprint/practice/contracts';
import { assessTask } from '../../../../src/blueprint/practice/grader';
import { parsePracticeFile } from '../../../../src/blueprint/practice/practiceFile';
import { loadScenarioRepository, type Scenario, type ScenarioRepository } from '../../../../src/blueprint/practice/scenario';
import {
  PracticeStore, attemptFrom, bump, checkBudgets, classifyAttempt, initialState, proposeAnswers, proposeAttempts, proposeDocument, proposeHint,
  proposeResetCourse, proposeResetTask, proposeReveal, proposeSelectTask, serializePracticeState, taskProgress,
} from '../../../../src/blueprint/practice/sessions';
import { correctAnswers, counterDeps, edit, solveThrough, T_LEARNER } from './support';

let repository: ScenarioRepository; let scenario: Scenario;
beforeAll(() => { repository = loadScenarioRepository(); scenario = repository.get('order-to-cash-discovery', 1) as Scenario; });
const deps = () => counterDeps(0xa0000001, T_LEARNER);
const frozenCopy = (state: PracticeState) => JSON.stringify(state);
const bigText = (n: number) => 'x'.repeat(n);
/** Adds bounded synthetic responses until the serialized document passes `bytes`. */
function grow(doc = scenario.startDocument, bytes: number) {
  const d = deps(); let current = doc;
  while (Buffer.byteLength(JSON.stringify(current, null, 2)) < bytes) current = edit(current, { op: 'add_record', type: 'response', record: { questionId: doc.discovery.questions[0].id, respondentRole: 'r', respondentRef: 'R', recordedByRole: 'c', recordedAt: T_LEARNER, text: bigText(4000), evidenceLabel: 'reported' } }, d);
  return current;
}
async function attemptFor(state: PracticeState, taskId: string, evidenceGen = 0): Promise<Attempt> {
  const assessment = await assessTask(scenario, state.document, taskId, correctAnswers(scenario, taskId), {});
  return attemptFrom(scenario, assessment, { at: T_LEARNER, epoch: state.epoch, evidenceGen, answers: correctAnswers(scenario, taskId), hintsUsed: 0, assisted: false });
}

describe('PracticeStore capacity, expiry and release', () => {
  it('does not renew an expired session when a worker completes before a read or sweep', async () => {
    let now = 0; const store = new PracticeStore(() => now);
    const session = store.adopt((await store.reserve())!, scenario, initialState(scenario), false)!;
    now = LIMITS.idleMs + 1; store.touch(session);
    expect(session.lastActivity).toBe(0); expect(store.isCurrent(session)).toBe(false); expect(session.released).toBe(true);
    await store.sweep();
  });
  it('caps four sessions per launch including replacement candidates, and refuses without changing anything', async () => {
    const store = new PracticeStore();
    const reservations = await Promise.all([1, 2, 3].map(() => store.reserve()));
    const sessions = reservations.map(r => store.adopt(r!, scenario, initialState(scenario), false)!);
    const candidate = await store.reserve(); expect(candidate).toBeDefined(); expect(store.size).toBe(4); expect(store.liveSessions).toBe(3);
    expect(await store.reserve()).toBeUndefined(); expect(store.size).toBe(4);
    store.cancel(candidate!); expect(store.adopt(candidate!, scenario, initialState(scenario), false)).toBeUndefined(); // a cancelled reservation adopts nothing
    expect(store.size).toBe(3); expect(sessions.every(s => store.get(s.id) === s)).toBe(true);
    const again = await store.reserve(); const adopted = store.adopt(again!, scenario, initialState(scenario), false)!;
    expect(store.adopt(again!, scenario, initialState(scenario), false)).toBeUndefined(); // one adoption per reservation
    expect(adopted.id).toMatch(/^[a-f0-9]{64}$/); expect(new Set([...sessions, adopted].map(s => s.id)).size).toBe(4);
  });
  it('expires after thirty idle minutes on the store clock; passive reads never renew; accepted activity does', async () => {
    let now = 1_000_000; const store = new PracticeStore(() => now);
    const s = store.adopt((await store.reserve())!, scenario, initialState(scenario), false)!;
    now += 29 * 60_000; expect(store.get(s.id)).toBe(s); // passive read at 29 minutes
    now += 2 * 60_000; expect(store.get(s.id)).toBeUndefined(); expect(s.released).toBe(true);
    const t = store.adopt((await store.reserve())!, scenario, initialState(scenario), false)!;
    now += 29 * 60_000; store.touch(t); now += 29 * 60_000; expect(store.get(t.id)).toBe(t);
    expect(store.envelope(t)).toMatchObject({ warnInMs: 0, expiresInMs: LIMITS.idleMs - 29 * 60_000, epoch: 0, evidenceGen: 0, restored: false });
  });
  it('release makes a session unreadable at once, invalidates tickets and frees capacity only after worker termination', async () => {
    const store = new PracticeStore();
    const fill = await Promise.all([1, 2, 3, 4].map(async () => store.adopt((await store.reserve())!, scenario, initialState(scenario), false)!));
    const target = fill[0]; target.latestTicket = { check: 7 }; target.lastPackage = { baselineId: 'bl_00000001', audience: 'external_review', audienceDigest: 'f'.repeat(64) };
    let terminate!: () => void; const terminated = new Promise<void>(r => { terminate = r; }); target.onReclaim = () => terminated;
    const releasing = store.release(target.id);
    expect(store.get(target.id)).toBeUndefined(); expect(target.released).toBe(true); expect(target.latestTicket).toEqual({}); expect(store.isCurrent(target)).toBe(false);
    expect(await store.release(target.id)).toBe(false);
    expect(await store.reserve()).toBeUndefined(); // still counted while termination is pending
    terminate(); expect(await releasing).toBe(true);
    expect(target.lastPackage).toBeUndefined(); expect(target.state.document).toBe(scenario.startDocument); expect(Object.keys(target.state.progress.tasks)).toEqual([]);
    expect(await store.reserve()).toBeDefined();
  });
  it('sweep awaits termination for expired sessions before freeing their slots', async () => {
    let now = 0; const store = new PracticeStore(() => now);
    const s = store.adopt((await store.reserve())!, scenario, initialState(scenario), false)!;
    let terminate!: () => void; s.onReclaim = () => new Promise<void>(r => { terminate = r; });
    now = LIMITS.idleMs + 1; const sweeping = store.sweep(); await Promise.resolve();
    expect(store.size).toBe(1); terminate(); expect(await sweeping).toEqual({ reclaimedIds: [s.id], failedIds: [] }); expect(store.size).toBe(0);
  });
  it('failed termination keeps an expired session invalid and its slot occupied until termination succeeds', async () => {
    let now = 0; const store = new PracticeStore(() => now);
    const s = store.adopt((await store.reserve())!, scenario, initialState(scenario), false)!;
    s.onReclaim = () => { throw new Error('termination failed'); };
    now = LIMITS.idleMs + 1;
    expect(await store.sweep()).toEqual({ reclaimedIds: [], failedIds: [s.id] });
    expect(store.get(s.id)).toBeUndefined(); expect(s.released).toBe(true); expect(store.size).toBe(1);
    s.onReclaim = async () => undefined;
    expect(await store.sweep()).toEqual({ reclaimedIds: [s.id], failedIds: [] }); expect(store.size).toBe(0);
  });
  it('reports successful and failed reclaims from the same sweep', async () => {
    let now = 0; const store = new PracticeStore(() => now);
    const stuck = store.adopt((await store.reserve())!, scenario, initialState(scenario), false)!;
    const reclaimed = store.adopt((await store.reserve())!, scenario, initialState(scenario), false)!;
    stuck.onReclaim = async () => { throw new Error('private termination detail'); };
    now = LIMITS.idleMs + 1;
    expect(await store.sweep()).toEqual({ reclaimedIds: [reclaimed.id], failedIds: [stuck.id] });
    expect(store.size).toBe(1); expect(store.get(stuck.id)).toBeUndefined();
  });
  it('reserves free capacity when an expired session cannot terminate', async () => {
    let now = 0; const store = new PracticeStore(() => now);
    const stuck = store.adopt((await store.reserve())!, scenario, initialState(scenario), false)!;
    stuck.onReclaim = async () => { throw new Error('termination failed'); };
    now = LIMITS.idleMs + 1;
    expect(await store.reserve()).toBeDefined();
    expect(store.size).toBe(2); expect(stuck.released).toBe(true); expect(store.get(stuck.id)).toBeUndefined();
  });
  it('refuses a reservation when four expired sessions cannot terminate', async () => {
    let now = 0; const store = new PracticeStore(() => now);
    const sessions = await Promise.all([1, 2, 3, 4].map(async () => store.adopt((await store.reserve())!, scenario, initialState(scenario), false)!));
    for (const session of sessions) session.onReclaim = async () => { throw new Error('termination failed'); };
    now = LIMITS.idleMs + 1;
    expect(await store.reserve()).toBeUndefined();
    expect(store.size).toBe(4); expect(sessions.every(session => session.released && !store.get(session.id))).toBe(true);
  });
});

describe('atomic proposed-state transitions', () => {
  it('a live edit that breaks a scenario invariant is rejected and the old state is untouched', () => {
    const state = initialState(scenario); const before = frozenCopy(state);
    const bad = structuredClone(state.document); bad.discovery.responses[0].text = 'rewritten';
    expect(proposeDocument(scenario, state, bad)).toEqual({ ok: false, code: 'invariant_violation' }); expect(frozenCopy(state)).toBe(before);
  });
  it('a document over 96 KiB is rejected with a budget code and the old state is untouched', () => {
    const state = initialState(scenario); const before = frozenCopy(state);
    expect(proposeDocument(scenario, state, grow(undefined, LIMITS.documentBytes + 1024))).toEqual({ ok: false, code: 'document_too_large' }); expect(frozenCopy(state)).toBe(before);
    expect(parsePracticeFile(serializePracticeState(scenario, state, T_LEARNER), repository)).toMatchObject({ ok: true });
  });
  it('checkpoint, progress and whole-file budgets are each enforced (measured at maximum counter widths)', () => {
    const near = grow(undefined, LIMITS.documentBytes - 8 * 1024);
    const base: PracticeState = { ...initialState(scenario), document: near };
    expect(checkBudgets(scenario, base)).toEqual([]);
    expect(checkBudgets(scenario, { ...base, checkpoint: grow(undefined, LIMITS.documentBytes + 1024) })).toContain('checkpoint_too_large');
    const attempt = { taskId: 'record-purpose', attempt: 1, at: T_LEARNER, scenarioVersion: 1, curriculumVersion: 1, graderVersion: 1, revision: 1, coveredDigest: 'a'.repeat(64), epoch: 0, evidenceGen: 0, outcome: 'not_met' as const, criteria: [], failedAnchors: [], questions: [], selectedChoices: {}, assisted: false, hintsUsed: 0, restored: false };
    const heavy = { currentTaskId: 'record-purpose', tasks: Object.fromEntries(Array.from({ length: 120 }, (_, i) => [`t${i}`, { answers: { choices: {}, reflection: ''.repeat(LIMITS.reflectionChars) }, hintsUsed: 0, assisted: false, attempts: [attempt], totalAttempts: 1 }])) };
    expect(checkBudgets(scenario, { ...base, progress: heavy })).toContain('progress_too_large'); // not reachable through this scenario's schema; proves the check itself fires
    // Whole-file check: many short records maximize nested indentation. Grow to the last document both budgets accept, then add progress until the first failure: it is the whole file alone.
    const d = deps(); let lines = scenario.startDocument;
    for (;;) { const next = edit(lines, { op: 'add_record', type: 'follow_up', record: { text: 'f', ownerRole: 'o', condition: 'c', state: 'open' } }, d); if (checkBudgets(scenario, { ...initialState(scenario), document: next, checkpoint: next }).length) break; lines = next; }
    let firstFailure: string[] = [];
    for (let n = 0; n < 200 && !firstFailure.length; n++) {
      const progress = { currentTaskId: 'record-purpose', tasks: Object.fromEntries(Array.from({ length: n }, (_, i) => [`t${i}`, { answers: { choices: {}, reflection: 'x'.repeat(LIMITS.reflectionChars) }, hintsUsed: 0, assisted: false, attempts: [], totalAttempts: 0 }])) };
      firstFailure = checkBudgets(scenario, { ...initialState(scenario), document: lines, checkpoint: lines, progress });
    }
    expect(firstFailure).toEqual(['file_too_large']); // each part fits alone; the nested whole file does not
  });
  it('counters never overflow: a would-overflow change fails with a budget code and saving stays possible', () => {
    expect(bump(LIMITS.counter - 1)).toBe(LIMITS.counter); expect(bump(LIMITS.counter)).toBeUndefined(); expect(bump(Number.MAX_SAFE_INTEGER + 1)).toBeUndefined();
    const state = { ...initialState(scenario), epoch: LIMITS.counter }; const before = frozenCopy(state);
    const changed = edit(state.document, { op: 'set_context', patch: { purpose: 'x' } }, deps());
    for (const result of [proposeDocument(scenario, state, changed), proposeAnswers(scenario, state, 'record-purpose', correctAnswers(scenario, 'record-purpose')), proposeHint(scenario, state, 'record-purpose'), proposeReveal(scenario, state, 'record-purpose'), proposeSelectTask(scenario, state, 'resolve-ownership'), proposeResetTask(scenario, state), proposeResetCourse(scenario, state)]) expect(result).toMatchObject({ ok: false, code: 'counter_overflow' });
    expect(frozenCopy(state)).toBe(before);
    const saved = serializePracticeState(scenario, state, new Date(T_LEARNER).toISOString());
    expect(parsePracticeFile(saved, repository)).toMatchObject({ ok: true });
  });
  it('answers change the epoch only when their content changes', () => {
    const state = initialState(scenario);
    const first = proposeAnswers(scenario, state, 'record-purpose', correctAnswers(scenario, 'record-purpose'));
    expect(first).toMatchObject({ ok: true, changed: true }); if (!first.ok) return;
    expect(first.state.epoch).toBe(1);
    const same = proposeAnswers(scenario, first.state, 'record-purpose', { ...correctAnswers(scenario, 'record-purpose') });
    expect(same).toMatchObject({ ok: true, changed: false }); if (same.ok) expect(same.state).toBe(first.state);
    expect(proposeAnswers(scenario, state, 'no-such-task', { choices: {} })).toEqual({ ok: false, code: 'unknown_task' });
  });
  it('attempts trim oldest-first beyond five per task with bounded totals; a batch is atomic', async () => {
    let state = initialState(scenario); const one = await attemptFor(state, 'record-purpose');
    for (let i = 0; i < 7; i++) { const r = proposeAttempts(scenario, state, [one]); if (!r.ok) throw new Error(r.code); state = r.state; }
    const t = taskProgress(state, 'record-purpose');
    expect(t.totalAttempts).toBe(7); expect(t.attempts.map(a => a.attempt)).toEqual([3, 4, 5, 6, 7]);
    const overflow = { ...state, progress: { ...state.progress, tasks: { ...state.progress.tasks, 'resolve-ownership': { ...taskProgress(state, 'resolve-ownership'), totalAttempts: LIMITS.counter } } } };
    const before = frozenCopy(overflow);
    expect(proposeAttempts(scenario, overflow, [one, await attemptFor(state, 'resolve-ownership')])).toEqual({ ok: false, code: 'counter_overflow' });
    expect(frozenCopy(overflow)).toBe(before); // the record-purpose attempt in the same batch was not applied either
  });
  it('hints are capped, reveal marks assisted once, navigation replaces the single checkpoint only for a different task', () => {
    let state = initialState(scenario); const task = scenario.tasks[0];
    for (let i = 0; i < task.hints.length; i++) { const r = proposeHint(scenario, state, task.id); if (!r.ok) throw new Error(r.code); expect(r.hint).toBe(task.hints[i]); state = r.state; }
    const capped = proposeHint(scenario, state, task.id); expect(capped).toMatchObject({ ok: true }); if (capped.ok) { expect(capped.state).toBe(state); expect(capped.hint).toBeUndefined(); }
    const revealed = proposeReveal(scenario, state, task.id); if (!revealed.ok) throw new Error(revealed.code); state = revealed.state;
    expect(taskProgress(state, task.id)).toMatchObject({ hintsUsed: 3, assisted: true });
    const edited = proposeDocument(scenario, state, edit(state.document, { op: 'set_context', patch: { purpose: 'p' } }, deps())); if (!edited.ok) throw new Error(edited.code); state = edited.state;
    const same = proposeSelectTask(scenario, state, task.id); expect(same).toMatchObject({ ok: true, changed: false });
    const moved = proposeSelectTask(scenario, state, 'resolve-ownership'); if (!moved.ok) throw new Error(moved.code);
    expect(moved.state.checkpoint).toBe(state.document); expect(moved.state.progress.currentTaskId).toBe('resolve-ownership');
    expect(taskProgress(moved.state, task.id)).toMatchObject({ hintsUsed: 3, assisted: true }); // navigation never resets assistance
  });
  it('task reset restores and revalidates the checkpoint, clears only that task answers, keeps hints/assistance/history and advances the epoch', async () => {
    let state = initialState(scenario);
    const selected = proposeSelectTask(scenario, state, 'resolve-ownership'); if (!selected.ok) throw new Error(selected.code); state = selected.state;
    const answered = proposeAnswers(scenario, state, 'resolve-ownership', correctAnswers(scenario, 'resolve-ownership')); if (!answered.ok) throw new Error(answered.code); state = answered.state;
    const other = proposeAnswers(scenario, state, 'record-purpose', correctAnswers(scenario, 'record-purpose')); if (!other.ok) throw new Error(other.code); state = other.state;
    const hinted = proposeHint(scenario, state, 'resolve-ownership'); if (!hinted.ok) throw new Error(hinted.code); state = hinted.state;
    const withAttempt = proposeAttempts(scenario, state, [await attemptFor(state, 'resolve-ownership')]); if (!withAttempt.ok) throw new Error(withAttempt.code); state = withAttempt.state;
    const solved = proposeDocument(scenario, state, solveThrough(scenario, 'resolve-ownership').document); if (!solved.ok) throw new Error(solved.code); state = solved.state;
    const reset = proposeResetTask(scenario, state); if (!reset.ok) throw new Error(reset.code);
    expect(reset.state.document).toBe(state.checkpoint); expect(reset.state.epoch).toBe(state.epoch + 1);
    expect(taskProgress(reset.state, 'resolve-ownership')).toMatchObject({ answers: { choices: {} }, hintsUsed: 1, totalAttempts: 1 });
    expect(taskProgress(reset.state, 'record-purpose').answers).toEqual(correctAnswers(scenario, 'record-purpose'));
    const badCheckpoint = structuredClone(state.checkpoint); badCheckpoint.discovery.questions[0].text = 'tampered';
    expect(proposeResetTask(scenario, { ...state, checkpoint: badCheckpoint })).toEqual({ ok: false, code: 'invariant_violation' });
    const course = proposeResetCourse(scenario, state); if (!course.ok) throw new Error(course.code);
    expect(course.state).toEqual({ ...initialState(scenario), epoch: state.epoch + 1 });
  });
});

describe('current, stale and restored attempt classification', () => {
  it('reset at the same revision cannot revive a previously passed attempt', async () => {
    const solved = solveThrough(scenario, 'record-purpose');
    // The check API saves submitted answers before grading them.
    const answered = proposeAnswers(scenario, { ...initialState(scenario), document: solved.document, checkpoint: solved.document }, 'record-purpose', correctAnswers(scenario, 'record-purpose'));
    if (!answered.ok) throw new Error(answered.code);
    const state = answered.state;
    const attempt = await attemptFor(state, 'record-purpose');
    const recorded = proposeAttempts(scenario, state, [attempt]); if (!recorded.ok) throw new Error(recorded.code);
    expect(classifyAttempt(attempt, { state: recorded.state, evidenceGen: 0 })).toBe('passed');
    const reset = proposeResetTask(scenario, recorded.state); if (!reset.ok) throw new Error(reset.code);
    expect(reset.state.document.revision.number).toBe(attempt.revision);
    expect(classifyAttempt(taskProgress(reset.state, 'record-purpose').attempts[0], { state: reset.state, evidenceGen: 0 })).toBe('stale');
  });
  it('passes are current at the exact revision, digest, evidence generation and choices, and never when restored', async () => {
    const solved = solveThrough(scenario, 'record-purpose');
    const answered = proposeAnswers(scenario, { ...initialState(scenario), document: solved.document, epoch: 3 }, 'record-purpose', correctAnswers(scenario, 'record-purpose'));
    if (!answered.ok) throw new Error(answered.code);
    const state = answered.state;
    const attempt = await attemptFor(state, 'record-purpose', 2); expect(attempt.outcome).toBe('passed');
    const session = { state, evidenceGen: 2 };
    expect(classifyAttempt(attempt, session)).toBe('passed');
    expect(classifyAttempt(undefined, session)).toBe('none');
    expect(classifyAttempt({ ...attempt, restored: true }, session)).toBe('stale');
    // The Blueprint Practice check freshness spec keeps epoch-only changes current.
    expect(classifyAttempt(attempt, { state: { ...state, epoch: 5 }, evidenceGen: 2 })).toBe('passed');
    expect(classifyAttempt(attempt, { state, evidenceGen: 3 })).toBe('stale');
    const edited = edit(state.document, { op: 'set_context', patch: { currentProcess: 'changed' } }, deps());
    expect(classifyAttempt(attempt, { state: { ...state, document: edited }, evidenceGen: 2 })).toBe('stale');
    const sameRevisionOtherContent = structuredClone(state.document); sameRevisionOtherContent.context.purpose = 'different purpose';
    expect(sameRevisionOtherContent.revision.number).toBe(attempt.revision); expect(coveredDigest(sameRevisionOtherContent)).not.toBe(attempt.coveredDigest);
    expect(classifyAttempt(attempt, { state: { ...state, document: sameRevisionOtherContent }, evidenceGen: 2 })).toBe('stale');
    const notMet = await attemptFor({ ...state, document: scenario.startDocument }, 'record-purpose', 2);
    expect(classifyAttempt(notMet, { state: { ...state, document: scenario.startDocument }, evidenceGen: 2 })).toBe('not_met');
  });
});
