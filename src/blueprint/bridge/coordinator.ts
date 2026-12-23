import { z } from 'zod';
import type { AuthoringDeps } from '../engagement/authoring';
import { digestCanonical } from '../engagement/canonical';
import { ActorSchema, Digest, Text, RecordSchema, withinBounds, type BridgeRecord, type RunState, type RefusalCode } from './contracts';
import { currentAcceptance, recomputeUpstream, sameUpstream } from './admission';
import { transition } from './machine';
import { assessPrepare, refused } from './prepare';
import { sealRecord, verifyRunChain } from './records';
import { BindingRequestSchema, BindingResultSchema, InertWorldSchema, StopSchema, AuthorityResultSchema, GrantRefSchema, ResourceSchema, StageResultSchema, ActivateResultSchema, InspectionSchema, ActivateInspectionSchema, ObservationContextSchema, ObservationResultSchema, engagedKillSwitch, refuseAllAuthority, type Binding, type InertSeed, type InertWorld, type AdapterIdentity, type BridgeAdapter, type AuthorityPort, type KillSwitchPort, type GrantRef, type Resource } from './ports';
import * as transport from './transport';

export interface RunView { runId: string; headDigest: string; state: RunState; records: BridgeRecord[] }
type CanonicalRefused = Extract<BridgeRecord, { kind: 'refused' }>;
type Attempt = Extract<BridgeRecord, { kind: 'attempt' }>;
type Failure = 'adapter_throw' | 'reported_failure' | 'adapter_result_invalid' | 'result_unavailable' | 'head_changed' | 'revoked' | 'inspection_unknown';
export interface OperationView { operationKey: string; requestDigest: string; generation: number; status: 'pending' | 'completed' | 'indeterminate'; dispatchStatus: 'pending' | 'completed' | 'revoked'; attempt: Attempt; record: BridgeRecord; resource: Resource; grant: GrantRef | null; fenceRef: string }
export type ResponseRefusal = { status: 'refused'; code: 'bounds_exceeded' | 'live_adapter_not_admitted' | 'run_not_admitted' } | { status: 'refused'; code: 'head_conflict'; headDigest: string };
export type PrepareResult = { status: 'advanced'; record: BridgeRecord; current: RunView } | { status: 'refused'; code: RefusalCode };
export type CommandResult =
 | { status: 'advanced'; record: BridgeRecord; current: RunView; operation?: OperationView }
 | { status: 'refused'; code: CanonicalRefused['code']; record: CanonicalRefused; current: RunView }
 | ResponseRefusal
 | { status: 'idempotent'; record: BridgeRecord; current: RunView; operation: OperationView }
 | { status: 'pending'; record: Attempt; current: RunView; operation: OperationView }
 | { status: 'indeterminate'; record: BridgeRecord; current: RunView; operation: OperationView; failure: Failure };
export interface BridgeCoordinator {
 prepare(input: unknown): PrepareResult;
 bind(input: unknown): Promise<CommandResult>;
 review(input: unknown): Promise<CommandResult>;
 stage(input: unknown): Promise<CommandResult>;
 activate(input: unknown): Promise<CommandResult>;
 observe(input: unknown): Promise<CommandResult>;
 reconcile(input: unknown): Promise<CommandResult>;
 deactivate(input: unknown): Promise<CommandResult>;
 withdraw(input: unknown): Promise<CommandResult>;
 current(runId: string): RunView | undefined;
 lookup(runId: string, digest: string): BridgeRecord | undefined;
 lookupOperation(runId: string, operationKey: string): OperationView | undefined;
}
type Lifecycle = Exclude<keyof BridgeCoordinator, 'prepare' | 'current' | 'lookup' | 'lookupOperation'>;
interface OwnerCommands { prepare(input: unknown, adapter: unknown): PrepareResult; command(command: Lifecycle, input: unknown, adapter: unknown): Promise<CommandResult> }
const owners = new WeakMap<object, OwnerCommands>();
const identity: Readonly<AdapterIdentity> = Object.freeze({ adapterId: 'inert-offline', adapterVersion: '1', kind: 'inert', tierLabel: 'synthetic-only' });
interface Capsule { seed: InertSeed; schemaDigest: string; attached: boolean; attachment?: { effect(token: unknown): unknown; inspect(key: string): unknown; observe(context: unknown): unknown } }
const worlds = new WeakMap<object, Capsule>();
function freeze<T>(value: T): T {
 if (value && typeof value === 'object') { for (const child of Object.values(value)) freeze(child); Object.freeze(value); }
 return value;
}
function portData(value: unknown): unknown { try { return withinBounds(value) ? structuredClone(value) : undefined; } catch { return undefined; } }
/** Read-only metadata cannot register an arbitrary adapter or attach an owner. */
export function inertIdentity(adapter: unknown): Readonly<AdapterIdentity> | undefined { return typeof adapter === 'object' && adapter !== null && worlds.has(adapter) ? identity : undefined; }
function resolveSeed(capsule: Capsule, input: unknown): z.infer<typeof BindingResultSchema> {
 if (!withinBounds(input)) return { status: 'unresolved' };
 const parsed = BindingRequestSchema.safeParse(input); if (!parsed.success) return { status: 'unresolved' };
 const { tenantRef, descriptor: d } = parsed.data;
 const source = capsule.seed.systems.find(s => s.ref === d.sourceSystemRef)?.entities.find(e => e.ref === d.sourceEntity);
 const target = capsule.seed.systems.find(s => s.ref === d.targetSystemRef)?.entities.find(e => e.ref === d.targetEntity);
 if (!source || !target) return { status: 'unresolved' };
 const matches = capsule.seed.configurations.filter(c => c.tenantRef === tenantRef && c.sourceSystemRef === d.sourceSystemRef && c.targetSystemRef === d.targetSystemRef && c.sourceEntity === d.sourceEntity && c.targetEntity === d.targetEntity);
 if (matches.length > 1) return { status: 'unresolved' };
 // Both lookups return the same seed object only for the same system/entity pair.
 const entities = source === target ? [source] : [source, target];
 const ownershipCoverage = entities.flatMap(e => { const policyRef = e.policyRef; return policyRef && !e.noPolicyDeclared ? e.operations.map(operation => ({ operation, policyRef })) : []; });
 const result = { status: 'resolved' as const, binding: { tenantRef, sourceSystemRef: d.sourceSystemRef, targetSystemRef: d.targetSystemRef, sourceEntity: d.sourceEntity, targetEntity: d.targetEntity, adapterSchemaDigest: capsule.schemaDigest,
  ownershipCoverage,
  ...(matches.length ? { existingConfigurationRef: matches[0].ref } : {}),
 } };
 // Per-entity bounds do not guarantee that the combined binding fits its contract.
 return BindingResultSchema.safeParse(result).success ? result : { status: 'unresolved' };
}
function validSeed(seed: InertSeed): boolean {
 const systems = new Set<string>(); const operations = new Set<string>(); const configurations = new Set<string>(); const resources = new Set<string>();
 for (const s of seed.systems) {
  if (systems.has(s.ref)) return false; systems.add(s.ref); const entities = new Set<string>();
  for (const e of s.entities) { if (entities.has(e.ref)) return false; entities.add(e.ref); for (const operation of e.operations) { if (operations.has(operation)) return false; operations.add(operation); } }
 }
 for (const c of seed.configurations) {
  if (configurations.has(c.ref) || resources.has(c.resource.identity)) return false;
  if (!seed.systems.find(s => s.ref === c.sourceSystemRef)?.entities.some(e => e.ref === c.sourceEntity) || !seed.systems.find(s => s.ref === c.targetSystemRef)?.entities.some(e => e.ref === c.targetEntity)) return false;
  configurations.add(c.ref); resources.add(c.resource.identity);
 }
 return true;
}
/** Each call makes a detached synthetic universe. Attachment and writes remain module-private. */
export function createInertAdapter(world: InertWorld): Readonly<BridgeAdapter> {
 let seed: InertSeed; let schemaDigest: string;
 try { if (!withinBounds(world)) throw Error(); seed = InertWorldSchema.parse(structuredClone(world)); if (!validSeed(seed)) throw Error(); schemaDigest = digestCanonical(seed); freeze(seed); }
 catch { throw Error('inert_world_invalid'); }
 const capsule: Capsule = { seed, schemaDigest, attached: false };
 const effect = (token: unknown) => { if (!capsule.attachment) throw Error('dispatch_not_admitted'); return capsule.attachment.effect(token); };
 const adapter: Readonly<BridgeAdapter> = Object.freeze({ describe: () => ({ ...identity }), resolveBinding: (input: unknown) => transport.resolveBinding(() => resolveSeed(capsule, input)), inspect: (key: string) => transport.inspect(() => capsule.attachment?.inspect(key) ?? { status: 'unknown' }), collectObservations: (context: z.infer<typeof ObservationContextSchema>) => transport.collectObservations(() => capsule.attachment?.observe(context) ?? { counts: { succeeded: 0, failed: 0, unknown: 0 } }), stageInactive: (token: unknown) => transport.stageInactive(() => effect(token)), activate: (token: unknown) => transport.activate(() => effect(token)), deactivate: (token: unknown) => transport.deactivate(() => effect(token)) });
 worlds.set(adapter, capsule); return adapter;
}
export function commandPrepare(owner: BridgeCoordinator, input: unknown, adapter: unknown): PrepareResult { return owners.get(owner)?.prepare(input, adapter) ?? refused('run_not_admitted'); }
/** Command dispatch only; all admission remains in the genuine owner's closure. */
export async function commandLifecycle(owner: BridgeCoordinator, command: Lifecycle, input: unknown, adapter: unknown): Promise<CommandResult> { return owners.get(owner)?.command(command, input, adapter) ?? { status: 'refused', code: 'run_not_admitted' }; }
export class BridgePrecommitError extends Error {
 readonly code = 'precommit_unavailable';
 constructor() { super('precommit_unavailable'); this.name = 'BridgePrecommitError'; delete this.stack; Object.freeze(this); }
}
const precommitError = new BridgePrecommitError();
const OfflineActor = ActorSchema.extend({ authentication: z.literal('operator_recorded') }).strict();
const CommonInput = z.object({ runId: Text, expectedHead: Digest, actor: OfflineActor, tenantRef: Text.optional() }).strict();
const AdvancingInput = CommonInput.extend({ document: z.unknown() }).strict();
const WithdrawInput = CommonInput.extend({ reason: Text }).strict();
// Explicit offline bound; successor generations need a committed no-effect reconciliation.
const StageInput = AdvancingInput.extend({ generation: z.number().int().min(0).max(1000), reviewedDigest: Digest, descriptorDigest: Digest, bindingDigest: Digest, resource: ResourceSchema, grant: GrantRefSchema, operationKey: Digest.optional() }).strict();
const ActivateInput = StageInput.extend({ stagedOperationKey: Digest }).strict();
const CleanupFields = CommonInput.extend({ resource: ResourceSchema, stagedOperationKey: Digest, generation: z.number().int().min(0).max(1000), reason: Text, grant: z.null(), operationKey: Digest.optional() }).strict();
const DeactivateInput = z.union([CleanupFields.extend({ priorState: z.enum(['staged', 'active']) }).strict(), CleanupFields.extend({ priorState: z.literal('unresolved'), predecessor: z.object({ operationKey: Digest, attemptDigest: Digest }).strict() }).strict()]);
const ReconcileInput = CommonInput.extend({ operationKey: Digest, attemptDigest: Digest }).strict();
type StageRequest = z.infer<typeof StageInput>;
type ActivateRequest = z.infer<typeof ActivateInput>;
type DeactivateRequest = z.infer<typeof DeactivateInput>;
type ReconcileRequest = z.infer<typeof ReconcileInput>;
type Request = z.infer<typeof CommonInput>;
interface Admission { command: string; expectedHead: string | null; contentDigest: string; runId: string }
interface Settled { state: 'staged' | 'active'; operationKey: string; attemptDigest: string; recordDigest: string }
interface Lease { runId: string; resource: Resource; operationKey: string; attemptDigest: string; settled?: Settled }
interface Operation extends OperationView { runId: string; scope: string; lease: string; token: object; revoked: boolean; effectPublished: boolean; predecessor?: Settled; failure?: Failure; revocationDigest?: string }
interface Receipt { action: Attempt['command']; resource: Resource; active: boolean; admittedOperations?: string[] }
interface Store { runs: Map<string, RunView>; operations: Map<string, Operation>; grantIds: Set<string>; grantDigests: Set<string>; generations: Map<string, number>; leases: Map<string, Lease>; tokens: Map<object, string>; receipts: Map<string, Receipt>; activity: Map<string, { state: 'absent' | 'staged' | 'active'; operationKey: string }> }
export interface CoordinatorConfig { tenant: { tenantRef: string }; adapter: unknown; deps: AuthoringDeps; authority?: AuthorityPort; killSwitch?: KillSwitchPort }
/** One owner publishes admitted records by pointer swap; its private capabilities never leave. */
export function createBridgeCoordinator(config: CoordinatorConfig): Readonly<BridgeCoordinator> {
 let tenantRef: string; let adapter: unknown; let deps: AuthoringDeps; let stop: () => unknown; let validateAuthority: AuthorityPort['validate'];
 try {
  tenantRef = Text.parse(config.tenant.tenantRef); adapter = config.adapter;
  const depPort = config.deps; const newId = depPort.newId; const now = depPort.now;
  const stopPort = config.killSwitch ?? engagedKillSwitch; const state = stopPort.state;
  const authority = config.authority ?? refuseAllAuthority; const validate = authority.validate;
  if (typeof newId !== 'function' || typeof now !== 'function' || typeof state !== 'function' || typeof validate !== 'function') throw Error();
  deps = Object.freeze({ newId: (prefix: string) => newId.call(depPort, prefix), now: () => now.call(depPort) }); stop = () => state.call(stopPort); validateAuthority = (id, action, recordDigest) => validate.call(authority, id, action, recordDigest);
 } catch { throw Error('bridge_configuration_invalid'); }
 const capsule = typeof adapter === 'object' && adapter !== null ? worlds.get(adapter) : undefined;
 if (capsule?.attached) throw Error('bridge_configuration_invalid');
 let store: Store = { runs: new Map(), operations: new Map(), grantIds: new Set(), grantDigests: new Set(), generations: new Map(), leases: new Map(), tokens: new Map(), receipts: new Map(), activity: new Map() }; const admissions = new WeakSet<Admission>();
 const snapshot = (run: RunView): RunView => structuredClone(run);
 const headConflict = (run: RunView): ResponseRefusal => ({ status: 'refused', code: 'head_conflict', headDigest: store.runs.get(run.runId)?.headDigest ?? run.headDigest });
 const stopped = (): boolean => {
  try {
   const value = stop(); if (!withinBounds(value) || value === null || typeof value !== 'object') return true;
   const descriptors = Object.getOwnPropertyDescriptors(value); const engaged = descriptors.engaged;
   if (Reflect.ownKeys(value).length !== 1 || !engaged || !engaged.enumerable || !('value' in engaged)) return true;
   const parsed = StopSchema.safeParse({ engaged: engaged.value }); return !parsed.success || parsed.data.engaged;
  } catch { return true; }
 };
 const usedGrant = (grant: GrantRef): boolean => [grant.id, grant.digest].some(value => store.grantIds.has(value) || store.grantDigests.has(value));
 const mint = (command: string, runId: string, expectedHead: string | null, record: BridgeRecord): Admission => { const cap = Object.freeze({ command, runId, expectedHead, contentDigest: record.digest }); admissions.add(cap); return cap; };
 const consume = (cap: Admission, record: BridgeRecord, command: string, head: string | null): boolean => {
  if (!admissions.has(cap) || cap.command !== command || cap.runId !== record.runId || cap.expectedHead !== head || cap.contentDigest !== record.digest) return false;
  admissions.delete(cap); return true;
 };
 const registerPrepared = (cap: Admission, record: BridgeRecord): PrepareResult => {
  if (!consume(cap, record, 'prepare', null) || !RecordSchema.safeParse(record).success || record.kind !== 'prepared' || store.runs.has(record.runId) || record.tenantRef !== tenantRef || !capsule || !verifyRunChain([record]).ok) return refused('run_not_admitted');
  const run: RunView = { runId: record.runId, headDigest: record.digest, state: 'prepared', records: [freeze(structuredClone(record))] }; const runs = new Map(store.runs); runs.set(run.runId, run); store = { ...store, runs };
  return { status: 'advanced', record: structuredClone(record), current: snapshot(run) };
 };
 const prepare = (input: unknown, suppliedAdapter: unknown): PrepareResult => {
  const assessed = assessPrepare(input, suppliedAdapter, tenantRef); if (!assessed.ok) return assessed.response;
  if (!capsule || suppliedAdapter !== adapter) return refused('run_not_admitted');
  try { const runId = deps.newId('run'); const record = sealRecord({ ...structuredClone(assessed.content), runId }, null, deps); return registerPrepared(mint('prepare', runId, null, record), record); } catch { return refused('bounds_exceeded'); }
 };
 const append = (command: string, request: Request, run: RunView, content: object, nextState: RunState, checkStop = false): CommandResult => {
  let record: BridgeRecord; let candidate: RunView; let cap: Admission;
  try {
   record = freeze(sealRecord({ ...content, runId: run.runId, actor: request.actor, evidenceClass: 'synthetic', adapter: identity }, run.records[run.records.length - 1], deps));
   candidate = { ...run, headDigest: record.digest, state: nextState, records: [...run.records, record] }; if (!verifyRunChain(candidate.records).ok) throw Error(); cap = mint(command, run.runId, request.expectedHead, record);
  } catch { throw precommitError; }
  if (checkStop && stopped()) return refuse(command, request, run, 'kill_switch_engaged');
  // No external callback from the final compare through the single publication.
  if (store.runs.get(run.runId)?.headDigest !== request.expectedHead) return headConflict(run);
  if (!consume(cap, record, command, request.expectedHead)) throw precommitError;
  const runs = new Map(store.runs); runs.set(run.runId, candidate); store = { ...store, runs };
  return record.kind === 'refused' ? { status: 'refused', code: record.code, record: structuredClone(record), current: snapshot(candidate) } : { status: 'advanced', record: structuredClone(record), current: snapshot(candidate) };
 };
 const refuse = (command: string, request: Request, run: RunView, code: CanonicalRefused['code']): CommandResult => {
  if (store.runs.get(run.runId)?.headDigest !== request.expectedHead) return headConflict(run);
  return append(command, request, run, { kind: 'refused', command, code, details: ['Command not admitted'], state: run.state }, run.state);
 };
 const covered = (prepared: Extract<BridgeRecord, { kind: 'prepared' }>, binding: Binding): boolean => {
  if (!capsule) return false; const expected = resolveSeed(capsule, { tenantRef, descriptor: prepared.descriptor });
  if (expected.status !== 'resolved' || digestCanonical(expected.binding) !== digestCanonical(binding)) return false;
  const d = prepared.descriptor; const entities = [capsule.seed.systems.find(s => s.ref === d.sourceSystemRef)?.entities.find(e => e.ref === d.sourceEntity), capsule.seed.systems.find(s => s.ref === d.targetSystemRef)?.entities.find(e => e.ref === d.targetEntity)];
  return entities.every(e => !!e && !e.noPolicyDeclared && !!e.policyRef && e.operations.every(operation => binding.ownershipCoverage.filter(c => c.operation === operation && c.policyRef === e.policyRef).length === 1));
 };
 const operationView = (op: Operation): OperationView => structuredClone({ operationKey: op.operationKey, requestDigest: op.requestDigest, generation: op.generation, status: op.status, dispatchStatus: op.dispatchStatus, attempt: op.attempt, record: op.record, resource: op.resource, grant: op.grant, fenceRef: op.fenceRef });
 const operationResult = (op: Operation): CommandResult => {
  const current = snapshot(store.runs.get(op.runId)!); const operation = operationView(op);
  return op.status === 'completed' ? { status: 'idempotent', record: structuredClone(op.record), operation, current }
   : op.status === 'pending' ? { status: 'pending', record: structuredClone(op.attempt), operation, current }
   : { status: 'indeterminate', record: structuredClone(op.record), operation, current, failure: op.failure ?? 'inspection_unknown' };
 };
 const reviewedRecord = (run: RunView) => run.records.find((r): r is Extract<BridgeRecord, { kind: 'reviewed' }> => r.kind === 'reviewed');
 const stageScope = (reviewedDigest: string) => digestCanonical([reviewedDigest, tenantRef, identity.adapterId, identity.adapterVersion]);
 const stageKey = (reviewedDigest: string, generation: number) => digestCanonical([reviewedDigest, tenantRef, identity.adapterId, identity.adapterVersion, generation]);
 const effectDigest = (r: StageRequest) => digestCanonical({ action: 'stage', generation: r.generation, reviewedDigest: r.reviewedDigest, descriptorDigest: r.descriptorDigest, bindingDigest: r.bindingDigest, resource: r.resource });
 const replay = (r: StageRequest, run: RunView): CommandResult | undefined => {
  const review = reviewedRecord(run); if (!review) return undefined;
  const op = store.operations.get(stageKey(review.digest, r.generation)); if (!op || op.runId !== run.runId) return undefined;
  return op.requestDigest === effectDigest(r) && (r.operationKey === undefined || r.operationKey === op.operationKey) ? operationResult(op) : refuse('stage', r, run, 'stage_conflict');
 };
 const bindingFrom = (bound: Extract<BridgeRecord, { kind: 'bound' }>): Binding => {
  const { tenantRef, sourceSystemRef, targetSystemRef, sourceEntity, targetEntity, adapterSchemaDigest, ownershipCoverage, existingConfigurationRef } = bound;
  return { tenantRef, sourceSystemRef, targetSystemRef, sourceEntity, targetEntity, adapterSchemaDigest, ownershipCoverage, ...(existingConfigurationRef !== undefined ? { existingConfigurationRef } : {}) };
 };
 const resourceFor = (bound: Extract<BridgeRecord, { kind: 'bound' }>): Resource => {
  const existing = capsule?.seed.configurations.find(c => c.ref === bound.existingConfigurationRef);
  return existing ? existing.resource : { identity: `config_${bound.bindingDigest}`, version: '1' };
 };
 const leaseFor = (resource: Resource): string => digestCanonical([tenantRef, identity.adapterId, identity.adapterVersion, resource.identity]);
 const stagedKeyFor = (run: RunView): string | undefined => {
  const attempts = run.records.filter((r): r is Attempt => r.kind === 'attempt' && r.command === 'stage');
  return attempts.at(-1)?.operationKey;
 };
 const lifecycleScope = (action: 'activate' | 'deactivate', resource: Resource, stagedOperationKey: string): string => digestCanonical(['blueprint.p5.generation.v1', action, tenantRef, identity.adapterId, identity.adapterVersion, resource.identity, resource.version, stagedOperationKey]);
 const lifecycleKey = (action: 'activate' | 'deactivate', resource: Resource, stagedOperationKey: string, generation: number): string => digestCanonical(['blueprint.p5.operation.v1', action, tenantRef, identity.adapterId, identity.adapterVersion, resource.identity, resource.version, stagedOperationKey, generation]);
 const admittedOperations = (prepared: Extract<BridgeRecord, { kind: 'prepared' }>): string[] => {
  const d = prepared.descriptor;
  const source = capsule?.seed.systems.find(s => s.ref === d.sourceSystemRef)?.entities.find(e => e.ref === d.sourceEntity);
  const target = capsule?.seed.systems.find(s => s.ref === d.targetSystemRef)?.entities.find(e => e.ref === d.targetEntity);
  const entities = source === target ? [source] : [source, target];
  return entities.flatMap(entity => entity?.operations ?? []);
 };
 const activationDigest = (r: ActivateRequest, operations: string[]) => digestCanonical({ action: 'activate', generation: r.generation, reviewedDigest: r.reviewedDigest, descriptorDigest: r.descriptorDigest, bindingDigest: r.bindingDigest, resource: r.resource, stagedOperationKey: r.stagedOperationKey, admittedOperations: operations });
 const cleanupDigest = (r: DeactivateRequest) => digestCanonical({ action: 'deactivate', generation: r.generation, resource: r.resource, stagedOperationKey: r.stagedOperationKey, reason: r.reason, origin: r.priorState === 'unresolved' ? { predecessor: r.predecessor } : { priorState: r.priorState } });
 const replayLifecycle = (name: 'activate' | 'deactivate', request: ActivateRequest | DeactivateRequest, run: RunView): CommandResult | undefined => {
  const bound = run.records.find((r): r is Extract<BridgeRecord, { kind: 'bound' }> => r.kind === 'bound'); const anchor = stagedKeyFor(run); const prepared = run.records[0];
  if (!bound || !anchor || prepared.kind !== 'prepared') return undefined;
  const key = lifecycleKey(name, resourceFor(bound), anchor, request.generation); const op = store.operations.get(key);
  if (!op || op.runId !== run.runId) return undefined;
  const digest = name === 'activate' ? activationDigest(request as ActivateRequest, admittedOperations(prepared)) : cleanupDigest(request as DeactivateRequest);
  return op.requestDigest === digest && (request.operationKey === undefined || request.operationKey === key) ? operationResult(op) : refuse(name, request, run, name === 'activate' ? 'already_active' : 'stage_conflict');
 };
 const ownsLease = (op: Operation, lease = store.leases.get(op.lease)): lease is Lease => !!lease && lease.runId === op.runId && lease.operationKey === op.operationKey && lease.attemptDigest === op.attempt.digest && digestCanonical(lease.resource) === digestCanonical(op.resource);
 const gate = (token: unknown): unknown => {
  const key = typeof token === 'object' && token !== null ? store.tokens.get(token) : undefined; const op = key ? store.operations.get(key) : undefined;
  const run = op ? store.runs.get(op.runId) : undefined; const prepared = run?.records[0];
  const bound = run?.records.find((r): r is Extract<BridgeRecord, { kind: 'bound' }> => r.kind === 'bound');
  const action = op?.attempt.command; const waiting = action === 'stage' ? 'staging_pending' : action === 'activate' ? 'activation_pending' : 'deactivation_pending';
  if (!op || op.token !== token || op.revoked || op.effectPublished || store.receipts.has(op.operationKey) || !run || ![waiting, 'indeterminate'].includes(run.state) || prepared?.kind !== 'prepared' || !bound || !ownsLease(op) || !verifyRunChain(run.records).ok || digestCanonical(op.resource) !== digestCanonical(resourceFor(bound))) throw Error('dispatch_not_admitted');
  // Cleanup deliberately has no upstream, coverage, stop or authority dependency.
  if (action !== 'deactivate' && !covered(prepared, bindingFrom(bound))) throw Error('dispatch_not_admitted');
  const sealedOperations = op.attempt.intent.admittedOperations;
  if (action === 'activate' && (!sealedOperations || digestCanonical(sealedOperations) !== digestCanonical(admittedOperations(prepared)))) throw Error('dispatch_not_admitted');
  const receipt: Receipt = freeze({ action: op.attempt.command, resource: structuredClone(op.resource), active: action === 'activate', ...(action === 'activate' ? { admittedOperations: structuredClone(sealedOperations!) } : {}) });
  const result = freeze({ ok: true as const, resource: structuredClone(op.resource), active: receipt.active, ...(receipt.admittedOperations ? { admittedOperations: [...receipt.admittedOperations] } : {}) });
  const operations = new Map(store.operations); operations.set(op.operationKey, { ...op, effectPublished: true });
  const receipts = new Map(store.receipts); receipts.set(op.operationKey, receipt);
  const activity = new Map(store.activity); activity.set(op.lease, { state: action === 'deactivate' ? 'absent' : action === 'activate' ? 'active' : 'staged', operationKey: op.operationKey });
  // Effect validation/publication and revocation use this same non-yielding owner boundary.
  store = { ...store, operations, receipts, activity }; return result;
 };
 const inspect = (key: string): unknown => {
  const op = store.operations.get(key); if (!op) return { status: 'unknown' };
  const receipt = store.receipts.get(key);
  return receipt ? { status: 'effect', resource: structuredClone(receipt.resource), active: receipt.active, ...(receipt.admittedOperations ? { admittedOperations: [...receipt.admittedOperations] } : {}) } : { status: 'no_effect' };
 };
 const observations = (context: unknown): unknown => {
  const parsed = ObservationContextSchema.safeParse(portData(context)); const empty = { counts: { succeeded: 0, failed: 0, unknown: 0 } }; if (!parsed.success) return empty;
  const run = store.runs.get(parsed.data.runRef); if (!run || stagedKeyFor(run) !== parsed.data.stagedOperationKey) return empty;
  const current = store.activity.get(leaseFor(parsed.data.resource)); const op = current ? store.operations.get(current.operationKey) : undefined;
  return current && current.state !== 'absent' && op?.runId === run.runId && digestCanonical(op.resource) === digestCanonical(parsed.data.resource) ? { ...empty, configurationVersionRef: op.resource.version } : empty;
 };
 const indeterminate = (key: string, failure: Failure): CommandResult => {
  let op = store.operations.get(key)!;
  if (op.revoked || op.status === 'completed') return operationResult(op);
  let operations = new Map(store.operations); op = { ...op, status: 'indeterminate', failure }; operations.set(key, op); store = { ...store, operations };
  const run = store.runs.get(op.runId)!;
  if (run.headDigest === op.attempt.digest) {
   try {
    const record = freeze(sealRecord({ kind: 'attempt_outcome', runId: op.runId, actor: op.attempt.actor, evidenceClass: 'synthetic', adapter: identity, operationKey: key, attemptDigest: op.attempt.digest, fenceRef: op.fenceRef, class: 'unknown', dispatchStatus: 'pending', resultingState: 'indeterminate' }, op.attempt, deps));
    const candidate: RunView = { ...run, state: 'indeterminate', headDigest: record.digest, records: [...run.records, record] };
    if (!verifyRunChain(candidate.records).ok) throw Error();
    const latest = store.operations.get(key)!;
    if (!latest.revoked && latest.status !== 'completed' && store.runs.get(op.runId)?.headDigest === op.attempt.digest) {
     const runs = new Map(store.runs); runs.set(run.runId, candidate); operations = new Map(store.operations); operations.set(key, { ...latest, record }); store = { ...store, runs, operations };
    }
   } catch { /* The committed pending intent remains the recovery anchor. */ }
  }
  return operationResult(store.operations.get(key)!);
 };
 const finalize = (key: string, raw: unknown): CommandResult => {
  const op = store.operations.get(key)!;
  if (op.revoked || op.status === 'completed') return operationResult(op);
  const parsed = (op.attempt.command === 'activate' ? ActivateResultSchema : StageResultSchema).safeParse(portData(raw));
  if (!parsed?.success) return indeterminate(key, 'adapter_result_invalid');
  if (!parsed.data.ok) return indeterminate(key, 'reported_failure');
  const receipt = store.receipts.get(key);
  if (!op.effectPublished || !receipt || !ownsLease(op) || digestCanonical(parsed.data.resource) !== digestCanonical(op.resource) || parsed.data.active !== receipt.active || ('admittedOperations' in parsed.data ? digestCanonical(parsed.data.admittedOperations) !== digestCanonical(receipt.admittedOperations ?? []) : receipt.admittedOperations !== undefined)) return indeterminate(key, 'adapter_result_invalid');
  const run = store.runs.get(op.runId)!; if (run.headDigest !== op.attempt.digest) return indeterminate(key, 'head_changed');
  try {
   const action = op.attempt.command; const kind = action === 'stage' ? 'staged' : action === 'activate' ? 'activated' : 'deactivated'; const nextState = action === 'stage' ? 'staged' : action === 'activate' ? 'active' : 'deactivated';
   const detail = action === 'activate' ? { grant: op.grant, revalidation: { ok: true }, admittedOperations: op.attempt.intent.admittedOperations, mode: 'manual_single_run' } : action === 'stage' ? { grant: op.grant, active: false } : { active: false, reason: op.attempt.intent.reason };
   const record = freeze(sealRecord({ kind, runId: run.runId, actor: op.attempt.actor, evidenceClass: 'synthetic', adapter: identity, operationKey: key, attemptDigest: op.attempt.digest, resource: op.resource, ...detail }, op.attempt, deps));
   const candidate: RunView = { ...run, state: nextState, headDigest: record.digest, records: [...run.records, record] };
   if (!verifyRunChain(candidate.records).ok) throw Error();
   const latest = store.operations.get(key)!;
   if (latest.revoked || latest.status === 'completed') return operationResult(latest);
   if (!latest.effectPublished || !ownsLease(latest) || store.runs.get(run.runId)?.headDigest !== op.attempt.digest) return indeterminate(key, 'head_changed');
   const runs = new Map(store.runs); runs.set(run.runId, candidate); const operations = new Map(store.operations); const completed: Operation = { ...latest, status: 'completed', dispatchStatus: 'completed', record }; operations.set(key, completed);
   const leases = new Map(store.leases); if (action === 'deactivate') leases.delete(op.lease); else leases.set(op.lease, { ...leases.get(op.lease)!, settled: { state: action === 'stage' ? 'staged' : 'active', operationKey: key, attemptDigest: op.attempt.digest, recordDigest: record.digest } });
   store = { ...store, runs, operations, leases };
   return { status: 'advanced', record: structuredClone(record), current: snapshot(candidate), operation: operationView(completed) };
  } catch { return indeterminate(key, 'result_unavailable'); }
 };
 const stage = async (request: StageRequest, run: RunView, prepared: Extract<BridgeRecord, { kind: 'prepared' }>, bound: Extract<BridgeRecord, { kind: 'bound' }>): Promise<CommandResult> => {
  const review = reviewedRecord(run); const scope = stageScope(review?.digest ?? prepared.digest); const resource = resourceFor(bound); const lease = leaseFor(resource);
  if (!review || request.reviewedDigest !== review.digest || request.descriptorDigest !== prepared.descriptorDigest || request.bindingDigest !== bound.bindingDigest || digestCanonical(request.resource) !== digestCanonical(resource) || (request.operationKey !== undefined && request.operationKey !== stageKey(review.digest, request.generation)) || request.generation !== (store.generations.get(scope) ?? 0) || store.leases.has(lease)) return refuse('stage', request, run, 'stage_conflict');
  if (stopped()) return refuse('stage', request, run, 'kill_switch_engaged');
  let raw: unknown;
  try { raw = await validateAuthority(request.grant.id, 'stage', review.digest); } catch { return replay(request, run) ?? refuse('stage', request, run, 'authority_missing'); }
  const repeated = replay(request, run); if (repeated) return repeated;
  if (store.runs.get(run.runId)?.headDigest !== request.expectedHead) return headConflict(run);
  const parsed = AuthorityResultSchema.safeParse(portData(raw));
  if (!parsed?.success) return refuse('stage', request, run, 'authority_missing');
  const decision = freeze(structuredClone(parsed.data));
  if (decision.ok === false) return refuse('stage', request, run, decision.code);
  if (decision.grant.id !== request.grant.id || decision.grant.digest !== request.grant.digest || decision.grant.action !== 'stage' || decision.grant.recordDigest !== review.digest) return refuse('stage', request, run, 'authority_mismatch');
  if (usedGrant(decision.grant)) return refuse('stage', request, run, 'authority_consumed');
  let intent: Attempt; let cap: Admission; let operation: Operation;
  try {
   const fenceRef = deps.newId('fence'); const key = stageKey(review.digest, request.generation);
   const sealed = freeze(sealRecord({ kind: 'attempt', command: 'stage', runId: run.runId, actor: request.actor, evidenceClass: 'synthetic', adapter: identity, operationKey: key, requestDigest: effectDigest(request), expectedHead: request.expectedHead, resource, fenceRef, grant: request.grant, priorState: 'reviewed', intent: { mode: 'manual_single_run' } }, run.records[run.records.length - 1], deps));
   if (sealed.kind !== 'attempt' || !verifyRunChain([...run.records, sealed]).ok || !covered(prepared, bindingFrom(bound))) throw Error();
   intent = sealed; cap = mint('stage', run.runId, request.expectedHead, intent);
   operation = { operationKey: key, requestDigest: intent.requestDigest, runId: run.runId, scope, lease, generation: request.generation, token: Object.freeze({}), attempt: intent, record: intent, resource, grant: request.grant, fenceRef, status: 'pending', dispatchStatus: 'pending', revoked: false, effectPublished: false };
  } catch { throw precommitError; }
  // Last external call before publication; every candidate above is still off-store.
  const isStopped = stopped();
  const matching = replay(request, run); if (matching) return matching;
  if (store.runs.get(run.runId)?.headDigest !== request.expectedHead) return headConflict(run);
  if (isStopped) return refuse('stage', request, run, 'kill_switch_engaged');
  if (usedGrant(decision.grant)) return refuse('stage', request, run, 'authority_consumed');
  if (store.leases.has(lease) || request.generation !== (store.generations.get(scope) ?? 0)) return refuse('stage', request, run, 'stage_conflict');
  if (!consume(cap, intent, 'stage', request.expectedHead)) throw precommitError;
  const candidate: RunView = { ...run, state: 'staging_pending', headDigest: intent.digest, records: [...run.records, intent] };
  const runs = new Map(store.runs); runs.set(run.runId, candidate); const operations = new Map(store.operations); operations.set(operation.operationKey, operation);
  const grantIds = new Set(store.grantIds); grantIds.add(decision.grant.id); const grantDigests = new Set(store.grantDigests); grantDigests.add(decision.grant.digest);
  const generations = new Map(store.generations); generations.set(scope, request.generation); const leases = new Map(store.leases); leases.set(lease, { runId: run.runId, resource, operationKey: operation.operationKey, attemptDigest: intent.digest }); const tokens = new Map(store.tokens); tokens.set(operation.token, operation.operationKey);
  store = { ...store, runs, operations, grantIds, grantDigests, generations, leases, tokens };
  try { return finalize(operation.operationKey, await (adapter as BridgeAdapter).stageInactive(operation.token)); }
  catch { return indeterminate(operation.operationKey, 'adapter_throw'); }
 };
 const validSettled = (lease: Lease | undefined, run: RunView): lease is Lease & { settled: Settled } => {
  const proof = lease?.settled; const prior = proof ? store.operations.get(proof.operationKey) : undefined;
  return !!lease && lease.runId === run.runId && !!proof && proof.state === run.state && lease.operationKey === proof.operationKey && lease.attemptDigest === proof.attemptDigest && !!prior && prior.runId === run.runId && prior.status === 'completed' && prior.attempt.digest === proof.attemptDigest && prior.record.digest === proof.recordDigest;
 };
 const beginLifecycle = async (name: 'activate' | 'deactivate', request: ActivateRequest | DeactivateRequest, run: RunView, prepared: Extract<BridgeRecord, { kind: 'prepared' }>, bound: Extract<BridgeRecord, { kind: 'bound' }>): Promise<CommandResult> => {
  const resource = resourceFor(bound); const anchor = stagedKeyFor(run); const leaseKey = leaseFor(resource); const lease = store.leases.get(leaseKey); const review = reviewedRecord(run);
  if (!anchor || request.stagedOperationKey !== anchor || digestCanonical(request.resource) !== digestCanonical(resource) || !validSettled(lease, run) || (name === 'activate' && lease.settled.state !== 'staged') || (name === 'deactivate' && (request as DeactivateRequest).priorState !== 'unresolved' && (request as DeactivateRequest).priorState !== lease.settled.state)) return refuse(name, request, run, 'stage_conflict');
  const key = lifecycleKey(name, resource, anchor, request.generation); const scope = lifecycleScope(name, resource, anchor);
  if (store.operations.has(key) && store.operations.get(key)?.runId !== run.runId) throw precommitError;
  if ((request.operationKey !== undefined && request.operationKey !== key) || request.generation !== (store.generations.get(scope) ?? 0)) return refuse(name, request, run, 'stage_conflict');
  const operationsList = admittedOperations(prepared);
  let validatedGrant: GrantRef | undefined;
  if (name === 'activate') {
   const active = request as ActivateRequest;
   if (!review || active.reviewedDigest !== review.digest || active.descriptorDigest !== prepared.descriptorDigest || active.bindingDigest !== bound.bindingDigest) return refuse(name, request, run, 'stage_conflict');
   if (stopped()) return refuse(name, request, run, 'kill_switch_engaged');
   let raw: unknown; try { raw = await validateAuthority(active.grant.id, 'activate', review.digest); } catch { return replayLifecycle(name, request, run) ?? refuse(name, request, run, 'authority_missing'); }
   const replayed = replayLifecycle(name, request, run); if (replayed) return replayed;
   if (store.runs.get(run.runId)?.headDigest !== request.expectedHead) return headConflict(run);
   const parsed = AuthorityResultSchema.safeParse(portData(raw)); if (!parsed.success) return refuse(name, request, run, 'authority_missing');
   if (parsed.data.ok === false) return refuse(name, request, run, parsed.data.code);
   const decision = freeze(structuredClone(parsed.data));
   if (decision.grant.id !== active.grant.id || decision.grant.digest !== active.grant.digest || decision.grant.action !== name || decision.grant.recordDigest !== review.digest) return refuse(name, request, run, 'authority_mismatch');
   if (usedGrant(decision.grant)) return refuse(name, request, run, 'authority_consumed');
   validatedGrant = decision.grant;
  }
  let intent: Attempt; let cap: Admission; let operation: Operation;
  try {
   const fenceRef = deps.newId('fence'); const details = name === 'activate' ? { admittedOperations: operationsList } : { reason: (request as DeactivateRequest).reason };
   const sealed = freeze(sealRecord({ kind: 'attempt', command: name, runId: run.runId, actor: request.actor, evidenceClass: 'synthetic', adapter: identity, operationKey: key, requestDigest: name === 'activate' ? activationDigest(request as ActivateRequest, operationsList) : cleanupDigest(request as DeactivateRequest), expectedHead: request.expectedHead, resource, fenceRef, grant: name === 'activate' ? (request as ActivateRequest).grant : null, priorState: lease.settled.state, intent: { mode: 'manual_single_run', ...details } }, run.records[run.records.length - 1], deps));
   if (sealed.kind !== 'attempt' || !verifyRunChain([...run.records, sealed]).ok || (name === 'activate' && (!operationsList.length || new Set(operationsList).size !== operationsList.length || !covered(prepared, bindingFrom(bound))))) throw Error();
   intent = sealed; cap = mint(name, run.runId, request.expectedHead, intent);
   operation = { operationKey: key, requestDigest: intent.requestDigest, generation: request.generation, scope, lease: leaseKey, runId: run.runId, token: Object.freeze({}), status: 'pending', dispatchStatus: 'pending', attempt: intent, record: intent, resource, grant: name === 'activate' ? (request as ActivateRequest).grant : null, fenceRef, revoked: false, effectPublished: false, predecessor: lease.settled };
  } catch { throw precommitError; }
  // Activation's final stop is the last external call; cleanup never calls stop.
  const isStopped = name === 'activate' && stopped();
  const repeated = replayLifecycle(name, request, run); if (repeated) return repeated;
  if (store.runs.get(run.runId)?.headDigest !== request.expectedHead) return headConflict(run);
  if (isStopped) return refuse(name, request, run, 'kill_switch_engaged');
  if (validatedGrant && usedGrant(validatedGrant)) return refuse(name, request, run, 'authority_consumed');
  const latestLease = store.leases.get(leaseKey);
  if (!validSettled(latestLease, run) || digestCanonical(latestLease) !== digestCanonical(lease) || request.generation !== (store.generations.get(scope) ?? 0)) return refuse(name, request, run, 'stage_conflict');
  if (store.operations.has(key)) throw precommitError;
  if (!consume(cap, intent, name, request.expectedHead)) throw precommitError;
  const candidate: RunView = { ...run, state: name === 'activate' ? 'activation_pending' : 'deactivation_pending', headDigest: intent.digest, records: [...run.records, intent] };
  const runs = new Map(store.runs); runs.set(run.runId, candidate); const operations = new Map(store.operations); operations.set(key, operation);
  const grantIds = new Set(store.grantIds); const grantDigests = new Set(store.grantDigests); if (validatedGrant) { grantIds.add(validatedGrant.id); grantDigests.add(validatedGrant.digest); }
  const generations = new Map(store.generations); generations.set(scope, request.generation); const leases = new Map(store.leases); leases.set(leaseKey, { ...latestLease, operationKey: key, attemptDigest: intent.digest }); const tokens = new Map(store.tokens); tokens.set(operation.token, key);
  store = { ...store, runs, operations, grantIds, grantDigests, generations, leases, tokens };
  try { return finalize(key, await (adapter as BridgeAdapter)[name](operation.token)); } catch { return indeterminate(key, 'adapter_throw'); }
 };
 const conclusiveReconcile = (request: ReconcileRequest, run: RunView): CommandResult | undefined => {
  const op = store.operations.get(request.operationKey);
  return op?.runId === run.runId && op.attempt.digest === request.attemptDigest && op.status === 'completed' && op.record.kind === 'reconciled' ? operationResult(op) : undefined;
 };
 const recoveryFailure = (key: string, failure: Failure): CommandResult => {
  const op = store.operations.get(key)!; if (op.status === 'completed') return operationResult(op);
  const operations = new Map(store.operations); const uncertain: Operation = { ...op, status: 'indeterminate', failure }; operations.set(key, uncertain); store = { ...store, operations }; return operationResult(uncertain);
 };
 const reconcile = async (request: ReconcileRequest, initialRun: RunView): Promise<CommandResult> => {
  let op = store.operations.get(request.operationKey);
  const latestAttempt = initialRun.records.filter((r): r is Attempt => r.kind === 'attempt').at(-1);
  if (!op || op.runId !== initialRun.runId || op.attempt.digest !== request.attemptDigest || latestAttempt?.digest !== op.attempt.digest || op.status === 'completed' || transition('reconcile', initialRun.state) !== 'resolve') return refuse('reconcile', request, initialRun, 'invalid_transition');
  if (!ownsLease(op)) return recoveryFailure(op.operationKey, 'head_changed');
  if (!op.revoked) {
   // Shared with gate(): no callback can interleave token validation/effect with revoke.
   const operations = new Map(store.operations); op = { ...op, revoked: true, dispatchStatus: 'revoked', status: 'indeterminate', failure: 'inspection_unknown' }; operations.set(op.operationKey, op); store = { ...store, operations };
  }
  let run = initialRun;
  if (!op.revocationDigest) {
   try {
    const record = freeze(sealRecord({ kind: 'attempt_outcome', runId: run.runId, actor: request.actor, evidenceClass: 'synthetic', adapter: identity, operationKey: op.operationKey, attemptDigest: op.attempt.digest, fenceRef: op.fenceRef, class: 'unknown', dispatchStatus: 'revoked', resultingState: 'indeterminate' }, run.records[run.records.length - 1], deps));
    const candidate: RunView = { ...run, state: 'indeterminate', headDigest: record.digest, records: [...run.records, record] };
    if (!verifyRunChain(candidate.records).ok) throw Error();
    const cap = mint('reconcile', run.runId, request.expectedHead, record); const latest = store.operations.get(op.operationKey)!;
    if (latest.status === 'completed') return operationResult(latest);
    if (store.runs.get(run.runId)?.headDigest !== request.expectedHead || latest.revocationDigest || !ownsLease(latest)) return recoveryFailure(latest.operationKey, 'head_changed');
    if (!consume(cap, record, 'reconcile', request.expectedHead)) throw Error();
    const runs = new Map(store.runs); runs.set(run.runId, candidate); const operations = new Map(store.operations); op = { ...latest, revocationDigest: record.digest, record }; operations.set(op.operationKey, op); store = { ...store, runs, operations }; run = candidate;
   } catch { return recoveryFailure(op.operationKey, 'result_unavailable'); }
  }
  let raw: unknown;
  try { raw = await (adapter as BridgeAdapter).inspect(op.operationKey); } catch { raw = { status: 'unknown' }; }
  op = store.operations.get(op.operationKey)!;
  if (op.status === 'completed') return operationResult(op);
  // An intervening append needs explicit resubmission and a fresh post-fence inspection.
  if (store.runs.get(run.runId)?.headDigest !== run.headDigest || !ownsLease(op)) return recoveryFailure(op.operationKey, 'head_changed');
  const parsed = (op.attempt.command === 'activate' ? ActivateInspectionSchema : InspectionSchema).safeParse(portData(raw));
  let inspection: 'effect' | 'no_effect' | 'unknown' = 'unknown';
  if (parsed?.success && op.revoked) {
   const receipt = store.receipts.get(op.operationKey);
   if (parsed.data.status === 'effect' && op.effectPublished && receipt && parsed.data.active === receipt.active && digestCanonical(parsed.data.resource) === digestCanonical(op.resource) && ('admittedOperations' in parsed.data ? digestCanonical(parsed.data.admittedOperations) === digestCanonical(receipt.admittedOperations ?? []) : receipt.admittedOperations === undefined)) inspection = 'effect';
   if (parsed.data.status === 'no_effect' && !op.effectPublished && !receipt) inspection = 'no_effect';
  }
  try {
   const resultingState = inspection === 'unknown' ? 'indeterminate' : inspection === 'no_effect' ? op.attempt.priorState : op.attempt.command === 'stage' ? 'staged' : op.attempt.command === 'activate' ? 'active' : 'deactivated';
   const record = freeze(sealRecord({ kind: 'reconciled', runId: run.runId, actor: request.actor, evidenceClass: 'synthetic', adapter: identity, operationKey: op.operationKey, attemptDigest: op.attempt.digest, outcomeDigest: op.revocationDigest, fenceRef: op.fenceRef, inspection, resultingState }, run.records[run.records.length - 1], deps));
   const candidate: RunView = { ...run, state: resultingState, headDigest: record.digest, records: [...run.records, record] };
   if (!verifyRunChain(candidate.records).ok) throw Error(); const cap = mint('reconcile', run.runId, run.headDigest, record); const latest = store.operations.get(op.operationKey)!;
   if (latest.status === 'completed') return operationResult(latest);
   if (!latest.revoked || latest.revocationDigest !== op.revocationDigest || store.runs.get(run.runId)?.headDigest !== run.headDigest || !ownsLease(latest)) return recoveryFailure(latest.operationKey, 'head_changed');
   if (!consume(cap, record, 'reconcile', run.headDigest)) throw Error();
   const runs = new Map(store.runs); runs.set(run.runId, candidate); const operations = new Map(store.operations); const resolved: Operation = { ...latest, status: inspection === 'unknown' ? 'indeterminate' : 'completed', record }; operations.set(op.operationKey, resolved);
   const leases = new Map(store.leases); const generations = new Map(store.generations);
   if (inspection === 'no_effect') {
    if (op.attempt.command === 'stage') leases.delete(op.lease);
    else { if (!op.predecessor) throw Error(); leases.set(op.lease, { runId: op.runId, resource: op.resource, operationKey: op.predecessor.operationKey, attemptDigest: op.predecessor.attemptDigest, settled: op.predecessor }); }
    generations.set(op.scope, op.generation + 1);
   } else if (inspection === 'effect') {
    if (op.attempt.command === 'deactivate') leases.delete(op.lease);
    else leases.set(op.lease, { ...leases.get(op.lease)!, settled: { state: op.attempt.command === 'stage' ? 'staged' : 'active', operationKey: op.operationKey, attemptDigest: op.attempt.digest, recordDigest: record.digest } });
   }
   store = { ...store, runs, operations, leases, generations };
   return inspection === 'unknown' ? operationResult(resolved) : { status: 'advanced', record: structuredClone(record), current: snapshot(candidate), operation: operationView(resolved) };
  } catch { return recoveryFailure(op.operationKey, 'result_unavailable'); }
 };
 const observe = async (request: z.infer<typeof AdvancingInput>, run: RunView, prepared: Extract<BridgeRecord, { kind: 'prepared' }>): Promise<CommandResult> => {
  const bound = run.records.find((r): r is Extract<BridgeRecord, { kind: 'bound' }> => r.kind === 'bound'); const anchor = stagedKeyFor(run);
  if (!bound || !anchor) return refuse('observe', request, run, 'invalid_transition');
  let raw: unknown;
  try { raw = await (adapter as BridgeAdapter).collectObservations({ runRef: run.runId, stagedOperationKey: anchor, resource: resourceFor(bound) }); } catch { return refuse('observe', request, run, 'adapter_read_failed'); }
  if (store.runs.get(run.runId)?.headDigest !== request.expectedHead) return headConflict(run);
  const parsed = ObservationResultSchema.safeParse(portData(raw)); if (!parsed.success) return refuse('observe', request, run, 'adapter_result_invalid');
  const summary = parsed.data; const coverageGaps: string[] = [];
  if (!summary.configurationVersionRef) coverageGaps.push('configuration_version_unknown');
  if (Object.values(summary.counts).every(count => count === 0)) coverageGaps.push('zero_observations');
  if (['activation_pending', 'deactivation_pending', 'indeterminate'].includes(run.state)) coverageGaps.push('uncertain_outcome');
  return append('observe', request, run, { kind: 'observed', runRef: run.runId, ...summary, environmentLabel: 'synthetic-offline', coverageGaps, lifecycleStatus: run.state, stale: !sameUpstream(prepared, bound, recomputeUpstream(request.document, prepared, bindingFrom(bound))), payloadPolicy: 'refs_only' }, run.state);
 };
 const deactivate = async (request: DeactivateRequest, run: RunView, prepared: Extract<BridgeRecord, { kind: 'prepared' }>): Promise<CommandResult> => {
  const bound = run.records.find((r): r is Extract<BridgeRecord, { kind: 'bound' }> => r.kind === 'bound');
  if (!bound) return refuse('deactivate', request, run, 'invalid_transition');
  const rule = transition('deactivate', run.state);
  if (rule === 'lookup') return refuse('deactivate', request, run, 'stage_conflict');
  if (request.priorState !== 'unresolved') {
   if (rule !== 'advance') return refuse('deactivate', request, run, 'invalid_transition');
   return beginLifecycle('deactivate', request, run, prepared, bound);
  }
  const latestAttempt = run.records.filter((r): r is Attempt => r.kind === 'attempt').at(-1); const op = store.operations.get(request.predecessor.operationKey);
  if (rule !== 'fence' || !op || op.runId !== run.runId || op.status === 'completed' || op.attempt.digest !== request.predecessor.attemptDigest || latestAttempt?.digest !== op.attempt.digest) return refuse('deactivate', request, run, 'invalid_transition');
  const resource = resourceFor(bound); const anchor = stagedKeyFor(run); const scope = anchor ? lifecycleScope('deactivate', resource, anchor) : '';
  const generation = (store.generations.get(scope) ?? 0) + (op.attempt.command === 'deactivate' ? 1 : 0);
  if (!anchor || request.stagedOperationKey !== anchor || digestCanonical(request.resource) !== digestCanonical(resource) || request.generation !== generation || (request.operationKey !== undefined && request.operationKey !== lifecycleKey('deactivate', resource, anchor, generation))) return refuse('deactivate', request, run, 'stage_conflict');
  let ownHead = run.headDigest;
  const recovery = await reconcile({ runId: run.runId, expectedHead: ownHead, actor: request.actor, operationKey: op.operationKey, attemptDigest: op.attempt.digest }, run);
  if (recovery.status !== 'advanced' || recovery.record.kind !== 'reconciled' || !recovery.operation || recovery.operation.status !== 'completed') return recovery;
  ownHead = recovery.record.digest;
  // Only this invocation's conclusive record can advance its local continuation.
  const recovered = (): CommandResult => ({ ...recovery, current: snapshot(store.runs.get(run.runId)!) });
  const current = store.runs.get(run.runId)!;
  if (current.headDigest !== ownHead || !['staged', 'active'].includes(current.state)) return recovered();
  try {
   const result = await beginLifecycle('deactivate', { ...request, expectedHead: ownHead }, current, prepared, bound);
   return result.status === 'refused' ? recovered() : result;
  } catch { return recovered(); }
 };
 const command = async (name: Lifecycle, input: unknown, suppliedAdapter: unknown): Promise<CommandResult> => {
  if (!withinBounds(input)) return { status: 'refused', code: 'bounds_exceeded' };
  const schema = name === 'stage' ? StageInput : name === 'activate' ? ActivateInput : name === 'deactivate' ? DeactivateInput : name === 'reconcile' ? ReconcileInput : name === 'bind' || name === 'review' || name === 'observe' ? AdvancingInput : name === 'withdraw' ? WithdrawInput : CommonInput;
  let detached: unknown; try { detached = structuredClone(input); } catch { return { status: 'refused', code: 'bounds_exceeded' }; }
  const parsed = schema.safeParse(detached); if (!parsed.success) return { status: 'refused', code: 'bounds_exceeded' };
  if (!inertIdentity(suppliedAdapter)) return { status: 'refused', code: 'live_adapter_not_admitted' };
  const request = parsed.data; const run = store.runs.get(request.runId); const prepared = run?.records[0];
  if (!capsule || suppliedAdapter !== adapter || !run || prepared?.kind !== 'prepared' || prepared.tenantRef !== tenantRef || (request.tenantRef !== undefined && request.tenantRef !== tenantRef)) return { status: 'refused', code: 'run_not_admitted' };
  if (name === 'stage') { const match = replay(request as StageRequest, run); if (match) return match; }
  if (name === 'activate' || name === 'deactivate') { const match = replayLifecycle(name, request as ActivateRequest | DeactivateRequest, run); if (match) return match; }
  if (name === 'reconcile') { const match = conclusiveReconcile(request as ReconcileRequest, run); if (match) return match; }
  if (request.expectedHead !== run.headDigest) return headConflict(run);
  if (name === 'reconcile') return reconcile(request as ReconcileRequest, run);
  if (name === 'deactivate') return deactivate(request as DeactivateRequest, run, prepared);
  const rule = transition(name, run.state);
  if (name === 'observe') return rule === 'evidence' ? observe(request as z.infer<typeof AdvancingInput>, run, prepared) : refuse(name, request, run, 'invalid_transition');
  if (rule !== 'advance') return refuse(name, request, run, rule === 'lookup' ? name === 'activate' ? 'already_active' : 'stage_conflict' : 'invalid_transition');
  if (name === 'withdraw') return append(name, request, run, { kind: 'withdrawn', reason: (request as z.infer<typeof WithdrawInput>).reason }, 'withdrawn');
  let raw: unknown;
  try { raw = await (adapter as BridgeAdapter).resolveBinding({ tenantRef, descriptor: prepared.descriptor }); } catch { return (name === 'stage' ? replay(request as StageRequest, run) : name === 'activate' ? replayLifecycle(name, request as ActivateRequest, run) : undefined) ?? refuse(name, request, run, 'adapter_read_failed'); }
  if (name === 'stage') { const match = replay(request as StageRequest, run); if (match) return match; }
  if (name === 'activate') { const match = replayLifecycle(name, request as ActivateRequest, run); if (match) return match; }
  if (store.runs.get(run.runId)?.headDigest !== request.expectedHead) return headConflict(run);
  const resolved = BindingResultSchema.safeParse(portData(raw)); if (!resolved.success) return refuse(name, request, run, 'adapter_result_invalid');
  const bound = run.records.find((r): r is Extract<BridgeRecord, { kind: 'bound' }> => r.kind === 'bound'); const binding = resolved.data.status === 'resolved' ? resolved.data.binding : undefined;
  // Staleness precedes binding/coverage/self-review, including a missing binding.
  const fallback: Binding = { tenantRef, sourceSystemRef: prepared.descriptor.sourceSystemRef, targetSystemRef: prepared.descriptor.targetSystemRef, sourceEntity: prepared.descriptor.sourceEntity, targetEntity: prepared.descriptor.targetEntity, adapterSchemaDigest: capsule.schemaDigest, ownershipCoverage: [] };
  if (!sameUpstream(prepared, binding ? bound : undefined, recomputeUpstream((request as z.infer<typeof AdvancingInput>).document, prepared, binding ?? fallback))) return refuse(name, request, run, 'stale_revision');
  if (name === 'activate' && !currentAcceptance((request as ActivateRequest).document, prepared)) return refuse(name, request, run, 'acceptance_not_current');
  if (!binding) return refuse(name, request, run, 'binding_unresolved');
  if (!covered(prepared, binding)) return refuse(name, request, run, 'ownership_coverage_missing');
  if (name === 'review' && (request.actor.ref === prepared.actor.ref || request.actor.ref === bound?.actor.ref)) return refuse(name, request, run, 'self_review');
  if (name === 'stage' || name === 'activate') {
   const review = reviewedRecord(run);
   if (!bound || !review || review.actor.ref === prepared.actor.ref || review.actor.ref === bound.actor.ref) return refuse(name, request, run, 'self_review');
   return name === 'stage' ? stage(request as StageRequest, run, prepared, bound) : beginLifecycle(name, request as ActivateRequest, run, prepared, bound);
  }
  if (stopped()) return refuse(name, request, run, 'kill_switch_engaged');
  return name === 'bind' ? append(name, request, run, { kind: 'bound', preparedDigest: prepared.digest, ...binding, bindingDigest: digestCanonical(binding) }, 'bound', true)
   : append(name, request, run, { kind: 'reviewed', preparedDigest: prepared.digest, boundDigest: bound?.digest, acceptanceId: prepared.acceptanceId, outcome: 'passed', permissionStatement: 'Review grants no runtime permission' }, 'reviewed', true);
 };
 const handle: Readonly<BridgeCoordinator> = Object.freeze({ prepare: (input: unknown) => prepare(input, adapter), bind: (input: unknown) => command('bind', input, adapter), review: (input: unknown) => command('review', input, adapter), stage: (input: unknown) => command('stage', input, adapter), activate: (input: unknown) => command('activate', input, adapter), observe: (input: unknown) => command('observe', input, adapter), reconcile: (input: unknown) => command('reconcile', input, adapter), deactivate: (input: unknown) => command('deactivate', input, adapter), withdraw: (input: unknown) => command('withdraw', input, adapter), current: (runId: string) => { const run = store.runs.get(runId); return run ? snapshot(run) : undefined; }, lookup: (runId: string, digest: string) => { const record = store.runs.get(runId)?.records.find(r => r.digest === digest); return record ? structuredClone(record) : undefined; }, lookupOperation: (runId: string, key: string) => { const op = store.operations.get(key); return op?.runId === runId ? operationView(op) : undefined; } });
 owners.set(handle, { prepare, command }); if (capsule) { capsule.attached = true; capsule.attachment = { effect: gate, inspect, observe: observations }; } return handle;
}
