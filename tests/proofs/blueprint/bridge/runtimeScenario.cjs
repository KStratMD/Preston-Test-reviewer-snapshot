'use strict';
const { createBridgeCoordinator, createInertAdapter, verifyRunChain } = require('../../../../src/blueprint/bridge');
const transport = require('../../../../src/blueprint/bridge/transport');
const { readyEngagement, prepareInput, CANARY: UNMAPPED, PASSTHROUGH } = require('../../../unit/blueprint/bridge/readyEngagement');
const { world, binder, reviewer, allow, released, grant } = require('../../../unit/blueprint/bridge/o2Fixture');
const { deps } = require('../../../unit/blueprint/bridge/deps');
const WORLD_CANARY = 'P5-PROOF-WORLD-SYNTHETIC-CANARY';
const ERROR_CANARY = 'P5-PROOF-ADAPTER-ERROR-CANARY';
const OBSERVATION_CANARY = 'P5-PROOF-OBSERVATION-CANARY';
function advanced(value,kind) {
 if (value?.status !== 'advanced' || value.record?.kind !== kind) throw new Error('P5_PROOF_ASSERTION_FAILED');
 return value;
}
async function staged(start) {
 const fixture = readyEngagement(); const seed = world();
 seed.systems[0].entities[0].payload = { synthetic: WORLD_CANARY };
 const adapter = createInertAdapter(seed);
 const owner = createBridgeCoordinator({ tenant: { tenantRef: 'synthetic-tenant' }, adapter, deps: deps(start), authority: allow, killSwitch: released });
 const prepared = advanced(owner.prepare(prepareInput(fixture)),'prepared');
 const base = { runId: prepared.record.runId, expectedHead: prepared.current.headDigest, actor: binder, document: fixture.document };
 const bound = advanced(await owner.bind(base),'bound');
 const reviewed = advanced(await owner.review({ ...base, expectedHead: bound.current.headDigest, actor: reviewer }),'reviewed');
 const request = { ...base, actor: reviewer, expectedHead: reviewed.current.headDigest, reviewedDigest: reviewed.record.digest,
  descriptorDigest: prepared.record.descriptorDigest, bindingDigest: bound.record.bindingDigest,
  resource: { identity: 'config_' + bound.record.bindingDigest, version: '1' }, generation: 0, grant: grant('stage-' + start) };
 const result = advanced(await owner.stage(request),'staged');
 return { owner, fixture, states: [prepared.current.state,bound.current.state,reviewed.current.state,result.current.state], request: { ...request, expectedHead: result.current.headDigest, stagedOperationKey: result.record.operationKey, grant: grant('activate-' + start) } };
}
function noCanary(fixture) {
 const run = fixture.owner.current(fixture.request.runId);
 if (!run || !verifyRunChain(run.records).ok || [UNMAPPED,PASSTHROUGH,WORLD_CANARY,ERROR_CANARY,OBSERVATION_CANARY].some(value => JSON.stringify(run).includes(value))) throw new Error('P5_PROOF_ASSERTION_FAILED');
}
async function run(guard,nonce) {
 if (typeof nonce !== 'string' || !/^[a-f0-9]{64}$/.test(nonce)) throw new Error('P5_PROOF_ASSERTION_FAILED');
 guard.proveControls();
 const f = await staged(800);
 const activation = advanced(await f.owner.activate(f.request),'activated');
 const observation = { runId: f.request.runId, expectedHead: activation.current.headDigest, actor: reviewer, document: f.fixture.document };
 const originalObserve = transport.collectObservations; let injectedObservations = 0;
 try {
  transport.collectObservations = async () => { injectedObservations++; return { counts: { succeeded: 1, failed: 0, unknown: 0 }, payload: OBSERVATION_CANARY }; };
  const refused = await f.owner.observe(observation);
  if (refused.status !== 'refused' || refused.code !== 'adapter_result_invalid' || injectedObservations !== 1) throw new Error('P5_PROOF_ASSERTION_FAILED');
 } finally { transport.collectObservations = originalObserve; }
 const observed = advanced(await f.owner.observe({ ...observation, expectedHead: f.owner.current(f.request.runId).headDigest }),'observed');
 if (observed.current.state !== 'active' || observed.record.counts === undefined) throw new Error('P5_PROOF_ASSERTION_FAILED');
 const cleanup = { runId: f.request.runId, expectedHead: observed.current.headDigest, actor: reviewer, resource: f.request.resource,
  stagedOperationKey: f.request.stagedOperationKey, generation: 0, priorState: 'active', reason: 'Synthetic cleanup', grant: null };
 const stopped = advanced(await f.owner.deactivate(cleanup),'deactivated');
 const after = advanced(await f.owner.observe({ ...observation, expectedHead: stopped.current.headDigest }),'observed');
 if (after.current.state !== 'deactivated') throw new Error('P5_PROOF_ASSERTION_FAILED');
 noCanary(f);
 const failed = await staged(1800); const originalActivate = transport.activate;
 try {
  transport.activate = async () => { throw new Error(ERROR_CANARY); };
  const result = await failed.owner.activate(failed.request);
  if (result.status !== 'indeterminate') throw new Error('P5_PROOF_ASSERTION_FAILED');
 } finally { transport.activate = originalActivate; }
 noCanary(failed);
 const controls = guard.proveControls();
 return { schemaVersion: 1, nonce, controls, states: [...f.states,activation.current.state,after.current.state], canariesAbsent: true };
}
module.exports = Object.freeze({ run });
