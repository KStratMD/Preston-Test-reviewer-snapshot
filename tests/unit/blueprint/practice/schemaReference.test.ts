import { referenceDetails } from '../../../../src/blueprint/practice/curriculum';
import { z } from 'zod';
import fs from 'node:fs';
import path from 'node:path';
import { BlueprintSpecSchema } from '../../../../src/blueprint/schema/blueprintSpec';
import { schemaReferenceFields, blueprintReferenceDetails, withReferenceExports } from '../../../../src/blueprint/practice/schemaReference';
import { exportBlueprint } from '../../../../src/blueprint/export/exportBlueprint';
import { validateBlueprint } from '../../../../src/blueprint/validate';

type Row = { path: string; [key: string]: unknown };
const fields = (): Row[] => (referenceDetails() as { fields?: Row[] }[]).flatMap(entry => entry.fields ?? []);
describe('S6 current reference omissions', () => {
  it.each([
    ['schemaVersion', { type: 'number', values: [1], optional: false }],
    ['systems[].evidenceLevel', { values: [1, 2, 3, 4, 5, 6] }],
    ['mappings[].fieldMappings[].transformationConfig.type', { type: 'string', ownOptional: false, optional: true }],
    ['mappings[].fieldMappings[].cardinality.orderBy[].direction', { values: ['asc', 'desc'], optional: true }],
    ['mappings[].goldenCases[].expected.fields', { type: 'record', ownOptional: false }],
    ['mappings[].goldenCases[].expected.fields{key}', { type: 'unknown', presence: 'record-value', ownOptional: null }],
    ['proposalInputs.sowSections[]', { exports: [{ artifact: 'blueprint.export.json', mode: 'value' }] }],
    ['metadata.name', { exports: [{ artifact: 'blueprint.export.json', mode: 'value' }, { artifact: 'proposal.md', mode: 'value' }] }],
  ])('describes actual schema field %s', (path, expected) => {
    expect(fields().find(field => field.path === path)).toMatchObject(expected);
  });
  it('retires the stub without inventing aliases in the canonical schema', () => {
    expect(fields().map(field => field.path)).not.toContain('legacy.alias');
  });
});

// Independent oracle expanded from the reviewed schema inventory, not implementation/converter output.
const leafTypes: Record<string, string> = {};
const add = (prefix: string, type: string, names: string[]) => names.forEach(name => { leafTypes[prefix ? `${prefix}.${name}` : name] = type; });
add('', 'number', ['schemaVersion']); add('metadata', 'string', ['id', 'name', 'version', 'customerRef', 'author', 'createdAt', 'evidenceLevel']);
add('goals[]', 'string', ['id', 'statement', 'successCriteria[]']); add('goals[]', 'boolean', ['measurable']);
add('systems[]', 'string', ['id', 'role', 'vendor', 'edition', 'apiVersion', 'authModel']); add('systems[]', 'number', ['evidenceLevel']);
add('integrationPaths[]', 'string', ['id', 'from', 'to', 'owner', 'product', 'squireRole']); add('objects[]', 'string', ['id', 'system', 'apiObject', 'keyFields[]']);
add('ownership[]', 'string', ['entity', 'owner', 'consumers[]', 'conflictPolicy', 'fieldOverrides[].field', 'fieldOverrides[].owner']);
add('mappings[]', 'string', ['id', 'sourceObject', 'targetObject']);
const fm = 'mappings[].fieldMappings[]'; const cfg = `${fm}.transformationConfig`; const card = `${fm}.cardinality`; const gold = 'mappings[].goldenCases[]'; const exp = `${gold}.expected`;
add(fm, 'string', ['sourceField', 'targetField', 'transformationType']); add(fm, 'boolean', ['isRequired']); add(fm, 'unknown', ['defaultValue']);
add(cfg, 'string', ['type', 'fields[]', 'separator', 'lookupTable', 'keyField', 'valueField', 'expression']); add(cfg, 'unknown', ['mappings{key}', 'defaultValue']); add(cfg, 'boolean', ['required']);
add(card, 'string', ['resolution', 'operator', 'separator', 'orderBy[].field', 'orderBy[].direction', 'tieBreak.field', 'tieBreak.direction']);
add(gold, 'string', ['name', 'input.id', 'input.externalId', 'expected.error']); add(gold, 'unknown', ['input.fields{key}', 'input.metadata{key}', 'expected.fields{key}']);
add('', 'unknown', ['transformations[]']); add('exceptions[]', 'string', ['id', 'type', 'description', 'severity', 'disposition']);
add('approvals', 'boolean', ['separationOfDuties']); add('approvals', 'integer', ['requiredApprovers']); add('approvals', 'string', ['roles[]']);
add('dlp', 'string', ['posture', 'sensitiveFields[]']); add('dlp', 'boolean', ['allowPII']);
add('testPlan', 'string', ['fixtureSets[]', 'goldenRecords[]', 'acceptance[]']); add('testPlan', 'integer', ['tolerances.amountMinorUnits']);
add('adapterRequirements[]', 'string', ['system', 'capabilities[]']); add('architecture', 'string', ['summary', 'diagramMermaid']);
add('backlog[]', 'string', ['id', 'title', 'phase']); add('backlog[]', 'number', ['estimateDays']); add('risks[]', 'string', ['id', 'statement', 'mitigation', 'severity']);
add('blockers[]', 'string', ['id', 'statement', 'owner']); add('', 'string', ['openQuestions[]', 'exclusions[]']); add('proposalInputs', 'string', ['phases[]', 'pricingPlaceholder', 'sowSections[]']); add('outcomes[]', 'string', ['id', 'unit', 'verification', 'attributionRule']);
const enums: Record<string, (string | number | boolean)[]> = {
  schemaVersion: [1], 'metadata.evidenceLevel': ['discovery', 'validated', 'approved'], 'systems[].role': ['commerce', 'erp', 'payments', 'fulfillment', 'tax', 'other'], 'systems[].evidenceLevel': [1, 2, 3, 4, 5, 6],
  'integrationPaths[].owner': ['existing_vendor_connector', 'partner_product', 'customer_built', 'ipaas', 'squire'], 'integrationPaths[].squireRole': ['observe_and_propose', 'observe_reconcile_apply', 'own_transport'],
  'ownership[].conflictPolicy': ['source_wins', 'target_wins', 'reject_with_alert', 'merge_field_level', 'queue_for_human'],
  [`${fm}.transformationType`]: ['direct', 'lookup', 'calculation', 'concatenation', 'concatenate', 'split', 'expression', 'conditional'],
  [`${card}.operator`]: ['join', 'sum', 'count', 'min', 'max', 'first_non_null'], [`${card}.orderBy[].direction`]: ['asc', 'desc'], [`${card}.tieBreak.direction`]: ['asc', 'desc'],
  'exceptions[].type': ['missing_in_target', 'missing_in_source', 'duplicate_key', 'amount_mismatch', 'sku_mismatch', 'customer_mismatch', 'tax_mismatch', 'currency_mismatch', 'fulfillment_mismatch', 'refund_mismatch', 'downstream_failure', 'ownership_conflict'],
  'exceptions[].severity': ['low', 'medium', 'high'], 'exceptions[].disposition': ['propose_create', 'propose_correction', 'escalate', 'ignore_with_reason'], 'approvals.separationOfDuties': [true], 'dlp.posture': ['autoRedact', 'block'], 'backlog[].phase': ['discovery', 'prototype', 'sandbox', 'pilot', 'scale'], 'risks[].severity': ['low', 'medium', 'high'],
};
const optional = new Set(['systems[].edition', 'systems[].apiVersion', 'integrationPaths[].product', `${fm}.defaultValue`, cfg, card, ...['fields', 'separator', 'lookupTable', 'keyField', 'valueField', 'expression', 'mappings', 'defaultValue', 'required'].map(n => `${cfg}.${n}`), `${card}.separator`, `${gold}.input.id`, `${gold}.input.externalId`]);
const paths = new Set<string>();
for (const leaf of Object.keys(leafTypes)) {
  for (let i = 0; i < leaf.length; i++) {
    if (leaf[i] === '.') paths.add(leaf.slice(0, i));
    if (leaf.startsWith('[]', i)) { paths.add(leaf.slice(0, i)); paths.add(leaf.slice(0, i + 2)); i++; }
    if (leaf.startsWith('{key}', i)) { paths.add(leaf.slice(0, i)); i += 4; }
  }
  paths.add(leaf);
}
const branch = (p: string) => p.startsWith(`${card}.`) ? [`${card}: resolution=${p === `${card}.operator` || p === `${card}.separator` ? 'aggregate' : 'select_one'}`]
  : p.startsWith(`${exp}.`) ? [`${exp}: ${p.startsWith(`${exp}.fields`) ? 'fields' : 'error'} branch`] : [];
const ancestor = (p: string, parent: string) => p === parent || p.startsWith(`${parent}.`) || p.startsWith(`${parent}[]`) || p.startsWith(`${parent}{key}`);
function expectedRows() {
  return [...paths].flatMap(p => {
    const base = { path: p, type: leafTypes[p] ?? (paths.has(`${p}[]`) ? 'array' : paths.has(`${p}{key}`) ? 'record' : 'object'),
      ownOptional: p.endsWith('{key}') ? null : optional.has(p), optional: [...optional].some(o => ancestor(p, o)), presence: p.endsWith('{key}') ? 'record-value' : p.endsWith('[]') ? 'item' : 'property', branches: branch(p), ...(enums[p] ? { values: enums[p] } : {}) };
    if (p === card || p === exp) return [{ ...base, type: 'union', branches: [] }, ...[p === card ? 'resolution=aggregate' : 'fields branch', p === card ? 'resolution=select_one' : 'error branch'].map(b => ({ ...base, type: 'object', branches: [`${p}: ${b}`] }))];
    if (p === `${card}.resolution`) return ['aggregate', 'select_one'].map(v => ({ ...base, branches: [`${card}: resolution=${v}`], values: [v] }));
    return [base];
  }).sort((a, b) => a.path.localeCompare(b.path, 'en') || a.branches.join('|').localeCompare(b.branches.join('|'), 'en'));
}

it('matches every independently inventoried path/type/typed-enum/branch/optionality fact', () => {
  const actual = blueprintReferenceDetails().fields.map(({ exports: _exports, ...row }) => row);
  expect(actual).toEqual(expectedRows()); expect(actual).toHaveLength(175);
  const roots = actual.filter(r => !/[.\[{]/.test(r.path)); expect(roots).toHaveLength(22);
});

it('propagates optional ancestors while record keys remain conditional and empty records are valid', () => {
  const Expected = BlueprintSpecSchema.shape.mappings.element.shape.goldenCases.element.shape.expected;
  for (const value of [{ fields: {} }, { fields: { present: 'synthetic' } }, { error: 'synthetic error' }]) expect(Expected.safeParse(value).success).toBe(true);
  expect(Expected.safeParse({}).success).toBe(false);
  const rows = schemaReferenceFields(z.object({ parent: z.object({ child: z.string(), map: z.record(z.string(), z.unknown()) }).strict().optional(), required: z.object({ maybe: z.string().optional() }).strict() }).strict());
  expect(rows.find(r => r.path === 'parent.child')).toMatchObject({ ownOptional: false, optional: true });
  expect(rows.find(r => r.path === 'parent.map{key}')).toMatchObject({ ownOptional: null, optional: true, presence: 'record-value' });
  expect(rows.find(r => r.path === 'required.maybe')).toMatchObject({ ownOptional: true, optional: true });
});

it.each([
  z.any(), z.date(), z.promise(z.string()), z.lazy(() => z.string()), z.string().nullable(), z.string().default('default'), z.string().transform(s => s.length), z.coerce.number(),
])('fails closed for an unsupported or erased input node', unsupported => {
  expect(() => schemaReferenceFields(z.object({ unsupported }).strict())).toThrow();
});
const coercions = [{ kind: 'string', schema: z.coerce.string() }, { kind: 'number', schema: z.coerce.number() }, { kind: 'boolean', schema: z.coerce.boolean() }];
const wrappers: { wrapper: string; wrap(value: z.ZodType): z.ZodType }[] = [
  { wrapper: 'direct', wrap: value => z.object({ value }).strict() },
  { wrapper: 'optional', wrap: value => z.object({ value: value.optional() }).strict() },
  { wrapper: 'array', wrap: value => z.object({ value: z.array(value) }).strict() },
  { wrapper: 'record', wrap: value => z.object({ value: z.record(z.string(), value) }).strict() },
  { wrapper: 'union', wrap: value => z.object({ value: z.union([z.literal('plain'), value]) }).strict() },
  { wrapper: 'combined', wrap: value => z.object({ value: z.array(z.record(z.string(), z.union([z.literal('plain'), value.optional()]))) }).strict() },
];
it.each(coercions.flatMap(c => wrappers.map(w => ({ ...c, ...w }))))('coercion refusal $kind/$wrapper', ({ schema, wrap }) => {
  expect(() => schemaReferenceFields(wrap(schema))).toThrow('coercion');
});
it('ordinary primitives and optional refinements stay accepted without evaluating callbacks', () => {
  const callback = jest.fn(() => { throw new Error('refinements must not execute'); });
  const rows = schemaReferenceFields(z.object({ string: z.string(), number: z.number(), boolean: z.boolean(),
    optString: z.string().refine(callback).optional(), optNumber: z.number().refine(callback).optional(), optBoolean: z.boolean().refine(callback).optional() }).strict());
  expect(rows).toHaveLength(6); expect(callback).not.toHaveBeenCalled();
  expect(rows.filter(r => r.optional).map(r => r.type).sort()).toEqual(['boolean', 'number', 'string']);
});
it('fails closed on bounds, conflicting branches and missing/orphan export policy', () => {
  expect(() => schemaReferenceFields(z.object({ ['x'.repeat(513)]: z.string() }).strict())).toThrow('bound');
  expect(() => schemaReferenceFields(z.object(Object.fromEntries(Array.from({ length: 513 }, (_, i) => [`field${i}`, z.string()]))).strict())).toThrow('bound');
  let deep: z.ZodType = z.string(); for (let i = 0; i < 34; i++) deep = z.object({ next: deep }).strict(); expect(() => schemaReferenceFields(deep)).toThrow('bound');
  expect(() => schemaReferenceFields(z.object({ v: z.union([z.object({ a: z.string() }).strict(), z.object({ a: z.number() }).strict()]) }).strict())).toThrow('duplicate/conflicting');
  const rows = schemaReferenceFields(BlueprintSpecSchema); expect(() => withReferenceExports(rows.filter(r => r.path !== 'schemaVersion'))).toThrow('policy');
  expect(() => withReferenceExports([...rows, { ...rows[0], path: 'unreviewed', type: 'string' }])).toThrow('policy');
  expect(schemaReferenceFields(z.object({ newField: z.string() }).strict()).map(r => r.path)).toEqual(['newField']);
});
it('is deterministic and defensive without mutating canonical schema behavior', () => {
  const first = blueprintReferenceDetails(); const expected = structuredClone(first); first.fields[0].path = 'poison'; first.fields.push(first.fields[0]); expect(blueprintReferenceDetails()).toEqual(expected);
  expect(schemaReferenceFields(BlueprintSpecSchema)).toEqual(schemaReferenceFields(BlueprintSpecSchema));
});
it('tracks actual added fields, enum changes and optionality changes without silently classifying new exports', () => {
  const extra = schemaReferenceFields(BlueprintSpecSchema.extend({ newField: z.boolean() }));
  expect(extra.find(r => r.path === 'newField')).toMatchObject({ type: 'boolean', ownOptional: false });
  expect(() => withReferenceExports(extra)).toThrow('policy');
  const changed = BlueprintSpecSchema.extend({ metadata: BlueprintSpecSchema.shape.metadata.extend({ name: z.string().optional(), evidenceLevel: z.enum(['changed']) }) });
  const facts = schemaReferenceFields(changed);
  expect(facts.find(r => r.path === 'metadata.name')).toMatchObject({ ownOptional: true, optional: true });
  expect(facts.find(r => r.path === 'metadata.evidenceLevel')?.values).toEqual(['changed']);
  expect(blueprintReferenceDetails().fields.find(r => r.path === 'metadata.evidenceLevel')?.values).toEqual(['discovery', 'validated', 'approved']);
});
it('rejects unreviewed structural keywords and real schema cycles', () => {
  expect(() => schemaReferenceFields(z.object({ value: z.string().email() }).strict())).toThrow('unsupported keyword format');
  const cyclic: z.ZodType = z.lazy(() => z.object({ next: cyclic }).strict());
  expect(() => schemaReferenceFields(z.object({ cyclic }).strict())).toThrow();
});

// Visibility oracle is separately authored; direct writer controls below check it empirically.
const shown: Record<string, string[]> = {};
const show = (artifact: string, prefix: string, names: string[]) => names.forEach(n => { const p = prefix ? `${prefix}.${n}` : n; shown[p] = [...(shown[p] ?? []), artifact]; });
const P = 'proposal.md', C = 'control-matrix.md', B = 'backlog.md', T = 'test-plan.md';
show(P, '', ['schemaVersion', 'openQuestions[]', 'exclusions[]']); show(P, 'metadata', ['name', 'version', 'evidenceLevel']); show(P, 'goals[]', ['statement', 'successCriteria[]']);
show(P, 'systems[]', ['id', 'role', 'vendor', 'apiVersion', 'authModel', 'evidenceLevel']); show(P, 'integrationPaths[]', ['id', 'from', 'to', 'owner', 'squireRole']); show(P, 'ownership[]', ['entity', 'owner', 'consumers[]', 'conflictPolicy']);
for (const artifact of [P, C]) show(artifact, 'approvals', ['separationOfDuties', 'requiredApprovers', 'roles[]']);
show(P, 'exceptions[]', ['type', 'severity', 'disposition', 'description']); show(P, 'architecture', ['summary', 'diagramMermaid']); show(P, 'proposalInputs', ['phases[]', 'pricingPlaceholder']); show(P, 'risks[]', ['statement', 'severity', 'mitigation']); show(P, 'outcomes[]', ['unit', 'verification', 'attributionRule']);
show(C, 'dlp', ['posture', 'allowPII', 'sensitiveFields[]']); show(B, 'backlog[]', ['id', 'phase', 'title', 'estimateDays']); show(T, 'testPlan', ['fixtureSets[]', 'goldenRecords[]', 'acceptance[]', 'tolerances.amountMinorUnits']);
it('classifies every exact leaf and partial container against the independent visibility inventory', () => {
  for (const row of blueprintReferenceDetails().fields) {
    const leaf = Object.hasOwn(leafTypes, row.path);
    const projected = leaf ? shown[row.path] ?? [] : [...new Set(Object.keys(leafTypes).filter(p => p !== row.path && ancestor(p, row.path)).flatMap(p => shown[p] ?? []))];
    expect(row.exports).toEqual([{ artifact: 'blueprint.export.json', mode: 'value' }, ...[P, B, C, T].filter(a => projected.includes(a)).map(artifact => ({ artifact, mode: leaf ? 'value' : 'descendants' }))]);
  }
});
const fullSpec = () => BlueprintSpecSchema.parse({
  schemaVersion: 1, metadata: { id: 'bpS6', name: 'S6_NAME', version: '1.0.0', customerRef: 'S6_REF', author: 'S6_AUTHOR', createdAt: '2026-11-15T12:00:00Z', evidenceLevel: 'discovery' },
  goals: [{ id: 'goal', statement: 'S6_GOAL', successCriteria: ['S6_SUCCESS'], measurable: true }],
  systems: [{ id: 'shop', role: 'commerce', vendor: 'S6_SHOP', edition: 'S6_EDITION', apiVersion: 'S6_API', authModel: 'S6_AUTH', evidenceLevel: 1 }, { id: 'erp', role: 'erp', vendor: 'S6_ERP', authModel: 'oauth', evidenceLevel: 1 }],
  integrationPaths: [{ id: 'path', from: 'shop', to: 'erp', owner: 'partner_product', product: 'S6_PRODUCT', squireRole: 'observe_and_propose' }],
  objects: [{ id: 'order', system: 'shop', apiObject: 'Order', keyFields: ['value'] }, { id: 'salesorder', system: 'erp', apiObject: 'SalesOrder', keyFields: ['value'] }],
  ownership: [{ entity: 'salesorder', owner: 'erp', consumers: ['shop'], conflictPolicy: 'source_wins', fieldOverrides: [{ field: 'S6_FIELD', owner: 'shop' }] }],
  mappings: ['aggregate', 'select_one'].map((resolution, i) => ({ id: `map${i}`, sourceObject: 'order', targetObject: 'salesorder', fieldMappings: [{ sourceField: 'value', targetField: 'value', transformationType: 'direct', isRequired: true, defaultValue: 'S6_DEFAULT',
    transformationConfig: { type: 'direct', fields: ['value'], separator: 'S6_SEP', lookupTable: 'table', keyField: 'key', valueField: 'value', expression: 'VALUE', mappings: { sample: 'S6_LOOKUP' }, defaultValue: 'S6_LOOKUP_DEFAULT', required: true },
    cardinality: resolution === 'aggregate' ? { resolution: 'aggregate', operator: 'join', separator: 'S6_JOIN' } : { resolution: 'select_one', orderBy: [{ field: 'value', direction: 'asc' }], tieBreak: { field: 'value', direction: 'asc' } } }],
    goldenCases: [{ name: 'S6_PASS', input: { id: 'S6_ID', externalId: 'S6_EXT', fields: { value: 'x' }, metadata: { sample: 'S6_META' } }, expected: { fields: { value: 'x' } } }, { name: 'S6_ERROR', input: { fields: {}, metadata: {} }, expected: { error: 'S6_ERR' } }] })),
  transformations: ['S6_TRANSFORMATION'], exceptions: [{ id: 'ex', type: 'missing_in_target', description: 'S6_EXCEPTION', severity: 'low', disposition: 'propose_create' }],
  approvals: { separationOfDuties: true, requiredApprovers: 1, roles: ['S6_APPROVER'] }, dlp: { posture: 'autoRedact', sensitiveFields: ['S6_SENSITIVE'], allowPII: false },
  testPlan: { fixtureSets: ['S6_FIXTURE'], goldenRecords: ['S6_GOLDEN'], acceptance: ['S6_ACCEPTANCE'], tolerances: { amountMinorUnits: 0 } },
  adapterRequirements: [{ system: 'erp', capabilities: ['S6_CAPABILITY'] }], architecture: { summary: 'S6_ARCH', diagramMermaid: 'graph LR; S6A-->S6B' },
  backlog: [{ id: 'task', title: 'S6_TASK', phase: 'discovery', estimateDays: 1 }], risks: [{ id: 'risk', statement: 'S6_RISK', mitigation: 'S6_MITIGATION', severity: 'low' }], blockers: [{ id: 'blocker', statement: 'S6_BLOCKER', owner: 'S6_OWNER' }],
  openQuestions: ['S6_OPEN'], exclusions: ['S6_EXCLUSION'], proposalInputs: { phases: ['S6_PHASE'], pricingPlaceholder: 'S6_PRICE', sowSections: ['S6_SOW_JSON_ONLY'] }, outcomes: [{ id: 'outcome', unit: 'S6_UNIT', verification: 'S6_VERIFICATION', attributionRule: 'S6_ATTRIBUTION' }],
});
type Spec = ReturnType<typeof fullSpec>;
function location(spec: Spec, field: string): { parent: Record<string, unknown> | unknown[]; key: string | number } {
  const segments = field.replace(/\[\]/g, '.@item').replace(/\{key\}/g, '.@key').split('.');
  let value: unknown = spec;
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i]; let key: string | number = segment;
    if (segment === '@item') key = segments[i - 1] === 'mappings' && /orderBy|tieBreak/.test(field) ? 1 : segments[i - 1] === 'goldenCases' && field.endsWith('expected.error') ? 1 : 0;
    if (segment === '@key') key = Object.keys(value as Record<string, unknown>)[0];
    if (i === segments.length - 1) return { parent: value as Record<string, unknown>, key };
    value = (value as Record<string, unknown>)[key];
  }
  throw new Error('empty path');
}
function change(spec: Spec, field: string, value: unknown) { const loc = location(spec, field); (loc.parent as Record<string, unknown>)[loc.key] = value; }
let validation: Awaited<ReturnType<typeof validateBlueprint>>;
beforeAll(async () => { validation = await validateBlueprint(fullSpec()); });
function write(spec: Spec) { return exportBlueprint(spec, validation, [], { contentHash: validation.hash ?? '', headSha: 'local', reviewStateHash: null, registryHash: 'S6-synthetic', derivedAt: '2026-11-15T12:00:00Z' }, null, { exportedAt: '2026-11-15T12:00:00Z' }); }
describe('actual five writers with fixed context isolate direct projection, not derived validation changes', () => {
  it.each(Object.entries(leafTypes).filter(([field]) => !['schemaVersion', 'approvals.separationOfDuties', `${card}.resolution`].includes(field)))('%s', (field, type) => {
    const a = fullSpec();
    if (field === `${card}.operator`) { a.mappings[0].fieldMappings[0].cardinality = { resolution: 'aggregate', operator: 'sum' }; }
    const loc = location(a, field); const old = (loc.parent as Record<string, unknown>)[loc.key];
    const alternatives = enums[field]; const next = alternatives ? alternatives.find(v => v !== old && (field !== `${card}.operator` || v !== 'join')) : field === 'metadata.version' ? '2.0.0' : type === 'boolean' ? !old : ['number', 'integer'].includes(type) ? Number(old) + 1 : 'S6_CHANGED';
    expect(next).toBeDefined(); const b = structuredClone(a); change(b, field, next);
    BlueprintSpecSchema.parse(a); BlueprintSpecSchema.parse(b);
    const first = write(a), second = write(b); expect(JSON.parse(first['blueprint.export.json']).spec).toEqual(a); expect(JSON.parse(second['blueprint.export.json']).spec).toEqual(b);
    for (const artifact of [P, B, C, T] as const) {
      if ((shown[field] ?? []).includes(artifact)) expect(second[artifact]).not.toEqual(first[artifact]);
      else expect(second[artifact]).toEqual(first[artifact]);
    }
  });
  it('pins singleton literals to labeled output and actual source rather than invalid alternatives', () => {
    const artifacts = write(fullSpec()); const json = JSON.parse(artifacts['blueprint.export.json']);
    expect(json.spec.schemaVersion).toBe(1); expect(json.spec.approvals.separationOfDuties).toBe(true);
    expect(artifacts[P]).toContain('Version 1.0.0 · schema 1 · evidence discovery'); expect(artifacts[P]).toContain('Separation of duties: true.'); expect(artifacts[C]).toContain('| Separation of duties | true |');
    expect(json.spec.mappings.map((m: { fieldMappings: { cardinality: { resolution: string } }[] }) => m.fieldMappings[0].cardinality.resolution)).toEqual(['aggregate', 'select_one']);
    const source = fs.readFileSync(path.join(process.cwd(), 'src/blueprint/export/exportBlueprint.ts'), 'utf8'); expect(source).toContain('${spec.schemaVersion}'); expect(source).toContain('String(spec.approvals.separationOfDuties)');
    expect(artifacts[P]).not.toContain('S6_SOW_JSON_ONLY');
  });
});
