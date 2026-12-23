import { applyEdit } from '../../../../src/blueprint/engagement/authoring';
import { recordAcceptance } from '../../../../src/blueprint/engagement/baselines';
import { q7Cases, q7Fields, q7Setup } from '../workbench/q7-support';
const practice = require('../../../../src/blueprint/practice/ui/practice-adapter.js');
// Synthetic test-only launch value, built at runtime so it is not a literal credential.
const SYNTHETIC_LAUNCH = ['synthetic', 'practice', 'launch'].join('-');

test('the new technical applicability control still faces the practice scenario allowlist', async () => {
  const { createPracticeApi } = require('../../../../src/blueprint/practice/api');
  const { PracticeStore } = require('../../../../src/blueprint/practice/sessions');
  const { loadScenarioRepository } = require('../../../../src/blueprint/practice/scenario');
  const { VERSION_POLICIES } = require('../../../../src/blueprint/practice/versionPolicy');
  const { HoldableRunner } = require('./holdableRunner'); const { counterDeps, T_LEARNER } = require('./support');
  const repository = loadScenarioRepository(undefined, { includeD2: true });
  const api = createPracticeApi({ store: new PracticeStore(), runner: new HoldableRunner(() => repository), repository, authoring: counterDeps(0xd1000001, T_LEARNER), now: () => T_LEARNER });
  const opened = await api.handle({ method: 'POST', path: '/api/practice/sessions', body: { scenarioId: 'd-mappings', scenarioVersion: 1, path: 'technical', ...VERSION_POLICIES.d2 } });
  expect(opened.status).toBe(200); const initial = opened.body; const id = initial.session.sessionId;
  const adapter = practice.create({ token: SYNTHETIC_LAUNCH, sessionId: id, initial, transport: async (path, options) => { const r = await api.handle({ method: 'POST', path, sessionId: id, body: JSON.parse(options.body) }); return { ok: r.status === 200, status: r.status, body: r.body }; } });
  const fields = { 'technicalApplicability.section': 'mapping_tests', 'technicalApplicability.value': 'not_applicable', 'technicalApplicability.reason': 'Synthetic reason' };
  for (const [key, value] of Object.entries(fields)) adapter.setPending(key, value);
  expect(await adapter.applySection('technicalApplicability')).toEqual({ ok: false, status: 403 });
  expect(adapter.snapshot()).toMatchObject({ document: initial.document, pending: fields }); adapter.dispose();
});

describe.each(q7Cases)('practice Q7 $section parity', entry => {
  function setup() {
    const ordinary = q7Setup(); let document = ordinary.document();
    const fields = q7Fields(document, entry);
    let epoch = 0; let count = 100;
    const deps = { newId: (prefix: string) => `${prefix}_${(++count).toString(16).padStart(8, '0')}`, now: () => '2026-10-31T01:00:00Z' };
    const sessionId = 'd'.repeat(64);
    const envelope = () => ({ ok: true, session: { sessionId, scenarioId: 'd-orientation', scenarioVersion: 1, scenarioSchemaVersion: 2, practiceSchemaVersion: 2, curriculumVersion: 2, graderVersion: 2, path: 'shared', revision: document.revision.number, epoch, evidenceGen: 0, dirty: false }, document, readiness: {}, lesson: { scenarioId: 'd-orientation', scenarioVersion: 1, path: 'shared', visible: { commands: ['edit', 'acceptance'] } } });
    let refused = false; let wait: (() => Promise<void>) | undefined;
    const requests: Record<string, any>[] = [];
    const adapter = practice.create({ token: SYNTHETIC_LAUNCH, sessionId, initial: envelope(), transport: async (_path, options) => {
      const request = JSON.parse(options.body); requests.push(request); await wait?.();
      if (refused) return { ok: false, status: 403, body: { ok: false } };
      const result = request.edit ? applyEdit(document, request.expectedRevision, request.edit, deps) : recordAcceptance(document, { ...request, audienceDigest: 'b'.repeat(64) }, deps);
      if (result.ok === false) throw new Error(result.message);
      document = result.document; epoch++;
      return { ok: true, status: 200, body: envelope() };
    } });
    for (const [key, value] of Object.entries(fields)) adapter.setPending(key, value);
    const submit = () => entry.section === 'acceptance' ? adapter.recordAcceptance() : adapter.applySection(entry.section);
    return { ordinary, adapter, requests, fields, submit, refuse: () => { refused = true; }, hold: (next: typeof wait) => { wait = next; } };
  }
  test('sends the same typed operation as the ordinary adapter', async () => {
    const f = setup(); for (const [key, value] of Object.entries(f.fields)) f.ordinary.adapter.setPending(key, value);
    expect(await (entry.section === 'acceptance' ? f.ordinary.adapter.recordAcceptance() : f.ordinary.adapter.applySection(entry.section))).toEqual({ ok: true });
    expect(await f.submit()).toEqual({ ok: true });
    if (entry.edit) expect(f.requests[0].edit).toEqual(f.ordinary.calls[0].edit);
    else expect(f.requests[0]).toMatchObject({ baselineId: f.fields['acceptance.baselineId'], supersedes: f.fields['acceptance.supersedes'] });
    expect(f.adapter.snapshot().pending).toEqual({}); f.adapter.dispose();
  });
  test('keeps inputs and document when the practice server refuses the operation', async () => {
    const f = setup(); const before = f.adapter.snapshot().document; f.refuse();
    expect(await f.submit()).toEqual({ ok: false, status: 403 });
    expect(f.adapter.snapshot()).toMatchObject({ document: before, pending: f.fields }); f.adapter.dispose();
  });
  const pendingFields = Object.keys(entry.fields).filter(key => entry.section === 'acceptance' ? key === 'acceptance.supersedes' : true);
  test.each(pendingFields)('keeps a newer %s version and its record binding', async key => {
    const f = setup(); let release: () => void = () => {};
    f.hold(() => new Promise<void>(resolve => { release = resolve; }));
    const saving = f.submit();
    // Re-entering the same text is a newer version, too.
    f.adapter.setPending(key, f.fields[key]); release(); expect(await saving).toEqual({ ok: true });
    expect(f.adapter.snapshot().pending[key]).toBe(f.fields[key]);
    if (entry.select && entry.section !== 'acceptance') expect(f.adapter.snapshot().pending[`${entry.section}.id`]).toBe(f.fields[`${entry.section}.id`]);
    f.adapter.dispose();
  });
});
