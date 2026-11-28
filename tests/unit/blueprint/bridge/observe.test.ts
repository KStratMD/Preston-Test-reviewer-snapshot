import { verifyRunChain } from '../../../../src/blueprint/bridge';
import * as transport from '../../../../src/blueprint/bridge/transport';
import { active, staged, advanced, currentRequest, allow, cleanupRequest, reviewer, deferred } from './o2Fixture';

it('observes actual active and deactivated states despite stop/drift with only refs and named gaps', async () => {
 let engaged = false; const authority = { validate: jest.fn(allow.validate) }; const f = await active({ authority, killSwitch: { state: () => ({ engaged }) } }); engaged = true;
 const document = structuredClone(f.fixture.document); document.context.title = 'changed';
 const request = () => ({ runId: f.request.runId, expectedHead: f.owner.current(f.request.runId)!.headDigest, actor: reviewer, document });
 const observed = advanced(await f.owner.observe(request()));
 expect(observed.record).toMatchObject({ kind: 'observed', runRef: f.request.runId, environmentLabel: 'synthetic-offline', lifecycleStatus: 'active', stale: true, payloadPolicy: 'refs_only', counts: { succeeded: 0, failed: 0, unknown: 0 }, coverageGaps: ['zero_observations'] });
 expect(observed.record).toHaveProperty('configurationVersionRef', '1'); expect(observed.current.state).toBe('active');
 advanced(await f.owner.deactivate(cleanupRequest(f, 'active')));
 const after = advanced(await f.owner.observe(request())); expect(after.record).toMatchObject({ kind: 'observed', lifecycleStatus: 'deactivated', coverageGaps: ['configuration_version_unknown', 'zero_observations'] }); expect(after.current.state).toBe('deactivated'); expect(authority.validate).toHaveBeenCalledTimes(2); expect(verifyRunChain(after.current.records)).toMatchObject({ ok: true });
});
it.each(['throw', 'malformed', 'payload', 'negative', 'oversize'] as const)('observation %s refuses boundedly and cannot leak payload', async mode => {
 const f = await active(); const seam = jest.spyOn(transport, 'collectObservations');
 const count = { succeeded: 0, failed: 0, unknown: 0 };
 if (mode === 'throw') seam.mockRejectedValue(Error('OBSERVATION-PAYLOAD-CANARY')); else seam.mockResolvedValue(mode === 'malformed' ? {} : mode === 'payload' ? { counts: count, payload: 'OBSERVATION-PAYLOAD-CANARY' } : { counts: { ...count, succeeded: mode === 'negative' ? -1 : 1000001 } });
 const before = f.owner.current(f.request.runId)!;
 expect(await f.owner.observe({ runId: f.request.runId, expectedHead: before.headDigest, actor: reviewer, document: f.fixture.document })).toMatchObject({ code: mode === 'throw' ? 'adapter_read_failed' : 'adapter_result_invalid', current: { state: 'active' } });
 expect(JSON.stringify(f.owner.current(f.request.runId))).not.toContain('OBSERVATION-PAYLOAD-CANARY');
});
it('malformed supplied document is stale evidence rather than a refusal', async () => {
 const f = await active(); expect(await f.owner.observe({ runId: f.request.runId, expectedHead: f.request.expectedHead, actor: reviewer, document: null })).toMatchObject({ status: 'advanced', record: { kind: 'observed', stale: true }, current: { state: 'active' } });
});
it.each(['activation_pending','deactivation_pending','indeterminate'] as const)('nonzero observations in actual %s preserve uncertainty despite stop and supplied-document drift', async state => {
 let engaged = false; const authority = { validate: jest.fn(allow.validate) }; const f = state === 'deactivation_pending' ? await active({ authority, killSwitch: { state: () => ({ engaged }) } }) : await staged({ authority, killSwitch: { state: () => ({ engaged }) } });
 const entered = deferred<void>(); const reply = deferred<unknown>(); const action = state === 'deactivation_pending' ? 'deactivate' : 'activate';
 const seam = jest.spyOn(transport, action).mockImplementation(async () => { entered.resolve(); return state === 'indeterminate' ? { ok: false } : reply.promise; });
 const pending = f.owner[action](action === 'deactivate' ? cleanupRequest(f,'active') : f.request); await entered.promise; if (state === 'indeterminate') await pending;
 engaged = true; const calls = authority.validate.mock.calls.length; const document = structuredClone(f.fixture.document); document.context.title = 'Drift during uncertain effect';
 jest.spyOn(transport,'collectObservations').mockResolvedValue({ counts: { succeeded: 4, failed: 1, unknown: 0 } });
 const before = f.owner.current(f.request.runId)!;
 const result = advanced(await f.owner.observe({ runId: f.request.runId, expectedHead: before.headDigest, actor: reviewer, document }));
 expect(result.record).toMatchObject({ kind: 'observed', lifecycleStatus: state, stale: true, counts: { succeeded: 4, failed: 1, unknown: 0 }, coverageGaps: ['configuration_version_unknown','uncertain_outcome'] }); expect(result.current.state).toBe(state); expect(authority.validate).toHaveBeenCalledTimes(calls); expect(seam).toHaveBeenCalledTimes(1);
 reply.resolve({ ok: false }); await pending; expect(f.owner.current(f.request.runId)?.state).not.toBe('deactivated'); expect(verifyRunChain(f.owner.current(f.request.runId)!.records)).toMatchObject({ ok: true });
});
it('observation read race conflicts without rebasing and explicit resubmission uses the new lifecycle', async () => {
 const f = await active(); const entered = deferred<void>(); const response = deferred<unknown>(); let read!: () => unknown;
 const seam = jest.spyOn(transport,'collectObservations').mockImplementation(async callback => { read = callback; entered.resolve(); return response.promise; });
 const request = { runId: f.request.runId, expectedHead: f.owner.current(f.request.runId)!.headDigest, actor: reviewer, document: f.fixture.document };
 const pending = f.owner.observe(request); await entered.promise; advanced(await f.owner.deactivate(cleanupRequest(f,'active'))); const before = f.owner.current(f.request.runId); response.resolve(read()); expect(await pending).toMatchObject({ status: 'refused', code: 'head_conflict' }); expect(f.owner.current(f.request.runId)).toEqual(before); seam.mockRestore();
 expect(await f.owner.observe(currentRequest(f,request))).toMatchObject({ status: 'advanced', record: { lifecycleStatus: 'deactivated' } });
});
