import { applyEdit } from '../../../../src/blueprint/engagement/authoring';
import { q7Actions, q7Setup } from '../workbench/q7-support';
const practice = require('../../../../src/blueprint/practice/ui/practice-adapter.js');
// Synthetic test-only launch value, built at runtime so it is not a literal credential.
const SYNTHETIC_LAUNCH = ['synthetic', 'practice', 'launch'].join('-');

describe.each(q7Actions)('Q7 $section public operation', entry => {
  function setup(refuse = false) {
    const ordinary = q7Setup(); let document = ordinary.document(); let epoch = 0;
    const sessionId = 'd'.repeat(64); let count = 100;
    const requests: { edit: unknown }[] = [];
    const envelope = () => ({ ok: true, session: { sessionId, scenarioId: 'd-orientation', scenarioVersion: 1, scenarioSchemaVersion: 2, practiceSchemaVersion: 2, curriculumVersion: 2, graderVersion: 2, path: 'shared', revision: document.revision.number, epoch, evidenceGen: 0, dirty: true }, document, readiness: {}, lesson: { scenarioId: 'd-orientation', scenarioVersion: 1, path: 'shared', visible: { commands: ['edit'] } } });
    const adapter = practice.create({ token: SYNTHETIC_LAUNCH, sessionId, initial: envelope(), transport: async (_path, options) => {
      const request = JSON.parse(options.body); requests.push(request);
      if (refuse) return { ok: false, status: 403, body: { ok: false } };
      const result = applyEdit(document, request.expectedRevision, request.edit, { newId: prefix => `${prefix}_${(++count).toString(16).padStart(8, '0')}`, now: () => '2026-10-31T01:00:00Z' });
      if (result.ok === false) throw new Error(result.message);
      document = result.document; epoch++;
      return { ok: true, status: 200, body: envelope() };
    } });
    return { ordinary, adapter, requests, fields: entry.fields(document), before: structuredClone(document) };
  }
  test('ordinary and practice send the expected narrow operation', async () => {
    const f = setup();
    for (const adapter of [f.ordinary.adapter, f.adapter]) for (const [key, value] of Object.entries(f.fields)) adapter.setPending(key, value);
    expect(await f.ordinary.adapter.applySection(entry.section)).toEqual({ ok: true });
    expect(await f.adapter.applySection(entry.section)).toEqual({ ok: true });
    expect(f.requests[0].edit).toEqual(entry.edit(f.before));
    expect(f.requests[0].edit).toEqual(f.ordinary.calls[0].edit);
    expect(f.adapter.snapshot().pending).toEqual({}); f.adapter.dispose();
  });
  test('a refusal preserves the submitted input and document', async () => {
    const f = setup(true);
    for (const [key, value] of Object.entries(f.fields)) f.adapter.setPending(key, value);
    expect(await f.adapter.applySection(entry.section)).toEqual({ ok: false, status: 403 });
    expect(f.adapter.snapshot()).toMatchObject({ document: f.before, pending: f.fields }); f.adapter.dispose();
  });
});

test('review practice creates a private milestone and shares it only through the explicit public transaction', async () => {
  const { createPracticeApi } = require('../../../../src/blueprint/practice/api');
  const { PracticeStore } = require('../../../../src/blueprint/practice/sessions');
  const { loadScenarioRepository } = require('../../../../src/blueprint/practice/scenario');
  const { VERSION_POLICIES } = require('../../../../src/blueprint/practice/versionPolicy');
  const { HoldableRunner } = require('./holdableRunner'); const { counterDeps, T_LEARNER } = require('./support');
  const repository = loadScenarioRepository(undefined, { includeD2: true });
  const api = createPracticeApi({ store: new PracticeStore(), runner: new HoldableRunner(() => repository), repository, authoring: counterDeps(0xd1000001, T_LEARNER), now: () => T_LEARNER });
  const opened = await api.handle({ method: 'POST', path: '/api/practice/sessions', body: { scenarioId: 'd-review', scenarioVersion: 1, path: 'reviewer', ...VERSION_POLICIES.d2 } });
  expect(opened.status).toBe(200); const initial = opened.body; const id = initial.session.sessionId;
  const adapter = practice.create({ token: SYNTHETIC_LAUNCH, sessionId: id, initial, transport: async (path, options) => { const response = await api.handle({ method: 'POST', path, sessionId: id, body: JSON.parse(options.body) }); return { ok: response.status === 200, status: response.status, body: response.body }; } });
  adapter.setPending('milestone.title', 'Close pilot'); adapter.setPending('milestone.target', 'Month two');
  expect(await adapter.applySection('milestone')).toEqual({ ok: true });
  const milestone = adapter.snapshot().document.delivery.milestones.at(-1);
  expect(milestone.shareable).toBe(false);
  for (const [key, value] of Object.entries({ 'sharing.type': 'milestone', 'sharing.id': milestone.id, 'sharing.value': 'share' })) adapter.setPending(key, value);
  expect(await adapter.applySection('sharing')).toEqual({ ok: true });
  expect(adapter.snapshot().document.delivery.milestones.at(-1)).toMatchObject({ id: milestone.id, shareable: true });
  adapter.dispose();
});

describe('practice sharing choice changed while an earlier sharing edit is saving', () => {
  async function open() {
    const { createPracticeApi } = require('../../../../src/blueprint/practice/api');
    const { PracticeStore } = require('../../../../src/blueprint/practice/sessions');
    const { loadScenarioRepository } = require('../../../../src/blueprint/practice/scenario');
    const { VERSION_POLICIES } = require('../../../../src/blueprint/practice/versionPolicy');
    const { HoldableRunner } = require('./holdableRunner'); const { counterDeps, T_LEARNER } = require('./support');
    const repository = loadScenarioRepository(undefined, { includeD2: true });
    const api = createPracticeApi({ store: new PracticeStore(), runner: new HoldableRunner(() => repository), repository, authoring: counterDeps(0xd2000001, T_LEARNER), now: () => T_LEARNER });
    const opened = await api.handle({ method: 'POST', path: '/api/practice/sessions', body: { scenarioId: 'd-review', scenarioVersion: 1, path: 'reviewer', ...VERSION_POLICIES.d2 } });
    const id = opened.body.session.sessionId; const hold = { armed: false, refuse: false, release: () => {} };
    const adapter = practice.create({ token: SYNTHETIC_LAUNCH, sessionId: id, initial: opened.body, transport: async (path: string, options: { body: string }) => {
      if (hold.armed) { hold.armed = false; await new Promise<void>(resolve => { hold.release = resolve; }); }
      if (hold.refuse) { hold.refuse = false; return { ok: false, status: 403, body: { ok: false } }; }
      const response = await api.handle({ method: 'POST', path, sessionId: id, body: JSON.parse(options.body) }); return { ok: response.status === 200, status: response.status, body: response.body };
    } });
    const ids: string[] = [];
    for (const title of ['Close pilot', 'Open rollout']) { adapter.setPending('milestone.title', title); adapter.setPending('milestone.target', 'Month two'); expect(await adapter.applySection('milestone')).toEqual({ ok: true }); ids.push(adapter.snapshot().document.delivery.milestones.at(-1).id); }
    const shareable = (milestoneId: string) => adapter.snapshot().document.delivery.milestones.find((item: { id: string }) => item.id === milestoneId).shareable;
    const sharingPending = () => Object.fromEntries(Object.entries(adapter.snapshot().pending).filter(([key]) => key.startsWith('sharing.')));
    return { adapter, hold, ids, shareable, sharingPending };
  }
  test('keeps a choice moved to another record and applies it there', async () => {
    const { adapter, hold, ids: [first, second], shareable, sharingPending } = await open();
    for (const [key, value] of Object.entries({ 'sharing.type': 'milestone', 'sharing.id': first, 'sharing.value': 'share' })) adapter.setPending(key, value);
    hold.armed = true; const saving = adapter.applySection('sharing'); await new Promise(resolve => setImmediate(resolve));
    adapter.setPending('sharing.id', second);
    hold.release(); expect(await saving).toEqual({ ok: true }); expect(shareable(first)).toBe(true);
    expect(sharingPending()).toEqual({ 'sharing.type': 'milestone', 'sharing.id': second, 'sharing.value': 'share' });
    expect(await adapter.applySection('sharing')).toEqual({ ok: true }); expect(shareable(second)).toBe(true); expect(sharingPending()).toEqual({});
    adapter.dispose();
  });
  test('keeps a choice moved to another record when the earlier save is refused', async () => {
    const { adapter, hold, ids: [first, second], shareable, sharingPending } = await open();
    for (const [key, value] of Object.entries({ 'sharing.type': 'milestone', 'sharing.id': first, 'sharing.value': 'share' })) adapter.setPending(key, value);
    hold.armed = true; hold.refuse = true; const saving = adapter.applySection('sharing'); await new Promise(resolve => setImmediate(resolve));
    adapter.setPending('sharing.id', second);
    hold.release(); expect(await saving).toMatchObject({ ok: false }); expect(shareable(first)).toBe(false); expect(shareable(second)).toBe(false);
    expect(sharingPending()).toEqual({ 'sharing.type': 'milestone', 'sharing.id': second, 'sharing.value': 'share' });
    adapter.dispose();
  });
  test('clears a saved choice moved to another record and back before the save finished', async () => {
    const { adapter, hold, ids: [first, second], shareable, sharingPending } = await open();
    for (const [key, value] of Object.entries({ 'sharing.type': 'milestone', 'sharing.id': first, 'sharing.value': 'share' })) adapter.setPending(key, value);
    hold.armed = true; const saving = adapter.applySection('sharing'); await new Promise(resolve => setImmediate(resolve));
    adapter.setPending('sharing.id', second); adapter.setPending('sharing.id', first);
    hold.release(); expect(await saving).toEqual({ ok: true }); expect(shareable(first)).toBe(true);
    expect(sharingPending()).toEqual({}); expect(adapter.snapshot().pending).toEqual({});
    adapter.dispose();
  });
  test('keeps a new choice bound to the record it was made for', async () => {
    const { adapter, hold, ids: [first], shareable, sharingPending } = await open();
    for (const [key, value] of Object.entries({ 'sharing.type': 'milestone', 'sharing.id': first, 'sharing.value': 'share' })) adapter.setPending(key, value);
    hold.armed = true; const saving = adapter.applySection('sharing'); await new Promise(resolve => setImmediate(resolve));
    adapter.setPending('sharing.value', 'private');
    hold.release(); expect(await saving).toEqual({ ok: true }); expect(shareable(first)).toBe(true);
    expect(sharingPending()).toEqual({ 'sharing.type': 'milestone', 'sharing.id': first, 'sharing.value': 'private' });
    adapter.dispose();
  });
});
