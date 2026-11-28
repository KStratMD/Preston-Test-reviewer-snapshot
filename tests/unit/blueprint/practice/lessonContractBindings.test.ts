import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import { main } from '../../../../src/cli/blueprint';
import { REGISTRY_PATH } from '../../../../src/blueprint/approvals';
import { isBlueprintPath } from '../../../../src/blueprint/freshness';
import { runLegacyEventOutcome, runLegacyStatus } from '../../../../src/blueprint/practice/legacySimulation';
import { BlueprintSpecSchema } from '../../../../src/blueprint/schema/blueprintSpec';
import { FieldMappingSchema, validateMappingSet, DECLARED_ONLY_TRANSFORMATIONS, type FieldMapping } from '../../../../src/domain/mapping/MappingContract';
import { TransformationKernel } from '../../../../src/domain/mapping/TransformationKernel';
import { silentTransformationLogger } from '../../../../src/domain/mapping/TransformationLogger';
import { fixture } from '../helpers';

const direct: FieldMapping = { sourceField: 'value', targetField: 'target', transformationType: 'direct', isRequired: false };
const lookup: FieldMapping = { ...direct, transformationType: 'lookup', transformationConfig: { type: 'lookup', lookupTable: 'codes', mappings: { A: 'Alpha' } } };
const calculation: FieldMapping = { ...direct, transformationType: 'calculation', transformationConfig: { type: 'calculation', expression: 'VALUE * 2' } };
const concatenation: FieldMapping = { ...direct, transformationType: 'concatenation', transformationConfig: { type: 'concatenation', fields: ['first', 'middle', 'last'], separator: ' ' } };
type MappingCase = { name: string; fields: Record<string, unknown>; mapping: FieldMapping; expected?: Record<string, unknown>; error?: string };
const CASES: MappingCase[] = [
  { name: 'optional direct omission', fields: {}, mapping: direct, expected: {} },
  { name: 'required direct omission', fields: {}, mapping: { ...direct, isRequired: true }, error: 'Required source field value is missing' },
  { name: 'required direct zero default', fields: {}, mapping: { ...direct, isRequired: true, defaultValue: 0 }, expected: { target: 0 } },
  { name: 'lookup source default', fields: {}, mapping: { ...lookup, defaultValue: 'A' }, expected: { target: 'Alpha' } },
  { name: 'lookup miss default', fields: { value: 'B' }, mapping: { ...lookup, transformationConfig: { ...lookup.transformationConfig, type: 'lookup', defaultValue: 'Fallback' } }, expected: { target: 'Fallback' } },
  { name: 'required lookup miss', fields: { value: 'B' }, mapping: { ...lookup, transformationConfig: { ...lookup.transformationConfig, type: 'lookup', required: true } }, error: 'Lookup value not found' },
  { name: 'unresolvable lookup table', fields: { value: 'B' }, mapping: { ...lookup, transformationConfig: { type: 'lookup', lookupTable: 'unresolved-s4b-table' } }, error: 'cannot be resolved' },
  { name: 'calculation literal output', fields: { value: 3 }, mapping: calculation, expected: { target: 6 } },
  { name: 'calculation does not use source default', fields: {}, mapping: { ...calculation, defaultValue: 3 }, error: 'value is missing' },
  { name: 'unknown calculation identifier', fields: { value: 3 }, mapping: { ...calculation, transformationConfig: { type: 'calculation', expression: 'VALUE + absent' } }, error: "unknown identifier 'absent'" },
  { name: 'concatenation skips absent fields', fields: { first: 'Ada', last: 'Lovelace' }, mapping: concatenation, expected: { target: 'Ada Lovelace' } },
  { name: 'optional empty concatenation ignores source default', fields: {}, mapping: { ...concatenation, defaultValue: 'not-used' }, expected: { target: '' } },
  { name: 'required empty concatenation', fields: {}, mapping: { ...concatenation, isRequired: true }, error: 'Required field target is missing or empty' },
];

describe('S4b real mapping and schema bindings', () => {
  it.each(CASES)('$name', async ({ fields, mapping, expected, error }) => {
    const result = new TransformationKernel(silentTransformationLogger).transformRecord({ id: 's4b-synthetic', fields, metadata: {} }, [mapping], []);
    if (error) await expect(result).rejects.toThrow(error);
    else await expect(result).resolves.toEqual(expected);
  });

  it('distinguishes normalized collision from a literal dotted-key path', () => {
    expect(validateMappingSet([{ ...direct, targetField: 'a.b' }, { ...direct, targetField: 'a[b]' }])).toMatchObject({ ok: false, mappings: [] });
    expect(validateMappingSet([{ ...direct, targetField: 'a["b.c"]' }, { ...direct, targetField: 'a.b.c' }])).toMatchObject({ ok: true });
    for (const segment of ['__proto__', 'constructor', 'prototype']) for (const property of ['sourceField', 'targetField']) {
      expect(validateMappingSet([{ ...direct, [property]: `safe.${segment}.value` }])).toMatchObject({ ok: false, mappings: [] });
    }
  });

  it.each(DECLARED_ONLY_TRANSFORMATIONS)('refuses optional missing-source declared-only %s', async transformationType => {
    const mapping: FieldMapping = { ...direct, transformationType };
    expect(validateMappingSet([mapping])).toMatchObject({ ok: false, mappings: [] });
    await expect(new TransformationKernel(silentTransformationLogger).transformRecord({ fields: {}, metadata: {} }, [mapping], [])).rejects.toThrow('not executable');
  });

  it('schema-checks all cardinality variants while leaving array values unresolved by the golden kernel', async () => {
    for (const operator of ['join', 'sum', 'count', 'min', 'max', 'first_non_null']) {
      const cardinality = { resolution: 'aggregate', operator, ...(operator === 'join' ? { separator: ', ' } : {}) };
      expect(FieldMappingSchema.safeParse({ ...direct, cardinality }).success).toBe(true);
      if (operator !== 'join') expect(FieldMappingSchema.safeParse({ ...direct, cardinality: { ...cardinality, separator: ', ' } }).success).toBe(false);
    }
    expect(FieldMappingSchema.safeParse({ ...direct, cardinality: { resolution: 'aggregate', operator: 'join' } }).success).toBe(false);
    const select = { resolution: 'select_one', orderBy: [{ field: 'rank', direction: 'asc' }], tieBreak: { field: 'id', direction: 'desc' } };
    expect(FieldMappingSchema.safeParse({ ...direct, cardinality: select }).success).toBe(true);
    expect(FieldMappingSchema.safeParse({ ...direct, cardinality: { ...select, orderBy: [] } }).success).toBe(false);
    expect(FieldMappingSchema.safeParse({ ...direct, cardinality: { resolution: 'select_one', orderBy: select.orderBy } }).success).toBe(false);
    for (const cardinality of [{ resolution: 'aggregate', operator: 'sum' }, select]) {
      const mapping = FieldMappingSchema.parse({ ...direct, cardinality });
      await expect(new TransformationKernel(silentTransformationLogger).transformRecord({ fields: { value: [2, 1] }, metadata: {} }, [mapping], [])).resolves.toEqual({ target: [2, 1] });
    }
  });
});

describe('S4b real CLI validate/usage return branches with guarded synthetic filesystem data', () => {
  it.each(['valid', 'bad-golden', 'invalid-schema', 'usage'] as const)('%s never reads a real registry or credential', async kind => {
    // Prepare all source fixtures before guarding filesystem calls. No verifier command is called.
    const source = BlueprintSpecSchema.parse(fixture());
    const badGolden = structuredClone(source); badGolden.mappings[0].goldenCases[0].expected = { fields: { deliberatelyWrong: 'S4b fixture' } };
    const inputs = new Map([
      [path.resolve('__s4b_valid__.json'), JSON.stringify(source)],
      [path.resolve('__s4b_bad_golden__.json'), JSON.stringify(badGolden)],
      [path.resolve('__s4b_invalid_schema__.json'), JSON.stringify({ ...source, schemaVersion: '1' })],
    ]);
    const input = kind === 'valid' ? path.resolve('__s4b_valid__.json') : kind === 'bad-golden' ? path.resolve('__s4b_bad_golden__.json') : path.resolve('__s4b_invalid_schema__.json');
    const registryPath = path.resolve(REGISTRY_PATH); const unexpected: { operation: string; file: string }[] = [];
    const reject = (operation: string, file: unknown): never => { unexpected.push({ operation, file: String(file) }); throw new Error('unexpected S4b filesystem call'); };
    const out = jest.spyOn(console, 'log').mockImplementation(() => {});
    const err = jest.spyOn(console, 'error').mockImplementation(() => {});
    const exists = jest.spyOn(fs, 'existsSync').mockImplementation(file => inputs.has(String(file)) ? true : reject('existsSync', file));
    const stat = jest.spyOn(fs, 'statSync').mockImplementation(file => inputs.has(String(file)) ? { isFile: () => true } as fs.Stats : reject('statSync', file));
    const read = jest.spyOn(fs, 'readFileSync').mockImplementation(file => {
      if (String(file) === registryPath) return JSON.stringify({ approvers: [] });
      const value = inputs.get(String(file)); return value === undefined ? reject('readFileSync', file) : value;
    });
    try {
      const code = await main(kind === 'usage' ? ['s4b-unknown-command'] : ['validate', input]);
      expect(unexpected).toEqual([]);
      if (kind === 'usage') {
        expect(code).toBe(2); expect(err.mock.calls.flat().join(' ')).toContain('Expected validate, export');
      } else {
        const diagnostic = JSON.parse(String(out.mock.calls[0]?.[0]));
        if (kind === 'invalid-schema') {
          expect(code).toBe(1); expect(diagnostic).toMatchObject({ ok: false, executable: false });
          expect(diagnostic.issues).toEqual(expect.arrayContaining([expect.stringContaining('schemaVersion:')]));
        } else {
          expect(code).toBe(0); expect(diagnostic).toMatchObject({ ok: true, executable: false });
          if (kind === 'bad-golden') expect(diagnostic.reasons).toEqual(expect.arrayContaining([expect.stringContaining('output mismatch')]));
        }
      }
      expect(unexpected).toEqual([]);
    } finally { read.mockRestore(); stat.mockRestore(); exists.mockRestore(); err.mockRestore(); out.mockRestore(); }
  });
});

type RunDefaults = { run?: { 'working-directory'?: string } };
type WorkflowStep = { uses?: string; with?: Record<string, unknown>; run?: string; 'working-directory'?: string };
type Workflow = { defaults?: RunDefaults; jobs: Record<string, { defaults?: RunDefaults; steps: WorkflowStep[] }> };
function untrustedExecution(workflow: Workflow): string[] {
  const job = workflow.jobs.verify; const issues: string[] = [];
  for (const step of job.steps.filter(entry => entry.run)) {
    const cwd = step['working-directory'] ?? job.defaults?.run?.['working-directory'] ?? workflow.defaults?.run?.['working-directory'] ?? '.';
    if (!['.', './', '${{ github.workspace }}'].includes(cwd)) issues.push(`untrusted working-directory ${cwd}`);
    if (/\bcd\s+["']?(?:\.\/)?pr\b|--(?:prefix|dir)\s+["']?(?:\.\/)?pr\b/.test(step.run ?? '')) issues.push('head-code command');
  }
  return issues;
}

describe('S4b namespace and trusted workflow source bindings', () => {
  // These namespace candidates are virtual inputs, not filesystem references.
  const blueprintNamespace = ['docs', 'blueprints'].join('/');
  it.each([
    [`${blueprintNamespace}/demo.json`, true], [`${blueprintNamespace}/nested/demo.json`, true], [['docs', 'other', 'demo.json'].join('/'), false],
    [`${blueprintNamespace}/../demo.json`, false], [`${blueprintNamespace}//demo.json`, false], ['docs\\blueprints\\demo.json', false],
    [`${blueprintNamespace}/demo.JSON`, false], [`${blueprintNamespace}/bad\n.json`, false],
  ] as const)('namespace %s is %s', (file, expected) => expect(isBlueprintPath(file)).toBe(expected));

  it('reads the shipped YAML and enforces actual workflow/job/step working-directory precedence', () => {
    const workflow = yaml.load(fs.readFileSync('.github/workflows/blueprint-verify.yml', 'utf8')) as Workflow;
    const steps = workflow.jobs.verify.steps; const checkouts = steps.filter(step => step.uses?.startsWith('actions/checkout@'));
    expect(checkouts).toHaveLength(2);
    expect(checkouts[0].with?.ref).toBe('${{ needs.resolve.outputs.base_sha }}');
    expect(checkouts[1].with).toMatchObject({ ref: '${{ needs.resolve.outputs.head_sha }}', path: 'pr' });
    const install = steps.findIndex(step => step.run?.includes('npm ci'));
    expect(install).toBeGreaterThan(steps.indexOf(checkouts[0])); expect(install).toBeLessThan(steps.indexOf(checkouts[1]));
    expect(steps.findIndex(step => step.run?.includes('blueprint:verify-and-validate'))).toBeGreaterThan(steps.indexOf(checkouts[1]));
    expect(untrustedExecution(workflow)).toEqual([]);
    const global = structuredClone(workflow); global.defaults = { run: { 'working-directory': 'pr' } };
    expect(untrustedExecution(global).length).toBeGreaterThan(0);
    const job = structuredClone(workflow); job.jobs.verify.defaults = { run: { 'working-directory': 'pr' } };
    expect(untrustedExecution(job).length).toBeGreaterThan(0);
    const step = structuredClone(workflow); step.jobs.verify.steps[install]['working-directory'] = 'pr';
    expect(untrustedExecution(step).length).toBeGreaterThan(0);
    const overridden = structuredClone(workflow); overridden.defaults = { run: { 'working-directory': 'pr' } }; overridden.jobs.verify.defaults = { run: { 'working-directory': '.' } };
    expect(untrustedExecution(overridden)).toEqual([]);
  });

  it.each(['missing', 'removed', 'renamed-out'] as const)('%s producer success is not a consumer envelope', async event => {
    const status = runLegacyStatus(event); expect(status).toMatchObject({ state: 'success', reason: 'no_blueprint', executable: false });
    expect(status).not.toHaveProperty('envelope');
    expect(await runLegacyEventOutcome(event)).toMatchObject({ freshness: 'blueprint_not_in_pull', executable: false });
  });
  it('keeps open recorded-base registry distinct from merged current canonical registry', async () => {
    expect(await runLegacyEventOutcome('open-base-tip-revocation')).toMatchObject({ freshness: 'fresh' });
    expect(await runLegacyEventOutcome('merged-revocation')).toMatchObject({ freshness: 'not_executable' });
  });
});
