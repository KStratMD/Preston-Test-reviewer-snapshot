import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { spawnSync } from 'node:child_process';
import { ComputeRunner } from '../../../../src/blueprint/workbench/compute';
import { WORKER_HEAP_BUDGET_BYTES } from '../../../../src/blueprint/runtime/workerHeapPolicy';
import { syntheticEngagement } from '../engagement/fixtures';
import { mappingDesignDigest } from '../../../../src/blueprint/engagement/readiness';
import { checkLimits } from '../../../../src/blueprint/tutorial/limits';
import { projectTechnicalContract } from '../../../../src/blueprint/engagement/contract';
import { validateMappingSet } from '../../../../src/domain/mapping/MappingContract';

it('rejects non-JSON values before creating a worker', async () => {
  const spy = jest.spyOn(Worker.prototype, 'terminate');
  const toJSON = jest.fn(() => 'changed');
  const arrayWithProperty = Object.assign([1], { extra: 'lost' });
  const values = [JSON.parse('{"nested":{"value":1e400}}'), { nested: NaN }, { nested: undefined }, { nested: { toJSON } }, { nested: arrayWithProperty }];
  try {
    for (const value of values) await expect(new ComputeRunner().run('s', 'test_mappings', value)).rejects.toMatchObject({ status: 422 });
    expect(toJSON).not.toHaveBeenCalled();
    expect(spy).not.toHaveBeenCalled();
  } finally { spy.mockRestore(); }
});

it('rejects invalid output limits and sanitizes worker construction failures', async () => {
  const spy = jest.spyOn(Worker.prototype, 'terminate');
  for (const outputLimit of [NaN, Infinity, -1]) {
    await expect(new ComputeRunner({ outputLimit }).run('s', 'test_mappings', {})).rejects.toMatchObject({ status: 422 });
  }
  expect(spy).not.toHaveBeenCalled();
  spy.mockRestore();
  await expect(new ComputeRunner({ entry: 'relative-invalid-entry' }).run('s', 'test_mappings', {})).rejects.toMatchObject({ name: 'ComputeError', status: 422, message: 'Compute worker failed' });
});

it('rejects excessive concatenation expansion before execution', async () => {
  const fields = Array(21).fill('s');
  const mapping = { id: 'map_limit', fieldMappings: [{ sourceField: 's', targetField: 'out', transformationType: 'concatenation', isRequired: true, transformationConfig: { type: 'concat', fields } }], goldenCases: [{ name: 'bounded', input: { fields: { s: 'x'.repeat(500) }, metadata: {} }, expected: { fields: {} } }] };
  await expect(new ComputeRunner().run('s', 'test_mappings', { mappings: [mapping] })).rejects.toMatchObject({ status: 422 });
}, 10000);

it('bounds large concatenation in a fresh process and permits a later valid job', () => {
  const script = `
    require('ts-node/register/transpile-only');
    const { ComputeRunner } = require('./src/blueprint/workbench/compute.ts');
    const runner = new ComputeRunner();
    const mk = n => ({ id: 'map_big', fieldMappings: [{ sourceField: 's', targetField: 'out', transformationType: 'concatenation', isRequired: true, transformationConfig: { type: 'concat', fields: Array(n).fill('s') } }], goldenCases: [{ name: 'bounded', input: { fields: { s: 'x'.repeat(500000) }, metadata: {} }, expected: { fields: {} } }] });
    (async () => { let status; try { await runner.run('s', 'test_mappings', { mappings: [mk(20)] }); } catch (e) { status = e.status; } const result = await runner.run('s', 'test_mappings', { mappings: [mk(1)] }); process.stdout.write(JSON.stringify({ status, resumed: !!result.map_big })); })().catch(() => { process.exitCode = 1; });
  `;
  const child = spawnSync(process.execPath, ['-e', script], { env: { TS_NODE_PROJECT: path.resolve('tsconfig.dev.json'), DISABLE_V8_COMPILE_CACHE: '1' }, encoding: 'utf8', timeout: 20000 });
  expect(child.status).toBe(0);
  expect(JSON.parse(child.stdout)).toEqual({ status: 422, resumed: true });
}, 25000);

it('bounds lookup coercion in a fresh process and allows a later valid job', () => {
  const script = `
    require('ts-node/register/transpile-only');
    const { ComputeRunner } = require('./src/blueprint/workbench/compute.ts');
    const runner = new ComputeRunner();
    const fields = Array.from({length: 20}, (_, i) => ({ sourceField: 's', targetField: 't' + i, transformationType: 'lookup', isRequired: false, transformationConfig: { type: 'lookup', lookupTable: '{}', required: true } }));
    const mk = value => ({ id: 'map_lookup', fieldMappings: fields, goldenCases: [{ name: 'case', input: { fields: { s: value }, metadata: {} }, expected: { fields: {} } }] });
    (async () => { const statuses = []; for (const count of [50000, 250000]) { try { await runner.run('s', 'test_mappings', { mappings: [mk(Array.from({length: count}, () => ({})))] }); statuses.push(null); } catch (e) { statuses.push(e.status); } } const result = await runner.run('s', 'test_mappings', { mappings: [mk('small')] }); process.stdout.write(JSON.stringify({ statuses, resumed: !!result.map_lookup })); })().catch(() => { process.exitCode = 1; });
  `;
  const child = spawnSync(process.execPath, ['-e', script], { env: { TS_NODE_PROJECT: path.resolve('tsconfig.dev.json'), DISABLE_V8_COMPILE_CACHE: '1' }, encoding: 'utf8', timeout: 30000 });
  expect(child.status).toBe(0);
  expect(JSON.parse(child.stdout)).toEqual({ statuses: [422, 422], resumed: true });
}, 35000);

it('rejects alias amplification and lookup defaults in a fresh process, then recovers', () => {
  const script = `
    require('ts-node/register/transpile-only');
    const { ComputeRunner } = require('./src/blueprint/workbench/compute.ts');
    const runner = new ComputeRunner();
    const direct = (sourceField, targetField) => ({ sourceField, targetField, transformationType:'direct', isRequired:true });
    const concat = (fields, targetField) => ({ sourceField:'s', targetField, transformationType:'concatenation', isRequired:true, transformationConfig:{type:'concat',fields} });
    const lookup = (sourceField, targetField, defaultValue) => ({sourceField,targetField,transformationType:'lookup',isRequired:false, ...(defaultValue === undefined ? {} : {defaultValue}), transformationConfig:{type:'lookup',lookupTable:'{}',required:true}});
    const mk = (fields, fieldMappings) => ({id:'alias', fieldMappings, goldenCases:[{name:'case',input:{fields,metadata:{}},expected:{fields:{}}}]});
    const cases = [
      mk({s:'x'.repeat(50000), obj:{}}, [direct('obj','out'), concat(Array(10).fill('s'),'out.value'), concat(Array(10).fill('obj.value'),'final')]),
      mk({s:1, arr:[]}, [direct('arr','out'), direct('s','out[1000000]'), lookup('arr','final')]),
      mk({s:'x'.repeat(50000),obj:{}}, [direct('obj','out'), concat(Array(19).fill('s'),'out.value'), lookup('obj.value','a'), lookup('obj.value','b'), lookup('obj.value','c')]),
      mk({}, [lookup('missing','out',Array.from({length:70000}, () => ({})))]),
      mk({s:1}, [direct('s','out[1000000]')]),
      mk({s:1, size:1000000}, [direct('s','out[0]'), direct('size','out.length')]),
      mk({s:1}, [direct('s','out' + '[10000]'.repeat(40))]),
      mk({s:1, obj:{}}, [direct('s','["a.b"]'), direct('obj','a.b'), direct('s','["a.b"].nested')]),
    ];
    (async () => { const statuses=[]; for (const m of cases) { try { await runner.run('s','test_mappings',{mappings:[m]}); statuses.push(null); } catch (e) { statuses.push(e.status); } } const normal = await runner.run('s','test_mappings',{mappings:[mk({s:1}, [direct('s','out')])]}); process.stdout.write(JSON.stringify({statuses,resumed:!!normal.alias})); })().catch(() => {process.exitCode=1});
  `;
  const child = spawnSync(process.execPath, ['-e', script], { env: { TS_NODE_PROJECT: path.resolve('tsconfig.dev.json'), DISABLE_V8_COMPILE_CACHE: '1' }, encoding: 'utf8', timeout: 30000 });
  expect(child.status).toBe(0);
  expect(JSON.parse(child.stdout)).toEqual({ statuses: [422, 422, 422, 422, 422, 422, 422, 422], resumed: true });
}, 35000);

it('accepts unrelated object and nested calculation targets', async () => {
  const mapping = { id:'unrelated', fieldMappings: [
    { sourceField:'address', targetField:'address', transformationType:'direct', isRequired:true },
    { sourceField:'amount', targetField:'totals.net', transformationType:'calculation', isRequired:true, transformationConfig:{ type:'calculation', expression:'VALUE*2' } },
  ], goldenCases: [{ name:'ordinary', input:{ fields:{address:{city:'Synthetic'}, amount:2}, metadata:{} }, expected:{fields:{address:{city:'Synthetic'}, totals:{net:4}}} }] };
  const result = await new ComputeRunner().run('s','test_mappings',{mappings:[mapping]});
  expect(result).toMatchObject({unrelated:{ok:true, goldenPassed:1}});
}, 10000);

it('allows repeated numeric calculations alongside an unused long string', async () => {
  const mapping = { id:'ordinary_calculations', fieldMappings: Array.from({length:18}, (_, i) => ({ sourceField:'amount', targetField:`total${i}`, transformationType:'calculation', isRequired:true, transformationConfig:{ type:'calculation', expression:'VALUE*2' } })), goldenCases: [{ name:'ordinary', input:{fields:{amount:2,notes:'x'.repeat(60000)},metadata:{}}, expected:{fields:Object.fromEntries(Array.from({length:18}, (_, i) => [`total${i}`, 4]))} }] };
  const result = await new ComputeRunner().run('s','test_mappings',{mappings:[mapping]});
  expect(result).toMatchObject({ordinary_calculations:{ok:true, goldenPassed:1}});
}, 10000);

it('bounds calculation expansion and coercion in a fresh process while preserving normal expressions', () => {
  const script = `
    require('ts-node/register/transpile-only');
    const { ComputeRunner } = require('./src/blueprint/workbench/compute.ts');
    const runner = new ComputeRunner();
    const mk = (fields, expression, expected) => ({ id: 'map_calc', fieldMappings: [{ sourceField: 's', targetField: 'out', transformationType: 'calculation', isRequired: true, transformationConfig: { type: 'calculation', expression } }], goldenCases: [{ name: 'case', input: { fields, metadata: {} }, expected: { fields: expected } }] });
    (async () => {
      const statuses = [];
      const array = Array.from({length:70000}, () => ({}));
      const aggregate = mk({s:'x'.repeat(100000)}, 'VALUE', {});
      aggregate.fieldMappings = Array.from({length: 12}, (_, i) => ({...aggregate.fieldMappings[0], targetField: 'out' + i}));
      const alias = mk({s:'x'.repeat(40000), obj:{}}, Array(8).fill('VALUE').join('+'), {});
      alias.fieldMappings = [
        { sourceField:'obj', targetField:'out', transformationType:'direct', isRequired:true },
        {...alias.fieldMappings[0], targetField:'out.nested'},
        {...alias.fieldMappings[0], sourceField:'obj.nested', targetField:'last'},
      ];
      for (const m of [mk({s:'x'.repeat(100000)}, Array(20).fill('VALUE').join('+'), {}), mk({s:1, unrelated:array}, 'VALUE+1', {}), mk({s:array}, 'parseInt(VALUE)', {}), aggregate, alias]) {
        try { await runner.run('s', 'test_mappings', { mappings: [m] }); statuses.push(null); } catch (e) { statuses.push(e.status); }
      }
      const numeric = await runner.run('s', 'test_mappings', { mappings: [mk({s: 2}, 'VALUE+1', {out:3})] });
      const text = await runner.run('s', 'test_mappings', { mappings: [mk({s: 'hello'}, "VALUE+' world'", {out:'hello world'})] });
      const parsed = await runner.run('s', 'test_mappings', { mappings: [mk({s:'12'}, 'parseInt(VALUE)', {out:12})] });
      process.stdout.write(JSON.stringify({ statuses, normal: [numeric.map_calc.ok, text.map_calc.ok, parsed.map_calc.ok] }));
    })().catch(() => { process.exitCode = 1; });
  `;
  const child = spawnSync(process.execPath, ['-e', script], { env: { TS_NODE_PROJECT: path.resolve('tsconfig.dev.json'), DISABLE_V8_COMPILE_CACHE: '1' }, encoding: 'utf8', timeout: 30000 });
  expect(child.status).toBe(0);
  expect(JSON.parse(child.stdout)).toEqual({ statuses: [422, 422, 422, 422, 422], normal: [true, true, true] });
}, 35000);

it('isolates each golden case and fingerprints the unchanged submitted design', async () => {
  const fields = [
    { sourceField: 'missing', targetField: 'out', transformationType: 'direct', isRequired: false, defaultValue: {} },
    { sourceField: 'x', targetField: 'out.y', transformationType: 'direct', isRequired: true },
  ];
  const input = { id: 'map_isolation', fieldMappings: fields, goldenCases: [{ name: 'nested', input: { fields: { x: 1 }, metadata: {} }, expected: { fields: { out: { y: 1 } } } }] };
  const result = await new ComputeRunner().run('s', 'test_mappings', { mappings: [input] }) as Record<string, { ok: boolean; coveredDesignDigest: string }>;
  expect(result[input.id].ok).toBe(true);
  expect(result[input.id].coveredDesignDigest).toBe(mappingDesignDigest(input));
  const defaults = { id: 'map_defaults', fieldMappings: [
    { sourceField: 'missing', targetField: 'out', transformationType: 'direct', isRequired: false, defaultValue: {} },
    { sourceField: 'x', targetField: 'out.y', transformationType: 'direct', isRequired: false },
  ], goldenCases: [
    { name: 'first', input: { fields: { x: 1 }, metadata: {} }, expected: { fields: { out: { y: 1 } } } },
    { name: 'second', input: { fields: {}, metadata: {} }, expected: { fields: { out: { y: 1 } } } },
  ] };
  const result2 = await new ComputeRunner().run('s', 'test_mappings', { mappings: [defaults] }) as Record<string, { ok: boolean; goldenPassed: number }>;
  expect(result2[defaults.id].ok).toBe(false);
  expect(result2[defaults.id].goldenPassed).toBe(1);
}, 15000);

it('rejects duplicate mapping identifiers instead of overwriting evidence', async () => {
  const m = syntheticEngagement().technical.mappings[0];
  const mapping = { id: m.id, fieldMappings: m.fieldMappings, goldenCases: m.goldenCases };
  await expect(new ComputeRunner().run('s', 'test_mappings', { mappings: [mapping, mapping] })).rejects.toMatchObject({ status: 422 });
}, 10000);

it('allows a golden data field named mappings with more than ten items', async () => {
  const m = syntheticEngagement().technical.mappings[0];
  const golden = structuredClone(m.goldenCases[0]);
  golden.input.fields.mappings = Array(11).fill('synthetic');
  const mapping = { id: m.id, fieldMappings: m.fieldMappings, goldenCases: [golden] };
  await expect(new ComputeRunner().run('s', 'test_mappings', { mappings: [mapping] })).resolves.toHaveProperty(m.id);
}, 10000);

it('keeps golden mismatch diagnostics bounded without echoing synthetic values', async () => {
  const m = syntheticEngagement().technical.mappings[0];
  const golden = structuredClone(m.goldenCases[0]);
  golden.input.fields.name = 'SYNTHETIC-ISSUE-SENTINEL'.repeat(300);
  const mapping = { id: m.id, fieldMappings: m.fieldMappings, goldenCases: [golden] };
  const result = await new ComputeRunner({ outputLimit: 1024 }).run('s', 'test_mappings', { mappings: [mapping] });
  expect(JSON.stringify(result)).not.toContain('SYNTHETIC-ISSUE-SENTINEL');
  expect(result).toHaveProperty(m.id);
}, 10000);

it('coalesces concurrent termination requests until the worker has exited', async () => {
  const runner = new ComputeRunner({ entry: path.resolve('tests/fixtures/blueprint-workbench/never-ready.cjs'), deadlineMs: 10000 });
  const original = Worker.prototype.terminate;
  let release: () => void = () => undefined;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const spy = jest.spyOn(Worker.prototype, 'terminate').mockImplementation(function (this: Worker) { return gate.then(() => original.call(this)); });
  const work = runner.run('s1', 'test_mappings', {}).catch(() => undefined);
  try {
    const first = runner.terminateFor('s1');
    const second = runner.terminateFor('s1');
    await Promise.resolve();
    expect(spy).toHaveBeenCalledTimes(1);
    release();
    await Promise.all([first, second, work]);
  } finally { release(); spy.mockRestore(); await work; }
}, 15000);

it('times out a ready busy worker and allows a later successful job', async () => {
  const runner = new ComputeRunner({ entry: path.resolve('tests/fixtures/blueprint-tutorial/busy-worker.cjs') });
  const started = Date.now();
  let readyAt = 0;
  const emit = Worker.prototype.emit;
  const spy = jest.spyOn(Worker.prototype, 'emit').mockImplementation(function (this: Worker, event: string | symbol, ...args: unknown[]) {
    if (event === 'message' && (args[0] as { ready?: boolean })?.ready) readyAt = Date.now();
    return emit.call(this, event, ...args);
  });
  const work = runner.run('s1', 'test_mappings', {});
  await expect(runner.run('s2', 'test_mappings', {})).rejects.toMatchObject({ status: 409 });
  await expect(work).rejects.toMatchObject({ status: 408 });
  const ended = Date.now();
  spy.mockRestore();
  expect(readyAt - started).toBeLessThan(15000);
  expect(ended - readyAt).toBeGreaterThanOrEqual(5000);
  // Allow time for worker termination while staying below the startup deadline.
  expect(ended - readyAt).toBeLessThan(11000);
  expect(runner.busy).toBe(false);
  await expect(runner.run('s1', 'test_mappings', { recover: true })).resolves.toEqual({ recovered: true });
}, 20000);

it('holds the same reservation between workers and invalidates it on reclamation', async () => {
  const runner = new ComputeRunner({ entry: path.resolve('tests/fixtures/blueprint-tutorial/busy-worker.cjs') });
  const owner = runner.reserve('owner');
  if (typeof owner === 'number') throw new Error('expected a reservation');
  try {
    await expect(owner.run('test_mappings', { recover: true })).resolves.toEqual({ recovered: true });
    expect(runner.reserve('owner')).toBe(409);
    await expect(runner.run('contender', 'test_mappings', { recover: true })).rejects.toMatchObject({ status: 409 });
    await expect(owner.run('validate_contract', { recover: true })).resolves.toEqual({ recovered: true });
    await runner.terminateFor('owner');
    await expect(owner.run('test_mappings', {})).rejects.toMatchObject({ status: 422 });
  } finally {
    owner.release();
  }
  const successor = runner.reserve('contender');
  if (typeof successor === 'number') throw new Error('expected a new reservation');
  try {
    owner.release();
    await expect(owner.run('test_mappings', {})).rejects.toMatchObject({ status: 422 });
    expect(runner.busy).toBe(true);
  } finally {
    successor.release();
  }
  expect(runner.busy).toBe(false);
}, 10000);

it('bounds an unresponsive shutdown and retains the slot until actual exit', async () => {
  const runner = new ComputeRunner({ entry: path.resolve('tests/fixtures/blueprint-workbench/never-ready.cjs'), shutdownMs: 2000 });
  const original = Worker.prototype.terminate;
  let worker: Worker | undefined;
  const spy = jest.spyOn(Worker.prototype, 'terminate').mockImplementation(function (this: Worker) { worker = this; return new Promise<number>(() => undefined); });
  const work = runner.run('s1', 'test_mappings', {});
  const rejectedWork = expect(work).rejects.toMatchObject({ status: 422 });
  try {
    const first = runner.terminateFor('s1');
    await expect(first).rejects.toMatchObject({ status: 422 });
    await rejectedWork;
    expect(runner.busy).toBe(true);
    await expect(runner.terminateFor('s1')).rejects.toMatchObject({ status: 422 });
    expect(spy).toHaveBeenCalledTimes(1);
    await expect(runner.run('s2', 'test_mappings', {})).rejects.toMatchObject({ status: 409 });
  } finally {
    spy.mockRestore();
    if (worker) await original.call(worker);
  }
  expect(runner.busy).toBe(false);
}, 10000);

it('rejects workers that never signal ready within the startup deadline', async () => {
  jest.useFakeTimers();
  const terminate = jest.spyOn(Worker.prototype, 'terminate');
  const runner = new ComputeRunner({ entry: path.resolve('tests/fixtures/blueprint-workbench/never-ready.cjs'), startupMs: 200 });
  try {
    const refused = expect(runner.run('s1', 'test_mappings', {})).rejects.toMatchObject({ status: 408 });
    await jest.advanceTimersByTimeAsync(199);
    expect(terminate).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(terminate).toHaveBeenCalledTimes(1);
    await refused;
    expect(runner.busy).toBe(false);
  } finally {
    terminate.mockRestore();
    jest.useRealTimers();
    if (runner.busy) await runner.terminateFor('s1');
  }
}, 10000);

it('starts the execution deadline only after delayed readiness', async () => {
  const runner = new ComputeRunner({ entry: path.resolve('tests/fixtures/blueprint-tutorial/busy-worker.cjs'), startupMs: 5000, deadlineMs: 100 });
  await expect(runner.run('s', 'test_mappings', { delay: 400, recover: true })).resolves.toEqual({ recovered: true });
}, 10000);

it('sets worker heap limits and fails closed on synthetic heap exhaustion', async () => {
  const runner = new ComputeRunner({ entry: path.resolve('tests/fixtures/blueprint-tutorial/busy-worker.cjs'), deadlineMs: 60000 });
  const limits = await runner.run('s', 'test_mappings', { limits: true }) as { heapSizeLimit: number };
  expect(limits).toMatchObject({ maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 });
  // The advertised limits are not enough: a launch-wide heap option enlarges the effective ceiling behind them.
  expect(limits.heapSizeLimit).toBeLessThanOrEqual(WORKER_HEAP_BUDGET_BYTES);
  await expect(runner.run('s', 'test_mappings', { exhaust: true })).rejects.toMatchObject({ status: 422 });
  expect(runner.busy).toBe(false);
  await expect(runner.run('s', 'test_mappings', { recover: true })).resolves.toEqual({ recovered: true });
}, 90000);

it('enforces execution collection, lookup and nesting boundaries', () => {
  for (const [key, limit] of [['mappings', 10], ['fieldMappings', 20], ['goldenCases', 10]] as const) {
    expect(() => checkLimits({ [key]: Array(limit).fill(null) })).not.toThrow();
    expect(() => checkLimits({ [key]: Array(limit + 1).fill(null) })).toThrow(`${key} limit`);
  }
  const lookup = Object.fromEntries(Array.from({ length: 10001 }, (_, i) => [String(i), i]));
  const atLimit = Object.fromEntries(Object.entries(lookup).slice(0, 10000));
  expect(() => checkLimits({ transformationConfig: { mappings: atLimit } })).not.toThrow();
  expect(() => checkLimits({ transformationConfig: { mappings: lookup } })).toThrow('lookup entry limit');
  expect(() => checkLimits({ transformationConfig: { lookupTable: JSON.stringify(lookup) } })).toThrow('lookup entry limit');
  const nested = (depth: number): unknown => depth ? { child: nested(depth - 1) } : null;
  expect(() => checkLimits(nested(30))).not.toThrow();
  expect(() => checkLimits(nested(31))).toThrow('nesting limit');
});

it('rejects oversized input and serialized output and recovers', async () => {
  const mapping = syntheticEngagement().technical.mappings[0];
  const input = { mappings: [{ id: mapping.id, fieldMappings: mapping.fieldMappings, goldenCases: mapping.goldenCases }] };
  const runner = new ComputeRunner({ outputLimit: 64 });
  await expect(runner.run('s', 'test_mappings', { padding: 'x'.repeat(1024 * 1024) })).rejects.toMatchObject({ status: 413 });
  await expect(runner.run('s', 'test_mappings', input)).rejects.toMatchObject({ status: 413 });
  expect(runner.busy).toBe(false);
  await expect(new ComputeRunner().run('s', 'test_mappings', input)).resolves.toHaveProperty(mapping.id);
}, 15000);

it('accepts input at the byte limit and rejects the next byte', async () => {
  const runner = new ComputeRunner({ entry: path.resolve('tests/fixtures/blueprint-tutorial/busy-worker.cjs') });
  const empty = { recover: true, padding: '' };
  const padding = 'x'.repeat(1024 * 1024 - Buffer.byteLength(JSON.stringify(empty)));
  await expect(runner.run('s', 'test_mappings', { ...empty, padding })).resolves.toEqual({ recovered: true });
  await expect(runner.run('s', 'test_mappings', { ...empty, padding: padding + 'x' })).rejects.toMatchObject({ status: 413 });
}, 10000);

it('refuses execution batches of eleven mappings', async () => {
  const mapping = syntheticEngagement().technical.mappings[0];
  const mappings = Array.from({ length: 11 }, (_, i) => ({ id: `map_${i}`, fieldMappings: mapping.fieldMappings, goldenCases: mapping.goldenCases }));
  const accepted = await new ComputeRunner().run('s', 'test_mappings', { mappings: mappings.slice(0, 10) });
  expect(Object.keys(accepted as object)).toHaveLength(10);
  await expect(new ComputeRunner().run('s', 'test_mappings', { mappings })).rejects.toMatchObject({ status: 422 });
}, 10000);

it('validates the whole contract and catches duplicate mapping ids', async () => {
  const document = syntheticEngagement();
  document.technical.objects[1].keyFields = ['externalId'];
  const projection = projectTechnicalContract(document);
  expect(projection.ok).toBe(true);
  if (!projection.ok) throw new Error('fixture does not project');
  const runner = new ComputeRunner();
  const contract = structuredClone(projection.contract);
  for (let i = 0; i < 10; i++) contract.mappings.push({ ...structuredClone(contract.mappings[0]), id: `mapping-extra-${i}` });
  contract.mappings[10].id = contract.mappings[0].id;
  await expect(runner.run('s', 'validate_contract', { contract })).resolves.toMatchObject({ ok: false, issues: expect.arrayContaining([expect.stringMatching(/duplicate/i)]) });
}, 10000);

it('announces readiness and returns mapping evidence for the executed design', async () => {
  const mapping = syntheticEngagement().technical.mappings[0];
  const input = { mappings: [{ id: mapping.id, fieldMappings: mapping.fieldMappings, goldenCases: mapping.goldenCases }] };
  const runner = new ComputeRunner();
  const result = await runner.run('s1', 'test_mappings', input) as Record<string, unknown>;
  expect(result[mapping.id]).toEqual({ ok: true, issues: [], goldenPassed: 1, goldenTotal: 1, coveredDesignDigest: mappingDesignDigest(mapping) });
}, 10000);

it('rejects a late result after session termination starts', async () => {
  const runner = new ComputeRunner({ entry: path.resolve('tests/fixtures/blueprint-workbench/never-ready.cjs') });
  const original = Worker.prototype.terminate;
  let release: () => void = () => undefined;
  let terminating: Worker | undefined;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const spy = jest.spyOn(Worker.prototype, 'terminate').mockImplementation(function (this: Worker) { terminating = this; return gate.then(() => original.call(this)); });
  const work = runner.run('s1', 'test_mappings', {});
  const assertion = expect(work).rejects.toMatchObject({ status: 422 });
  try {
    const shutdown = runner.terminateFor('s1');
    await Promise.resolve();
    expect(runner.busy).toBe(true);
    await expect(runner.run('s2', 'test_mappings', {})).rejects.toMatchObject({ status: 409 });
    const observed = jest.fn();
    terminating?.emit('message', { get ready() { observed(); return true; } });
    expect(observed).not.toHaveBeenCalled();
    release();
    await shutdown;
    await assertion;
    expect(runner.busy).toBe(false);
  } finally { release(); spy.mockRestore(); }
}, 15000);

it('traps injected worker dependencies using the actual runner environment', () => {
  const document = syntheticEngagement();
  document.technical.objects[1].keyFields = ['externalId'];
  const projection = projectTechnicalContract(document);
  if (!projection.ok) throw new Error('fixture does not project');
  projection.contract.mappings.push(structuredClone(projection.contract.mappings[0]));
  projection.contract.mappings[0].fieldMappings.push(structuredClone(projection.contract.mappings[0].fieldMappings[0]));
  const m = document.technical.mappings[0];
  const inputs = {
    test_mappings: { mappings: [{ id: m.id, fieldMappings: m.fieldMappings, goldenCases: m.goldenCases }] },
    validate_contract: { contract: projection.contract },
  };
  const run = (operation: string, input: unknown, control: string) => {
    const child = spawnSync(process.execPath, [path.resolve('tests/fixtures/blueprint-workbench/synthetic-closure.cjs'), operation, control, JSON.stringify(input)], {
      env: { TS_NODE_PROJECT: path.resolve('tsconfig.dev.json'), DISABLE_V8_COMPILE_CACHE: '1' }, encoding: 'utf8', timeout: 15000,
    });
    expect(child.status).toBe(0);
    expect(child.stderr).toBe('');
    expect(child.stdout).not.toContain('SYNTHETIC-PRIVATE-SENTINEL');
    return JSON.parse(child.stdout);
  };
  for (const [operation, input] of Object.entries(inputs)) {
    const result = run(operation, input, 'none').result;
    expect(result).toBeDefined();
    if (operation === 'validate_contract') expect(result).toMatchObject({ ok: false, issues: expect.arrayContaining([expect.stringMatching(/mappings: duplicate id/i), expect.stringMatching(/duplicate targetField/i)]) });
  }
  for (const control of ['network', 'http2', 'dns', 'inspector', 'dotenv', 'fetch', 'websocket', 'file', 'envfile', 'copy', 'buffer', 'url', 'environment', 'has', 'descriptor']) {
    expect(run('test_mappings', inputs.test_mappings, control)).toMatchObject({ status: 422, message: 'Compute worker failed', observedTrap: true });
  }
}, 90000);

it('bounds the actual worker result at its exact serialized size before posting', async () => {
  const mapping = syntheticEngagement().technical.mappings[0];
  const input = { mappings: [{ id: mapping.id, fieldMappings: mapping.fieldMappings, goldenCases: mapping.goldenCases }] };
  const output = await new ComputeRunner().run('s', 'test_mappings', input);
  const bytes = Buffer.byteLength(JSON.stringify(output));
  await expect(new ComputeRunner({ outputLimit: bytes }).run('s', 'test_mappings', input)).resolves.toEqual(output);
  await expect(new ComputeRunner({ outputLimit: bytes - 1 }).run('s', 'test_mappings', input)).rejects.toMatchObject({ status: 413 });
  const worker = new Worker(path.resolve('src/blueprint/workbench/worker.ts'), {
    execArgv: ['-r', require.resolve('ts-node/register/transpile-only')],
    env: { TS_NODE_PROJECT: path.resolve('tsconfig.dev.json'), NODE_ENV: 'development', DISABLE_V8_COMPILE_CACHE: '1' },
    workerData: { operation: 'test_mappings', raw: JSON.stringify(input), outputLimit: bytes - 1 }, stdout: true, stderr: true,
    resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
  });
  const messages: unknown[] = [];
  worker.on('message', message => messages.push(message));
  await new Promise<void>((resolve, reject) => { worker.once('exit', code => code === 0 ? resolve() : reject(new Error('worker exited'))); worker.once('error', reject); });
  expect(messages).toEqual([{ ready: true }, { ok: false, status: 413 }]);
}, 15000);

it('compares the executed parsed mapping digest with the submitted JSON design', async () => {
  const mapping = syntheticEngagement().technical.mappings[0];
  mapping.goldenCases[0].input.fields.extra = { nested: [true, null, { value: 4 }] };
  const parsed = validateMappingSet(mapping.fieldMappings);
  expect(parsed.ok).toBe(true);
  const executed = { id: mapping.id, fieldMappings: parsed.mappings, goldenCases: mapping.goldenCases };
  const submitted = JSON.parse(JSON.stringify({ id: mapping.id, fieldMappings: mapping.fieldMappings, goldenCases: mapping.goldenCases }));
  const result = await new ComputeRunner().run('s', 'test_mappings', { mappings: [submitted] }) as Record<string, { coveredDesignDigest: string }>;
  expect(result[mapping.id].coveredDesignDigest).toBe(mappingDesignDigest(executed));
  expect(mappingDesignDigest(executed)).toBe(mappingDesignDigest(submitted));
}, 10000);
