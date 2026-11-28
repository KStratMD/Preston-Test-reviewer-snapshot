import { projectMapping, reconstructFieldMappings } from '../../../../src/blueprint/bridge/projection';
import { FieldMappingSchema } from '../../../../src/domain/mapping/MappingContract';
import { TransformationKernel } from '../../../../src/domain/mapping/TransformationKernel';
import { silentTransformationLogger } from '../../../../src/domain/mapping/TransformationLogger';
import { readyEngagement } from './readyEngagement';
beforeEach(() => { jest.useFakeTimers().setSystemTime(new Date('2026-09-15T12:00:00.000Z')); });
afterEach(() => { jest.useRealTimers(); });
const variants = [
 { isRequired: true, sourceField: 'name', targetField: 'result', transformationType: 'direct' },
 { isRequired: false, sourceField: 'name', targetField: 'result', transformationType: 'direct', defaultValue: 'approved-outer-default' },
 { isRequired: false, sourceField: 'name', targetField: 'result', transformationType: 'direct', transformationConfig: { type: 'direct' }, defaultValue: null as null },
 { isRequired: false, sourceField: 'name', targetField: 'result', transformationType: 'lookup', transformationConfig: { type: 'lookup', lookupTable: ' { "B": false, "A": "approved-literal", "N": null, "Z": 4 } ' } },
 { isRequired: false, sourceField: 'name', targetField: 'result', transformationType: 'lookup', transformationConfig: { type: 'lookup', lookupTable: '{ "A":"approved-literal" }', defaultValue: 'approved-default', required: true } },
 { isRequired: false, sourceField: 'name', targetField: 'result', transformationType: 'lookup', transformationConfig: { type: 'lookup', lookupTable: '{"A":"B"}', required: true } },
 { isRequired: false, sourceField: 'name', targetField: 'result', transformationType: 'concatenation', transformationConfig: { type: 'concatenation', fields: ['a', 'b'], separator: '|' }, defaultValue: 7 },
];
it.each(variants)('preserves exact P2 schema and kernel outputs/errors: %j', async field => {
 const f = readyEngagement(); Object.assign(f.document.technical.mappings[0], { fieldMappings: [field] });
 const p = projectMapping(f.document, f.document.technical.mappings[0].id); expect(p.ok).toBe(true); if (!p.ok) return;
 const original = FieldMappingSchema.parse(field); const reconstructed = FieldMappingSchema.parse(reconstructFieldMappings(p.descriptor)[0]);
 const kernel = new TransformationKernel(silentTransformationLogger);
 for (const input of [...f.document.technical.mappings[0].goldenCases.map(g => g.input.fields), { name: 'A', a: '', b: 'tail' }, { name: 'B' }, { name: 'N' }, { name: 'Z' }, { name: 'miss', a: '', b: '' }, {}]) {
   const sourceData = { id: 'synthetic', type: 'order', fields: input, metadata: {} };
   expect(await kernel.transform({ sourceData, mappings: [reconstructed], rules: [] })).toEqual(await kernel.transform({ sourceData, mappings: [original], rules: [] }));
 }
 if (field.transformationType === 'lookup') expect(p.descriptor.fieldMappings[0].transform).toMatchObject({ lookupTable: field.transformationConfig?.lookupTable });
});
