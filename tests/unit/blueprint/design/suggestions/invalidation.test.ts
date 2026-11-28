import type { SuggestionState, SuggestionAttempt, HostFence, SuggestionHostState, SuggestionTransition, SuggestionInvalidation } from '../../../../../src/blueprint/design/suggestions/types';
import type { DeepReadonly } from '../../../../../src/blueprint/discovery/limits';
import { createDesignSuggestionAdapter } from '../../../../../src/blueprint/design/suggestions/adapter';
import { installNetworkGuard } from '../networkGuard';
import { fixture, success, body, direct, drain } from './fixtures';

const prepare = (f: ReturnType<typeof fixture>, state = f.host.state.suggestionState) => f.session.prepareInvalidation(state);
function install(f: ReturnType<typeof fixture>, next: SuggestionInvalidation) {
  f.host.replaceDocument(structuredClone(f.host.state.document));
  f.host.change({ suggestionState: next.state });
  next.afterInstall();
}
function controlled() {
  const calls: { signal: AbortSignal; finish(value: SuggestionAttempt): void }[] = [];
  const descriptor = createDesignSuggestionAdapter({ mode: 'replay', clock: { now: () => 0, schedule: () => () => undefined }, script: { format: 'blueprint-design-replay', schemaVersion: 1, scriptId: 'invalidation', provenance: 'scripted_mock', entries: [] } }).descriptor;
  return { calls, adapter: { descriptor, suggest: (_request: unknown, _digest: string, _number: number, signal: AbortSignal) => new Promise<SuggestionAttempt>(finish => calls.push({ signal, finish })) } };
}
let restore: () => void;
beforeEach(() => { restore = installNetworkGuard(); });
afterEach(() => restore());

it('accepts an initially unowned empty token and rejects unknown or another coordinator state', async () => {
  const f = fixture(), other = fixture();
  const first = prepare(f); expect(first.state).not.toBe(f.host.state.suggestionState);
  install(f, first); expect(await f.preview()).toMatchObject({ ok: true });
  await other.preview();
  expect(() => prepare(f, other.host.state.suggestionState)).toThrow();
  expect(() => prepare(f, {} as SuggestionState)).toThrow();
});
it('preparation alone leaves an existing receipt usable when replacement never installs', async () => {
  const f = fixture(), selection = await f.selection(); const before = f.host.state;
  prepare(f);
  expect(f.host.state).toBe(before);
  expect(await f.session.acceptDesignSuggestions({ ...f.expected(), attemptId: selection.attemptId, selectionPreviewId: selection.selectionPreviewId, selectionDigest: selection.selectionDigest, reviewerRole: 'Reviewer' }, f.fence)).toMatchObject({ ok: true, result: { state: 'accepted' } });
});
it('a failed queued installation leaves running work able to settle and issue a usable receipt', async () => {
  const c = controlled(), f = fixture({ adapter: c.adapter }); const started = await f.start();
  const before = f.host.state, invalidation = prepare(f);
  f.host.failInstall = true;
  try {
    await expect(f.host.transact(f.fence, current => ({ next: { ...current, suggestionState: invalidation.state }, value: undefined }))).rejects.toThrow('synthetic install failure');
  } finally { f.host.failInstall = false; }
  expect(f.host.state).toBe(before); expect(c.calls[0].signal.aborted).toBe(false);
  c.calls[0].finish({ kind: 'ok', body: body([direct()]) }); await drain();
  const selected = success(await f.session.previewSelection({ kind: 'selection', attemptId: started.attemptId, suggestionIds: ['g01'], ...f.expected() }, f.fence));
  expect(await f.session.acceptDesignSuggestions({ attemptId: started.attemptId, selectionPreviewId: selected.selectionPreviewId, selectionDigest: selected.selectionDigest, reviewerRole: 'Reviewer', ...f.expected() }, f.fence)).toMatchObject({ ok: true, result: { state: 'accepted' } });
});
it('throwing timer cleanup cannot prevent abort or cancel later work', async () => {
  const c = controlled(), f = fixture({ adapter: c.adapter }); const schedule = f.clock.schedule;
  let cancelled = 0;
  f.clock.schedule = (ms, run) => { const cancel = schedule(ms, run); return () => { cancelled++; cancel(); throw Error('synthetic cleanup failure'); }; };
  await f.start(); const invalidation = prepare(f);
  expect(() => install(f, invalidation)).not.toThrow();
  expect(cancelled).toBe(1); expect(c.calls[0].signal.aborted).toBe(true);
  await f.start(); invalidation.afterInstall();
  expect(cancelled).toBe(1); expect(c.calls[1].signal.aborted).toBe(false);
  f.session.destroy();
});
it('preparation never aborts; installed state is visible to abort listeners and cleanup is idempotent', async () => {
  const c = controlled(), f = fixture({ adapter: c.adapter }); const first = await f.start();
  const invalidation = prepare(f), stalePreparation = prepare(f); const seen: SuggestionState[] = [];
  c.calls[0].signal.addEventListener('abort', () => seen.push(f.host.state.suggestionState));
  expect(c.calls[0].signal.aborted).toBe(false);
  install(f, invalidation);
  expect(seen).toEqual([invalidation.state]);
  expect(c.calls[0].signal.aborted).toBe(true);
  expect(await f.session.status(first.attemptId, f.fence)).toMatchObject({ result: { state: 'stale' } });
  const second = await f.start(); expect(c.calls).toHaveLength(2);
  invalidation.afterInstall(); stalePreparation.afterInstall(); expect(c.calls[1].signal.aborted).toBe(false);
  c.calls[0].finish({ kind: 'ok', body: body([direct()]) }); await drain();
  f.clock.fireEvenCancelled(); await drain();
  expect(await f.session.status(second.attemptId, f.fence)).toMatchObject({ result: { state: 'running' } });
  c.calls[1].finish({ kind: 'ok', body: body([direct()]) }); await drain();
  expect(await f.session.status(second.attemptId, f.fence)).toMatchObject({ result: { state: 'ready' } });
});
it('committed replacement revokes an admitted request before its adapter starts', async () => {
  const c = controlled(), f = fixture({ adapter: c.adapter });
  const original = f.host.transact.bind(f.host); let invalidated = false;
  f.host.transact = async <T>(fence: HostFence, transition: (state: DeepReadonly<SuggestionHostState>) => SuggestionTransition<T>): Promise<T> => {
    const value = await original(fence, transition);
    if (!invalidated && value && typeof value === 'object' && 'state' in value && value.state === 'running') {
      invalidated = true; install(f, prepare(f));
    }
    return value;
  };
  const started = await f.start();
  expect(invalidated).toBe(true); expect(c.calls).toHaveLength(0);
  expect(await f.session.status(started.attemptId, f.fence)).toMatchObject({ result: { state: 'stale' } });
  await f.start(); expect(c.calls).toHaveLength(1);
});
it('retains the ten-attempt quota and current attempt identity across repeated replacements', async () => {
  const c = controlled(), f = fixture({ adapter: c.adapter }); let last = '';
  for (let i = 0; i < 10; i++) { const a = await f.start(); last = a.attemptId; install(f, prepare(f)); }
  expect(c.calls).toHaveLength(10);
  expect(await f.session.status(undefined, f.fence)).toMatchObject({ attemptId: last, result: { state: 'stale' } });
  const p = success(await f.preview());
  expect(await f.session.request({ ...f.expected(), requestPreviewId: p.requestPreviewId, requestDigest: p.requestDigest }, f.fence)).toEqual({ ok: false, error: 'attempt_quota' });
});
it('drops ready candidates and selection receipt while retaining terminal status and accepted recovery', async () => {
  const f = fixture(), selected = await f.selection(); install(f, prepare(f));
  const stale = success(await f.session.status(selected.attemptId, f.fence));
  expect(stale.result).toEqual({ state: 'stale', reason: 'binding_changed' });
  expect(await f.session.acceptDesignSuggestions({ ...f.expected(), attemptId: selected.attemptId, selectionPreviewId: selected.selectionPreviewId, selectionDigest: selected.selectionDigest, reviewerRole: 'Reviewer' }, f.fence)).toEqual({ ok: false, error: 'preview_missing' });
  const acceptedFixture = fixture(), receipt = await acceptedFixture.selection();
  const command = { ...acceptedFixture.expected(), attemptId: receipt.attemptId, selectionPreviewId: receipt.selectionPreviewId, selectionDigest: receipt.selectionDigest, reviewerRole: 'Reviewer' };
  const accepted = success(await acceptedFixture.session.acceptDesignSuggestions(command, acceptedFixture.fence));
  const original = fixture().host.state.document;
  const invalidation = prepare(acceptedFixture); acceptedFixture.host.replaceDocument(original); acceptedFixture.host.change({ suggestionState: invalidation.state }); invalidation.afterInstall();
  expect(await acceptedFixture.session.status(undefined, acceptedFixture.fence)).toMatchObject({ context: { revision: original.revision.number }, attemptId: receipt.attemptId, result: accepted.result });
  expect(await acceptedFixture.session.acceptDesignSuggestions(command, acceptedFixture.fence)).toEqual({ ok: false, error: 'already_accepted' });
});
