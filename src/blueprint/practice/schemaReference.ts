import { z } from 'zod';
import { BlueprintSpecSchema } from '../schema/blueprintSpec';

type Value = string | number | boolean | null;
export type ReferenceArtifact = 'blueprint.export.json' | 'proposal.md' | 'backlog.md' | 'control-matrix.md' | 'test-plan.md';
export interface SchemaReferenceField {
  path: string;
  type: string;
  values?: Value[];
  ownOptional: boolean | null;
  optional: boolean;
  presence: 'property' | 'item' | 'record-value';
  branches: string[];
  exports: { artifact: ReferenceArtifact; mode: 'value' | 'descendants' }[];
}
const limits = { rows: 512, depth: 32, path: 512 };
const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
function assert(v: unknown, message: string): asserts v { if (!v) throw new Error(`Schema reference: ${message}`); }
const keywords = new Set(['$schema', '~standard', 'type', 'properties', 'required', 'items', 'propertyNames', 'additionalProperties', 'anyOf', 'oneOf', 'enum', 'const', 'minLength', 'maxLength', 'pattern', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'minItems', 'maxItems', 'multipleOf', 'x-reference-unknown']);
const supported = [z.ZodObject, z.ZodArray, z.ZodRecord, z.ZodUnion, z.ZodDiscriminatedUnion, z.ZodOptional, z.ZodString, z.ZodNumber, z.ZodBoolean, z.ZodEnum, z.ZodLiteral, z.ZodUnknown];
const primitive = (v: unknown): v is Value => v === null || ['string', 'number', 'boolean'].includes(typeof v);

/** Structural input facts only. No schema/paths come from a request; refinements are not executed. */
export function schemaReferenceFields(schema: z.ZodType): SchemaReferenceField[] {
  const json: unknown = z.toJSONSchema(schema, {
    target: 'draft-2020-12', io: 'input', unrepresentable: 'throw', cycles: 'throw', reused: 'inline', metadata: z.registry(),
    override: ({ zodSchema, jsonSchema }) => {
      assert(supported.some(kind => zodSchema instanceof kind), 'unsupported Zod kind');
      if (zodSchema instanceof z.ZodString || zodSchema instanceof z.ZodNumber || zodSchema instanceof z.ZodBoolean) assert(zodSchema.def.coerce !== true, 'coercion is unsupported');
      if (zodSchema instanceof z.ZodUnknown) (jsonSchema as Record<string, unknown>)['x-reference-unknown'] = true;
    },
  });
  assert(isObject(json) && json.type === 'object', 'root must be an object');
  const rows: SchemaReferenceField[] = [];
  const walk = (raw: unknown, path: string, own: boolean | null, inherited: boolean, branches: string[], presence: SchemaReferenceField['presence'], depth: number): void => {
    assert(depth <= limits.depth && path.length <= limits.path, 'depth/path bound exceeded');
    assert(isObject(raw), `unsupported node at ${path}`);
    for (const key of Object.keys(raw)) assert(keywords.has(key), `unsupported keyword ${key} at ${path}`);
    const optional = inherited || own === true;
    const variants = raw.oneOf ?? raw.anyOf;
    let type: string; let values: Value[] | undefined;
    if (Array.isArray(variants) && variants.every(v => isObject(v) && 'const' in v && primitive(v.const)) && variants.every(v => isObject(v) && v.type === (variants[0] as Record<string, unknown>).type)) {
      type = String((variants[0] as Record<string, unknown>).type); values = variants.map(v => (v as Record<string, unknown>).const as Value);
    } else if (Array.isArray(variants)) type = 'union';
    else if (raw.type === 'object') type = isObject(raw.additionalProperties) ? 'record' : 'object';
    else if (['array', 'string', 'number', 'integer', 'boolean'].includes(String(raw.type))) type = String(raw.type);
    else { assert(raw['x-reference-unknown'] === true && Object.keys(raw).every(k => k === 'x-reference-unknown'), `ambiguous empty/unsupported type at ${path}`); type = 'unknown'; }
    if (raw.enum !== undefined) { assert(Array.isArray(raw.enum) && raw.enum.every(primitive), 'unsupported enum'); values = [...raw.enum]; }
    if ('const' in raw) { assert(primitive(raw.const), 'unsupported literal'); values = [raw.const]; }
    if (path) {
      assert(rows.length < limits.rows, 'row bound exceeded');
      rows.push({ path, type, ...(values ? { values } : {}), ownOptional: own, optional, presence, branches: [...branches], exports: [] });
    }
    if (type === 'union') {
      assert(Array.isArray(variants) && variants.length > 0, 'empty union');
      variants.forEach((variant, index) => {
        assert(isObject(variant), 'unsupported union branch');
        const properties = isObject(variant.properties) ? variant.properties : {};
        const discriminants = Object.entries(properties).filter(([, value]) => isObject(value) && 'const' in value).map(([key, value]) => `${key}=${String((value as Record<string, unknown>).const)}`);
        const label = discriminants.length ? discriminants.join(', ') : Object.keys(properties).length ? `${Object.keys(properties).sort().join(', ')} branch` : `variant ${index + 1}`;
        walk(variant, path, own, inherited, [...branches, `${path}: ${label}`], presence, depth + 1);
      });
    } else if (type === 'object') {
      assert(isObject(raw.properties) && raw.additionalProperties === false, `unsupported open object at ${path}`);
      const required = raw.required ?? []; assert(Array.isArray(required) && required.every(k => typeof k === 'string' && isObject(raw.properties) && Object.hasOwn(raw.properties, k)), 'invalid required keys');
      for (const [name, child] of Object.entries(raw.properties)) walk(child, path ? `${path}.${name}` : name, !required.includes(name), optional, branches, 'property', depth + 1);
    } else if (type === 'record') {
      assert(isObject(raw.propertyNames) && raw.propertyNames.type === 'string' && Object.keys(raw.propertyNames).length === 1 && !raw.properties, 'unsupported record keys');
      walk(raw.additionalProperties, `${path}{key}`, null, optional, branches, 'record-value', depth + 1);
    } else if (type === 'array') walk(raw.items, `${path}[]`, false, optional, branches, 'item', depth + 1);
  };
  walk(json, '', false, false, [], 'property', 0);
  rows.sort((a, b) => a.path.localeCompare(b.path, 'en') || a.branches.join('|').localeCompare(b.branches.join('|'), 'en'));
  const keys = rows.map(r => JSON.stringify([r.path, r.branches])); assert(new Set(keys).size === keys.length, 'duplicate/conflicting row');
  return rows;
}

const group = (prefix: string, names: string[]) => names.map(name => `${prefix}.${name}`);
const md: Record<Exclude<ReferenceArtifact, 'blueprint.export.json'>, string[]> = {
  'proposal.md': [
    'schemaVersion', ...group('metadata', ['name', 'version', 'evidenceLevel']), ...group('goals[]', ['statement', 'successCriteria[]']),
    ...group('systems[]', ['id', 'role', 'vendor', 'apiVersion', 'authModel', 'evidenceLevel']), ...group('integrationPaths[]', ['id', 'from', 'to', 'owner', 'squireRole']),
    ...group('ownership[]', ['entity', 'owner', 'consumers[]', 'conflictPolicy']), ...group('approvals', ['separationOfDuties', 'requiredApprovers', 'roles[]']),
    ...group('exceptions[]', ['type', 'severity', 'disposition', 'description']), ...group('architecture', ['summary', 'diagramMermaid']),
    ...group('proposalInputs', ['phases[]', 'pricingPlaceholder']), 'exclusions[]', 'openQuestions[]', ...group('risks[]', ['statement', 'severity', 'mitigation']), ...group('outcomes[]', ['unit', 'verification', 'attributionRule']),
  ],
  'backlog.md': group('backlog[]', ['id', 'phase', 'title', 'estimateDays']),
  'control-matrix.md': [...group('approvals', ['separationOfDuties', 'requiredApprovers', 'roles[]']), ...group('dlp', ['posture', 'allowPII', 'sensitiveFields[]'])],
  'test-plan.md': group('testPlan', ['fixtureSets[]', 'goldenRecords[]', 'acceptance[]', 'tolerances.amountMinorUnits']),
};
const jsonOnly = [
  ...group('metadata', ['id', 'customerRef', 'author', 'createdAt']), ...group('goals[]', ['id', 'measurable']), 'systems[].edition', 'integrationPaths[].product',
  ...group('objects[]', ['id', 'system', 'apiObject', 'keyFields[]']), ...group('ownership[].fieldOverrides[]', ['field', 'owner']),
  ...group('mappings[]', ['id', 'sourceObject', 'targetObject']), ...group('mappings[].fieldMappings[]', ['sourceField', 'targetField', 'transformationType', 'isRequired', 'defaultValue']),
  ...group('mappings[].fieldMappings[].transformationConfig', ['type', 'fields[]', 'separator', 'lookupTable', 'keyField', 'valueField', 'expression', 'mappings{key}', 'defaultValue', 'required']),
  ...group('mappings[].fieldMappings[].cardinality', ['resolution', 'operator', 'separator', 'orderBy[].field', 'orderBy[].direction', 'tieBreak.field', 'tieBreak.direction']),
  ...group('mappings[].goldenCases[]', ['name', 'input.id', 'input.externalId', 'input.fields{key}', 'input.metadata{key}', 'expected.fields{key}', 'expected.error']),
  'transformations[]', 'exceptions[].id', ...group('adapterRequirements[]', ['system', 'capabilities[]']), 'risks[].id', ...group('blockers[]', ['id', 'statement', 'owner']), 'proposalInputs.sowSections[]', 'outcomes[].id',
];
const isDescendant = (child: string, parent: string) => child.startsWith(`${parent}.`) || child.startsWith(`${parent}[]`) || child.startsWith(`${parent}{key}`);

/** Exhaustive exact leaf policy. New schema paths cannot silently inherit a JSON-only classification. */
export function withReferenceExports(rows: SchemaReferenceField[]): SchemaReferenceField[] {
  const leaves = [...new Set(rows.filter(r => !['object', 'record', 'array', 'union'].includes(r.type)).map(r => r.path))];
  const policy = new Map<string, ReferenceArtifact[]>();
  for (const path of jsonOnly) { assert(!policy.has(path), `duplicate policy ${path}`); policy.set(path, []); }
  for (const [artifact, paths] of Object.entries(md)) for (const path of paths) {
    assert(!jsonOnly.includes(path), `conflicting policy ${path}`);
    const prior = policy.get(path) ?? []; assert(!prior.includes(artifact as ReferenceArtifact), `duplicate artifact policy ${path}`); policy.set(path, [...prior, artifact as ReferenceArtifact]);
  }
  assert(leaves.every(path => policy.has(path)) && [...policy.keys()].every(path => leaves.includes(path)), 'missing/orphan export policy');
  return rows.map(row => {
    const direct = policy.get(row.path);
    const artifacts = direct ?? [...new Set(leaves.filter(path => isDescendant(path, row.path)).flatMap(path => policy.get(path) ?? []))];
    return { ...row, exports: [{ artifact: 'blueprint.export.json', mode: 'value' }, ...artifacts.map(artifact => ({ artifact, mode: direct ? 'value' as const : 'descendants' as const }))] };
  });
}
let cached: ReturnType<typeof build> | undefined;
function build() {
  return { id: 'blueprint-schema-fields', title: 'Legacy Blueprint v1 fields (reference only)',
    note: 'Structural input shape; requiredness is within a present container/union branch. Mapping refinements impose additional conditions; see MappingContract. Values in this reference grant no evidence, approval or execution authority. Markdown containers show selected descendants, not the complete object.',
    fields: withReferenceExports(schemaReferenceFields(BlueprintSpecSchema)) };
}
export function blueprintReferenceDetails() {
  if (!cached) {
    cached = build();
    for (const row of cached.fields) {
      if (row.values) Object.freeze(row.values);
      Object.freeze(row.branches); row.exports.forEach(Object.freeze); Object.freeze(row.exports); Object.freeze(row);
    }
    Object.freeze(cached.fields); Object.freeze(cached);
  }
  return structuredClone(cached);
}
