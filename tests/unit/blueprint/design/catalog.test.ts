import { has } from 'lodash';
import { digestCanonical } from '../../../../src/blueprint/engagement/canonical';
import { FieldMappingSchema, FieldPathSchema } from '../../../../src/domain/mapping/MappingContract';
import { CatalogSchema, fieldPathSlot, parseCatalog, parseCatalogText } from '../../../../src/blueprint/design/catalog';
import { DESIGN_LIMITS } from '../../../../src/blueprint/design/limits';
import { catalogWith, syntheticCatalog } from './fixtures';
import { installNetworkGuard } from './networkGuard';

let restoreNetwork: () => void;
beforeEach(() => { restoreNetwork = installNetworkGuard(); });
afterEach(() => restoreNetwork());

const invalidPaths = ['', '[]', 'a.', '.a', 'a..b', '__proto__', 'a.constructor', 'prototype',
  "record['']", 'a[]', 'a[__proto__]', "a['prototype']", 'a[constructor]'];

function withPaths(paths: string[]) {
  const catalog = syntheticCatalog();
  const object = catalog.systems[0].objects[0];
  object.fields = paths.map(path => ({ ...object.fields[0], path }));
  return catalog;
}

describe('schema catalog parser', () => {
  it('accepts the synthetic catalog and returns a stable digest of a deeply frozen copy', () => {
    const input = syntheticCatalog();
    const result = parseCatalog(input);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('synthetic catalog rejected');
    expect(result.catalog).toEqual(input);
    expect(result.digest).toBe(digestCanonical(input));
    expect(result.digest).toMatch(/^[a-f0-9]{64}$/);
    expect(result.catalog).not.toBe(input);
    expect(Object.isFrozen(result.catalog)).toBe(true);
    expect(Object.isFrozen(result.catalog.systems[0].objects[0].fields[0])).toBe(true);
    expect(Object.isFrozen(result.catalog.systems[0].objects[0].fields)).toBe(true);
    input.systems[0].objects[0].fields[0].path = 'changed';
    expect(result.catalog.systems[0].objects[0].fields[0].path).toBe('orderId');
    expect(parseCatalogText(JSON.stringify(syntheticCatalog()))).toEqual(result);
  });

  it.each(['catalog', 'system', 'object', 'field'])('rejects unknown keys at the %s level', level => {
    const catalog = syntheticCatalog();
    const system = catalog.systems[0];
    const object = system.objects[0];
    const value = { catalog, system, object, field: object.fields[0] }[level];
    Object.assign(value, { unexpected: 'synthetic' });
    expect(parseCatalog(catalog).ok).toBe(false);
    expect(CatalogSchema.safeParse(catalog).success).toBe(false);
  });

  it.each([{ format: 'other' }, { catalogSchemaVersion: 2 }, { origin: 'remote' },
    { catalogSchemaVersion: '1' }, { label: 12 }])('rejects wrong literals and primitive types: %j', patch => {
    expect(parseCatalog({ ...syntheticCatalog(), ...patch }).ok).toBe(false);
  });

  it('preserves optional metadata and null means unknown rather than false', () => {
    const catalog = catalogWith({ declaredVersion: 'synthetic-v1', origin: 'operator_supplied' });
    const field = catalog.systems[0].objects[0].fields[0];
    Object.assign(field, { required: null, readOnly: null, maxLength: null, enumValues: null,
      referenceObject: null, description: null });
    const result = parseCatalog(catalog);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('null rejected');
    expect(result.catalog).toEqual(catalog);
    delete catalog.systems[0].vendor;
    expect(parseCatalog(catalog).ok).toBe(true);
  });

  it('normalizes explicitly undefined optional metadata to absent JSON properties', () => {
    const catalog = catalogWith({ declaredVersion: undefined });
    catalog.systems[0].vendor = undefined;
    const absent = syntheticCatalog();
    delete absent.systems[0].vendor;
    expect(parseCatalog(catalog)).toEqual(parseCatalog(absent));
  });

  it('accepts empty non-path catalog metadata strings under the literal string shapes', () => {
    const catalog = catalogWith({ catalogId: '', label: '', declaredVersion: '' });
    Object.assign(catalog.systems[0], { systemKey: '', label: '', vendor: '' });
    Object.assign(catalog.systems[0].objects[0], { objectKey: '', apiObject: '' });
    const result = parseCatalog(catalog);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('empty string metadata rejected');
    expect(result.catalog).toEqual(catalog);
  });

  it.each(['systemKey', 'objectKey'])('still rejects duplicate empty %s values within one parent', key => {
    const catalog = syntheticCatalog();
    if (key === 'systemKey') {
      catalog.systems[0].systemKey = '';
      expect(parseCatalog(catalog).ok).toBe(true);
      catalog.systems.push(structuredClone(catalog.systems[0]));
    } else {
      catalog.systems[0].objects[0].objectKey = '';
      expect(parseCatalog(catalog).ok).toBe(true);
      catalog.systems[0].objects.push(structuredClone(catalog.systems[0].objects[0]));
    }
    expect(parseCatalog(catalog).ok).toBe(false);
  });

  it.each([null, undefined, [], 1, true, 'synthetic'])('rejects a non-catalog input %j', input => {
    expect(parseCatalog(input).ok).toBe(false);
  });

  it.each(['required', 'key', 'readOnly', 'maxLength', 'enumValues', 'referenceObject', 'description'])('requires the %s field metadata property', key => {
    const catalog = syntheticCatalog();
    Reflect.deleteProperty(catalog.systems[0].objects[0].fields[0], key);
    expect(parseCatalog(catalog).ok).toBe(false);
  });

  it.each(invalidPaths)('rejects invalid field path %j through the shared canonical rule', path => {
    expect(FieldPathSchema.safeParse(path).success).toBe(false);
    expect(parseCatalog(withPaths([path])).ok).toBe(false);
    expect(FieldMappingSchema.safeParse({ sourceField: path, targetField: 'valid',
      transformationType: 'direct', isRequired: false }).success).toBe(false);
  });

  it.each(['items[0].name', "record['field']", 'a[b]', 'a.b'])('preserves valid bracket or dot path %s', path => {
    expect(FieldPathSchema.safeParse(path).success).toBe(true);
    expect(FieldMappingSchema.safeParse({ sourceField: path, targetField: path,
      transformationType: 'direct', isRequired: false }).success).toBe(true);
    const result = parseCatalog(withPaths([path]));
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('canonical path rejected');
    expect(result.catalog.systems[0].objects[0].fields[0].path).toBe(path);
  });

  it('identifies canonical slots without changing path display or golden-input presence', () => {
    expect(fieldPathSlot('a.b')).toBe('["a","b"]');
    expect(fieldPathSlot('a[b]')).toBe('["a","b"]');
    expect(fieldPathSlot("a['b']")).toBe('["a","b"]');
    expect(fieldPathSlot('items[0].name')).toBe('["items","0","name"]');
    expect(fieldPathSlot('A.b')).not.toBe(fieldPathSlot('a.b'));
    const input = { fields: { items: [{ name: 'synthetic' }], record: { field: null } } };
    expect(has(input.fields, 'items[0].name')).toBe(true);
    expect(has(input.fields, "record['field']")).toBe(true);
    expect(has(input.fields, 'record.missing')).toBe(false);
  });

  it.each([['a.b', 'a.b'], ['a.b', 'a[b]'], ['a.b', "a['b']"]])('rejects duplicate catalog path slots %j and %j', (first, second) => {
    expect(parseCatalog(withPaths([first, second])).ok).toBe(false);
  });

  it('rejects duplicate keys within their parent but permits reuse in distinct parents', () => {
    const catalog = syntheticCatalog();
    const system = catalog.systems[0];
    system.objects.push(structuredClone(system.objects[0]));
    expect(parseCatalog(catalog).ok).toBe(false);
    system.objects[1].objectKey = 'second-object';
    expect(parseCatalog(catalog).ok).toBe(true);
    catalog.systems.push(structuredClone(system));
    expect(parseCatalog(catalog).ok).toBe(false);
    catalog.systems[1].systemKey = 'second-system';
    expect(parseCatalog(catalog).ok).toBe(true);
  });

  it('rejects 1001 fields with one issue before parsing any elements', () => {
    const catalog = syntheticCatalog();
    let reads = 0;
    const hostile = Object.defineProperty({}, 'path', { get() { reads++; throw new Error('element parsed'); } });
    Object.assign(catalog.systems[0].objects[0], { fields: Array(1001).fill(hostile) });
    const result = parseCatalog(catalog);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('oversized fields accepted');
    expect(result.issues).toHaveLength(1);
    expect(reads).toBe(0);
  });

  it('accepts 20000 total fields and rejects 20001 before parsing fields', () => {
    const catalog = syntheticCatalog();
    const template = catalog.systems[0].objects[0];
    catalog.systems[0].objects = Array.from({ length: 20 }, (_, index) => ({ ...template,
      objectKey: `object-${index}`, fields: Array.from({ length: 1000 }, (_, i) => ({ ...template.fields[0], path: `field${i}` })) }));
    expect(parseCatalog(catalog).ok).toBe(true);
    let reads = 0;
    Object.defineProperty(catalog.systems[0].objects[0].fields[0], 'path', {
      get() { reads++; throw new Error('element parsed before total bound'); },
    });
    catalog.systems[0].objects.push({ ...template, objectKey: 'one-too-many' });
    const result = parseCatalog(catalog);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('total fields accepted');
    expect(result.issues).toHaveLength(1);
    expect(reads).toBe(0);
  });

  it('enforces 20 systems and 200 objects total', () => {
    const catalog = syntheticCatalog();
    const template = catalog.systems[0];
    catalog.systems = Array.from({ length: 20 }, (_, i) => ({ ...template, systemKey: `system-${i}`,
      objects: Array.from({ length: 10 }, (_, j) => ({ ...template.objects[0], objectKey: `object-${j}` })) }));
    expect(parseCatalog(catalog).ok).toBe(true);
    catalog.systems[0].objects.push({ ...template.objects[0], objectKey: 'extra-object' });
    expect(parseCatalog(catalog).ok).toBe(false);
    catalog.systems.push({ ...template, systemKey: 'extra-system' });
    expect(parseCatalog(catalog).ok).toBe(false);
  });

  it('rejects depth 17 and UTF-8 text above 2 MiB before JSON.parse', () => {
    const parse = jest.spyOn(JSON, 'parse');
    try {
      const deep = '['.repeat(17) + '0' + ']'.repeat(17);
      expect(parseCatalogText(deep).ok).toBe(false);
      expect(parse).not.toHaveBeenCalled();
      expect(parseCatalogText('é'.repeat(1024 * 1024) + ' ').ok).toBe(false);
      expect(parse).not.toHaveBeenCalled();
      expect(parseCatalogText('['.repeat(16) + '0' + ']'.repeat(16)).ok).toBe(false);
      expect(parse).toHaveBeenCalledTimes(1);
    } finally { parse.mockRestore(); }
  });

  it('accepts exactly 2 MiB and ignores braces, brackets and escaped quotes in strings during depth checks', () => {
    const catalog = syntheticCatalog();
    catalog.systems[0].objects[0].fields[0].description = '[{\\"'.repeat(100);
    const text = JSON.stringify(catalog);
    expect(parseCatalogText(text.padEnd(2 * 1024 * 1024, ' ')).ok).toBe(true);
    expect(parseCatalogText(text + ']'.repeat(17)).ok).toBe(false);
    expect(parseCatalogText('{ broken').ok).toBe(false);
  });

  it('refuses an overlong field path before canonical path parsing', () => {
    const catalog = syntheticCatalog();
    catalog.systems[0].objects[0].fields[0].path = 'x'.repeat(257);
    const parser = jest.spyOn(require('lodash'), 'toPath');
    try {
      expect(parseCatalog(catalog).ok).toBe(false);
      expect(parser).not.toHaveBeenCalled();
    } finally { parser.mockRestore(); }
  });

  it.each([
    ['path', 'p'.repeat(256), 'p'.repeat(257)], ['description', 'd'.repeat(1000), 'd'.repeat(1001)],
    ['enumValues', Array(500).fill('synthetic'), Array(501).fill('synthetic')],
    ['enumValues', ['v'.repeat(256)], ['v'.repeat(257)]], ['maxLength', 0, -1],
    ['maxLength', 42, 1.5], ['type', 'unknown', 'unsupported'],
  ])('enforces field %s bounds', (key, allowed, rejected) => {
    const catalog = syntheticCatalog();
    Object.assign(catalog.systems[0].objects[0].fields[0], { [key]: allowed });
    expect(parseCatalog(catalog).ok).toBe(true);
    Object.assign(catalog.systems[0].objects[0].fields[0], { [key]: rejected });
    expect(parseCatalog(catalog).ok).toBe(false);
  });

  it('enforces catalog and system label character bounds', () => {
    const catalog = catalogWith({ label: 'l'.repeat(200) });
    catalog.systems[0].label = 's'.repeat(200);
    expect(parseCatalog(catalog).ok).toBe(true);
    catalog.label += 'x';
    expect(parseCatalog(catalog).ok).toBe(false);
    catalog.label = 'valid'; catalog.systems[0].label += 'x';
    expect(parseCatalog(catalog).ok).toBe(false);
  });

  it('digest ignores key order but preserves array order and metadata', () => {
    const catalog = syntheticCatalog();
    const reordered = JSON.parse(JSON.stringify(catalog), (_key, value: unknown) =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).reverse()) : value);
    expect(parseCatalog(reordered)).toEqual(parseCatalog(catalog));
    const changed = catalogWith({ label: 'Different synthetic label' });
    const a = parseCatalog(catalog); const b = parseCatalog(changed);
    if (!a.ok || !b.ok) throw new Error('synthetic catalog rejected');
    expect(a.digest).not.toBe(b.digest);
    const ordered = withPaths(['first', 'second']);
    const forward = parseCatalog(ordered);
    ordered.systems[0].objects[0].fields.reverse();
    const backward = parseCatalog(ordered);
    if (!forward.ok || !backward.ok) throw new Error('synthetic paths rejected');
    expect(forward.digest).not.toBe(backward.digest);
  });

  it('bounds returned issues and reports the omitted count', () => {
    const result = parseCatalog(withPaths(Array(1000).fill('a..b')));
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('invalid paths accepted');
    expect(result.issues.length).toBeGreaterThan(0);
    expect(result.issues.length).toBeLessThanOrEqual(100);
    expect(result.issuesOmitted).toBe(1000 - result.issues.length);
  });

  it('exposes deeply frozen policy limits for all later design tasks', () => {
    expect(Object.isFrozen(DESIGN_LIMITS)).toBe(true);
    expect(Object.values(DESIGN_LIMITS).filter(value => value && typeof value === 'object')
      .every(value => Object.isFrozen(value))).toBe(true);
  });
});

// The raw preflight and Zod each read unknown-input accessors. Recheck fresh output totals.
it.each(['objects', 'fields'])('rejects changing-getter aggregate %s overflow after parsing', kind => {
  const input = syntheticCatalog();
  const template = input.systems[0].objects[0];
  if (kind === 'objects') {
    input.systems = Array.from({ length: 2 }, (_, s) => {
      let reads = 0;
      const large = Array.from({ length: 101 }, (_, o) => ({ ...template, objectKey: `o${o}`, fields: [] }));
      return { systemKey: `s${s}`, label: 'Synthetic', get objects() { return ++reads <= 3 ? [] : large; } };
    });
  } else {
    input.systems[0].objects = Array.from({ length: 21 }, (_, o) => {
      let reads = 0;
      const large = Array.from({ length: 1000 }, (_, f) => ({ ...template.fields[0], path: `f${f}` }));
      return { objectKey: `o${o}`, apiObject: 'Synthetic', get fields() { return ++reads <= 3 ? [] : large; } };
    });
  }
  const result = parseCatalog(input);
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.issues).toContainEqual({ path: 'systems', code: `${kind}_limit` });
});

it.each([1, 2])('rejects 201 objects across %i systems before object getters run', systems => {
  const input = syntheticCatalog();
  let reads = 0;
  input.systems = Array.from({ length: systems }, (_, s) => ({ systemKey: `s${s}`, label: 'Synthetic',
    objects: Array.from({ length: systems === 1 ? 201 : s === 0 ? 101 : 100 }, () => ({
      get objectKey(): string { reads++; throw new Error('object parsed before aggregate count'); },
      apiObject: 'Synthetic', fields: [],
    })),
  }));
  const result = parseCatalog(input);
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.issues).toEqual([{ path: 'systems', code: 'objects_limit' }]);
  expect(reads).toBe(0);
});

it.each([
  ['objects', false], ['systems', false], ['objects', true], ['systems', true],
] as const)('rejects %s growth during element parsing without traversing raw elements (poisoned=%s)', (kind, poisoned) => {
  const values: unknown[] = [null];
  let elementReads = 0;
  let poisonReads = 0;
  const poison = Object.defineProperty({}, kind === 'objects' ? 'fields' : 'objects', {
    get() { poisonReads++; throw new Error('unchecked raw element traversal'); },
  });
  const raw = poisoned ? poison : null;
  Object.defineProperty(values, 0, { get() {
    if (++elementReads === 2) {
      for (let i = 0; i < (kind === 'objects' ? 200 : 20); i++) values.push(raw);
    }
    // Preflight sees null. Zod's element loop triggers finite growth only after
    // its initial length check, leaving raw elements when its size check fails.
    return elementReads === 1 ? null : raw;
  } });
  const input = { ...syntheticCatalog(), systems: kind === 'systems' ? values : [
    { systemKey: 'synthetic', label: 'Synthetic', objects: values },
  ] };
  let result: ReturnType<typeof parseCatalog> | undefined;
  expect(() => { result = parseCatalog(input); }).not.toThrow();
  expect(elementReads).toBe(2);
  expect(values).toHaveLength(kind === 'objects' ? 201 : 21);
  expect(result?.ok).toBe(false);
  if (!result || result.ok) throw new Error('growing array was not refused');
  expect(result.issues).toEqual([{ path: kind === 'objects' ? 'systems.0.objects' : 'systems', code: 'too_big' }]);
  expect(poisonReads).toBe(0);
});
