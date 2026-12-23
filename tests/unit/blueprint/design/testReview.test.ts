import * as authoring from '../../../../src/blueprint/engagement/authoring';
import type { EngagementDocument, MappingRecord } from '../../../../src/blueprint/engagement/document';
import { createBaseline, recordAcceptance, acceptanceState } from '../../../../src/blueprint/engagement/baselines';
import { deriveReadiness, mappingDesignDigest, type TechnicalCheckResult } from '../../../../src/blueprint/engagement/readiness';
import { parseEngagementFile, serializeEngagement } from '../../../../src/blueprint/engagement/persistence';
import { generatePackage, PACKAGE_ARTIFACTS, verifyPackage } from '../../../../src/blueprint/engagement/packages/generate';
import { audienceProjectionDigest, projectBaseline } from '../../../../src/blueprint/engagement/packages/projection';
import { LINK_RULES } from '../../../../src/blueprint/engagement/references';
import { MAX_RECORDS } from '../../../../src/blueprint/engagement/bounds';
import { recordMappingTestReview, mappingTestReviewStatus, TEST_REVIEW_LIMITATIONS, type ReviewStatus } from '../../../../src/blueprint/design/testReview';
import { syntheticEngagement, hex, T0 } from '../engagement/fixtures';
import { installNetworkGuard } from './networkGuard';

const input = { mappingId: `map_${hex(1)}`, reviewerRole: 'synthetic reviewer', statement: 'Synthetic branch review sentinel' };
const limitations = 'Operator-recorded review of synthetic golden cases that passed at the stated design digest. It does not authenticate the reviewer, prove live vendor compatibility, or show that the current design still passes.';
const deps = (): authoring.AuthoringDeps => { let n = 800; return { newId: p => `${p}_${hex(n++)}`, now: () => T0 }; };
const passing = (m: MappingRecord): TechnicalCheckResult => ({ ok: true, issues: [], goldenPassed: m.goldenCases.length, goldenTotal: m.goldenCases.length, coveredDesignDigest: mappingDesignDigest(m) });
function review(doc = syntheticEngagement(), d = deps()): EngagementDocument {
  const result = recordMappingTestReview(doc, doc.revision.number, input, passing(doc.technical.mappings[0]), d);
  if (result.ok === false) throw Error(result.message);
  return result.document;
}
function edited(doc: EngagementDocument, patch: object): EngagementDocument {
  const result = authoring.applyEdit(doc, doc.revision.number, { op: 'update_record', type: 'mapping', id: input.mappingId, patch }, deps());
  if (result.ok === false) throw Error(result.message);
  return result.document;
}
function reopened(doc: EngagementDocument): EngagementDocument {
  const result = parseEngagementFile(serializeEngagement(doc, T0));
  if (result.ok === false) throw Error(result.errors.join('; '));
  return result.document;
}
let restore: () => void;
beforeEach(() => { restore = installNetworkGuard(); });
afterEach(() => restore());

it('records evidence and link in one revision', () => {
  const doc = syntheticEngagement(), before = JSON.stringify(doc), d = deps();
  const now = jest.fn(() => T0), commit = jest.spyOn(authoring, 'commitMutation');
  const result = review(doc, { ...d, now });
  expect(commit).toHaveBeenCalledTimes(1); expect(now).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(doc)).toBe(before); expect(result.revision.number).toBe(doc.revision.number + 1);
  expect(TEST_REVIEW_LIMITATIONS).toBe(limitations);
  expect(result.evidence.at(-1)).toEqual({ id: `ev_${hex(800)}`, status: 'active', label: 'synthetic_test', statement: `Golden cases reviewed by ${input.reviewerRole}: ${input.statement}`, sourceRef: `blueprint-mapping-test-review:v1:${mappingDesignDigest(doc.technical.mappings[0])}`, observedAt: T0, environment: 'synthetic workbench', limitations });
  expect(result.links.at(-1)).toEqual({ id: `link_${hex(801)}`, kind: 'evidenced_by', from: { type: 'mapping', id: input.mappingId }, to: { type: 'evidence', id: result.evidence.at(-1)?.id } });
});
it('exports the exact reserved families from authoring without a generic host operation', () => {
  expect(authoring.RESERVED_SOURCE_REF_PREFIXES).toEqual(['blueprint-mapping-test-review:', 'blueprint-design-suggestion:']);
  for (const sourceRef of ['blueprint-mapping-test-review:v99:x', 'blueprint-design-suggestion:v2:x']) expect(authoring.isReservedEvidence({ sourceRef })).toBe(true);
  for (const record of [{}, { sourceRef: 'xblueprint-mapping-test-review:v1:x' }, { sourceRef: 'blueprint-mapping-test-review' }]) expect(authoring.isReservedEvidence(record)).toBe(false);
  expect(authoring.EngagementEditSchema.safeParse({ op: 'record_mapping_test_review', ...input }).success).toBe(false);
});
it('refuses stale revision', () => {
  const doc = syntheticEngagement();
  expect(recordMappingTestReview(doc, 0, input, passing(doc.technical.mappings[0]), deps())).toMatchObject({ ok: false, code: 'stale_revision', currentRevision: 1 });
});
it.each([
  ['stale digest', { coveredDesignDigest: '0'.repeat(64) }],
  ['failing check', { ok: false }],
  ['partial check', { goldenPassed: 0 }],
  ['goldenTotal not equal to goldenCases length', { goldenPassed: 2, goldenTotal: 2 }],
  ['zero total', { goldenPassed: 0, goldenTotal: 0 }],
])('refuses %s atomically', (_name, patch) => {
  const doc = syntheticEngagement(), before = JSON.stringify(doc), d = deps();
  expect(recordMappingTestReview(doc, 1, input, { ...passing(doc.technical.mappings[0]), ...patch }, d)).toMatchObject({ ok: false, code: 'rejected' });
  expect(JSON.stringify(doc)).toBe(before);
});
it.each([{ reviewerRole: '' }, { reviewerRole: ' \t' }, { statement: '' }, { statement: ' \n' }])('refuses blank role or statement: %j', patch => {
  const doc = syntheticEngagement();
  expect(recordMappingTestReview(doc, 1, { ...input, ...patch }, passing(doc.technical.mappings[0]), deps())).toMatchObject({ ok: false });
});
it.each(['not_applicable', 'retired', 'no_golden', 'missing'] as const)('refuses tests not applicable or retired/absent mapping: %s', kind => {
  const doc = syntheticEngagement(), mapping = doc.technical.mappings[0];
  if (kind === 'not_applicable') mapping.testsApplicability = 'not_applicable';
  if (kind === 'retired') { mapping.status = 'retired'; mapping.retiredReason = 'Historical'; }
  if (kind === 'no_golden') mapping.goldenCases = [];
  expect(recordMappingTestReview(doc, 1, { ...input, ...(kind === 'missing' ? { mappingId: `map_${hex(999)}` } : {}) }, passing(mapping), deps())).toMatchObject({ ok: false });
});
it('preserves the original and refuses record-count, string and native size limits', () => {
  const doc = syntheticEngagement(), before = JSON.stringify(doc);
  expect(recordMappingTestReview(doc, 1, { ...input, statement: 'x'.repeat(20001) }, passing(doc.technical.mappings[0]), deps())).toMatchObject({ ok: false });
  expect(recordMappingTestReview(doc, 1, input, passing(doc.technical.mappings[0]), { ...deps(), newId: () => doc.evidence[0].id })).toMatchObject({ ok: false });
  expect(JSON.stringify(doc)).toBe(before);
  const many = syntheticEngagement(); many.evidence = Array.from({ length: MAX_RECORDS - 1 }, (_, n) => ({ id: `ev_${hex(n + 1000)}`, status: 'active', label: 'reported', statement: 'Synthetic' }));
  expect(recordMappingTestReview(many, 1, input, passing(many.technical.mappings[0]), deps())).toMatchObject({ ok: false });
  const huge = syntheticEngagement(); huge.scope.requirements = Array.from({ length: 290 }, (_, n): EngagementDocument['scope']['requirements'][number] => ({ id: `req_${hex(n + 1)}`, status: 'active', statement: 'x'.repeat(19000), kind: 'business', sourceResponseIds: [], shareable: false }));
  expect(recordMappingTestReview(huge, 1, input, passing(huge.technical.mappings[0]), { newId: () => { throw Error('must refuse original size before allocating evidence'); }, now: () => T0 })).toMatchObject({ ok: false });
});
it('refuses an unmeasurable original before cloning', () => {
  const doc = syntheticEngagement(); doc.technical.v1.transformations = [undefined];
  expect(recordMappingTestReview(doc, 1, input, passing(doc.technical.mappings[0]), { newId: () => { throw Error('must refuse measurement before allocation'); }, now: () => T0 })).toMatchObject({ ok: false });
});
it('status none, current, stale follows the exact design digest', () => {
  const initial = syntheticEngagement(); const none: ReviewStatus = mappingTestReviewStatus(initial, input.mappingId);
  expect(none).toBe('none'); expect(mappingTestReviewStatus(initial, 'missing')).toBe('none');
  const doc = review(initial); expect(mappingTestReviewStatus(doc, input.mappingId)).toBe('current');
  const fieldMappings = structuredClone(doc.technical.mappings[0].fieldMappings); fieldMappings[0].isRequired = false;
  expect(mappingTestReviewStatus(edited(doc, { fieldMappings }), input.mappingId)).toBe('stale');
  const goldenCases = structuredClone(doc.technical.mappings[0].goldenCases); goldenCases[0].expected = { error: 'Changed synthetic expectation' };
  expect(mappingTestReviewStatus(edited(doc, { goldenCases }), input.mappingId)).toBe('stale');
});
it('editing object references, selection and applicability does not stale a review', () => {
  const doc = review();
  const result = edited(doc, { sourceObjectId: doc.technical.objects[1].id, targetObjectId: doc.technical.objects[0].id, selectedForDelivery: false, testsApplicability: 'not_applicable', testsNotApplicableReason: 'Design only' });
  expect(mappingTestReviewStatus(result, input.mappingId)).toBe('current');
});
it('requires an active mapping-review attribution with the exact version and digest', () => {
  const doc = review(); const evidence = doc.evidence.at(-1)!;
  for (const sourceRef of [`blueprint-mapping-test-review:v1:${mappingDesignDigest(doc.technical.mappings[0])}suffix`, `blueprint-mapping-test-review:v99:${mappingDesignDigest(doc.technical.mappings[0])}`]) {
    const copy = structuredClone(doc); copy.evidence[copy.evidence.length - 1].sourceRef = sourceRef;
    expect(mappingTestReviewStatus(copy, input.mappingId)).toBe('stale');
  }
  const retired = structuredClone(doc); retired.evidence.at(-1)!.status = 'retired'; retired.evidence.at(-1)!.retiredReason = 'History';
  expect(mappingTestReviewStatus(retired, input.mappingId)).toBe('none');
  const unlinked = structuredClone(doc); unlinked.links = [];
  expect(mappingTestReviewStatus(unlinked, input.mappingId)).toBe('none');
  const suggestion = structuredClone(doc); suggestion.evidence.at(-1)!.sourceRef = 'blueprint-design-suggestion:v1:other';
  expect(mappingTestReviewStatus(suggestion, input.mappingId)).toBe('none');
  expect(evidence.status).toBe('active');
});
it('readiness rules unchanged with no baseline and a review never substitutes for session checks', () => {
  const doc = syntheticEngagement(), mapping = doc.technical.mappings[0], technicalChecks = { [mapping.id]: passing(mapping) };
  const result = review(doc);
  expect(deriveReadiness(result, { technicalChecks })).toEqual(deriveReadiness(doc, { technicalChecks }));
  expect(deriveReadiness(result, {})).toEqual(deriveReadiness(doc, {}));
});
it('persistence accepts a saved file with a review, preserves bytes/current, and requires rerun after reopen', () => {
  const doc = review(), result = reopened(doc);
  expect(result.engagementSchemaVersion).toBe(1);
  expect(JSON.stringify(result.evidence)).toBe(JSON.stringify(doc.evidence)); expect(JSON.stringify(result.links)).toBe(JSON.stringify(doc.links));
  expect(mappingTestReviewStatus(result, input.mappingId)).toBe('current');
  const session: { technicalChecks: Record<string, TechnicalCheckResult> } = { technicalChecks: {} };
  expect(session.technicalChecks).toEqual({});
  expect(serializeEngagement(doc, T0)).not.toContain('coveredDesignDigest');
  expect(deriveReadiness(result, session).stages.technical_handoff_ready.findings.map(f => f.code)).toContain('synthetic_tests_not_run');
  const nextChecks = { [input.mappingId]: passing(result.technical.mappings[0]) };
  expect(deriveReadiness(result, { technicalChecks: nextChecks }).stages.technical_handoff_ready.findings.map(f => f.code)).not.toContain('synthetic_tests_not_run');
});
it('status survives save and reopen as stale', () => {
  const saved = reopened(review()), goldenCases = structuredClone(saved.technical.mappings[0].goldenCases); goldenCases[0].name = 'Changed design';
  const changed = reopened(edited(saved, { goldenCases }));
  expect(mappingTestReviewStatus(changed, input.mappingId)).toBe('stale');
  expect(JSON.stringify(changed.evidence)).toBe(JSON.stringify(saved.evidence)); expect(JSON.stringify(changed.links)).toBe(JSON.stringify(saved.links));
});
it('review after an accepted baseline makes acceptance non-current', () => {
  const d = deps(), frozen = createBaseline(syntheticEngagement(), d); if (frozen.ok === false) throw Error(frozen.message);
  const digest = audienceProjectionDigest(projectBaseline(frozen.baseline, 'external_review'));
  const accepted = recordAcceptance(frozen.document, { baselineId: frozen.baseline.id, audience: 'external_review', audienceDigest: digest, actorRole: 'synthetic reviewer', actorRef: 'synthetic-person', sourceRef: 'synthetic-review', disposition: 'accepted', conditions: [] }, d); if (accepted.ok === false) throw Error(accepted.message);
  expect(acceptanceState(accepted.document, frozen.baseline.id, () => digest).current).toBe(true);
  expect(acceptanceState(review(accepted.document, d), frozen.baseline.id, () => digest)).toMatchObject({ current: false, reason: 'draft_changed_since_baseline' });
});
it.each(['internal_full', 'external_review'] as const)('generates every existing package kind for %s with the existing evidence/links projection', audience => {
  const doc = review(), frozen = createBaseline(doc, deps()); if (frozen.ok === false) throw Error(frozen.message);
  const pkg = generatePackage(frozen.document, frozen.baseline.id, audience, { packageId: `pkg_${hex(900)}`, generatedAt: T0 });
  expect(Object.keys(pkg.artifacts).sort()).toEqual([...PACKAGE_ARTIFACTS].sort()); expect(verifyPackage(pkg.artifacts, audience)).toEqual({ ok: true, errors: [] });
  for (const name of PACKAGE_ARTIFACTS) expect(pkg.artifacts[name].length).toBeGreaterThan(0);
  if (audience === 'internal_full') {
    expect(pkg.artifacts['discovery.md']).toContain('Source provenance'); expect(pkg.artifacts['discovery.md']).toContain(input.statement); expect(pkg.artifacts['discovery.md']).toContain(limitations);
    for (const text of [pkg.artifacts['scope-proposal.md'].replace(/&#95;/g, '_'), pkg.artifacts['index.html']]) { expect(text).toContain('evidenced_by'); expect(text).toContain(input.mappingId); expect(text).toContain(doc.evidence.at(-1)!.id); }
    expect(pkg.artifacts['index.html']).toContain(input.statement); expect(pkg.artifacts['index.html']).toContain(limitations);
  } else for (const text of Object.values(pkg.artifacts)) for (const hidden of [input.statement, limitations, 'blueprint-mapping-test-review:', doc.evidence.at(-1)!.id, input.mappingId]) expect(text).not.toContain(hidden);
});
it('an actual older reader refuses the mapping evidence link in an isolated module registry', () => {
  const raw = serializeEngagement(review(), T0);
  jest.isolateModules(() => {
    const refs: typeof import('../../../../src/blueprint/engagement/references') = require('../../../../src/blueprint/engagement/references');
    const original = [...refs.LINK_RULES.evidenced_by.from];
    try {
      refs.LINK_RULES.evidenced_by.from.splice(0, refs.LINK_RULES.evidenced_by.from.length, ...original.filter(type => type !== 'mapping'));
      const oldReader: typeof import('../../../../src/blueprint/engagement/persistence') = require('../../../../src/blueprint/engagement/persistence');
      const result = oldReader.parseEngagementFile(raw);
      expect(result).toMatchObject({ ok: false, errors: expect.arrayContaining([expect.stringContaining('evidenced_by cannot start from a mapping')]) });
    } finally { refs.LINK_RULES.evidenced_by.from.splice(0, refs.LINK_RULES.evidenced_by.from.length, ...original); }
  });
  expect(LINK_RULES.evidenced_by.from).toContain('mapping'); expect(parseEngagementFile(raw).ok).toBe(true);
});
