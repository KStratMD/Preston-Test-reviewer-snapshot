import { verifyRunChain, type BridgeCoordinator, type CommandResult } from '../../../../src/blueprint/bridge';
import * as transport from '../../../../src/blueprint/bridge/transport';
import { active, staged, reviewed, advanced, cleanupRequest, currentRequest, reviewer, allow, deferred, anotherReviewed, grant } from './o2Fixture';
import { deps } from './deps';

function operation(result: Awaited<ReturnType<Awaited<ReturnType<typeof staged>>['owner']['activate']>>) { if (!('operation' in result) || !result.operation) throw Error('operation'); return result.operation; }
const cleanupCompleted = (result: CommandResult) => 'record' in result && (result.record.kind === 'deactivated' || result.record.kind === 'reconciled' && result.record.resultingState === 'deactivated');
async function checkedDeactivate(owner: BridgeCoordinator, input: unknown) {
 const result = await owner.deactivate(input); const completed = cleanupCompleted(result);
 if (!('current' in result) || result.current.state !== 'deactivated') expect(completed).toBe(false);
 if (completed) { expect(result.status).not.toBe('indeterminate'); if ('current' in result) expect(result.current.state).toBe('deactivated'); }
 if (result.status === 'indeterminate') expect(result.operation.status).not.toBe('completed');
 return result;
}
const predecessorCases = (['stage','activate','deactivate-staged','deactivate-active'] as const).flatMap(kind => (['effect','no_effect','unknown'] as const).map(inspection => ({ kind, inspection })));
it.each(predecessorCases)('one cleanup call truthfully recovers $kind/$inspection and dispatches only when resolved', async ({ kind, inspection }) => {
 const f = kind === 'stage' ? await reviewed() : kind === 'deactivate-active' ? await active() : await staged();
 const action = kind === 'stage' ? 'stage' : kind === 'activate' ? 'activate' : 'deactivate';
 const seam = jest.spyOn(transport, action === 'stage' ? 'stageInactive' : action);
 seam.mockImplementation(async effect => { if (inspection === 'effect') { effect(); throw Error('EFFECT-ERROR-CANARY'); } return { ok: false }; });
 const origin = action === 'stage' ? f.request : action === 'activate' ? f.request : cleanupRequest(f as Awaited<ReturnType<typeof staged>>, kind === 'deactivate-active' ? 'active' : 'staged');
 const first = action === 'deactivate' ? await checkedDeactivate(f.owner,origin) : await f.owner[action](origin); expect(first.status).toBe('indeterminate'); const op = operation(first); seam.mockRestore();
 const anchor = action === 'stage' ? op.operationKey : (f as Awaited<ReturnType<typeof staged>>).staged.operationKey;
 const inspect = jest.spyOn(transport, 'inspect'); if (inspection === 'unknown') inspect.mockResolvedValue({ status: 'unknown' });
 const cleanup = jest.spyOn(transport, 'deactivate');
 const request = { runId: f.request.runId, expectedHead: f.owner.current(f.request.runId)!.headDigest, actor: reviewer, resource: f.request.resource, stagedOperationKey: anchor, generation: action === 'deactivate' ? 1 : 0, grant: null as null, reason: 'Recover then clean', priorState: 'unresolved', predecessor: { operationKey: op.operationKey, attemptDigest: op.attempt.digest } };
 const result = await checkedDeactivate(f.owner,request);
 if (inspection === 'unknown') {
  expect(result).toMatchObject({ status: 'indeterminate', failure: 'inspection_unknown', record: { kind: 'reconciled', inspection: 'unknown' }, operation: { operationKey: op.operationKey, status: 'indeterminate' }, current: { state: 'indeterminate' } }); expect(cleanup).not.toHaveBeenCalled();
  const observed = await f.owner.observe({ runId: f.request.runId, expectedHead: f.owner.current(f.request.runId)!.headDigest, actor: reviewer, document: f.fixture.document }); expect(observed).toMatchObject({ status: 'advanced', record: { kind: 'observed', lifecycleStatus: 'indeterminate', coverageGaps: expect.arrayContaining(['uncertain_outcome']) }, current: { state: 'indeterminate' } });
 } else if (action === 'stage' && inspection === 'no_effect' || action === 'deactivate' && inspection === 'effect') {
  expect(result).toMatchObject({ status: 'advanced', record: { kind: 'reconciled', inspection }, operation: { operationKey: op.operationKey, status: 'completed' }, current: { state: action === 'stage' ? 'reviewed' : 'deactivated' } }); expect(cleanup).not.toHaveBeenCalled();
 } else {
  expect(result).toMatchObject({ status: 'advanced', record: { kind: 'deactivated', reason: 'Recover then clean' }, operation: { status: 'completed', grant: null, attempt: { command: 'deactivate' } }, current: { state: 'deactivated' } }); expect(cleanup).toHaveBeenCalledTimes(1);
  const beforeReplay = f.owner.current(f.request.runId); expect(await checkedDeactivate(f.owner,request)).toMatchObject({ status: 'idempotent',current: beforeReplay }); expect(f.owner.current(f.request.runId)).toEqual(beforeReplay); expect(cleanup).toHaveBeenCalledTimes(1);
  if ('operation' in result && result.operation) {
   const settled = { ...cleanupRequest(f as Awaited<ReturnType<typeof staged>>),stagedOperationKey: anchor,generation: request.generation,reason: request.reason,priorState: result.operation.attempt.priorState };
   expect(await checkedDeactivate(f.owner,settled)).toMatchObject({ code: 'stage_conflict' }); expect(cleanup).toHaveBeenCalledTimes(1);
  }
 }
 const run = f.owner.current(f.request.runId)!; const revoke = run.records.find(r => r.kind === 'attempt_outcome' && r.attemptDigest === op.attempt.digest && r.dispatchStatus === 'revoked');
 expect(revoke).toMatchObject({ operationKey: op.operationKey, fenceRef: op.fenceRef, class: 'unknown' }); expect(verifyRunChain(run.records)).toMatchObject({ ok: true }); expect(JSON.stringify(run)).not.toContain('EFFECT-ERROR-CANARY');
 if ('operation' in result && result.operation && result.status === 'indeterminate') expect(result.operation.status).not.toBe('completed');
});
it.each(['newId','now','malformed-now'] as const)('settled cleanup %s failure is a fixed precommit abort with no intent, lease transfer or authority use', async fault => {
 const base = deps(); let armed = false; const f = await active({ authoring: { newId: p => { if (armed && fault === 'newId') throw Error('CLEANUP-PRECOMMIT-CANARY'); return base.newId(p); }, now: () => { if (armed && fault === 'now') throw Error('CLEANUP-PRECOMMIT-CANARY'); return armed && fault === 'malformed-now' ? 'bad' : base.now(); } } });
 const request = cleanupRequest(f,'active'); const before = f.owner.current(f.request.runId); const seam = jest.spyOn(transport,'deactivate'); armed = true; await expect(checkedDeactivate(f.owner,request)).rejects.toMatchObject({ name: 'BridgePrecommitError', code: 'precommit_unavailable', message: 'precommit_unavailable' }); armed = false; expect(f.owner.current(f.request.runId)).toEqual(before); expect(seam).not.toHaveBeenCalled(); expect(await checkedDeactivate(f.owner,request)).toMatchObject({ status: 'advanced' });
});
it.each(['mutate-throw','failure','malformed','wrong-resource','seal'] as const)('cleanup %s preserves journal and resolves without retrying the old effect', async mode => {
 const base = deps(); let failSeal = false; const f = await active({ authoring: { newId: base.newId, now: () => failSeal ? 'invalid' : base.now() } });
 const seam = jest.spyOn(transport, 'deactivate').mockImplementation(async effect => {
  if (mode === 'failure') return { ok: false }; const result = effect();
  if (mode === 'mutate-throw') throw Error('CLEANUP-ERROR-CANARY');
  if (mode === 'malformed') return { ok: true, payload: 'CLEANUP-ERROR-CANARY' };
  if (mode === 'wrong-resource') return { ok: true, active: false, resource: { identity: 'wrong', version: '1' } };
  if (mode === 'seal') failSeal = true; return result;
 });
 const request = cleanupRequest(f, 'active'); const first = await checkedDeactivate(f.owner,request); expect(first.status).toBe('indeterminate'); const op = operation(first); failSeal = false;
 const other = await anotherReviewed(f); expect(await other.owner.stage(other.request)).toMatchObject({ code: 'stage_conflict' });
 const recovered = await f.owner.reconcile({ runId: request.runId, expectedHead: f.owner.current(request.runId)!.headDigest, actor: reviewer, operationKey: op.operationKey, attemptDigest: op.attempt.digest });
 expect(recovered).toMatchObject({ status: 'advanced', record: { kind: 'reconciled', inspection: mode === 'failure' ? 'no_effect' : 'effect' }, current: { state: mode === 'failure' ? 'active' : 'deactivated' } }); expect(seam).toHaveBeenCalledTimes(1);
 const beforeReplay = f.owner.current(request.runId); const replayed = await checkedDeactivate(f.owner,request);
 expect(replayed).toMatchObject({ status: 'idempotent',record: recovered.status === 'advanced' ? recovered.record : undefined,operation: { status: 'completed',attempt: { command: 'deactivate' } },current: beforeReplay });
 expect(cleanupCompleted(replayed)).toBe(mode !== 'failure'); expect(f.owner.current(request.runId)).toEqual(beforeReplay); expect(seam).toHaveBeenCalledTimes(1);
 if (mode === 'failure') expect(replayed).toMatchObject({ record: { kind: 'reconciled',inspection: 'no_effect',resultingState: 'active' },current: { state: 'active' } });
 expect(JSON.stringify(f.owner.current(request.runId))).not.toContain('CLEANUP-ERROR-CANARY');
 seam.mockRestore();
 if (mode === 'failure') {
  const mutation = jest.spyOn(transport,'deactivate');
  expect(await checkedDeactivate(f.owner,{ ...request, expectedHead: f.owner.current(request.runId)!.headDigest, generation: 1 })).toMatchObject({ status: 'advanced', record: { kind: 'deactivated' } });
  const current = f.owner.current(request.runId);
  expect(await checkedDeactivate(f.owner,request)).toMatchObject({ status: 'idempotent', record: recovered.status === 'advanced' ? recovered.record : undefined, operation: { operationKey: op.operationKey, generation: 0 }, current });
  expect(f.owner.current(request.runId)).toEqual(current); expect(mutation).toHaveBeenCalledTimes(1);
 }
 expect(await other.owner.stage(currentRequest(other, other.request))).toMatchObject({ status: 'advanced' });
});
it.each(['outcome','inspection','reconciled','begin'] as const)('cleanup continuation stops truthfully at %s authoring/interference boundary', async boundary => {
 const base = deps(); let armed = false; let calls = 0; let interrupt = () => {};
 const f = await staged({ authoring: { newId: prefix => { if (armed) { calls++; if ((boundary === 'outcome' && calls === 1) || (boundary === 'reconciled' && calls === 2) || (boundary === 'begin' && calls === 3)) { armed = false; interrupt(); throw Error('RECOVERY-AUTHORING-CANARY'); } } return base.newId(prefix); }, now: base.now } });
 jest.spyOn(transport, 'activate').mockResolvedValue({ ok: false }); const first = await f.owner.activate(f.request); const op = operation(first);
 const request = { ...cleanupRequest(f), priorState: 'unresolved', predecessor: { operationKey: op.operationKey, attemptDigest: op.attempt.digest } };
 interrupt = () => { void f.owner.bind({ runId: request.runId, expectedHead: f.owner.current(request.runId)!.headDigest, actor: reviewer, document: f.fixture.document }); };
 if (boundary === 'inspection') jest.spyOn(transport, 'inspect').mockImplementation(async read => { interrupt(); return read(); });
 const cleanup = jest.spyOn(transport, 'deactivate'); armed = true; const result = await checkedDeactivate(f.owner,request); armed = false;
 if (boundary === 'begin') {
  expect(result).toMatchObject({ status: 'advanced', record: { kind: 'reconciled', inspection: 'no_effect' }, operation: { status: 'completed', attempt: { command: 'activate' } }, current: { state: 'staged' } });
  expect(await checkedDeactivate(f.owner,request)).toMatchObject({ code: 'head_conflict' });
  expect(await checkedDeactivate(f.owner,cleanupRequest(f))).toMatchObject({ status: 'advanced', record: { kind: 'deactivated' } });
 } else expect(result).toMatchObject({ status: 'indeterminate', operation: { operationKey: op.operationKey, status: 'indeterminate' } });
 expect(cleanup).toHaveBeenCalledTimes(boundary === 'begin' ? 1 : 0); expect(JSON.stringify(result)).not.toContain('RECOVERY-AUTHORING-CANARY'); expect(verifyRunChain(f.owner.current(request.runId)!.records)).toMatchObject({ ok: true });
});
it('an unresolved request cannot name a completed predecessor and settled form cannot skip activation fencing', async () => {
 const f = await staged(); const gate = deferred<void>(); const reply = deferred<unknown>();
 jest.spyOn(transport,'activate').mockImplementation(async () => { gate.resolve(); return reply.promise; }); const pending = f.owner.activate(f.request); await gate.promise;
 const op = f.owner.current(f.request.runId)!.records.find(r => r.kind === 'attempt' && r.command === 'activate'); if (op?.kind !== 'attempt') throw Error('attempt');
 expect(await checkedDeactivate(f.owner,cleanupRequest(f))).toMatchObject({ code: 'invalid_transition' });
 await f.owner.reconcile({ runId: f.request.runId, expectedHead: f.owner.current(f.request.runId)!.headDigest, actor: reviewer, operationKey: op.operationKey, attemptDigest: op.digest });
 expect(await checkedDeactivate(f.owner,{ ...cleanupRequest(f), priorState: 'unresolved', predecessor: { operationKey: op.operationKey, attemptDigest: op.digest } })).toMatchObject({ code: 'invalid_transition' }); reply.resolve({ ok: false }); await pending;
});
it('cleanup continuation head interference after recovery preserves the external append and returns completed predecessor only', async () => {
 const base = deps(); let armed = false; let calls = 0; let interfere = () => {};
 const f = await staged({ authoring: { newId: p => { if (armed && ++calls === 3) { armed = false; interfere(); } return base.newId(p); }, now: base.now } });
 jest.spyOn(transport,'activate').mockResolvedValue({ ok: false }); const first = await f.owner.activate(f.request); const op = operation(first);
 const request = { ...cleanupRequest(f),priorState: 'unresolved',predecessor: { operationKey: op.operationKey,attemptDigest: op.attempt.digest } };
 let externalHead: string | undefined;
 interfere = () => { void f.owner.bind({ runId: request.runId,expectedHead: f.owner.current(request.runId)!.headDigest,actor: reviewer,document: f.fixture.document }); externalHead = f.owner.current(request.runId)!.headDigest; };
 const effect = jest.spyOn(transport,'deactivate'); armed = true;
 const result = await checkedDeactivate(f.owner,request);
 expect(result).toMatchObject({ status: 'advanced',record: { kind: 'reconciled',inspection: 'no_effect' },operation: { status: 'completed',attempt: { command: 'activate' } },current: { state: 'staged',headDigest: externalHead } });
 expect(effect).not.toHaveBeenCalled(); expect(f.owner.current(request.runId)?.records.at(-1)).toMatchObject({ kind: 'refused',command: 'bind' }); expect(f.owner.current(request.runId)?.records.filter(r => r.kind === 'attempt' && r.command === 'deactivate')).toHaveLength(0);
 expect(await checkedDeactivate(f.owner,request)).toMatchObject({ code: 'head_conflict' }); expect(await checkedDeactivate(f.owner,cleanupRequest(f))).toMatchObject({ status: 'advanced',record: { kind: 'deactivated' } }); expect(verifyRunChain(f.owner.current(request.runId)!.records)).toMatchObject({ ok: true });
});
it.each(['stage-effect','activate-effect','activate-no-effect','cleanup-no-effect-active','cleanup-no-effect-staged'] as const)('completed predecessor %s is returned as advanced when cleanup begin cannot commit', async kind => {
 const base = deps(); let armed = false; let calls = 0;
 const authoring = { newId: (prefix: string) => { if (armed && ++calls === 3) { armed = false; throw Error('BEGIN-AUTHORING-CANARY'); } return base.newId(prefix); },now: base.now };
 const f = kind === 'stage-effect' ? await reviewed({ authoring }) : kind === 'cleanup-no-effect-active' ? await active({ authoring }) : await staged({ authoring });
 const action = kind === 'stage-effect' ? 'stage' : kind.startsWith('activate') ? 'activate' : 'deactivate';
 const seam = jest.spyOn(transport,action === 'stage' ? 'stageInactive' : action).mockImplementation(async effect => { if (kind.endsWith('effect') && !kind.includes('no-effect')) { effect(); throw Error('EFFECT-CANARY'); } return { ok: false }; });
 const origin = action === 'deactivate' ? cleanupRequest(f as Awaited<ReturnType<typeof staged>>,kind.endsWith('active') ? 'active' : 'staged') : f.request; const first = action === 'deactivate' ? await checkedDeactivate(f.owner,origin) : await f.owner[action](origin); if (first.status !== 'indeterminate') throw Error('uncertain'); const op = first.operation; seam.mockRestore();
 const anchor = action === 'stage' ? op.operationKey : (f as Awaited<ReturnType<typeof staged>>).staged.operationKey;
 const request = { runId: f.request.runId,expectedHead: f.owner.current(f.request.runId)!.headDigest,actor: reviewer,resource: f.request.resource,stagedOperationKey: anchor,generation: action === 'deactivate' ? 1 : 0,reason: 'Requested successor cleanup',grant: null as null,priorState: 'unresolved',predecessor: { operationKey: op.operationKey,attemptDigest: op.attempt.digest } };
 const cleanup = jest.spyOn(transport,'deactivate'); armed = true; const result = await checkedDeactivate(f.owner,request); armed = false;
 expect(result).toMatchObject({ status: 'advanced',record: { kind: 'reconciled',inspection: kind.includes('no-effect') ? 'no_effect' : 'effect' },operation: { operationKey: op.operationKey,status: 'completed',generation: op.generation },current: { state: kind === 'activate-effect' || kind === 'cleanup-no-effect-active' ? 'active' : 'staged' } }); expect(cleanup).not.toHaveBeenCalled();
 expect(cleanupCompleted(result)).toBe(false);
 expect(await checkedDeactivate(f.owner,request)).toMatchObject({ code: 'head_conflict' });
 expect(await checkedDeactivate(f.owner,{ runId: request.runId,expectedHead: f.owner.current(request.runId)!.headDigest,actor: reviewer,resource: request.resource,stagedOperationKey: anchor,generation: request.generation,reason: request.reason,grant: null,priorState: kind === 'activate-effect' || kind === 'cleanup-no-effect-active' ? 'active' : 'staged' })).toMatchObject({ status: 'advanced',record: { kind: 'deactivated' } }); expect(verifyRunChain(f.owner.current(request.runId)!.records)).toMatchObject({ ok: true });
});

it.each(['staged', 'active'] as const)('cleans actual %s with grant:null despite stop/drift and replays without authority', async priorState => {
 let engaged = false; const authority = { validate: jest.fn(allow.validate) }; const f = priorState === 'active' ? await active({ authority, killSwitch: { state: () => ({ engaged }) } }) : await staged({ authority, killSwitch: { state: () => ({ engaged }) } });
 engaged = true; const request = cleanupRequest(f, priorState); const before = authority.validate.mock.calls.length; const result = advanced(await checkedDeactivate(f.owner,request));
 expect(result.record).toMatchObject({ kind: 'deactivated', resource: f.request.resource, active: false, reason: 'Synthetic cleanup' }); expect(result.current.state).toBe('deactivated');
 expect(result.operation).toMatchObject({ status: 'completed', grant: null, attempt: { command: 'deactivate', grant: null, priorState, intent: { reason: request.reason } } }); expect(authority.validate).toHaveBeenCalledTimes(before); expect(verifyRunChain(result.current.records)).toMatchObject({ ok: true });
 expect(await checkedDeactivate(f.owner,request)).toMatchObject({ status: 'idempotent', record: result.record, current: result.current }); expect(f.owner.current(f.request.runId)).toEqual(result.current);
});
it.each(['anchor', 'resource', 'prior', 'generation', 'grant', 'forged'] as const)('cleanup %s assertion cannot dispatch or consume authority', async change => {
 const authority = { validate: jest.fn(allow.validate) }; const f = await active({ authority }); const request = cleanupRequest(f, 'active'); const mutation = jest.spyOn(transport,'deactivate'); const calls = authority.validate.mock.calls.length;
 const patch = change === 'anchor' ? { stagedOperationKey: 'a'.repeat(64) } : change === 'resource' ? { resource: { ...request.resource, version: '2' } } : change === 'prior' ? { priorState: 'staged' } : change === 'generation' ? { generation: 1 } : change === 'grant' ? { grant: { id: 'fake', digest: 'a'.repeat(64) } } : { decision: { ok: true } };
 const before = f.owner.current(f.request.runId); const response = await checkedDeactivate(f.owner,{ ...request, ...patch });
 expect(response).toMatchObject({ status: 'refused', code: change === 'grant' || change === 'forged' ? 'bounds_exceeded' : 'stage_conflict' }); expect(f.owner.current(f.request.runId)?.state).toBe('active'); expect(mutation).not.toHaveBeenCalled(); expect(authority.validate).toHaveBeenCalledTimes(calls);
 if (change === 'grant' || change === 'forged') expect(f.owner.current(f.request.runId)).toEqual(before);
});
