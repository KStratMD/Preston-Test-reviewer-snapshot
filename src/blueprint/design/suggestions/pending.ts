import { z } from 'zod';
import { boundedArray } from '../../discovery/contracts';
import { deepFreeze, type DeepReadonly } from '../../discovery/limits';
import { canonicalize, digestCanonical } from '../../engagement/canonical';
import type { AuthoringDeps } from '../../engagement/authoring';
import type { EngagementDocument, MappingRecord } from '../../engagement/document';
import { mappingDesignDigest } from '../../engagement/readiness';
import { checkMappingExecutionBounds } from '../../tutorial/limits';
import type { CatalogView } from '../binding';
import { DESIGN_LIMITS, type DesignClock } from '../limits';
import type { DesignSuggestionAdapter } from './adapter';
import { buildAcceptedDocument, checkOriginalForAcceptance } from './accept';
import { compileSuggestions } from './compile';
import { boundedJson, SuggestionJsonLimitError } from './json';
import { buildSuggestionRequest, previewSuggestionRequest } from './request';
import { validateSuggestionResponse } from './response';
import { SuggestionHostError, SuggestionCommitDeadlineError, type AcceptResponse, type AttemptBinding, type AttemptStatus, type DispatchResponse, type HostFence, type RequestPreviewResponse, type SelectionPreviewResponse, type SelectionProjection, type StatusResponse, type SuggestionAdapterDescriptor, type SuggestionAttempt, type SuggestionCommittedIdentity, type SuggestionContext, type SuggestionError, type SuggestionFailure, type SuggestionHostState, type SuggestionRequest, type SuggestionResult, type SuggestionSession, type SuggestionSessionHost, type SuggestionSnapshot, type SuggestionState } from './types';

const L = DESIGN_LIMITS.suggestions;
const Digest = z.string().regex(/^[a-f0-9]{64}$/), Revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const Snapshot = z.strictObject({ digest: Digest, generation: Revision });
const expected = { expectedRevision: Revision, expectedSnapshot: Snapshot };
const unique = (items: string[]) => new Set(items).size === items.length;
const requestSchema = z.strictObject({ kind: z.literal('request'), mappingId: z.string().min(1).max(64).refine(id => !!id.trim()), optInKeys: boundedArray(z.string().regex(/^[st][0-9]{3,4}$/), L.maxKeys).refine(unique), ...expected });
const dispatchSchema = z.strictObject({ requestPreviewId: Digest, requestDigest: Digest, ...expected });
const selectionSchema = z.strictObject({ kind: z.literal('selection'), attemptId: Digest, suggestionIds: boundedArray(z.string().regex(/^g(0[1-9]|1[0-9]|20)$/), L.maxSuggestions, 1).refine(unique), ...expected });
const acceptSchema = z.strictObject({ attemptId: Digest, selectionPreviewId: Digest, selectionDigest: Digest, ...expected, reviewerRole: z.string().trim().min(1).max(200) });

export function mappingSelectionWithinBounds(
  mapping: DeepReadonly<MappingRecord>, fieldMappings: SelectionProjection['fieldMappings'],
): boolean {
  try {
    checkMappingExecutionBounds({ mappings: [{ id: mapping.id, fieldMappings, goldenCases: mapping.goldenCases }] });
    return true;
  } catch {
    return false;
  }
}

const descriptorCommon = { adapterId: z.string().min(1), egress: z.literal('none') };
const descriptorSchema = z.discriminatedUnion('mode', [
  z.strictObject({ ...descriptorCommon, mode: z.literal('inert'), dataUseRow: z.literal('A4'), provenance: z.literal('none'), scriptId: z.null(), scriptSha256: z.null() }),
  z.strictObject({ ...descriptorCommon, mode: z.literal('replay'), dataUseRow: z.literal('A5'), provenance: z.literal('scripted_mock'), scriptId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/), scriptSha256: Digest }),
  z.strictObject({ ...descriptorCommon, egress: z.literal('provider'), mode: z.literal('live'), dataUseRow: z.literal('A5'),
    provenance: z.literal('live_model'), scriptId: z.null(), scriptSha256: z.null(),
    destination: z.string().url().refine(value => /^https?:\/\//.test(value)), model: z.string().trim().min(1) }),
]);
const unavailableReason = z.enum(['not_configured', 'cancelled', 'deadline', 'adapter_failure', 'replay_entry_missing', 'replay_entry_reused']);
export function normalizeDescriptor(adapter: DesignSuggestionAdapter): DeepReadonly<SuggestionAdapterDescriptor> {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(adapter, 'descriptor');
    if (!descriptor?.enumerable || !('value' in descriptor)) throw new TypeError();
    const parsed = descriptorSchema.safeParse(boundedJson(descriptor.value, L.maxResponseBytes));
    if (!parsed.success) throw new TypeError();
    const data = parsed.data;
    if (data.mode === 'live') return deepFreeze(data);
    return deepFreeze(data.mode === 'inert'
      ? { adapterId: data.adapterId, egress: 'none', mode: 'inert', dataUseRow: 'A4', provenance: 'none', scriptId: null, scriptSha256: null }
      : { adapterId: data.adapterId, egress: 'none', mode: 'replay', dataUseRow: 'A5', provenance: 'scripted_mock', scriptId: data.scriptId, scriptSha256: data.scriptSha256 });
  } catch { throw new TypeError('Invalid design adapter descriptor'); }
}
/** The envelope is unknown at runtime. Never execute its accessors or echo an
 * unadmitted reason. Keep body validation separate, including its byte refusal. */
function normalizeAttempt(value: unknown): SuggestionAttempt {
  const failure: SuggestionAttempt = { kind: 'unavailable', reason: 'adapter_failure' };
  try {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return failure;
    const proto = Object.getPrototypeOf(value);
    if (proto !== null && Object.getPrototypeOf(proto) !== null) return failure;
    const keys = Object.getOwnPropertyNames(value);
    if (keys.length !== 2 || Object.getOwnPropertySymbols(value).length || !keys.includes('kind')) return failure;
    const kind = Object.getOwnPropertyDescriptor(value, 'kind');
    if (!kind?.enumerable || !('value' in kind)) return failure;
    const memberKey = kind.value === 'ok' ? 'body' : kind.value === 'unavailable' ? 'reason' : undefined;
    if (!memberKey || !keys.includes(memberKey)) return failure;
    const member = Object.getOwnPropertyDescriptor(value, memberKey);
    if (!member?.enumerable || !('value' in member)) return failure;
    if (memberKey === 'body') return { kind: 'ok', body: member.value };
    const reason = unavailableReason.safeParse(member.value);
    return reason.success ? { kind: 'unavailable', reason: reason.data } : failure;
  } catch { return failure; }
}
const fail = (error: SuggestionError): SuggestionFailure => ({ ok: false, error });
function parse<T>(schema: z.ZodType<T>, input: unknown): T | undefined {
  try { const result = schema.safeParse(boundedJson(input, L.maxHttpRequestBytes)); return result.success ? result.data : undefined; } catch { return undefined; }
}
type Current = DeepReadonly<SuggestionHostState>;
interface Authority {
  binding: DeepReadonly<AttemptBinding>;
  documentIdentity: DeepReadonly<EngagementDocument>;
  documentDigest: string;
  snapshot: SuggestionSnapshot;
}
interface RequestRecord { id: string; expiresAt: number; authority: Authority; optInKeys: readonly string[]; request: DeepReadonly<SuggestionRequest>; canonicalRequest: string }
interface AttemptRecord { id: string; number: number; deadlineAt: number; status: AttemptStatus; authority?: Authority; request?: DeepReadonly<SuggestionRequest>; descriptor?: DeepReadonly<SuggestionAdapterDescriptor>; acceptedPreviewId?: string }
interface SettlementIdentity { id: string; instance: string; epoch: number; generation: number }
interface Handle { abort: AbortController; cancelTimer?: () => void }
interface Receipt { id: string; expiresAt: number; attemptId: string; authority: Authority; batchDigest: string; suggestionIds: readonly string[]; fieldMappings: SelectionProjection['fieldMappings']; selectionDigest: string; descriptor: DeepReadonly<SuggestionAdapterDescriptor> }
interface Store { owner?: object; attempts: readonly AttemptRecord[]; currentId?: string; request?: RequestRecord; receipt?: Receipt }
const states = new WeakMap<SuggestionState, Store>();
function stateToken(store: Store): SuggestionState {
  const token = Object.freeze({}) as SuggestionState;
  states.set(token, Object.freeze({ ...store, attempts: Object.freeze(store.attempts.map(record => Object.freeze({ ...record, status: deepFreeze(record.status) as AttemptStatus }))) }));
  return token;
}
export function createSuggestionState(): SuggestionState { return stateToken({ attempts: [] }); }
function terminal(record: AttemptRecord, status: AttemptStatus): AttemptRecord {
  return { id: record.id, number: record.number, deadlineAt: record.deadlineAt, status: deepFreeze(status) as AttemptStatus };
}
/** Exactly one shared initial deadline step for every coordinator transition. */
function applyDeadline(store: Store, t0: number): void {
  store.attempts = store.attempts.map(record => record.status.state === 'running' && t0 >= record.deadlineAt ? terminal(record, { state: 'unavailable', reason: 'deadline' }) : record);
}
function binding(current: Current, mappingId: string, requestDigest: string): AttemptBinding | undefined {
  const mapping = current.document.technical.mappings.find(m => m.id === mappingId && m.status === 'active');
  if (!mapping || !current.view || current.catalogDigest === null || current.bindingsDigest === null || current.view.catalogDigest !== current.catalogDigest || current.view.bindingsDigest !== current.bindingsDigest) return undefined;
  return { sessionId: current.sessionId, sessionInstanceId: current.sessionInstanceId, mutationEpoch: current.mutationEpoch, documentGeneration: current.documentGeneration, revision: current.document.revision.number, mappingId, mappingDesignDigest: mappingDesignDigest(mapping as MappingRecord), catalogDigest: current.catalogDigest, catalogGeneration: current.catalogGeneration, bindingsDigest: current.bindingsDigest, bindingsGeneration: current.bindingsGeneration, requestDigest };
}
function authority(current: Current, mappingId: string, requestDigest: string): Authority | undefined {
  const b = binding(current, mappingId, requestDigest);
  return b && Object.freeze({ binding: deepFreeze(b), documentIdentity: current.document, documentDigest: current.documentDigest, snapshot: Object.freeze({ ...current.snapshot }) });
}
function matches(a: Authority, current: Current): boolean {
  const b = binding(current, a.binding.mappingId, a.binding.requestDigest);
  return !!b && a.documentIdentity === current.document && a.documentDigest === current.documentDigest && a.snapshot.digest === current.snapshot.digest && a.snapshot.generation === current.snapshot.generation && canonicalize(a.binding) === canonicalize(b);
}
function context(current: Current): SuggestionContext { return { revision: current.document.revision.number, snapshot: { ...current.snapshot }, mutationEpoch: current.mutationEpoch }; }
function expectedError(current: Current, command: { expectedRevision: number; expectedSnapshot: SuggestionSnapshot }): SuggestionFailure | undefined {
  if (command.expectedRevision !== current.document.revision.number) return fail('stale_revision');
  if (command.expectedSnapshot.digest !== current.snapshot.digest || command.expectedSnapshot.generation !== current.snapshot.generation) return fail('stale_snapshot');
  return undefined;
}
function sameStore(a: Store, b: Store): boolean { return a.owner === b.owner && a.currentId === b.currentId && a.request === b.request && a.receipt === b.receipt && a.attempts.length === b.attempts.length && a.attempts.every((record, i) => record === b.attempts[i]); }
interface Change<T> { value: SuggestionResult<T>; installation?: { document: DeepReadonly<EngagementDocument>; identity: SuggestionCommittedIdentity }; commitDeadlineAt?: number }
interface Invalidated { request?: { id: string; error: SuggestionError }; receipt?: { id: string; error: SuggestionError } }

export function createSuggestionSession<Presentation>(host: SuggestionSessionHost, options: { adapter: DesignSuggestionAdapter; clock: DesignClock; newId(): string; presentSelection(current: Current, projection: DeepReadonly<SelectionProjection>, mappingId: string): Presentation; authoring: AuthoringDeps; commitCandidate?: Parameters<typeof buildAcceptedDocument>[6] }): SuggestionSession<Presentation> {
  const { adapter, clock, authoring } = options, owner = Object.freeze({});
  const descriptor = normalizeDescriptor(adapter);
  const handles = new Map<string, Handle>();
  let destroyed = false;
  let launchGeneration = 0;
  const newId = () => { const id = options.newId(); if (!Digest.safeParse(id).success) throw Error('Invalid host ID'); return id; };
  const dispose = (handle: Handle) => {
    try { handle.cancelTimer?.(); } catch { /* Cleanup cannot resurrect a terminal attempt. */ }
    try { handle.abort.abort(); } catch { /* Adapter cooperation is not authority. */ }
  };
  const stop = (id: string) => {
    const handle = handles.get(id); if (!handle) return; handles.delete(id); dispose(handle);
  };
  async function transact<T>(fence: HostFence, action: (current: Current, store: Store, t0: number, invalidated: Invalidated) => Change<T>, acceptance = false): Promise<SuggestionResult<T>> {
    if (destroyed) return fail('stale_binding');
    if (descriptor.mode !== 'replay') return fail('not_configured');
    const stopped: string[] = [];
    try {
      const value = await host.transact(fence, current => {
        const t0 = clock.now();
        if (destroyed || current.lifecycle !== 'live' || t0 >= current.expiresAt || fence.signal?.aborted) throw new SuggestionHostError('stale_binding');
        if (fence.epoch !== current.mutationEpoch) throw new SuggestionHostError('mutation_epoch_changed');
        const before = states.get(current.suggestionState);
        if (!before || before.owner && before.owner !== owner) throw new SuggestionHostError('stale_binding');
        const store: Store = { ...before, owner, attempts: [...before.attempts] }, invalidated: Invalidated = {};
        applyDeadline(store, t0);
        store.attempts = store.attempts.map(record => (record.status.state === 'running' || record.status.state === 'ready') && (!record.authority || !matches(record.authority, current)) ? terminal(record, { state: 'stale', reason: 'binding_changed' }) : record);
        if (store.request && (t0 >= store.request.expiresAt || !matches(store.request.authority, current))) {
          invalidated.request = { id: store.request.id, error: t0 >= store.request.expiresAt ? 'preview_expired' : 'stale_binding' }; store.request = undefined;
        }
        if (store.receipt && (t0 >= store.receipt.expiresAt || !matches(store.receipt.authority, current) || store.attempts.find(r => r.id === store.receipt?.attemptId)?.status.state !== 'ready' || store.currentId !== store.receipt.attemptId)) {
          invalidated.receipt = { id: store.receipt.id, error: t0 >= store.receipt.expiresAt ? 'preview_expired' : 'stale_binding' }; store.receipt = undefined;
        }
        const change = action(current, store, t0, invalidated);
        // DeepReadonly intentionally protects document arrays; its mapped callable
        // members need the original trusted read-only CatalogView signature here.
        let next: SuggestionHostState = { ...current, view: current.view as CatalogView, suggestionState: sameStore(before, store) ? current.suggestionState : stateToken(store) };
        if (change.installation) next = { ...next, document: change.installation.document, documentDigest: change.installation.identity.documentDigest, snapshot: { ...change.installation.identity.snapshot } };
        for (const record of before.attempts) if (record.status.state === 'running' && store.attempts.find(r => r.id === record.id)?.status.state !== 'running') stopped.push(record.id);
        return { next, value: change.value, ...(change.commitDeadlineAt !== undefined ? { commitDeadlineAt: change.commitDeadlineAt } : {}) };
      });
      for (const id of stopped) stop(id);
      return value;
    } catch (error) {
      if (error instanceof SuggestionCommitDeadlineError) return fail('preview_expired');
      if (error instanceof SuggestionHostError) return fail(error.code);
      return fail(acceptance ? 'commit_failed' : 'operation_failed');
    }
  }
  function update(store: Store, record: AttemptRecord) { store.attempts = store.attempts.map(old => old.id === record.id ? record : old); }
  function statusValue(current: Current, record?: AttemptRecord): StatusResponse { return boundedJson({ ok: true, context: context(current), attemptId: record?.id ?? null, result: record?.status ?? null }, L.maxHttpResponseBytes); }
  async function settle(captured: SettlementIdentity, event: { kind: 'timer' } | { kind: 'adapter'; result: SuggestionAttempt }): Promise<void> {
    if (destroyed || captured.generation !== launchGeneration) return;
    await transact<StatusResponse>({ epoch: captured.epoch }, (current, store) => {
      const record = store.attempts.find(r => r.id === captured.id);
      if (captured.generation !== launchGeneration || captured.instance !== current.sessionInstanceId || !record || store.currentId !== captured.id || record.status.state !== 'running' || !record.authority || !record.request || !matches(record.authority, current)) return { value: statusValue(current, record) };
      if (event.kind === 'timer') return { value: statusValue(current, record) }; // applyDeadline did the transition, or the timer fired early.
      const result = event.result;
      let status: AttemptStatus;
      if (result.kind === 'unavailable') status = result.reason === 'cancelled' ? { state: 'cancelled', reason: 'adapter_cancelled' } : { state: 'unavailable', reason: result.reason };
      else {
        const valid = validateSuggestionResponse(record.request, result.body);
        if (valid.ok === false) status = { state: 'rejected', reason: valid.error, issues: valid.issues, issuesOmitted: valid.issuesOmitted };
        else {
          const mapping = current.document.technical.mappings.find(m => m.id === record.authority?.binding.mappingId);
          const compiled = mapping && compileSuggestions(mapping, record.request, valid.suggestions);
          status = !compiled || compiled.ok === false ? { state: 'rejected', reason: 'invalid_candidate', issues: [{ code: 'invalid_candidate' }], issuesOmitted: 0 } : { state: 'ready', batchDigest: valid.batchDigest, suggestions: valid.suggestions };
        }
      }
      const nextRecord = status.state === 'ready' ? { ...record, status: deepFreeze(status) as AttemptStatus } : terminal(record, status);
      update(store, nextRecord);
      return { value: statusValue(current, nextRecord), commitDeadlineAt: record.deadlineAt };
    });
    // A typed final deadline refusal leaves the original running state installed.
    // Its next read/timer applies the deadline; never retry the adapter or settlement.
  }
  // These closures have no request-bearing local record in their lexical scope.
  function callbacks(captured: SettlementIdentity) {
    return {
      timer: () => { void settle(captured, { kind: 'timer' }); },
      failed: () => { void settle(captured, { kind: 'adapter', result: { kind: 'unavailable', reason: 'adapter_failure' } }); },
      result: (value: unknown) => settle(captured, { kind: 'adapter', result: normalizeAttempt(value) }),
    };
  }
  function start(record: AttemptRecord, generation: number) {
    if (destroyed || generation !== launchGeneration || !record.request || !record.authority) return;
    const handle: Handle = { abort: new AbortController() }; handles.set(record.id, handle);
    const handlers = callbacks({ id: record.id, instance: record.authority.binding.sessionInstanceId, epoch: record.authority.binding.mutationEpoch, generation });
    const remaining = Math.max(0, record.deadlineAt - clock.now());
    try { handle.cancelTimer = clock.schedule(remaining, handlers.timer); }
    catch { handlers.failed(); return; }
    if (destroyed || generation !== launchGeneration || handle.abort.signal.aborted || handles.get(record.id) !== handle) { dispose(handle); return; }
    if (!remaining) { handlers.timer(); return; }
    try { void Promise.resolve(adapter.suggest(record.request, record.authority.binding.requestDigest, record.number, handle.abort.signal)).then(handlers.result, handlers.failed); }
    catch { handlers.failed(); }
  }
  const session: SuggestionSession<Presentation> = {
    prepareInvalidation: state => {
      const before = states.get(state);
      if (destroyed || !before || before.owner && before.owner !== owner || launchGeneration === Number.MAX_SAFE_INTEGER) throw new TypeError('Invalid suggestion state');
      const generation = launchGeneration;
      let oldHandles = [...handles];
      const attempts = before.attempts.map(record => record.status.state === 'running' || record.status.state === 'ready'
        ? terminal(record, { state: 'stale', reason: 'binding_changed' })
        : { ...terminal(record, record.status), ...(record.acceptedPreviewId ? { acceptedPreviewId: record.acceptedPreviewId } : {}) });
      const next = stateToken({ owner, attempts, ...(before.currentId ? { currentId: before.currentId } : {}) });
      let consumed = false;
      return Object.freeze({ state: next, afterInstall: () => {
        if (consumed) return;
        consumed = true;
        const retiring = oldHandles;
        oldHandles = [];
        if (destroyed || launchGeneration !== generation) return;
        launchGeneration++;
        for (const [id, handle] of retiring) if (handles.get(id) === handle) { handles.delete(id); dispose(handle); }
      } });
    },
    previewRequest: async (raw, fence) => {
      const command = parse(requestSchema, raw); if (!command) return fail('invalid_request');
      return transact<RequestPreviewResponse>(fence, (current, store, t0) => {
        const e = expectedError(current, command); if (e) return { value: e };
        if (!current.view) return { value: fail('unbound') };
        const preview = previewSuggestionRequest(current.document, command.mappingId, current.view as CatalogView); if (preview.ok === false) return { value: preview };
        const built = buildSuggestionRequest(preview.preview, command.optInKeys); if (built.ok === false) return { value: built };
        const a = authority(current, command.mappingId, built.requestDigest); if (!a) return { value: fail('stale_binding') };
        const id = newId(), expiresAt = t0 + L.previewLifetimeMs;
        const value: RequestPreviewResponse = { ok: true, context: context(current), kind: 'request', requestPreviewId: id, requestDigest: built.requestDigest, canonicalRequest: built.canonicalRequest, fields: preview.preview.fields.map(f => ({ ...f })), optInKeys: [...built.request.optInKeys] };
        try { boundedJson(value, L.maxHttpResponseBytes); } catch (error) { return { value: fail(error instanceof SuggestionJsonLimitError ? 'response_too_large' : 'operation_failed') }; }
        store.request = Object.freeze({ id, expiresAt, authority: a, optInKeys: built.request.optInKeys, request: built.request, canonicalRequest: built.canonicalRequest });
        return { value, commitDeadlineAt: expiresAt };
      });
    },
    request: async (raw, fence) => {
      const command = parse(dispatchSchema, raw); if (!command) return fail('invalid_request'); let admitted: { record: AttemptRecord; generation: number } | undefined;
      const result = await transact<DispatchResponse>(fence, (current, store, t0, invalidated) => {
        const e = expectedError(current, command); if (e) return { value: e };
        const preview = store.request;
        if (!preview || preview.id !== command.requestPreviewId) return { value: fail(invalidated.request?.id === command.requestPreviewId ? invalidated.request.error : 'preview_missing') };
        if (command.requestDigest !== preview.authority.binding.requestDigest) return { value: fail('preview_mismatch') };
        if (store.attempts.some(r => r.status.state === 'running')) return { value: fail('in_flight') };
        if (store.attempts.length >= L.maxAttempts) return { value: fail('attempt_quota') };
        if (!current.view) return { value: fail('unbound') };
        const projected = previewSuggestionRequest(current.document, preview.authority.binding.mappingId, current.view as CatalogView); if (projected.ok === false) return { value: projected };
        const built = buildSuggestionRequest(projected.preview, preview.optInKeys); if (built.ok === false) return { value: built };
        if (built.requestDigest !== command.requestDigest || built.canonicalRequest !== preview.canonicalRequest) return { value: fail('preview_mismatch') };
        const id = newId();
        if (store.attempts.some(r => r.id === id) || id === preview.id || id === store.receipt?.id) throw Error('Host ID collision');
        const value: DispatchResponse = { ok: true, context: context(current), attemptId: id, state: 'running' };
        try { boundedJson(value, L.maxHttpResponseBytes); } catch { return { value: fail('response_too_large') }; }
        store.attempts = store.attempts.map(r => r.status.state === 'ready' ? terminal(r, { state: 'stale', reason: 'binding_changed' }) : r);
        const record: AttemptRecord = { id, number: store.attempts.length + 1, deadlineAt: t0 + L.deadlineMs, authority: preview.authority, request: built.request, descriptor, status: { state: 'running' } };
        admitted = { record, generation: launchGeneration };
        store.attempts = [...store.attempts, record]; store.currentId = id; store.request = undefined; store.receipt = undefined;
        return { value, commitDeadlineAt: preview.expiresAt };
      });
      if (result.ok && admitted) start(admitted.record, admitted.generation);
      return result;
    },
    status: async (id, fence) => {
      if (id !== undefined && !Digest.safeParse(id).success) return fail('invalid_request');
      return transact<StatusResponse>(fence, (current, store) => {
        const record = store.attempts.find(r => r.id === (id ?? store.currentId));
        return { value: id !== undefined && !record ? fail('attempt_missing') : statusValue(current, record) };
      });
    },
    cancel: async (id, fence) => {
      if (!Digest.safeParse(id).success) return fail('invalid_request');
      return transact<StatusResponse>(fence, (current, store) => {
        const record = store.attempts.find(r => r.id === id); if (!record) return { value: fail('attempt_missing') };
        if (record.status.state !== 'running' && record.status.state !== 'ready') return { value: statusValue(current, record) };
        const cancelled = terminal(record, { state: 'cancelled', reason: 'operator_cancelled' }); update(store, cancelled); if (store.receipt?.attemptId === id) store.receipt = undefined;
        return { value: statusValue(current, cancelled) };
      });
    },
    previewSelection: async (raw, fence) => {
      const command = parse(selectionSchema, raw); if (!command) return fail('invalid_request');
      return transact<SelectionPreviewResponse<Presentation>>(fence, (current, store, t0) => {
        const e = expectedError(current, command); if (e) return { value: e };
        const record = store.attempts.find(r => r.id === command.attemptId);
        if (!record) return { value: fail('attempt_missing') };
        if (record.id !== store.currentId || record.status.state !== 'ready' || !record.authority || !record.request || !record.descriptor) return { value: fail('not_ready') };
        const selected = new Set(command.suggestionIds);
        if (command.suggestionIds.some(id => record.status.state !== 'ready' || !record.status.suggestions.some(s => s.suggestionId === id))) return { value: fail('unknown_suggestion') };
        const suggestions = record.status.suggestions.filter(s => selected.has(s.suggestionId)), ids = suggestions.map(s => s.suggestionId);
        const mapping = current.document.technical.mappings.find(m => m.id === record.authority?.binding.mappingId); if (!mapping) return { value: fail('unknown_mapping') };
        if (mapping.fieldMappings.length + ids.length > L.maxFieldMappings) return { value: fail('mapping_limit') };
        const compiled = compileSuggestions(mapping, record.request, suggestions); if (compiled.ok === false) return { value: compiled };
        if (!mappingSelectionWithinBounds(mapping, compiled.fieldMappings)) return { value: fail('invalid_candidate') };
        const id = newId(), expiresAt = t0 + L.previewLifetimeMs;
        const selectionDigest = digestCanonical({ attemptId: record.id, binding: record.authority.binding, batchDigest: record.status.batchDigest, suggestionIds: ids, fieldMappings: compiled.fieldMappings });
        const projection = deepFreeze({ attemptId: record.id, selectionPreviewId: id, selectionDigest, suggestionIds: ids, fieldMappings: compiled.fieldMappings });
        let value: SelectionPreviewResponse<Presentation>;
        try {
          const diagnostics = options.presentSelection(current, projection, mapping.id);
          value = boundedJson({ ok: true as const, context: context(current), kind: 'selection' as const, ...projection, diagnostics }, L.maxHttpResponseBytes);
        } catch (error) { return { value: fail(error instanceof SuggestionJsonLimitError ? 'response_too_large' : 'operation_failed') }; }
        store.receipt = Object.freeze({ id, expiresAt, attemptId: record.id, authority: record.authority, batchDigest: record.status.batchDigest, suggestionIds: projection.suggestionIds, fieldMappings: projection.fieldMappings, selectionDigest, descriptor: record.descriptor });
        return { value, commitDeadlineAt: expiresAt };
      });
    },
    acceptDesignSuggestions: async (raw, fence) => {
      const command = parse(acceptSchema, raw); if (!command) return fail('invalid_request');
      return transact<AcceptResponse>(fence, (current, store, _t0, invalidated) => {
        const record = store.attempts.find(r => r.id === command.attemptId);
        if (record?.status.state === 'accepted' && record.acceptedPreviewId === command.selectionPreviewId && record.status.selectionDigest === command.selectionDigest) return { value: fail('already_accepted') };
        const receipt = store.receipt;
        if (!record || !receipt || receipt.attemptId !== command.attemptId || receipt.id !== command.selectionPreviewId) return { value: fail(invalidated.receipt?.id === command.selectionPreviewId ? invalidated.receipt.error : 'preview_missing') };
        const e = expectedError(current, command); if (e) return { value: e };
        if (receipt.selectionDigest !== command.selectionDigest) return { value: fail('preview_mismatch') };
        if (record.status.state !== 'ready' || store.currentId !== record.id || !record.request || !record.authority) return { value: fail('not_ready') };
        if (Object.keys(current.technicalChecks).length || current.contractValidation !== undefined) return { value: fail('evidence_present') };
        const originalRefusal = checkOriginalForAcceptance(current.document); if (originalRefusal) return { value: originalRefusal };
        const mapping = current.document.technical.mappings.find(m => m.id === receipt.authority.binding.mappingId); if (!mapping) return { value: fail('unknown_mapping') };
        const selected = record.status.suggestions.filter(s => receipt.suggestionIds.includes(s.suggestionId));
        const compiled = compileSuggestions(mapping, record.request, selected);
        if (compiled.ok === false || canonicalize(compiled.fieldMappings) !== canonicalize(receipt.fieldMappings)) return { value: fail('invalid_candidate') };
        if (compiled.fieldMappings.length > L.maxFieldMappings) return { value: fail('mapping_limit') };
        if (!mappingSelectionWithinBounds(mapping, compiled.fieldMappings)) return { value: fail('invalid_candidate') };
        const accepted = buildAcceptedDocument(current.document, mapping.id, receipt.fieldMappings, { descriptor: receipt.descriptor, requestDigest: receipt.authority.binding.requestDigest }, command.reviewerRole, authoring, options.commitCandidate);
        if (accepted.ok === false) return { value: accepted };
        const status = { state: 'accepted' as const, selectionDigest: receipt.selectionDigest, revision: accepted.document.revision.number };
        update(store, { ...terminal(record, status), acceptedPreviewId: receipt.id }); store.receipt = undefined; store.request = undefined;
        const identity = host.committedIdentity(accepted.document);
        const nextContext: SuggestionContext = { revision: accepted.document.revision.number, mutationEpoch: current.mutationEpoch, snapshot: { ...identity.snapshot } };
        return { value: { ok: true, context: nextContext, attemptId: record.id, result: status }, installation: { document: accepted.document, identity }, commitDeadlineAt: receipt.expiresAt };
      }, true);
    },
    destroy: () => { destroyed = true; for (const id of [...handles.keys()]) stop(id); },
  };
  return Object.freeze(session);
}
