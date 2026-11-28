import { allow, reviewed, grant, deferred, currentRequest, released, reviewer } from './o2Fixture';
import { prepareInput } from './readyEngagement';
import * as transport from '../../../../src/blueprint/bridge/transport';

it.each([false,true])('yielding authority admits one identical operation with distinct grants=%s', async distinct => {
 const wait = deferred<void>(); const reached = deferred<void>(); let calls = 0;
 const f = await reviewed({ authority: { validate: async (...args) => { if (++calls === 2) reached.resolve(); await wait.promise; return allow.validate(...args); } } });
 const before = f.owner.current(f.request.runId);
 const first = f.owner.stage(structuredClone(f.request)); const second = f.owner.stage({ ...structuredClone(f.request), grant: distinct ? grant('grant-2') : f.request.grant });
 await reached.promise; expect(f.owner.current(f.request.runId)).toEqual(before);
 wait.resolve(); const results = await Promise.all([first,second]);
 expect(results.filter(r => r.status === 'advanced')).toHaveLength(1); expect(results.filter(r => r.status === 'pending' || r.status === 'idempotent')).toHaveLength(1);
 const run = f.owner.current(f.request.runId)!; expect(run.state).toBe('staged');
 expect(run.records.filter(r => r.kind === 'attempt')).toHaveLength(1); expect(run.records.filter(r => r.kind === 'staged')).toHaveLength(1);
 expect(results[0]).toHaveProperty('operation.operationKey', (results[1] as { operation: { operationKey: string } }).operation.operationKey);
});
it('intervening refusal while authority waits makes both callers lose by head CAS until explicit resubmission', async () => {
 const wait = deferred<void>(); const entered = deferred<void>(); let count = 0;
 const f = await reviewed({ authority: { validate: async (...args) => { if (++count === 2) entered.resolve(); await wait.promise; return allow.validate(...args); } } });
 const pending = f.owner.stage(f.request); const other = f.owner.stage({ ...f.request, actor: { ...reviewer, ref: 'other' }, grant: grant('grant-2') });
 await entered.promise;
 // A canonical refusal changes only the head while both private validations are pending.
 const changed = await f.owner.bind({ runId: f.request.runId, expectedHead: f.request.expectedHead, actor: reviewer, document: f.request.document });
 expect(changed).toMatchObject({ code: 'invalid_transition' }); wait.resolve();
 const results = await Promise.all([pending,other]); expect(results).toEqual([expect.objectContaining({ code: 'head_conflict' }),expect.objectContaining({ code: 'head_conflict' })]);
 expect(f.owner.current(f.request.runId)?.records.some(r => r.kind === 'attempt')).toBe(false);
 expect(await f.owner.stage(currentRequest(f,f.request))).toMatchObject({ status: 'advanced' });
});
it('one-use bound dispatch thunk rejects a second effect and fabricated adapter tokens', async () => {
 const f = await reviewed(); let thunk: (() => unknown) | undefined;
 jest.spyOn(transport,'stageInactive').mockImplementation(async effect => { thunk = effect; return effect(); });
 const result = await f.owner.stage(f.request); expect(result).toMatchObject({ status: 'advanced' });
 expect(thunk).toBeDefined(); expect(() => thunk!()).toThrow('dispatch_not_admitted');
 await expect(f.adapter.stageInactive({})).rejects.toThrow('dispatch_not_admitted');
 expect(f.owner.current(f.request.runId)?.records.filter(r => r.kind === 'staged')).toHaveLength(1);
});
it('a distinct run cannot acquire the held resource lease or consume another grant', async () => {
 const f = await reviewed(); const first = await f.owner.stage(f.request); expect(first).toMatchObject({ status: 'advanced' });
 const p = f.owner.prepare(prepareInput(f.fixture)); if (p.status !== 'advanced') throw Error('prepare');
 const base = { runId: p.record.runId, expectedHead: p.current.headDigest, actor: { ...reviewer, ref: 'binder-two' }, document: f.fixture.document };
 const b = await f.owner.bind(base); if (b.status !== 'advanced') throw Error('bind');
 const r = await f.owner.review({ ...base, actor: reviewer, expectedHead: b.current.headDigest }); if (r.status !== 'advanced' || r.record.kind !== 'reviewed') throw Error('review');
 const request = { ...f.request, runId: p.record.runId, expectedHead: r.current.headDigest, reviewedDigest: r.record.digest, grant: grant('unused-lease-grant') };
 const mutation = jest.spyOn(transport,'stageInactive'); expect(await f.owner.stage(request)).toMatchObject({ code: 'stage_conflict' }); expect(mutation).not.toHaveBeenCalled();
 expect(f.owner.current(p.record.runId)?.records.some(x => x.kind === 'attempt')).toBe(false);
});
it('a delayed conflicting digest loses to one committed dispatch without consuming its grant', async () => {
 const f = await reviewed(); const secondRead = deferred<void>(); const entered = deferred<void>(); let reads = 0;
 const read = jest.spyOn(transport,'resolveBinding').mockImplementation(async thunk => { if (++reads === 2) await secondRead.promise; return thunk(); });
 const reply = deferred<unknown>(); let output: unknown; const dispatch = jest.spyOn(transport,'stageInactive').mockImplementation(async effect => { output = effect(); entered.resolve(); return reply.promise; });
 const first = f.owner.stage(f.request); const conflict = f.owner.stage({ ...f.request, resource: { ...f.request.resource, version: '2' }, grant: grant('unused') });
 await entered.promise; secondRead.resolve(); expect(await conflict).toMatchObject({ status: 'refused', code: 'head_conflict' });
 reply.resolve(output); expect(await first).toMatchObject({ status: 'advanced' }); expect(dispatch).toHaveBeenCalledTimes(1);
 expect(f.owner.current(f.request.runId)?.records.filter(r => r.kind === 'attempt')).toHaveLength(1);
 expect(await f.owner.stage(currentRequest(f,{ ...f.request, resource: { ...f.request.resource, version: '2' }, grant: grant('unused') }))).toMatchObject({ code: 'stage_conflict' });
 expect(dispatch).toHaveBeenCalledTimes(1); read.mockRestore();
});
