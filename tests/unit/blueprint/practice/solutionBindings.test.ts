import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { audienceProjectionDigest, projectBaseline } from '../../../../src/blueprint/engagement/packages/projection';
import * as generation from '../../../../src/blueprint/engagement/packages/generate';
import { projectToV1, roundTripCheck } from '../../../../src/blueprint/engagement/interchange/v1Projection';
import { deriveReadiness, mappingDesignDigest } from '../../../../src/blueprint/engagement/readiness';
import { projectTechnicalContract } from '../../../../src/blueprint/engagement/contract';
import { RECORD_TYPES, listRecords } from '../../../../src/blueprint/engagement/records';
import type { EngagementDocument } from '../../../../src/blueprint/engagement/document';
import { assessTask } from '../../../../src/blueprint/practice/grader';
import { parseScenario } from '../../../../src/blueprint/practice/scenario';
import * as legacy from '../../../../src/blueprint/practice/legacyExports';
import * as compute from './curriculumCompute';
import { Author, correct, createdIds, emptyEvidence, type Solved } from './curriculumAuthoring';
import { ALL_SCENARIOS, built } from './curriculumRegistry';
import { SOLUTIONS, type Binding, type Expected } from './solutionManifest';

jest.setTimeout(60000);
const entries = Object.entries(SOLUTIONS).flatMap(([scenario, tasks]) => Object.entries(tasks).map(([task, binding]) => ({ scenario, task, binding })));
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
function at(value: unknown, dotted: string): unknown { return dotted.split('.').reduce<unknown>((v, key) => object(v) || Array.isArray(v) ? (v as Record<string, unknown>)[key] : undefined, value); }
function ensure(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
function same(a: unknown, b: unknown, message: string) { ensure(isDeepStrictEqual(a, b), `${message}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`); }
interface Context { before: EngagementDocument; after: EngagementDocument; refs: Map<string, string> }
function resolve(expected: Expected, ctx: Context): unknown {
  if (!object(expected)) return expected;
  if (typeof expected.$ref === 'string') { const id = ctx.refs.get(expected.$ref); ensure(id, `unknown semantic reference ${expected.$ref}`); return id; }
  if (typeof expected.$before === 'string') { const before = at(ctx.before, expected.$before); ensure(object(before) && object(expected.$patch), 'invalid preserved-input merge'); return { ...before, ...expected.$patch }; }
  if (Array.isArray(expected.$link)) {
    const [kind, from, to] = expected.$link; const found = ctx.before.links.filter(l => l.kind === kind && l.from.id === ctx.refs.get(String(from)) && l.to.id === ctx.refs.get(String(to)));
    ensure(found.length === 1, 'expected exactly one semantic link'); return found[0].id;
  }
  if (typeof expected.$audienceDigest === 'string') { const baseline = ctx.after.history.baselines.find(b => b.id === ctx.refs.get(String(expected.$audienceDigest))); ensure(baseline, 'missing recorded baseline'); return audienceProjectionDigest(projectBaseline(baseline, 'external_review')); }
  if (typeof expected.$renameGolden === 'string') return ctx.before.technical.mappings[0].goldenCases.map((g, i) => i === 1 ? { ...g, name: expected.$renameGolden } : g);
  return expected;
}
function match(actual: unknown, expected: Expected, ctx: Context, location = 'command'): void {
  if (object(expected) && expected.$nonblank === true) { ensure(typeof actual === 'string' && actual.trim().length > 0, `${location} needs substantive text`); return; }
  const resolved = resolve(expected, ctx);
  if (resolved !== expected) { match(actual, resolved as Expected, ctx, location); return; }
  if (Array.isArray(expected)) { ensure(Array.isArray(actual), `${location} not an array`); same(actual.length, expected.length, `${location} length`); expected.forEach((v, i) => match(actual[i], v, ctx, `${location}.${i}`)); return; }
  if (object(expected)) { ensure(object(actual), `${location} not an object`); same(Object.keys(actual).sort(), Object.keys(expected).sort(), `${location} fields`); for (const [key, value] of Object.entries(expected)) match(actual[key], value, ctx, `${location}.${key}`); return; }
  same(actual, expected, location);
}
function validate(binding: Binding, actualSteps = binding.steps) {
  same(actualSteps, binding.steps, 'solution prose');
  const bound = new Set<number>();
  const owns = (step: number) => { ensure(Number.isInteger(step) && step >= 1 && step <= binding.steps.length, 'foreign or absent solution step'); bound.add(step); };
  for (const operation of binding.operations) {
    owns(operation.step);
    if (operation.fields) {
      ensure(object(operation.command.patch), 'split operation needs patch');
      same(Object.keys(operation.fields).sort(), Object.keys(operation.command.patch).map(k => `patch.${k}`).sort(), 'every explicit patch field needs one step');
      Object.values(operation.fields).forEach(owns);
    }
  }
  for (const item of [...binding.compute, ...binding.observations, ...binding.events]) owns(item.step);
  for (let step = 1; step <= binding.steps.length; step++) ensure(bound.has(step), `unbound solution step ${step}`);
  for (const item of binding.observations) ensure(item.targets.length > 0, 'empty observation');
  for (const item of binding.events) ensure(item.activity && item.event && item.choice && item.verdict, 'empty event binding');
  same(new Set(binding.events.map(e => `${e.activity}:${e.event}`)).size, binding.events.length, 'duplicate event ownership');
}
function matchOperations(binding: Binding, commands: Record<string, unknown>[], ctx: Context, task: string) {
  same(commands.length, binding.operations.length, 'unbound or missing canonical operation');
  const counts = new Map<string, number>(); const idsAfter = new Set(createdIds(ctx.after).map(([type, id]) => `${type}:${id}`));
  commands.forEach((recorded, index) => {
    const { created, ...command } = recorded;
    ensure(Array.isArray(created), 'recorder creation metadata missing');
    match(command, binding.operations[index].command, ctx);
    for (const value of created) {
      ensure(Array.isArray(value) && value.length === 2, 'invalid creation pair'); const [type, id] = value as [string, string];
      ensure(idsAfter.has(`${type}:${id}`), 'recorder ID absent from real document');
      const ordinal = counts.get(type) ?? 0; counts.set(type, ordinal + 1); ctx.refs.set(`${task}.${type}.${ordinal}`, id);
    }
  });
}
const REASONING: Record<string, string> = { 'c1-master': 'private-save', 'c1-package': 'projection', 'c1-accepted': 'scope-only', 't4-original': 'preserved', 't4-envelope': 'bundled-v1', 'k2-supplied': 'supplied', 'k2-envelope': 'evidence', 'cust-auth': 'assertion', 'cust-portal': 'planned', 'wf-create': 'no', 'wf-approve': 'human', 'mv-cli': 'ci', 'mv-fixture': 'nothing' };

describe('solution prose: independently declared full step strings', () => {
  it.each(entries)('$scenario/$task', ({ scenario, task, binding }) => {
    const shipped = parseScenario(fs.readFileSync(path.join(process.cwd(), 'src/blueprint/practice/scenarios', `${scenario}.scenario.json`), 'utf8'));
    const actual = shipped.tasks.find(t => t.id === task); ensure(actual, 'missing shipped task');
    validate(binding, actual.solution);
  });
});

it('enrolls exactly every current D scenario/task and all 133 proposed steps without weakening versions or hints', async () => {
  const disk = fs.readdirSync(path.join(process.cwd(), 'src/blueprint/practice/scenarios')).filter(f => /^d-.*\.scenario\.json$/.test(f)).map(f => f.replace('.scenario.json', '')).sort();
  expect(Object.keys(SOLUTIONS).sort()).toEqual(disk); expect(disk).toEqual(Object.keys(ALL_SCENARIOS).sort()); expect(disk).toHaveLength(18); expect(entries).toHaveLength(67); expect(entries.reduce((n, e) => n + e.binding.steps.length, 0)).toBe(133);
  for (const id of disk) { const { parsed } = await built(id); expect(Object.keys(SOLUTIONS[id]).sort()).toEqual(parsed.tasks.map(t => t.id).sort()); expect(parsed.version).toBe(1); expect([parsed.scenarioSchemaVersion, parsed.curriculumVersion, parsed.graderVersion]).toEqual([2, 2, 2]); for (const t of parsed.tasks) expect(t.hints).toHaveLength(3); }
});

describe('recorded real-domain operations and successful compute calls (E02 complement)', () => {
  it.each(Object.keys(SOLUTIONS))('%s', async id => {
    const { parsed, names } = await built(id);
    let state: Solved = { document: parsed.startDocument, evidence: emptyEvidence(), ops: [] };
    const refs = new Map(Object.entries(names).map(([key, value]) => [`n.${key}`, value]));
    for (const type of RECORD_TYPES) listRecords(state.document, type).forEach((r, i) => refs.set(`${type}.${i}`, r.id));
    state.document.capabilities.forEach((r, i) => refs.set(`capability.${i}`, r.id));
    const mapping = jest.spyOn(compute, 'testMappings'); const contract = jest.spyOn(compute, 'validateContract'); const pkg = jest.spyOn(generation, 'generatePackage'); const exports = jest.spyOn(legacy, 'generateLegacyExports');
    try {
      for (const task of parsed.tasks) {
        const binding = SOLUTIONS[id][task.id]; validate(binding);
        const commands: Record<string, unknown>[] = []; const before = state; const start = [mapping.mock.calls.length, contract.mock.calls.length, pkg.mock.calls.length, exports.mock.calls.length];
        Author.recorder = commands;
        try { state = await ALL_SCENARIOS[id].solutions[task.id](names)(parsed, state); } finally { Author.recorder = undefined; }
        const ctx: Context = { before: before.document, after: state.document, refs };
        matchOperations(binding, commands, ctx, task.id);
        const actualCompute: { kind: string; targets: string[] }[] = [];
        for (let index = start[0]; index < mapping.mock.calls.length; index++) {
          const input = mapping.mock.calls[index][0]; ensure(object(input) && Array.isArray(input.mappings), 'mapping input missing');
          const result: unknown = await mapping.mock.results[index].value; ensure(object(result), 'mapping call did not return');
          const mappings = input.mappings as { id: string; fieldMappings: unknown[]; goldenCases: unknown[] }[];
          for (const m of mappings) { const record = state.document.technical.mappings.find(v => v.id === m.id); ensure(record, 'foreign compute mapping'); same(m, { id: record.id, fieldMappings: record.fieldMappings, goldenCases: record.goldenCases }, 'compute exact current design'); expect(result[m.id]).toMatchObject({ coveredDesignDigest: mappingDesignDigest(record) }); }
          actualCompute.push({ kind: 'mappings', targets: mappings.map(m => m.id) });
        }
        for (let index = start[1]; index < contract.mock.calls.length; index++) {
          const projected = projectTechnicalContract(state.document); ensure(projected.ok, 'expected current technical contract');
          expect(contract.mock.calls[index][0]).toEqual({ contract: projected.contract }); ensure(contract.mock.results[index].type === 'return', 'contract call failed');
          expect(contract.mock.results[index].value).toMatchObject({ ok: expect.any(Boolean), issues: expect.any(Array) }); actualCompute.push({ kind: 'contract', targets: [] });
        }
        for (let index = start[2]; index < pkg.mock.calls.length; index++) {
          const [doc, baselineId, audience] = pkg.mock.calls[index]; const result = pkg.mock.results[index]; ensure(result.type === 'return', 'package call failed');
          expect(doc).toEqual(state.document); expect(baselineId).toBe(state.document.history.baselines.at(-1)?.id); expect(result.value.audienceDigest).toBe(state.evidence.packages[audience]?.audienceDigest);
          actualCompute.push({ kind: 'package', targets: [audience] });
        }
        for (let index = start[3]; index < exports.mock.calls.length; index++) { expect(exports.mock.calls[index]).toEqual([state.document, '2026-09-16T13:00:00.000Z']); expect(await exports.mock.results[index].value).toMatchObject({ ok: true }); actualCompute.push({ kind: 'legacy', targets: [] }); }
        const expectedCompute = binding.compute.map(c => ({ kind: c.kind, targets: c.kind === 'mappings' ? c.targets.map(name => { const value = refs.get(name); ensure(value, `unresolved compute target ${name}`); return value; }) : c.targets }));
        expect(actualCompute).toEqual(expectedCompute);
        for (const obs of binding.observations) {
          if (obs.kind === 'preserve') for (const target of obs.targets) expect(at(state.document, target)).toEqual(at(before.document, target));
          if (obs.kind === 'question') for (const question of obs.targets) { expect(REASONING[question]).toBeDefined(); expect(task.questions.find(q => q.id === question)?.correctChoiceId).toBe(REASONING[question]); }
          if (obs.kind === 'projection') {
            const projection = projectToV1(state.document);
            if (obs.targets[0] === 'refused_missing_metadata') { expect(projection.ok).toBe(false); expect(projection).toMatchObject({ unsupported: expect.arrayContaining([expect.objectContaining({ path: 'metadata.id', reason: expect.stringContaining('metadata') })]) }); }
            else { expect(projection.ok).toBe(true); const comparison = roundTripCheck(state.document, state.document.attachments[0].id); expect(comparison.faithful).toBe(false); expect(comparison.differences).toEqual(['mappings[0].goldenCases[1].name', 'ownership[1]']); }
          }
          if (obs.kind === 'readiness') { const readiness = deriveReadiness(state.document, state.evidence); for (const target of obs.targets) expect(readiness.stages[target === 'business_review' ? 'business_review_ready' : 'technical_handoff_ready'].status).toBe('met'); }
          // restore/inspections/events are intentionally exercised by genuine API tests in the companion suite.
        }
        const own = await assessTask(parsed, state.document, task.id, correct(parsed, task.id), state.evidence); expect(own.passed).toBe(true);
        const q = task.questions[0]; ensure(q, 'missing discriminating question'); const wrong = { ...correct(parsed, task.id), choices: { ...correct(parsed, task.id).choices, [q.id]: q.choices.find(c => c.id !== q.correctChoiceId)?.id ?? '' } }; expect((await assessTask(parsed, state.document, task.id, wrong, state.evidence)).passed).toBe(false);
      }
    } finally { Author.recorder = undefined; mapping.mockRestore(); contract.mockRestore(); pkg.mockRestore(); exports.mockRestore(); }
  });
});

it('the matcher rejects orphan/missing/duplicated actions, foreign targets, omitted fields, changed prose and unbound steps', () => {
  const binding = structuredClone(SOLUTIONS['d-landscape']['keys-and-owners']);
  const doc = {} as EngagementDocument; const ctx: Context = { before: doc, after: doc, refs: new Map([['n.salesorder', 'obj_expected'], ['n.erp', 'sys_expected'], ['n.store', 'sys_store']]) };
  const command = { op: 'add_record', type: 'ownership', record: { objectId: 'obj_expected', ownerSystemId: 'sys_expected', consumerSystemIds: ['sys_store'], conflictPolicy: 'source_wins', fieldOverrides: [] } };
  match(command, binding.operations[1].command, ctx);
  for (const changed of [{ ...command, type: 'system' }, { ...command, record: { ...command.record, objectId: 'sys_expected' } }, { ...command, record: { ...command.record, ownerSystemId: 'sys_wrong' } }, { ...command, record: { ...command.record, conflictPolicy: 'target_wins' } }, { ...command, record: { ...command.record, consumerSystemIds: [] } }]) expect(() => match(changed, binding.operations[1].command, ctx)).toThrow();
  const omitted = structuredClone(command) as Record<string, unknown>; delete (omitted.record as Record<string, unknown>).conflictPolicy; expect(() => match(omitted, binding.operations[1].command, ctx)).toThrow();
  const linkContext: Context = { ...ctx, refs: new Map([['promote.requirement.0', 'req_expected'], ['n.deliverable', 'del_expected']]) };
  const linked = { op: 'add_link', kind: 'satisfied_by', from: { type: 'requirement', id: 'req_expected' }, to: { type: 'deliverable', id: 'del_expected' } };
  const linkExpectation = SOLUTIONS['d-discovery'].promote.operations[1].command; match(linked, linkExpectation, linkContext);
  expect(() => match({ ...linked, from: linked.to, to: linked.from }, linkExpectation, linkContext)).toThrow();
  expect(() => match({ ...linked, to: { type: 'deliverable', id: 'del_foreign' } }, linkExpectation, linkContext)).toThrow();
  expect(() => validate(binding, ['unrelated prose', ...binding.steps.slice(1)])).toThrow('solution prose');
  const removedStep = structuredClone(binding); removedStep.steps.pop(); expect(() => validate(removedStep)).toThrow('foreign or absent');
  const unbound = structuredClone(binding); unbound.operations.splice(1, 1); expect(() => validate(unbound)).toThrow('unbound solution step');
  for (const commands of [[], [{}, {}, {}]]) expect(() => matchOperations(binding, commands, ctx, 'foreign-task')).toThrow('unbound or missing');
  const two = structuredClone(SOLUTIONS['d-optional-ai']['judge-suggestions']); two.events.push(two.events[0]); expect(() => validate(two)).toThrow('duplicate event');
  const empty = structuredClone(SOLUTIONS['d-orientation'].formats); empty.observations[0].targets = []; expect(() => validate(empty)).toThrow('empty observation');
});
