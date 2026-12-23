import { sharedAdapterConformance } from '../workbench/adapter-conformance';
const practice = require('../../../../src/blueprint/practice/ui/practice-adapter.js');

const token = 'private-launch-token';
const sessionId = 'a'.repeat(64);

test('D adapter accepts a core version tuple and refuses unknown, optional and mixed tuples', async () => {
  const { createPracticeApi } = require('../../../../src/blueprint/practice/api');
  const { PracticeStore } = require('../../../../src/blueprint/practice/sessions');
  const { loadScenarioRepository } = require('../../../../src/blueprint/practice/scenario');
  const { VERSION_POLICIES } = require('../../../../src/blueprint/practice/versionPolicy');
  const { HoldableRunner } = require('./holdableRunner'); const { counterDeps, T_LEARNER } = require('./support');
  const repository = loadScenarioRepository(undefined, { includeD2: true });
  const api = createPracticeApi({ store: new PracticeStore(), runner: new HoldableRunner(() => repository), repository, authoring: counterDeps(0xd1000001, T_LEARNER), now: () => T_LEARNER });
  const opened = await api.handle({ method: 'POST', path: '/api/practice/sessions', body: { scenarioId: 'd-mappings', scenarioVersion: 1, path: 'technical', ...VERSION_POLICIES.d2 } });
  expect(opened.status).toBe(200); const initial = opened.body; const id = initial.session.sessionId;
  const transport = jest.fn(async (path: string, options: any) => { const r = await api.handle({ method: 'POST', path, sessionId: id, body: JSON.parse(options.body) }); return { ok: r.status === 200, status: r.status, body: r.body }; });
  for (const change of [{ scenarioId: 'd-optional-ai' }, { scenarioId: 'd-unknown' }, { graderVersion: 1 }, { scenarioVersion: 99 }, { path: 'optional' }]) {
    expect(() => practice.create({ token, sessionId: id, initial: { ...initial, session: { ...initial.session, ...change } }, transport })).toThrow();
  }
  expect(transport).not.toHaveBeenCalled();
  const adapter = practice.create({ token, sessionId: id, initial, transport });
  expect(adapter.adoptLessonEnvelope({ ...initial.session, mode: 'playground', epoch: initial.session.epoch + 1 })).toBe(false);
  adapter.setPending('purpose', 'A D draft');
  expect(await adapter.editContext()).toEqual({ ok: false, status: 403 }); // this exercise permits mapping updates only
  expect(adapter.snapshot().pending.purpose).toBe('A D draft'); adapter.discardPending();
  const mapping = adapter.snapshot().document.technical.mappings[0];
  adapter.setPending('fieldEdit.mapping', mapping.id); adapter.setPending('fieldEdit.index', '0');
  adapter.setPending('fieldEdit.source', mapping.fieldMappings[0].sourceField); adapter.setPending('fieldEdit.target', 'repairedTarget');
  expect(await adapter.applySection('fieldEdit')).toEqual({ ok: true });
  expect(adapter.snapshot().document.technical.mappings[0].fieldMappings[0].targetField).toBe('repairedTarget');
  const last = await api.handle({ method: 'GET', path: `/api/practice/sessions/${id}`, sessionId: id });
  expect(adapter.adoptLessonEnvelope({ ...last.body.session, evidenceGen: last.body.session.evidenceGen + 1 })).toBe(true);
  adapter.dispose();
});
const initialDocument = () => ({ context: { title: 'Original' }, revision: { number: 1 }, discovery: { questions: [], interviewNotes: '' }, evidence: [], capabilities: [], links: [], history: { baselines: [] } });
function setup(document = initialDocument()) {
  const server = structuredClone(document);
  const initial = { ok: true, session: { sessionId, scenarioId: 'order-to-cash-discovery', path: 'discovery', revision: 1, epoch: 0, evidenceGen: 0, dirty: false }, document, readiness: {}, lesson: { path: 'discovery', visible: { commands: ['edit', 'baseline', 'questionBank'], sections: [], capabilityIntentions: true } } };
  const calls: { path: string; options: any }[] = [];
  let handler = async (_path: string, options: any): Promise<any> => {
    const request = JSON.parse(options.body);
    if (request.edit?.op === 'set_context') Object.assign(server.context, request.edit.patch);
    server.revision.number++;
    return { ok: true, status: 200, body: { ...initial, session: { ...initial.session, revision: server.revision.number, epoch: server.revision.number - 1, dirty: true }, document: structuredClone(server) } };
  };
  const adapter = practice.create({ token, sessionId, initial, transport: (path: string, options: any) => { calls.push({ path, options }); return handler(path, options); } });
  return { adapter, calls, respond: (fn: typeof handler) => { handler = fn; } };
}

test('lesson envelopes reject wrong identity, stale counters, revisions, busy and disposed adapters', async () => {
  const { adapter, respond, calls } = setup();
  const valid = { sessionId, scenarioId: 'order-to-cash-discovery', path: 'discovery', revision: 1, epoch: 1, evidenceGen: 0, dirty: true };
  for (const change of [{ sessionId: 'b'.repeat(64) }, { scenarioId: 'other' }, { path: 'other' }, { epoch: 0 }, { epoch: -1 }, { revision: 2 }, { evidenceGen: -1 }]) expect(adapter.adoptLessonEnvelope({ ...valid, ...change })).toBe(false);
  expect(adapter.adoptLessonEnvelope(valid)).toBe(true);
  expect(adapter.adoptLessonEnvelope(valid)).toBe(false);
  let finish: (value: any) => void = () => {};
  respond(() => new Promise(resolve => { finish = resolve; }));
  adapter.setPending('title', 'draft'); const edit = adapter.editContext();
  expect(JSON.parse(calls[0].options.body).expectedEpoch).toBe(1);
  expect(adapter.adoptLessonEnvelope({ ...valid, epoch: 2 })).toBe(false);
  adapter.dispose(); expect(adapter.adoptLessonEnvelope({ ...valid, epoch: 2 })).toBe(false);
  finish({ ok: false, status: 409, body: {} }); await edit;
});

test('a blocked practice adapter refuses lesson envelopes', async () => {
  const { adapter, respond } = setup();
  respond(async () => ({ ok: false, status: 409, body: {} }));
  adapter.setPending('title', 'draft'); await adapter.editContext();
  expect(adapter.adoptLessonEnvelope({ sessionId, scenarioId: 'order-to-cash-discovery', path: 'discovery', revision: 1, epoch: 1, evidenceGen: 0 })).toBe(false);
  expect(adapter.snapshot()).toMatchObject({ blocked: 'conflict', pending: { title: 'draft' } });
});

describe('practice SharedAdapter conformance', () => {
  sharedAdapterConformance((document = initialDocument()) => setup(document).adapter, initialDocument);
});

test('discovery commands target practice routes with revision and epoch guards', async () => {
  const { adapter, calls } = setup();
  adapter.setPending('title', 'New title');
  expect(await adapter.editContext()).toEqual({ ok: true });
  expect(calls[0].path).toBe(`/api/practice/sessions/${sessionId}/edit`);
  expect(JSON.parse(calls[0].options.body)).toEqual({ expectedRevision: 1, expectedEpoch: 0, edit: { op: 'set_context', patch: { title: 'New title' } } });
  expect(adapter.snapshot().document.context.title).toBe('New title');
});

test('forbidden acceptance and technical commands perform no transport I/O', async () => {
  const { adapter, calls } = setup();
  for (const [key, value] of Object.entries({ 'technical.operatingNotes': 'notes', 'system.vendor': 'vendor', 'field.mapping': 'map', 'field.source': 'from', 'field.target': 'to', 'field.type': 'direct', 'field.required': 'yes', 'condition.acceptance': 'a', 'condition.id': 'c', 'condition.statement': 'text', 'revoke.acceptance': 'a', 'revoke.reason': 'reason', 'profile.value': 'integration_design', 'acceptance.baselineId': 'b', 'acceptance.actorRole': 'role', 'acceptance.actorRef': 'actor', 'acceptance.sourceRef': 'source' })) adapter.setPending(key, value);
  for (const section of ['technical', 'system', 'field', 'testtrace', 'condition', 'revoke', 'profile']) expect(await adapter.applySection(section)).toEqual({ ok: false });
  expect(await adapter.recordAcceptance()).toEqual({ ok: false });
  expect(calls).toHaveLength(0);
});

test.each(['conflict', 'uncertain'])('%s retains pending input and blocks unsafe mutations', async kind => {
  const { adapter, calls, respond } = setup();
  respond(async () => { if (kind === 'uncertain') throw new Error('network'); return { ok: false, status: 409, body: { ok: false, error: 'stale_revision' } }; });
  adapter.setPending('title', 'kept');
  expect((await adapter.editContext()).ok).toBe(false);
  expect(adapter.snapshot()).toMatchObject({ blocked: kind, pending: { title: 'kept' } });
  expect((await adapter.editContext()).ok).toBe(false);
  expect((await adapter.createBaseline()).ok).toBe(false);
  expect(calls).toHaveLength(1);
});

test('late completion after disposal cannot publish', async () => {
  const { adapter, respond } = setup();
  let finish: (value: any) => void = () => {};
  respond(() => new Promise(resolve => { finish = resolve; }));
  adapter.setPending('title', 'draft');
  const listener = jest.fn(); adapter.subscribe(listener);
  const result = adapter.editContext(); adapter.dispose();
  const count = listener.mock.calls.length;
  finish({ ok: true, status: 200, body: {} });
  expect((await result).ok).toBe(false);
  expect(listener).toHaveBeenCalledTimes(count);
});

test('snapshot never exposes credentials, including credentials present in input', () => {
  const { adapter } = setup();
  expect(JSON.stringify(adapter.snapshot())).not.toContain(token);
  expect(JSON.stringify(adapter.snapshot())).not.toContain(sessionId);
  adapter.setPending('title', token);
  expect(JSON.stringify(adapter.snapshot())).not.toContain(token);
  expect(adapter.snapshot().blocked).toBe('uncertain');
});


test.each([
  ['identity', { sessionId: 'b'.repeat(64) }],
  ['revision', { revision: 3 }],
  ['epoch', { epoch: 2 }],
])('a response with a stale %s is not adopted and blocks retries', async (_kind, changed) => {
  const { adapter, calls, respond } = setup();
  respond(async () => ({ ok: true, status: 200, body: { ok: true, session: { sessionId, scenarioId: 'order-to-cash-discovery', path: 'discovery', revision: 2, epoch: 1, ...changed }, document: { ...initialDocument(), revision: { number: 2 } }, readiness: {} } }));
  adapter.setPending('title', 'draft');
  expect((await adapter.editContext()).ok).toBe(false);
  expect(adapter.snapshot()).toMatchObject({ blocked: 'uncertain', pending: { title: 'draft' }, revision: 1 });
  await adapter.editContext(); expect(calls).toHaveLength(1);
});

test('a newer edit of pending input survives an earlier completion', async () => {
  const { adapter, respond } = setup(); let finish: (value: any) => void = () => {};
  respond(() => new Promise(resolve => { finish = resolve; }));
  adapter.setPending('title', 'first'); const result = adapter.editContext();
  adapter.setPending('title', 'second');
  finish({ ok: true, status: 200, body: { ok: true, session: { sessionId, scenarioId: 'order-to-cash-discovery', path: 'discovery', revision: 2, epoch: 1, dirty: true }, document: { ...initialDocument(), revision: { number: 2 }, context: { title: 'first' } }, readiness: {} } });
  expect(await result).toEqual({ ok: true });
  expect(adapter.snapshot().pending).toEqual({ title: 'second' });
});

test('disposal clears sensitive draft data from subsequent snapshots', () => {
  const { adapter } = setup(); adapter.setPending('title', token); adapter.dispose();
  expect(JSON.stringify(adapter.snapshot())).not.toContain(token);
});

test('practice adapter edits a real closed practice API session', async () => {
  const { createPracticeApi } = require('../../../../src/blueprint/practice/api');
  const { PracticeStore } = require('../../../../src/blueprint/practice/sessions');
  const { loadScenarioRepository } = require('../../../../src/blueprint/practice/scenario');
  const { HoldableRunner } = require('./holdableRunner');
  const { counterDeps, T_LEARNER } = require('./support');
  const repository = loadScenarioRepository();
  const api = createPracticeApi({ store: new PracticeStore(() => 5_000_000), runner: new HoldableRunner(() => repository), repository, authoring: counterDeps(0xd1000001, T_LEARNER), now: () => new Date(5_000_000).toISOString() });
  const start = await api.handle({ method: 'POST', path: '/api/practice/sessions', body: { scenarioId: 'order-to-cash-discovery', path: 'discovery' } });
  expect(start.status).toBe(200);
  const id = start.body.session.sessionId; const calls: string[] = [];
  const adapter = practice.create({ token, sessionId: id, initial: start.body, transport: async (path: string, options: any) => {
    calls.push(path);
    const result = await api.handle({ method: options.method, path, sessionId: options.headers['X-Practice-Session'], body: JSON.parse(options.body) });
    return { ok: result.status >= 200 && result.status < 300, status: result.status, body: result.body };
  } });
  adapter.setPending('purpose', 'A concrete purpose');
  adapter.setPending('currentProcess', 'A concrete process');
  expect(await adapter.editContext()).toEqual({ ok: true });
  expect(adapter.snapshot().document.context.purpose).toBe('A concrete purpose');
  expect(await adapter.createBaseline()).toEqual({ ok: true });
  expect(calls).toEqual([`/api/practice/sessions/${id}/edit`, `/api/practice/sessions/${id}/baseline`]);
});

test('pending input changed during an operation stays pending even if restored to the earlier value', async () => {
  const { adapter, respond } = setup(); let finish: (value: any) => void = () => {};
  respond(() => new Promise(resolve => { finish = resolve; }));
  adapter.setPending('title', 'first'); const result = adapter.editContext();
  adapter.setPending('title', 'second'); adapter.setPending('title', 'first');
  finish({ ok: true, status: 200, body: { ok: true, session: { sessionId, scenarioId: 'order-to-cash-discovery', path: 'discovery', revision: 2, epoch: 1, dirty: true }, document: { ...initialDocument(), revision: { number: 2 }, context: { title: 'first' } }, readiness: {} } });
  expect(await result).toEqual({ ok: true }); expect(adapter.snapshot().pending.title).toBe('first');
});

test('discovery supports editing a scope record and linking a decision', async () => {
  const { adapter, calls } = setup();
  adapter.setPending('edit.outcome.id', 'outcome-1'); adapter.setPending('edit.outcome.value', 'Revised');
  expect(await adapter.applySection('edit.outcome')).toEqual({ ok: true });
  expect(JSON.parse(calls[0].options.body).edit).toEqual({ op: 'update_record', type: 'outcome', id: 'outcome-1', patch: { statement: 'Revised' } });
  adapter.setPending('decided.requirement', 'req-1'); adapter.setPending('decided.decision', 'dec-1');
  expect(await adapter.applySection('decided')).toEqual({ ok: true });
  expect(JSON.parse(calls[1].options.body).edit).toEqual({ op: 'add_link', kind: 'decided_by', from: { type: 'requirement', id: 'req-1' }, to: { type: 'decision', id: 'dec-1' } });
});

test('construction rejects a session outside the discovery scenario without transport I/O', () => {
  const transport = jest.fn();
  const document = initialDocument();
  expect(() => practice.create({ token, sessionId, transport, initial: { session: { sessionId, scenarioId: 'other', path: 'discovery', revision: 1, epoch: 0 }, document, lesson: { path: 'discovery' } } })).toThrow();
  expect(transport).not.toHaveBeenCalled();
});

test('successful promotion preserves fields not submitted for that choice', async () => {
  const { adapter } = setup();
  for (const [key, value] of Object.entries({ 'promote.response': 'response-1', 'promote.kind': 'requirement', 'promote.statement': 'Requirement', 'promote.rationale': 'keep rationale', 'promote.role': 'keep role' })) adapter.setPending(key, value);
  expect(await adapter.applySection('promote')).toEqual({ ok: true });
  expect(adapter.snapshot().pending).toEqual({ 'promote.rationale': 'keep rationale', 'promote.role': 'keep role' });
});

test('empty fields irrelevant to a successful promotion do not block the baseline', async () => {
  const { adapter } = setup();
  for (const [key, value] of Object.entries({ 'promote.response': 'response-1', 'promote.kind': 'requirement', 'promote.statement': 'Requirement', 'promote.rationale': '', 'promote.role': '' })) adapter.setPending(key, value);
  expect(await adapter.applySection('promote')).toEqual({ ok: true });
  expect(adapter.snapshot().pending).toEqual({});
  expect(await adapter.createBaseline()).toEqual({ ok: true });
});

test('disposal from the busy notification prevents starting transport', async () => {
  const { adapter, calls } = setup(); adapter.setPending('title', 'draft');
  adapter.subscribe((state: { busy: boolean }) => { if (state.busy) adapter.dispose(); });
  expect((await adapter.editContext()).ok).toBe(false); expect(calls).toHaveLength(0);
});

test('disposal by one listener prevents subsequent listener notifications', () => {
  const { adapter } = setup(); const listener = jest.fn();
  adapter.subscribe(() => adapter.dispose()); adapter.subscribe(listener);
  adapter.setPending('title', 'draft'); expect(listener).not.toHaveBeenCalled();
});

test('temporary 409 compute_busy during verified acceptance does not lock the Practice adapter', async () => {
  const { createPracticeApi } = require('../../../../src/blueprint/practice/api');
  const { PracticeStore } = require('../../../../src/blueprint/practice/sessions');
  const { loadScenarioRepository } = require('../../../../src/blueprint/practice/scenario');
  const { VERSION_POLICIES } = require('../../../../src/blueprint/practice/versionPolicy');
  const { HoldableRunner } = require('./holdableRunner'); const { counterDeps, T_LEARNER } = require('./support');
  const repository = loadScenarioRepository(undefined, { includeD2: true });
  const runner = new HoldableRunner(() => repository);
  const api = createPracticeApi({ store: new PracticeStore(), runner, repository, authoring: counterDeps(0xd1000101, T_LEARNER), now: () => T_LEARNER });
  const opened = await api.handle({ method: 'POST', path: '/api/practice/sessions', body: { scenarioId: 'd-review', scenarioVersion: 1, path: 'reviewer', ...VERSION_POLICIES.d2 } });
  expect(opened.status).toBe(200);
  const initial = opened.body; const id = initial.session.sessionId;
  const transport = async (reqPath: string, options: { method?: string; body?: string }) => {
    const r = await api.handle({ method: options.method ?? 'POST', path: reqPath, sessionId: id, body: options.body ? JSON.parse(options.body) : undefined });
    return { ok: r.status === 200, status: r.status, body: r.body };
  };
  const adapter = practice.create({ token, sessionId: id, initial, transport });
  expect(await adapter.createBaseline()).toEqual({ ok: true });
  const baselineId = adapter.snapshot().document.history.baselines[0].id;
  const slot = runner.acquire('other-op');
  expect(slot).toBeDefined();
  for (const [k, v] of Object.entries({ 'acceptance.baselineId': baselineId, 'acceptance.audience': 'external_review', 'acceptance.actorRole': 'sponsor', 'acceptance.actorRef': 'reviewer', 'acceptance.sourceRef': 'call', 'acceptance.disposition': 'accepted' })) adapter.setPending(k, v);
  const busyRes = await adapter.recordAcceptance({ kind: 'manifest', manifestJson: '{}' });
  expect(busyRes).toMatchObject({ ok: false, status: 409, error: 'compute_busy' });
  expect(adapter.snapshot().blocked).toBeNull();
  slot?.release();
  expect(await adapter.recordAcceptance()).toEqual({ ok: true });
  adapter.dispose();
});
