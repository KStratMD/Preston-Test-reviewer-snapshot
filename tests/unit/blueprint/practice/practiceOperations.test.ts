import { createPracticeApi } from '../../../../src/blueprint/practice/api';
import { loadScenarioRepository, type Scenario } from '../../../../src/blueprint/practice/scenario';
import { PracticeStore, initialState, serializePracticeState } from '../../../../src/blueprint/practice/sessions';
import { parsePracticeFile } from '../../../../src/blueprint/practice/practiceFile';
import { evaluateDRule } from '../../../../src/blueprint/practice/curriculumCriteria';
import { Author, correct, deps } from './curriculumAuthoring';
import { audienceProjectionDigest, projectBaseline } from '../../../../src/blueprint/engagement/packages/projection';
import { solveThrough } from './curriculumRegistry';
import { HoldableRunner } from './holdableRunner';
import { PracticeRunner } from '../../../../src/blueprint/practice/runner';
import type { PracticeOperation } from '../../../../src/blueprint/practice/contracts';
import { counterDeps, T_LEARNER } from './support';

const repository = loadScenarioRepository(undefined, { includeD2: true });
type Body = Record<string, any>;

function harness(realWorker = false) {
  const store = new PracticeStore(() => 9_000_000);
  const runner = new HoldableRunner(() => repository);
  const api = createPracticeApi({ store, runner: realWorker ? new PracticeRunner({ includeD2: true }) : runner, repository, authoring: counterDeps(0xe0000001, T_LEARNER), now: () => T_LEARNER });
  const open = async (scenario: Scenario, document = scenario.startDocument) => {
    const reservation = await store.reserve(); if (!reservation) throw new Error('capacity');
    const session = store.adopt(reservation, scenario, { ...initialState(scenario), document, checkpoint: document }, false);
    if (!session) throw new Error('adoption'); return session;
  };
  const post = (id: string, action: string, body: unknown, credential = id) => api.handle({ method: 'POST', path: `/api/practice/sessions/${id}/${action}`, sessionId: credential, body });
  const act = (s: Awaited<ReturnType<typeof open>>, action: string, body: Body = {}) => post(s.id, action, { expectedRevision: s.state.document.revision.number, expectedEpoch: s.state.epoch, ...body });
  return { api, store, runner, open, post, act };
}

describe('D operations on the internal session path', () => {
  it('legacy exports: teaches download newline parity within the existing three hints', () => {
    const scenario = repository.latest('d-import');
    if (!scenario) throw new Error('missing d-import');
    for (const task of scenario.tasks) expect(task.hints).toHaveLength(3);
    expect(scenario.tasks.find(task => task.id === 'exports')?.hints[1]).toContain('Like the CLI, each downloaded artifact appends one newline; the text preview stays unchanged.');
  });

  it('legacy exports: current server output requires all five inspections; edits stale grading and downloads', async () => {
    const h = harness(true); const imp = await solveThrough('d-import', 'projection'); const s = await h.open(imp.scenario, imp.final.document);
    const names = ['blueprint.export.json', 'proposal.md', 'backlog.md', 'control-matrix.md', 'test-plan.md'] as const;
    const check = () => h.act(s, 'check', { taskId: 'exports', answers: correct(imp.scenario, 'exports') });
    expect((await check()).body).toMatchObject({ assessment: { passed: false } });
    const generated = await h.act(s, 'legacy-exports', { mode: 'generate' }); expect(generated.status).toBe(200);
    const marker = (generated.body as Body).legacyExport;
    expect(marker).toMatchObject({ current: true, revision: s.state.document.revision.number, inspected: [], names });
    const cachedExport = s.legacyExport;
    if (!cachedExport) throw new Error('missing generated legacy export');
    const rawArtifacts = { ...cachedExport.artifacts };
    expect(rawArtifacts['blueprint.export.json'].endsWith('\n')).toBe(false);
    expect(rawArtifacts['proposal.md'].endsWith('\n')).toBe(true);
    const before = structuredClone(s.state.document);
    for (const artifact of names) {
      expect((await check()).body).toMatchObject({ assessment: { passed: false } });
      const inspected = await h.act(s, 'legacy-exports', { mode: 'inspect', exportId: marker.id, artifact });
      expect(inspected.status).toBe(200); const preview = (inspected.body as Body).preview;
      expect(preview.artifact).toBe(artifact); expect(preview.text.length).toBeGreaterThan(20);
      expect(preview.text).toBe(rawArtifacts[artifact]);
      const file = await h.act(s, 'legacy-exports', { mode: 'download', exportId: marker.id, artifact });
      expect(file.status).toBe(200);
      expect((file.body as Body).fileName).toMatch(/^practice-[a-f0-9]{32}\.(json|md)$/);
      expect(Buffer.from((file.body as Body).bytes, 'utf8')).toEqual(Buffer.from(rawArtifacts[artifact] + '\n', 'utf8'));
      if (artifact === 'proposal.md') expect((file.body as Body).bytes.endsWith('\n\n')).toBe(true);
      expect(s.legacyExport).toBe(cachedExport); expect(cachedExport.artifacts).toEqual(rawArtifacts);
      const reinspected = await h.act(s, 'legacy-exports', { mode: 'inspect', exportId: marker.id, artifact });
      expect(reinspected).toMatchObject({ status: 200, body: { preview: { artifact, text: rawArtifacts[artifact] } } });
      if (artifact === 'blueprint.export.json') expect(JSON.parse(preview.text)).toMatchObject({ spec: { mappings: [expect.objectContaining({ goldenCases: expect.arrayContaining([expect.objectContaining({ name: 'second order key' })]) })] }, attestations: [], validation: { executable: false } });
    }
    expect(s.state.document).toEqual(before); expect(s.packages).toEqual({}); expect(s.lastPackage).toBeUndefined();
    expect((await check()).body).toMatchObject({ assessment: { passed: true } });
    expect((await h.act(s, 'edit', { edit: { op: 'update_record', type: 'system', id: s.state.document.technical.systems[0].id, patch: { vendor: 'Changed after export' } } })).status).toBe(200);
    for (const artifact of names) for (const mode of ['inspect', 'download']) expect(await h.act(s, 'legacy-exports', { mode, exportId: marker.id, artifact })).toMatchObject({ status: 409, body: { error: 'stale_export' } });
    expect((await check()).body).toMatchObject({ assessment: { passed: false } });
    expect((await h.act(s, 'legacy-exports', { mode: 'generate' })).body).toMatchObject({ legacyExport: { current: true, inspected: [] } });
    expect((await check()).body).toMatchObject({ assessment: { passed: false } });
  }, 60000);

  it('legacy exports: cross-session, forged bytes, digest, artifact and stale guards are refused', async () => {
    const h = harness(true); const imp = await solveThrough('d-import', 'projection'); const s = await h.open(imp.scenario, imp.final.document); const other = await h.open(imp.scenario, imp.final.document);
    const before = structuredClone(s.state.document);
    for (const extra of [{ bytes: 'forged' }, { document: before }, { coveredDigest: 'f'.repeat(64) }, { evidence: {} }, { path: 'file.json' }]) expect(await h.act(s, 'legacy-exports', { mode: 'generate', ...extra })).toMatchObject({ status: 422 });
    expect(await h.act(s, 'check', { taskId: 'exports', answers: correct(imp.scenario, 'exports'), evidence: { legacyExport: { revision: before.revision.number, coveredDigest: 'f'.repeat(64), inspected: ['blueprint.export.json', 'proposal.md', 'backlog.md', 'control-matrix.md', 'test-plan.md'] } } })).toMatchObject({ status: 422 });
    expect(await h.post(s.id, 'legacy-exports', { mode: 'generate', expectedRevision: before.revision.number, expectedEpoch: s.state.epoch }, other.id)).toMatchObject({ status: 403 });
    expect(await h.act(s, 'legacy-exports', { mode: 'generate', expectedRevision: before.revision.number + 1 })).toMatchObject({ status: 409 });
    const generated = await h.act(s, 'legacy-exports', { mode: 'generate' }); const exportId = (generated.body as Body).legacyExport.id;
    for (const mode of ['inspect', 'download']) {
      expect(await h.act(other, 'legacy-exports', { mode, exportId, artifact: 'proposal.md' })).toMatchObject({ status: 409 });
      expect(await h.act(s, 'legacy-exports', { mode, exportId, artifact: '../proposal.md' })).toMatchObject({ status: 422 });
      expect(await h.act(s, 'legacy-exports', { mode, exportId, artifact: 'proposal.md', bytes: 'forged' })).toMatchObject({ status: 422 });
    }
    expect(s.state.document).toEqual(before);
  }, 30000);

  it('legacy exports: late worker output cannot publish after a covered edit', async () => {
    const h = harness(); const imp = await solveThrough('d-import', 'projection'); const s = await h.open(imp.scenario, imp.final.document);
    const hold = h.runner.hold('legacy_exports'); const pending = h.act(s, 'legacy-exports', { mode: 'generate' });
    expect(await Promise.race([hold.started.then(() => true), pending.then(() => false)])).toBe(true);
    expect((await h.act(s, 'edit', { edit: { op: 'update_record', type: 'system', id: s.state.document.technical.systems[0].id, patch: { vendor: 'Changed during export' } } })).status).toBe(200);
    hold.release(); expect(await pending).toMatchObject({ status: 409 });
    expect((await h.api.handle({ method: 'GET', path: `/api/practice/sessions/${s.id}`, sessionId: s.id })).body).toMatchObject({ legacyExport: null });
  });

  it('legacy exports: missing declarations refuse; reset and restore erase inspection authority', async () => {
    const h = harness(true); const imp = await solveThrough('d-import', 'projection'); const missing = structuredClone(imp.final.document); delete missing.technical.v1.metadata.id;
    const invalid = await h.open(imp.scenario, missing);
    expect(await h.act(invalid, 'legacy-exports', { mode: 'generate' })).toMatchObject({ status: 422, body: { error: 'export_refused' } });
    const s = await h.open(imp.scenario, imp.final.document);
    const produced = await h.act(s, 'legacy-exports', { mode: 'generate' }); const exportId = (produced.body as Body).legacyExport.id;
    for (const artifact of ['blueprint.export.json', 'proposal.md', 'backlog.md', 'control-matrix.md', 'test-plan.md']) expect((await h.act(s, 'legacy-exports', { mode: 'inspect', exportId, artifact })).status).toBe(200);
    expect((await h.act(s, 'check', { taskId: 'exports', answers: correct(imp.scenario, 'exports') })).body).toMatchObject({ assessment: { passed: true } });
    const saved = await h.act(s, 'save'); const bytes = (saved.body as Body).bytes;
    expect(bytes).not.toContain(exportId); expect(bytes).not.toContain('"legacyExport"');
    const restored = await h.api.handle({ method: 'POST', path: '/api/practice/sessions', body: { restore: bytes } });
    expect(restored.status).toBe(200); expect(restored.body).toMatchObject({ legacyExport: null });
    const restoredId = (restored.body as Body).session.sessionId;
    expect(await h.post(restoredId, 'legacy-exports', { expectedRevision: s.state.document.revision.number, expectedEpoch: s.state.epoch, mode: 'download', exportId, artifact: 'proposal.md' })).toMatchObject({ status: 409 });
    expect((await h.act(s, 'reset', { mode: 'task', confirm: true })).body).toMatchObject({ legacyExport: null });
    expect(await h.act(s, 'legacy-exports', { mode: 'download', exportId, artifact: 'proposal.md' })).toMatchObject({ status: 409 });
  }, 60000);

  it('records acceptance with a server-computed digest and rejects forged input', async () => {
    const h = harness(); const review = await solveThrough('d-review', 'conditional');
    const s = await h.open(review.scenario, review.states.conditional.document);
    const baseline = s.state.document.history.baselines[0];
    const body = { baselineId: baseline.id, audience: 'internal_full', actorRole: 'sponsor', actorRef: 'S-2', sourceRef: 'call', disposition: 'rejected', conditions: [] };
    expect(await h.act(s, 'acceptance', { ...body, audienceDigest: 'f'.repeat(64) })).toMatchObject({ status: 422 });
    expect((await h.act(s, 'acceptance', body)).status).toBe(200);
    expect(s.state.document.history.acceptances.at(-1)).toMatchObject({ audienceDigest: audienceProjectionDigest(projectBaseline(baseline, 'internal_full')), imported: false });
  });

  it('raw_import_path_url_and_cross_session_requests_refused', async () => {
    const h = harness(); const imp = await solveThrough('d-import'); const s = await h.open(imp.scenario, imp.final.document);
    const other = await h.open(imp.scenario); const before = JSON.stringify(s.state);
    for (const extra of [{ raw: '{}' }, { path: 'C:/file.json' }, { url: 'https://example.test/file' }, { document: {} }]) {
      expect(await h.act(s, 'v1-projection', extra)).toMatchObject({ status: 422 });
    }
    expect(await h.post(s.id, 'v1-projection', { expectedRevision: s.state.document.revision.number, expectedEpoch: s.state.epoch }, other.id)).toMatchObject({ status: 403 });
    expect(JSON.stringify(s.state)).toBe(before);
  });

  it('projects only the scenario-owned current document and bundled original', async () => {
    const h = harness(true); const imp = await solveThrough('d-import'); const s = await h.open(imp.scenario, imp.final.document);
    const result = await h.act(s, 'v1-projection');
    expect(result.status).toBe(200);
    expect((result.body as Body).projection.ok).toBe(true);
    expect((result.body as Body).roundTrips).toEqual([expect.objectContaining({ attachmentId: imp.names.attachment, faithful: false })]);
  }, 30000);

  it('timed_out_or_late_worker_cannot_publish', async () => {
    const h = harness(); const imp = await solveThrough('d-import'); const s = await h.open(imp.scenario, imp.final.document);
    h.runner.failNext('v1_projection' as PracticeOperation, 'compute_timeout');
    expect(await h.act(s, 'v1-projection')).toMatchObject({ status: 408 });
    const hold = h.runner.hold('v1_projection' as PracticeOperation); const pending = h.act(s, 'v1-projection');
    const started = await Promise.race([hold.started.then(() => true), pending.then(() => false)]);
    expect(started).toBe(true); if (!started) return;
    expect((await h.act(s, 'reset', { mode: 'course', confirm: true })).status).toBe(200);
    hold.release(); expect(await pending).toMatchObject({ status: 409 });
    const holdRelease = h.runner.hold('v1_projection' as PracticeOperation); const pendingRelease = h.act(s, 'v1-projection');
    const startedRelease = await Promise.race([holdRelease.started.then(() => true), pendingRelease.then(() => false)]);
    expect(startedRelease).toBe(true); if (!startedRelease) return;
    expect(await h.post(s.id, 'release', {})).toMatchObject({ status: 200 });
    holdRelease.release(); expect(await pendingRelease).toMatchObject({ status: 404 });
  });

  it('rejects a mixture of local and foreign mapping IDs without starting compute', async () => {
    const h = harness(); const k2 = await solveThrough('d-capstone-technical', 'handoff'); const s = await h.open(k2.scenario, k2.final.document);
    const local = s.state.document.technical.mappings[0].id;
    expect(await h.act(s, 'test-mappings', { mappingIds: [local, 'map_ffffffff'] })).toMatchObject({ status: 422 });
    expect(h.runner.calls).toEqual([]);
  });

  it('stale_or_forged_technical_evidence_cannot_grade_or_generate', async () => {
    const h = harness(); const k2 = await solveThrough('d-capstone-technical', 'handoff'); const s = await h.open(k2.scenario, k2.final.document);
    const baselineId = s.state.document.history.baselines.at(-1)?.id;
    if (!baselineId) throw new Error('fixture requires baseline');
    expect(await h.act(s, 'packages', { baselineId, audience: 'internal_full', technicalChecks: { forged: { ok: true } } })).toMatchObject({ status: 422 });
    expect(await h.act(s, 'check', { taskId: 'verify', answers: { choices: {} }, evidence: { technicalChecks: {} } })).toMatchObject({ status: 422 });
    expect(s.technicalChecks).toEqual({});
  });

  it('real worker evidence grades only while its technical contract remains current', async () => {
    const h = harness(true); const k2 = await solveThrough('d-capstone-technical', 'handoff'); const s = await h.open(k2.scenario, k2.final.document);
    const mappingIds = s.state.document.technical.mappings.map(m => m.id);
    const check = () => h.act(s, 'check', { taskId: 'verify', answers: correct(k2.scenario, 'verify') });
    expect((await check()).body).toMatchObject({ assessment: { passed: false } });
    expect((await h.act(s, 'test-mappings', { mappingIds })).status).toBe(200);
    expect((await check()).body).toMatchObject({ assessment: { passed: true } });
    const v1 = structuredClone(s.state.document.technical.v1);
    v1.exceptions[0].description = 'Changed exception description';
    expect((await h.act(s, 'edit', { edit: { op: 'set_technical_fields', patch: { v1 } } })).status).toBe(200);
    const nextBaseline = await h.act(s, 'baseline'); expect(nextBaseline.status).toBe(200);
    const nextId = (nextBaseline.body as Body).baseline.id;
    expect(await h.act(s, 'packages', { baselineId: nextId, audience: 'internal_full' })).toMatchObject({ status: 409, body: { error: 'stale_evidence' } });
    expect((await h.act(s, 'edit', { edit: { op: 'update_record', type: 'transport', id: k2.names.transport, patch: { product: 'Changed connector' } } })).status).toBe(200);
    expect((await check()).body).toMatchObject({ assessment: { passed: false } });
  }, 60000);

  it('both_audience_markers_require_same_current_baseline', async () => {
    const h = harness(); const k3 = await solveThrough('d-capstone-combined'); const s = await h.open(k3.scenario, k3.final.document);
    const baselineId = s.state.document.history.baselines.at(-1)?.id;
    if (!baselineId) throw new Error('fixture requires baseline');
    expect((await h.act(s, 'packages', { baselineId, audience: 'internal_full' })).status).toBe(200);
    expect((await h.act(s, 'packages', { baselineId, audience: 'external_review' })).status).toBe(200);
    const packages = (s as unknown as Body).packages as Body;
    expect(packages?.internal_full?.baselineId).toBe(baselineId);
    expect(packages?.external_review?.baselineId).toBe(baselineId);
    expect(packages?.internal_full?.technicalEvidenceDigest).toBe(packages?.external_review?.technicalEvidenceDigest);
    expect((await h.act(s, 'edit', { edit: { op: 'set_context', patch: { purpose: 'Changed after the baseline' } } })).status).toBe(200);
    expect(await h.act(s, 'packages', { baselineId, audience: 'internal_full' })).toMatchObject({ status: 409 });
  });

  it('package markers do not grade after the current document changes', async () => {
    const solved = await solveThrough('d-scope-delivery'); const state = solved.states.packages;
    const criterion = { id: 'packages-probe', kind: 'packages_current', args: { audiences: ['internal_full', 'external_review'] } } as const;
    expect(await evaluateDRule(solved.scenario, state.document, criterion as never, state.evidence)).toMatchObject({ met: true });
    const author = new Author(state.document, deps(0xee000001, T_LEARNER));
    author.edit({ op: 'set_context', patch: { purpose: 'Changed after packages were generated' } });
    expect(await evaluateDRule(solved.scenario, author.doc, criterion as never, state.evidence)).toMatchObject({ met: false });
    author.baseline();
    expect(await evaluateDRule(solved.scenario, author.doc, criterion as never, state.evidence)).toMatchObject({ met: false });
    const differentChecks = { ...state.evidence, technicalChecks: { map_ffffffff: { ok: true, issues: [], goldenPassed: 1, goldenTotal: 1, coveredDesignDigest: 'f'.repeat(64) } } };
    expect(await evaluateDRule(solved.scenario, state.document, criterion as never, differentChecks)).toMatchObject({ met: false });
    const split = { ...state.evidence, packages: { ...state.evidence.packages, internal_full: { ...state.evidence.packages.internal_full!, baselineId: 'bl_ffffffff' } } };
    expect(await evaluateDRule(solved.scenario, state.document, criterion as never, split)).toMatchObject({ met: false });
  });

  it('restore_and_reset_clear_server_evidence', async () => {
    const h = harness(); const k3 = await solveThrough('d-capstone-combined'); const s = await h.open(k3.scenario, k3.final.document);
    const baselineId = s.state.document.history.baselines.at(-1)?.id;
    if (!baselineId) throw new Error('fixture requires baseline');
    expect((await h.act(s, 'packages', { baselineId, audience: 'internal_full' })).status).toBe(200);
    expect(Object.keys((s as unknown as Body).packages ?? {})).toEqual(['internal_full']);
    expect((await h.act(s, 'reset', { mode: 'task', confirm: true })).status).toBe(200);
    expect((s as unknown as Body).packages).toEqual({}); expect(s.technicalChecks).toEqual({}); expect(s.contractValidation).toBeUndefined();
    const saved = await h.act(s, 'save');
    const bytes = (saved.body as Body).bytes as string;
    expect(bytes).not.toMatch(/technicalChecks|contractValidation|technicalEvidenceDigest/);
    const parsed = parsePracticeFile(bytes, repository); if (parsed.ok === false) throw new Error(parsed.code);
    const reservation = await h.store.reserve(); if (!reservation) throw new Error('capacity');
    const restored = h.store.adopt(reservation, k3.scenario, parsed.state, true); if (!restored) throw new Error('adoption');
    expect((restored as unknown as Body).packages).toEqual({}); expect(restored.technicalChecks).toEqual({}); expect(restored.contractValidation).toBeUndefined();
  });

  it('original custody rejects changes in the document or checkpoint on restore', async () => {
    const imp = await solveThrough('d-import');
    const file = JSON.parse(serializePracticeState(imp.scenario, { ...initialState(imp.scenario), document: imp.final.document, checkpoint: imp.states.repair.document }, T_LEARNER)) as Body;
    expect(parsePracticeFile(JSON.stringify(file), repository)).toMatchObject({ ok: true });
    for (const key of ['document', 'checkpoint']) {
      const altered = structuredClone(file); altered[key].attachments[0].findings = [];
      expect(parsePracticeFile(JSON.stringify(altered), repository)).toMatchObject({ ok: false });
      const extra = structuredClone(file); extra[key].attachments.push({ ...extra[key].attachments[0], id: 'att_ffffffff' });
      expect(parsePracticeFile(JSON.stringify(extra), repository)).toMatchObject({ ok: false });
    }
  });

  it('task and course reset retain the scenario-owned import original', async () => {
    const h = harness(); const imp = await solveThrough('d-import'); const s = await h.open(imp.scenario, imp.final.document);
    const original = imp.scenario.startDocument.attachments;
    expect((await h.act(s, 'reset', { mode: 'task', confirm: true })).status).toBe(200);
    expect(s.state.document.attachments).toEqual(original); expect(s.state.checkpoint.attachments).toEqual(original);
    expect((await h.act(s, 'reset', { mode: 'course', confirm: true })).status).toBe(200);
    expect(s.state.document.attachments).toEqual(original); expect(s.state.checkpoint.attachments).toEqual(original);
  });

  it('keeps C1 routes closed and D sessions out of the public catalog', async () => {
    const h = harness(); const c = repository.get('order-to-cash-discovery', 1) as Scenario; const s = await h.open(c);
    expect(await h.act(s, 'acceptance')).toMatchObject({ status: 404 });
    expect(await h.act(s, 'v1-projection')).toMatchObject({ status: 404 });
    const catalog = await h.api.handle({ method: 'GET', path: '/api/practice/catalog' });
    expect((catalog.body as Body).scenarios.every((entry: Body) => !entry.id.startsWith('d-'))).toBe(true);
    expect(await h.api.handle({ method: 'POST', path: '/api/practice/sessions', body: { scenarioId: 'd-review', path: 'discovery' } })).toMatchObject({ status: 422 });
  });
});
