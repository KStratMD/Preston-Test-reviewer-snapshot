import { bindRun, createBridgeCoordinator, createInertAdapter, verifyRunChain, BridgePrecommitError } from '../../../../src/blueprint/bridge';
import { recomputeUpstream, sameUpstream } from '../../../../src/blueprint/bridge/admission';
import * as transport from '../../../../src/blueprint/bridge/transport';
import { actor, prepareInput } from './readyEngagement';
import { setup, bound, reviewed, staged, active, advanced, anotherReviewed, cleanupRequest, world, binder, reviewer, currentRequest, released, grant, allow, deferred } from './o2Fixture';
import { deps } from './deps';

const actualStates = ['prepared','bound','reviewed','staging_pending','staged','activation_pending','active','deactivation_pending','indeterminate','deactivated','withdrawn'] as const;
async function atState(state: typeof actualStates[number]) {
 const f = setup(); let finish = async () => {}; const common = () => ({ runId: f.request.runId, expectedHead: f.owner.current(f.request.runId)!.headDigest, actor: reviewer, document: f.fixture.document });
 let stageRequest: Record<string, unknown> = { ...common(), reviewedDigest: 'a'.repeat(64), descriptorDigest: f.prepared.record.descriptorDigest, bindingDigest: 'a'.repeat(64), resource: { identity: 'absent', version: '1' }, generation: 0, grant: grant() };
 let activationRequest: Record<string, unknown> = { ...stageRequest, stagedOperationKey: 'a'.repeat(64), grant: grant('matrix-activate') };
 const cleanup = () => ({ runId: f.request.runId, expectedHead: common().expectedHead, actor: reviewer, resource: stageRequest.resource, stagedOperationKey: activationRequest.stagedOperationKey, generation: 0, priorState: state === 'active' || state === 'deactivation_pending' || state === 'deactivated' ? 'active' : 'staged', reason: 'Matrix cleanup', grant: null as null });
 const hold = async (action: 'stage' | 'activate' | 'deactivate', input: unknown) => {
  const entered = deferred<void>(); const reply = deferred<unknown>(); const seam = jest.spyOn(transport, action === 'stage' ? 'stageInactive' : action).mockImplementation(async () => { entered.resolve(); return reply.promise; });
  const pending = f.owner[action](input); await entered.promise; finish = async () => { reply.resolve({ ok: false }); await pending; seam.mockRestore(); };
 };
 if (state === 'withdrawn') advanced(await f.owner.withdraw({ runId: f.request.runId, expectedHead: common().expectedHead, actor: reviewer, reason: 'Matrix withdrawal' }));
 else if (state !== 'prepared') {
  const b = advanced(await f.owner.bind({ ...common(), actor: binder })); if (b.record.kind !== 'bound') throw Error('bound');
  if (state !== 'bound') {
   const r = advanced(await f.owner.review(common()));
   stageRequest = { ...common(), reviewedDigest: r.record.digest, descriptorDigest: f.prepared.record.descriptorDigest, bindingDigest: b.record.bindingDigest, resource: { identity: `config_${b.record.bindingDigest}`, version: '1' }, generation: 0, grant: grant() };
   if (state === 'staging_pending') await hold('stage', stageRequest);
   else if (state !== 'reviewed') {
    const s = advanced(await f.owner.stage(stageRequest)); if (s.record.kind !== 'staged') throw Error('stage');
    activationRequest = { ...stageRequest, ...common(), stagedOperationKey: s.record.operationKey, grant: grant('matrix-activate') };
    if (state === 'activation_pending') await hold('activate', activationRequest);
    else if (state === 'indeterminate') { const seam = jest.spyOn(transport,'activate').mockResolvedValue({ ok: false }); expect(await f.owner.activate(activationRequest)).toMatchObject({ status: 'indeterminate' }); seam.mockRestore(); }
    else if (state !== 'staged') {
     advanced(await f.owner.activate(activationRequest));
     if (state === 'deactivation_pending') await hold('deactivate', cleanup());
     else if (state === 'deactivated') advanced(await f.owner.deactivate(cleanup()));
    }
   }
  }
 }
 expect(f.owner.current(f.request.runId)?.state).toBe(state);
 return { ...f, common, stageRequest, activationRequest, cleanup, finish };
}
const actualMatrix = {
 prepared: ['invalid_transition','invalid_transition','invalid_transition'], bound: ['invalid_transition','invalid_transition','invalid_transition'], reviewed: ['invalid_transition','invalid_transition','invalid_transition'], staging_pending: ['invalid_transition','invalid_transition','invalid_transition'],
 staged: ['advanced','invalid_transition','advanced'], activation_pending: ['already_active','advanced','invalid_transition'], active: ['already_active','advanced','advanced'], deactivation_pending: ['invalid_transition','advanced','stage_conflict'], indeterminate: ['invalid_transition','advanced','invalid_transition'], deactivated: ['invalid_transition','advanced','invalid_transition'], withdrawn: ['invalid_transition','invalid_transition','invalid_transition'],
} as const;
const actualCells = actualStates.flatMap(state => (['activate','observe','deactivate'] as const).map((command,index) => ({ state, command, want: actualMatrix[state][index] })));
it.each(actualCells)('actual O3 matrix $state/$command => $want', async ({ state, command, want }) => {
 const f = await atState(state); const read = jest.spyOn(transport,'resolveBinding'); read.mockClear(); const mutation = jest.spyOn(transport,command === 'observe' ? 'collectObservations' : command); const beforeMutations = mutation.mock.calls.length;
 try {
  const request = command === 'activate' ? { ...f.activationRequest, ...f.common(), generation: ['activation_pending','active','deactivation_pending','indeterminate','deactivated','withdrawn'].includes(state) ? 1 : 0 } : command === 'observe' ? f.common() : { ...f.cleanup(), reason: 'Nonmatching matrix cleanup', ...(state === 'deactivated' ? { generation: 1 } : {}) };
  const result = await f.owner[command](request); expect(result).toMatchObject(want === 'advanced' ? { status: 'advanced' } : { status: 'refused', code: want });
  if (want !== 'advanced') { expect(mutation).toHaveBeenCalledTimes(beforeMutations); expect(read).not.toHaveBeenCalled(); }
  expect(verifyRunChain(f.owner.current(f.request.runId)!.records)).toMatchObject({ ok: true });
 } finally { await f.finish(); }
});
it.each(['activation_pending','active','deactivation_pending','deactivated'] as const)('real bind-on-%s refuses before reads; original stage replay retains the authoritative head', async state => {
 const f = await atState(state); const read = jest.spyOn(transport,'resolveBinding'); read.mockClear();
 try {
  expect(await f.owner.bind(f.common())).toMatchObject({ status: 'refused', code: 'invalid_transition' }); expect(read).not.toHaveBeenCalled(); const before = f.owner.current(f.request.runId);
  expect(await f.owner.stage(f.stageRequest)).toMatchObject({ status: 'idempotent', current: before }); expect(f.owner.current(f.request.runId)).toEqual(before);
  if (state !== 'activation_pending') expect(await f.owner.activate(f.activationRequest)).toMatchObject({ status: 'idempotent', current: before }); else expect(await f.owner.activate(f.activationRequest)).toMatchObject({ status: 'pending', current: before });
 } finally { await f.finish(); }
});
it('recurring cross-run identity/version has globally distinct lifecycle keys, isolated history and no early lease release', async () => {
 const base = deps(); let failSeal = false; const authority = { validate: jest.fn(allow.validate) }; const f = await staged({ authority, authoring: { newId: base.newId, now: () => failSeal ? 'invalid' : base.now() } }); const other = await anotherReviewed(f);
 const blocked = async () => { const calls = authority.validate.mock.calls.length; expect(await other.owner.stage(currentRequest(other,other.request))).toMatchObject({ code: 'stage_conflict' }); expect(authority.validate).toHaveBeenCalledTimes(calls); };
 await blocked(); const activation = advanced(await f.owner.activate(f.request)); await blocked();
 const seam = jest.spyOn(transport,'deactivate').mockImplementation(async effect => { const result = effect(); failSeal = true; return result; }); const cleanup = await f.owner.deactivate(cleanupRequest(f,'active')); expect(cleanup).toMatchObject({ status: 'indeterminate', current: { state: 'deactivation_pending' } }); failSeal = false; seam.mockRestore(); await blocked();
 if (cleanup.status !== 'indeterminate') throw Error('cleanup');
 const recovered = advanced(await f.owner.reconcile({ runId: f.request.runId, expectedHead: f.owner.current(f.request.runId)!.headDigest, actor: reviewer, operationKey: cleanup.operation.operationKey, attemptDigest: cleanup.operation.attempt.digest })); expect(recovered.current.state).toBe('deactivated');
 const s = advanced(await other.owner.stage(currentRequest(other,other.request))); if (s.record.kind !== 'staged') throw Error('stage'); expect(s.record.operationKey).not.toBe(f.staged.operationKey); const next = { ...other.request, expectedHead: s.current.headDigest, stagedOperationKey: s.record.operationKey, grant: f.request.grant };
 expect(await other.owner.activate(next)).toMatchObject({ code: 'authority_consumed' }); const b = advanced(await other.owner.activate(currentRequest(other,{ ...next, grant: grant('activate-next-run') })));
 expect(b.operation?.operationKey).not.toBe(activation.operation?.operationKey); expect(b.operation?.resource).toEqual(activation.operation?.resource);
 expect(f.owner.lookupOperation(f.request.runId,b.operation!.operationKey)).toBeUndefined(); expect(f.owner.lookupOperation(other.request.runId,activation.operation!.operationKey)).toBeUndefined();
 const beforeB = other.owner.current(other.request.runId); expect(await f.owner.activate(f.request)).toMatchObject({ status: 'idempotent', operation: { operationKey: activation.operation!.operationKey }, current: { state: 'deactivated' } }); expect(other.owner.current(other.request.runId)).toEqual(beforeB);
 const observation = advanced(await f.owner.observe({ runId: f.request.runId, expectedHead: f.owner.current(f.request.runId)!.headDigest, actor: reviewer, document: f.fixture.document })); expect(observation.record).toMatchObject({ kind: 'observed', counts: { succeeded: 0, failed: 0, unknown: 0 }, coverageGaps: ['configuration_version_unknown','zero_observations'] }); expect(observation.record).not.toHaveProperty('configurationVersionRef');
 expect(await f.adapter.inspect(activation.operation!.operationKey)).toEqual({ status: 'effect', resource: f.request.resource, active: true, admittedOperations: ['read_order','write_salesorder'] }); expect(verifyRunChain(observation.current.records)).toMatchObject({ ok: true }); expect(verifyRunChain(b.current.records)).toMatchObject({ ok: true });
});

it('binds, reviews and withdraws real commands with a valid ownership chain and no runtime permission', async () => {
 const f = await reviewed(); const current = f.owner.current(f.request.runId)!;
 expect(current.state).toBe('reviewed');
 expect(f.bound.ownershipCoverage).toEqual([{ operation: 'read_order', policyRef: 'policy-source' }, { operation: 'write_salesorder', policyRef: 'policy-target' }]);
 expect(f.reviewed).toMatchObject({ preparedDigest: f.prepared.record.digest, boundDigest: f.bound.digest, permissionStatement: 'Review grants no runtime permission' });
 expect(verifyRunChain(current.records)).toMatchObject({ ok: true });
 const result = await f.owner.withdraw({ runId: f.request.runId, expectedHead: current.headDigest, actor: reviewer, reason: 'Synthetic cleanup' });
 expect(result).toMatchObject({ status: 'advanced', record: { kind: 'withdrawn' }, current: { state: 'withdrawn' } });
 expect(verifyRunChain(f.owner.current(f.request.runId)!.records)).toMatchObject({ ok: true });
});
it('default ports cannot bind even a resolved world while stop is engaged', async () => {
 const adapter = createInertAdapter(world()); const owner = createBridgeCoordinator({ tenant: { tenantRef: 'synthetic-tenant' }, adapter, deps: deps() });
 const p = owner.prepare(prepareInput()); if (p.status !== 'advanced') throw Error('prepare');
 const response = owner.bind({ runId: p.record.runId, expectedHead: p.current.headDigest, actor: binder, document: prepareInput().document });
 expect(response).toBeInstanceOf(Promise);
 expect(await response).toMatchObject({ status: 'refused', code: 'kill_switch_engaged', record: { kind: 'refused' } });
 expect(owner.current(p.record.runId)?.state).toBe('prepared');
});
it('each adapter has one attached owner and equal seed objects make independent worlds', () => {
 const seed = world(); const adapter = createInertAdapter(seed); const first = createBridgeCoordinator({ tenant: { tenantRef: 'synthetic-tenant' }, adapter, deps: deps() });
 expect(() => createBridgeCoordinator({ tenant: { tenantRef: 'synthetic-tenant' }, adapter, deps: deps() })).toThrow('bridge_configuration_invalid');
 expect(first.prepare(prepareInput()).status).toBe('advanced');
 expect(() => createBridgeCoordinator({ tenant: { tenantRef: 'synthetic-tenant' }, adapter: createInertAdapter(seed), deps: deps() })).not.toThrow();
});
it('invalid configuration leaves the adapter unattached and errors contain no input', () => {
 const adapter = createInertAdapter(world());
 expect(() => createBridgeCoordinator({ tenant: { tenantRef: '' }, adapter, deps: deps() })).toThrow('bridge_configuration_invalid');
 expect(() => createBridgeCoordinator({ tenant: { tenantRef: 'synthetic-tenant' }, adapter, deps: deps() })).not.toThrow();
});
it('detaches the seed and rejects ambiguous operation refs across entities', async () => {
 const seed = world(); const f = setup({ seed }); seed.systems![0].entities[0].policyRef = 'changed';
 expect(await f.owner.bind(f.request)).toMatchObject({ status: 'advanced', record: { ownershipCoverage: expect.arrayContaining([{ operation: 'read_order', policyRef: 'policy-source' }]) } });
 const duplicate = world(); duplicate.systems![1].entities[0].operations = ['read_order'];
 expect(() => createInertAdapter(duplicate)).toThrow('inert_world_invalid');
});
it.each(['existing', 'wrong-tenant', 'unknown'])('unbranded %s input refuses before reads without disclosure', async kind => {
 const f = setup(); const before = f.owner.current(f.request.runId); const read = jest.spyOn(transport, 'resolveBinding');
 const spy = { describe: jest.fn(() => ({ kind: 'inert' })), resolveBinding: jest.fn() };
 const request = { ...f.request, ...(kind === 'wrong-tenant' ? { tenantRef: 'wrong' } : kind === 'unknown' ? { runId: 'unknown' } : {}) };
 expect(await bindRun(request, spy, f.owner)).toEqual({ status: 'refused', code: 'live_adapter_not_admitted' });
 expect(read).not.toHaveBeenCalled(); expect(spy.describe).not.toHaveBeenCalled(); expect(f.owner.current(f.request.runId)).toEqual(before);
});
it('different branded adapter, wrong tenant and unknown run have identical fixed envelopes before reads', async () => {
 const f = setup(); const before = f.owner.current(f.request.runId); const read = jest.spyOn(transport, 'resolveBinding');
 const expected = { status: 'refused', code: 'run_not_admitted' };
 expect(await bindRun(f.request, createInertAdapter(world()), f.owner)).toEqual(expected);
 expect(await f.owner.bind({ ...f.request, tenantRef: 'wrong' })).toEqual(expected);
 expect(await f.owner.bind({ ...f.request, runId: 'unknown' })).toEqual(expected);
 expect(read).not.toHaveBeenCalled(); expect(f.owner.current(f.request.runId)).toEqual(before);
});
it('strict shape and operator authentication preflight occur before identity', async () => {
 const f = setup(); const before = f.owner.current(f.request.runId);
 for (const extra of [{ actor: { ...binder, authentication: 'verified' } }, { technicalChecks: {} }, { authorityDecision: { ok: true } }, { record: f.prepared.record }]) {
  expect(await bindRun({ ...f.request, runId: 'unknown', ...extra }, {}, f.owner)).toEqual({ status: 'refused', code: 'bounds_exceeded' });
 }
 expect(f.owner.current(f.request.runId)).toEqual(before);
});
it.each(['unresolved', 'missing-policy', 'no-policy'] as const)('bind %s refuses canonically without effects or grant use', async kind => {
 const seed = world();
 if (kind === 'unresolved') seed.systems![0].entities[0].ref = 'missing';
 else if (kind === 'no-policy') seed.systems![0].entities[0].noPolicyDeclared = true;
 else delete seed.systems![0].entities[0].policyRef;
 const f = setup({ seed });
 expect(await f.owner.bind(f.request)).toMatchObject({ status: 'refused', code: kind === 'unresolved' ? 'binding_unresolved' : 'ownership_coverage_missing' });
 expect(f.owner.current(f.request.runId)?.state).toBe('prepared');
});
it.each(['throw', 'malformed'] as const)('maps %s reads to bounded canonical refusal', async kind => {
 const f = setup(); const seam = jest.spyOn(transport, 'resolveBinding');
 if (kind === 'throw') seam.mockRejectedValue(Error('PAYLOAD-CANARY-READ')); else seam.mockResolvedValue({ status: 'resolved', secret: 'PAYLOAD-CANARY-READ' });
 expect(await f.owner.bind(f.request)).toMatchObject({ status: 'refused', code: kind === 'throw' ? 'adapter_read_failed' : 'adapter_result_invalid' });
 expect(JSON.stringify(f.owner.current(f.request.runId))).not.toContain('PAYLOAD-CANARY-READ');
});
it.each(['preparer', 'binder'])('actual review rejects reviewer equal to %s', async ref => {
 const f = await bound();
 expect(await f.owner.review({ ...f.request, actor: { ...reviewer, ref } })).toMatchObject({ status: 'refused', code: 'self_review' });
 expect(f.owner.current(f.request.runId)?.state).toBe('bound');
});
it.each(['covered', 'baseline', 'contract', 'mapping', 'descriptor', 'missing-mapping', 'missing-baseline'] as const)('recomputes upstream %s before binding/review advancement', async change => {
 const f = change === 'covered' ? setup() : await bound(); const document = structuredClone(f.fixture.document);
 if (change === 'covered') document.context.title = 'changed';
 if (change === 'baseline') document.history.baselines[0].digest = 'a'.repeat(64);
 if (change === 'contract') document.technical.objects[0].keyFields.push('changed');
 if (change === 'mapping') document.technical.mappings[0].goldenCases[0].name = 'changed';
 if (change === 'descriptor') document.technical.mappings[0].fieldMappings[0].targetField = 'changed';
 if (change === 'missing-mapping') document.technical.mappings = [];
 if (change === 'missing-baseline') document.history.baselines = [];
 const result = change === 'covered' ? await f.owner.bind({ ...f.request, document }) : await f.owner.review({ ...f.request, document });
 expect(result).toMatchObject({ status: 'refused', code: 'stale_revision' });
});
it('pure six-digest recomputation catches binding drift without claiming a public mutable seed', async () => {
 const f = await bound(); const { tenantRef, sourceSystemRef, targetSystemRef, sourceEntity, targetEntity, adapterSchemaDigest, ownershipCoverage } = f.bound;
 const binding = { tenantRef, sourceSystemRef, targetSystemRef, sourceEntity, targetEntity, adapterSchemaDigest, ownershipCoverage };
 const actual = recomputeUpstream(f.fixture.document, f.prepared.record, binding)!;
 expect(Object.keys(actual).sort()).toEqual(['baselineDigest', 'bindingDigest', 'contractDigest', 'coveredDigest', 'descriptorDigest', 'mappingDesignDigest']);
 expect(sameUpstream(f.prepared.record, f.bound, actual)).toBe(true);
 const changed = recomputeUpstream(f.fixture.document, f.prepared.record, { ...binding, adapterSchemaDigest: 'a'.repeat(64) })!;
 expect(sameUpstream(f.prepared.record, f.bound, changed)).toBe(false);
});
it.each(['prepared', 'bound', 'reviewed'] as const)('withdraws %s despite drift and engaged stop', async state => {
 let engaged = false; const options = { killSwitch: { state: () => ({ engaged }) } };
 const f = state === 'prepared' ? setup(options) : state === 'bound' ? await bound(options) : await reviewed(options);
 engaged = true;
 expect(await f.owner.withdraw({ runId: f.request.runId, expectedHead: f.request.expectedHead, actor, reason: 'Stale synthetic cleanup' })).toMatchObject({ status: 'advanced', current: { state: 'withdrawn' } });
});
it('races review versus withdraw and refusal versus review by exact expected head', async () => {
 const f = await bound(); const results = await Promise.all([f.owner.review(f.request), f.owner.withdraw({ runId: f.request.runId, expectedHead: f.request.expectedHead, actor: binder, reason: 'cleanup' })]);
 expect(results.filter(r => r.status === 'advanced')).toHaveLength(1);
 expect(results.find(r => r.status === 'refused')).toMatchObject({ code: 'head_conflict' });
 const g = await bound(); const race = await Promise.all([g.owner.review({ ...g.request, actor }), g.owner.review(g.request)]);
 expect(race[0]).toMatchObject({ code: 'self_review' }); expect(race[1]).toMatchObject({ code: 'head_conflict' });
 expect(await g.owner.review(currentRequest(g, g.request))).toMatchObject({ status: 'advanced' });
 expect(await f.owner.review(currentRequest(f, f.request))).toMatchObject({ code: 'invalid_transition' });
});
it('bind rejects bound, reviewed and withdrawn before any read', async () => {
 for (const state of ['bound', 'reviewed', 'withdrawn']) {
  const f = state === 'reviewed' ? await reviewed() : await bound();
  if (state === 'withdrawn') await f.owner.withdraw({ runId: f.request.runId, expectedHead: f.request.expectedHead, actor, reason: 'cleanup' });
  const read = jest.spyOn(transport, 'resolveBinding'); read.mockClear();
  expect(await f.owner.bind(currentRequest(f, { ...setup().request, runId: f.request.runId }))).toMatchObject({ code: 'invalid_transition' });
  expect(read).not.toHaveBeenCalled(); read.mockRestore();
 }
});
it('refuses stop accessors and thenables without probing getters and never leaks exceptions', async () => {
 const getter = jest.fn(() => { throw Error('STOP-CANARY'); });
 for (const state of [() => Object.defineProperty({}, 'engaged', { enumerable: true, get: getter }), () => Object.defineProperty({ engaged: false }, 'then', { enumerable: true, get: getter }), () => ({ engaged: false, then() {} }), () => { throw Error('STOP-CANARY'); }]) {
  const f = setup({ killSwitch: { state } }); expect(await f.owner.bind(f.request)).toMatchObject({ code: 'kill_switch_engaged' });
  expect(JSON.stringify(f.owner.current(f.request.runId))).not.toContain('STOP-CANARY');
 }
 expect(getter).not.toHaveBeenCalled();
});
it('nonenumerable stop accessors and thenables engage without a getter probe', async () => {
 const getter = jest.fn(() => false);
 for (const state of [() => Object.defineProperty({ engaged: false }, 'then', { get: getter }), () => Object.defineProperty({}, 'engaged', { get: getter })]) {
  const f = setup({ killSwitch: { state } }); expect(await f.owner.bind(f.request)).toMatchObject({ code: 'kill_switch_engaged' });
 }
 expect(getter).not.toHaveBeenCalled();
});
it('canonical seed failure uses fixed sanitized construction error', () => {
 const seed = world(); seed.systems![0].entities[0].payload = { constructor: 'SEED-CANARY' };
 expect(() => createInertAdapter(seed)).toThrow('inert_world_invalid');
});
const appendAbortCases = (['bind','review','withdraw','self-review'] as const).flatMap(command => (['newId-throw','now-throw','malformed-now'] as const).map(fault => ({ command, fault })));
it.each(appendAbortCases)('I-2 append $command with $fault rejects fixed precommit error without writes and retries the same command', async ({ command, fault }) => {
 const base = deps(); const canary = 'APPEND-AUTHORING-ERROR-CANARY'; let armed = false; let idCalls = 0; let nowCalls = 0; let failIdAt = 0; let failNowAt = 0;
 const authoring = {
  newId: (prefix: string) => { if (++idCalls === failIdAt && armed && fault === 'newId-throw') throw Error(canary); return base.newId(prefix); },
  now: () => { const fail = ++nowCalls === failNowAt && armed; if (fail && fault === 'now-throw') throw Error(canary); return fail && fault === 'malformed-now' ? canary : base.now(); },
 };
 const f = command === 'review' || command === 'self-review' ? await bound({ authoring }) : setup({ authoring });
 const invoke = () => command === 'withdraw'
  ? f.owner.withdraw({ runId: f.request.runId, expectedHead: f.request.expectedHead, actor, reason: 'Synthetic cleanup after authoring abort' })
  : command === 'self-review' ? f.owner.review({ ...f.request, actor }) : f.owner[command](f.request);
 const before = f.owner.current(f.request.runId); const mutation = jest.spyOn(transport,'stageInactive'); const dispatches = mutation.mock.calls.length;
 failIdAt = idCalls + 1; failNowAt = nowCalls + 1; armed = true;
 let caught: unknown; try { await invoke(); } catch (error) { caught = error; }
 expect(caught).toBeInstanceOf(BridgePrecommitError); expect(Object.isFrozen(caught)).toBe(true); expect(caught).toMatchObject({ name: 'BridgePrecommitError', code: 'precommit_unavailable', message: 'precommit_unavailable' });
 expect(caught).not.toHaveProperty('cause'); expect(JSON.stringify(Object.getOwnPropertyDescriptors(caught))).not.toContain(canary); expect(JSON.stringify(caught)).not.toContain(canary); expect(String(caught)).not.toContain(canary);
 expect(f.owner.current(f.request.runId)).toEqual(before); expect(mutation).toHaveBeenCalledTimes(dispatches);
 armed = false; const retry = await invoke();
 expect(retry).toMatchObject(command === 'self-review' ? { status: 'refused', code: 'self_review', record: { kind: 'refused' }, current: { state: 'bound' } }
  : { status: 'advanced', record: { kind: command === 'bind' ? 'bound' : command === 'review' ? 'reviewed' : 'withdrawn' } });
 expect(f.owner.current(f.request.runId)?.records).toHaveLength(before!.records.length + 1); expect(mutation).toHaveBeenCalledTimes(dispatches);
});
