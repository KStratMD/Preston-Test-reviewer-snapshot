import { readFileSync } from 'node:fs';
import path from 'node:path';
import { deriveAttestations } from '../../../../src/blueprint/attestations';
import { applyEdit } from '../../../../src/blueprint/engagement/authoring';
import { exportBlueprint } from '../../../../src/blueprint/export/exportBlueprint';
import { BlueprintExportSchema } from '../../../../src/blueprint/export/exportSchema';
import { createPracticeApi } from '../../../../src/blueprint/practice/api';
import { assessTask } from '../../../../src/blueprint/practice/grader';
import { runLegacyEventOutcome } from '../../../../src/blueprint/practice/legacySimulation';
import { testMappings } from '../../../../src/blueprint/practice/practiceOperations';
import { PracticeRunner } from '../../../../src/blueprint/practice/runner';
import { loadScenarioRepository } from '../../../../src/blueprint/practice/scenario';
import { PracticeStore } from '../../../../src/blueprint/practice/sessions';
import { BlueprintSpecSchema } from '../../../../src/blueprint/schema/blueprintSpec';
import { validateBlueprint } from '../../../../src/blueprint/validate';
import { validateMappingSet } from '../../../../src/domain/mapping/MappingContract';
import { approved, fixture, ready, registry, stubApi } from '../helpers';
import { correct, deps, emptyEvidence, T_L } from './curriculumAuthoring';
import { solveThrough } from './curriculumRegistry';

describe('S4a hint bindings to current synthetic code', () => {
  it('keeps numeric legacy schema/rungs and approved metadata separate from execution authority', async () => {
    const source = BlueprintSpecSchema.parse(fixture());
    expect(BlueprintSpecSchema.safeParse({ ...source, schemaVersion: 1 }).success).toBe(true);
    expect(BlueprintSpecSchema.safeParse({ ...source, schemaVersion: '1' }).success).toBe(false);
    const rung = BlueprintSpecSchema.shape.systems.element.shape.evidenceLevel;
    for (const value of [1, 2, 3, 4, 5, 6]) expect(rung.safeParse(value).success).toBe(true);
    for (const value of [0, 7, '2']) expect(rung.safeParse(value).success).toBe(false);
    const labelled = BlueprintSpecSchema.parse(ready()); labelled.metadata.evidenceLevel = 'approved';
    expect(await validateBlueprint(labelled)).toMatchObject({ ok: true, executable: false, reasons: expect.arrayContaining(['attestations not verified against GitHub']) });
  });

  it('preserves ID namespaces, rejects a missing consumer and retains canonical landscape repair', async () => {
    const solved = await solveThrough('d-landscape'); const document = solved.final.document;
    expect((await assessTask(solved.scenario, document, 'keys-and-owners', correct(solved.scenario, 'keys-and-owners'), solved.final.evidence)).passed).toBe(true);
    const object = document.technical.objects[0];
    expect(applyEdit(document, document.revision.number, { op: 'update_record', type: 'object', id: object.id, patch: { systemId: object.id } }, deps(0xf4100001, T_L))).toMatchObject({ ok: false });
    const ownership = document.technical.ownership[0];
    expect(applyEdit(document, document.revision.number, { op: 'update_record', type: 'ownership', id: ownership.id, patch: { objectId: document.technical.systems[0].id } }, deps(0xf4110001, T_L))).toMatchObject({ ok: false });
    const missingConsumer = applyEdit(document, document.revision.number, { op: 'update_record', type: 'ownership', id: ownership.id, patch: { consumerSystemIds: [] } }, deps(0xf4120001, T_L));
    if (!missingConsumer.ok) throw new Error(missingConsumer.message);
    const assessment = await assessTask(solved.scenario, missingConsumer.document, 'keys-and-owners', correct(solved.scenario, 'keys-and-owners'), solved.final.evidence);
    expect(assessment.criteria).toContainEqual(expect.objectContaining({ id: 't1-ownership', status: 'not_met' }));
    expect(assessment.passed).toBe(false);
  });

  it('refuses a wrong transport endpoint through the actual landscape session custody guard', async () => {
    const repository = loadScenarioRepository(undefined, { includeD2: true });
    const store = new PracticeStore(() => 9_000_000);
    const api = createPracticeApi({ store, repository, runner: new PracticeRunner({ includeD2: true }), authoring: deps(0xf4130001, T_L), now: () => T_L });
    const started = await api.handle({ method: 'POST', path: '/api/practice/sessions', body: { scenarioId: 'd-landscape', scenarioVersion: 1, path: 'technical', scenarioSchemaVersion: 2, practiceSchemaVersion: 2, curriculumVersion: 2, graderVersion: 2 } });
    expect(started.status).toBe(200);
    const sessionId = (started.body as { session: { sessionId: string } }).session.sessionId; const session = store.get(sessionId);
    if (!session) throw new Error('missing session');
    try {
      const before = structuredClone(session.state.document); const transport = before.technical.transports[0];
      const systemIds = before.technical.systems.map(system => system.id);
      expect(systemIds).toContain(transport.toSystemId);
      const wrongEndpoint = before.technical.systems.find(system => system.id !== transport.toSystemId)?.id;
      if (!wrongEndpoint) throw new Error('missing alternate declared system');
      expect(await api.handle({ method: 'POST', path: `/api/practice/sessions/${sessionId}/edit`, sessionId, body: {
        expectedRevision: session.state.document.revision.number, expectedEpoch: session.state.epoch,
        edit: { op: 'update_record', type: 'transport', id: transport.id, patch: { toSystemId: wrongEndpoint } },
      } })).toMatchObject({ status: 422 });
      expect(session.state.document).toEqual(before);
    } finally { await store.release(sessionId); }
  });

  it('rejects equivalent target paths and each forbidden prototype segment', () => {
    const mapping = (targetField: string) => ({ sourceField: 'id', targetField, transformationType: 'direct', isRequired: false });
    expect(validateMappingSet([mapping('a.b'), mapping('a[b]')])).toMatchObject({ ok: false });
    for (const segment of ['__proto__', 'constructor', 'prototype']) expect(validateMappingSet([mapping(`safe.${segment}.value`)])).toMatchObject({ ok: false });
    expect(validateMappingSet([mapping('a.b'), mapping('a.c')])).toMatchObject({ ok: true });
  });

  it.each(['direct', 'lookup', 'calculation', 'concatenation'])('%s retains a canonical repair positive and an unchanged-broken negative', async taskId => {
    const solved = await solveThrough('d-mappings', taskId);
    expect((await assessTask(solved.scenario, solved.final.document, taskId, correct(solved.scenario, taskId), solved.final.evidence)).passed).toBe(true);
    expect((await assessTask(solved.scenario, solved.scenario.startDocument, taskId, correct(solved.scenario, taskId), emptyEvidence())).passed).toBe(false);
  });

  it('rule and exception declarations leave actual mapping output unchanged and create no authority', async () => {
    const solved = await solveThrough('d-handoff', 'declarations'); const document = solved.final.document;
    const mappings = document.technical.mappings.map(({ id, fieldMappings, goldenCases }) => ({ id, fieldMappings, goldenCases }));
    const before = await testMappings({ mappings });
    const changed = applyEdit(document, document.revision.number, { op: 'add_record', type: 'rule', record: { description: 'Synthetic extra declaration, not a callback' } }, deps(0xf4140001, T_L));
    if (!changed.ok) throw new Error(changed.message);
    const exceptions = applyEdit(changed.document, changed.document.revision.number, { op: 'set_technical_fields', patch: { v1: { ...changed.document.technical.v1, exceptions: [...changed.document.technical.v1.exceptions,
      { id: 's4a-extra-exception', type: 'downstream_failure', description: 'Synthetic declared escalation', severity: 'high', disposition: 'escalate' }] } } }, deps(0xf4150001, T_L));
    if (!exceptions.ok) throw new Error(exceptions.message);
    expect(await testMappings({ mappings: exceptions.document.technical.mappings.map(({ id, fieldMappings, goldenCases }) => ({ id, fieldMappings, goldenCases })) })).toEqual(before);
    expect(exceptions.document.capabilities).toEqual(document.capabilities);
    expect(exceptions.document.history).toEqual(document.history);
  });

  it('two reviews from one principal do not satisfy a two-principal policy; two eligible principals do', async () => {
    const spec = BlueprintSpecSchema.parse(ready()); spec.approvals.requiredApprovers = 2;
    const configured = structuredClone(registry); configured.approvers.push({ id: 'second-reviewer-fixture', githubLogin: 'second-reviewer-fixture-gh', roles: ['approver'], active: true });
    const first = approved('reviewer-fixture-gh', 'abc', 'APPROVED', 1, '2026-09-02T00:00:00Z');
    const repeated = approved('reviewer-fixture-gh', 'abc', 'APPROVED', 2, '2026-09-02T01:00:00Z');
    const derive = (reviews: ReturnType<typeof approved>[]) => deriveAttestations({ owner: 'o', repo: 'r', pullNumber: 5, headSha: 'abc', registry: configured, spec, api: stubApi(reviews) });
    const duplicate = await derive([first, repeated]);
    expect(duplicate.attestations.items).toHaveLength(1);
    expect(await validateBlueprint(spec, { registry: configured, attestations: duplicate.attestations })).toMatchObject({ executable: false, reasons: expect.arrayContaining(['requires 2 distinct verified attestation(s), found 1']) });
    const distinct = await derive([first, approved('second-reviewer-fixture-gh', 'abc', 'APPROVED', 3, '2026-09-02T01:00:00Z')]);
    expect(distinct.attestations.items).toHaveLength(2);
    expect(await validateBlueprint(spec, { registry: configured, attestations: distinct.attestations })).toMatchObject({ ok: true, executable: true });
  });

  it.each([
    ['author', 'not_executable'], ['withdrawn', 'verification_stale'], ['two-approvers', 'fresh'],
    ['unavailable', 'verification_unavailable'], ['invalid-path', 'usage_error'],
    ['open-base-tip-revocation', 'fresh'], ['merged-revocation', 'not_executable'],
  ] as const)('binds %s teaching to its actual synthetic verdict %s', async (event, freshness) => {
    expect(await runLegacyEventOutcome(event)).toMatchObject({ freshness });
  });

  it('teaches fail-closed failures before recorded-base policy and source-checks CLI prerequisites without running it', () => {
    const repository = loadScenarioRepository(undefined, { includeD2: true }); const maintainer = repository.get('d-maintainer-v1', 1);
    if (!maintainer) throw new Error('missing maintainer');
    expect(maintainer.tasks.findIndex(task => task.id === 'failures')).toBeLessThan(maintainer.tasks.findIndex(task => task.id === 'merged'));
    const cliSource = readFileSync(path.resolve('src/cli/blueprint.ts'), 'utf8');
    expect(cliSource).toContain('verify-and-validate requires GITHUB_TOKEN, GITHUB_REPOSITORY, --pull and a full --head SHA');
    expect(cliSource).toContain("/^[1-9]\\d*$/.test(flags.pull ?? '')");
    expect(cliSource).toContain("/^[0-9a-f]{40}$/.test(flags.head ?? '')");
  });

  it('retains declared SOW section names in the legacy envelope without inventing proposal headings', async () => {
    const spec = BlueprintSpecSchema.parse(fixture()); const marker = 'S4A_UNRENDERED_SOW_SECTION_8F2'; spec.proposalInputs.sowSections = [marker];
    const validation = await validateBlueprint(spec);
    const artifacts = exportBlueprint(spec, validation, [], { contentHash: validation.hash ?? '', headSha: 'local', reviewStateHash: null, registryHash: 'synthetic-empty', derivedAt: T_L }, null, { exportedAt: T_L });
    expect(BlueprintExportSchema.parse(JSON.parse(artifacts['blueprint.export.json'])).spec.proposalInputs.sowSections).toEqual([marker]);
    expect(artifacts['proposal.md']).not.toContain(marker);
  });

  it('refuses extra dummy credential input and a CLI execution route in a genuine maintainer session', async () => {
    const repository = loadScenarioRepository(undefined, { includeD2: true }); const store = new PracticeStore(() => 9_000_000);
    const api = createPracticeApi({ store, repository, runner: new PracticeRunner({ includeD2: true }), authoring: deps(0xf4160001, T_L), now: () => T_L });
    const started = await api.handle({ method: 'POST', path: '/api/practice/sessions', body: { scenarioId: 'd-maintainer-v1', scenarioVersion: 1, path: 'maintainer', mode: 'simulation', scenarioSchemaVersion: 2, practiceSchemaVersion: 2, curriculumVersion: 2, graderVersion: 2 } });
    expect(started.status).toBe(200); const sessionId = (started.body as { session: { sessionId: string } }).session.sessionId;
    const session = store.get(sessionId); if (!session) throw new Error('missing maintainer session');
    try {
      const before = structuredClone(session.state.document);
      const body = { expectedRevision: session.state.document.revision.number, expectedEpoch: session.state.epoch };
      expect(await api.handle({ method: 'POST', path: `/api/practice/sessions/${sessionId}/simulation`, sessionId, body: { ...body, activityId: 'legacy-verification', eventId: 'clean', token: 'synthetic-not-a-token' } })).toMatchObject({ status: 422 });
      expect(await api.handle({ method: 'POST', path: `/api/practice/sessions/${sessionId}/verify-and-validate`, sessionId, body })).toMatchObject({ status: 404 });
      expect(session.state.document).toEqual(before);
    } finally { await store.release(sessionId); }
  });
});
