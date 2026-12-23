import { createBridgeCoordinator, createInertAdapter, type InertWorld, type AuthorityPort, type KillSwitchPort, type CommandResult } from '../../../../src/blueprint/bridge';
import { digestCanonical } from '../../../../src/blueprint/engagement/canonical';
import { readyEngagement, prepareInput, actor } from './readyEngagement';
import { deps } from './deps';

export const binder = { ...actor, ref: 'binder' };
export const reviewer = { ...actor, ref: 'reviewer' };
export const released: KillSwitchPort = { state: () => ({ engaged: false }) };
export const grant = (id = 'grant-1') => ({ id, digest: digestCanonical({ syntheticGrant: id }) });
export const allow: AuthorityPort = { validate: (id, action, recordDigest) => ({ ok: true, grant: { ...grant(id), action, recordDigest } }) };
export function world(): InertWorld {
 return { systems: [
  { ref: 'sys_00000001', entities: [{ ref: 'Order', operations: ['read_order'], policyRef: 'policy-source' }] },
  { ref: 'sys_00000002', entities: [{ ref: 'salesorder', operations: ['write_salesorder'], policyRef: 'policy-target' }] },
 ] };
}
export function setup(options: { seed?: InertWorld; authority?: AuthorityPort; killSwitch?: KillSwitchPort; authoring?: ReturnType<typeof deps>; audience?: 'internal_full' | 'external_review' } = {}) {
 const fixture = readyEngagement(options.audience); const seed = options.seed ?? world();
 const adapter = createInertAdapter(seed);
 const owner = createBridgeCoordinator({ tenant: { tenantRef: 'synthetic-tenant' }, adapter, deps: options.authoring ?? deps(), authority: options.authority ?? allow, killSwitch: options.killSwitch ?? released });
 const prepared = owner.prepare(prepareInput(fixture));
 if (prepared.status !== 'advanced' || prepared.record.kind !== 'prepared') throw Error('prepare fixture');
 const request = { runId: prepared.record.runId, expectedHead: prepared.current.headDigest, actor: binder, document: fixture.document };
 return { owner, adapter, fixture, seed, prepared: { ...prepared, record: prepared.record }, request };
}
export function advanced(result: CommandResult) {
 expect(result.status).toBe('advanced');
 if (result.status !== 'advanced') throw Error('expected advance');
 return result;
}
export async function bound(options: Parameters<typeof setup>[0] = {}) {
 const f = setup(options); const result = advanced(await f.owner.bind(f.request));
 if (result.record.kind !== 'bound') throw Error('expected bound');
 return { ...f, bound: result.record, request: { ...f.request, actor: reviewer, expectedHead: result.current.headDigest } };
}
export async function reviewed(options: Parameters<typeof setup>[0] = {}) {
 const f = await bound(options); const result = advanced(await f.owner.review(f.request));
 if (result.record.kind !== 'reviewed') throw Error('expected reviewed');
 const resource = { identity: `config_${f.bound.bindingDigest}`, version: '1' };
 return { ...f, reviewed: result.record, request: { ...f.request, expectedHead: result.current.headDigest, reviewedDigest: result.record.digest, descriptorDigest: f.prepared.record.descriptorDigest, bindingDigest: f.bound.bindingDigest, resource, generation: 0, grant: grant() } };
}
export async function staged(options: Parameters<typeof setup>[0] = {}) {
 const f = await reviewed(options); const result = advanced(await f.owner.stage(f.request));
 if (result.record.kind !== 'staged') throw Error('expected staged');
 return { ...f, staged: result.record, stageRequest: f.request,
  request: { ...f.request, expectedHead: result.current.headDigest, stagedOperationKey: result.record.operationKey, grant: grant('activation-1') } };
}
export async function active(options: Parameters<typeof setup>[0] = {}) {
 const f = await staged(options); const result = advanced(await f.owner.activate(f.request));
 if (result.record.kind !== 'activated') throw Error('expected activated');
 return { ...f, activated: result.record, activateRequest: f.request, request: { ...f.request, expectedHead: result.current.headDigest } };
}
export function cleanupRequest(f: Awaited<ReturnType<typeof staged>>, priorState: 'staged' | 'active' = 'staged', generation = 0) {
 return { runId: f.request.runId, expectedHead: f.owner.current(f.request.runId)!.headDigest, actor: reviewer,
  resource: f.request.resource, stagedOperationKey: f.request.stagedOperationKey, generation, priorState,
  reason: 'Synthetic cleanup', grant: null as null };
}
export async function anotherReviewed(f: Pick<ReturnType<typeof setup>, 'owner' | 'adapter' | 'fixture' | 'seed'>, grantId = 'stage-next-run') {
 const p = f.owner.prepare(prepareInput(f.fixture)); if (p.status !== 'advanced' || p.record.kind !== 'prepared') throw Error('prepare another');
 const request = { runId: p.record.runId, expectedHead: p.current.headDigest, actor: binder, document: f.fixture.document };
 const b = advanced(await f.owner.bind(request)); if (b.record.kind !== 'bound') throw Error('bind another');
 const r = advanced(await f.owner.review({ ...request, expectedHead: b.current.headDigest, actor: reviewer })); if (r.record.kind !== 'reviewed') throw Error('review another');
 return { ...f, prepared: { ...p, record: p.record }, bound: b.record, reviewed: r.record,
  request: { ...request, actor: reviewer, expectedHead: r.current.headDigest, generation: 0, reviewedDigest: r.record.digest, descriptorDigest: p.record.descriptorDigest, bindingDigest: b.record.bindingDigest, resource: { identity: `config_${b.record.bindingDigest}`, version: '1' }, grant: grant(grantId) } };
}
export function currentRequest<T extends { runId: string; expectedHead: string }>(f: { owner: ReturnType<typeof createBridgeCoordinator> }, request: T): T {
 const current = f.owner.current(request.runId); if (!current) throw Error('missing current');
 return { ...request, expectedHead: current.headDigest };
}
export function deferred<T>() {
 let resolve!: (value: T) => void; let reject!: (reason?: unknown) => void;
 const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
 return { promise, resolve, reject };
}
