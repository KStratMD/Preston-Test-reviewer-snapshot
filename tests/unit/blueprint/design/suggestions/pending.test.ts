import { createDesignSuggestionAdapter } from '../../../../../src/blueprint/design/suggestions/adapter';
import type { SuggestionAttempt } from '../../../../../src/blueprint/design/suggestions/types';
import { EngagementDocumentSchema } from '../../../../../src/blueprint/engagement/document';
import { installNetworkGuard } from '../networkGuard';
import { body, direct, drain, fixture, mappingId, presentation, success } from './fixtures';
let restore: () => void;
beforeEach(() => { restore = installNetworkGuard(); }); afterEach(() => restore());

function controlled() {
  let resolve: (value: SuggestionAttempt) => void = () => { throw Error('not started'); }; let calls = 0;
  const adapter = { descriptor: createDesignSuggestionAdapter({ mode: 'replay', clock: { now: () => 0, schedule: () => () => undefined }, script: { format: 'blueprint-design-replay', schemaVersion: 1, scriptId: 'controlled', provenance: 'scripted_mock', entries: [] } }).descriptor,
    suggest: () => { calls++; return new Promise<SuggestionAttempt>(r => { resolve = r; }); } };
  return { adapter, settle: () => resolve({ kind: 'ok', body: body([direct()]) }), settleWith: (value: SuggestionAttempt) => resolve(value), calls: () => calls };
}
it('inert refuses every action without projection or dispatch', async () => {
  const f = fixture({ adapter: createDesignSuggestionAdapter() });
  expect(await f.preview()).toEqual({ ok: false, error: 'not_configured' });
  expect(await f.session.status(undefined, f.fence)).toEqual({ ok: false, error: 'not_configured' });
  expect(f.host.state.document.revision.number).toBe(1);
});
it('strict request preview exposes exact bytes, admits once, and lost 202 recovers without a second dispatch', async () => {
  const c = controlled(), f = fixture({ adapter: c.adapter });
  expect(await f.session.status(undefined, f.fence)).toMatchObject({ ok: true, attemptId: null, result: null });
  const p = success(await f.preview()); expect(Object.keys(p).sort()).toEqual(['canonicalRequest', 'context', 'fields', 'kind', 'ok', 'optInKeys', 'requestDigest', 'requestPreviewId'].sort());
  expect(p.fields[1]).toEqual({ key: 's002', path: 'state', enumAvailable: true });
  const command = { requestPreviewId: p.requestPreviewId, requestDigest: p.requestDigest, ...f.expected() };
  expect(await f.session.request({ ...command, requestDigest: 'f'.repeat(64) }, f.fence)).toEqual({ ok: false, error: 'preview_mismatch' });
  const started = success(await f.session.request(command, f.fence)); expect(started.state).toBe('running');
  expect(await f.session.request(command, f.fence)).toEqual({ ok: false, error: 'preview_missing' });
  const recovered = success(await f.session.status(undefined, f.fence)); expect(recovered.attemptId).toBe(started.attemptId); expect(recovered.result).toEqual({ state: 'running' }); expect(c.calls()).toBe(1);
  c.settle(); await drain(); expect(await f.session.status(started.attemptId, f.fence)).toMatchObject({ result: { state: 'ready', suggestions: [direct()] } });
});
it('host deadline terminates abort-ignoring hang and queue remains available', async () => {
  const c = controlled(), f = fixture({ adapter: c.adapter }); const a = await f.start();
  expect(await f.session.status(a.attemptId, f.fence)).toMatchObject({ result: { state: 'running' } });
  f.clock.advance(30000, false);
  expect(await f.session.status(a.attemptId, f.fence)).toMatchObject({ result: { state: 'unavailable', reason: 'deadline' } });
  c.settle(); await drain(); f.clock.flush(); await drain();
  expect(await f.session.status(a.attemptId, f.fence)).toMatchObject({ result: { state: 'unavailable', reason: 'deadline' } }); expect(c.calls()).toBe(1);
});
it('late cancelled A cannot settle into B even with identical request bytes', async () => {
  const pending: ((v: SuggestionAttempt) => void)[] = [];
  const c = controlled(), f = fixture({ adapter: { ...c.adapter, suggest: () => new Promise(r => pending.push(r)) } });
  const a = await f.start(); await f.session.cancel(a.attemptId, f.fence); const b = await f.start();
  pending[0]({ kind: 'ok', body: body() }); await drain();
  expect(await f.session.status(b.attemptId, f.fence)).toMatchObject({ result: { state: 'running' } });
  pending[1]({ kind: 'ok', body: body() }); await drain();
  expect(await f.session.status(b.attemptId, f.fence)).toMatchObject({ result: { state: 'ready' } });
  expect(await f.session.status(a.attemptId, f.fence)).toMatchObject({ result: { state: 'cancelled', reason: 'operator_cancelled' } });
});
it.each(['catalog replacement', 'no-op rebind', 'ABA rebind', 'same-revision replacement', 'mapping edit', 'snapshot', 'document digest'] as const)('invalidates ready bodies and receipts for %s', async kind => {
  const f = fixture(); const p = await f.selection();
  if (kind === 'catalog replacement') f.host.change({ catalogGeneration: 2 });
  if (kind === 'no-op rebind') f.host.change({ bindingsGeneration: 2 });
  if (kind === 'ABA rebind') { f.host.change({ bindingsGeneration: 2, bindingsDigest: 'a'.repeat(64) }); f.host.change({ bindingsGeneration: 3, bindingsDigest: f.host.state.view!.bindingsDigest }); }
  if (kind === 'same-revision replacement') f.host.replaceDocument(structuredClone(f.host.state.document));
  if (kind === 'mapping edit') { const doc = EngagementDocumentSchema.parse(f.host.state.document); doc.technical.mappings[0].fieldMappings[0].isRequired = false; f.host.replaceDocument(doc, 0); }
  if (kind === 'snapshot') f.host.change({ snapshot: { ...f.host.state.snapshot, digest: 'f'.repeat(64) } });
  if (kind === 'document digest') f.host.change({ documentDigest: 'e'.repeat(64) });
  expect(await f.session.status(p.attemptId, f.fence)).toMatchObject({ result: { state: 'stale', reason: 'binding_changed' } });
  expect(await f.session.acceptDesignSuggestions({ attemptId: p.attemptId, selectionPreviewId: p.selectionPreviewId, selectionDigest: p.selectionDigest, reviewerRole: 'Reviewer', ...f.expected() }, f.fence)).toEqual({ ok: false, error: 'preview_missing' });
});
it('session-instance replacement, recovery epoch and lifecycle expiry invalidate captured work', async () => {
  for (const kind of ['instance', 'epoch', 'expiry'] as const) {
    const c = controlled(), f = fixture({ adapter: c.adapter }), a = await f.start();
    if (kind === 'instance') f.host.change({ sessionInstanceId: 'replacement' });
    if (kind === 'epoch') f.host.change({ mutationEpoch: 2 });
    if (kind === 'expiry') f.host.change({ lifecycle: 'expired' });
    c.settle(); await drain();
    if (kind === 'epoch') { expect(await f.session.status(a.attemptId, f.fence)).toEqual({ ok: false, error: 'mutation_epoch_changed' }); expect(await f.session.status(a.attemptId, { epoch: 2 })).toMatchObject({ result: { state: 'stale' } }); }
    else if (kind === 'instance') expect(await f.session.status(a.attemptId, f.fence)).toEqual({ ok: false, error: 'stale_binding' });
    else expect(await f.session.status(a.attemptId, f.fence)).toEqual({ ok: false, error: 'stale_binding' });
    f.session.destroy();
  }
});
it('second in-flight and eleventh attempt refuse; document replacement retains quota', async () => {
  const c = controlled(), f = fixture({ adapter: c.adapter }); const a = await f.start();
  const p = success(await f.preview()); expect(await f.session.request({ requestPreviewId: p.requestPreviewId, requestDigest: p.requestDigest, ...f.expected() }, f.fence)).toEqual({ ok: false, error: 'in_flight' });
  await f.session.cancel(a.attemptId, f.fence);
  for (let n = 1; n < 10; n++) { const next = await f.start(); await f.session.cancel(next.attemptId, f.fence); }
  f.host.replaceDocument(structuredClone(f.host.state.document));
  const last = success(await f.preview()); expect(await f.session.request({ requestPreviewId: last.requestPreviewId, requestDigest: last.requestDigest, ...f.expected() }, f.fence)).toEqual({ ok: false, error: 'attempt_quota' }); expect(c.calls()).toBe(10);
});
it('previews replace once and expire in five minutes without status extension', async () => {
  const f = fixture(), a = success(await f.preview()), b = success(await f.preview());
  expect(await f.session.request({ requestPreviewId: a.requestPreviewId, requestDigest: a.requestDigest, ...f.expected() }, f.fence)).toEqual({ ok: false, error: 'preview_missing' });
  f.clock.advance(299999); await f.session.status(undefined, f.fence); f.clock.advance(1);
  expect(await f.session.request({ requestPreviewId: b.requestPreviewId, requestDigest: b.requestDigest, ...f.expected() }, f.fence)).toEqual({ ok: false, error: 'preview_expired' });
  expect(await f.session.request({ requestPreviewId: b.requestPreviewId, requestDigest: b.requestDigest, ...f.expected() }, f.fence)).toEqual({ ok: false, error: 'preview_missing' });
});
it.each(['throw', 'reject', 'cancelled', 'malformed', 'oversize', 'empty'] as const)('maps %s without retries or false empty success', async kind => {
  const c = controlled(), f = fixture({ adapter: { ...c.adapter, suggest: () => {
    if (kind === 'throw') throw Error('PRIVATE-SENTINEL'); if (kind === 'reject') return Promise.reject(Error('PRIVATE-SENTINEL'));
    if (kind === 'cancelled') return Promise.resolve({ kind: 'unavailable', reason: 'cancelled' });
    return Promise.resolve({ kind: 'ok', body: kind === 'malformed' ? { responseVersion: 99, private: 'PRIVATE-SENTINEL' } : kind === 'oversize' ? { value: 'x'.repeat(256 * 1024) } : body([]) });
  } } }); const a = await f.start(); const r = success(await f.session.status(a.attemptId, f.fence));
  expect(r.result?.state).toBe(kind === 'empty' ? 'ready' : kind === 'cancelled' ? 'cancelled' : kind === 'malformed' || kind === 'oversize' ? 'rejected' : 'unavailable'); expect(JSON.stringify(r)).not.toContain('PRIVATE-SENTINEL');
});
it('two identical-document sessions cannot exchange preview or attempt IDs', async () => {
  const a = fixture(), b = fixture(), p = success(await a.preview());
  expect(await b.session.request({ requestPreviewId: p.requestPreviewId, requestDigest: p.requestDigest, ...b.expected() }, b.fence)).toEqual({ ok: false, error: 'preview_missing' });
  const s = await a.start(); expect(await b.session.status(s.attemptId, b.fence)).toEqual({ ok: false, error: 'attempt_missing' }); expect(await b.session.cancel(s.attemptId, b.fence)).toEqual({ ok: false, error: 'attempt_missing' });
});
it.each([
  { kind: 'request', mappingId, optInKeys: [], sessionId: 'forged' },
  { kind: 'request', mappingId, optInKeys: ['s002', 's002'] },
  { kind: 'request', mappingId, optInKeys: [], expectedSnapshot: { digest: '0'.repeat(64), generation: -1 } },
])('rejects wire authority and invalid primitives before action %j', async patch => {
  const f = fixture(); expect(await f.session.previewRequest({ ...f.expected(), ...patch }, f.fence)).toEqual({ ok: false, error: 'invalid_request' });
});
it('stale revision/snapshot, pre-aborted requests and presenter failures issue no authority', async () => {
  const f = fixture(); expect(await f.session.previewRequest({ kind: 'request', mappingId, optInKeys: [], ...f.expected(), expectedRevision: 0 }, f.fence)).toEqual({ ok: false, error: 'stale_revision' });
  expect(await f.session.previewRequest({ kind: 'request', mappingId, optInKeys: [], ...f.expected(), expectedSnapshot: { digest: 'f'.repeat(64), generation: 0 } }, f.fence)).toEqual({ ok: false, error: 'stale_snapshot' });
  const controller = new AbortController(); controller.abort(); expect(await f.session.previewRequest({ kind: 'request', mappingId, optInKeys: [], ...f.expected() }, { epoch: 1, signal: controller.signal })).toEqual({ ok: false, error: 'stale_binding' });
  for (const presenter of [() => { throw Error('PRIVATE'); }, () => Promise.resolve(presentation), () => ({ value: 1n }), () => ({ text: '\u0000'.repeat(400000) })]) {
    const g = fixture({ presenter }), a = await g.start(), before = g.host.state.suggestionState;
    const result = await g.session.previewSelection({ kind: 'selection', attemptId: a.attemptId, suggestionIds: ['g01'], ...g.expected() }, g.fence);
    expect(result).toMatchObject({ ok: false }); expect(g.host.state.document.revision.number).toBe(1);
    expect(JSON.stringify(g.host.state.suggestionState)).toBe('{}'); expect(before).toBeDefined();
  }
});
it('on-time ready survives the old deadline/timer and can be selected then accepted', async () => {
  const f = fixture(), a = await f.start(); f.clock.advance(31000, false);
  expect(await f.session.status(a.attemptId, f.fence)).toMatchObject({ result: { state: 'ready' } }); f.clock.fireEvenCancelled(); await drain();
  expect(await f.session.status(a.attemptId, f.fence)).toMatchObject({ result: { state: 'ready' } });
  const p = success(await f.session.previewSelection({ kind: 'selection', attemptId: a.attemptId, suggestionIds: ['g01'], ...f.expected() }, f.fence));
  f.clock.advance(29000, false);
  expect(await f.session.acceptDesignSuggestions({ attemptId: a.attemptId, selectionPreviewId: p.selectionPreviewId, selectionDigest: p.selectionDigest, reviewerRole: 'Reviewer', ...f.expected() }, f.fence)).toMatchObject({ result: { state: 'accepted' } });
});
it.each([29999, 30000])('settlement uses queue-processing time %i with delayed timer', async elapsed => {
  const c = controlled(), f = fixture({ adapter: c.adapter }), a = await f.start(); f.clock.advance(29999, false); c.settle();
  if (elapsed === 30000) f.clock.advance(1, false); await drain();
  expect(await f.session.status(a.attemptId, f.fence)).toMatchObject({ result: elapsed === 29999 ? { state: 'ready' } : { state: 'unavailable', reason: 'deadline' } });
  f.clock.flush(); await drain(); expect(await f.session.status(a.attemptId, f.fence)).toMatchObject({ result: elapsed === 29999 ? { state: 'ready' } : { state: 'unavailable', reason: 'deadline' } });
});
it('crossing deadline inside settlement installs no outcome and next read frees slot', async () => {
  const c = controlled(), f = fixture({ adapter: c.adapter }), a = await f.start(); f.clock.advance(29999, false); const before = f.host.state.suggestionState;
  f.host.validationAdvanceMs = 1; c.settle(); await drain(); expect(f.host.state.suggestionState).toBe(before); f.host.validationAdvanceMs = 0;
  expect(await f.session.status(a.attemptId, f.fence)).toMatchObject({ result: { state: 'unavailable', reason: 'deadline' } });
  const b = await f.start(); expect(b.state).toBe('running');
});
it('request admission itself applies overdue deadline before checking in-flight', async () => {
  const c = controlled(), f = fixture({ adapter: c.adapter }), a = await f.start(); f.clock.advance(30000, false);
  const p = success(await f.preview()); const b = success(await f.session.request({ requestPreviewId: p.requestPreviewId, requestDigest: p.requestDigest, ...f.expected() }, f.fence));
  expect(b.attemptId).not.toBe(a.attemptId); expect(await f.session.status(a.attemptId, f.fence)).toMatchObject({ result: { state: 'unavailable', reason: 'deadline' } });
});
it.each(['cancel', 'binding', 'supersede'] as const)('ready at31s retains %s precedence and old timer cannot affect new state', async mode => {
  const f = fixture(), a = await f.start(); f.clock.advance(31000, false);
  if (mode === 'cancel') await f.session.cancel(a.attemptId, f.fence);
  if (mode === 'binding') f.host.change({ bindingsGeneration: 2 });
  if (mode === 'supersede') await f.start();
  const r = success(await f.session.status(a.attemptId, f.fence)); expect(r.result?.state).toBe(mode === 'cancel' ? 'cancelled' : 'stale');
  f.clock.fireEvenCancelled(); await drain(); expect(await f.session.status(a.attemptId, f.fence)).toMatchObject({ result: r.result });
});
it('preview and dispatch final expiry consume no preview/quota and never persist deadlines', async () => {
  const c = controlled(), f = fixture({ adapter: c.adapter }), p = success(await f.preview()), before = f.host.state.suggestionState;
  f.host.validationAdvanceMs = 300000;
  expect(await f.preview()).toEqual({ ok: false, error: 'preview_expired' }); expect(f.host.state.suggestionState).toBe(before); f.host.validationAdvanceMs = 0;
  const q = success(await f.preview()), state = f.host.state.suggestionState;
  f.clock.advance(299999, false); f.host.validationAdvanceMs = 1;
  expect(await f.session.request({ requestPreviewId: q.requestPreviewId, requestDigest: q.requestDigest, ...f.expected() }, f.fence)).toEqual({ ok: false, error: 'preview_expired' }); expect(f.host.state.suggestionState).toBe(state); expect(c.calls()).toBe(0);
  f.host.validationAdvanceMs = 0;
  expect(Object.keys(f.host.state)).not.toContain('commitDeadlineAt'); expect(Object.keys(f.host.state)).not.toContain('transactionDeadlineAt');
  expect(await f.session.status(undefined, f.fence)).toMatchObject({ attemptId: null }); expect(p.requestPreviewId).not.toBe(q.requestPreviewId);
});
it.each(['commitDeadlineAt', 'transactionDeadlineAt'])('wire %s never grants deadline authority', async key => {
  const f = fixture(); expect(await f.session.previewRequest({ kind: 'request', mappingId, optInKeys: [], ...f.expected(), [key]: 99999999 }, f.fence)).toEqual({ ok: false, error: 'invalid_request' });
});
it('caller mutation of a status envelope cannot mint a ready batch or selection receipt', async () => {
  const c = controlled(), f = fixture({ adapter: c.adapter }), a = await f.start(), seen = success(await f.session.status(a.attemptId, f.fence));
  try { Object.assign(seen.result, { state: 'ready', batchDigest: 'f'.repeat(64), suggestions: [direct()] }); } catch { /* Frozen data is also safe. */ }
  expect(await f.session.previewSelection({ kind: 'selection', attemptId: a.attemptId, suggestionIds: ['g01'], ...f.expected() }, f.fence)).toEqual({ ok: false, error: 'not_ready' });
});
it('non-data presenter then member is refused without invoking its getter', async () => {
  let reads = 0; const f = fixture({ presenter: () => Object.defineProperty({}, 'then', { enumerable: true, get() { reads++; return undefined; } }) }), a = await f.start();
  expect(await f.session.previewSelection({ kind: 'selection', attemptId: a.attemptId, suggestionIds: ['g01'], ...f.expected() }, f.fence)).toEqual({ ok: false, error: 'operation_failed' }); expect(reads).toBe(0);
});
it('background work is independent of the admitted HTTP signal and destroy drops late results', async () => {
  const c = controlled(), f = fixture({ adapter: c.adapter }), p = success(await f.preview()), controller = new AbortController();
  const a = success(await f.session.request({ requestPreviewId: p.requestPreviewId, requestDigest: p.requestDigest, ...f.expected() }, { epoch: 1, signal: controller.signal }));
  controller.abort(); c.settle(); await drain(); expect(await f.session.status(a.attemptId, f.fence)).toMatchObject({ result: { state: 'ready' } });
  const g = controlled(), other = fixture({ adapter: g.adapter }); await other.start(); const state = other.host.state.suggestionState; other.session.destroy(); g.settle(); other.clock.fireEvenCancelled(); await drain();
  expect(other.host.state.suggestionState).toBe(state); expect(await other.session.status(undefined, other.fence)).toEqual({ ok: false, error: 'stale_binding' });
});
it.each([
  { kind: 'unavailable', reason: 'adapter_failure' },
  { kind: 'unavailable', reason: 'cancelled' },
  { kind: 'ok', body: { responseVersion: 99 } },
] satisfies SuggestionAttempt[])('every settlement outcome uses final host deadline: %j', async value => {
  const c = controlled(), f = fixture({ adapter: c.adapter }), a = await f.start(); f.clock.advance(29999, false); const old = f.host.state.suggestionState; f.host.validationAdvanceMs = 1;
  c.settleWith(value); await drain(); expect(f.host.state.suggestionState).toBe(old); f.host.validationAdvanceMs = 0;
  expect(await f.session.status(a.attemptId, f.fence)).toMatchObject({ result: { state: 'unavailable', reason: 'deadline' } });
});
it.each([
  ['undefined', undefined], ['null', null], ['primitive', 'PRIVATE-SENTINEL'],
  ['unknown kind', { kind: 'PRIVATE-SENTINEL', body: {} }],
  ['unknown reason', { kind: 'unavailable', reason: 'PRIVATE-SENTINEL' }],
  ['missing reason', { kind: 'unavailable' }], ['missing body', { kind: 'ok' }],
  ['extra key', { kind: 'unavailable', reason: 'deadline', private: 'PRIVATE-SENTINEL' }],
])('maps malformed adapter result envelopes to adapter_failure immediately: %s', async (_name, result) => {
  const c = controlled(), f = fixture({ adapter: { ...c.adapter, suggest: () => Promise.resolve(result as never) } }), a = await f.start();
  const status = await f.session.status(a.attemptId, f.fence);
  expect(status).toMatchObject({ result: { state: 'unavailable', reason: 'adapter_failure' } }); expect(JSON.stringify(status)).not.toContain('PRIVATE-SENTINEL');
});
it.each(['kind', 'reason', 'body'] as const)('does not invoke adapter result envelope getters: %s', async key => {
  let reads = 0; const result = Object.defineProperty(key === 'kind' ? {} : key === 'reason' ? { kind: 'unavailable' } : { kind: 'ok' }, key, { enumerable: true, get() { reads++; return key === 'kind' ? 'ok' : 'PRIVATE-SENTINEL'; } });
  const c = controlled(), f = fixture({ adapter: { ...c.adapter, suggest: () => Promise.resolve(result as never) } }), a = await f.start();
  expect(await f.session.status(a.attemptId, f.fence)).toMatchObject({ result: { state: 'unavailable', reason: 'adapter_failure' } }); expect(reads).toBe(0);
});
it.each(['descriptor', 'mode', 'adapterId'] as const)('rejects adapter descriptor getters without executing them: %s', key => {
  const c = controlled(); let reads = 0;
  const descriptor = key === 'descriptor' ? c.adapter.descriptor : Object.defineProperty({ ...c.adapter.descriptor }, key, { enumerable: true, get() { reads++; return key === 'mode' ? 'replay' : 'PRIVATE-SENTINEL'; } });
  const adapter = key === 'descriptor' ? Object.defineProperty({ suggest: c.adapter.suggest }, 'descriptor', { enumerable: true, get() { reads++; return descriptor; } }) : { ...c.adapter, descriptor };
  expect(() => fixture({ adapter: adapter as typeof c.adapter })).toThrow(TypeError); expect(reads).toBe(0);
});
it.each([{ egress: 'network' }, { mode: 'provider' }, { dataUseRow: 'A6' }, { provenance: 'model_result' }, { scriptSha256: 'PRIVATE-SENTINEL' }])('rejects inconsistent adapter descriptors before dispatch: %j', patch => {
  const c = controlled(); expect(() => fixture({ adapter: { ...c.adapter, descriptor: { ...c.adapter.descriptor, ...patch } as never } })).toThrow(TypeError);
});
it.each(['not_configured', 'cancelled', 'deadline', 'adapter_failure', 'replay_entry_missing', 'replay_entry_reused'] as const)('preserves closed adapter unavailable reason %s', async reason => {
  const c = controlled(), f = fixture({ adapter: { ...c.adapter, suggest: () => Promise.resolve({ kind: 'unavailable', reason }) } }), a = await f.start();
  expect(await f.session.status(a.attemptId, f.fence)).toMatchObject({ result: reason === 'cancelled' ? { state: 'cancelled', reason: 'adapter_cancelled' } : { state: 'unavailable', reason } });
});
