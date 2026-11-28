import { diagnoseMappings, type DiagnosticCode } from '../../../../src/blueprint/design/diagnostics';
import { mappingDesignDigest } from '../../../../src/blueprint/engagement/readiness';
import { syntheticEngagement } from '../engagement/fixtures';
import { installNetworkGuard } from './networkGuard';

let restore: () => void;
beforeEach(() => { restore = installNetworkGuard(); });
afterEach(() => restore());
function setup() {
  const doc = syntheticEngagement();
  doc.technical.ownership[0].ownerSystemId = doc.technical.systems[0].id;
  doc.technical.mappings[0].fieldMappings[0].isRequired = false;
  return doc;
}
type Doc = ReturnType<typeof setup>;
const codes = (doc: Doc) => diagnoseMappings(doc, null, () => 'current').diagnostics.map(d => d.code);
const mapping = (doc: Doc) => doc.technical.mappings[0];
const row = (doc: Doc) => mapping(doc).fieldMappings[0];
const independentCases: [DiagnosticCode, (doc: Doc) => void, (doc: Doc) => void][] = [
  ['duplicate_target_field', doc => { mapping(doc).fieldMappings.push({ ...row(doc) }); }, doc => { mapping(doc).fieldMappings[1].targetField = 'other'; }],
  ['source_field_unexercised', doc => { row(doc).sourceField = 'missing'; }, doc => { mapping(doc).goldenCases[0].input.fields.missing = 'sample'; }],
  ['lookup_miss_unexercised', doc => { row(doc).transformationType = 'lookup'; row(doc).transformationConfig = { type: 'lookup', lookupTable: '{"#1001":"ok"}' }; }, doc => { mapping(doc).goldenCases[0].input.fields.name = 'outside'; }],
  ['required_error_unexercised', doc => { row(doc).isRequired = true; }, doc => { mapping(doc).goldenCases[0].expected = { error: 'required' }; }],
  ['ownership_field_conflict', doc => { doc.technical.ownership[0].ownerSystemId = doc.technical.systems[1].id; }, doc => { doc.technical.ownership[0].ownerSystemId = doc.technical.systems[0].id; }],
  ['ownership_unevaluable', doc => { doc.technical.ownership = []; }, doc => { doc.technical.ownership = setup().technical.ownership; }],
];
describe.each(independentCases)('%s', (code, breakIt, repair) => {
  it(`produces ${code}`, () => { const doc = setup(); breakIt(doc); expect(codes(doc)).toContain(code); });
  it(`minimal repair clears ${code}`, () => { const doc = setup(); breakIt(doc); expect(codes(doc)).toContain(code); repair(doc); expect(codes(doc)).not.toContain(code); });
});
it.each(['none', 'stale'] as const)('produces and clears review diagnostic for %s', status => {
  const doc = setup();
  const code = status === 'none' ? 'mapping_tests_unreviewed' : 'mapping_test_review_stale';
  expect(diagnoseMappings(doc, null, () => status).diagnostics.map(d => d.code)).toContain(code);
  expect(codes(doc)).not.toContain(code);
});
it('only selected mappings require a missing review; stale reviews remain visible', () => {
  const doc = setup(); mapping(doc).selectedForDelivery = false;
  expect(diagnoseMappings(doc, null, () => 'none').diagnostics).toEqual([]);
  expect(diagnoseMappings(doc, null, () => 'stale').diagnostics.map(d => d.code)).toEqual(['mapping_test_review_stale']);
});
it('uses canonical alias target duplicates and nested golden presence', () => {
  const doc = setup(); row(doc).sourceField = 'record.name'; row(doc).targetField = 'a.b';
  mapping(doc).fieldMappings.push({ ...row(doc), sourceField: "record['name']", targetField: 'a[b]' });
  mapping(doc).goldenCases[0].input.fields = { record: { name: null } };
  const result = diagnoseMappings(doc, null, () => 'current');
  expect(result.diagnostics.map(d => [d.code, d.fieldMappingIndex])).toEqual([['duplicate_target_field', 1]]);
});
it('concatenation inputs are exercised independently of sourceField', () => {
  const doc = setup(); row(doc).transformationType = 'concatenation';
  row(doc).transformationConfig = { type: 'concatenation', fields: ['name', 'nested.code'], separator: ' ' };
  expect(codes(doc)).toContain('source_field_unexercised');
  mapping(doc).goldenCases[0].input.fields.nested = { code: 'sample' };
  expect(codes(doc)).not.toContain('source_field_unexercised');
});
it('lookup miss coverage applies row defaults before own-key table lookup', () => {
  const doc = setup(); const r = row(doc); r.transformationType = 'lookup'; r.defaultValue = 'fallback';
  r.transformationConfig = { type: 'lookup', lookupTable: '{"fallback":"ok"}' };
  mapping(doc).goldenCases[0].input.fields = {};
  expect(codes(doc)).toContain('lookup_miss_unexercised');
  mapping(doc).goldenCases[0].input.fields.name = 'toString';
  expect(codes(doc)).not.toContain('lookup_miss_unexercised');
});
it.each(['id', 'alias'])('ownership override resolves by system %s', kind => {
  const doc = setup(); const source = doc.technical.systems[0]; source.legacy = { alias: 'store', index: 0, refs: {} };
  doc.technical.ownership[0].ownerSystemId = doc.technical.systems[1].id;
  row(doc).targetField = 'a.b';
  doc.technical.ownership[0].fieldOverrides = [{ field: "a['b']", owner: kind === 'id' ? source.id : 'store' }];
  expect(codes(doc)).toEqual([]);
});
it.each(['no rules', 'multiple rules', 'missing source', 'retired source', 'missing target', 'missing source system', 'missing owner', 'unknown override', 'conflicting alias overrides', 'ambiguous system alias'])('ownership is unevaluable for %s', reason => {
  const doc = setup(); const own = doc.technical.ownership[0];
  switch (reason) {
    case 'no rules': doc.technical.ownership = []; break;
    case 'multiple rules': doc.technical.ownership.push({ ...own, id: 'own_00000002', ownerSystemId: doc.technical.systems[1].id }); break;
    case 'missing source': mapping(doc).sourceObjectId = undefined; break;
    case 'retired source': doc.technical.objects[0].status = 'retired'; break;
    case 'missing target': mapping(doc).targetObjectId = undefined; break;
    case 'missing source system': doc.technical.objects[0].systemId = undefined; break;
    case 'missing owner': own.ownerSystemId = undefined; break;
    case 'unknown override': own.fieldOverrides = [{ field: 'externalId', owner: 'unresolved' }]; break;
    case 'conflicting alias overrides': row(doc).targetField = 'a.b'; own.fieldOverrides = [{ field: 'a.b', owner: doc.technical.systems[0].id }, { field: 'a[b]', owner: doc.technical.systems[1].id }]; break;
    case 'ambiguous system alias': doc.technical.systems.forEach(s => { s.legacy = { alias: 'same', index: 0, refs: {} }; }); own.fieldOverrides = [{ field: 'externalId', owner: 'same' }]; break;
  }
  expect(codes(doc)).toContain('ownership_unevaluable');
  expect(codes(doc)).not.toContain('ownership_field_conflict');
  doc.technical.ownership.reverse(); expect(codes(doc)).not.toContain('ownership_field_conflict');
});
it('identical alias overrides are unambiguous and retired rules are ignored', () => {
  const doc = setup(); const source = doc.technical.systems[0]; source.legacy = { alias: 'store', index: 0, refs: {} };
  const own = doc.technical.ownership[0]; row(doc).targetField = 'a.b';
  own.fieldOverrides = [{ field: 'a.b', owner: source.id }, { field: 'a[b]', owner: 'store' }];
  doc.technical.ownership.push({ ...own, id: 'own_00000002', status: 'retired' }); expect(codes(doc)).toEqual([]);
});
it('messages never contain planted sentinels or source values', () => {
  const doc = setup(); row(doc).transformationType = 'lookup'; row(doc).defaultValue = 'SENTINEL-DEFAULT';
  row(doc).transformationConfig = { type: 'lookup', lookupTable: '{"SENTINEL-GOLDEN":"SENTINEL-LOOKUP"}' };
  mapping(doc).goldenCases[0].input.fields.name = 'SENTINEL-GOLDEN';
  const result = diagnoseMappings(doc, null, () => 'stale');
  expect(result.diagnostics.length).toBeGreaterThan(0);
  expect(JSON.stringify(result)).not.toMatch(/SENTINEL-(GOLDEN|LOOKUP|DEFAULT)/);
});
it('order follows mapping array order then code then index; basis and severity are exact', () => {
  const doc = setup(); mapping(doc).fieldMappings = [0, 1, 2].map(() => ({ ...row(setup()), sourceField: 'missing' }));
  mapping(doc).fieldMappings[0].isRequired = true;
  doc.technical.mappings.push({ ...structuredClone(mapping(doc)), id: 'map_00000002' });
  const result = diagnoseMappings(doc, null, () => 'none');
  for (const m of doc.technical.mappings) {
    const diagnostics = result.diagnostics.filter(d => d.mappingId === m.id);
    expect(diagnostics.map(d => [d.code, d.fieldMappingIndex])).toEqual([
      ['duplicate_target_field', 1], ['duplicate_target_field', 2],
      ['source_field_unexercised', 0], ['source_field_unexercised', 1], ['source_field_unexercised', 2],
      ['required_error_unexercised', 0], ['mapping_tests_unreviewed', undefined],
    ]);
    for (const d of diagnostics) {
      expect(d.basis).toEqual({ mappingDesignDigest: mappingDesignDigest(m), catalogDigest: null, bindingsDigest: null });
      expect(d.severity).toBe(d.code === 'duplicate_target_field' ? 'attention' : 'advisory');
      expect(d.message.length).toBeGreaterThan(0); expect(d.nextAction.length).toBeGreaterThan(0);
    }
  }
  expect(result.diagnostics.map(d => d.mappingId)).toEqual([...Array(7).fill(mapping(doc).id), ...Array(7).fill('map_00000002')]);
});
it('same input yields byte-identical output without mutating the document', () => {
  const doc = setup(); const before = JSON.stringify(doc);
  expect(JSON.stringify(diagnoseMappings(doc, null, () => 'stale'))).toBe(JSON.stringify(diagnoseMappings(doc, null, () => 'stale')));
  expect(JSON.stringify(doc)).toBe(before);
});
it('retired mappings produce nothing and never ask for review status', () => {
  const doc = setup(); mapping(doc).status = 'retired'; const status = jest.fn(() => 'stale' as const);
  expect(diagnoseMappings(doc, null, status)).toEqual({ diagnostics: [], omitted: 0 }); expect(status).not.toHaveBeenCalled();
});
it('caps at 2000 with exact omitted count', () => {
  const doc = setup(); doc.technical.mappings = Array.from({ length: 2003 }, (_, i) => ({ ...structuredClone(mapping(setup())), id: `map_${i.toString(16).padStart(8, '0')}` }));
  const result = diagnoseMappings(doc, null, () => 'none');
  expect(result.diagnostics).toHaveLength(2000); expect(result.omitted).toBe(3);
  expect(result.diagnostics[1999].mappingId).toBe(doc.technical.mappings[1999].id);
});
