import { createPracticeApi } from '../../../../src/blueprint/practice/api';
import { curriculumIssues, flattenReferenceFields, loadCurriculum, referenceDetails, REQUIRED_OUTCOMES, searchCurriculum, courseResponse, CURRICULUM_LIMITS, CourseSchema } from '../../../../src/blueprint/practice/curriculum';
import { loadScenarioRepository } from '../../../../src/blueprint/practice/scenario';
import { PracticeStore, initialState } from '../../../../src/blueprint/practice/sessions';
import { HoldableRunner } from './holdableRunner';
import { counterDeps, T_LEARNER } from './support';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createPracticeServer } from '../../../../src/blueprint/practice/server';
import { VERSION_POLICIES } from '../../../../src/blueprint/practice/versionPolicy';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { ProvenanceSchema } from '../../../../src/blueprint/practice/curriculum';

// Independent ordinary-source inventory: no authoring-script import or upstream Git in the portable suite.
const provenancePaths: Record<string, string> = {
  'engagement-document': 'src/blueprint/engagement/document.ts', 'package-projection': 'src/blueprint/engagement/packages/projection.ts',
  'persistence-compare': 'src/blueprint/engagement/persistence.ts', 'engagement-authoring': 'src/blueprint/engagement/authoring.ts',
  'readiness-stages': 'src/blueprint/engagement/readiness.ts', 'question-bank': 'src/blueprint/schema/questionnaire.ts',
  'engagement-references': 'src/blueprint/engagement/references.ts', 'engagement-records': 'src/blueprint/engagement/records.ts',
  'technical-contract': 'src/blueprint/engagement/contract.ts', 'v1-import': 'src/blueprint/engagement/interchange/v1Import.ts',
  'v1-projection': 'src/blueprint/engagement/interchange/v1Projection.ts', 'acceptance-state': 'src/blueprint/engagement/baselines.ts',
  'mapping-contract': 'src/domain/mapping/MappingContract.ts', 'transformation-kernel': 'src/domain/mapping/TransformationKernel.ts',
  'legacy-freshness': 'src/blueprint/freshness.ts', 'legacy-review-api': 'src/blueprint/githubReviews.ts',
  'legacy-blueprint-schema': 'src/blueprint/schema/blueprintSpec.ts', 'legacy-blueprint-cli': 'src/cli/blueprint.ts',
  'legacy-blueprint-export': 'src/blueprint/export/exportBlueprint.ts', 'package-artifacts': 'src/blueprint/engagement/packages/generate.ts',
  'ai-field-mapping-service': 'src/services/ai/AIFieldMappingService.ts', 'netsuite-proof-card': 'docs/review/proof-cards/netsuite-connector.md',
  'connector-registry': 'src/connectors/connectorRegistry.ts', 'reconciliation-types': 'src/services/reconciliationCenter/ReconciliationCenterTypes.ts',
  'lineage-types': 'src/services/lineage/LineageTypes.ts', 'workflow-central': 'src/services/WorkflowCentralService.ts',
};
const retainedS4b = new Set(['mapping-contract', 'transformation-kernel', 'legacy-freshness', 'legacy-review-api', 'legacy-blueprint-schema', 'legacy-blueprint-cli', 'legacy-blueprint-export']);
const repinned = new Set(['package-artifacts', 'ai-field-mapping-service', 'netsuite-proof-card', 'connector-registry', 'reconciliation-types', 'lineage-types', 'workflow-central']);
const HISTORICAL_ANCHOR = 'd3303f0f9a5c41036cf7395b338368dab3c73d73';
const CURRENT_ANCHOR = 'afa279bf3af9f9ae5b5fb52d27d9e1263783c4bb';
const anchorFor = (id: string) => retainedS4b.has(id) || repinned.has(id) ? CURRENT_ANCHOR : HISTORICAL_ANCHOR;

it('GP-D provenance contains the exact reviewed anchors and narrow current-source repins', () => {
  const raw = JSON.parse(readFileSync('src/blueprint/practice/assets/provenance.json', 'utf8'));
  expect(raw.entries).toHaveLength(26);
  expect(Object.fromEntries(raw.entries.map((e: { id: string; repoPath: string }) => [e.id, e.repoPath]))).toEqual(provenancePaths);
  for (const entry of raw.entries) {
    expect(entry.approvedAnchor).toBe(anchorFor(entry.id));
    expect(entry.revision).toBe(repinned.has(entry.id) || retainedS4b.has(entry.id) ? CURRENT_ANCHOR : '4855d333e61e6d7d707f6223eb79d12dddbb6081');
  }
});
it('GP-D provenance schema requires a full approvedAnchor while keeping it out of public DTOs', () => {
  const raw = JSON.parse(readFileSync('src/blueprint/practice/assets/provenance.json', 'utf8'));
  for (const entry of raw.entries) entry.approvedAnchor = anchorFor(entry.id);
  expect(ProvenanceSchema.safeParse(raw).success).toBe(true);
  for (const value of [undefined, CURRENT_ANCHOR.slice(0, 8), CURRENT_ANCHOR.toUpperCase(), 'not-an-anchor']) {
    const copy = structuredClone(raw); copy.entries[0].approvedAnchor = value;
    expect(ProvenanceSchema.safeParse(copy).success).toBe(false);
  }
  expect(JSON.stringify(courseResponse(load()))).not.toContain('approvedAnchor');
});
it('GP-D portable current-source symbols and snapshot hashes reject mutations without history', () => {
  const curriculum = load();
  const check = (candidate: typeof curriculum, read: (file: string) => string) => {
    // Check the entire closed path set before opening any current source.
    expect(Object.fromEntries(candidate.references.map(r => [r.id, r.repoPath]))).toEqual(provenancePaths);
    expect(curriculumIssues(candidate, repository)).toEqual([]);
    for (const reference of candidate.references) {
      const source = read(reference.repoPath);
      if (reference.repoPath.endsWith('.md')) expect(source).toContain(reference.symbol);
      else {
        const direct = new RegExp(`export\\s+(?:async\\s+)?(?:const|function|class|interface|type|enum)\\s+${reference.symbol}\\b`).test(source);
        const named = [...source.matchAll(/export\s+(?:type\s+)?\{([^}]+)\}/g)].flatMap(match => match[1].split(',').map(binding => binding.trim().split(/\s+as\s+/).at(-1)));
        expect(direct || named.includes(reference.symbol)).toBe(true);
      }
      if (repinned.has(reference.id) || retainedS4b.has(reference.id)) expect(createHash('sha256').update(source).digest('hex')).toBe(candidate.provenance.find(e => e.id === reference.provenanceId)?.sourceSha256);
    }
  };
  check(curriculum, file => readFileSync(file, 'utf8'));
  const badPath = structuredClone(curriculum); badPath.references[0].repoPath = ['src', 'unlisted.ts'].join('/'); const reader = jest.fn(() => '');
  expect(() => check(badPath, reader)).toThrow(); expect(reader).not.toHaveBeenCalled();
  const badText = structuredClone(curriculum); badText.references[0].text += ' changed';
  expect(() => check(badText, reader)).toThrow(); expect(reader).not.toHaveBeenCalled();
  expect(() => check(curriculum, file => readFileSync(file, 'utf8').replace(/export/g, 'changed'))).toThrow();
});

const repository = loadScenarioRepository(undefined, { includeD2: true });
const load = () => loadCurriculum(undefined, repository);

it('course describes optional and maintainer paths and refuses either missing description', () => {
  const curriculum = load();
  for (const id of ['optional', 'maintainer'] as const) {
    expect(curriculum.course.paths).toContainEqual(expect.objectContaining({ id, title: expect.any(String), summary: expect.any(String) }));
    const copy = structuredClone(curriculum);
    copy.course.paths = copy.course.paths.filter(p => p.id !== id);
    const affected = copy.course.modules.filter(m => m.path === id);
    expect(affected.length).toBeGreaterThan(0);
    const issues = curriculumIssues(copy, repository);
    for (const module of affected) expect(issues).toContain(`module ${module.id} uses a path the course does not describe`);
  }
});

it('catalog_rejects_missing_outcome_or_orphan_scenario', () => {
  const curriculum = load();
  expect(curriculumIssues(curriculum, repository)).toEqual([]);
  for (const outcome of REQUIRED_OUTCOMES) {
    const copy = structuredClone(curriculum);
    for (const m of copy.course.modules) if (m.mode === 'practice' || m.mode === 'simulation') m.outcomes = m.outcomes.filter(o => o.outcomeId !== outcome);
    expect(curriculumIssues(copy, repository).join(' ')).toContain(`required outcome ${outcome} is not taught`);
  }
  for (const scenario of repository.list()) {
    const copy = structuredClone(curriculum);
    copy.course.modules = copy.course.modules.filter(m => !('scenario' in m) || m.scenario.id !== scenario.id);
    expect(curriculumIssues(copy, repository).join(' ')).toContain(`scenario ${scenario.id}@${scenario.version} is an orphan`);
  }
  const copy = structuredClone(curriculum);
  const entry = copy.course.modules.find(m => 'scenario' in m)!;
  if (!('scenario' in entry)) throw new Error('missing practice module');
  entry.scenario.id = 'missing-scenario';
  expect(curriculumIssues(copy, repository).join(' ')).toContain('names unknown scenario');
  for (const m of curriculum.course.modules) if ('scenario' in m) expect(repository.get(m.scenario.id, m.scenario.version)).toBeDefined();
  expect(curriculum.course.modules.filter(m => 'scenario' in m && m.scenario.id.startsWith('d-')).every(m => m.availability === 'available')).toBe(true);
  const missingOptional = structuredClone(curriculum);
  missingOptional.course.modules = missingOptional.course.modules.filter(m => m.id !== 'd-optional-ai');
  expect(curriculumIssues(missingOptional, repository).join(' ')).toContain('optional outcome optional-ai is not taught');
});

it('reference_search_matches_displayed_value_export_type_question_and_glossary', () => {
  const curriculum = load();
  for (const term of ['approved', 'proposal.md']) {
    const result = searchCurriculum(curriculum, term);
    expect(result.ok && result.results.length).toBeTruthy();
  }
  expect(searchCurriculum(curriculum, 'approved')).toMatchObject({ results: expect.arrayContaining([expect.objectContaining({ id: 'blueprint-schema-fields' })]) });
  expect(searchCurriculum(curriculum, 'proposal.md')).toMatchObject({ results: expect.arrayContaining([expect.objectContaining({ id: 'package-artifacts' })]) });
  expect(searchCurriculum(curriculum, 'Which system owns each entity')).toMatchObject({ results: expect.arrayContaining([expect.objectContaining({ id: 'question-bank' })]) });
  expect(searchCurriculum(curriculum, 'golden case')).toMatchObject({ ok: true, results: expect.arrayContaining([expect.objectContaining({ kind: 'glossary' })]) });
  expect(searchCurriculum(curriculum, '.*')).toEqual({ ok: true, results: [], truncated: false });
  for (const term of ['', ' '.repeat(3), 'x'.repeat(121), { path: '../x' }]) expect(searchCurriculum(curriculum, term)).toEqual({ ok: false, code: 'invalid_query' });
});

it('host applies its token, origin, method and path protections to course reads', async () => {
  const server = createPracticeServer();
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const request = (path: string, method = 'GET', headers: Record<string, string> = {}, body = '') => new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers }, res => { let data = ''; res.setEncoding('utf8'); res.on('data', chunk => { data += chunk; }); res.on('end', () => resolve({ status: res.statusCode ?? 0, body: data })); });
    req.on('error', reject); req.end(body);
  });
  try {
    const token = (await request('/')).body.match(/[a-f0-9]{64}/)?.[0];
    expect(token).toBeDefined();
    const auth = { 'X-Practice-Token': token! };
    expect((await request('/api/practice/course')).status).toBe(403);
    expect((await request('/api/practice/course', 'GET', { ...auth, 'Sec-Fetch-Site': 'cross-site' })).status).toBe(403);
    const served = await request('/api/practice/course', 'GET', auth); expect(served.status).toBe(200);
    expect(Buffer.byteLength(served.body, 'utf8')).toBeLessThanOrEqual(CURRICULUM_LIMITS.courseBytes);
    expect(JSON.parse(served.body).course.referenceDetails[0].fields).toHaveLength(175);
    expect((await request('/api/practice/course/search', 'POST', { ...auth, Origin: 'http://example.invalid', 'Content-Type': 'application/json' }, '{"query":"approved"}')).status).toBe(403);
    expect((await request('/api/practice/course/search', 'POST', { ...auth, Origin: `http://127.0.0.1:${port}`, 'Content-Type': 'application/json' }, '{"query":"approved"}')).status).toBe(200);
    expect((await request('/api/practice/course/../catalog', 'GET', auth)).status).toBe(404);
    expect((await request('/api/practice/course?path=../x', 'GET', auth)).status).toBe(404);
    expect((await request('/api/practice/course', 'POST', auth)).status).toBe(405);
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});

it('reference_propagates_parent_optionality', () => {
  expect(flattenReferenceFields([{ name: 'parent', optional: true, children: [{ name: 'child', optional: false, children: [{ name: 'grandchild', optional: false, children: [] }] }] }])).toEqual([
    { path: 'parent', optional: true }, { path: 'parent.child', optional: true }, { path: 'parent.child.grandchild', optional: true },
  ]);
  expect(referenceDetails()[0]).toMatchObject({ fields: expect.arrayContaining([expect.objectContaining({ path: 'mappings[].fieldMappings[].transformationConfig.type', ownOptional: false, optional: true })]) });
});

it('S6 complete course response fits the unchanged UTF-8 bound and oversized multibyte content is rejected', () => {
  const curriculum = load(); const bytes = Buffer.byteLength(JSON.stringify(courseResponse(curriculum)), 'utf8');
  expect(CURRICULUM_LIMITS.courseBytes).toBe(262144); expect(bytes).toBeLessThanOrEqual(CURRICULUM_LIMITS.courseBytes);
  expect(courseResponse(curriculum).course.referenceDetails[0]).toMatchObject({ id: 'blueprint-schema-fields', fields: expect.any(Array) });
  const huge = structuredClone(curriculum);
  for (const m of huge.course.modules) if (m.mode === 'practice' || m.mode === 'simulation') for (const o of m.outcomes) { o.why = '字'.repeat(4000); o.example.body = '字'.repeat(4000); o.variation = '字'.repeat(4000); }
  expect(CourseSchema.safeParse(huge.course).success).toBe(true);
  expect(curriculumIssues(huge, repository)).toEqual(expect.arrayContaining([expect.stringMatching(/course response is .* the bound is 262144/)]));
});

it('S6 public DTO is structural text only and read/search requests preserve a genuinely started session', async () => {
  let now = 100000; const store = new PracticeStore(() => now); const runner = new HoldableRunner(() => repository); const curriculum = load();
  const api = createPracticeApi({ store, runner, repository, curriculum, authoring: counterDeps(0xe6120001, T_LEARNER), now: () => T_LEARNER });
  const start = await api.handle({ method: 'POST', path: '/api/practice/sessions', body: { scenarioId: 'd-orientation', scenarioVersion: 1, path: 'shared', ...VERSION_POLICIES.d2 } });
  expect(start.status).toBe(200); const session = store.get((start.body as { session: { sessionId: string } }).session.sessionId)!;
  try {
    const before = JSON.stringify({ session, size: store.size }); now += 60000;
    const response = await api.handle({ method: 'GET', path: '/api/practice/course' }); expect(response.status).toBe(200);
    const visit = (value: unknown) => {
      expect(typeof value).not.toBe('function');
      if (value && typeof value === 'object') for (const [key, child] of Object.entries(value)) { expect(['_zod', '_def', '~standard', 'properties', 'solution', 'hints', 'correctChoiceId', 'document', 'startDocument', 'provenance']).not.toContain(key); visit(child); }
    };
    visit(response.body);
    for (const query of ['mappings[].fieldMappings[].cardinality.tieBreak.direction', 'LOOKUPTABLE', 'source_wins', 'backlog.md']) {
      const found = await api.handle({ method: 'POST', path: '/api/practice/course/search', body: { query } }); expect(found).toMatchObject({ status: 200, body: { ok: true, results: expect.arrayContaining([expect.objectContaining({ id: 'blueprint-schema-fields' })]) } });
    }
    expect(JSON.stringify({ session, size: store.size })).toBe(before);
    const changed = courseResponse(curriculum); const first = changed.course.referenceDetails[0]; if ('fields' in first) first.fields[0].path = 'poisoned';
    expect(JSON.stringify(courseResponse(curriculum))).not.toContain('poisoned');
  } finally { await store.release(session.id); }
});

it('course and search reads do not renew or mutate sessions', async () => {
  let now = 100000; const store = new PracticeStore(() => now); const curriculum = load();
  const api = createPracticeApi({ store, runner: new HoldableRunner(() => repository), repository, authoring: counterDeps(0xe2000001, T_LEARNER), now: () => new Date(now).toISOString(), curriculum });
  const scenario = repository.get('order-to-cash-discovery', 1)!; const reservation = await store.reserve(); const session = store.adopt(reservation!, scenario, initialState(scenario), false)!;
  const before = JSON.stringify({ activity: session.lastActivity, state: session.state, size: store.size }); now += 60000;
  expect((await api.handle({ method: 'GET', path: '/api/practice/course' })).status).toBe(200);
  expect((await api.handle({ method: 'POST', path: '/api/practice/course/search', body: { query: 'approved' } })).status).toBe(200);
  for (const body of [{ query: 'a', path: '../x' }, { query: 'a', url: 'https://example.test' }, {}]) expect((await api.handle({ method: 'POST', path: '/api/practice/course/search', body })).status).toBe(422);
  expect(JSON.stringify({ activity: session.lastActivity, state: session.state, size: store.size })).toBe(before);
});

it('core D course starts require the exact scenario and version-policy tuple', async () => {
  const curriculum = load(); const store = new PracticeStore();
  const api = createPracticeApi({ store, runner: new HoldableRunner(() => repository), repository, curriculum, authoring: counterDeps(0xe2000001, T_LEARNER), now: () => T_LEARNER });
  const valid = { scenarioId: 'd-orientation', scenarioVersion: 1, path: 'shared', ...VERSION_POLICIES.d2 };
  const start = (body: unknown) => api.handle({ method: 'POST', path: '/api/practice/sessions', body });
  for (const body of [
    { scenarioId: valid.scenarioId, path: valid.path }, { ...valid, scenarioVersion: 2 }, { ...valid, scenarioVersion: '1' },
    { ...valid, scenarioId: 'd-unknown' }, { ...valid, path: 'technical' }, { ...valid, graderVersion: 1 },
    { ...valid, scenarioSchemaVersion: 1 }, { ...valid, practiceSchemaVersion: '2' }, { ...valid, curriculumVersion: 1 },
  ]) { expect((await start(body)).status).toBe(422); expect(store.size).toBe(0); }
  const modules = curriculum.course.modules.filter(m => m.mode === 'practice' && m.path !== 'optional' && m.scenario.id.startsWith('d-'));
  expect(modules).toHaveLength(12);
  for (const module of modules) {
    if (module.mode !== 'practice') throw new Error('expected practice');
    const response = await start({ ...valid, scenarioId: module.scenario.id, scenarioVersion: module.scenario.version, path: module.path });
    expect(response.status).toBe(200);
    const dto = response.body as { session: { sessionId: string; scenarioId: string; revision: number; epoch: number } };
    expect(dto.session.scenarioId).toBe(module.scenario.id);
    const report = await api.handle({ method: 'POST', path: `/api/practice/sessions/${dto.session.sessionId}/report`, sessionId: dto.session.sessionId, body: { expectedRevision: dto.session.revision, expectedEpoch: dto.session.epoch } });
    expect(report.status).toBe(200);
    expect(JSON.parse((report.body as { bytes: string }).bytes)).toMatchObject({ reportSchemaVersion: 2, curriculumVersion: 2, graderVersion: 2 });
    await store.release(dto.session.sessionId);
  }
  const defaults = loadScenarioRepository();
  const defaultApi = createPracticeApi({ store, runner: new HoldableRunner(() => defaults), repository: defaults, authoring: counterDeps(0xe2000001, T_LEARNER), now: () => T_LEARNER });
  expect((await defaultApi.handle({ method: 'POST', path: '/api/practice/sessions', body: valid })).status).toBe(422);
});

it('optional and maintainer entries are present and startable only through their own modes', async () => {
  const curriculum = load(); const store = new PracticeStore();
  const api = createPracticeApi({ store, runner: new HoldableRunner(() => repository), repository, curriculum, authoring: counterDeps(0xe3000001, T_LEARNER), now: () => T_LEARNER });
  for (const [id, mode] of Object.entries({ 'd-optional-ai': 'simulation', 'd-optional-connectors': 'simulation', 'd-optional-customer': 'practice', 'd-optional-reconciliation': 'simulation', 'd-optional-workflow': 'simulation', 'd-maintainer-v1': 'simulation' })) {
    const module = curriculum.course.modules.find(m => m.id === id)!;
    expect(module).toMatchObject({ mode, availability: 'available', scenario: { id, version: 1 } });
    const body = { scenarioId: id, scenarioVersion: 1, path: module.path, ...VERSION_POLICIES.d2 };
    for (const wrong of [undefined, 'reference_only', 'planned_connection', 'playground', mode === 'practice' ? 'simulation' : 'practice']) {
      expect((await api.handle({ method: 'POST', path: '/api/practice/sessions', body: { ...body, ...(wrong ? { mode: wrong } : {}) } })).status).toBe(422);
      expect(store.size).toBe(0);
    }
    expect((await api.handle({ method: 'POST', path: '/api/practice/playground', body: { ...body, mode } })).status).toBe(422);
    const result = await api.handle({ method: 'POST', path: '/api/practice/sessions', body: { ...body, mode } });
    expect(result.status).toBe(200); expect(result.body).toMatchObject({ lesson: { mode } });
    await store.release((result.body as { session: { sessionId: string } }).session.sessionId);
    const bad = structuredClone(curriculum); const changed = bad.course.modules.find(m => m.id === id)!;
    if (changed.mode === 'practice' || changed.mode === 'simulation') changed.mode = mode === 'practice' ? 'simulation' : 'practice';
    expect(curriculumIssues(bad, repository).join(' ')).toContain('mode differs');
  }
  const references = curriculum.course.modules.filter(m => m.mode === 'reference_only');
  expect(references.length).toBeGreaterThan(0);
  for (const entry of references) {
    expect(entry).not.toHaveProperty('scenario');
    expect((await api.handle({ method: 'POST', path: '/api/practice/sessions', body: { scenarioId: entry.id, scenarioVersion: 1, path: entry.path, mode: 'reference_only', ...VERSION_POLICIES.d2 } })).status).toBe(422);
  }
});
