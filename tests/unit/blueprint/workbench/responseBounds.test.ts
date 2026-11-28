import { measureDesignResponse } from '../../../../src/blueprint/workbench/responseBounds';
import { DESIGN_LIMITS } from '../../../../src/blueprint/design/limits';
import { draftGoldenInputs } from '../../../../src/blueprint/design/goldenDrafts';
import { diagnoseMappings } from '../../../../src/blueprint/design/diagnostics';
import { syntheticEngagement } from '../engagement/fixtures';
import { syntheticCatalog } from '../design/fixtures';
import { parseCatalog } from '../../../../src/blueprint/design/catalog';
import { createCatalogView } from '../../../../src/blueprint/design/binding';
import { EngagementDocumentSchema } from '../../../../src/blueprint/engagement/document';
import { validateReferences } from '../../../../src/blueprint/engagement/references';
import { checkDocumentBounds } from '../../../../src/blueprint/engagement/documentBounds';
import { mappingTestReviewStatus } from '../../../../src/blueprint/design/testReview';

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');
const measured = (value: unknown) => expect(measureDesignResponse(value)).toEqual({ ok: true, bytes: bytes(value) });

it('freezes the independent deterministic limits', () => {
  expect(DESIGN_LIMITS.deterministic).toEqual({ maxResponseBytes: 2097152, maxDepth: 32, maxValues: 100000 });
  expect(Object.isFrozen(DESIGN_LIMITS.deterministic)).toBe(true);
});
it('matches compact JSON for all escaping, finite number spellings and sparse/undefined values', () => {
  const text = Array.from({ length: 33 }, (_, i) => String.fromCharCode(i)).join('') + '\u007f"\\\u2028\u2029\ud800x\udfff😀';
  const array = new Array<unknown>(9); array[1] = undefined; array[4] = text; array[7] = -0;
  measured({ text, array, omitted: undefined, zero: -0, tiny: 1e-7, large: 1e21, bool: true, null: null });
  const own = Object.create(null) as Record<string, unknown>;
  Object.defineProperty(own, '__proto__', { value: 'ordinary data', enumerable: true });
  own.toJSON = 'ordinary data'; measured(own);
  measured([null, false, 1, '', {}, []]);
});
it('accepts exactly 2 MiB and refuses the next byte', () => {
  measured('x'.repeat(2097150));
  expect(measureDesignResponse('x'.repeat(2097151))).toEqual({ ok: false, code: 'design_response_limit' });
});
it('counts container depth, allowing a primitive leaf inside depth 32', () => {
  const nested = (n: number): unknown => n ? [nested(n - 1)] : 'leaf';
  measured(nested(32));
  expect(measureDesignResponse(nested(33))).toEqual({ ok: false, code: 'design_response_limit' });
});
it('counts emitted values including holes and nulls, and omits undefined object members', () => {
  const value = new Array(99999); measured(value);
  expect(measureDesignResponse(new Array(100000))).toEqual({ ok: false, code: 'design_response_limit' });
  const object: { values: unknown[]; omitted: undefined } = { values: new Array(99998), omitted: undefined }; measured(object);
});
it('refuses a huge sparse array before serialization, descriptors or iteration', () => {
  const array = new Array(0xffffffff);
  const descriptors = jest.spyOn(Object, 'getOwnPropertyDescriptors');
  const stringify = jest.spyOn(JSON, 'stringify');
  expect(measureDesignResponse(array)).toEqual({ ok: false, code: 'design_response_limit' });
  expect(descriptors).not.toHaveBeenCalled(); expect(stringify).not.toHaveBeenCalled();
});
it.each([NaN, Infinity, -Infinity, 1n, () => 1, Symbol('synthetic'), new Date(0), new Map(), Object.create({}), Object.assign([], { toJSON: (): unknown[] => [] })])('refuses unsupported invariants without lossy conversion: %p', value => {
  expect(measureDesignResponse({ value })).toEqual({ ok: false, code: 'design_result_unavailable' });
});
it('refuses cycles, accessors and proxies without invoking user code', () => {
  const getter = jest.fn(() => 1); const value = Object.defineProperty({}, 'secret', { get: getter, enumerable: true });
  const cycle: unknown[] = []; cycle.push(cycle);
  const trap = jest.fn(() => { throw Error('synthetic trap'); });
  for (const bad of [value, cycle, new Proxy({}, { getPrototypeOf: trap, ownKeys: trap })]) {
    expect(measureDesignResponse(bad)).toEqual({ ok: false, code: 'design_result_unavailable' });
  }
  expect(getter).not.toHaveBeenCalled(); expect(trap).not.toHaveBeenCalled();
});
it('accepts ten C maximal sparse drafts at all three construction budgets', () => {
  const doc = syntheticEngagement(); const mapping = doc.technical.mappings[0]; mapping.goldenCases = [];
  mapping.fieldMappings = Array.from({ length: 5 }, (_, i) => ({ sourceField: `array${i % 4}[${i === 4 ? 1022 : 1023}].${'nested.'.repeat(13)}value`, targetField: `t${i}`, transformationType: 'direct' as const, isRequired: true }));
  const drafts = draftGoldenInputs(mapping, null); expect(drafts.length).toBe(10);
  measured({ ok: true, snapshot: { digest: 'a'.repeat(64), generation: 0 }, catalogGeneration: 0, bindingsGeneration: 0, drafts });
});
it.each([
  ['ASCII full-shape', 's'.repeat(256), 1617310, true],
  ['valid escape-heavy overflow', '\u0001'.repeat(256), 4115870, false],
] as const)('measures actual 2000 diagnostics: %s', (_label,path,expectedBytes,fits) => {
  const doc=syntheticEngagement(),mapping=doc.technical.mappings[0];
  doc.technical.mappings = Array.from({ length: 20 }, (_, i):typeof mapping => ({ ...mapping, id: `map_${i.toString(16).padStart(32, '0')}`, goldenCases:[], fieldMappings: Array.from({ length: 20 }, () => ({ sourceField:path, targetField:path, transformationType:'direct' as const, isRequired:true })) }));
  const link=doc.links.find(link=>link.kind==='tested_by');if(!link)throw Error('missing synthetic link');link.to.id=doc.technical.mappings[0].id;
  expect(EngagementDocumentSchema.safeParse(doc).success).toBe(true);expect(validateReferences(doc)).toEqual([]);expect(checkDocumentBounds(doc)).toEqual([]);
  const catalog=parseCatalog(syntheticCatalog()); if(!catalog.ok)throw Error('invalid synthetic catalog');
  const view=createCatalogView(doc,catalog.catalog,catalog.digest,{obj_00000001:{systemKey:'synthetic-source',objectKey:'synthetic-order'},obj_00000002:{systemKey:'synthetic-source',objectKey:'synthetic-order'}});
  const diagnostics = diagnoseMappings(doc, view, mappingTestReviewStatus);
  expect(diagnostics.diagnostics).toHaveLength(2000);
  const body={ ok: true, snapshot: { digest: 'a'.repeat(64), generation: 0 }, catalogGeneration: 0, bindingsGeneration: 0, ...diagnostics };
  expect(bytes(body)).toBe(expectedBytes);
  expect(measureDesignResponse(body)).toEqual(fits?{ok:true,bytes:expectedBytes}:{ok:false,code:'design_response_limit'});
});
