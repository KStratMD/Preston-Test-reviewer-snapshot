import * as surface from '../../../../src/blueprint/bridge';
import { createBridgeCoordinator, createInertAdapter, prepareRun } from '../../../../src/blueprint/bridge';
import { prepareInput, actor } from './readyEngagement';
import { deps } from './deps';
export function owner(d = deps()) { return createBridgeCoordinator({ tenant: { tenantRef: 'synthetic-tenant' }, adapter: createInertAdapter({}), deps: d }); }
it('a supplied branded adapter cannot replace an unadmitted configured adapter', () => {
 const method = jest.fn(); const o = createBridgeCoordinator({ tenant: { tenantRef: 'synthetic-tenant' }, adapter: { describe: method }, deps: deps() });
 let result: unknown; expect(() => { result = prepareRun(prepareInput(), createInertAdapter({}), o); }).not.toThrow();
 expect(result).toEqual({ status: 'refused', code: 'run_not_admitted' }); expect(method).not.toHaveBeenCalled();
});
it('async lifecycle commands reject forged input and require strict O3 shapes before state admission', async () => {
 const o = owner(); const p = o.prepare(prepareInput()); if (p.status !== 'advanced') throw Error('prepare');
 const request = { runId: p.record.runId, expectedHead: p.record.digest, actor };
 const before = o.current(p.record.runId);
 for (const forged of [{ reviewed: { actor, boundDigest: 'a'.repeat(64) } }, { preparedDigest: p.record.digest, boundDigest: 'a'.repeat(64) }, { authorityDecision: { ok: true } }]) {
  expect(await o.review({ ...request, ...forged })).toEqual({ status: 'refused', code: 'bounds_exceeded' }); expect(o.current(p.record.runId)).toEqual(before);
 }
 for (const command of ['activate', 'observe', 'deactivate'] as const) {
  const current = o.current(p.record.runId)!; expect(await o[command]({ ...request, expectedHead: current.headDigest })).toEqual({ status: 'refused', code: 'bounds_exceeded' }); expect(o.current(p.record.runId)).toEqual(before);
 }
 expect(() => (o as unknown as { registerPrepared(): void }).registerPrepared()).toThrow();
});
it('exports only commands/factories/readonly helpers; raw writes and capability issuers unavailable', () => { for (const key of ['registerPrepared', 'append', 'begin', 'finalize', 'issueAdmission', 'createAuthorityDecision']) { expect(surface).not.toHaveProperty(key); expect(owner()).not.toHaveProperty(key); } });
it('registers trusted tenant/brand and rejects duplicate run IDs without store mutation', () => { const o = owner({ newId: p => p + '_fixed', now: deps().now }); const first = o.prepare(prepareInput()); expect(first.status).toBe('advanced'); const before = o.current('run_fixed'); expect(o.prepare(prepareInput())).toEqual({ status: 'refused', code: 'run_not_admitted' }); expect(o.current('run_fixed')).toEqual(before); });
it('strict command inputs cannot inject caller-hashed prepared/reviewed records', () => { const o = owner(); const before = o.current('run_fake'); expect(o.prepare({ ...prepareInput(), prepared: { digest: 'a'.repeat(64) } })).toEqual({ status: 'refused', code: 'bounds_exceeded' }); expect(o.current('run_fake')).toEqual(before); expect(() => (o as unknown as { append(): void }).append()).toThrow(); });
it('uses immutable configuration and detached readonly views', () => { const tenant = { tenantRef: 'synthetic-tenant' }; const o = createBridgeCoordinator({ tenant, adapter: createInertAdapter({}), deps: deps() }); tenant.tenantRef = 'changed'; const p = o.prepare(prepareInput()); if (p.status !== 'advanced') throw Error('prepare'); expect(p.record).toMatchObject({ tenantRef: 'synthetic-tenant' }); const view = o.current(p.record.runId); if (!view) throw Error('view'); view.records[0].actor.ref = 'forged'; expect(o.current(p.record.runId)?.records[0].actor.ref).toBe(actor.ref); });
it('wrong tenant and unknown run share byte-identical response and leave store unchanged', async () => { const o = owner(); const p = o.prepare(prepareInput()); if (p.status !== 'advanced') throw Error('prepare'); const before = o.current(p.record.runId); const request = { runId: p.record.runId, expectedHead: p.record.digest, actor, document: prepareInput().document }; expect(await o.review({ ...request, tenantRef: 'wrong' })).toEqual({ status: 'refused', code: 'run_not_admitted' }); expect(await o.review({ ...request, runId: 'unknown' })).toEqual({ status: 'refused', code: 'run_not_admitted' }); expect(o.current(p.record.runId)).toEqual(before); });
it('compare-and-append races leave one head and explicit resubmission reruns admission', async () => { const o = owner(); const p = o.prepare(prepareInput()); if (p.status !== 'advanced') throw Error('prepare'); const request = { runId: p.record.runId, expectedHead: p.record.digest, actor, document: prepareInput().document }; const results = await Promise.all([o.review(request), o.review(request)]); expect(results.map(r => r.status)).toEqual(['refused', 'refused']); expect(results[0]).toMatchObject({ code: 'invalid_transition' }); expect(results[1]).toMatchObject({ code: 'head_conflict' }); const current = o.current(p.record.runId); if (!current) throw Error('view'); const refused = await o.review({ ...request, expectedHead: current.headDigest }); expect(refused).toMatchObject({ status: 'refused', code: 'invalid_transition' }); const after = o.current(p.record.runId); expect(after?.records).toHaveLength(3); expect(await o.review({ ...request, expectedHead: current.headDigest })).toMatchObject({ code: 'head_conflict' }); expect(o.current(p.record.runId)).toEqual(after); });
