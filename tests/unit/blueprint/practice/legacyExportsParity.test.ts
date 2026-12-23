import { createHash } from 'node:crypto';
import { createPracticeApi } from '../../../../src/blueprint/practice/api';
import { generateLegacyExports } from '../../../../src/blueprint/practice/legacyExports';
import { PracticeRunner } from '../../../../src/blueprint/practice/runner';
import { loadScenarioRepository } from '../../../../src/blueprint/practice/scenario';
import { PracticeStore } from '../../../../src/blueprint/practice/sessions';
import type { AuthoringDeps } from '../../../../src/blueprint/engagement/authoring';
import { acceptanceState, createBaseline, recordAcceptance } from '../../../../src/blueprint/engagement/baselines';
import { normalizeV1 } from '../../../../src/blueprint/engagement/contract';
import type { EngagementDocument } from '../../../../src/blueprint/engagement/document';
import { importRawV1 } from '../../../../src/blueprint/engagement/interchange/v1Import';
import { roundTripCheck } from '../../../../src/blueprint/engagement/interchange/v1Projection';
import { audienceProjectionDigest, projectBaseline } from '../../../../src/blueprint/engagement/packages/projection';
import { parseEngagementFile, serializeEngagement } from '../../../../src/blueprint/engagement/persistence';
import { exportBlueprint } from '../../../../src/blueprint/export/exportBlueprint';
import { BlueprintExportSchema } from '../../../../src/blueprint/export/exportSchema';
import { BlueprintSpecSchema, type BlueprintSpec } from '../../../../src/blueprint/schema/blueprintSpec';
import { validateBlueprint } from '../../../../src/blueprint/validate';
import { contentHash } from '../../../../src/blueprint/v1ContentHash';
import { fullyPopulatedFixture } from '../engagement/interchange/v1Fixtures';
import { hex, T0 } from '../engagement/fixtures';

const ARTIFACT_NAMES = ['blueprint.export.json', 'proposal.md', 'backlog.md', 'control-matrix.md', 'test-plan.md'] as const;
const authoring = (): AuthoringDeps => {
  let next = 0xf3000001;
  return { newId: prefix => `${prefix}_${hex(next++)}`, now: () => T0 };
};
function fullSource(): BlueprintSpec {
  const source = BlueprintSpecSchema.parse(fullyPopulatedFixture());
  source.testPlan.fixtureSets = ['s3-synthetic-fixture-set'];
  source.testPlan.goldenRecords = ['s3-synthetic-golden-reference'];
  source.blockers = [{ id: 's3-blocker', statement: 'Synthetic unresolved launch decision', owner: 'synthetic-sponsor' }];
  return source;
}
async function imported(source = fullSource()) {
  const deps = authoring();
  const result = await importRawV1(JSON.stringify(source), deps);
  if (!result.ok) throw new Error(result.errors.join('; '));
  const saved = parseEngagementFile(serializeEngagement(result.document, T0));
  if (!saved.ok) throw new Error(saved.errors.join('; '));
  expect(saved.document.attachments).toEqual(result.document.attachments);
  return { document: saved.document, attachmentId: result.attachmentId, deps };
}
// The oracle starts from the source fixture, not projectToV1 or the generator result.
async function directArtifacts(source: BlueprintSpec) {
  const spec = normalizeV1(BlueprintSpecSchema.parse(source));
  const validation = await validateBlueprint(spec);
  expect(validation).toMatchObject({ ok: true, executable: false });
  return exportBlueprint(spec, validation, [], {
    contentHash: contentHash(spec), headSha: 'local', reviewStateHash: null,
    registryHash: createHash('sha256').update(JSON.stringify({ approvers: [] })).digest('hex'), derivedAt: T0,
  }, null, { exportedAt: T0 });
}
const digestFor = (document: EngagementDocument, baselineId: string, audience: 'external_review' | 'internal_full') => {
  const baseline = document.history.baselines.find(entry => entry.id === baselineId);
  return baseline && audienceProjectionDigest(projectBaseline(baseline, audience));
};

describe('S3 existing learner export-generator parity', () => {
  it.each(ARTIFACT_NAMES)('preserves actual %s bytes from a fully populated imported original', async artifact => {
    const source = fullSource();
    const expected = await directArtifacts(source);
    const { document, attachmentId } = await imported(source);
    const before = structuredClone(document);
    const result = await generateLegacyExports(document, T0);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('fully populated import export refused');
    expect(Object.keys(result.artifacts).sort()).toEqual([...ARTIFACT_NAMES].sort());
    expect(Buffer.from(result.artifacts[artifact], 'utf8')).toEqual(Buffer.from(expected[artifact], 'utf8'));
    const envelope = BlueprintExportSchema.parse(JSON.parse(result.artifacts['blueprint.export.json']));
    expect(envelope.spec).toEqual(normalizeV1(source));
    expect(envelope.spec.adapterRequirements[0].capabilities).toEqual(['orders.read', 'payouts.read', 'webhooks.orders']);
    expect(envelope.spec.testPlan).toMatchObject({ fixtureSets: ['s3-synthetic-fixture-set'], goldenRecords: ['s3-synthetic-golden-reference'], acceptance: ['all injected discrepancies surfaced exactly once'], tolerances: { amountMinorUnits: 0 } });
    expect(envelope.spec.dlp).toEqual({ posture: 'autoRedact', sensitiveFields: ['customer.email'], allowPII: false });
    expect(envelope.spec.backlog[0]).toMatchObject({ id: 'b1', phase: 'prototype', estimateDays: 2 });
    expect(envelope.spec.blockers).toEqual(source.blockers);
    expect(envelope.spec.proposalInputs).toEqual(source.proposalInputs);
    expect(envelope).toMatchObject({ attestations: [], validation: { executable: false }, source: null, verification: { headSha: 'local', reviewStateHash: null } });
    expect(document).toEqual(before);
    expect(roundTripCheck(document, attachmentId)).toMatchObject({ faithful: true, differences: [], originalHash: contentHash(source) });
  });

  it('retains optional omissions instead of inventing declarations', async () => {
    const source = fullSource();
    source.adapterRequirements = []; source.backlog = []; source.blockers = []; source.openQuestions = [];
    source.exclusions = []; source.outcomes = []; source.testPlan.fixtureSets = []; source.testPlan.goldenRecords = [];
    const expected = await directArtifacts(source);
    const { document } = await imported(source);
    const before = structuredClone(document);
    const result = await generateLegacyExports(document, T0);
    if (!result.ok) throw new Error('optional omissions export refused');
    expect(result.artifacts).toEqual(expected);
    const envelope = BlueprintExportSchema.parse(JSON.parse(result.artifacts['blueprint.export.json']));
    expect(envelope.spec).toMatchObject({ adapterRequirements: [], backlog: [], blockers: [], openQuestions: [], exclusions: [], outcomes: [], testPlan: { fixtureSets: [], goldenRecords: [] } });
    expect(document).toEqual(before);
  });

  it.each([
    ['metadata ID', (document: EngagementDocument) => { delete document.technical.v1.metadata.id; }],
    ['approvals', (document: EngagementDocument) => { delete document.technical.v1.approvals; }],
    ['DLP', (document: EngagementDocument) => { delete document.technical.v1.dlp; }],
    ['acceptance', (document: EngagementDocument) => { document.technical.v1.testPlan.acceptance = []; }],
    ['proposal inputs', (document: EngagementDocument) => { delete document.technical.v1.proposalInputs; }],
  ] as const)('refuses missing required %s without mutating its input', async (_name, omit) => {
    const loaded = await imported(); const document = structuredClone(loaded.document); omit(document);
    const before = structuredClone(document);
    expect(await generateLegacyExports(document, T0)).toEqual({ ok: false });
    expect(document).toEqual(before);
  });

  it('keeps exportable-import artifacts non-executable and byte-equal after domain operator acceptance', async () => {
    const { document, deps } = await imported();
    const original = structuredClone(document.attachments);
    const before = await generateLegacyExports(document, T0);
    if (!before.ok) throw new Error('exportable import refused');
    const baseline = createBaseline(document, deps);
    if (!baseline.ok) throw new Error(baseline.message);
    const audienceDigest = digestFor(baseline.document, baseline.baseline.id, 'external_review');
    if (!audienceDigest) throw new Error('missing audience digest');
    const accepted = recordAcceptance(baseline.document, {
      baselineId: baseline.baseline.id, audience: 'external_review', audienceDigest,
      actorRole: 'sponsor', actorRef: 'S-SYNTH-R1', sourceRef: 'synthetic-email', disposition: 'accepted', conditions: [],
    }, deps);
    if (!accepted.ok) throw new Error(accepted.message);
    expect(accepted.document.history.acceptances.at(-1)).toMatchObject({ imported: false, disposition: 'accepted' });
    expect(acceptanceState(accepted.document, baseline.baseline.id, (id, audience) => digestFor(accepted.document, id, audience))).toMatchObject({ unconditional: true, current: true });
    const after = await generateLegacyExports(accepted.document, T0);
    if (!after.ok) throw new Error('accepted import export refused');
    expect(after.artifacts).toEqual(before.artifacts);
    const envelope = BlueprintExportSchema.parse(JSON.parse(after.artifacts['blueprint.export.json']));
    expect(envelope).toMatchObject({ attestations: [], validation: { executable: false, reasons: expect.arrayContaining(['attestations not verified against GitHub']) }, source: null, verification: { headSha: 'local', reviewStateHash: null } });
    expect(accepted.document.technical.v1).toEqual(document.technical.v1);
    expect(accepted.document.attachments).toEqual(original);
  });

  // Complementary to the exportable-import case above: genuine R1 has no export declarations or command.
  it('records genuine R1 learner-API acceptance while both export boundaries remain refused', async () => {
    const repository = loadScenarioRepository(undefined, { includeD2: true });
    const store = new PracticeStore(() => 9_000_000);
    const api = createPracticeApi({ store, repository, runner: new PracticeRunner({ includeD2: true }), authoring: authoring(), now: () => T0 });
    const started = await api.handle({ method: 'POST', path: '/api/practice/sessions', body: {
      scenarioId: 'd-review', scenarioVersion: 1, path: 'reviewer', scenarioSchemaVersion: 2, practiceSchemaVersion: 2, curriculumVersion: 2, graderVersion: 2,
    } });
    expect(started.status).toBe(200);
    const sessionId = (started.body as { session: { sessionId: string } }).session.sessionId;
    const session = store.get(sessionId);
    if (!session) throw new Error('missing genuine R1 session');
    expect(session.state.document).toEqual(repository.get('d-review', 1)?.startDocument);
    const original = structuredClone(session.state.document.attachments);
    const declarations = structuredClone(session.state.document.technical.v1);
    const act = (action: string, entry: Record<string, unknown> = {}) => api.handle({
      method: 'POST', path: `/api/practice/sessions/${sessionId}/${action}`, sessionId,
      body: { expectedRevision: session.state.document.revision.number, expectedEpoch: session.state.epoch, ...entry },
    });
    const refused = async () => {
      expect(await act('legacy-exports', { mode: 'generate' })).toMatchObject({ status: 403, body: { error: 'command_unavailable' } });
      expect(await generateLegacyExports(session.state.document, T0)).toEqual({ ok: false });
    };
    await refused();
    const baselineResponse = await act('baseline'); expect(baselineResponse.status).toBe(200);
    const baseline = session.state.document.history.baselines.at(-1);
    if (!baseline) throw new Error('R1 baseline not created');
    const entry = { baselineId: baseline.id, audience: 'external_review', actorRole: 'sponsor', actorRef: 'S-SYNTH-R1', sourceRef: 'synthetic-email', disposition: 'accepted', conditions: [] };
    const accepted = await act('acceptance', entry);
    expect(accepted).toMatchObject({ status: 200, body: { label: 'Recorded external acceptance — not authenticated by this application' } });
    const audienceDigest = audienceProjectionDigest(projectBaseline(baseline, 'external_review'));
    expect(session.state.document.history.acceptances.at(-1)).toMatchObject({ imported: false, disposition: 'accepted', audienceDigest });
    expect(acceptanceState(session.state.document, baseline.id, (id, audience) => digestFor(session.state.document, id, audience))).toMatchObject({ unconditional: true, current: true });
    const history = structuredClone(session.state.document.history);
    expect(await act('acceptance', { ...entry, audienceDigest: 'f'.repeat(64) })).toMatchObject({ status: 422 });
    expect(session.state.document.history).toEqual(history);
    expect(session.state.document.technical.v1).toEqual(declarations);
    expect(session.state.document.attachments).toEqual(original);
    await refused();
  });
});
