import { A7_LIMITS } from '../../../../src/blueprint/ai/limits';
import type { ConsentClass, ConsentOptIn, ConsentRecord } from '../../../../src/blueprint/ai/authority';
import { createSecretRegistry } from '../../../../src/blueprint/ai/credentials';
import { DESIGN_LIMITS } from '../../../../src/blueprint/design/limits';
import type { FieldOption } from '../../../../src/blueprint/design/suggestions/types';
import { buildMappingCandidate } from '../../../../src/blueprint/design/suggestions/accept';
import { defaultAuthoringDeps } from '../../../../src/blueprint/engagement/authoring';
import { coveredDigest, createBaseline } from '../../../../src/blueprint/engagement/baselines';
import { MAX_DOCUMENT_BYTES, MAX_STRING_CHARS } from '../../../../src/blueprint/engagement/bounds';
import { generatePackage } from '../../../../src/blueprint/engagement/packages/generate';
import { mappingDesignDigest } from '../../../../src/blueprint/engagement/readiness';
import { serializeEngagement } from '../../../../src/blueprint/engagement/serialize';
import {
  aiEvidenceKind, decodeAttribution, decodeConsent, decodeMappingStatement, substantiveDigest,
} from '../../../../src/blueprint/workbench/aiEvidence';
import { lookupStatementCheck } from '../../../../src/blueprint/workbench/aiStatementChecks';
import { createMappingWriter } from '../../../../src/blueprint/workbench/aiMappingWriter';
import { readLiveMappingSelection } from '../../../../src/blueprint/workbench/designSuggestions';
import { direct, setupLiveMappingDocument, T0 } from '../design/suggestions/fixtures';
import { approvedPreview, mappingHost, mappingOptions, secret } from './aiMappingFixture';

const reviewerRole = 'SYNTHETIC-RECORDED-MAPPING-REVIEWER';
const shared = 'SYNTHETIC-SHARED-REQUIREMENT';
const requirementId = 'req_0000000000000001';
const options: FieldOption[] = [...mappingOptions, { side: 'target', path: 'extra', option: 'description' }];
type Host = Awaited<ReturnType<typeof mappingHost>>;

async function produce(host: Host, included = options) {
  const preview = await approvedPreview(host, included);
  const result = await host.session.ai('mapping/dispatch', { handle: preview.handle, sha256: preview.sha256 });
  expect(result.status).toBe(200);
  const { attemptId } = await result.json();
  expect(attemptId).toMatch(/^[a-f0-9]{64}$/);
  expect(host.sent).toEqual([Buffer.from(preview.body, 'utf8')]);
  return { attemptId, requestDigest: preview.sha256 };
}

async function stage(host: Host, attemptId: string, suggestionIds = ['g01'], role = reviewerRole) {
  const result = await host.session.ai('mapping/selection/preview', { attemptId, suggestionIds, reviewerRole: role });
  expect(result.status).toBe(200);
  const staged = await result.json();
  expect(staged).toMatchObject({ ok: true, selectionHandle: expect.any(String), reviewerRole: role.trim() });
  return staged.selectionHandle as string;
}

test('two accepted fields save one consent and exact disclosure provenance, with private evidence kept out of external artifacts', async () => {
  const host = await mappingHost({
    suggestions: [direct(), direct('g02', 't003', 's003')],
    customize(document) {
      document.scope.requirements.push({ id: requirementId, status: 'active', shareable: true,
        externalAlias: 'x-0000000000a1', statement: shared, kind: 'integration', sourceResponseIds: [] });
    },
  });
  const { session } = host;
  const { attemptId, requestDigest } = await produce(host);
  const before = session.live.document.revision.number;
  const selectionHandle = await stage(host, attemptId, ['g02', 'g01'], '  ' + reviewerRole + '  ');
  expect(session.live.document.evidence).toEqual([]);
  expect((await session.ai('mapping/accept', { selectionHandle, reviewerRole: 'client role override' })).status).toBe(403);
  expect(session.live.document.revision.number).toBe(before);
  expect((await session.ai('mapping/accept', { selectionHandle })).status).toBe(200);
  expect((await session.ai('mapping/accept', { selectionHandle })).status).toBe(403);
  expect(session.live.document.revision.number).toBe(before + 1);
  const reopened = (await host.open(session.live.document, false)).live.document;
  const target = { type: 'mapping' as const, id: session.mappingId };
  const rows = reopened.evidence.filter(row => aiEvidenceKind(row) === 'attribution');
  const consents = reopened.evidence.filter(row => aiEvidenceKind(row) === 'consent');
  expect(consents).toHaveLength(1);
  expect(rows.map(row => row.environment)).toEqual(['operator workbench', 'operator workbench']);
  const consent = decodeConsent(consents[0]);
  expect(consent.authorizer).toBe('Synthetic operator');
  for (const [index, path] of ['state', 'extra'].entries()) {
    const row = rows[index];
    expect(decodeMappingStatement(row.statement)).toEqual({
      version: 1, usedD3: false, sourcePath: path, targetPath: path, requestDigest, options, reviewerRole,
    });
    expect(decodeAttribution(row)).toMatchObject({ target, requestDigest, usedD3: false,
      acceptedDigest: substantiveDigest(reopened, target), consentId: consent.id,
      generator: { requestedModel: 'synthetic-model', match: 'matched' }, screener: null });
    expect(lookupStatementCheck('mapping', 1)?.(reopened, row)).toEqual([]);
    expect(reopened.links.some(link => link.kind === 'evidenced_by' && link.from.id === target.id && link.to.id === row.id)).toBe(true);
  }
  const frozen = createBaseline(reopened, defaultAuthoringDeps);
  if (!frozen.ok) throw new Error('Synthetic baseline refused');
  const generate = (audience: 'external_review' | 'internal_full') => Object.values(generatePackage(
    frozen.document, frozen.baseline.id, audience, { generatedAt: T0, packageId: 'pkg_00000001' },
  ).artifacts).join('\n');
  expect(generate('internal_full')).toContain(reviewerRole);
  expect(generate('external_review')).toContain(shared);
  expect(generate('external_review')).not.toContain(reviewerRole);
  expect(generate('external_review')).not.toContain('blueprint-ai-consent');
});

test('strict mapping statement registry rejects a malformed version-one payload', () => {
  const hostDigest = 'f'.repeat(64);
  const statement = 'blueprint-ai-mapping:v1:false:' + encodeURIComponent(JSON.stringify({
    version: 1, usedD3: false, requestDigest: hostDigest, reviewerRole, sourcePath: 'state', targetPath: 'state', options,
  }));
  expect(decodeMappingStatement(statement)).toMatchObject({ requestDigest: hostDigest, reviewerRole });
  const check = lookupStatementCheck('mapping', 1);
  expect(check).not.toBeNull();
  expect(() => decodeMappingStatement(statement + ':extra')).toThrow('invalid_evidence');
  expect(() => decodeMappingStatement(statement.replace(':false:', ':true:'))).toThrow('invalid_evidence');
});

const narrowedGrants: [ConsentClass[], ConsentOptIn[]][] = [
  [['D1'], ['mappingEnums', 'fieldDescriptions']],
  [['D1', 'D2'], ['mappingEnums']],
  [['D1', 'D2'], ['fieldDescriptions']],
];
test.each([...narrowedGrants, [['D1', 'D2'], ['mappingEnums', 'fieldDescriptions']] as [ConsentClass[], ConsentOptIn[]]])(
  'the writer rechecks exact disclosure permissions under the same consent ID with %j %j',
  async (dataClasses, optIns) => {
    const host = await mappingHost();
    const { attemptId } = await produce(host);
    const session = host.session.live;
    const { projection, provenance } = readLiveMappingSelection(session, attemptId, ['g01']);
    if (provenance.sessionBinding.app !== 'workbench') throw new Error('Expected Workbench provenance');
    const full: ConsentRecord = {
      id: provenance.consentId, scope: provenance.sessionBinding, time: T0, authorizer: 'Synthetic operator',
      basis: 'Synthetic mapping fixture', features: [{ feature: 'mapping', roles: ['generator'], dataClasses: ['D1', 'D2'],
        optIns: ['mappingEnums', 'fieldDescriptions'] }],
      recipients: [{ binding: provenance.role, nonForwardingConfirmed: true,
        restrictions: { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' } }],
    };
    let active = full;
    const writer = createMappingWriter({ authoring: defaultAuthoringDeps, registry: createSecretRegistry(() => undefined),
      canInstall: () => true, allowsEvidence: () => true, readConsent: () => active });
    const handle = writer.stageMappingSelection(session, projection, provenance, reviewerRole);
    active = { ...full, features: [{ ...full.features[0], dataClasses, optIns }] };
    if (dataClasses.includes('D2') && optIns.length === 2) {
      expect(writer.acceptLiveMapping(session, handle)).toMatchObject({ ok: true });
    } else {
      expect(() => writer.acceptLiveMapping(session, handle)).toThrow('ai_request_refused');
    }
    expect(session.document.evidence).toEqual([]);
  },
);

test.each(narrowedGrants)('changed grant %j %j cannot authorize reviewed options', async (dataClasses, optIns) => {
  const host = await mappingHost();
  const { attemptId } = await produce(host);
  const handle = await stage(host, attemptId);
  const before = serializeEngagement(host.session.live.document, T0);
  await host.grantMapping(host.session, optIns, dataClasses);
  expect((await host.session.ai('mapping/accept', { selectionHandle: handle })).status).toBe(403);
  expect(serializeEngagement(host.session.live.document, T0)).toBe(before);
});

test('existing mapping results block acceptance review until cleared', async () => {
  const host = await mappingHost();
  const { session } = host;
  const [mapping] = session.live.document.technical.mappings;
  session.live.technicalChecks = { [mapping.id]: { ok: true, issues: [], goldenPassed: 1, goldenTotal: 1,
    coveredDesignDigest: mappingDesignDigest(mapping) } };
  const { attemptId } = await produce(host);
  const before = serializeEngagement(session.live.document, T0);
  expect((await session.ai('mapping/selection/preview', { attemptId, suggestionIds: ['g01'], reviewerRole })).status).toBe(403);
  expect(serializeEngagement(session.live.document, T0)).toBe(before);
  expect(session.live.technicalChecks[mapping.id].goldenPassed).toBe(1);
  session.live.technicalChecks = {};
  const handle = await stage(host, attemptId);
  expect((await session.ai('mapping/accept', { selectionHandle: handle })).status).toBe(200);
});

test('a completed install is acknowledged when the consent fence changes before the response', async () => {
  const host = await mappingHost();
  const { session } = host;
  const { attemptId } = await produce(host);
  const handle = await stage(host, attemptId);
  const before = session.live.document.revision.number;
  const restore = host.revokeWhenInstalled();
  try {
    const response = await session.ai('mapping/accept', { selectionHandle: handle });
    expect(session.live.document.revision.number).toBe(before + 1);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, revision: before + 1 });
  } finally {
    restore();
  }
});

test('a successful reply has an operator review window independent of the transport deadline', async () => {
  const host = await mappingHost();
  const { attemptId } = await produce(host);
  host.advance(A7_LIMITS.request.wallTimeMs + 1);
  const selectionHandle = await stage(host, attemptId);
  expect((await host.session.ai('mapping/accept', { selectionHandle })).status).toBe(200);
});

test('selection refuses missing provenance, foreign ownership and unrelated suggestion IDs', async () => {
  const host = await mappingHost();
  const { attemptId } = await produce(host);
  const positive = await stage(host, attemptId);
  const other = await host.open();
  await host.grantMapping(other);
  const command = { attemptId, suggestionIds: ['g01'], reviewerRole };
  expect((await other.ai('mapping/selection/preview', command)).status).toBe(403);
  expect((await other.ai('mapping/accept', { selectionHandle: positive })).status).toBe(403);
  expect((await host.session.ai('mapping/selection/preview', { ...command, attemptId: 'a'.repeat(64) })).status).toBe(403);
  expect((await host.session.ai('mapping/selection/preview', { ...command, suggestionIds: ['g02'] })).status).toBe(403);
  expect(host.session.live.document.evidence).toEqual([]);
});

test.each(['catalog', 'expiry', 'pending import', 'check results'] as const)('acceptance is atomic after %s changes', async conflict => {
  const host = await mappingHost();
  const { session } = host;
  const covered = coveredDigest(session.live.document);
  const { attemptId } = await produce(host);
  const selectionHandle = await stage(host, attemptId);
  if (conflict === 'catalog') session.live.catalogGeneration++;
  if (conflict === 'expiry') host.advance(DESIGN_LIMITS.suggestions.previewLifetimeMs + 1);
  if (conflict === 'pending import') {
    session.live.pendingImport = {
      sourceFormat: 'engagement', document: session.live.document, wholeFileDigest: '0'.repeat(64),
      report: { findings: [], warnings: [], comparison: null },
    };
  }
  if (conflict === 'check results') session.live.technicalChecks = {};
  const before = serializeEngagement(session.live.document, T0);
  expect((await session.ai('mapping/accept', { selectionHandle })).status).toBe(403);
  expect(serializeEngagement(session.live.document, T0)).toBe(before);
  expect(coveredDigest(session.live.document)).toBe(covered);
});

test('a pending download blocks acceptance without consuming an ordinary save or changing bytes', async () => {
  const host = await mappingHost();
  const { attemptId } = await produce(host);
  const handle = await stage(host, attemptId);
  const before = serializeEngagement(host.session.live.document, T0);
  expect((await host.session.prepareSave()).status).toBe(200);
  expect((await host.session.ai('mapping/accept', { selectionHandle: handle })).status).toBe(403);
  expect(serializeEngagement(host.session.live.document, T0)).toBe(before);
});

test('changing sharing invalidates the outstanding mapping selection', async () => {
  const host = await mappingHost({ customize(document) {
    document.scope.requirements.push({ id: requirementId, status: 'active', shareable: true,
      externalAlias: 'x-0000000000a1', statement: shared, kind: 'integration', sourceResponseIds: [] });
  } });
  const { attemptId } = await produce(host);
  const handle = await stage(host, attemptId);
  const { session } = host;
  expect((await session.edit({ op: 'update_record', type: 'requirement', id: requirementId, patch: { shareable: false } })).status).toBe(200);
  const before = serializeEngagement(session.live.document, T0);
  expect((await session.ai('mapping/accept', { selectionHandle: handle })).status).toBe(403);
  expect(serializeEngagement(session.live.document, T0)).toBe(before);
});

test('the shared candidate builder refuses a large original before replacing mappings', () => {
  const { doc } = setupLiveMappingDocument();
  const [mapping] = doc.technical.mappings;
  const statement = 'x'.repeat(MAX_STRING_CHARS - 100);
  doc.evidence = Array.from({ length: Math.ceil(MAX_DOCUMENT_BYTES / statement.length) + 1 }, (_, index) => ({
    id: 'ev_' + index.toString(16).padStart(16, '0'), label: 'reported', status: 'active', statement,
  }));
  const fields = mapping.fieldMappings;
  expect(buildMappingCandidate(doc, mapping.id, [])).toMatchObject({ ok: false, error: 'repair_original_too_large' });
  expect(mapping.fieldMappings).toBe(fields);
});

test('a valid preview with a disclosure list beyond the saved statement bound leaves no partial rows', async () => {
  const host = await mappingHost({ extraDescriptions: 100 });
  const included: FieldOption[] = host.extraPaths.map(path => ({ side: 'source', path, option: 'description' }));
  const { attemptId } = await produce(host, included);
  const before = serializeEngagement(host.session.live.document, T0);
  const response = await host.session.ai('mapping/selection/preview', { attemptId, suggestionIds: ['g01'], reviewerRole });
  expect(response.status).toBe(403);
  expect(serializeEngagement(host.session.live.document, T0)).toBe(before);
});

test('unsafe provider text never becomes a selectable attempt', async () => {
  const host = await mappingHost({ suggestions: [{ ...direct(), rationale: secret }] });
  const preview = await approvedPreview(host, []);
  const result = await host.session.ai('mapping/dispatch', { handle: preview.handle, sha256: preview.sha256 });
  expect(await result.json()).toEqual({ kind: 'unavailable', reason: 'adapter_failure' });
  expect(host.session.live.document.evidence).toEqual([]);
});
