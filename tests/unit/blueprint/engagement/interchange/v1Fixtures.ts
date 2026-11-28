import { fixture } from '../../helpers';

/** Schema-valid v1 fixture carrying semantic defects; shared by the importer and projection suites (importing a test file would re-run its tests). */
export function problematicFixture() {
  const spec = fixture();
  spec.goals.push({ ...spec.goals[0] }); // duplicate goal id admitted by schema
  spec.ownership.push({ ...spec.ownership[0] }); // repeated ownership entity
  spec.mappings[0].goldenCases.push({ ...spec.mappings[0].goldenCases[0] }); // repeated golden-case name
  spec.objects.push({ id: 'shipment', system: 'unknown-system', apiObject: 'Shipment', keyFields: ['id'] }); // unresolved reference
  spec.transformations = [{ description: 'legacy rule', kind: 'declared-only' }];
  return spec;
}

/** Deliberately unsorted order-sensitive record values, including optional mapping fields. */
export function unsortedFixture() {
  const spec = fixture();
  spec.mappings[0].goldenCases[0].input.fields = { z: 1, a: { z: 2, a: 3 } };
  spec.mappings[0].goldenCases[0].expected = { fields: { z: 1, a: 2 } };
  spec.mappings[0].fieldMappings[0] = { ...spec.mappings[0].fieldMappings[0], transformationType: 'lookup',
    transformationConfig: { type: 'lookup', lookupTable: 'named', mappings: { z: 1, a: 2 }, defaultValue: { z: 1, a: 2 } }, defaultValue: { z: 1, a: 2 } };
  return spec;
}

/** Every optional v1 field, including both cardinality variants and nested config. */
export function fullyPopulatedFixture() {
  const spec = unsortedFixture();
  for (const system of spec.systems) { system.edition = 'Synthetic edition'; system.apiVersion = '2026-01'; }
  spec.integrationPaths[0].product = 'Synthetic existing transport';
  Object.assign(spec.mappings[0].fieldMappings[0].transformationConfig, {
    fields: ['name'], separator: ', ', keyField: 'key', valueField: 'value', expression: '1 + 1', required: true,
  });
  spec.mappings[0].fieldMappings[0].cardinality = { resolution: 'aggregate', operator: 'join', separator: ', ' };
  spec.mappings[0].fieldMappings[1].cardinality = { resolution: 'select_one', orderBy: [{ field: 'createdAt', direction: 'desc' }], tieBreak: { field: 'id', direction: 'asc' } };
  for (const golden of spec.mappings[0].goldenCases) { golden.input.id = 'synthetic-input'; golden.input.externalId = 'synthetic-external'; golden.input.metadata = { z: 'last', a: 'first' }; }
  return spec;
}
