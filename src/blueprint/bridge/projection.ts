import type { FieldMapping } from '../../domain/mapping/MappingContract';
import { mappingDesignDigest, type ReadinessInputs } from '../engagement/readiness';
import type { projectTechnicalContract } from '../engagement/contract';
import { DescriptorSchema, Scalar, type Descriptor } from './contracts';
type Document = Parameters<typeof projectTechnicalContract>[0];
export const ADMITTED_TRANSFORMATIONS = ['direct', 'lookup', 'concatenation'] as const;
type Unsupported = { ok: false; code: 'unsupported_coverage'; unsupported: { path: string; reason: string }[] };
const unsupported = (path: string, reason: string): Unsupported => ({ ok: false, code: 'unsupported_coverage', unsupported: [{ path, reason }] });
const own = (v: object, key: string): boolean => Object.prototype.hasOwnProperty.call(v, key);
export function checkMappingEligibility(doc: Document, mappingId: string, checks: ReadinessInputs['technicalChecks']) {
 const matches = doc.technical.mappings.filter(m => m.status === 'active' && m.id === mappingId); const m = matches.length === 1 ? matches[0] : undefined;
 const check = checks?.[mappingId];
 const reason = !m ? 'missing' : !m.selectedForDelivery ? 'unselected' : m.testsApplicability !== 'applicable' ? 'not_applicable' : !m.goldenCases.length ? 'no_golden_cases' : !check ? 'check_missing' : !check.ok || check.issues.length || check.goldenTotal !== m.goldenCases.length || check.goldenPassed !== check.goldenTotal ? 'check_failed' : check.coveredDesignDigest !== mappingDesignDigest(m) ? 'check_stale' : undefined;
 return reason ? { ok: false as const, code: 'mapping_not_eligible' as const, reason } : { ok: true as const };
}
export function projectMapping(doc: Document, mappingId: string): { ok: true; descriptor: Descriptor } | Unsupported {
 const mappings = doc.technical.mappings.filter(m => m.status === 'active' && m.id === mappingId); if (mappings.length !== 1) return unsupported('mapping', 'missing_or_ambiguous');
 const m = mappings[0];
 const object = (id: string | undefined) => { const rows = doc.technical.objects.filter(x => x.status === 'active' && x.id === id); return rows.length === 1 ? rows[0] : undefined; };
 const source = object(m.sourceObjectId), target = object(m.targetObjectId);
 const system = (id: string | undefined) => doc.technical.systems.filter(x => x.status === 'active' && x.id === id).length === 1;
 if (!source || !target || !system(source.systemId) || !system(target.systemId)) return unsupported('context', 'missing_or_ambiguous');
 const fields: Descriptor['fieldMappings'] = [];
 for (const [i, field] of m.fieldMappings.entries()) {
  const path = `fieldMappings[${i}]`; const config = field.transformationConfig;
  if (own(field, 'cardinality')) return unsupported(path, 'cardinality');
  if (own(field, 'defaultValue') && !Scalar.safeParse(field.defaultValue).success) return unsupported(path, 'non_scalar_default');
  if (!ADMITTED_TRANSFORMATIONS.some(t => t === field.transformationType)) return unsupported(path, 'transformation');
  let transform: Descriptor['fieldMappings'][number]['transform'];
  if (field.transformationType === 'direct') {
   if (config && (config.type !== 'direct' || Object.keys(config).some(k => k !== 'type'))) return unsupported(path, 'direct_config');
   transform = { type: 'direct', ...(config ? { configType: 'direct' as const } : {}) };
  } else if (field.transformationType === 'lookup') {
   if (!config || config.type !== 'lookup' || Object.keys(config).some(k => !['type', 'lookupTable', 'defaultValue', 'required'].includes(k)) || typeof config.lookupTable !== 'string' || !config.lookupTable.trim() || (own(config, 'defaultValue') && !Scalar.safeParse(config.defaultValue).success)) return unsupported(path, 'lookup_config');
   try { const table: unknown = JSON.parse(config.lookupTable); if (table === null || typeof table !== 'object' || Array.isArray(table) || !Object.values(table).every(v => Scalar.safeParse(v).success)) return unsupported(path, 'lookup_values'); } catch { return unsupported(path, 'inline_lookup_required'); }
   transform = { type: 'lookup', configType: 'lookup', lookupTable: config.lookupTable, ...(own(config, 'defaultValue') ? { defaultValue: config.defaultValue } : {}), ...(own(config, 'required') ? { required: config.required } : {}) } as Extract<typeof transform, { type: 'lookup' }>;
  } else {
   if (!config || config.type !== 'concatenation' || Object.keys(config).some(k => !['type', 'fields', 'separator'].includes(k))) return unsupported(path, 'concatenation_config');
   transform = { type: 'concatenation', configType: 'concatenation', fields: config.fields as string[], ...(own(config, 'separator') ? { separator: config.separator as string } : {}) };
  }
  fields.push({ sourceField: field.sourceField, targetField: field.targetField, isRequired: field.isRequired, ...(own(field, 'defaultValue') ? { defaultValue: field.defaultValue as Descriptor['fieldMappings'][number]['defaultValue'] } : {}), transform });
 }
 const parsed = DescriptorSchema.safeParse({ descriptorVersion: 1, sourceSystemRef: source.systemId, targetSystemRef: target.systemId, sourceEntity: source.apiObject, targetEntity: target.apiObject, direction: 'source_to_target', syncMode: 'manual', active: false, fieldMappings: fields });
 return parsed.success ? { ok: true, descriptor: parsed.data } : unsupported('descriptor', 'invalid_shape');
}
export function reconstructFieldMappings(descriptor: Descriptor): FieldMapping[] {
 return descriptor.fieldMappings.map(({ transform, ...field }) => ({ ...field, transformationType: transform.type, ...(transform.type === 'direct' ? transform.configType ? { transformationConfig: { type: transform.configType } } : {} : transform.type === 'lookup' ? { transformationConfig: { type: transform.configType, lookupTable: transform.lookupTable, ...(own(transform, 'defaultValue') ? { defaultValue: transform.defaultValue } : {}), ...(own(transform, 'required') ? { required: transform.required } : {}) } } : { transformationConfig: { type: transform.configType, fields: [...transform.fields], ...(own(transform, 'separator') ? { separator: transform.separator } : {}) } }) }));
}
