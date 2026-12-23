import { diagnoseMappings, TYPE_INCOMPATIBLE, type DiagnosticCode } from '../../../../src/blueprint/design/diagnostics';
import { createCatalogView } from '../../../../src/blueprint/design/binding';
import { parseCatalog, type CatalogField, type CatalogFieldType } from '../../../../src/blueprint/design/catalog';
import { FieldMappingSchema } from '../../../../src/domain/mapping/MappingContract';
import { syntheticEngagement } from '../engagement/fixtures';
import { syntheticCatalog } from './fixtures';
import { installNetworkGuard } from './networkGuard';
import { DESIGN_LIMITS } from '../../../../src/blueprint/design/limits';

let restore: () => void;
beforeEach(() => { restore = installNetworkGuard(); });
afterEach(() => restore());
const field = (path: string, patch: Partial<CatalogField> = {}): CatalogField => ({ path, type: 'string', required: false, readOnly: false, key: false, maxLength: null, enumValues: null, referenceObject: null, description: null, ...patch });
function setup() {
  const doc = syntheticEngagement(); doc.technical.ownership[0].ownerSystemId = doc.technical.systems[0].id;
  const mapping = doc.technical.mappings[0]; mapping.fieldMappings[0].isRequired = false;
  return { doc, mapping, row: mapping.fieldMappings[0], source: [field('name')], target: [field('externalId')] };
}
type Fixture = ReturnType<typeof setup>;
function view(f: Fixture, bindSource = true, bindTarget = true) {
  const raw = syntheticCatalog(); raw.systems[0].objects = [
    { objectKey: 'source', apiObject: 'Order', fields: f.source }, { objectKey: 'target', apiObject: 'salesorder', fields: f.target },
  ];
  const parsed = parseCatalog(raw); if (!parsed.ok) throw new Error('invalid synthetic catalog');
  return createCatalogView(f.doc, parsed.catalog, parsed.digest, {
    ...(bindSource ? { [f.doc.technical.objects[0].id]: { systemKey: raw.systems[0].systemKey, objectKey: 'source' } } : {}),
    ...(bindTarget ? { [f.doc.technical.objects[1].id]: { systemKey: raw.systems[0].systemKey, objectKey: 'target' } } : {}),
  });
}
const result = (f: Fixture) => diagnoseMappings(f.doc, view(f), () => 'current');
const codes = (f: Fixture) => result(f).diagnostics.map(d => d.code);
test.each(['parent'.repeat(1000), '\u0001'.repeat(1000), '🙂'.repeat(1500)])('refuses amplified golden paths before allocating the traversal budget', parent => {
  const f = setup();
  const children = Object.fromEntries(Array.from({ length: 2200 }, (_, i) => [`leaf${i}`, 'x']));
  f.mapping.goldenCases[0].input.fields = { [parent]: children };
  const stringify = JSON.stringify.bind(JSON);
  let allocatedSlotBytes = 0;
  const spy = jest.spyOn(JSON, 'stringify').mockImplementation(value => {
    const text = stringify(value);
    if (Array.isArray(value) && value[0] === parent) allocatedSlotBytes += Buffer.byteLength(text, 'utf8');
    return text;
  });
  try {
    expect(() => result(f)).toThrow('design_diagnostic_work_limit');
    expect(allocatedSlotBytes).toBeLessThanOrEqual(DESIGN_LIMITS.diagnostics.maxTraversalPathBytes);
  } finally { spy.mockRestore(); }
});

test('accepts traversal just below the work budget and refuses the next leaf', () => {
  const f = setup();
  f.doc.technical.mappings = [f.mapping];
  f.mapping.goldenCases = f.mapping.goldenCases.slice(0, 1);
  const parent = 'p'.repeat(1000);
  const rootBytes = JSON.stringify(parent).length + 2;
  const childBytes = rootBytes + JSON.stringify('leaf0000').length + 2;
  const count = Math.floor((DESIGN_LIMITS.diagnostics.maxTraversalPathBytes - rootBytes) / childBytes);
  const children = Object.fromEntries(Array.from({ length: count }, (_, i) => [`leaf${String(i).padStart(4, '0')}`, 'x']));
  f.mapping.goldenCases[0].input.fields = { [parent]: children };
  expect(() => result(f)).not.toThrow();
  children.extra000 = 'x';
  expect(() => result(f)).toThrow('design_diagnostic_work_limit');
});

test('accepts exactly the visit limit below the byte budget and refuses one more value', () => {
  const f = setup();
  f.doc.technical.mappings = [f.mapping];
  f.mapping.goldenCases = f.mapping.goldenCases.slice(0, 1);
  const children = Array.from({ length: DESIGN_LIMITS.diagnostics.maxTraversalValues - 1 }, () => 'x');
  f.mapping.goldenCases[0].input.fields = { a: children };
  expect(() => result(f)).not.toThrow();
  children.push('x');
  expect(() => result(f)).toThrow('design_diagnostic_work_limit');
});

const cases: [DiagnosticCode, (f: Fixture) => void, (f: Fixture) => void][] = [
  ['source_field_not_in_catalog', f => { f.row.sourceField = 'absent'; }, f => { f.source.push(field('absent')); }],
  ['target_field_not_in_catalog', f => { f.row.targetField = 'absent'; }, f => { f.target.push(field('absent')); }],
  ['required_target_unmapped', f => { f.target.push(field('needed', { required: true })); }, f => { f.mapping.fieldMappings.push({ ...f.row, targetField: 'needed' }); }],
  ['target_key_unmapped', f => { f.target.push(field('key', { key: true })); }, f => { f.mapping.fieldMappings.push({ ...f.row, targetField: 'key' }); }],
  ['read_only_target_written', f => { f.target[0].readOnly = true; }, f => { f.target[0].readOnly = null; }],
  ['type_mismatch', f => { f.target[0].type = 'integer'; }, f => { f.source[0].type = 'integer'; }],
  ['enum_value_outside_target', f => { f.target[0].enumValues = ['ok']; f.row.defaultValue = 'outside'; }, f => { f.row.defaultValue = 'ok'; }],
  ['enum_source_uncovered', f => { f.source[0].enumValues = ['known', 'missing']; f.row.transformationType = 'lookup'; f.row.transformationConfig = { type: 'lookup', lookupTable: '{"known":"ok"}' }; }, f => { if (f.row.transformationConfig) f.row.transformationConfig.defaultValue = 'ok'; }],
  ['max_length_risk', f => { f.source[0].maxLength = 20; f.target[0].maxLength = 10; }, f => { f.target[0].maxLength = 20; }],
  ['golden_input_field_unknown', f => { f.mapping.goldenCases[0].input.fields.other = 'sample'; }, f => { f.source.push(field('other')); }],
];
describe.each(cases)('%s', (code, breakIt, repair) => {
  it(`produces ${code}`, () => { const f = setup(); breakIt(f); expect(codes(f)).toContain(code); });
  it(`minimal repair clears ${code}`, () => { const f = setup(); breakIt(f); expect(codes(f)).toContain(code); repair(f); expect(codes(f)).not.toContain(code); });
});
const scalarPairs: readonly (readonly [CatalogFieldType, CatalogFieldType])[] = [
  ['string', 'integer'], ['string', 'decimal'], ['string', 'boolean'], ['string', 'date'], ['string', 'datetime'], ['string', 'enum'],
  ['decimal', 'integer'], ['decimal', 'boolean'], ['decimal', 'date'], ['decimal', 'datetime'], ['decimal', 'enum'],
  ['integer', 'boolean'], ['integer', 'date'], ['integer', 'datetime'], ['integer', 'enum'],
  ['boolean', 'integer'], ['boolean', 'decimal'], ['boolean', 'date'], ['boolean', 'datetime'], ['boolean', 'enum'],
  ['date', 'integer'], ['date', 'decimal'], ['date', 'boolean'], ['date', 'enum'],
  ['datetime', 'integer'], ['datetime', 'decimal'], ['datetime', 'boolean'], ['datetime', 'enum'],
  ['enum', 'integer'], ['enum', 'decimal'], ['enum', 'boolean'], ['enum', 'date'], ['enum', 'datetime'],
];
const aggregatePairs: readonly (readonly [CatalogFieldType, CatalogFieldType])[] = [
  ['object', 'string'], ['object', 'integer'], ['object', 'decimal'], ['object', 'boolean'], ['object', 'date'], ['object', 'datetime'], ['object', 'enum'],
  ['array', 'string'], ['array', 'integer'], ['array', 'decimal'], ['array', 'boolean'], ['array', 'date'], ['array', 'datetime'], ['array', 'enum'],
  ['string', 'object'], ['integer', 'object'], ['decimal', 'object'], ['boolean', 'object'], ['date', 'object'], ['datetime', 'object'], ['enum', 'object'],
  ['string', 'array'], ['integer', 'array'], ['decimal', 'array'], ['boolean', 'array'], ['date', 'array'], ['datetime', 'array'], ['enum', 'array'],
];
it('TYPE_INCOMPATIBLE equals the exhaustive spec table', () => { expect(TYPE_INCOMPATIBLE).toEqual([...scalarPairs, ...aggregatePairs]); expect(new Set(TYPE_INCOMPATIBLE.map(pair => JSON.stringify(pair))).size).toBe(61); });
const allTypes: CatalogFieldType[] = ['string', 'integer', 'decimal', 'boolean', 'date', 'datetime', 'enum', 'reference', 'object', 'array', 'unknown'];
it.each(allTypes.flatMap(s => allTypes.map(t => [s, t] as const)))('direct type pair %s → %s matches only the spec', (s, t) => {
  const f = setup(); f.source[0].type = s; f.target[0].type = t;
  expect(codes(f).includes('type_mismatch')).toBe([...scalarPairs, ...aggregatePairs].some(([a, b]) => a === s && b === t));
});
it('transformed rows do not use the direct-only type table', () => {
  const f = setup(); f.target[0].type = 'integer'; f.row.transformationType = 'calculation'; f.row.transformationConfig = { type: 'calculation', expression: '1' };
  expect(codes(f)).not.toContain('type_mismatch');
});
describe('required-target truth table', () => {
  it.each([false, null] as const)('emits for a missing required target with readOnly %s', readOnly => {
    const f = setup(); f.target.push(field('needed', { required: true, readOnly })); expect(codes(f).filter(c => c === 'required_target_unmapped')).toHaveLength(1);
  });
  it.each([false, null] as const)('null/false required never emits (%s)', required => { const f = setup(); f.target.push(field('needed', { required })); expect(codes(f)).not.toContain('required_target_unmapped'); });
  it.each([true, false, null] as const)('read-only target never needs mapping (required %s)', required => { const f = setup(); f.target.push(field('needed', { required, readOnly: true })); expect(codes(f)).not.toContain('required_target_unmapped'); });
  it.each(['direct', 'lookup', 'calculation', 'concatenation'] as const)('%s row exists regardless of row default and isRequired', type => {
    for (const hasDefault of [false, true]) for (const isRequired of [false, true]) {
      const f = setup(); f.target[0].required = true; f.row.transformationType = type; f.row.isRequired = isRequired;
      if (hasDefault) f.row.defaultValue = 'SENTINEL-DEFAULT';
      if (type === 'lookup') f.row.transformationConfig = { type, lookupTable: '{"known":"ok"}' };
      if (type === 'calculation') f.row.transformationConfig = { type, expression: '1' };
      if (type === 'concatenation') f.row.transformationConfig = { type, fields: ['name'] };
      expect(FieldMappingSchema.safeParse(f.row).success).toBe(true);
      f.mapping.goldenCases[0].input.fields = {}; expect(codes(f)).not.toContain('required_target_unmapped');
    }
  });
  it('a default on another target cannot cover the required target', () => { const f = setup(); f.row.defaultValue = 'ok'; f.target.push(field('needed', { required: true })); expect(codes(f)).toContain('required_target_unmapped'); });
  it('duplicate rows satisfy existence and independently report duplication', () => { const f = setup(); f.target[0].required = true; f.mapping.fieldMappings.push({ ...f.row }); expect(codes(f)).toContain('duplicate_target_field'); expect(codes(f)).not.toContain('required_target_unmapped'); });
  it.each(['', undefined])('rejects empty/missing source default-only proposal (%s)', sourceField => { expect(FieldMappingSchema.safeParse({ sourceField, targetField: 'needed', transformationType: 'direct', isRequired: false, defaultValue: 'ok' }).success).toBe(false); });
  it('unbound target emits no catalog target diagnostics', () => { const f = setup(); f.target.push(field('needed', { required: true })); expect(diagnoseMappings(f.doc, view(f, true, false), () => 'current').diagnostics.map(d => d.code)).not.toContain('required_target_unmapped'); });
});
it('canonical aliases avoid false missing/required/unknown diagnostics', () => {
  const f = setup(); f.row.sourceField = 'a[b]'; f.source = [field("a['b']")]; f.row.targetField = 'c[d]'; f.target = [field('c.d', { required: true, key: true })];
  f.mapping.goldenCases[0].input.fields = { a: { b: 'sample' } }; expect(codes(f)).toEqual([]);
});
it('golden unknown fields enumerate leaf slots and respect declared object/array leaves', () => {
  const f = setup(); f.source = [field('name'), field('record', { type: 'object' }), field('items', { type: 'array' }), field('nested.known')];
  f.mapping.goldenCases[0].input.fields = { name: 'sample', record: { arbitrary: 'sample' }, items: [{ any: 'sample' }], nested: { known: 'sample', other: 'sample' } };
  expect(codes(f).filter(c => c === 'golden_input_field_unknown')).toHaveLength(1);
  expect(result(f).diagnostics.find(d => d.code === 'golden_input_field_unknown')?.message).toContain('other');
  f.source.push(field('nested.other')); expect(codes(f)).not.toContain('golden_input_field_unknown');
});
it('concatenation length counts separators and unknown lengths are not guessed', () => {
  const f = setup(); f.source = [field('name', { maxLength: 4 }), field('other', { maxLength: 4 })]; f.target[0].maxLength = 9;
  f.row.transformationType = 'concatenation'; f.row.transformationConfig = { type: 'concatenation', fields: ['name', 'other'], separator: '--' };
  expect(codes(f)).toContain('max_length_risk'); f.row.transformationConfig.separator = '-'; expect(codes(f)).not.toContain('max_length_risk');
  f.row.transformationConfig.separator = '--'; f.source[1].maxLength = null; expect(codes(f)).not.toContain('max_length_risk');
});
it('row default is lookup input, lookup default is output, row default cannot cover source enum misses', () => {
  const f = setup(); f.source[0].enumValues = ['known', 'missing']; f.target[0].enumValues = ['ok']; f.row.transformationType = 'lookup'; f.row.defaultValue = 'known';
  f.row.transformationConfig = { type: 'lookup', lookupTable: '{"known":"ok"}' };
  expect(codes(f)).not.toContain('enum_value_outside_target'); expect(codes(f)).toContain('enum_source_uncovered');
  f.row.transformationConfig.defaultValue = 'outside'; expect(codes(f)).toContain('enum_value_outside_target'); expect(codes(f)).not.toContain('enum_source_uncovered');
  f.row.transformationConfig.defaultValue = 'ok'; expect(codes(f)).not.toContain('enum_value_outside_target');
});
it('checks table outputs and row-default lookup result, never the row-default input directly', () => {
  const f = setup(); f.target[0].enumValues = ['ok']; f.row.transformationType = 'lookup'; f.row.defaultValue = 'input';
  f.row.transformationConfig = { type: 'lookup', lookupTable: 'synthetic', mappings: { input: 'outside' } };
  expect(codes(f)).toContain('enum_value_outside_target'); f.row.transformationConfig.mappings = { input: 'ok' }; expect(codes(f)).not.toContain('enum_value_outside_target');
});
it('catalog messages remain value-free and basis carries catalog/binding digests', () => {
  const f = setup(); f.source[0].enumValues = ['SENTINEL-GOLDEN']; f.target[0].enumValues = ['ok']; f.target[0].description = 'SENTINEL-DESCRIPTION';
  f.row.transformationType = 'lookup'; f.row.defaultValue = 'SENTINEL-DEFAULT'; f.row.transformationConfig = { type: 'lookup', lookupTable: '{"key":"SENTINEL-LOOKUP"}', defaultValue: 'SENTINEL-DEFAULT' };
  f.mapping.goldenCases[0].input.fields.name = 'SENTINEL-GOLDEN'; const v = view(f); const output = diagnoseMappings(f.doc, v, () => 'current');
  expect(output.diagnostics.map(d => d.code)).toContain('enum_value_outside_target'); expect(JSON.stringify(output)).not.toContain('SENTINEL-');
  for (const d of output.diagnostics) expect(d.basis).toMatchObject({ catalogDigest: v.catalogDigest, bindingsDigest: v.bindingsDigest });
});
it('drops binding when object retired and falls back to independent diagnostics', () => {
  const f = setup(); f.target[0].readOnly = true; expect(codes(f)).toContain('read_only_target_written'); f.doc.technical.objects[1].status = 'retired';
  expect(view(f).objectFor(f.doc.technical.objects[1].id)).toBeUndefined(); expect(codes(f)).not.toContain('read_only_target_written'); expect(codes(f)).toContain('ownership_unevaluable');
});
