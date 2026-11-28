import * as surface from '../../../../src/blueprint/bridge';
import { refuseAllAuthority, stageRun, verifyRunChain, BridgePrecommitError } from '../../../../src/blueprint/bridge';
import * as internal from '../../../../src/blueprint/bridge/coordinator';
import * as transport from '../../../../src/blueprint/bridge/transport';
import { digestCanonical } from '../../../../src/blueprint/engagement/canonical';
import { actor, prepareInput } from './readyEngagement';
import { deps } from './deps';
import { reviewed, currentRequest, grant, allow, released, world, binder, reviewer } from './o2Fixture';

it('stages inactive configuration exactly once and returns detached operation/current views', async () => {
 const f = await reviewed(); const result = await f.owner.stage(f.request);
 expect(result).toMatchObject({ status: 'advanced', record: { kind: 'staged', active: false, resource: f.request.resource, grant: f.request.grant }, current: { state: 'staged' } });
 if (result.status !== 'advanced' || result.record.kind !== 'staged') throw Error('stage');
 const key = digestCanonical([f.reviewed.digest, 'synthetic-tenant', 'inert-offline', '1', 0]);
 expect(result.record.operationKey).toBe(key);
 const operation = f.owner.lookupOperation(f.request.runId, key)!;
 expect(operation).toMatchObject({ operationKey: key, generation: 0, status: 'completed', dispatchStatus: 'completed', attempt: { command: 'stage', resource: f.request.resource, intent: { mode: 'manual_single_run' } }, record: result.record });
 expect(operation).not.toHaveProperty('token'); expect(operation).not.toHaveProperty('ledger');
 operation.record.actor.ref = 'changed'; expect(f.owner.lookupOperation(f.request.runId, key)?.record.actor.ref).toBe('reviewer');
 expect(await f.adapter.inspect(key)).toEqual({ status: 'effect', resource: f.request.resource, active: false });
 expect(verifyRunChain(result.current.records)).toMatchObject({ ok: true });
 expect(f.owner.lookupOperation('unknown', key)).toBeUndefined();
});
it('matching replay precedes stale head, drift, stop, spent grant and reads', async () => {
 let engaged = false; const authority = { validate: jest.fn(allow.validate) }; const f = await reviewed({ authority, killSwitch: { state: () => ({ engaged }) } });
 const first = await f.owner.stage(f.request); if (first.status !== 'advanced') throw Error('stage');
 engaged = true; const document = structuredClone(f.request.document); document.context.title = 'changed';
 const read = jest.spyOn(transport, 'resolveBinding'); const mutation = jest.spyOn(transport, 'stageInactive');
 const replay = await f.owner.stage({ ...f.request, document, grant: grant('another') });
 expect(replay).toMatchObject({ status: 'idempotent', record: first.record, current: first.current });
 expect(authority.validate).toHaveBeenCalledTimes(1); expect(read).not.toHaveBeenCalled(); expect(mutation).not.toHaveBeenCalled();
 expect(await stageRun(f.request, surface.createInertAdapter({}), f.owner)).toEqual({ status: 'refused', code: 'run_not_admitted' });
});
it('conflicting digest uses original expected head and current-head resubmission consumes nothing', async () => {
 const f = await reviewed(); const first = await f.owner.stage(f.request); if (first.status !== 'advanced') throw Error('stage');
 const mutation = jest.spyOn(transport, 'stageInactive'); const different = { ...f.request, resource: { ...f.request.resource, version: '2' }, grant: grant('unused') };
 const before = f.owner.current(f.request.runId);
 expect(await f.owner.stage(different)).toEqual({ status: 'refused', code: 'head_conflict', headDigest: first.current.headDigest });
 expect(f.owner.current(f.request.runId)).toEqual(before);
 expect(await f.owner.stage(currentRequest(f, different))).toMatchObject({ status: 'refused', code: 'stage_conflict' });
 expect(mutation).not.toHaveBeenCalled(); expect(f.owner.current(f.request.runId)?.records.filter(r => r.kind === 'attempt')).toHaveLength(1);
});
it.each(['reviewedDigest','descriptorDigest','bindingDigest','resource'] as const)('refuses asserted %s mismatch after staleness and before authority', async field => {
 const authority = { validate: jest.fn(allow.validate) }; const f = await reviewed({ authority });
 const request = { ...f.request, [field]: field === 'resource' ? { identity: 'wrong', version: '1' } : 'a'.repeat(64) };
 const mutation = jest.spyOn(transport, 'stageInactive');
 expect(await f.owner.stage(request)).toMatchObject({ code: 'stage_conflict' });
 expect(authority.validate).not.toHaveBeenCalled(); expect(mutation).not.toHaveBeenCalled();
 const document = structuredClone(f.request.document); document.context.title = 'drift';
 expect(await f.owner.stage(currentRequest(f, { ...request, document }))).toMatchObject({ code: 'stale_revision' });
 expect(authority.validate).not.toHaveBeenCalled();
});
it.each(['missing','action','record','digest','throw','malformed'] as const)('refuses %s authority without a claim, effect or grant use', async mode => {
 const authority = { validate: jest.fn((id: string, action: 'stage' | 'activate', recordDigest: string) => {
  if (mode === 'missing') return refuseAllAuthority.validate(id, action, recordDigest);
  if (mode === 'throw') throw Error('AUTHORITY-CANARY');
  if (mode === 'malformed') return { ok: true, payload: 'AUTHORITY-CANARY' };
  return { ok: true, grant: { ...grant(id), action: mode === 'action' ? 'activate' : action, recordDigest: mode === 'record' ? 'a'.repeat(64) : recordDigest, ...(mode === 'digest' ? { digest: 'b'.repeat(64) } : {}) } };
 }) };
 const f = await reviewed({ authority }); const mutation = jest.spyOn(transport, 'stageInactive');
 expect(await f.owner.stage(f.request)).toMatchObject({ status: 'refused', code: ['missing','throw','malformed'].includes(mode) ? 'authority_missing' : 'authority_mismatch' });
 expect(authority.validate).toHaveBeenCalledWith('grant-1', 'stage', f.reviewed.digest); expect(mutation).not.toHaveBeenCalled();
 expect(f.owner.current(f.request.runId)?.records.filter(r => r.kind === 'attempt')).toHaveLength(0);
 expect(JSON.stringify(f.owner.current(f.request.runId))).not.toContain('AUTHORITY-CANARY');
});
it('captures the original validator and receiver once and detaches its decision', async () => {
 const authority = { expected: true, validate(id: string, action: 'stage' | 'activate', recordDigest: string) { if (!this.expected) throw Error('receiver'); return { ok: true, grant: { ...grant(id), action, recordDigest } }; } };
 const f = await reviewed({ authority }); authority.validate = () => ({ ok: false, code: 'authority_missing' }) as never;
 expect(await f.owner.stage(f.request)).toMatchObject({ status: 'advanced' });
});
it('default authority and fabricated decisions, records, tickets and tokens never create authority without seam mocks', async () => {
 const f = await reviewed({ authority: refuseAllAuthority }); const before = f.owner.current(f.request.runId);
 for (const extra of [{ decision: { ok: true } }, { authorityDecision: { ok: true } }, { token: {} }, { claim: { operationKey: 'a'.repeat(64) } }, { attempt: f.reviewed }, { reviewed: f.reviewed }]) {
  expect(await f.owner.stage({ ...f.request, ...extra })).toEqual({ status: 'refused', code: 'bounds_exceeded' }); expect(f.owner.current(f.request.runId)).toEqual(before);
 }
 expect(await f.owner.stage(f.request)).toMatchObject({ code: 'authority_missing' });
 for (const name of ['registerPrepared','append','begin','finalize','issueAdmission','attach','mintToken','grantLedger']) { expect(f.owner).not.toHaveProperty(name); expect(surface).not.toHaveProperty(name); expect(internal).not.toHaveProperty(name); }
 await expect(f.adapter.stageInactive({})).rejects.toThrow('dispatch_not_admitted');
 expect(f.owner.current(f.request.runId)?.records.filter(r => r.kind === 'attempt')).toHaveLength(0);
});
it('forged transport success cannot finalize staged without this token publishing an effect', async () => {
 const f = await reviewed(); jest.spyOn(transport, 'stageInactive').mockResolvedValue({ ok: true, resource: f.request.resource, active: false });
 const result = await f.owner.stage(f.request); expect(result).toMatchObject({ status: 'indeterminate' });
 expect(f.owner.current(f.request.runId)?.records.some(r => r.kind === 'staged')).toBe(false);
 if (!('operation' in result)) throw Error('operation');
 expect(await f.adapter.inspect(result.operation.operationKey)).toEqual({ status: 'no_effect' });
});
it('applies stop after authority and as the final external call after authoring', async () => {
 let engaged = false; let armed = false; const calls: string[] = []; const base = deps();
 const authority = { validate(id: string, action: 'stage' | 'activate', recordDigest: string) { calls.push('authority'); return allow.validate(id, action, recordDigest); } };
 const f = await reviewed({ authority, authoring: { newId: p => { if (armed) calls.push('id'); return base.newId(p); }, now: () => { if (armed) calls.push('now'); return base.now(); } }, killSwitch: { state: () => { if (armed) calls.push('stop'); return { engaged }; } } });
 armed = true; expect(await f.owner.stage(f.request)).toMatchObject({ status: 'advanced' });
 expect(calls.slice(0, calls.indexOf('authority'))).toContain('stop');
 const at = calls.lastIndexOf('stop'); expect(at).toBeGreaterThan(calls.indexOf('authority')); expect(calls[at - 1]).toBe('now');
 // Result authoring follows dispatch; only the begin boundary must end with stop.
 const g = await reviewed({ authority: { validate: async (...args) => { engaged = true; return allow.validate(...args); } }, killSwitch: { state: () => ({ engaged }) } });
 expect(await g.owner.stage(g.request)).toMatchObject({ code: 'kill_switch_engaged' });
 expect(g.owner.current(g.request.runId)?.records.some(r => r.kind === 'attempt')).toBe(false);
});
it.each([1,2,3])('nth precommit callback %i aborts with frozen fixed error and zero attributable writes', async failAt => {
 const base = deps(); let armed = false; let n = 0;
 const check = () => { if (armed && ++n === failAt) throw Error('PRECOMMIT-CANARY'); };
 const f = await reviewed({ authoring: { newId: p => { check(); return base.newId(p); }, now: () => { check(); return base.now(); } } });
 const before = f.owner.current(f.request.runId); armed = true;
 let caught: unknown; try { await f.owner.stage(f.request); } catch (error) { caught = error; }
 expect(caught).toBeInstanceOf(BridgePrecommitError); expect(Object.isFrozen(caught)).toBe(true); expect(caught).toMatchObject({ code: 'precommit_unavailable', message: 'precommit_unavailable' });
 expect(caught).not.toHaveProperty('cause'); expect(JSON.stringify(caught)).not.toContain('CANARY'); expect(f.owner.current(f.request.runId)).toEqual(before);
 armed = false; expect(await f.owner.stage(f.request)).toMatchObject({ status: 'advanced' });
});
it('malformed precommit now aborts without consuming authority and retry remains available', async () => {
 const base = deps(); let bad = false; const f = await reviewed({ authoring: { newId: base.newId, now: () => bad ? 'bad' : base.now() } });
 const before = f.owner.current(f.request.runId); bad = true;
 await expect(f.owner.stage(f.request)).rejects.toMatchObject({ code: 'precommit_unavailable' }); expect(f.owner.current(f.request.runId)).toEqual(before);
 bad = false; expect(await f.owner.stage(f.request)).toMatchObject({ status: 'advanced' });
});
it('rejects out-of-range/skipped generations and strict stage fields without consumption', async () => {
 const f = await reviewed(); const before = f.owner.current(f.request.runId);
 expect(await f.owner.stage({ ...f.request, generation: 1001 })).toEqual({ status: 'refused', code: 'bounds_exceeded' }); expect(f.owner.current(f.request.runId)).toEqual(before);
 expect(await f.owner.stage({ ...f.request, generation: 1 })).toMatchObject({ code: 'stage_conflict' });
 expect(await f.owner.stage(currentRequest(f, f.request))).toMatchObject({ status: 'advanced' });
});
it('matching replay accepts its explicit operation key as an equivalent assertion', async () => {
 const f = await reviewed(); const first = await f.owner.stage(f.request); if (first.status !== 'advanced' || !first.operation) throw Error('stage');
 expect(await f.owner.stage({ ...f.request, operationKey: first.operation.operationKey })).toMatchObject({ status: 'idempotent', record: first.record });
 expect(await f.owner.stage(currentRequest(f,{ ...f.request, operationKey: 'a'.repeat(64) }))).toMatchObject({ code: 'stage_conflict' });
});
it('detaches authority getter results before strict validation without leaking the exception', async () => {
 const getter = jest.fn(() => { throw Error('AUTHORITY-GETTER-CANARY'); });
 const f = await reviewed({ authority: { validate: () => Object.defineProperty({},'ok',{ get: getter }) } });
 expect(await f.owner.stage(f.request)).toMatchObject({ status: 'refused', code: 'authority_missing' });
 expect(getter).not.toHaveBeenCalled(); expect(f.owner.current(f.request.runId)?.records.some(r => r.kind === 'attempt')).toBe(false);
});
it('omitted factory authority refuses a real reviewed stage under released stop without seam mocks', async () => {
 const adapter = surface.createInertAdapter(world()); const owner = surface.createBridgeCoordinator({ tenant: { tenantRef: 'synthetic-tenant' }, adapter, deps: deps(), killSwitch: released }); const input = prepareInput(); const p = owner.prepare(input);
 if (p.status !== 'advanced' || p.record.kind !== 'prepared') throw Error('prepare');
 const common = { runId: p.record.runId, expectedHead: p.current.headDigest, actor: binder, document: input.document };
 const b = await owner.bind(common); if (b.status !== 'advanced' || b.record.kind !== 'bound') throw Error('bind');
 const r = await owner.review({ ...common, expectedHead: b.current.headDigest, actor: reviewer }); if (r.status !== 'advanced') throw Error('review');
 const request = { ...common, actor: reviewer, expectedHead: r.current.headDigest, generation: 0, reviewedDigest: r.record.digest, descriptorDigest: p.record.descriptorDigest, bindingDigest: b.record.bindingDigest, resource: { identity: `config_${b.record.bindingDigest}`, version: '1' }, grant: grant() };
 expect(await owner.stage(request)).toMatchObject({ status: 'refused', code: 'authority_missing' });
 expect(owner.current(p.record.runId)?.records.some(record => record.kind === 'attempt')).toBe(false);
});
it('synthetic world payload stays out of prepared, binding, review and staged records', async () => {
 const seed = world(); seed.systems![0].entities[0].payload = { value: 'WORLD-PAYLOAD-CANARY' }; const f = await reviewed({ seed });
 expect(await f.owner.stage(f.request)).toMatchObject({ status: 'advanced' }); expect(JSON.stringify(f.owner.current(f.request.runId))).not.toContain('WORLD-PAYLOAD-CANARY');
});
it('I-2 stage authority-mismatch refusal seal aborts without consuming the grant and correct-grant retry succeeds', async () => {
 const base = deps(); const canary = 'AUTHORITY-REFUSAL-SEAL-CANARY'; let armed = false; let idCalls = 0; let failAt = 0;
 const authority = { validate: jest.fn(allow.validate) };
 const f = await reviewed({ authority, authoring: { newId: prefix => { if (++idCalls === failAt && armed) throw Error(canary); return base.newId(prefix); }, now: base.now } });
 const before = f.owner.current(f.request.runId); const dispatch = jest.spyOn(transport,'stageInactive'); const dispatches = dispatch.mock.calls.length;
 const operationKey = digestCanonical([f.reviewed.digest, 'synthetic-tenant', 'inert-offline', '1', 0]);
 failAt = idCalls + 1; armed = true;
 let caught: unknown; try { await f.owner.stage({ ...f.request, grant: { ...f.request.grant, digest: 'a'.repeat(64) } }); } catch (error) { caught = error; }
 expect(caught).toBeInstanceOf(BridgePrecommitError); expect(Object.isFrozen(caught)).toBe(true); expect(caught).toMatchObject({ name: 'BridgePrecommitError', code: 'precommit_unavailable', message: 'precommit_unavailable' });
 expect(caught).not.toHaveProperty('cause'); expect(JSON.stringify(Object.getOwnPropertyDescriptors(caught))).not.toContain(canary); expect(JSON.stringify(caught)).not.toContain(canary); expect(String(caught)).not.toContain(canary);
 expect(f.owner.current(f.request.runId)).toEqual(before); expect(f.owner.lookupOperation(f.request.runId,operationKey)).toBeUndefined(); expect(dispatch).toHaveBeenCalledTimes(dispatches);
 armed = false;
 expect(await f.owner.stage(f.request)).toMatchObject({ status: 'advanced', record: { kind: 'staged', grant: f.request.grant }, operation: { generation: 0, operationKey } });
 expect(authority.validate).toHaveBeenCalledTimes(2); expect(dispatch).toHaveBeenCalledTimes(dispatches + 1); expect(f.owner.current(f.request.runId)?.records.filter(record => record.kind === 'attempt')).toHaveLength(1);
});
