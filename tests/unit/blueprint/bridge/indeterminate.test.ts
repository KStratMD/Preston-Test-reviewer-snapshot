import { verifyRunChain } from '../../../../src/blueprint/bridge';
import * as transport from '../../../../src/blueprint/bridge/transport';
import { setup, bound, reviewed, currentRequest, grant, deferred, reviewer, allow } from './o2Fixture';
import { deps } from './deps';
import { prepareInput, actor } from './readyEngagement';

const target = (f: Awaited<ReturnType<typeof reviewed>>, key: string, attemptDigest: string) => ({ runId: f.request.runId, expectedHead: f.owner.current(f.request.runId)!.headDigest, actor: reviewer, operationKey: key, attemptDigest });
function pendingOperation(result: Awaited<ReturnType<Awaited<ReturnType<typeof reviewed>>['owner']['stage']>>) {
 if (!('operation' in result) || !result.operation) throw Error('missing operation'); return result.operation;
}
it.each(['pending-fallback','unknown-reconciliation','no-effect-reconciliation'] as const)('I-1 original stage replay from %s precedes stale head, drift, stop and a different grant', async state => {
 let engaged = false; const stop = jest.fn(() => ({ engaged })); const authority = { validate: jest.fn(allow.validate) };
 const f = await reviewed({ authority, killSwitch: { state: stop } });
 const read = jest.spyOn(transport,'resolveBinding'); const dispatch = jest.spyOn(transport,'stageInactive').mockResolvedValue({ ok: false }); const inspect = jest.spyOn(transport,'inspect');
 const first = await f.owner.stage(f.request); expect(first).toMatchObject({ status: 'indeterminate', failure: 'reported_failure', current: { state: 'indeterminate' } });
 const original = pendingOperation(first); let stored = first;
 if (state !== 'pending-fallback') {
  if (state === 'unknown-reconciliation') inspect.mockResolvedValue({ status: 'unknown' });
  stored = await f.owner.reconcile(target(f,original.operationKey,original.attempt.digest));
  expect(stored).toMatchObject(state === 'unknown-reconciliation'
   ? { status: 'indeterminate', failure: 'inspection_unknown', record: { kind: 'reconciled', inspection: 'unknown' } }
   : { status: 'advanced', record: { kind: 'reconciled', inspection: 'no_effect' } });
 }
 const before = f.owner.current(f.request.runId)!; const operation = f.owner.lookupOperation(f.request.runId,original.operationKey)!;
 expect(before.headDigest).not.toBe(f.request.expectedHead);
 expect(before.state).toBe(state === 'no-effect-reconciliation' ? 'reviewed' : 'indeterminate');
 expect(operation.attempt).toEqual(original.attempt); expect(operation.operationKey).toBe(original.operationKey);
 const counts = { authority: authority.validate.mock.calls.length, read: read.mock.calls.length, dispatch: dispatch.mock.calls.length, inspect: inspect.mock.calls.length, stop: stop.mock.calls.length };
 const document = structuredClone(f.request.document); document.context.title = 'Different synthetic revision at replay'; engaged = true;
 const replay = await f.owner.stage({ ...f.request, document, grant: grant('different-replay-grant') });
 if (!('record' in stored)) throw Error('missing stored operation record');
 expect(replay).toEqual({ status: state === 'no-effect-reconciliation' ? 'idempotent' : 'indeterminate', record: stored.record, operation, current: before,
  ...(state === 'no-effect-reconciliation' ? {} : { failure: state === 'pending-fallback' ? 'reported_failure' : 'inspection_unknown' }),
 });
 expect(authority.validate).toHaveBeenCalledTimes(counts.authority); expect(read).toHaveBeenCalledTimes(counts.read); expect(dispatch).toHaveBeenCalledTimes(counts.dispatch); expect(inspect).toHaveBeenCalledTimes(counts.inspect); expect(stop).toHaveBeenCalledTimes(counts.stop);
 expect(f.owner.current(f.request.runId)).toEqual(before); expect(f.owner.lookupOperation(f.request.runId,original.operationKey)).toEqual(operation);
});
it.each(['mutate-throw','reported-failure','malformed','wrong-resource','seal-unavailable'] as const)('recovers %s through revoked outcome then matching post-fence reconciliation', async mode => {
 const base = deps(); let sealFails = false;
 const f = await reviewed({ authoring: { newId: base.newId, now: () => sealFails ? 'bad' : base.now() } });
 const mutation = jest.spyOn(transport,'stageInactive').mockImplementation(async effect => {
  if (mode === 'reported-failure') return { ok: false };
  const result = effect();
  if (mode === 'mutate-throw') throw Error('ADAPTER-PAYLOAD-CANARY');
  if (mode === 'malformed') return { ok: true, extra: 'ADAPTER-PAYLOAD-CANARY' };
  if (mode === 'wrong-resource') return { ok: true, resource: { identity: 'wrong', version: '9' }, active: false };
  if (mode === 'seal-unavailable') sealFails = true;
  return result;
 });
 const result = await f.owner.stage(f.request); expect(result.status).toBe('indeterminate'); if (result.status !== 'indeterminate') throw Error('expected indeterminate'); const operation = pendingOperation(result);
 expect(f.owner.current(f.request.runId)?.records.filter(r => r.kind === 'attempt')).toHaveLength(1);
 expect(f.owner.current(f.request.runId)?.records.some(r => r.kind === 'staged')).toBe(false);
 if (mode === 'seal-unavailable') { expect(result).toMatchObject({ failure: 'result_unavailable', current: { state: 'staging_pending' } }); expect(result.current.records).toHaveLength(4); }
 sealFails = false;
 const recovered = await f.owner.reconcile(target(f,operation.operationKey,operation.attempt.digest));
 expect(recovered).toMatchObject({ status: 'advanced', record: { kind: 'reconciled', inspection: mode === 'reported-failure' ? 'no_effect' : 'effect' }, current: { state: mode === 'reported-failure' ? 'reviewed' : 'staged' } });
 const run = f.owner.current(f.request.runId)!;
 const revoked = run.records.find(r => r.kind === 'attempt_outcome' && r.dispatchStatus === 'revoked'); const last = run.records[run.records.length - 1];
 expect(last).toMatchObject({ kind: 'reconciled', attemptDigest: operation.attempt.digest, outcomeDigest: revoked?.digest, fenceRef: operation.fenceRef });
 expect(revoked).toMatchObject({ kind: 'attempt_outcome', class: 'unknown', attemptDigest: operation.attempt.digest, resultingState: 'indeterminate' });
 expect(verifyRunChain(run.records)).toMatchObject({ ok: true }); expect(JSON.stringify(run)).not.toContain('ADAPTER-PAYLOAD-CANARY');
 expect(mutation).toHaveBeenCalledTimes(1);
 const before = f.owner.current(f.request.runId);
 expect(await f.owner.reconcile(target(f,operation.operationKey,operation.attempt.digest))).toMatchObject({ status: 'idempotent', record: last }); expect(f.owner.current(f.request.runId)).toEqual(before);
});
it.each(['unknown','throw','malformed'] as const)('keeps %s inspection unresolved and repeats inspection without releasing a successor', async mode => {
 const f = await reviewed(); jest.spyOn(transport,'stageInactive').mockResolvedValue({ ok: false });
 const staged = await f.owner.stage(f.request); const op = pendingOperation(staged);
 const inspect = jest.spyOn(transport,'inspect');
 if (mode === 'throw') inspect.mockRejectedValue(Error('INSPECTION-CANARY')); else inspect.mockResolvedValue(mode === 'unknown' ? { status: 'unknown' } : { status: 'no_effect', payload: 'INSPECTION-CANARY' });
 const first = await f.owner.reconcile(target(f,op.operationKey,op.attempt.digest)); expect(first).toMatchObject({ status: 'indeterminate', current: { state: 'indeterminate' } });
 const next = { ...f.request, generation: 1, grant: grant('next') };
 expect(await f.owner.stage(currentRequest(f,next))).toMatchObject({ code: 'invalid_transition' });
 const second = await f.owner.reconcile(target(f,op.operationKey,op.attempt.digest)); expect(second.status).toBe('indeterminate');
 const run = f.owner.current(f.request.runId)!; expect(run.records.filter(r => r.kind === 'attempt_outcome' && r.dispatchStatus === 'revoked')).toHaveLength(1);
 expect(run.records.filter(r => r.kind === 'attempt')).toHaveLength(1); expect(verifyRunChain(run.records)).toMatchObject({ ok: true });
 inspect.mockRestore();
 expect(await f.owner.reconcile(target(f,op.operationKey,op.attempt.digest))).toMatchObject({ status: 'advanced', record: { inspection: 'no_effect' }, current: { state: 'reviewed' } });
});
it('consumed grant is never refunded, exact successor needs fresh authority and old generation still replays after terminal withdrawal', async () => {
 const f = await reviewed(); const seam = jest.spyOn(transport,'stageInactive').mockResolvedValue({ ok: false });
 const failed = await f.owner.stage(f.request); const op = pendingOperation(failed);
 const recovery = await f.owner.reconcile(target(f,op.operationKey,op.attempt.digest)); if (recovery.status !== 'advanced') throw Error('recover');
 expect(await f.owner.stage(currentRequest(f,{ ...f.request, generation: 1 }))).toMatchObject({ code: 'authority_consumed' });
 expect(await f.owner.stage(currentRequest(f,{ ...f.request, generation: 2, grant: grant('skip') }))).toMatchObject({ code: 'stage_conflict' });
 const withheld = await f.owner.stage(currentRequest(f,{ ...f.request, generation: 1, grant: grant('fresh') })); const nextOp = pendingOperation(withheld);
 expect(nextOp.generation).toBe(1); expect(nextOp.operationKey).not.toBe(op.operationKey);
 await f.owner.reconcile(target(f,nextOp.operationKey,nextOp.attempt.digest));
 const current = f.owner.current(f.request.runId)!;
 await f.owner.withdraw({ runId: f.request.runId, expectedHead: current.headDigest, actor, reason: 'Finished synthetic test' });
 const before = f.owner.current(f.request.runId);
 const replay = await f.owner.stage(f.request); expect(replay).toMatchObject({ status: 'idempotent', record: recovery.record, current: { state: 'withdrawn' } }); expect(f.owner.current(f.request.runId)).toEqual(before);
 expect(await f.owner.reconcile(target(f,op.operationKey,op.attempt.digest))).toMatchObject({ status: 'idempotent', record: recovery.record, current: { state: 'withdrawn' } });
 expect(seam).toHaveBeenCalledTimes(2); expect(verifyRunChain(f.owner.current(f.request.runId)!.records)).toMatchObject({ ok: true });
});
it('wrong reconciliation operation or attempt refuses canonically and never inspects or releases the lease', async () => {
 const f = await reviewed(); jest.spyOn(transport,'stageInactive').mockResolvedValue({ ok: false }); const result = await f.owner.stage(f.request); const op = pendingOperation(result); const inspect = jest.spyOn(transport,'inspect');
 for (const patch of [{ operationKey: 'a'.repeat(64) }, { attemptDigest: 'b'.repeat(64) }]) expect(await f.owner.reconcile({ ...target(f,op.operationKey,op.attempt.digest), ...patch })).toMatchObject({ code: 'invalid_transition' });
 expect(inspect).not.toHaveBeenCalled(); expect(f.owner.lookupOperation(f.request.runId,op.operationKey)).toMatchObject({ dispatchStatus: 'pending' });
});
it('revoke defeats an old deferred effect before inspection and only then permits one concurrent successor', async () => {
 const f = await reviewed({ authority: { validate: async (...args) => { await Promise.resolve(); return allow.validate(...args); } } }); const started = deferred<void>(); const result = deferred<unknown>(); let oldEffect!: () => unknown;
 const dispatch = jest.spyOn(transport,'stageInactive').mockImplementation(async effect => { oldEffect = effect; started.resolve(); return result.promise; });
 const pending = f.owner.stage(f.request); await started.promise;
 const attempt = f.owner.current(f.request.runId)!.records.find(r => r.kind === 'attempt'); if (attempt?.kind !== 'attempt') throw Error('attempt');
 const inspecting = deferred<void>(); const inspection = deferred<unknown>(); let read!: () => unknown;
 const inspect = jest.spyOn(transport,'inspect').mockImplementation(async value => { read = value; inspecting.resolve(); return inspection.promise; });
 const reconcile = f.owner.reconcile(target(f,attempt.operationKey,attempt.digest)); await inspecting.promise;
 expect(() => oldEffect()).toThrow('dispatch_not_admitted');
 expect(await f.owner.stage(currentRequest(f,{ ...f.request, generation: 1, grant: grant('unused') }))).toMatchObject({ code: 'invalid_transition' });
 // The refused new-generation command advanced the head during inspection: explicit resubmission is required.
 inspection.resolve(read()); expect(await reconcile).toMatchObject({ status: 'indeterminate' }); inspect.mockRestore();
 expect(await f.owner.reconcile(target(f,attempt.operationKey,attempt.digest))).toMatchObject({ status: 'advanced', record: { inspection: 'no_effect' }, current: { state: 'reviewed' } });
 result.resolve({ ok: true, resource: f.request.resource, active: false }); await pending; dispatch.mockRestore();
 const next = currentRequest(f,{ ...f.request, generation: 1, grant: grant('fresh-1') });
 const pair = await Promise.all([f.owner.stage(next),f.owner.stage({ ...next, grant: grant('fresh-2') })]);
 expect(pair.filter(r => r.status === 'advanced')).toHaveLength(1); expect(pair.filter(r => r.status === 'pending' || r.status === 'idempotent')).toHaveLength(1);
 expect(f.owner.current(f.request.runId)?.records.filter(r => r.kind === 'staged')).toHaveLength(1); expect(() => oldEffect()).toThrow('dispatch_not_admitted');
 expect(verifyRunChain(f.owner.current(f.request.runId)!.records)).toMatchObject({ ok: true });
});
it('an effect winning before revocation reconciles staged and rejects a successor or late finalization', async () => {
 const f = await reviewed({ authority: { validate: async (...args) => { await Promise.resolve(); return allow.validate(...args); } } }); const reached = deferred<void>(); const reply = deferred<unknown>(); let applied: unknown; let effects = 0;
 const seam = jest.spyOn(transport,'stageInactive').mockImplementation(async effect => { applied = effect(); effects++; reached.resolve(); return reply.promise; });
 const pending = f.owner.stage(f.request); await reached.promise;
 const attempt = f.owner.current(f.request.runId)!.records.find(r => r.kind === 'attempt'); if (attempt?.kind !== 'attempt') throw Error('attempt');
 const recovered = await f.owner.reconcile(target(f,attempt.operationKey,attempt.digest)); expect(recovered).toMatchObject({ status: 'advanced', record: { inspection: 'effect' }, current: { state: 'staged' } });
 expect(await f.owner.stage(currentRequest(f,{ ...f.request, generation: 1, grant: grant('fresh') }))).toMatchObject({ code: 'stage_conflict' }); const before = f.owner.current(f.request.runId);
 reply.resolve(applied); await pending; expect(f.owner.current(f.request.runId)).toEqual(before); expect(effects).toBe(1); expect(seam).toHaveBeenCalledTimes(1);
});
it.each([false,true])('revokes before outcome authoring callback and preserves fence when sealing fails=%s', async sealFailure => {
 const base = deps(); let armed = false; let tried = 0; let oldEffect!: () => unknown;
 const f = await reviewed({ authoring: { newId: p => { if (armed) { armed = false; tried++; expect(() => oldEffect()).toThrow('dispatch_not_admitted'); if (sealFailure) throw Error('SEAL-CANARY'); } return base.newId(p); }, now: base.now } });
 const reached = deferred<void>(); const reply = deferred<unknown>(); jest.spyOn(transport,'stageInactive').mockImplementation(async effect => { oldEffect = effect; reached.resolve(); return reply.promise; });
 const pending = f.owner.stage(f.request); await reached.promise; const attempt = f.owner.current(f.request.runId)!.records.find(r => r.kind === 'attempt'); if (attempt?.kind !== 'attempt') throw Error('attempt');
 const inspection = jest.spyOn(transport,'inspect'); armed = true;
 const result = await f.owner.reconcile(target(f,attempt.operationKey,attempt.digest)); expect(tried).toBe(1); expect(() => oldEffect()).toThrow('dispatch_not_admitted');
 if (sealFailure) {
  expect(result).toMatchObject({ status: 'indeterminate', current: { state: 'staging_pending' } }); expect(inspection).not.toHaveBeenCalled();
  expect(f.owner.lookupOperation(f.request.runId,attempt.operationKey)).toMatchObject({ dispatchStatus: 'revoked' });
  expect(await f.owner.stage(currentRequest(f,{ ...f.request, generation: 1, grant: grant('unused') }))).toMatchObject({ code: 'stage_conflict' });
  expect(await f.owner.reconcile(target(f,attempt.operationKey,attempt.digest))).toMatchObject({ status: 'advanced', record: { inspection: 'no_effect' } });
 } else expect(result).toMatchObject({ status: 'advanced', record: { inspection: 'no_effect' } });
 reply.resolve({ ok: false }); await pending; expect(verifyRunChain(f.owner.current(f.request.runId)!.records)).toMatchObject({ ok: true });
});
it('head change after effect leaves indeterminate journal and reconciliation resolves without rewriting the intervening head', async () => {
 const f = await reviewed(); const reached = deferred<void>(); const response = deferred<unknown>(); let actual: unknown;
 jest.spyOn(transport,'stageInactive').mockImplementation(async effect => { actual = effect(); reached.resolve(); return response.promise; });
 const pending = f.owner.stage(f.request); await reached.promise;
 const before = f.owner.current(f.request.runId)!;
 const refused = await f.owner.bind({ runId: f.request.runId, expectedHead: before.headDigest, actor, document: f.fixture.document }); expect(refused).toMatchObject({ code: 'invalid_transition' });
 const advancedHead = f.owner.current(f.request.runId)!.headDigest; response.resolve(actual);
 const result = await pending; expect(result).toMatchObject({ status: 'indeterminate', failure: 'head_changed' }); expect(f.owner.current(f.request.runId)?.headDigest).toBe(advancedHead);
 const op = pendingOperation(result); expect(await f.owner.reconcile(target(f,op.operationKey,op.attempt.digest))).toMatchObject({ status: 'advanced', current: { state: 'staged' } });
 expect(verifyRunChain(f.owner.current(f.request.runId)!.records)).toMatchObject({ ok: true });
});
it('precommit abort preserves a different run admitted reentrantly during authoring', async () => {
 const base = deps(); let armed = false; let another: string | undefined; let action = () => {};
 const f = await reviewed({ authoring: { newId: p => { if (armed) { armed = false; action(); throw Error('ABORT-CANARY'); } return base.newId(p); }, now: base.now } });
 action = () => { const result = f.owner.prepare(prepareInput(f.fixture)); if (result.status !== 'advanced') throw Error('prepare'); another = result.record.runId; };
 const before = f.owner.current(f.request.runId); armed = true;
 await expect(f.owner.stage(f.request)).rejects.toMatchObject({ code: 'precommit_unavailable' }); expect(f.owner.current(f.request.runId)).toEqual(before); expect(f.owner.current(another!)?.state).toBe('prepared');
 expect(await f.owner.stage(f.request)).toMatchObject({ status: 'advanced' });
});
it('final stop reentrancy can withdraw the old head and the stage loses without a claim or effect', async () => {
 let armed = false; let stops = 0; let cleanup: Promise<unknown> | undefined; let action = () => {};
 const f = await reviewed({ killSwitch: { state: () => { if (armed && ++stops === 2) action(); return { engaged: false }; } } });
 action = () => { cleanup = f.owner.withdraw({ runId: f.request.runId, expectedHead: f.request.expectedHead, actor, reason: 'Reentrant cleanup' }); };
 armed = true; expect(await f.owner.stage(f.request)).toMatchObject({ code: 'head_conflict' }); await cleanup;
 expect(f.owner.current(f.request.runId)?.state).toBe('withdrawn'); expect(f.owner.current(f.request.runId)?.records.some(r => r.kind === 'attempt')).toBe(false);
});
it.each(['staging_pending','staged','indeterminate'] as const)('bind/review/withdraw invalid at reachable %s reject before reads', async state => {
 const f = await reviewed(); const reached = deferred<void>(); const response = deferred<unknown>();
 if (state === 'staging_pending') jest.spyOn(transport,'stageInactive').mockImplementation(async () => { reached.resolve(); return response.promise; });
 if (state === 'indeterminate') jest.spyOn(transport,'stageInactive').mockResolvedValue({ ok: false });
 const stage = f.owner.stage(f.request); if (state === 'staging_pending') await reached.promise; else await stage;
 const read = jest.spyOn(transport,'resolveBinding'); read.mockClear();
 for (const name of ['bind','review','withdraw'] as const) {
  const common = { runId: f.request.runId, expectedHead: f.owner.current(f.request.runId)!.headDigest, actor };
  expect(await f.owner[name](name === 'withdraw' ? { ...common, reason: 'cleanup' } : { ...common, document: f.fixture.document })).toMatchObject({ code: 'invalid_transition' });
 }
 expect(read).not.toHaveBeenCalled(); response.resolve({ ok: false }); await stage;
});
it('grant id aliasing a consumed digest is an ordinary consumed refusal with no candidate writes', async () => {
 const f = await reviewed(); jest.spyOn(transport,'stageInactive').mockResolvedValue({ ok: false });
 const first = await f.owner.stage(f.request); const op = pendingOperation(first); await f.owner.reconcile(target(f,op.operationKey,op.attempt.digest));
 expect(await f.owner.stage(currentRequest(f,{ ...f.request, generation: 1, grant: grant(f.request.grant.digest) }))).toMatchObject({ code: 'authority_consumed' });
 expect(f.owner.current(f.request.runId)?.records.filter(r => r.kind === 'attempt')).toHaveLength(1);
});
it('a forged no-effect inspection cannot release a published effect or successor', async () => {
 const f = await reviewed(); jest.spyOn(transport,'stageInactive').mockImplementation(async effect => { effect(); throw Error('lost response'); });
 const first = await f.owner.stage(f.request); const op = pendingOperation(first);
 const inspect = jest.spyOn(transport,'inspect').mockResolvedValue({ status: 'no_effect' });
 expect(await f.owner.reconcile(target(f,op.operationKey,op.attempt.digest))).toMatchObject({ status: 'indeterminate', record: { inspection: 'unknown' } });
 expect(await f.owner.stage(currentRequest(f,{ ...f.request, generation: 1, grant: grant('unused') }))).toMatchObject({ code: 'invalid_transition' });
 inspect.mockRestore(); expect(await f.owner.reconcile(target(f,op.operationKey,op.attempt.digest))).toMatchObject({ status: 'advanced', record: { inspection: 'effect' } });
});
it('the losing distinct grant remains usable after one winning grant is consumed and fenced no effect', async () => {
 const wait = deferred<void>(); const reached = deferred<void>(); let calls = 0;
 const f = await reviewed({ authority: { validate: async (...args) => { if (++calls === 2) reached.resolve(); await wait.promise; return allow.validate(...args); } } });
 const dispatch = jest.spyOn(transport,'stageInactive').mockResolvedValue({ ok: false });
 const one = f.owner.stage(f.request); const two = f.owner.stage({ ...f.request, grant: grant('loser-grant') }); await reached.promise; wait.resolve();
 const results = await Promise.all([one,two]); const op = pendingOperation(results[0]);
 expect(f.owner.current(f.request.runId)?.records.filter(r => r.kind === 'attempt')).toHaveLength(1);
 expect(dispatch).toHaveBeenCalledTimes(1); await f.owner.reconcile(target(f,op.operationKey,op.attempt.digest));
 const unused = op.grant.id === 'grant-1' ? grant('loser-grant') : grant(); dispatch.mockRestore();
 expect(await f.owner.stage(currentRequest(f,{ ...f.request, generation: 1, grant: op.grant }))).toMatchObject({ code: 'authority_consumed' });
 expect(await f.owner.stage(currentRequest(f,{ ...f.request, generation: 1, grant: unused }))).toMatchObject({ status: 'advanced', operation: { grant: unused, generation: 1 } });
});
it('an unrelated reviewed run still starts at generation zero after a prior no-effect release', async () => {
 const f = await reviewed(); const dispatch = jest.spyOn(transport,'stageInactive').mockResolvedValue({ ok: false }); const first = await f.owner.stage(f.request); const op = pendingOperation(first); await f.owner.reconcile(target(f,op.operationKey,op.attempt.digest)); dispatch.mockRestore();
 const p = f.owner.prepare(prepareInput(f.fixture)); if (p.status !== 'advanced') throw Error('prepare');
 const bind = await f.owner.bind({ runId: p.record.runId, expectedHead: p.current.headDigest, actor: { ...actor, ref: 'binder-new' }, document: f.fixture.document }); if (bind.status !== 'advanced') throw Error('bind');
 const review = await f.owner.review({ runId: p.record.runId, expectedHead: bind.current.headDigest, actor: reviewer, document: f.fixture.document }); if (review.status !== 'advanced') throw Error('review');
 const request = { ...f.request, runId: p.record.runId, expectedHead: review.current.headDigest, reviewedDigest: review.record.digest, generation: 0, grant: grant('other-run') };
 expect(await f.owner.stage(request)).toMatchObject({ status: 'advanced', operation: { generation: 0 } });
 expect(await f.owner.stage(currentRequest(f,{ ...f.request, generation: 1, grant: grant('blocked') }))).toMatchObject({ code: 'stage_conflict' });
});
it('failed post-inspection seal retains revocation and releases no successor until a committed no-effect record', async () => {
 const base = deps(); let armed = false; let calls = 0;
 const f = await reviewed({ authoring: { newId: p => { if (armed && ++calls === 2) throw Error('POST-INSPECTION-SEAL-CANARY'); return base.newId(p); }, now: base.now } });
 const dispatch = jest.spyOn(transport,'stageInactive').mockResolvedValue({ ok: false }); const first = await f.owner.stage(f.request); const op = pendingOperation(first);
 armed = true; expect(await f.owner.reconcile(target(f,op.operationKey,op.attempt.digest))).toMatchObject({ status: 'indeterminate', record: { kind: 'attempt_outcome', dispatchStatus: 'revoked' } }); armed = false;
 expect(f.owner.current(f.request.runId)?.records.some(r => r.kind === 'reconciled')).toBe(false);
 expect(await f.owner.stage(currentRequest(f,{ ...f.request, generation: 1, grant: grant('unused') }))).toMatchObject({ code: 'invalid_transition' });
 expect(dispatch).toHaveBeenCalledTimes(1);
 expect(await f.owner.reconcile(target(f,op.operationKey,op.attempt.digest))).toMatchObject({ status: 'advanced', record: { inspection: 'no_effect' } }); dispatch.mockRestore();
 expect(await f.owner.stage(currentRequest(f,{ ...f.request, generation: 1, grant: grant('fresh') }))).toMatchObject({ status: 'advanced' });
});
const invalidCells = [
 ...['bound','reviewed','staging_pending','staged','indeterminate','withdrawn'].map(state => ['bind',state,'invalid_transition']),
 ...['prepared','reviewed','staging_pending','staged','indeterminate','withdrawn'].map(state => ['review',state,'invalid_transition']),
 ...['prepared','bound','indeterminate','withdrawn'].map(state => ['stage',state,'invalid_transition']),
 ...['staging_pending','staged'].map(state => ['stage',state,'stage_conflict']),
 ...['staging_pending','staged','indeterminate','withdrawn'].map(state => ['withdraw',state,'invalid_transition']),
 ...['prepared','bound','reviewed','staged','withdrawn'].map(state => ['reconcile',state,'invalid_transition']),
];
it.each(invalidCells)('real %s rejects new/nonmatching request at %s with %s before reads, effects or grant use', async (name,state,code) => {
 const f = state === 'prepared' ? setup() : state === 'bound' ? await bound() : await reviewed();
 const held = deferred<unknown>(); const reached = deferred<void>(); let pending: Promise<unknown> | undefined;
 if (['staging_pending','staged','indeterminate'].includes(state)) {
  if (state === 'staging_pending') jest.spyOn(transport,'stageInactive').mockImplementation(async () => { reached.resolve(); return held.promise; });
  if (state === 'indeterminate') jest.spyOn(transport,'stageInactive').mockResolvedValue({ ok: false });
  const ready = f as Awaited<ReturnType<typeof reviewed>>; pending = f.owner.stage(ready.request);
  if (state === 'staging_pending') await reached.promise; else await pending;
 }
 if (state === 'withdrawn') await f.owner.withdraw({ runId: f.request.runId, expectedHead: f.request.expectedHead, actor, reason: 'Synthetic terminal state' });
 const before = f.owner.current(f.request.runId)!; expect(before.state).toBe(state);
 const read = jest.spyOn(transport,'resolveBinding'); const inspect = jest.spyOn(transport,'inspect'); const mutation = jest.spyOn(transport,'stageInactive'); read.mockClear(); inspect.mockClear(); const calls = mutation.mock.calls.length;
 const common = { runId: f.request.runId, expectedHead: before.headDigest, actor };
 const boundRecord = before.records.find(r => r.kind === 'bound'); const reviewRecord = before.records.find(r => r.kind === 'reviewed');
 const stage = { ...common, document: f.fixture.document, generation: 1, reviewedDigest: reviewRecord?.digest ?? 'a'.repeat(64), descriptorDigest: f.prepared.record.descriptorDigest, bindingDigest: boundRecord?.kind === 'bound' ? boundRecord.bindingDigest : 'b'.repeat(64), resource: { identity: 'new-nonmatching-resource', version: '1' }, grant: grant('unused') };
 const request = name === 'stage' ? stage : name === 'withdraw' ? { ...common, reason: 'cleanup' } : name === 'reconcile' ? { ...common, operationKey: 'c'.repeat(64), attemptDigest: 'd'.repeat(64) } : { ...common, document: f.fixture.document };
 const command = name as 'bind' | 'review' | 'stage' | 'withdraw' | 'reconcile';
 expect(await f.owner[command](request)).toMatchObject({ status: 'refused', code });
 expect(read).not.toHaveBeenCalled(); expect(inspect).not.toHaveBeenCalled(); expect(mutation).toHaveBeenCalledTimes(calls);
 expect(f.owner.current(f.request.runId)?.records.filter(r => r.kind === 'attempt')).toHaveLength(before.records.filter(r => r.kind === 'attempt').length);
 held.resolve({ ok: false }); if (pending) await pending;
});
