import vm from 'node:vm';
import { canonicalize, digestCanonical, CanonicalizationError, CANONICALIZATION_VERSION } from '../../../../src/blueprint/engagement/canonical';
import { checkJsonBounds, MAX_JSON_DEPTH, MAX_STRING_CHARS } from '../../../../src/blueprint/engagement/bounds';
import { checkDocumentBounds } from '../../../../src/blueprint/engagement/documentBounds';
import { syntheticEngagement } from './fixtures';

it('sorts keys by UTF-16 code units, preserves arrays and scalar spelling', () => {
  const value: Record<string, unknown> = { b: [3, 1, { z: null, a: 'x' }], 'ä': true, a: 1.5e10, Z: 'uppercase sorts first', '\u{1F600}': 'astral', '\uFFFF': 'bmp-max' };
  expect(canonicalize(value)).toBe('{"Z":"uppercase sorts first","a":15000000000,"b":[3,1,{"a":"x","z":null}],"ä":true,"\u{1F600}":"astral","\uFFFF":"bmp-max"}'); // UTF-16 code units: the astral key's lead surrogate D83D sorts before FFFF (executing the test corrected the earlier expectation)
  expect(canonicalize(' padded ')).toBe('" padded "');
  expect(canonicalize('e\u0301')).toBe('"e\u0301"'); // no Unicode normalization
  expect(canonicalize({ n: -0 })).toBe('{"n":0}'); // JSON.stringify-compatible
});
it('produces a stable SHA-256 hex digest of the canonical UTF-8 bytes', () => {
  expect(digestCanonical({ a: 1, b: 'two' })).toBe(digestCanonical({ b: 'two', a: 1 }));
  expect(digestCanonical({ a: 1 })).toMatch(/^[a-f0-9]{64}$/);
  expect(CANONICALIZATION_VERSION).toBe(1);
});
it.each([NaN, Infinity, undefined, () => 1, Symbol('s'), 10n, new Date(0), new Map()])('rejects non-JSON value %p', value => {
  expect(() => canonicalize({ value })).toThrow(CanonicalizationError);
});
it('rejects undefined object members and prototype-polluting keys', () => {
  expect(() => canonicalize({ a: undefined })).toThrow(CanonicalizationError);
  expect(() => canonicalize(JSON.parse('{"__proto__":{"x":1}}'))).toThrow(CanonicalizationError);
});
it('rejects sparse arrays instead of hashing them as a different JSON value', () => {
  expect(() => canonicalize(Array(1))).toThrow(CanonicalizationError);
  expect(() => canonicalize({ transformations: [1, , 3] })).toThrow(CanonicalizationError);
});
it('reports depth and string bounds without hashing', () => {
  let deep: unknown = 'leaf'; for (let i = 0; i < MAX_JSON_DEPTH + 1; i++) deep = { child: deep };
  expect(checkJsonBounds(deep)).toEqual([`JSON depth exceeds ${MAX_JSON_DEPTH}`]);
  expect(checkJsonBounds({ text: 'x'.repeat(MAX_STRING_CHARS + 1) })).toEqual([`string at text exceeds ${MAX_STRING_CHARS} characters`]);
  expect(checkJsonBounds({ ok: 'x'.repeat(MAX_STRING_CHARS), list: [{ k: 'v' }] })).toEqual([]);
});
it('stops a branching cycle at the first depth violation with bounded reads', () => {
  let reads = 0; const node: Record<string, unknown> = {};
  for (const key of ['left', 'right']) Object.defineProperty(node, key, { enumerable: true, get: () => { if (++reads > 68) throw new Error('unbounded traversal'); return node; } });
  expect(checkJsonBounds(node)).toEqual([`JSON depth exceeds ${MAX_JSON_DEPTH}`]);
  expect(reads).toBeLessThanOrEqual(66);
});
it('caps total visits in a shared-child DAG even before a depth violation', () => {
  let reads = 0; let child: Record<string, unknown> = { leaf: true };
  for (let i = 0; i < MAX_JSON_DEPTH - 1; i++) {
    const next = child; child = {};
    for (const key of ['left', 'right']) Object.defineProperty(child, key, { enumerable: true, get: () => { if (++reads > 100) throw new Error('unbounded traversal'); return next; } });
  }
  const bounded = checkJsonBounds as (input: unknown, maxValues?: number) => string[];
  expect(bounded(child, 40)).toEqual(['JSON value count exceeds 40']);
  expect(reads).toBeLessThanOrEqual(100);
});
it('rejects an in-memory branching cycle before serializing the engagement', () => {
  let reads = 0; const node: Record<string, unknown> = {};
  for (const key of ['left', 'right']) Object.defineProperty(node, key, { enumerable: true, get: () => { if (++reads > 68) throw new Error('unbounded traversal'); return node; } });
  const doc = syntheticEngagement(); doc.technical.v1.transformations = [node];
  expect(checkDocumentBounds(doc)).toContain(`JSON depth exceeds ${MAX_JSON_DEPTH}`);
  expect(reads).toBeLessThanOrEqual(68);
});
it('treats plain objects from another realm (structuredClone inside a Jest vm context, vm-created literals) as plain, and still rejects class instances', () => {
  const foreign = vm.runInNewContext('({ b: [1, { c: "x" }], a: 1 })') as unknown; // a root Object.prototype that is not this realm's own
  expect(digestCanonical(foreign)).toBe(digestCanonical({ a: 1, b: [1, { c: 'x' }] }));
  expect(digestCanonical(structuredClone({ a: 1, b: [1, { c: 'x' }] }))).toBe(digestCanonical({ a: 1, b: [1, { c: 'x' }] })); // executing the plan tests under Jest showed structuredClone output failing the old same-realm check
  class Row { a = 1 }
  expect(() => digestCanonical({ row: new Row() })).toThrow(CanonicalizationError); expect(() => digestCanonical({ when: new Date(0) })).toThrow(CanonicalizationError); expect(() => digestCanonical({ m: new Map() })).toThrow(CanonicalizationError);
});
