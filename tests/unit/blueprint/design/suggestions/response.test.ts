import { validateSuggestionResponse } from '../../../../../src/blueprint/design/suggestions/response';
import { compileSuggestions } from '../../../../../src/blueprint/design/suggestions/compile';
import { TransformationKernel } from '../../../../../src/domain/mapping/TransformationKernel';
import { silentTransformationLogger } from '../../../../../src/domain/mapping/TransformationLogger';
import { digestCanonical } from '../../../../../src/blueprint/engagement/canonical';
import { FieldMappingSchema } from '../../../../../src/domain/mapping/MappingContract';
import { EngagementDocumentSchema } from '../../../../../src/blueprint/engagement/document';
import { installNetworkGuard } from '../networkGuard';
import { body, direct, lookup, requestFixture } from './fixtures';
let restore: () => void;
beforeEach(() => { restore = installNetworkGuard(); }); afterEach(() => restore());
it('validates the whole batch and compiles exact direct and own-key lookup literals', () => {
  const f = requestFixture(['s002', 't002']), suggestions = [lookup(), direct('g02', 't003', 's003')];
  expect(validateSuggestionResponse(f.request, body(suggestions))).toMatchObject({ ok: true, suggestions });
  const r = compileSuggestions(f.doc.technical.mappings[0], f.request, suggestions); expect(r.ok).toBe(true); if (r.ok === false) return;
  const table = Object.assign(Object.create(null), { open: 'OPEN' });
  expect(r.candidates.g01).toEqual({ sourceField: 'state', targetField: 'state', transformationType: 'lookup', isRequired: false, transformationConfig: { type: 'lookup', lookupTable: digestCanonical(table), mappings: table, defaultValue: 'CLOSED' } });
  expect(Object.getPrototypeOf(r.candidates.g01.transformationConfig?.mappings)).toBeNull();
  expect(r.candidates.g02).toEqual({ sourceField: 'extra', targetField: 'extra', transformationType: 'direct', isRequired: false });
  expect(r.fieldMappings).toHaveLength(3); expect(JSON.stringify(r.fieldMappings)).not.toContain('RATIONALE');
});
it.each([
  ['duplicate suggestionId', [direct(), direct()]],
  ['wrong source side', [{ ...direct(), sourceFieldKey: 't002' }]],
  ['wrong target side', [{ ...direct(), targetFieldKey: 's002' }]],
  ['already mapped', [direct('g01', 't001')]],
  ['twice targeted', [direct(), direct('g02')]],
  ['calculation', [{ ...direct(), transformationType: 'calculation' }]],
  ['concatenation', [{ ...direct(), transformationType: 'concatenation' }]],
  ['lookup payload on direct', [{ ...direct(), lookup: { entries: [{ from: 'open', to: 'OPEN' }] } }]],
  ['missing lookup', [{ ...direct(), transformationType: 'lookup' }]],
  ['outside source enum', [{ ...lookup(), lookup: { entries: [{ from: 'other', to: 'OPEN' }] } }]],
  ['duplicate from', [{ ...lookup(), lookup: { entries: [{ from: 'open', to: 'OPEN' }, { from: 'open', to: 'CLOSED' }] } }]],
  ['outside target enum', [{ ...lookup(), lookup: { entries: [{ from: 'open', to: 'other' }] } }]],
  ['outside target default', [{ ...lookup(), lookup: { entries: [{ from: 'open', to: 'OPEN' }], defaultValue: 'other' } }]],
  ['unknown key', [{ ...direct(), confidence: 1 }]],
  ['too many lookup entries', [{ ...lookup(), lookup: { entries: Array.from({ length: 201 }, () => ({ from: 'open', to: 'OPEN' })) } }]],
])('rejects complete batch for %s with bounded value-free issues', (_name, suggestions) => {
  const f = requestFixture(['s002', 't002']); const r = validateSuggestionResponse(f.request, { responseVersion: 1, suggestions });
  expect(r).toMatchObject({ ok: false, error: 'invalid_response' }); expect(r).not.toHaveProperty('suggestions'); expect(JSON.stringify(r)).not.toContain('RATIONALE-SENTINEL');
});
it.each([[[]], [['s002']], [['t002']]])('requires exact source and enum target opt-ins: %j', keys => {
  expect(validateSuggestionResponse(requestFixture(keys).request, body([lookup()]))).toMatchObject({ ok: false, error: 'invalid_response' });
});
it('rejects aliases, invalid existing rows, oversize, extra root keys, huge sparse, getters and non-JSON without partials', () => {
  const f = requestFixture(['s002', 't002']);
  const alias = { ...f.request, target: { ...f.request.target, fields: f.request.target.fields.map((field, i) => i === 2 ? { ...field, path: "['state']" } : field) } };
  expect(validateSuggestionResponse(alias, body([direct(), direct('g02', 't003')]))).toMatchObject({ ok: false });
  const mapping = EngagementDocumentSchema.parse(f.doc).technical.mappings[0]; mapping.fieldMappings[0].targetField = "['state']";
  expect(compileSuggestions(mapping, f.request, [direct()])).toMatchObject({ ok: false });
  expect(validateSuggestionResponse(f.request, { responseVersion: 1, suggestions: Array.from({ length: 21 }, () => direct()) })).toMatchObject({ ok: false });
  expect(validateSuggestionResponse(f.request, { ...body(), extra: 'x'.repeat(256 * 1024) })).toMatchObject({ ok: false, error: 'response_too_large' });
  expect(validateSuggestionResponse(f.request, { ...body(), extra: true })).toMatchObject({ ok: false, error: 'invalid_response' });
  expect(validateSuggestionResponse(f.request, new Array(2 ** 31))).toMatchObject({ ok: false });
  let reads = 0; expect(validateSuggestionResponse(f.request, Object.defineProperty({}, 'suggestions', { enumerable: true, get() { reads++; throw Error('SENTINEL'); } }))).toMatchObject({ ok: false }); expect(reads).toBe(0);
  const cyclic: unknown[] = []; cyclic.push(cyclic); expect(validateSuggestionResponse(f.request, cyclic)).toMatchObject({ ok: false });
  expect(validateSuggestionResponse(f.request, body([]))).toMatchObject({ ok: true, suggestions: [] });
});
it('actual kernel preserves hit/miss/missing/null and row-default versus lookup-default distinctions', async () => {
  const f = requestFixture(['s002', 't002']); const c = compileSuggestions(f.doc.technical.mappings[0], f.request, [lookup()]); if (c.ok === false) throw Error('compile');
  const row = FieldMappingSchema.parse(c.candidates.g01), kernel = new TransformationKernel(silentTransformationLogger);
  const run = (fields: Record<string, unknown>, patch = {}) => kernel.transformRecord({ id: 'synthetic', fields, metadata: {} }, [{ ...row, ...patch }], []);
  expect(await run({ state: 'open' })).toEqual({ state: 'OPEN' }); expect(await run({ state: 'closed' })).toEqual({ state: 'CLOSED' });
  expect(await run({})).toEqual({}); expect(await run({ state: null })).toEqual({});
  for (const fields of [{}, { state: null }]) await expect(run(fields, { isRequired: true })).rejects.toThrow('Required source field');
  expect(await run({}, { defaultValue: 'open', isRequired: true })).toEqual({ state: 'OPEN' });
  expect(await run({ state: null }, { defaultValue: 'outside', isRequired: true })).toEqual({ state: 'CLOSED' });
  const noDefault = lookup(); if (noDefault.transformationType !== 'lookup') throw Error('fixture'); delete noDefault.lookup.defaultValue;
  const n = compileSuggestions(f.doc.technical.mappings[0], f.request, [noDefault]); if (n.ok === false) throw Error('compile');
  expect(n.candidates.g01).not.toHaveProperty('defaultValue'); expect(n.candidates.g01.transformationConfig).not.toHaveProperty('defaultValue'); expect(n.candidates.g01.transformationConfig).not.toHaveProperty('required');
  const missingDefault = FieldMappingSchema.parse(n.candidates.g01);
  expect(await kernel.transformRecord({ id: 'synthetic', fields: { state: 'closed' }, metadata: {} }, [missingDefault], [])).toEqual({});
  await expect(kernel.transformRecord({ id: 'synthetic', fields: { state: 'closed' }, metadata: {} }, [{ ...missingDefault, isRequired: true }], [])).rejects.toThrow('Required field state');
});
it('keeps issue arrays at100 with an omitted count and never echoes rejected values', () => {
  const f = requestFixture(['s002', 't002']);
  const r = validateSuggestionResponse(f.request, body([{ ...lookup(), transformationType: 'lookup', lookup: { entries: Array.from({ length: 200 }, () => ({ from: 'REJECTED-PRIVATE-SENTINEL', to: 'REJECTED-PRIVATE-SENTINEL' })) } }]));
  expect(r.ok).toBe(false); if (r.ok === false) { expect(r.issues).toHaveLength(100); expect(r.issuesOmitted).toBe(100); expect(r.issues.every(i => i.code === 'invalid_response' && i.suggestionIndex === 0)).toBe(true); }
  expect(JSON.stringify(r)).not.toContain('REJECTED-PRIVATE-SENTINEL');
});
