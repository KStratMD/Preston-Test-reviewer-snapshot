// Tests for scripts/ci/run-coverage-profiles.mjs. Report shapes come from real Jest runs of small temporary projects,
// not hand-written samples, so the validator is checked against the JSON Jest actually writes.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import * as runner from '../../scripts/ci/run-coverage-profiles.mjs';

const require = createRequire(import.meta.url);
const repoRoot = runner.ROOT;
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'coverage-profiles-'));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const cases = JSON.parse(fs.readFileSync(path.join(repoRoot, 'tests/fixtures/blueprint-heap/heap-option-cases.json'), 'utf8'));

/** Runs real Jest on a temporary project; returns { root, report, suites } with suites as the project's discovery. */
function jestProject(name, files) {
  const root = path.join(temp, name);
  for (const [file, body] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), body); }
  const config = JSON.stringify({ rootDir: root, testEnvironment: 'node', collectCoverageFrom: ['src/**/*.js'], coverageReporters: ['json'] });
  const output = path.join(root, 'report.json');
  spawnSync(process.execPath, [path.join(path.dirname(require.resolve('jest/package.json', { paths: [repoRoot] })), 'bin', 'jest.js'), '--config', config, '--ci', '--coverage', '--json', `--outputFile=${output}`, `--coverageDirectory=${path.join(root, 'coverage')}`], { cwd: root, encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '' } });
  const report = JSON.parse(fs.readFileSync(output, 'utf8'));
  const suites = runner.normalizeSuites(report.testResults.map(r => r.name), root);
  return { root, report, suites, finalMap: JSON.parse(fs.readFileSync(path.join(root, 'coverage', 'coverage-final.json'), 'utf8')) };
}

// The fixture projects need pending cases. Their source is built from this token so the skipped-tests audit, which
// scans for the literal pattern, does not read fixture text as skips in this repository's own suite.
const SKIP = ['test', 'skip'].join('.');
let green, red;
before(() => {
  const src = { 'src/math.js': 'exports.add = (a, b) => a + b;\nexports.unused = x => (x ? 1 : 2);\n', 'src/other.js': 'exports.k = 1;\n' };
  green = jestProject('green', {
    ...src,
    'passed.test.js': "const { add } = require('./src/math'); test('adds', () => expect(add(1, 2)).toBe(3));",
    'focused.test.js': `test('runs', () => {}); ${SKIP}('skipped', () => {});`,
    'pending-todo.test.js': `${SKIP}('skipped', () => {}); test.todo('later');`,
    'todo-only.test.js': "test.todo('later');",
    'skipped.test.js': `${SKIP}('skipped', () => {});`,
  });
  red = jestProject('red', { ...src, 'failed.test.js': "test('fails', () => expect(1).toBe(2));", 'error.test.js': "throw new Error('boom');" });
});
const clone = value => JSON.parse(JSON.stringify(value));
const statusOf = (report, file) => report.testResults.find(r => r.name.endsWith(file)).status;

test('arguments: none (quality:pr) or exactly the CI form', () => {
  assert.deepEqual(runner.parseArgs([]), { summary: false });
  assert.deepEqual(runner.parseArgs(['--json', '--outputFile=test-summary.json']), { summary: true });
  for (const bad of [['--json'], ['--outputFile=test-summary.json', '--json'], ['--json', '--outputFile=other.json'], ['-t', 'x'], ['tests/unit/a.test.ts'], ['--json', '--outputFile=test-summary.json', '--coverage=false']]) {
    assert.throws(() => runner.parseArgs(bad), runner.ProfileRunError, bad.join(' '));
  }
});

test('heap-option parser agrees with the shared case table', () => {
  for (const c of cases.override) assert.equal(runner.findHeapOverride(c.execArgv, c.nodeOptions), 'override', JSON.stringify(c));
  for (const c of cases.none) assert.equal(runner.findHeapOverride(c.execArgv, c.nodeOptions), 'none', JSON.stringify(c));
  for (const c of cases.refused) assert.notEqual(runner.findHeapOverride(c.execArgv, c.nodeOptions), 'none', JSON.stringify(c));
});

test('run identity is one safe path segment', () => {
  for (const ok of ['123-1', 'abc_DEF-9']) assert.equal(runner.validateRunId(ok), ok);
  for (const bad of ['', '../x', 'a/b', 'a\\b', 'x'.repeat(65), 'a b', '.']) assert.throws(() => runner.validateRunId(bad), runner.ProfileRunError, bad);
});

test('discovery: profiles must be nonempty, disjoint and together exactly the original', () => {
  const root = path.resolve('/r');
  assert.deepEqual(runner.normalizeSuites([path.join(root, 'b', 'x.test.ts'), path.join(root, 'a.test.ts')], root), ['a.test.ts', 'b/x.test.ts']);
  assert.throws(() => runner.normalizeSuites([path.join(root, 'a.test.ts'), path.join(root, 'a.test.ts')], root), /Duplicate/);
  assert.throws(() => runner.normalizeSuites([path.resolve('/elsewhere/a.test.ts')], root), /outside/);
  assert.throws(() => runner.normalizeSuites(['relative.test.ts'], root), /absolute/);
  const original = ['a', 'b', 'c'];
  runner.checkPartition(original, { main: ['a', 'b'], blueprint: ['c'] });
  assert.throws(() => runner.checkPartition(original, { main: ['a', 'b', 'c'], blueprint: [] }), /no suites/);
  assert.throws(() => runner.checkPartition(original, { main: ['a', 'b'], blueprint: ['b', 'c'] }), /both/);
  assert.throws(() => runner.checkPartition(original, { main: ['a'], blueprint: ['c'] }), /no profile/);
  assert.throws(() => runner.checkPartition(original, { main: ['a', 'b'], blueprint: ['c', 'd'] }), /not in/);
});

test('suite status follows Jest 30 for every case mix, from real reports', () => {
  assert.equal(statusOf(green.report, 'passed.test.js'), 'passed');
  assert.equal(statusOf(green.report, 'focused.test.js'), 'focused');
  assert.equal(statusOf(green.report, 'pending-todo.test.js'), 'focused', 'pending and todo with no passing case');
  assert.equal(statusOf(green.report, 'todo-only.test.js'), 'passed');
  assert.equal(statusOf(green.report, 'skipped.test.js'), 'skipped');
  assert.equal(statusOf(red.report, 'failed.test.js'), 'failed');
  assert.equal(statusOf(red.report, 'error.test.js'), 'failed');
  for (const suite of [...green.report.testResults, ...red.report.testResults]) assert.equal(runner.expectedSuiteStatus(suite), suite.status, suite.name);
});

test('a real passing report validates; a real failing one is reported as failed', () => {
  const ok = runner.validateReport(green.report, green.suites, 'green', green.root);
  assert.equal(ok.failed, false);
  assert.equal(ok.tally.numPendingTestSuites, 1);
  assert.equal(ok.tally.numTodoTests, 2);
  const bad = runner.validateReport(red.report, red.suites, 'red', red.root);
  assert.equal(bad.failed, true);
  assert.equal(bad.tally.numRuntimeErrorTestSuites, 1);
});

test('report tampering and drift from discovery are rejected', () => {
  const v = report => runner.validateReport(report, green.suites, 'green', green.root);
  const mutate = fn => { const r = clone(green.report); fn(r); return r; };
  assert.throws(() => v(null), /not a JSON object/);
  assert.throws(() => v({}), /lacks/);
  assert.throws(() => v(mutate(r => { r.testResults = []; })), /no suite results|does not match/);
  assert.throws(() => v(mutate(r => { r.numPassedTests += 1; })), /numPassedTests/);
  assert.throws(() => v(mutate(r => { r.numTotalTestSuites -= 1; })), /numTotalTestSuites/);
  assert.throws(() => v(mutate(r => { r.wasInterrupted = true; })), /interrupted/);
  assert.throws(() => v(mutate(r => { r.snapshot.failure = true; })), /snapshot/);
  assert.throws(() => v(mutate(r => { r.snapshot.unmatched = 1; })), /snapshot/);
  assert.throws(() => v(mutate(r => { r.testResults[0].status = 'passed'; r.testResults[0].assertionResults[0].status = 'failed'; })), /status|numPassedTests|numFailedTests/);
  assert.throws(() => v(mutate(r => { r.testResults[0].assertionResults[0].status = 'weird'; })), /unknown status/);
  // Omitted, duplicated and unexpected suites, with counters adjusted so only the identity check can catch them.
  const drop = mutate(r => { const [gone] = r.testResults.splice(0, 1); r.numTotalTestSuites--; r[gone.status === 'skipped' ? 'numPendingTestSuites' : 'numPassedTestSuites']--; for (const a of gone.assertionResults) { r.numTotalTests--; r[{ passed: 'numPassedTests', pending: 'numPendingTests', todo: 'numTodoTests' }[a.status]]--; } });
  assert.throws(() => v(drop), /differ from discovery|omitted/);
  const dup = mutate(r => { r.testResults.push(clone(r.testResults.find(s => s.status === 'passed'))); r.numTotalTestSuites++; r.numPassedTestSuites++; const s = r.testResults.at(-1); r.numTotalTests += s.assertionResults.length; for (const a of s.assertionResults) r[{ passed: 'numPassedTests', pending: 'numPendingTests', todo: 'numTodoTests' }[a.status]]++; });
  assert.throws(() => v(dup), /Duplicate/);
  assert.throws(() => runner.validateReport(green.report, green.suites.slice(1), 'green', green.root), /differ from discovery/);
  // A report claiming success while a suite failed is still failed.
  assert.equal(runner.validateReport(mutate(r => { r.success = false; }), green.suites, 'green', green.root).failed, true);
});

test('combined summary sums counters, keeps every result and refuses unknown fields', () => {
  const provenance = { runId: 'r1', completed: true, profiles: [] };
  const combined = runner.combineReports([green.report, green.report], { m: 1 }, provenance);
  assert.equal(combined.numTotalTests, green.report.numTotalTests * 2);
  assert.equal(combined.testResults.length, green.report.testResults.length * 2);
  assert.equal(combined.snapshot.total, green.report.snapshot.total * 2);
  assert.equal(Object.keys(combined).at(-1), 'coverageProfiles', 'the completion marker is written last');
  assert.throws(() => runner.combineReports([{ ...green.report, novel: 1 }, green.report], undefined, provenance), /Unsupported report field novel/);
});

test('coverage inventory: profiles must agree, stay inside the instrumentable set and match their coverage-final.json', () => {
  const inventory = Object.keys(green.finalMap), file = inventory[0];
  const profile = (reportMap, finalMap = reportMap) => ({ reportMap, finalMap });
  const two = (a, b) => ({ main: a, blueprint: b });
  assert.deepEqual(runner.checkCoverageMaps(two(profile(green.report.coverageMap, green.finalMap), profile(green.finalMap)), inventory), inventory.map(f => path.resolve(f)).sort());
  // Jest leaves out files with no executable code in every run, so a file the inventory allows may be absent from both.
  const withoutFirst = clone(green.finalMap); delete withoutFirst[file];
  runner.checkCoverageMaps(two(profile(withoutFirst), profile(withoutFirst)), inventory);
  // ...but not from one profile only: a truncated or absent profile must not read as zero coverage.
  assert.throws(() => runner.checkCoverageMaps(two(profile(green.finalMap), profile(withoutFirst)), inventory), /differs from the other profile/);
  assert.throws(() => runner.checkCoverageMaps(two(profile(green.finalMap), profile(undefined, green.finalMap)), inventory), /coverage map missing/);
  assert.throws(() => runner.checkCoverageMaps(two(profile(green.finalMap), profile({})), inventory), /empty/);
  const strayFile = path.join(green.root, 'src', 'stray.test.js');
  const extra = { ...green.finalMap, [strayFile]: { ...Object.values(green.finalMap)[0], path: strayFile } };
  assert.throws(() => runner.checkCoverageMaps(two(profile(extra), profile(extra)), inventory), /would not instrument/);
  assert.throws(() => runner.checkCoverageMaps(two(profile(green.report.coverageMap, withoutFirst), profile(green.finalMap)), inventory), /cover different files/);
});

test('merging two profiles sums hits per location', () => {
  const merged = runner.mergeCoverage([green.report.coverageMap, green.report.coverageMap]).toJSON();
  const file = Object.keys(green.report.coverageMap)[0];
  for (const [id, hits] of Object.entries(green.report.coverageMap[file].s)) assert.equal(merged[file].s[id], hits * 2);
});

test('thresholds: the original global shape only, applied to the merged summary', () => {
  assert.deepEqual(runner.readThresholds(), { branches: 28, functions: 33, lines: 36, statements: 36 });
  const summary = metric => ({ branches: { pct: 50 }, functions: { pct: 50 }, lines: { pct: 50 }, statements: { pct: 50 }, [metric]: { pct: 10 } });
  assert.deepEqual(runner.checkThresholds(summary('none'), { lines: 36 }), []);
  assert.deepEqual(runner.checkThresholds(summary('lines'), { lines: 36 }), ['lines 10% < 36%']);
  for (const [i, threshold] of [{ global: { lines: -10 } }, { global: { lines: 36 }, './src/': { lines: 1 } }, { global: { lines: '36' } }, { global: { mystery: 1 } }].entries()) {
    const root = path.join(temp, `thresholds-${i}`); fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, runner.ORIGINAL_CONFIG), `module.exports = ${JSON.stringify({ coverageThreshold: threshold })};`);
    assert.throws(() => runner.readThresholds(root), runner.ProfileRunError, JSON.stringify(threshold));
  }
});

/** A canonical summary and coverage directory from an earlier successful run, for the never-mix checks. */
function canonicalFixture(name) {
  const root = path.join(temp, name), runDir = path.join(root, 'test-results', 'coverage-profiles', 'run');
  fs.mkdirSync(path.join(root, 'coverage'), { recursive: true }); fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(path.join(root, 'coverage', 'coverage-summary.json'), 'previous coverage');
  fs.writeFileSync(path.join(root, runner.SUMMARY_FILE), 'previous summary');
  const snapshot = () => [fs.readFileSync(path.join(root, 'coverage', 'coverage-summary.json'), 'utf8'), fs.readFileSync(path.join(root, runner.SUMMARY_FILE), 'utf8'), fs.readdirSync(path.join(root, 'coverage')).sort().join()];
  return { root, runDir, snapshot };
}
const finalizeArgs = (fixture, thresholds) => ({
  root: fixture.root, runDir: fixture.runDir, reports: [green.report], maps: { green: { reportMap: green.report.coverageMap, finalMap: green.finalMap } },
  inventory: Object.keys(green.finalMap), thresholds, summary: true, provenance: { runId: 'run', completed: true, profiles: [] },
});

test('a successful finalize publishes coverage and then the summary', async () => {
  const fixture = canonicalFixture('publish-ok');
  await runner.finalize(finalizeArgs(fixture, { lines: 1 }));
  const summary = JSON.parse(fs.readFileSync(path.join(fixture.root, runner.SUMMARY_FILE), 'utf8'));
  assert.equal(summary.coverageProfiles.completed, true);
  assert.equal(summary.numTotalTests, green.report.numTotalTests);
  assert.ok(fs.existsSync(path.join(fixture.root, 'coverage', 'lcov.info')));
  assert.ok(JSON.parse(fs.readFileSync(path.join(fixture.root, 'coverage', 'coverage-summary.json'), 'utf8')).total);
  assert.equal(fs.readFileSync(path.join(fixture.runDir, 'previous-coverage', 'coverage-summary.json'), 'utf8'), 'previous coverage', 'the old coverage is kept in the run directory');
});

test('a threshold failure leaves both canonical outputs byte-for-byte unchanged', async () => {
  const fixture = canonicalFixture('threshold-fail'), before = fixture.snapshot();
  await assert.rejects(runner.finalize(finalizeArgs(fixture, { lines: 100 })), /thresholds not met/);
  assert.deepEqual(fixture.snapshot(), before);
});

test('a failure while publishing the summary rolls coverage back', async () => {
  const fixture = canonicalFixture('rename-fail'), before = fixture.snapshot();
  const ops = { exists: fs.existsSync, rename: (from, to) => { if (to.endsWith(runner.SUMMARY_FILE)) throw new Error('injected'); fs.renameSync(from, to); } };
  await assert.rejects(runner.finalize(finalizeArgs(fixture, { lines: 1 }), ops), /rolled back: injected/);
  assert.deepEqual(fixture.snapshot(), before);
});

test('an inventory mismatch stops before anything is written', async () => {
  const fixture = canonicalFixture('inventory-fail'), before = fixture.snapshot();
  await assert.rejects(runner.finalize({ ...finalizeArgs(fixture, { lines: 1 }), inventory: Object.keys(green.finalMap).slice(1) }), /coverage inventory/);
  assert.deepEqual(fixture.snapshot(), before);
  assert.equal(fs.existsSync(path.join(fixture.runDir, 'coverage')), false);
});

test('the real profile configs keep in-band workers and the original test universe', () => {
  for (const config of ['jest.ci.main.config.cjs', 'jest.ci.blueprint.config.cjs']) {
    const c = require(path.join(repoRoot, config));
    assert.equal(c.maxWorkers, 1, `${config}: forked Jest workers would need their own heap-argument proof`);
    assert.equal('coverageThreshold' in c, false, `${config}: thresholds belong to the merged result`);
    assert.deepEqual(c.collectCoverageFrom, require(path.join(repoRoot, runner.ORIGINAL_CONFIG)).collectCoverageFrom);
  }
  for (const p of runner.PROFILES) assert.ok(fs.existsSync(path.join(repoRoot, p.config)), p.config);
  assert.deepEqual(runner.PROFILES.map(p => [p.name, p.heapArgs]), [['main', ['--max-old-space-size=6144']], ['blueprint', []]]);
});

test('empty suites and zero-case runs are rejected', () => {
  const v = report => runner.validateReport(report, green.suites, 'green', green.root);
  const emptied = clone(green.report);
  for (const s of emptied.testResults) s.assertionResults = [];
  for (const k of ['numTotalTests', 'numPassedTests', 'numPendingTests', 'numTodoTests']) emptied[k] = 0;
  assert.throws(() => v(emptied), /has no cases/);
  const malformed = clone(green.report); delete malformed.testResults[0].status;
  assert.throws(() => v(malformed), /malformed suite result/);
});

test('coverage cross-check compares hit counts and embedded paths, and rechecks the merged inventory', () => {
  const inventory = Object.keys(green.finalMap), file = inventory[0];
  const maps = finalMap => ({ green: { reportMap: green.report.coverageMap, finalMap } });
  const hits = clone(green.finalMap); const id = Object.keys(hits[file].s)[0]; hits[file].s[id] += 7;
  assert.throws(() => runner.checkCoverageMaps(maps(hits), inventory), /disagree/);
  const moved = clone(green.report.coverageMap); moved[file].path = path.join(green.root, 'src', 'elsewhere.js');
  assert.throws(() => runner.checkCoverageMaps({ green: { reportMap: moved, finalMap: moved } }, inventory), /names a different path/);
  assert.throws(() => runner.mergeCoverage([moved], inventory), /names a different path|coverage inventory/);
  runner.mergeCoverage([green.report.coverageMap], inventory);
});

test('a run without a summary moves an older summary aside and stamps coverage with its run ID', async () => {
  const fixture = canonicalFixture('no-summary');
  await runner.finalize({ ...finalizeArgs(fixture, { lines: 1 }), summary: false });
  assert.equal(fs.existsSync(path.join(fixture.root, runner.SUMMARY_FILE)), false, 'an older summary no longer describes the coverage');
  assert.equal(fs.readFileSync(path.join(fixture.runDir, `previous-${runner.SUMMARY_FILE}`), 'utf8'), 'previous summary');
  assert.equal(fs.readFileSync(path.join(fixture.root, 'coverage', runner.COVERAGE_RUN_ID_FILE), 'utf8'), 'run');
});

test('every publication step rolls back when a later one fails', async () => {
  for (const failAt of ['previous-coverage', `previous-${runner.SUMMARY_FILE}`, 'coverage', runner.SUMMARY_FILE]) {
    const fixture = canonicalFixture(`rollback-${failAt.replace(/\W/g, '')}`), before = fixture.snapshot();
    let injected = false;
    const ops = { exists: fs.existsSync, rename: (from, to) => { if (!injected && path.basename(to) === failAt) { injected = true; throw new Error('injected'); } fs.renameSync(from, to); } };
    await assert.rejects(runner.finalize(finalizeArgs(fixture, { lines: 1 }), ops), /rolled back: injected/, failAt);
    assert.deepEqual(fixture.snapshot(), before, failAt);
  }
  const fixture = canonicalFixture('rollback-incomplete');
  const ops = { exists: fs.existsSync, rename: (from, to) => { if (path.basename(to) === 'coverage') throw new Error('injected'); fs.renameSync(from, to); } };
  await assert.rejects(runner.finalize(finalizeArgs(fixture, { lines: 1 }), ops), /rollback was incomplete; restore by hand/);
});

test('a file both profiles omit passes only if Jest itself would record no coverage for it', async () => {
  // Real repository files through the real TypeScript transformer: type-only modules have no executable code, an
  // ordinary module does.
  const typeOnly = ['src/database/types.ts', 'src/connectors/businessCentral/types.ts'].map(f => path.join(repoRoot, f));
  const executable = path.join(repoRoot, 'src/blueprint/runtime/workerHeapPolicy.ts');
  for (const f of [...typeOnly, executable]) assert.ok(fs.existsSync(f), f);
  assert.deepEqual(await runner.filesWithExecutableCode([...typeOnly, executable]), [executable]);
  assert.deepEqual(await runner.filesWithExecutableCode([]), []);
  // finalize refuses when a file both profiles omitted has executable code.
  const fixture = canonicalFixture('shared-omission'), before = fixture.snapshot();
  const inventory = Object.keys(green.finalMap), lostFile = inventory[0];
  const withoutLost = clone(green.finalMap); delete withoutLost[lostFile];
  const args = { ...finalizeArgs(fixture, { lines: 1 }), maps: { main: { reportMap: withoutLost, finalMap: withoutLost }, blueprint: { reportMap: withoutLost, finalMap: withoutLost } }, inventory };
  await assert.rejects(runner.finalize({ ...args, executableAmong: async files => files }), /missing from every profile/);
  assert.deepEqual(fixture.snapshot(), before);
  // ...and accepts the same omission when the file has none, as with type-only modules.
  await runner.finalize({ ...args, thresholds: {}, executableAmong: async () => [] });
});

test('an alternate-case spelling of an executable file still counts as executable', async () => {
  const canonical = path.join(repoRoot, 'src/blueprint/runtime/workerHeapPolicy.ts');
  // Windows paths are case-insensitive and Jest remaps coverage to the canonical name; Linux has no such alias.
  const alias = process.platform === 'win32' ? canonical.replace('workerHeapPolicy', 'WORKERHEAPPOLICY') : canonical;
  assert.deepEqual(await runner.filesWithExecutableCode([alias]), [alias]);
});

test('a lock that cannot be created for another reason is reported as such', async () => {
  const missing = path.join(temp, 'no-such-dir', 'nested');
  await assert.rejects(runner.withLock(missing, 'x', async () => 'unreached'), /Could not create the coverage lock/);
});

test('the lock admits one run at a time and is released afterwards', async () => {
  const dir = fs.mkdtempSync(path.join(temp, 'lock-'));
  let inner;
  await runner.withLock(dir, 'a', async () => { inner = await runner.withLock(dir, 'b', async () => 'nested').catch(e => e); });
  assert.match(String(inner && inner.message), /Another coverage run/);
  assert.equal(fs.existsSync(path.join(dir, '.lock')), false);
  await assert.rejects(runner.withLock(dir, 'c', async () => { throw new Error('body failed'); }), /body failed/);
  assert.equal(fs.existsSync(path.join(dir, '.lock')), false, 'released after a failing body too');
});

test('profile probes must show what each profile really ran with', () => {
  const parent = ['--enable-source-maps', '-r', 'x.js', '-r', 'x.js'], nodeOptions = '--trace-warnings';
  const ok = { main: { profile: 'main', tree: 'main', execArgv: [...parent, '--max-old-space-size=6144'], nodeOptions, heapSizeLimit: 6492782592 }, blueprint: { profile: 'blueprint', tree: 'blueprint', execArgv: [...parent], nodeOptions, heapSizeLimit: 4345298944 } };
  runner.checkProbes(ok, parent, nodeOptions);
  const bad = (label, mutate, pattern, parentNodeOptions = nodeOptions) => { const p = clone(ok); mutate(p); assert.throws(() => runner.checkProbes(p, parent, parentNodeOptions), pattern, label); };
  bad('missing', p => { delete p.blueprint; }, /probe missing/);
  bad('wrong tree', p => { p.main.tree = 'blueprint'; }, /tree ran in/);
  bad('dropped parent argument', p => { p.blueprint.execArgv = []; }, /node arguments/);
  bad('reordered parent arguments', p => { p.blueprint.execArgv = ['-r', 'x.js', '-r', 'x.js', '--enable-source-maps']; }, /node arguments/);
  bad('dropped duplicate parent argument', p => { p.blueprint.execArgv = ['--enable-source-maps', '-r', 'x.js']; }, /node arguments/);
  bad('heap option in blueprint', p => { p.blueprint.execArgv.push('--max-old-space-size=6144'); }, /node arguments/);
  bad('heap argument before the parent arguments', p => { p.main.execArgv = ['--max-old-space-size=6144', ...parent]; }, /node arguments/);
  bad('NODE_OPTIONS changed in blueprint', p => { p.blueprint.nodeOptions = '--max-semi-space-size=64'; }, /NODE_OPTIONS was not inherited/);
  bad('NODE_OPTIONS dropped in main', p => { delete p.main.nodeOptions; }, /NODE_OPTIONS was not inherited/);
  bad('main without its allowance', p => { p.main.execArgv = [...parent]; }, /node arguments/);
  bad('main heap too small', p => { p.main.heapSizeLimit = 4345298944; }, /below the 6 GB/);
  // A heap option inherited through NODE_OPTIONS reaches Blueprint unchanged, so it must still be refused there.
  const inherited = clone(ok); inherited.main.nodeOptions = inherited.blueprint.nodeOptions = '--max-semi-space-size=64';
  assert.throws(() => runner.checkProbes(inherited, parent, '--max-semi-space-size=64'), /heap-size option/);
});

test('the workflow guard accepts only a complete, paired summary from the current run', () => {
  const yaml = require('js-yaml');
  const workflow = yaml.load(fs.readFileSync(path.join(repoRoot, '.github/workflows/ci-minimal.yml'), 'utf8'));
  const step = Object.values(workflow.jobs).flatMap(j => j.steps || []).find(s => s.name === 'Run tests with coverage');
  assert.equal(step.env.NODE_OPTIONS, undefined, 'no heap option on the coverage step');
  const script = /node -e "([\s\S]*?)"\)/.exec(step.run)[1];
  const guard = (summary, coverageRun, runId = 'run-1') => {
    const dir = fs.mkdtempSync(path.join(temp, 'guard-'));
    if (summary !== undefined) fs.writeFileSync(path.join(dir, 'test-summary.json'), JSON.stringify(summary));
    if (coverageRun !== undefined) { fs.mkdirSync(path.join(dir, 'coverage')); fs.writeFileSync(path.join(dir, 'coverage', '.coverage-run-id'), coverageRun); }
    const out = spawnSync(process.execPath, ['-e', script], { cwd: dir, encoding: 'utf8', env: { ...process.env, COVERAGE_RUN_ID: runId } });
    return out.stdout.trim();
  };
  const good = { numFailedTests: 0, numFailedTestSuites: 0, numTotalTests: 10, numTotalTestSuites: 2, coverageProfiles: { runId: 'run-1', completed: true, profiles: [{ name: 'main', exitCode: 0, signal: null }, { name: 'blueprint', exitCode: 0, signal: null }] } };
  assert.equal(guard(good, 'run-1'), '0 0 1');
  const { numFailedTests: _dropped, ...missingCounter } = good;
  const variants = {
    'other run': [{ ...good, coverageProfiles: { ...good.coverageProfiles, runId: 'run-0' } }, 'run-0'],
    'coverage from another run': [good, 'run-0'],
    'coverage unstamped': [good, undefined],
    'not completed': [{ ...good, coverageProfiles: { ...good.coverageProfiles, completed: false } }, 'run-1'],
    'duplicate profile': [{ ...good, coverageProfiles: { ...good.coverageProfiles, profiles: [good.coverageProfiles.profiles[0], good.coverageProfiles.profiles[0]] } }, 'run-1'],
    'profile exit': [{ ...good, coverageProfiles: { ...good.coverageProfiles, profiles: [good.coverageProfiles.profiles[0], { name: 'blueprint', exitCode: 1 }] } }, 'run-1'],
    'missing counter': [missingCounter, 'run-1'],
    'zero tests': [{ ...good, numTotalTests: 0 }, 'run-1'],
    'one profile named blueprint,main': [{ ...good, coverageProfiles: { ...good.coverageProfiles, profiles: [{ name: 'blueprint,main', exitCode: 0 }] } }, 'run-1'],
    'array-valued names': [{ ...good, coverageProfiles: { ...good.coverageProfiles, profiles: [{ name: ['main'], exitCode: 0 }, { name: ['blueprint'], exitCode: 0 }] } }, 'run-1'],
    'three profiles': [{ ...good, coverageProfiles: { ...good.coverageProfiles, profiles: [...good.coverageProfiles.profiles, { name: 'main', exitCode: 0 }] } }, 'run-1'],
    'oversized failure count': [{ ...good, numFailedTests: 1e21 }, 'run-1'],
    'fractional count': [{ ...good, numFailedTestSuites: 0.5 }, 'run-1'],
  };
  for (const [label, [summary, coverageRun]] of Object.entries(variants)) assert.equal(guard(summary, coverageRun).split(' ')[2], '0', label);
});
