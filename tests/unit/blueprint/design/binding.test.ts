import { createCatalogView, fieldHints, proposeBindings, validateBindings } from '../../../../src/blueprint/design/binding';
import { parseCatalog } from '../../../../src/blueprint/design/catalog';
import { DESIGN_LIMITS } from '../../../../src/blueprint/design/limits';
import { EngagementDocumentSchema } from '../../../../src/blueprint/engagement/document';
import { emptyEngagement } from '../engagement/fixtures';
import { syntheticCatalog } from './fixtures';
import { installNetworkGuard } from './networkGuard';

let restore: () => void;
beforeEach(() => { restore = installNetworkGuard(); });
afterEach(() => restore());
const source = 'obj_00000001';
const target = 'obj_00000002';
const mappingId = 'map_00000001';
const ref = { systemKey: 'synthetic-source', objectKey: 'synthetic-order' };
function setup() {
  const doc = emptyEngagement();
  doc.technical.objects = [source, target].map(id => ({ id, status: 'active', apiObject: 'SyntheticOrder', keyFields: [] }));
  doc.technical.mappings = [{ id: mappingId, status: 'active', sourceObjectId: source, targetObjectId: target,
    fieldMappings: [], goldenCases: [], selectedForDelivery: false, testsApplicability: 'applicable' }];
  return doc;
}
function catalog(paths = ['orderId']) {
  const raw = syntheticCatalog();
  const object = raw.systems[0].objects[0];
  object.fields = paths.map(path => ({ ...object.fields[0], path }));
  const parsed = parseCatalog(raw);
  if (!parsed.ok) throw new Error('synthetic catalog refused');
  return parsed;
}
it('rejects overfull bindings before reading their values', () => {
  const doc = setup();
  const bindings: Record<string, unknown> = { [source]: ref, [target]: ref };
  Object.defineProperty(bindings, 'unknown', { enumerable: true, get() { throw new Error('value read before size refusal'); } });
  expect(validateBindings(doc, syntheticCatalog(), bindings)).toEqual({ ok: false, issues: ['invalid_bindings'] });
});
it('rejects a prototype-named binding instead of silently dropping it', () => {
  const bindings = JSON.parse('{"__proto__":{"systemKey":"synthetic-source","objectKey":"synthetic-order"}}');
  expect(validateBindings(setup(), syntheticCatalog(), bindings)).toEqual({ ok: false, issues: ['invalid_bindings'] });
});
it('refuses overlong lookup paths before canonical path parsing', () => {
  const parsed = catalog();
  const view = createCatalogView(setup(), parsed.catalog, parsed.digest, { [source]: ref });
  const parser = jest.spyOn(require('lodash'), 'toPath');
  try {
    expect(view.fieldOf(source, 'x'.repeat(DESIGN_LIMITS.catalog.maxPathChars + 1))).toBeUndefined();
    expect(parser).not.toHaveBeenCalled();
    expect(view.fieldOf(source, 'orderId')?.path).toBe('orderId');
    expect(parser).toHaveBeenCalled();
  } finally { parser.mockRestore(); }
});
it('rejects a catalog digest that does not identify the supplied catalog', () => {
  const parsed = catalog();
  expect(() => createCatalogView(setup(), parsed.catalog, '0'.repeat(64), { [source]: ref })).toThrow('catalog_digest_mismatch');
});
it('proposes every exact case-sensitive apiObject match and binds none', () => {
  const doc = setup();
  const raw = syntheticCatalog();
  raw.systems.push({ ...raw.systems[0], systemKey: 'second', objects: [
    { ...raw.systems[0].objects[0], objectKey: 'exact' },
    { ...raw.systems[0].objects[0], objectKey: 'case', apiObject: 'syntheticorder' },
    { ...raw.systems[0].objects[0], objectKey: 'space', apiObject: ' SyntheticOrder ' },
  ] });
  const before = structuredClone(doc);
  const proposed = proposeBindings(doc, raw);
  expect(proposed).toEqual([source, target].map(objectId => ({ objectId, candidates: [ref, { systemKey: 'second', objectKey: 'exact' }] })));
  expect(doc).toEqual(before);
  expect(validateBindings(doc, raw, {})).toMatchObject({ ok: true, bindings: {} });
});
it.each(['', ' ', '\t\n'])('never proposes blank API names %j on genuine engagement objects', apiObject => {
  const doc = setup();
  doc.technical.objects[0].apiObject = apiObject;
  expect(EngagementDocumentSchema.safeParse(doc).success).toBe(true);
  const raw = syntheticCatalog();
  raw.systems[0].objects[0].apiObject = apiObject;
  expect(proposeBindings(doc, raw)).toEqual([source, target].map(objectId => ({ objectId, candidates: [] })));
});
it('does not trim nonblank names for matching and skips retired objects', () => {
  const doc = setup();
  doc.technical.objects[0].apiObject = ' SyntheticOrder ';
  doc.technical.objects[1].status = 'retired';
  expect(proposeBindings(doc, syntheticCatalog())).toEqual([{ objectId: source, candidates: [] }]);
  delete doc.technical.objects[0].apiObject;
  expect(proposeBindings(doc, syntheticCatalog())).toEqual([{ objectId: source, candidates: [] }]);
});
it('validates explicit choices, drops retired objects, copies and freezes bindings with a stable digest', () => {
  const doc = setup();
  doc.technical.objects[1].status = 'retired';
  const input = { [target]: { systemKey: 'obsolete', objectKey: 'gone' }, [source]: { ...ref } };
  const result = validateBindings(doc, syntheticCatalog(), input);
  expect(result).toMatchObject({ ok: true, bindings: { [source]: ref }, digest: expect.stringMatching(/^[a-f0-9]{64}$/) });
  if (!result.ok) throw new Error('binding refused');
  input[source].objectKey = 'changed';
  expect(result.bindings[source]).toEqual(ref);
  expect(Object.isFrozen(result.bindings[source])).toBe(true);
  expect(Object.isFrozen(result.bindings)).toBe(true);
  expect(validateBindings(doc, syntheticCatalog(), { [source]: { objectKey: ref.objectKey, systemKey: ref.systemKey } })).toEqual(result);
  expect(validateBindings(doc, syntheticCatalog(), {})).not.toEqual(result);
});
it('digests binding content independent of key order and permits explicit choices without API-name guessing', () => {
  const doc = setup();
  doc.technical.objects[0].apiObject = 'Different API';
  const raw = syntheticCatalog();
  const first = validateBindings(doc, raw, { [source]: ref, [target]: ref });
  expect(first.ok).toBe(true);
  expect(validateBindings(doc, raw, { [target]: ref, [source]: ref })).toEqual(first);
  raw.systems[0].systemKey = ''; raw.systems[0].objects[0].objectKey = '';
  expect(validateBindings(doc, raw, { [source]: { systemKey: '', objectKey: '' } }).ok).toBe(true);
});
it.each([null, [], 'bad', { unknown: ref }, { [source]: null }, { [source]: { ...ref, extra: true } },
  { [source]: { ...ref, objectKey: 'unknown' } }, { [source]: { ...ref, systemKey: 'unknown' } }, { [source]: { systemKey: 1, objectKey: 'x' } }])('rejects malformed or unknown binding refs %j', bindings => {
  expect(validateBindings(setup(), syntheticCatalog(), bindings)).toMatchObject({ ok: false, issues: expect.arrayContaining([expect.any(String)]) });
});
it('catalog view resolves canonical slots exactly and ignores retired bindings', () => {
  const doc = setup(); const parsed = catalog(['a.b', 'Order_ID']);
  const view = createCatalogView(doc, parsed.catalog, parsed.digest, { [source]: ref });
  expect(view.catalogDigest).toBe(parsed.digest);
  expect(view.bindingsDigest).toMatch(/^[a-f0-9]{64}$/);
  expect(view.objectFor(source)).toBe(parsed.catalog.systems[0].objects[0]);
  expect(view.objectFor(target)).toBeUndefined();
  expect(view.fieldOf(source, "a['b']")?.path).toBe('a.b');
  expect(view.fieldOf(source, 'orderid')).toBeUndefined();
  expect(view.fieldOf(source, '__proto__')).toBeUndefined();
  doc.technical.objects[0].status = 'retired';
  const retired = createCatalogView(doc, parsed.catalog, parsed.digest, { [source]: ref });
  expect(retired.objectFor(source)).toBeUndefined();
  expect(() => createCatalogView(setup(), parsed.catalog, parsed.digest, { [source]: { ...ref, objectKey: 'missing' } })).toThrow();
});
it('fieldHints normalizes case, underscore, hyphen and spaces only among unmapped fields', () => {
  const doc = setup(); const raw = syntheticCatalog();
  const original = raw.systems[0].objects[0];
  original.fields = ['a.b', 'Order_ID', 'one-two', 'one two', 'one\ttwo', 'nested.name', 'punct!'].map(path => ({ ...original.fields[0], path }));
  raw.systems[0].objects.push({ ...original, objectKey: 'target', fields: ['a.b', 'orderid', 'ONETWO', 'nestedname', 'punct'].map(path => ({ ...original.fields[0], path })) });
  const parsed = parseCatalog(raw); if (!parsed.ok) throw new Error('fixture refused');
  doc.technical.mappings[0].fieldMappings.push({ sourceField: 'a[b]', targetField: "a['b']", transformationType: 'direct', isRequired: false });
  const before = structuredClone(doc);
  const view = createCatalogView(doc, parsed.catalog, parsed.digest, { [source]: ref, [target]: { ...ref, objectKey: 'target' } });
  expect(fieldHints(doc, mappingId, view)).toEqual({
    catalogDigest: view.catalogDigest,
    bindingsDigest: view.bindingsDigest,
    unmappedSource: ['Order_ID', 'one-two', 'one two', 'one\ttwo', 'nested.name', 'punct!'],
    unmappedTarget: ['orderid', 'ONETWO', 'nestedname', 'punct'],
    nameCandidates: [{ source: 'Order_ID', target: 'orderid' }, { source: 'one-two', target: 'ONETWO' }, { source: 'one two', target: 'ONETWO' }],
  });
  expect(doc).toEqual(before);
});
it('fieldHints preserves every collision pair in source and target order', () => {
  const doc = setup(); const raw = syntheticCatalog(); const original = raw.systems[0].objects[0];
  original.fields = ['a-b', 'A_B'].map(path => ({ ...original.fields[0], path }));
  raw.systems[0].objects.push({ ...original, objectKey: 'target', fields: ['AB', 'a b'].map(path => ({ ...original.fields[0], path })) });
  const parsed = parseCatalog(raw); if (!parsed.ok) throw new Error('fixture refused');
  const view = createCatalogView(doc, parsed.catalog, parsed.digest, { [source]: ref, [target]: { ...ref, objectKey: 'target' } });
  expect(fieldHints(doc, mappingId, view).nameCandidates).toEqual([
    { source: 'a-b', target: 'AB' }, { source: 'a-b', target: 'a b' },
    { source: 'A_B', target: 'AB' }, { source: 'A_B', target: 'a b' },
  ]);
});
it('fieldHints treats every canonical concatenation input as mapped', () => {
  const doc = setup(); const raw = syntheticCatalog(); const original = raw.systems[0].objects[0];
  original.fields = ['first', 'name.last', 'declared', 'unused'].map(path => ({ ...original.fields[0], path }));
  raw.systems[0].objects.push({ ...original, objectKey: 'target', fields: [{ ...original.fields[0], path: 'name' }] });
  const parsed = parseCatalog(raw); if (!parsed.ok) throw new Error('fixture refused');
  doc.technical.mappings[0].fieldMappings.push({ sourceField: 'declared', targetField: 'name', transformationType: 'concatenation', transformationConfig: { type: 'concatenation', fields: ['first', "name['last']"] }, isRequired: false });
  const view = createCatalogView(doc, parsed.catalog, parsed.digest, { [source]: ref, [target]: { ...ref, objectKey: 'target' } });
  expect(fieldHints(doc, mappingId, view).unmappedSource).toEqual(['unused']);
});
it('fieldHints excludes calculation dependencies from unmapped fields and candidates', () => {
  const doc = setup(); const raw = syntheticCatalog(); const original = raw.systems[0].objects[0];
  original.fields = ['subtotal', 'shipping', 'unused'].map(path => ({ ...original.fields[0], path }));
  raw.systems[0].objects.push({ ...original, objectKey: 'target', fields: [{ ...original.fields[0], path: 'shipping' }] });
  const parsed = parseCatalog(raw); if (!parsed.ok) throw new Error('fixture refused');
  doc.technical.mappings[0].fieldMappings.push({ sourceField: 'subtotal', targetField: 'total', transformationType: 'calculation', transformationConfig: { type: 'calculation', expression: 'VALUE + shipping' }, isRequired: false });
  const view = createCatalogView(doc, parsed.catalog, parsed.digest, { [source]: ref, [target]: { ...ref, objectKey: 'target' } });
  expect(fieldHints(doc, mappingId, view)).toEqual({ catalogDigest: view.catalogDigest, bindingsDigest: view.bindingsDigest, unmappedSource: ['unused'], unmappedTarget: ['shipping'], nameCandidates: [] });
});
it('fieldHints does not treat calculation string literals or function names as inputs', () => {
  const doc = setup(); const raw = syntheticCatalog(); const original = raw.systems[0].objects[0];
  original.fields = ['amount', 'shipping', 'abs'].map(path => ({ ...original.fields[0], path }));
  raw.systems[0].objects.push({ ...original, objectKey: 'target', fields: [{ ...original.fields[0], path: 'total' }] });
  const parsed = parseCatalog(raw); if (!parsed.ok) throw new Error('fixture refused');
  doc.technical.mappings[0].fieldMappings.push({ sourceField: 'amount', targetField: 'total', transformationType: 'calculation', transformationConfig: { type: 'calculation', expression: 'abs(VALUE) + "shipping"' }, isRequired: false });
  const view = createCatalogView(doc, parsed.catalog, parsed.digest, { [source]: ref, [target]: { ...ref, objectKey: 'target' } });
  expect(fieldHints(doc, mappingId, view).unmappedSource).toEqual(['shipping', 'abs']);
});
it('fieldHints follows the kernel parseInt shortcut for numeric field names', () => {
  const doc = setup(); const raw = syntheticCatalog(); const original = raw.systems[0].objects[0];
  original.fields = ['amount', '123'].map(path => ({ ...original.fields[0], path }));
  raw.systems[0].objects.push({ ...original, objectKey: 'target', fields: [{ ...original.fields[0], path: '123' }] });
  const parsed = parseCatalog(raw); if (!parsed.ok) throw new Error('fixture refused');
  doc.technical.mappings[0].fieldMappings.push({ sourceField: 'amount', targetField: 'total', transformationType: 'calculation', transformationConfig: { type: 'calculation', expression: 'parseInt(123)' }, isRequired: false });
  const view = createCatalogView(doc, parsed.catalog, parsed.digest, { [source]: ref, [target]: { ...ref, objectKey: 'target' } });
  expect(fieldHints(doc, mappingId, view)).toEqual({ catalogDigest: view.catalogDigest, bindingsDigest: view.bindingsDigest, unmappedSource: [], unmappedTarget: ['123'], nameCandidates: [] });
});
it('fieldHints treats unsupported conversion calls as advisory syntax', () => {
  const doc = setup(); const raw = syntheticCatalog(); const original = raw.systems[0].objects[0];
  original.fields = ['amount', 'qty', 'unused'].map(path => ({ ...original.fields[0], path }));
  raw.systems[0].objects.push({ ...original, objectKey: 'target', fields: [{ ...original.fields[0], path: 'total' }] });
  const parsed = parseCatalog(raw); if (!parsed.ok) throw new Error('fixture refused');
  doc.technical.mappings[0].fieldMappings.push({ sourceField: 'amount', targetField: 'total', transformationType: 'calculation', transformationConfig: { type: 'calculation', expression: 'parseInt(qty) * 2' }, isRequired: false });
  const view = createCatalogView(doc, parsed.catalog, parsed.digest, { [source]: ref, [target]: { ...ref, objectKey: 'target' } });
  expect(fieldHints(doc, mappingId, view).unmappedSource).toEqual(['unused']);
});
it('fieldHints is empty when either object is unbound or mapping is absent/retired', () => {
  const doc = setup(); const parsed = catalog(); const empty = { catalogDigest: parsed.digest, bindingsDigest: '', unmappedSource: [], unmappedTarget: [], nameCandidates: [] };
  for (const bindings of [{}, { [source]: ref }, { [target]: ref }]) {
    const view = createCatalogView(doc, parsed.catalog, parsed.digest, bindings);
    expect(fieldHints(doc, mappingId, view)).toEqual({ ...empty, bindingsDigest: view.bindingsDigest });
  }
  const view = createCatalogView(doc, parsed.catalog, parsed.digest, { [source]: ref, [target]: ref });
  expect(fieldHints(doc, 'absent', view)).toEqual({ ...empty, bindingsDigest: view.bindingsDigest });
  doc.technical.mappings[0].status = 'retired';
  expect(fieldHints(doc, mappingId, view)).toEqual({ ...empty, bindingsDigest: view.bindingsDigest });
});
