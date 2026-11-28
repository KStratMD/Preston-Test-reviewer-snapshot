import { verifyRunChain, createBridgeCoordinator, createInertAdapter, BridgePrecommitError, activateRun } from '../../../../src/blueprint/bridge';
import * as transport from '../../../../src/blueprint/bridge/transport';
import { digestCanonical } from '../../../../src/blueprint/engagement/canonical';
import { staged, advanced, currentRequest, grant, allow, released, deferred, world, binder, reviewer, cleanupRequest, anotherReviewed } from './o2Fixture';
import { prepareInput, readyEngagement, CANARY, PASSTHROUGH } from './readyEngagement';
import { deps } from './deps';

it.each([1, 100])('activates a same-resolved-entity lifecycle with %i distinct operations', async count => {
 const fixture = readyEngagement('internal_full', document => {
  document.technical.objects[1].systemId = document.technical.objects[0].systemId;
  document.technical.objects[1].apiObject = document.technical.objects[0].apiObject;
 });
 const seed = world();
 const operations = Array.from({ length: count }, (_, index) => `operation_${index}`);
 seed.systems![0].entities[0].operations = operations;
 const adapter = createInertAdapter(seed);
 const owner = createBridgeCoordinator({ tenant: { tenantRef: 'synthetic-tenant' }, adapter, deps: deps(), authority: allow, killSwitch: released });
 const prepared = owner.prepare(prepareInput(fixture));
 if (prepared.status !== 'advanced' || prepared.record.kind !== 'prepared') throw Error('prepare fixture');
 const request = { runId: prepared.record.runId, expectedHead: prepared.current.headDigest, actor: binder, document: fixture.document };
 const bound = advanced(await owner.bind(request));
 if (bound.record.kind !== 'bound') throw Error('expected bound');
 expect(bound.record.ownershipCoverage).toHaveLength(count);
 const reviewed = advanced(await owner.review({ ...request, expectedHead: bound.current.headDigest, actor: reviewer }));
 if (reviewed.record.kind !== 'reviewed') throw Error('expected reviewed');
 const stageRequest = { ...request, actor: reviewer, expectedHead: reviewed.current.headDigest, reviewedDigest: reviewed.record.digest,
  descriptorDigest: prepared.record.descriptorDigest, bindingDigest: bound.record.bindingDigest,
  resource: { identity: `config_${bound.record.bindingDigest}`, version: '1' }, generation: 0, grant: grant() };
 const stagedResult = advanced(await owner.stage(stageRequest));
 if (stagedResult.record.kind !== 'staged') throw Error('expected staged');
 const activated = advanced(await owner.activate({ ...stageRequest, expectedHead: stagedResult.current.headDigest,
  stagedOperationKey: stagedResult.record.operationKey, grant: grant('same-entity-activation') }));
 expect(activated.record).toMatchObject({ kind: 'activated', admittedOperations: operations });
 expect(activated.current.state).toBe('active');
 expect(verifyRunChain(activated.current.records)).toMatchObject({ ok: true });
});

it('activates one real staged lifecycle, sealing ordered ownership before the effect and distinct authority', async () => {
 const calls: string[] = []; const f = await staged({ authority: { validate: (id, action, digest) => { calls.push(action); return allow.validate(id, action, digest); } } });
 const result = advanced(await f.owner.activate(f.request));
 expect(result.record).toMatchObject({ kind: 'activated', grant: grant('activation-1'), admittedOperations: ['read_order', 'write_salesorder'], revalidation: { ok: true } });
 expect(result.current.state).toBe('active'); expect(calls).toEqual(['stage', 'activate']);
 const attempt = result.current.records.filter(r => r.kind === 'attempt').at(-1);
 expect(attempt).toMatchObject({ command: 'activate', priorState: 'staged', intent: { admittedOperations: ['read_order', 'write_salesorder'] } });
 expect(result.operation?.operationKey).toBe(digestCanonical(['blueprint.p5.operation.v1', 'activate', 'synthetic-tenant', 'inert-offline', '1', f.request.resource.identity, '1', f.staged.operationKey, 0]));
 expect(verifyRunChain(result.current.records, { runId: result.current.runId, headDigest: result.current.headDigest, count: result.current.records.length })).toMatchObject({ ok: true });
 const before = f.owner.current(f.request.runId); const replay = await f.owner.activate({ ...f.request, grant: grant('unused') });
 expect(replay).toMatchObject({ status: 'idempotent', record: result.record, current: before }); expect(calls).toEqual(['stage', 'activate']); expect(f.owner.current(f.request.runId)).toEqual(before);
});
it.each(['internal_full','external_review'] as const)('revalidates the approved offline %s audience without granting live authority', async audience => {
 const f = await staged({ audience }); expect(f.prepared.record.acceptanceAudience).toBe(audience); expect(await f.owner.activate(f.request)).toMatchObject({ status: 'advanced',record: { kind: 'activated',evidenceClass: 'synthetic' } });
});
it('real lifecycle records exclude golden passthrough, world, adapter-error and observation-data canaries', async () => {
 const seed = world(); const worldCanary = 'P5-WORLD-PAYLOAD-CANARY'; const errorCanary = 'P5-ADAPTER-ERROR-CANARY'; const observationCanary = 'P5-OBSERVATION-DATA-CANARY'; seed.systems![0].entities[0].payload = { businessValue: worldCanary };
 const f = await staged({ seed }); const seam = jest.spyOn(transport,'activate').mockImplementation(async effect => { effect(); throw Error(errorCanary); }); const first = await f.owner.activate(f.request); expect(first.status).toBe('indeterminate'); if (first.status !== 'indeterminate') throw Error('uncertain'); seam.mockRestore();
 advanced(await f.owner.reconcile({ runId: f.request.runId,expectedHead: f.owner.current(f.request.runId)!.headDigest,actor: reviewer,operationKey: first.operation.operationKey,attemptDigest: first.operation.attempt.digest }));
 const observe = () => ({ runId: f.request.runId,expectedHead: f.owner.current(f.request.runId)!.headDigest,actor: reviewer,document: f.fixture.document }); advanced(await f.owner.observe(observe()));
 jest.spyOn(transport,'collectObservations').mockResolvedValue({ counts: { succeeded: 1,failed: 0,unknown: 0 },data: observationCanary }); expect(await f.owner.observe(observe())).toMatchObject({ code: 'adapter_result_invalid' }); advanced(await f.owner.deactivate(cleanupRequest(f,'active')));
 const serialized = JSON.stringify(f.owner.current(f.request.runId)!.records); for (const canary of [CANARY,PASSTHROUGH,worldCanary,errorCanary,observationCanary]) expect(serialized).not.toContain(canary);
});
it.each(['throw','malformed','wrong-action','wrong-resource','wrong-list','false-no-effect'] as const)('activation inspection %s cannot replace its private effect receipt or release successor ownership', async mode => {
 const f = await staged(); jest.spyOn(transport,'activate').mockImplementation(async effect => { effect(); throw Error('INSPECTION-ERROR-CANARY'); }); const first = await f.owner.activate(f.request); if (first.status !== 'indeterminate') throw Error('uncertain');
 const inspect = jest.spyOn(transport,'inspect'); if (mode === 'throw') inspect.mockRejectedValue(Error('INSPECTION-ERROR-CANARY')); else inspect.mockResolvedValue(mode === 'malformed' ? { status: 'effect',payload: 'INSPECTION-ERROR-CANARY' } : mode === 'false-no-effect' ? { status: 'no_effect' } : { status: 'effect',resource: mode === 'wrong-resource' ? { identity: 'wrong',version: '1' } : f.request.resource,active: mode !== 'wrong-action',...(mode === 'wrong-action' ? {} : { admittedOperations: mode === 'wrong-list' ? ['write_salesorder','read_order'] : ['read_order','write_salesorder'] }) });
 const target = () => ({ runId: f.request.runId,expectedHead: f.owner.current(f.request.runId)!.headDigest,actor: reviewer,operationKey: first.operation.operationKey,attemptDigest: first.operation.attempt.digest });
 expect(await f.owner.reconcile(target())).toMatchObject({ status: 'indeterminate',failure: 'inspection_unknown',current: { state: 'indeterminate' } }); const other = await anotherReviewed(f); expect(await other.owner.stage(other.request)).toMatchObject({ code: 'stage_conflict' }); expect(await f.owner.activate(currentRequest(f,{ ...f.request,generation: 1,grant: grant('unreleased') }))).toMatchObject({ code: 'invalid_transition' });
 inspect.mockRestore(); expect(await f.owner.reconcile(target())).toMatchObject({ status: 'advanced',record: { inspection: 'effect' },current: { state: 'active' } }); expect(JSON.stringify(f.owner.current(f.request.runId))).not.toContain('INSPECTION-ERROR-CANARY');
});
it.each(['covered', 'baseline', 'contract', 'mapping', 'descriptor', 'missing-mapping', 'missing-baseline'] as const)('new activation refuses %s drift before authority or mutation', async change => {
 const authority = { validate: jest.fn(allow.validate) }; const f = await staged({ authority }); const document = structuredClone(f.fixture.document);
 if (change === 'covered') document.context.title = 'changed';
 if (change === 'baseline') document.history.baselines[0].digest = 'a'.repeat(64);
 if (change === 'contract') document.technical.objects[0].keyFields.push('changed');
 if (change === 'mapping') document.technical.mappings[0].goldenCases[0].name = 'changed';
 if (change === 'descriptor') document.technical.mappings[0].fieldMappings[0].targetField = 'changed';
 if (change === 'missing-mapping') document.technical.mappings = [];
 if (change === 'missing-baseline') document.history.baselines = [];
 const before = authority.validate.mock.calls.length; const mutation = jest.spyOn(transport,'activate');
 expect(await f.owner.activate({ ...f.request, document })).toMatchObject({ status: 'refused', code: 'stale_revision', current: { state: 'staged' } }); expect(authority.validate).toHaveBeenCalledTimes(before); expect(mutation).not.toHaveBeenCalled();
 // The offline owner authenticates the supplied document, not an external revision service.
 expect(await f.owner.activate(currentRequest(f,f.request))).toMatchObject({ status: 'advanced', current: { state: 'active' } });
 expect(authority.validate).toHaveBeenCalledTimes(before + 1); expect(mutation).toHaveBeenCalledTimes(1);
});
it.each(['removed', 'conditional', 'rejected', 'audience', 'replacement', 'digest'] as const)('revalidates effective acceptance independently of the six digests: %s', async change => {
 const authority = { validate: jest.fn(allow.validate) }; const f = await staged({ authority }); const document = structuredClone(f.fixture.document); const acceptance = document.history.acceptances[0];
 if (change === 'removed') document.history.acceptances = [];
 if (change === 'conditional') acceptance.conditions = [{ id: 'cond_synthetic', statement: 'Unmet synthetic condition' }];
 if (change === 'rejected') acceptance.disposition = 'rejected';
 if (change === 'audience') acceptance.audience = 'external_review';
 if (change === 'replacement') acceptance.id = 'acc_replacement';
 if (change === 'digest') acceptance.audienceDigest = 'a'.repeat(64);
 const mutation = jest.spyOn(transport,'activate'); expect(await f.owner.activate({ ...f.request, document })).toMatchObject({ code: 'acceptance_not_current', current: { state: 'staged' } }); expect(authority.validate).toHaveBeenCalledTimes(1); expect(mutation).not.toHaveBeenCalled();
});
it.each(['resource', 'anchor', 'generation', 'key', 'review', 'binding', 'descriptor'] as const)('asserted %s mismatch refuses before stop and authority', async change => {
 const authority = { validate: jest.fn(allow.validate) }; const f = await staged({ authority });
 const patch = change === 'resource' ? { resource: { ...f.request.resource, version: '2' } } : change === 'anchor' ? { stagedOperationKey: 'a'.repeat(64) } : change === 'generation' ? { generation: 1 } : change === 'key' ? { operationKey: 'a'.repeat(64) } : change === 'review' ? { reviewedDigest: 'a'.repeat(64) } : change === 'binding' ? { bindingDigest: 'a'.repeat(64) } : { descriptorDigest: 'a'.repeat(64) };
 const mutation = jest.spyOn(transport,'activate'); expect(await f.owner.activate({ ...f.request, ...patch })).toMatchObject({ code: 'stage_conflict', current: { state: 'staged' } }); expect(authority.validate).toHaveBeenCalledTimes(1); expect(mutation).not.toHaveBeenCalled();
});
it('stage authority cannot authorize activation; default refusing authority remains fail closed', async () => {
 const f = await staged(); expect(await f.owner.activate({ ...f.request, grant: grant() })).toMatchObject({ code: 'authority_consumed' });
 const adapter = createInertAdapter(world()); const owner = createBridgeCoordinator({ tenant: { tenantRef: 'synthetic-tenant' }, adapter, deps: deps(), killSwitch: { state: () => ({ engaged: false }) } });
 const p = owner.prepare(prepareInput()); if (p.status !== 'advanced') throw Error('prepare');
 const b = advanced(await owner.bind({ runId: p.record.runId, expectedHead: p.current.headDigest, actor: binder, document: prepareInput().document }));
 const r = advanced(await owner.review({ runId: p.record.runId, expectedHead: b.current.headDigest, actor: reviewer, document: prepareInput().document }));
 expect(await owner.activate({ ...f.request, runId: p.record.runId, expectedHead: r.current.headDigest })).toMatchObject({ code: 'invalid_transition' });
});
it.each([false, true])('same/distinct-grant yielding activation race has one effect and one consumed winner (distinct=%s)', async distinct => {
 const waiting = deferred<void>(); const release = deferred<void>(); let activationCalls = 0; const ids: string[] = [];
 const f = await staged({ authority: { validate: async (id, action, digest) => { if (action === 'activate') { activationCalls++; waiting.resolve(); await release.promise; ids.push(id); } return allow.validate(id, action, digest); } } });
 const left = f.owner.activate(f.request); const right = f.owner.activate({ ...f.request, grant: distinct ? grant('activation-2') : f.request.grant }); expect(await Promise.race([waiting.promise.then(() => 'authority'), left.then(() => 'returned')])).toBe('authority'); expect(f.owner.current(f.request.runId)?.state).toBe('staged'); release.resolve();
 const results = await Promise.all([left, right]); expect(results.filter(r => r.status === 'advanced')).toHaveLength(1); expect(results.filter(r => r.status === 'pending' || r.status === 'idempotent')).toHaveLength(1); expect(activationCalls).toBe(2);
 expect(f.owner.current(f.request.runId)?.records.filter(r => r.kind === 'attempt' && r.command === 'activate')).toHaveLength(1);
 const original = results.find(r => r.status === 'advanced'); if (!original || !('operation' in original)) throw Error('winner');
 expect(await f.owner.activate({ ...f.request, grant: grant('third') })).toMatchObject({ status: 'idempotent', operation: { operationKey: original.operation?.operationKey } });
});
it('a distinct losing activation grant remains available to the next conclusive staged lifecycle', async () => {
 const f = await staged({ authority: { validate: async (...args) => { await Promise.resolve(); return allow.validate(...args); } } });
 const pair = await Promise.all([f.owner.activate(f.request),f.owner.activate({ ...f.request,grant: grant('activation-2') })]); const winner = pair.find(result => result.status === 'advanced'); if (!winner || !('operation' in winner) || !winner.operation?.grant) throw Error('winner'); const winningGrant = winner.operation.grant; const losingGrant = winningGrant.id === f.request.grant.id ? grant('activation-2') : f.request.grant;
 advanced(await f.owner.deactivate(cleanupRequest(f,'active'))); const other = await anotherReviewed(f); const s = advanced(await other.owner.stage(other.request)); if (s.record.kind !== 'staged') throw Error('stage');
 const next = { ...other.request,expectedHead: s.current.headDigest,stagedOperationKey: s.record.operationKey,grant: winningGrant }; const mutation = jest.spyOn(transport,'activate'); const before = mutation.mock.calls.length;
 expect(await other.owner.activate(next)).toMatchObject({ code: 'authority_consumed' }); expect(mutation).toHaveBeenCalledTimes(before); expect(await other.owner.activate(currentRequest(other,{ ...next,grant: losingGrant }))).toMatchObject({ status: 'advanced',record: { kind: 'activated',grant: losingGrant } });
});
it('activation replay survives deactivation without reactivating or consuming another grant', async () => {
 const authority = { validate: jest.fn(allow.validate) }; const f = await staged({ authority }); const first = advanced(await f.owner.activate(f.request));
 const cleaned = advanced(await f.owner.deactivate(cleanupRequest(f, 'active'))); const before = f.owner.current(f.request.runId);
 expect(cleaned.current.state).toBe('deactivated'); expect(await f.owner.activate({ ...f.request, grant: grant('new') })).toMatchObject({ status: 'idempotent', record: first.record, current: before }); expect(authority.validate).toHaveBeenCalledTimes(2); expect(f.owner.current(f.request.runId)).toEqual(before);
});
it.each(['failure','mutate-throw','malformed','list','fake-success','seal'] as const)('activation %s has a genuine uncertain attempt, action-specific inspection and explicit successor only on no effect', async mode => {
 const base = deps(); let failSeal = false; const f = await staged({ authoring: { newId: base.newId, now: () => failSeal ? 'invalid' : base.now() } });
 const seam = jest.spyOn(transport,'activate').mockImplementation(async effect => {
  if (mode === 'failure') return { ok: false };
  if (mode === 'fake-success') return { ok: true, resource: f.request.resource, active: true, admittedOperations: ['read_order','write_salesorder'] };
  const result = effect(); if (mode === 'mutate-throw') throw Error('ACTIVATION-ERROR-CANARY');
  if (mode === 'malformed') return { ok: true, payload: 'ACTIVATION-ERROR-CANARY' };
  if (mode === 'list') return { ok: true, resource: f.request.resource, active: true, admittedOperations: ['write_salesorder','read_order'] };
  if (mode === 'seal') failSeal = true; return result;
 });
 const first = await f.owner.activate(f.request); expect(first.status).toBe('indeterminate'); if (first.status !== 'indeterminate') throw Error('uncertain'); const op = first.operation; failSeal = false;
 const recovered = await f.owner.reconcile({ runId: f.request.runId, expectedHead: f.owner.current(f.request.runId)!.headDigest, actor: reviewer, operationKey: op.operationKey, attemptDigest: op.attempt.digest });
 const noEffect = mode === 'failure' || mode === 'fake-success';
 expect(recovered).toMatchObject({ status: 'advanced', record: { kind: 'reconciled', inspection: noEffect ? 'no_effect' : 'effect' }, current: { state: noEffect ? 'staged' : 'active' } }); expect(seam).toHaveBeenCalledTimes(1);
 const beforeReplay = f.owner.current(f.request.runId); const replayed = await f.owner.activate({ ...f.request, grant: grant('old-replay') });
 expect(replayed).toMatchObject({ status: 'idempotent',record: recovered.status === 'advanced' ? recovered.record : undefined,operation: { operationKey: op.operationKey,status: 'completed' },current: beforeReplay });
 expect(f.owner.current(f.request.runId)).toEqual(beforeReplay); expect(seam).toHaveBeenCalledTimes(1); seam.mockRestore();
 if (noEffect) expect(replayed).toMatchObject({ record: { kind: 'reconciled',inspection: 'no_effect',resultingState: 'staged' },current: { state: 'staged' } });
 if (noEffect) {
  const blocked = await anotherReviewed(f); expect(await blocked.owner.stage(blocked.request)).toMatchObject({ code: 'stage_conflict' });
  expect(await f.owner.activate(currentRequest(f,{ ...f.request, generation: 2, grant: grant('skip') }))).toMatchObject({ code: 'stage_conflict' });
  expect(await f.owner.activate(currentRequest(f,{ ...f.request, generation: 1 }))).toMatchObject({ code: 'authority_consumed' });
  const next = currentRequest(f,{ ...f.request, generation: 1, grant: grant('next-1') }); const pair = await Promise.all([f.owner.activate(next),f.owner.activate({ ...next, grant: grant('next-2') })]); expect(pair.filter(r => r.status === 'advanced')).toHaveLength(1); expect(pair.filter(r => r.status === 'pending' || r.status === 'idempotent')).toHaveLength(1);
 } else expect(await f.owner.activate(currentRequest(f,{ ...f.request, generation: 1, grant: grant('unused-successor') }))).toMatchObject({ code: 'already_active' });
 expect(JSON.stringify(f.owner.current(f.request.runId))).not.toContain('ACTIVATION-ERROR-CANARY'); expect(verifyRunChain(f.owner.current(f.request.runId)!.records)).toMatchObject({ ok: true });
});
it.each(['newId','now','malformed-now'] as const)('activation precommit %s failure preserves all state and the same grant remains usable', async fault => {
 const base = deps(); let armed = false; const f = await staged({ authoring: { newId: p => { if (armed && fault === 'newId') throw Error('PRECOMMIT-CANARY'); return base.newId(p); }, now: () => { if (armed && fault === 'now') throw Error('PRECOMMIT-CANARY'); return armed && fault === 'malformed-now' ? 'bad' : base.now(); } } });
 const before = f.owner.current(f.request.runId); const seam = jest.spyOn(transport,'activate'); armed = true; await expect(f.owner.activate(f.request)).rejects.toBeInstanceOf(BridgePrecommitError); armed = false; expect(f.owner.current(f.request.runId)).toEqual(before); expect(seam).not.toHaveBeenCalled(); expect(await f.owner.activate(f.request)).toMatchObject({ status: 'advanced' });
});
it('activation checks the final stop after authoring without consuming a losing grant', async () => {
 let armed = false; let stops = 0; const f = await staged({ killSwitch: { state: () => ({ engaged: armed && ++stops === 2 }) } }); armed = true;
 expect(await f.owner.activate(f.request)).toMatchObject({ code: 'kill_switch_engaged' }); armed = false; expect(await f.owner.activate(currentRequest(f,f.request))).toMatchObject({ status: 'advanced' });
});
it.each([false,true])('cleanup fences delayed activation effects and results (effect first=%s)', async effectFirst => {
 const f = await staged({ authority: { validate: async (...args) => { await Promise.resolve(); return allow.validate(...args); } } }); const entered = deferred<void>(); const reply = deferred<unknown>(); let oldEffect!: () => unknown; let effectCount = 0; let result: unknown;
 jest.spyOn(transport,'activate').mockImplementation(async effect => { oldEffect = () => { const value = effect(); effectCount++; return value; }; if (effectFirst) result = oldEffect(); entered.resolve(); return reply.promise; });
 const pending = f.owner.activate(f.request); await entered.promise; const op = f.owner.current(f.request.runId)!.records.find(r => r.kind === 'attempt' && r.command === 'activate'); if (op?.kind !== 'attempt') throw Error('attempt');
 const cleaned = await f.owner.deactivate({ ...cleanupRequest(f), priorState: 'unresolved', predecessor: { operationKey: op.operationKey, attemptDigest: op.digest } });
 expect(cleaned).toMatchObject({ status: 'advanced', record: { kind: 'deactivated' }, current: { state: 'deactivated' } }); expect(() => oldEffect()).toThrow('dispatch_not_admitted'); const before = f.owner.current(f.request.runId); reply.resolve(effectFirst ? result : { ok: false }); await pending; expect(f.owner.current(f.request.runId)).toEqual(before); expect(effectCount).toBe(effectFirst ? 1 : 0);
 expect(await f.adapter.inspect(op.operationKey)).toEqual(effectFirst ? { status: 'effect', resource: f.request.resource, active: true, admittedOperations: ['read_order','write_salesorder'] } : { status: 'no_effect' });
});
it('explicit activation facade has the same brand and tenant nondisclosure boundary', async () => {
 const f = await staged(); const before = f.owner.current(f.request.runId); const spy = { describe: jest.fn(), activate: jest.fn() };
 for (const patch of [{}, { runId: 'unknown' }, { tenantRef: 'wrong' }]) expect(await activateRun({ ...f.request, ...patch }, spy, f.owner)).toEqual({ status: 'refused', code: 'live_adapter_not_admitted' });
 expect(await activateRun(f.request, createInertAdapter(world()), f.owner)).toEqual({ status: 'refused', code: 'run_not_admitted' }); expect(f.owner.current(f.request.runId)).toEqual(before); expect(spy.describe).not.toHaveBeenCalled(); expect(spy.activate).not.toHaveBeenCalled();
});

it('revokes deferred activation during inspection, commits no effect before one successor, and replays the old key afterward', async () => {
 const authority = { validate: jest.fn(async (...args: Parameters<typeof allow.validate>) => { await Promise.resolve(); return allow.validate(...args); }) };
 const f = await staged({ authority }); const entered = deferred<void>(); const reply = deferred<unknown>(); let oldEffect!: () => unknown;
 const dispatch = jest.spyOn(transport,'activate').mockImplementation(async effect => { oldEffect = effect; entered.resolve(); return reply.promise; });
 const pending = f.owner.activate(f.request); await entered.promise;
 const attempt = f.owner.current(f.request.runId)!.records.find(record => record.kind === 'attempt' && record.command === 'activate');
 if (attempt?.kind !== 'attempt') throw Error('activation attempt');
 const target = () => ({ runId: f.request.runId, expectedHead: f.owner.current(f.request.runId)!.headDigest, actor: reviewer, operationKey: attempt.operationKey, attemptDigest: attempt.digest });
 const inspecting = deferred<void>(); const inspection = deferred<unknown>(); let read!: () => unknown;
 const inspect = jest.spyOn(transport,'inspect').mockImplementation(async value => { read = value; inspecting.resolve(); return inspection.promise; });
 const recovery = f.owner.reconcile(target()); await inspecting.promise;
 expect(() => oldEffect()).toThrow('dispatch_not_admitted');
 expect(await f.owner.activate(currentRequest(f,{ ...f.request, generation: 1, grant: grant('before-commit') }))).toMatchObject({ code: 'invalid_transition' });
 expect(dispatch).toHaveBeenCalledTimes(1);
 inspection.resolve(read()); expect(await recovery).toMatchObject({ status: 'indeterminate' }); inspect.mockRestore();
 const recovered = advanced(await f.owner.reconcile(target()));
 expect(recovered.record).toMatchObject({ kind: 'reconciled', inspection: 'no_effect', resultingState: 'staged' });
 const beforeLateResult = f.owner.current(f.request.runId); reply.resolve({ ok: false }); await pending;
 expect(f.owner.current(f.request.runId)).toEqual(beforeLateResult); dispatch.mockRestore();
 const mutation = jest.spyOn(transport,'activate');
 const next = currentRequest(f,{ ...f.request, generation: 1, grant: grant('fresh-1') });
 const pair = await Promise.all([f.owner.activate(next),f.owner.activate({ ...next, grant: grant('fresh-2') })]);
 const winner = pair.find(result => result.status === 'advanced');
 if (!winner || !('operation' in winner) || !winner.operation?.grant) throw Error('successor winner');
 expect(pair.filter(result => result.status === 'advanced')).toHaveLength(1);
 expect(pair.filter(result => result.status === 'pending' || result.status === 'idempotent')).toHaveLength(1);
 expect(winner.record).toMatchObject({ kind: 'activated', resource: f.request.resource }); expect(mutation).toHaveBeenCalledTimes(1);
 expect(() => oldEffect()).toThrow('dispatch_not_admitted');
 const current = f.owner.current(f.request.runId); const validations = authority.validate.mock.calls.length;
 expect(await f.owner.activate({ ...f.request, grant: grant('unused-old-replay') })).toMatchObject({ status: 'idempotent', record: recovered.record, operation: { operationKey: attempt.operationKey, generation: 0 }, current });
 expect(f.owner.current(f.request.runId)).toEqual(current); expect(authority.validate).toHaveBeenCalledTimes(validations); expect(mutation).toHaveBeenCalledTimes(1);
 const losingGrant = winner.operation.grant.id === next.grant.id ? grant('fresh-2') : next.grant;
 advanced(await f.owner.deactivate(cleanupRequest(f,'active')));
 const other = await anotherReviewed(f); const stagedNext = advanced(await other.owner.stage(other.request)); if (stagedNext.record.kind !== 'staged') throw Error('next stage');
 expect(await other.owner.activate({ ...other.request, expectedHead: stagedNext.current.headDigest, stagedOperationKey: stagedNext.record.operationKey, grant: losingGrant })).toMatchObject({ status: 'advanced', record: { kind: 'activated', grant: losingGrant } });
 expect(verifyRunChain(f.owner.current(f.request.runId)!.records)).toMatchObject({ ok: true });
});
