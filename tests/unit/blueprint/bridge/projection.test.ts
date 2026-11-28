import { projectMapping, checkMappingEligibility, ADMITTED_TRANSFORMATIONS } from '../../../../src/blueprint/bridge/projection';
import { DECLARED_ONLY_TRANSFORMATIONS, EXECUTABLE_TRANSFORMATIONS } from '../../../../src/domain/mapping/MappingContract';
import { mappingDesignDigest } from '../../../../src/blueprint/engagement/readiness';
import { readyEngagement } from './readyEngagement';
const f = () => readyEngagement().document;
it.each(['s', true, 3.5, null])('supports inline lookup scalars %j', value => {
 const d = f(); Object.assign(d.technical.mappings[0].fieldMappings[0], { transformationType: 'lookup', transformationConfig: { type: 'lookup', lookupTable: JSON.stringify({ A: value }), defaultValue: value } });
 expect(projectMapping(d, d.technical.mappings[0].id)).toMatchObject({ ok: true });
});
it.each(['{"A":[]}', '{"A":{}}', '{"A":1e999}', '[]', 'null'])('refuses non-scalar inline lookup %s', lookupTable => {
 const d = f(); Object.assign(d.technical.mappings[0].fieldMappings[0], { transformationType: 'lookup', transformationConfig: { type: 'lookup', lookupTable } });
 expect(projectMapping(d, d.technical.mappings[0].id)).toMatchObject({ ok: false, code: 'unsupported_coverage' });
});
it.each([[], {}, undefined, NaN, Infinity, -Infinity])('refuses explicit unsupported lookup default %j', defaultValue => {
 const d = f(); Object.assign(d.technical.mappings[0].fieldMappings[0], { transformationType: 'lookup', transformationConfig: { type: 'lookup', lookupTable: '{"A":"B"}', defaultValue } });
 expect(projectMapping(d, d.technical.mappings[0].id)).toMatchObject({ ok: false });
});
it('distinguishes absent defaults from explicit null at both positions', () => {
 const d = f(); const field = d.technical.mappings[0].fieldMappings[0];
 Object.assign(field, { transformationType: 'lookup', transformationConfig: { type: 'lookup', lookupTable: '{"A":null}' } }); delete field.defaultValue;
 const absent = projectMapping(d, d.technical.mappings[0].id); if (!absent.ok) throw Error('projection');
 expect(absent.descriptor.fieldMappings[0]).not.toHaveProperty('defaultValue'); expect(absent.descriptor.fieldMappings[0].transform).not.toHaveProperty('defaultValue');
 field.defaultValue = null; field.transformationConfig!.defaultValue = null;
 const explicit = projectMapping(d, d.technical.mappings[0].id); if (!explicit.ok) throw Error('projection');
 expect(explicit.descriptor.fieldMappings[0]).toHaveProperty('defaultValue', null); expect(explicit.descriptor.fieldMappings[0].transform).toHaveProperty('defaultValue', null);
});
it('pins the exact admitted executable subset', () => { expect(ADMITTED_TRANSFORMATIONS).toEqual(['direct', 'lookup', 'concatenation']); for (const t of ADMITTED_TRANSFORMATIONS) expect(EXECUTABLE_TRANSFORMATIONS).toContain(t); });
it.each(['calculation', ...DECLARED_ONLY_TRANSFORMATIONS])('refuses unsupported transform %s', type => { const d = f(); Object.assign(d.technical.mappings[0].fieldMappings[0], { transformationType: type }); expect(projectMapping(d, d.technical.mappings[0].id)).toMatchObject({ ok: false, code: 'unsupported_coverage' }); });
it('refuses a calculation expression supported by the evaluator', () => {
 const d = f(); Object.assign(d.technical.mappings[0].fieldMappings[0], { sourceField: 'qty', transformationType: 'calculation', transformationConfig: { type: 'calculation', expression: 'parseInt(qty) * 2' } });
 expect(projectMapping(d, d.technical.mappings[0].id)).toMatchObject({ ok: false, code: 'unsupported_coverage' });
});
it.each([{ cardinality: 'one_to_one' }, { transformationConfig: { type: 'direct', extra: 1 } }, ...['named-table', ''].map(lookupTable => ({ transformationType: 'lookup', transformationConfig: { type: 'lookup', lookupTable } })), ...[{}, { A: 'B' }, [], 'x', null].map(mappings => ({ transformationType: 'lookup', transformationConfig: { type: 'lookup', lookupTable: '{"A":"B"}', mappings } }))])('refuses unlisted coverage %j', patch => { const d = f(); Object.assign(d.technical.mappings[0].fieldMappings[0], patch); expect(projectMapping(d, d.technical.mappings[0].id)).toMatchObject({ ok: false, code: 'unsupported_coverage' }); });
it.each(['s', true, 3.5, null])('supports scalar defaults %j and preserves absent versus null', value => { const d = f(); d.technical.mappings[0].fieldMappings[0].defaultValue = value; const p = projectMapping(d, d.technical.mappings[0].id); expect(p.ok).toBe(true); if (p.ok) expect(p.descriptor.fieldMappings[0]).toHaveProperty('defaultValue', value); });
it.each([[], {}, undefined, NaN, Infinity, -Infinity])('refuses unsupported explicit default %j', value => { const d = f(); Object.assign(d.technical.mappings[0].fieldMappings[0], { defaultValue: value }); expect(projectMapping(d, d.technical.mappings[0].id).ok).toBe(false); });
it('resolves document context and refuses ambiguous/missing references', () => { const d = f(); const p = projectMapping(d, d.technical.mappings[0].id); expect(p).toMatchObject({ ok: true, descriptor: { sourceSystemRef: d.technical.systems[0].id, targetSystemRef: d.technical.systems[1].id, sourceEntity: 'Order', targetEntity: 'salesorder', active: false, syncMode: 'manual' } }); d.technical.objects.push({ ...d.technical.objects[0] }); expect(projectMapping(d, d.technical.mappings[0].id).ok).toBe(false); });
it.each(['missing', 'unselected', 'not_applicable', 'no_golden_cases', 'check_missing', 'check_failed', 'check_stale'])('directly exposes eligibility subcase %s', reason => { const d = f(); const m = d.technical.mappings[0]; const checks = { [m.id]: { ok: true, issues: [] as string[], goldenPassed: 1, goldenTotal: 1, coveredDesignDigest: mappingDesignDigest(m) } }; if (reason === 'unselected') m.selectedForDelivery = false; if (reason === 'not_applicable') m.testsApplicability = 'not_applicable'; if (reason === 'no_golden_cases') m.goldenCases = []; if (reason === 'check_missing') delete checks[m.id]; if (reason === 'check_failed') checks[m.id].ok = false; if (reason === 'check_stale') checks[m.id].coveredDesignDigest = '0'.repeat(64); expect(checkMappingEligibility(d, reason === 'missing' ? 'missing' : m.id, checks)).toMatchObject({ ok: false, code: 'mapping_not_eligible', reason }); });
