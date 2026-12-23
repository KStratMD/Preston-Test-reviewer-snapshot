import { get, has } from 'lodash';
import { FieldPathSchema, resolveLookupTable, type FieldMapping } from '../../domain/mapping/MappingContract';
import type { EngagementDocument, MappingRecord } from '../engagement/document';
import { mappingDesignDigest } from '../engagement/readiness';
import type { CatalogView } from './binding';
import { fieldPathSlot, type CatalogFieldType } from './catalog';
import { DESIGN_LIMITS } from './limits';
import { jsonStringByteLength } from '../discovery/canonical';

export class DiagnosticLimitError extends Error {
  constructor() { super('design_diagnostic_work_limit'); this.name = 'DiagnosticLimitError'; }
}

export type ReviewStatus = 'none' | 'current' | 'stale';
export const DIAGNOSTIC_CODES = [
  'duplicate_target_field', 'source_field_unexercised', 'lookup_miss_unexercised',
  'required_error_unexercised', 'ownership_field_conflict', 'ownership_unevaluable',
  'mapping_tests_unreviewed', 'mapping_test_review_stale', 'source_field_not_in_catalog',
  'target_field_not_in_catalog', 'required_target_unmapped', 'target_key_unmapped',
  'read_only_target_written', 'type_mismatch', 'enum_value_outside_target',
  'enum_source_uncovered', 'max_length_risk', 'golden_input_field_unknown',
] as const;
export type DiagnosticCode = typeof DIAGNOSTIC_CODES[number];
export type Diagnostic = {
  code: DiagnosticCode;
  severity: 'attention' | 'advisory';
  mappingId: string;
  fieldMappingIndex?: number;
  message: string;
  nextAction: string;
  basis: { mappingDesignDigest: string; catalogDigest: string | null; bindingsDigest: string | null };
};

/** Exhaustive advisory table in specification §6 order; no vendor coercion is inferred. */
export const TYPE_INCOMPATIBLE: readonly (readonly [CatalogFieldType, CatalogFieldType])[] = Object.freeze([
  ['string', 'integer'], ['string', 'decimal'], ['string', 'boolean'], ['string', 'date'], ['string', 'datetime'], ['string', 'enum'],
  ['decimal', 'integer'], ['decimal', 'boolean'], ['decimal', 'date'], ['decimal', 'datetime'], ['decimal', 'enum'],
  ['integer', 'boolean'], ['integer', 'date'], ['integer', 'datetime'], ['integer', 'enum'],
  ['boolean', 'integer'], ['boolean', 'decimal'], ['boolean', 'date'], ['boolean', 'datetime'], ['boolean', 'enum'],
  ['date', 'integer'], ['date', 'decimal'], ['date', 'boolean'], ['date', 'enum'],
  ['datetime', 'integer'], ['datetime', 'decimal'], ['datetime', 'boolean'], ['datetime', 'enum'],
  ['enum', 'integer'], ['enum', 'decimal'], ['enum', 'boolean'], ['enum', 'date'], ['enum', 'datetime'],
  ['object', 'string'], ['object', 'integer'], ['object', 'decimal'], ['object', 'boolean'], ['object', 'date'], ['object', 'datetime'], ['object', 'enum'],
  ['array', 'string'], ['array', 'integer'], ['array', 'decimal'], ['array', 'boolean'], ['array', 'date'], ['array', 'datetime'], ['array', 'enum'],
  ['string', 'object'], ['integer', 'object'], ['decimal', 'object'], ['boolean', 'object'], ['date', 'object'], ['datetime', 'object'], ['enum', 'object'],
  ['string', 'array'], ['integer', 'array'], ['decimal', 'array'], ['boolean', 'array'], ['date', 'array'], ['datetime', 'array'], ['enum', 'array'],
].map(pair => Object.freeze(pair as [CatalogFieldType, CatalogFieldType])));
const incompatible = new Set(TYPE_INCOMPATIBLE.map(([source, target]) => `${source}:${target}`));
const ATTENTION = new Set<DiagnosticCode>([
  'duplicate_target_field', 'ownership_field_conflict', 'mapping_test_review_stale',
  'source_field_not_in_catalog', 'target_field_not_in_catalog', 'required_target_unmapped',
  'read_only_target_written', 'type_mismatch', 'enum_value_outside_target',
]);
const ADVICE: Record<DiagnosticCode, readonly [string, string]> = {
  duplicate_target_field: ['Multiple rows write the same target slot', 'Choose one row for this target slot'],
  source_field_unexercised: ['Source field is absent from every golden input', 'Add a synthetic case exercising this source field'],
  lookup_miss_unexercised: ['No golden input exercises a lookup miss', 'Add a synthetic lookup-miss case'],
  required_error_unexercised: ['Required mapping has no expected-error case', 'Add a synthetic case expecting a required-field error'],
  ownership_field_conflict: ['Field owner differs from the source system', 'Review the field owner and mapping direction'],
  ownership_unevaluable: ['Ownership cannot be resolved unambiguously', 'Resolve references, select one active ownership rule and reconcile field overrides'],
  mapping_tests_unreviewed: ['Selected mapping tests have no review', 'Review passing synthetic golden cases explicitly'],
  mapping_test_review_stale: ['Mapping test review covers an earlier design', 'Rerun synthetic cases and record a fresh review'],
  source_field_not_in_catalog: ['Source field is absent from its bound catalog', 'Review the source path or explicit catalog binding'],
  target_field_not_in_catalog: ['Target field is absent from its bound catalog', 'Review the target path or explicit catalog binding'],
  required_target_unmapped: ['Required writable target has no mapping row', 'Add a canonical row for this target'],
  target_key_unmapped: ['Target key has no mapping row', 'Review whether this key should be mapped'],
  read_only_target_written: ['Mapping writes a read-only target', 'Review the target field or remove its mapping row'],
  type_mismatch: ['Direct mapping matches an incompatible type pair', 'Review the source and target types and transformation'],
  enum_value_outside_target: ['A possible output is outside the target enumeration', 'Review lookup outputs and the appropriate default'],
  enum_source_uncovered: ['Source enumeration includes an uncovered lookup key', 'Cover source keys or supply a lookup-miss output default'],
  max_length_risk: ['Declared input lengths can exceed the target length', 'Review target capacity and transformation lengths'],
  golden_input_field_unknown: ['Golden input leaf is absent from its bound source catalog', 'Review the synthetic input fields and catalog binding'],
};
type Emit = (code: DiagnosticCode, index?: number, path?: string) => void;
const sourcePaths = (row: FieldMapping): string[] => {
  const paths = [row.sourceField, ...(row.transformationType === 'concatenation' ? row.transformationConfig?.fields ?? [] : [])];
  return [...new Map(paths.map(path => [fieldPathSlot(path), path])).values()];
};
function ownValue(fields: Record<string, unknown>, path: string): unknown {
  return has(fields, path) ? get(fields, path) : undefined;
}
function lookupInput(row: FieldMapping, fields: Record<string, unknown>): { runs: boolean; value: unknown } {
  const value = ownValue(fields, row.sourceField);
  if (value !== undefined && value !== null) return { runs: true, value };
  return { runs: row.defaultValue !== undefined, value: row.defaultValue };
}

function ownershipDiagnostics(doc: EngagementDocument, mapping: MappingRecord, emit: Emit): void {
  const objects = doc.technical.objects.filter(object => object.status === 'active');
  const systems = doc.technical.systems.filter(system => system.status === 'active');
  const source = objects.find(object => object.id === mapping.sourceObjectId);
  const target = objects.find(object => object.id === mapping.targetObjectId);
  const rules = doc.technical.ownership.filter(rule => rule.status === 'active' && target && rule.objectId === target.id);
  const resolveSystem = (ref: string | undefined) => {
    if (ref === undefined) return undefined;
    const candidates = systems.filter(system => system.id === ref || system.legacy?.alias === ref);
    return candidates.length === 1 ? candidates[0] : undefined;
  };
  const sourceSystem = systems.find(system => system.id === source?.systemId);
  if (!source || !target || !sourceSystem || !systems.some(system => system.id === target.systemId) || rules.length !== 1) {
    emit('ownership_unevaluable'); return;
  }
  const rule = rules[0];
  // Field overrides are free text in the engagement format. Validate paths before
  // applying slot identity; an invalid declaration cannot pick an owner by order.
  if (rule.fieldOverrides.some(override => !FieldPathSchema.safeParse(override.field).success)) {
    emit('ownership_unevaluable'); return;
  }
  const overrides = new Map<string, (string | undefined)[]>();
  for (const override of rule.fieldOverrides) {
    const slot = fieldPathSlot(override.field), owners = overrides.get(slot) ?? [];
    owners.push(resolveSystem(override.owner)?.id); overrides.set(slot, owners);
  }
  mapping.fieldMappings.forEach((row, index) => {
    const owners = overrides.get(fieldPathSlot(row.targetField));
    const owner = owners ? (owners.every(id => id !== undefined && id === owners[0]) ? owners[0] : undefined) : resolveSystem(rule.ownerSystemId)?.id;
    if (owner === undefined) emit('ownership_unevaluable', index, row.targetField);
    else if (owner !== sourceSystem.id) emit('ownership_field_conflict', index, row.targetField);
  });
}

function catalogDiagnostics(mapping: MappingRecord, view: CatalogView, emit: Emit, chargePath: (bytes: number) => void): void {
  const sourceId = mapping.sourceObjectId, targetId = mapping.targetObjectId;
  const source = sourceId ? view.objectFor(sourceId) : undefined;
  const target = targetId ? view.objectFor(targetId) : undefined;
  const written = new Set(mapping.fieldMappings.map(row => fieldPathSlot(row.targetField)));
  for (const field of target?.fields ?? []) {
    if (!written.has(fieldPathSlot(field.path))) {
      // Mapping existence alone decides this; no default or isRequired value is read.
      if (field.required === true && field.readOnly !== true) emit('required_target_unmapped', undefined, field.path);
      if (field.key) emit('target_key_unmapped', undefined, field.path);
    }
  }
  mapping.fieldMappings.forEach((row, index) => {
    for (const path of sourcePaths(row)) if (source && sourceId && !view.fieldOf(sourceId, path)) emit('source_field_not_in_catalog', index, path);
    const s = sourceId ? view.fieldOf(sourceId, row.sourceField) : undefined;
    const t = targetId ? view.fieldOf(targetId, row.targetField) : undefined;
    if (target && !t) emit('target_field_not_in_catalog', index, row.targetField);
    if (t?.readOnly === true) emit('read_only_target_written', index, row.targetField);
    if (s && t && row.transformationType === 'direct' && incompatible.has(`${s.type}:${t.type}`)) emit('type_mismatch', index, row.targetField);
    const config = row.transformationConfig;
    const table = row.transformationType === 'lookup' && config ? resolveLookupTable(config) : undefined;
    if (t?.enumValues !== null && t?.enumValues !== undefined) {
      const allowed = new Set(t.enumValues);
      const outside = (value: unknown) => value !== undefined && (typeof value !== 'string' || !allowed.has(value));
      let bad = row.transformationType === 'direct' && outside(row.defaultValue);
      if (table) {
        bad = Object.values(table).some(outside) || outside(config?.defaultValue);
        if (row.defaultValue !== undefined) {
          const key = String(row.defaultValue);
          const output = Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined;
          bad = bad || outside(output === undefined ? config?.defaultValue : output);
        }
      }
      if (bad) emit('enum_value_outside_target', index, row.targetField);
    }
    if (table && s?.enumValues && config?.defaultValue === undefined && s.enumValues.some(value => !Object.prototype.hasOwnProperty.call(table, value))) emit('enum_source_uncovered', index, row.sourceField);
    if (t?.maxLength !== null && t?.maxLength !== undefined) {
      if (row.transformationType === 'direct' && s?.maxLength !== null && s?.maxLength !== undefined && s.maxLength > t.maxLength) emit('max_length_risk', index, row.targetField);
      if (row.transformationType === 'concatenation' && config?.fields?.length && sourceId) {
        const lengths = config.fields.map(path => view.fieldOf(sourceId, path)?.maxLength);
        if (lengths.every((length): length is number => typeof length === 'number')) {
          const total = lengths.reduce((sum, length) => sum + length, 0) + (config.fields.length - 1) * (config.separator ?? '').length;
          if (total > t.maxLength) emit('max_length_risk', index, row.targetField);
        }
      }
    }
  });
  if (source) {
    const known = new Set(source.fields.map(field => fieldPathSlot(field.path)));
    const containers = new Set(source.fields.filter(field => field.type === 'object' || field.type === 'array').map(field => fieldPathSlot(field.path)));
    // Walk own leaf slots rather than treating a nested root as an unknown field.
    const visit = (value: unknown, segments: string[], pathBytes: number): void => {
      // Charge the full escaped ancestor path before serializing or copying it.
      // This also bounds work after a diagnostic bucket is full.
      chargePath(pathBytes);
      const slot = JSON.stringify(segments);
      if (containers.has(slot)) return;
      if (value !== null && typeof value === 'object' && Object.keys(value).length > 0) {
        for (const key of Object.keys(value)) visit((value as Record<string, unknown>)[key], [...segments, key], pathBytes + jsonStringByteLength(key) + 2);
      } else if (!known.has(slot)) emit('golden_input_field_unknown', undefined, segments.map(segment => `[${JSON.stringify(segment)}]`).join(''));
    };
    for (const golden of mapping.goldenCases) for (const key of Object.keys(golden.input.fields)) visit(golden.input.fields[key], [key], jsonStringByteLength(key) + 2);
  }
}

/** Pure, bounded, advisory derivation. The caller supplies review status without a P4-C dependency. */
export function diagnoseMappings(doc: EngagementDocument, view: CatalogView | null, reviewStatus: (doc: EngagementDocument, mappingId: string) => ReviewStatus): { diagnostics: Diagnostic[]; omitted: number } {
  const diagnostics: Diagnostic[] = [];
  let total = 0;
  let traversalBytes = 0;
  let traversalValues = 0;
  const chargePath = (bytes: number): void => {
    traversalBytes += bytes;
    if (++traversalValues > DESIGN_LIMITS.diagnostics.maxTraversalValues || traversalBytes > DESIGN_LIMITS.diagnostics.maxTraversalPathBytes) throw new DiagnosticLimitError();
  };
  const limit = DESIGN_LIMITS.diagnostics.maxDiagnostics;
  for (const mapping of doc.technical.mappings) {
    if (mapping.status !== 'active') continue;
    const basis = { mappingDesignDigest: mappingDesignDigest(mapping), catalogDigest: view?.catalogDigest ?? null, bindingsDigest: view?.bindingsDigest ?? null };
    // Keep only the earliest possible results for each code. Counts still include
    // everything, so bounds never silently turn an incomplete run into a pass.
    const buckets = new Map<DiagnosticCode, Diagnostic[]>();
    const emit: Emit = (code, index, path) => {
      total++;
      const bucket = buckets.get(code) ?? [];
      if (bucket.length < limit) {
        const [message, nextAction] = ADVICE[code];
        bucket.push({ code, severity: ATTENTION.has(code) ? 'attention' : 'advisory', mappingId: mapping.id,
          ...(index !== undefined ? { fieldMappingIndex: index } : {}), message: `${message} (${mapping.id}${path === undefined ? '' : `, ${path}`})`, nextAction, basis });
        buckets.set(code, bucket);
      }
    };
    const written = new Set<string>();
    mapping.fieldMappings.forEach((row, index) => {
      const slot = fieldPathSlot(row.targetField);
      if (written.has(slot)) emit('duplicate_target_field', index, row.targetField);
      written.add(slot);
      for (const path of sourcePaths(row)) if (!mapping.goldenCases.some(golden => has(golden.input.fields, path))) emit('source_field_unexercised', index, path);
      if (row.transformationType === 'lookup' && row.transformationConfig) {
        const table = resolveLookupTable(row.transformationConfig);
        if (table && !mapping.goldenCases.some(golden => {
          const input = lookupInput(row, golden.input.fields);
          return input.runs && !Object.prototype.hasOwnProperty.call(table, String(input.value));
        })) emit('lookup_miss_unexercised', index, row.sourceField);
      }
      if (row.isRequired && !mapping.goldenCases.some(golden => 'error' in golden.expected)) emit('required_error_unexercised', index, row.targetField);
    });
    ownershipDiagnostics(doc, mapping, emit);
    const status = reviewStatus(doc, mapping.id);
    if (status === 'none' && mapping.selectedForDelivery) emit('mapping_tests_unreviewed');
    if (status === 'stale') emit('mapping_test_review_stale');
    if (view) catalogDiagnostics(mapping, view, emit, chargePath);
    for (const code of DIAGNOSTIC_CODES) {
      const bucket = buckets.get(code) ?? [];
      bucket.sort((a, b) => (a.fieldMappingIndex ?? -1) - (b.fieldMappingIndex ?? -1));
      diagnostics.push(...bucket.slice(0, limit - diagnostics.length));
    }
  }
  return { diagnostics, omitted: total - diagnostics.length };
}
