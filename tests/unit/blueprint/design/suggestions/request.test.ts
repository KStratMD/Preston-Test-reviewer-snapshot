import { buildSuggestionRequest, previewSuggestionRequest } from '../../../../../src/blueprint/design/suggestions/request';
import { digestCanonical } from '../../../../../src/blueprint/engagement/canonical';
import { installNetworkGuard } from '../networkGuard';
import { field, mappingId, requestFixture, setupDocument } from './fixtures';
let restore: () => void;
beforeEach(() => { restore = installNetworkGuard(); }); afterEach(() => restore());

it('projects only admitted metadata and excludes every data-use 5.1 sentinel', () => {
  const f = setupDocument(), d = f.doc;
  const excluded = ['customer', 'title', 'purpose', 'notes', 'responses', 'requirements', 'decisions', 'commercial', 'sourceRefs', 'history', 'attachments', 'golden', 'lookup', 'default', 'descriptions', 'otherMapping'].map(s => `EXCLUDED-${s}-SENTINEL`);
  excluded[14] = 'CATALOG-DESCRIPTION-SENTINEL';
  [d.context.customerRef, d.context.title, d.context.purpose, d.discovery.interviewNotes] = excluded.slice(0, 4);
  d.discovery.responses[0].text = excluded[4]; d.scope.requirements[0].statement = excluded[5];
  d.decisions.push({ id: 'dec_00000001', status: 'active', shareable: false, statement: excluded[6], rationale: excluded[6], responsibleRole: excluded[6], decidedAt: excluded[6] });
  d.delivery.commercialInputs = { disposition: 'provided', price: excluded[7], internalNotes: excluded[7] }; d.evidence[0].sourceRef = excluded[8];
  d.history.baselines.push({ id: 'base_00000001', externalRef: 'x-000000000001', createdAt: excluded[9], profile: 'integration_design', packageGenerationVersion: 1, canonicalizationVersion: 1, digest: '0'.repeat(64), coveredContent: excluded[9] });
  d.attachments.push({ id: 'att_00000001', kind: 'raw_v1_import', importedAt: excluded[10], sha256: '0'.repeat(64), document: excluded[10], findings: [] });
  d.technical.mappings[0].goldenCases[0].input.fields = { state: excluded[11] };
  d.technical.mappings[0].fieldMappings[0] = { sourceField: 'name', targetField: 'externalId', transformationType: 'lookup', isRequired: true, defaultValue: excluded[13], transformationConfig: { type: 'lookup', lookupTable: excluded[12], mappings: { [excluded[12]]: excluded[12] }, defaultValue: excluded[13] } };
  d.technical.mappings.push({ ...structuredClone(d.technical.mappings[0]), id: 'map_00000002', fieldMappings: [{ sourceField: excluded[15], targetField: excluded[15], transformationType: 'direct', isRequired: true }] });
  const p = previewSuggestionRequest(d, mappingId, f.view); expect(p.ok).toBe(true); if (p.ok === false) return;
  const r = buildSuggestionRequest(p.preview, []); expect(r.ok).toBe(true); if (r.ok === false) return;
  for (const sentinel of [...excluded, 'CATALOG-DESCRIPTION-SENTINEL', 'CATALOG-LABEL-SENTINEL', 'OBJECT-ID-SENTINEL', d.engagementId, mappingId]) expect(r.canonicalRequest).not.toContain(sentinel);
  expect(r.request).toMatchObject({ requestVersion: 1, task: 'field_mapping_suggestions', source: { objectKey: 'source' }, target: { objectKey: 'target' }, mappedTargetKeys: ['t001'], allowedTransformations: ['direct', 'lookup'], optInKeys: [] });
  expect(r.request.source.fields[0]).toEqual({ key: 's001', path: 'name', type: 'string', required: false, isKey: false, readOnly: null, maxLength: null });
  expect(r.canonicalRequest).not.toContain('enumValues'); expect(Object.isFrozen(r.request.source.fields[0])).toBe(true);
});
it('same path on both sides opts in independently and unknown opt-ins are refused', () => {
  const r = requestFixture(['s002']);
  expect(r.request.source.fields[1].enumValues).toEqual(['open', 'closed']); expect(r.request.target.fields[1]).not.toHaveProperty('enumValues');
  const target = buildSuggestionRequest(r.preview, ['t002']); expect(target.ok).toBe(true); if (target.ok) { expect(target.request.source.fields[1]).not.toHaveProperty('enumValues'); expect(target.request.target.fields[1].enumValues).toEqual(['OPEN', 'CLOSED']); }
  expect(buildSuggestionRequest(r.preview, ['s999'])).toEqual({ ok: false, error: 'unknown_opt_in' });
  expect(buildSuggestionRequest(r.preview, ['s002', 's002'])).toEqual({ ok: false, error: 'invalid_request' });
});
it('canonicalizes opt-ins in field order and returns stable exact canonical digest', () => {
  const a = requestFixture(['t002', 's002']), b = requestFixture(['s002', 't002']);
  expect(a.request.optInKeys).toEqual(['s002', 't002']); expect(a.canonicalRequest).toBe(b.canonicalRequest); expect(a.requestDigest).toBe(digestCanonical(a.request));
});
it('uses canonical slots for mapped target keys', () => {
  const f = setupDocument(); f.doc.technical.mappings[0].fieldMappings[0].targetField = "['state']";
  const p = previewSuggestionRequest(f.doc, mappingId, f.view); if (p.ok === false) throw Error('preview');
  const r = buildSuggestionRequest(p.preview, []); if (r.ok === false) throw Error('build'); expect(r.request.mappedTargetKeys).toEqual(['t002']);
});
it('refuses missing mappings, unbound sides, overfull fields and requests above 256 KiB', () => {
  const f = setupDocument(); expect(previewSuggestionRequest(f.doc, 'missing', f.view)).toEqual({ ok: false, error: 'unknown_mapping' });
  expect(previewSuggestionRequest(f.doc, mappingId, { ...f.view, objectFor: () => undefined })).toEqual({ ok: false, error: 'unbound' });
  const many = (n: number) => ({ ...f.view, objectFor: () => ({ objectKey: 'synthetic', apiObject: 'synthetic', fields: Array.from({ length: n }, (_, i) => field(`${'x'.repeat(245)}${i}`)) }) });
  expect(previewSuggestionRequest(f.doc, mappingId, many(1001))).toEqual({ ok: false, error: 'request_too_large' });
  const p = previewSuggestionRequest(f.doc, mappingId, many(1000)); if (p.ok === false) throw Error('preview'); expect(buildSuggestionRequest(p.preview, [])).toEqual({ ok: false, error: 'request_too_large' });
});
