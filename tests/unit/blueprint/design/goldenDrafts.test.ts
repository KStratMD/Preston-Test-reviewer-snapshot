import { get, has } from 'lodash';
import type { MappingRecord } from '../../../../src/blueprint/engagement/document';
import type { CatalogField, CatalogObject } from '../../../../src/blueprint/design/catalog';
import { draftGoldenInputs, PLACEHOLDER_BY_TYPE } from '../../../../src/blueprint/design/goldenDrafts';
import { DESIGN_LIMITS } from '../../../../src/blueprint/design/limits';
import { FieldPathSchema, FieldMappingSchema } from '../../../../src/domain/mapping/MappingContract';
import { syntheticEngagement } from '../engagement/fixtures';
import { installNetworkGuard } from './networkGuard';

const mapping = (): MappingRecord => ({ ...syntheticEngagement().technical.mappings[0], goldenCases: [] });
const row = (sourceField: string, isRequired = true): MappingRecord['fieldMappings'][number] => ({ sourceField, targetField: sourceField, transformationType: 'direct', isRequired });
function catalog(fields: Partial<CatalogField>[]): CatalogObject {
  return { objectKey: 'synthetic', apiObject: 'Synthetic', fields: fields.map((field, i): CatalogField => ({ path: `f${i}`, type: 'string', required: null, key: false, readOnly: null, maxLength: null, enumValues: null, referenceObject: null, description: null, ...field })) };
}
let restore: () => void;
beforeEach(() => { restore = installNetworkGuard(); });
afterEach(() => restore());
it('PLACEHOLDER_BY_TYPE equals the spec table', () => {
  expect(PLACEHOLDER_BY_TYPE).toEqual({ string: 'sample-text', integer: 1, decimal: '1.00', boolean: true, date: '2026-01-01', datetime: '2026-01-01T00:00:00Z', enum: 'sample-enum', reference: 'sample-ref', object: {}, array: [], unknown: 'sample-text' });
});
it('never includes an expected key or copies any captured golden input or output', () => {
  const m = mapping(); m.goldenCases = [{ name: 'Synthetic saved case', input: { fields: { name: 'SAVED-INPUT-SENTINEL' }, metadata: { saved: 'SAVED-META-SENTINEL' } }, expected: { fields: { output: 'SAVED-EXPECTED-SENTINEL' } } }];
  const drafts = draftGoldenInputs(m, null);
  for (const draft of drafts) { expect(draft).not.toHaveProperty('expected'); expect(draft.input).not.toHaveProperty('expected'); expect(draft.input.metadata).toEqual({}); }
  expect(JSON.stringify(drafts)).not.toMatch(/SAVED-(?:INPUT|META|EXPECTED)-SENTINEL/);
});
it.each([[0, 10], [9, 1], [10, 0], [11, 0]])('caps at remaining capacity in spec order with %i existing cases', (existing, count) => {
  const m = mapping(); m.fieldMappings = Array.from({ length: 4 }, (_, i) => ({ ...row(`f${i}`), transformationType: 'lookup', transformationConfig: { type: 'lookup', mappings: { known: 'synthetic' } } }));
  m.goldenCases = Array.from({ length: existing }, (_, i) => ({ name: `Synthetic ${i}`, input: { fields: {}, metadata: {} }, expected: { fields: {} } }));
  const drafts = draftGoldenInputs(m, null);
  expect(drafts).toHaveLength(count);
  expect(drafts.map(d => [d.reason, d.fieldMappingIndex])).toEqual([
    ['all_fields', undefined], ...[0, 1, 2, 3].map(i => ['required_missing', i]), ...[0, 1, 2, 3].map(i => ['lookup_miss', i]), ...[0, 1, 2, 3].map(i => ['empty_string', i]),
  ].slice(0, count));
});
it('one required_missing per required field mapping until capacity', () => {
  const m = mapping(); m.fieldMappings = [row('a'), row('b', false), row('c')];
  const missing = draftGoldenInputs(m, null).filter(d => d.reason === 'required_missing');
  expect(missing.map(d => d.fieldMappingIndex)).toEqual([0, 2]);
  for (const draft of missing) { const key = m.fieldMappings[draft.fieldMappingIndex!].sourceField; expect(has(draft.input.fields, key)).toBe(false); expect(has(draft.input.fields, 'b')).toBe(true); }
});
it.each(['inline', 'named'] as const)('lookup_miss value is outside the table including colliding table keys: %s', form => {
  const m = mapping(), table = { __blueprint_unmatched__: 'A', __blueprint_unmatched__1: 'B', __blueprint_unmatched__2: 'C' };
  m.fieldMappings = [{ ...row('nested.code'), transformationType: 'lookup', transformationConfig: form === 'inline' ? { type: 'lookup', lookupTable: JSON.stringify(table), mappings: { ignored: 'x' }, defaultValue: 'DEFAULT-OUTPUT' } : { type: 'lookup', lookupTable: 'named-table', mappings: table, defaultValue: 'DEFAULT-OUTPUT' } }];
  const miss = draftGoldenInputs(m, null).find(d => d.reason === 'lookup_miss')!;
  const value = get(miss.input.fields, 'nested.code'); expect(value).toBe('__blueprint_unmatched__3'); expect(Object.hasOwn(table, String(value))).toBe(false);
  expect(JSON.stringify(miss)).not.toContain('DEFAULT-OUTPUT');
});
it('works without a catalog using string placeholders and string empty cases', () => {
  const m = mapping(); m.fieldMappings = [row('a'), row('b', false)];
  const drafts = draftGoldenInputs(m, null);
  expect(drafts[0].input.fields).toEqual({ a: 'sample-text', b: 'sample-text' });
  expect(drafts.filter(d => d.reason === 'empty_string').map(d => d.fieldMappingIndex)).toEqual([0]);
});
it('uses every catalog placeholder, first enum value and fallback with independent copies', () => {
  const source = catalog(Object.keys(PLACEHOLDER_BY_TYPE).map(type => ({ path: type, type: type as CatalogField['type'] })));
  const m = mapping(); m.fieldMappings = source.fields.map(field => row(field.path, false));
  const first = draftGoldenInputs(m, source)[0]; expect(first.input.fields).toEqual(PLACEHOLDER_BY_TYPE);
  source.fields.find(field => field.type === 'enum')!.enumValues = ['first-synthetic-enum', 'second'];
  expect(draftGoldenInputs(m, source)[0].input.fields.enum).toBe('first-synthetic-enum');
  (first.input.fields.object as Record<string, unknown>).changed = true; (first.input.fields.array as unknown[]).push('changed');
  const again = draftGoldenInputs(m, source)[0]; expect(again.input.fields.object).toEqual({}); expect(again.input.fields.array).toEqual([]);
  expect(PLACEHOLDER_BY_TYPE.object).toEqual({}); expect(PLACEHOLDER_BY_TYPE.array).toEqual([]);
});
it('only required catalog strings receive empty_string drafts', () => {
  const source = catalog([{ path: 'a', type: 'integer' }, { path: 'b', type: 'string' }, { path: 'c', type: 'string' }]);
  const m = mapping(); m.fieldMappings = [row('a'), row('b'), row('c', false)];
  expect(draftGoldenInputs(m, source).filter(d => d.reason === 'empty_string').map(d => d.fieldMappingIndex)).toEqual([1]);
});
it('is deterministic, source inputs are not mutated and draft inputs are independent', () => {
  const m = mapping(), source = catalog([{ path: 'name' }]); const before = JSON.stringify({ m, source });
  const drafts = draftGoldenInputs(m, source); expect(draftGoldenInputs(m, source)).toEqual(drafts);
  expect(new Set(drafts.map(d => d.draftId)).size).toBe(drafts.length);
  drafts[0].input.fields.name = 'changed'; expect(drafts[1].input.fields).toEqual({}); expect(JSON.stringify({ m, source })).toBe(before);
});
it('nested path draft is present under kernel has/get semantics using canonical aliases', () => {
  const m = mapping(); m.fieldMappings = [row('order.lines[0].code'), row('customer["id"]')];
  const source = catalog([{ path: 'order["lines"][0]["code"]', type: 'integer' }, { path: 'customer.id', type: 'reference' }]);
  const drafts = draftGoldenInputs(m, source);
  expect(has(drafts[0].input.fields, 'order.lines[0].code')).toBe(true); expect(get(drafts[0].input.fields, 'order.lines[0].code')).toBe(1);
  expect(get(drafts[0].input.fields, 'customer.id')).toBe('sample-ref'); expect(Object.hasOwn(drafts[0].input.fields, 'customer["id"]')).toBe(false);
  expect(has(drafts[1].input.fields, 'order.lines[0].code')).toBe(false); expect(get(drafts[1].input.fields, 'customer.id')).toBe('sample-ref');
});
it.each(['__proto__.polluted', 'a.constructor.prototype.polluted', 'prototype.x', 'a..b', ''])('refuses unsafe path before writing: %s', path => {
  const m = mapping(); m.fieldMappings = [row(path)];
  expect(() => draftGoldenInputs(m, null)).toThrow(); expect(Object.hasOwn(Object.prototype, 'polluted')).toBe(false);
});
it('creates own nested containers instead of mutating inherited functions', () => {
  const key = 'p4SyntheticDraftProbe', inherited = [Object.prototype.toString, Object.prototype.valueOf];
  const descriptors = inherited.map(value => Object.getOwnPropertyDescriptor(value, key));
  try {
    const m = mapping(); m.fieldMappings = [row('container', false), row(`container.toString.${key}`, false), row(`valueOf.${key}`, false)];
    const source = catalog([{ path: 'container', type: 'object' }]);
    const draft = draftGoldenInputs(m, source)[0];
    expect(get(draft.input.fields, `container.toString.${key}`)).toBe('sample-text');
    expect(get(draft.input.fields, `valueOf.${key}`)).toBe('sample-text');
    for (let i = 0; i < inherited.length; i++) expect(Object.getOwnPropertyDescriptor(inherited[i], key)).toEqual(descriptors[i]);
  } finally {
    inherited.forEach((value, i) => { const descriptor = descriptors[i]; if (descriptor) Object.defineProperty(value, key, descriptor); else Reflect.deleteProperty(value, key); });
  }
});
it('creates own nested containers instead of reusing an inherited object', () => {
  const key = 'p4SyntheticDraftContainer', descriptor = Object.getOwnPropertyDescriptor(Object.prototype, key), inherited = {};
  try {
    Object.defineProperty(Object.prototype, key, { configurable: true, value: inherited });
    const m = mapping(); m.fieldMappings = [row(`${key}.leaf`, false)];
    const draft = draftGoldenInputs(m, null)[0];
    expect(has(draft.input.fields, `${key}.leaf`)).toBe(true); expect(get(draft.input.fields, `${key}.leaf`)).toBe('sample-text');
    expect(inherited).toEqual({});
  } finally { if (descriptor) Object.defineProperty(Object.prototype, key, descriptor); else Reflect.deleteProperty(Object.prototype, key); }
});
it('declares a draft-only maximum array index of 1023', () => {
  expect(DESIGN_LIMITS.drafts).toMatchObject({ maxArrayIndex: 1023 });
});
it.each([
  ['source', 1024], ['source', 4294967294], ['source', 4294967295], ['source', 9007199254740991],
  ['concatenation', 1024], ['concatenation', 4294967294],
  ['array_placeholder', 1024], ['array_placeholder', 4294967294],
] as const)('visibly refuses a canonical oversized %s array index %i before producing drafts', (kind, index) => {
  const fieldPath = `items[${index}].code`, m = mapping();
  expect(FieldPathSchema.safeParse(fieldPath).success).toBe(true);
  m.fieldMappings = kind === 'concatenation'
    ? [{ ...row('seed', false), transformationType: 'concatenation', transformationConfig: { type: 'concatenation', fields: [fieldPath] } }]
    : [...(kind === 'array_placeholder' ? [row('items', false)] : []), row(fieldPath, false)];
  for (const fieldMapping of m.fieldMappings) expect(FieldMappingSchema.safeParse(fieldMapping).success).toBe(true);
  const source = kind === 'array_placeholder' ? catalog([{ path: 'items', type: 'array' }]) : null;
  const before = JSON.stringify({ m, source }); // Only bounded path strings, never the generated sparse result.
  expect(() => draftGoldenInputs(m, source)).toThrow(expect.objectContaining({
    name: 'GoldenDraftLimitError', code: 'draft_array_index_limit',
    message: 'draft_array_index_limit: maximum array index is 1023',
  }));
  expect(JSON.stringify({ m, source })).toBe(before);
});
it.each([0, 1023])('serializes ordinary nested numeric inputs at allowed index %i', index => {
  const m = mapping(), fieldPath = `items[${index}].code`;
  m.fieldMappings = [row(fieldPath, false)];
  const drafts = draftGoldenInputs(m, catalog([{ path: fieldPath, type: 'integer' }]));
  expect(drafts).toHaveLength(1); expect(get(drafts[0].input.fields, fieldPath)).toBe(1);
  const items = drafts[0].input.fields.items; expect(Array.isArray(items)).toBe(true);
  if (!Array.isArray(items)) throw Error('expected bounded numeric array');
  expect(items.length).toBe(index + 1);
  const json = JSON.stringify(drafts); expect(Buffer.byteLength(json)).toBeLessThan(64 * 1024);
  const parsed: { input: { fields: Record<string, unknown> } }[] = JSON.parse(json);
  expect(has(parsed[0].input.fields, fieldPath)).toBe(true); expect(get(parsed[0].input.fields, fieldPath)).toBe(1);
});
it('preserves a top-level numeric object key without treating it as an array index', () => {
  const m = mapping(); m.fieldMappings = [row('4294967294', false)];
  expect(draftGoldenInputs(m, null)[0].input.fields).toEqual({ '4294967294': 'sample-text' });
});
it('declares aggregate array-slot and path-depth budgets for drafts', () => {
  expect(DESIGN_LIMITS.drafts).toMatchObject({ maxArrayIndex: 1023, maxArraySlots: 4096, maxPathSegments: 16 });
});
it.each(['source', 'concatenation', 'array_placeholder'] as const)('refuses five distinct modest-width array containers from %s before construction', kind => {
  const paths = Array.from({ length: 5 }, (_, i) => `items${i}[1023].code`), m = mapping();
  m.fieldMappings = kind === 'concatenation'
    ? [{ ...row('seed', false), transformationType: 'concatenation', transformationConfig: { type: 'concatenation', fields: paths } }]
    : paths.flatMap((path, i) => [...(kind === 'array_placeholder' ? [row(`items${i}`, false)] : []), row(path, false)]);
  for (const fieldMapping of m.fieldMappings) expect(FieldMappingSchema.safeParse(fieldMapping).success).toBe(true);
  const source = kind === 'array_placeholder' ? catalog(paths.map((_path, i) => ({ path: `items${i}`, type: 'array' }))) : null;
  const before = JSON.stringify({ m, source });
  expect(() => draftGoldenInputs(m, source)).toThrow(expect.objectContaining({
    name: 'GoldenDraftLimitError', code: 'draft_array_size_limit',
    message: 'draft_array_size_limit: maximum aggregate array slots is 4096',
  }));
  expect(JSON.stringify({ m, source })).toBe(before); // Never stringify a refused generated result.
});
it('refuses repeated numeric containers within the allowed path depth when their slots exceed the budget', () => {
  const m = mapping(), path = 'root' + '[1023]'.repeat(5) + '.leaf';
  m.fieldMappings = [row(path, false)];
  expect(FieldMappingSchema.safeParse(m.fieldMappings[0]).success).toBe(true);
  expect(() => draftGoldenInputs(m, null)).toThrow(expect.objectContaining({ code: 'draft_array_size_limit' }));
});
it('counts shared prefixes once and charges only maximum-index deltas at exactly 4096 slots', () => {
  const paths = ['a[0].x', 'a[1023].y', 'a[1023].z', 'a["0"].x', 'b[1023].x', 'c[1023].x', 'd[1023].x'];
  const m = mapping(); m.fieldMappings = paths.map((path, i) => ({ ...row(path, false), targetField: `target${i}` }));
  const drafts = draftGoldenInputs(m, null); expect(drafts).toHaveLength(1);
  for (const path of paths) expect(get(drafts[0].input.fields, path)).toBe('sample-text');
  for (const name of ['a', 'b', 'c', 'd']) {
    const values = drafts[0].input.fields[name]; expect(Array.isArray(values)).toBe(true);
    if (!Array.isArray(values)) throw Error('expected bounded array');
    expect(values.length).toBe(1024);
  }
  const json = JSON.stringify(drafts); expect(Buffer.byteLength(json)).toBeLessThan(64 * 1024);
  const parsed: { input: { fields: Record<string, unknown> } }[] = JSON.parse(json);
  for (const path of paths) expect(has(parsed[0].input.fields, path)).toBe(true);
});
it('refuses one slot beyond the shared-prefix budget instead of truncating paths', () => {
  const paths = ['a[0].x', 'a[1023].y', 'a[1023].z', 'b[1023].x', 'c[1023].x', 'd[1023].x', 'e[0].x'];
  const m = mapping(); m.fieldMappings = paths.map(path => row(path, false));
  expect(() => draftGoldenInputs(m, null)).toThrow(expect.objectContaining({ code: 'draft_array_size_limit' }));
});
it('keeps distinct quoted and nested container prefixes separate in the aggregate budget', () => {
  const paths = ['root["a.b"][1023].x', 'root.a.b[1023].x', 'c[1023].x', 'd[1023].x', 'e[1023].x'];
  const m = mapping(); m.fieldMappings = paths.map(path => row(path, false));
  expect(() => draftGoldenInputs(m, null)).toThrow(expect.objectContaining({ code: 'draft_array_size_limit' }));
});
it('applies the 4096-slot budget per full draft and preserves all ordered subset drafts', () => {
  const m = mapping(); m.fieldMappings = ['a', 'b', 'c', 'd'].map(name => row(`${name}[1023].x`));
  const drafts = draftGoldenInputs(m, null);
  expect(drafts.map(draft => draft.reason)).toEqual(['all_fields', ...Array(4).fill('required_missing'), ...Array(4).fill('empty_string')]);
  const json = JSON.stringify(drafts); expect(Buffer.byteLength(json)).toBeLessThan(256 * 1024);
});
it.each(['object', 'index_zero', 'concatenation', 'depth_before_slots'] as const)('refuses a 17-segment %s path before prefix accounting or construction', kind => {
  const path = kind === 'index_zero' ? 'root' + '[0]'.repeat(16)
    : kind === 'depth_before_slots' ? 'root' + '[1023]'.repeat(16)
    : Array.from({ length: 17 }, (_, i) => `p${i}`).join('.');
  const m = mapping(); m.fieldMappings = kind === 'concatenation'
    ? [{ ...row('seed', false), transformationType: 'concatenation', transformationConfig: { type: 'concatenation', fields: [path] } }]
    : [row(path, false)];
  expect(FieldPathSchema.safeParse(path).success).toBe(true);
  expect(FieldMappingSchema.safeParse(m.fieldMappings[0]).success).toBe(true);
  expect(() => draftGoldenInputs(m, null)).toThrow(expect.objectContaining({
    name: 'GoldenDraftLimitError', code: 'draft_path_depth_limit',
    message: 'draft_path_depth_limit: maximum path segments is 16',
  }));
});
it.each(['object', 'index_zero'] as const)('preserves exactly 16 %s path segments through bounded JSON', kind => {
  const path = kind === 'index_zero' ? 'root' + '[0]'.repeat(15) : Array.from({ length: 16 }, (_, i) => `p${i}`).join('.');
  const m = mapping(); m.fieldMappings = [row(path, false)];
  const drafts = draftGoldenInputs(m, null), json = JSON.stringify(drafts);
  expect(Buffer.byteLength(json)).toBeLessThan(4096);
  const parsed: { input: { fields: Record<string, unknown> } }[] = JSON.parse(json);
  expect(has(parsed[0].input.fields, path)).toBe(true); expect(get(parsed[0].input.fields, path)).toBe('sample-text');
});
it('keeps the existing empty result at capacity zero without inspecting over-budget paths', () => {
  const m = mapping(); m.fieldMappings = [row('root' + '[1023]'.repeat(16), false)];
  m.goldenCases = Array.from({ length: 10 }, (_, i) => ({ name: `Synthetic capacity ${i}`, input: { fields: {}, metadata: {} }, expected: { fields: {} } }));
  expect(draftGoldenInputs(m, null)).toEqual([]);
});
it.each([
  ['intermediate', ['items[0]', 'items.label.code']],
  ['leaf', ['items[0]', 'items.label']],
  ['intermediate through a declared array placeholder', ['items', 'items.label.code']],
  ['leaf through a declared array placeholder', ['items', 'items.label']],
] as const)('visibly refuses a named write into an array container (%s) instead of silently dropping it', (name, paths) => {
  const m = mapping(); m.fieldMappings = paths.map(p => row(p, false));
  const source = name.includes('placeholder') ? catalog([{ path: 'items', type: 'array' }]) : null;
  expect(() => draftGoldenInputs(m, source)).toThrow(expect.objectContaining({ name: 'GoldenDraftLimitError', code: 'draft_array_property_conflict' }));
});
it('still drafts an object path next to an unrelated indexed array path', () => {
  const m = mapping(); m.fieldMappings = [row('items[0]', false), row('other.label', false)];
  const fields = draftGoldenInputs(m, null)[0].input.fields;
  expect(get(fields, 'items[0]')).toBe('sample-text'); expect(get(fields, 'other.label')).toBe('sample-text');
});
