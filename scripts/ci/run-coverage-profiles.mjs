#!/usr/bin/env node
/* eslint-disable no-console -- console output is this CI command's interface */
// Canonical CI unit run (`npm run test:coverage:ci`). The Blueprint check workers refuse any process-wide heap-size option
// because it overrides their resourceLimits, while the rest of the unit suite needs a 6 GB heap under coverage. So the
// one CI command runs two disjoint Jest profiles and accounts for them as one run:
//   main       jest.ci.main.config.cjs       every suite outside the Blueprint trees, with --max-old-space-size=6144
//   blueprint  jest.ci.blueprint.config.cjs  every suite in the Blueprint trees, with no heap option
// Before running, discovery proves the profiles partition jest.ci.config.cjs exactly. After running, both reports are
// validated against Jest 30's JSON, the coverage maps are checked against the original source inventory and merged,
// and the original global thresholds are applied to the merged result. Canonical outputs (coverage/ and, when asked,
// test-summary.json) are published only from a fully validated current run, and never left mixing two runs.
// Design: docs/superpowers/specs/2026-11-16-blueprint-worker-heap-configuration-design.md.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(path.join(ROOT, 'package.json'));
export const ORIGINAL_CONFIG = 'jest.ci.config.cjs';
export const PROFILES = Object.freeze([
  Object.freeze({ name: 'main', config: 'jest.ci.main.config.cjs', heapArgs: Object.freeze(['--max-old-space-size=6144']) }),
  Object.freeze({ name: 'blueprint', config: 'jest.ci.blueprint.config.cjs', heapArgs: Object.freeze([]) }),
]);
export const SUMMARY_FILE = 'test-summary.json';
const JEST_BIN = path.join(path.dirname(require.resolve('jest/package.json')), 'bin', 'jest.js'); // jest's exports map hides bin/

export class ProfileRunError extends Error {}
const fail = message => { throw new ProfileRunError(message); };

// ---- arguments and launch policy --------------------------------------------------------------------------------

/** Accepts no arguments (quality:pr) or exactly the CI form `--json --outputFile=test-summary.json`. */
export function parseArgs(argv) {
  if (argv.length === 0) return { summary: false };
  if (argv.length === 2 && argv[0] === '--json' && argv[1] === `--outputFile=${SUMMARY_FILE}`) return { summary: true };
  return fail(`Unsupported arguments: run with no arguments or exactly --json --outputFile=${SUMMARY_FILE}. Use the fast or dedicated profiles for focused runs.`);
}

// Same rules as src/blueprint/runtime/workerHeapPolicy.ts (both are tested against tests/fixtures/blueprint-heap/heap-option-cases.json).
const HEAP_FLAG = /^--?max[-_](?:old[-_]space[-_]size(?:[-_]percentage)?|semi[-_]space[-_]size|heap[-_]size)(?:=([\s\S]*))?$/;
function tokenizeNodeOptions(value) {
  const tokens = []; let current = '', inToken = false, quoted = false;
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (quoted && c === '\\') { if (i + 1 >= value.length) return undefined; current += value[++i]; inToken = true; continue; }
    if (c === '"') { quoted = !quoted; inToken = true; continue; }
    if (c === ' ' && !quoted) { if (inToken) tokens.push(current); current = ''; inToken = false; continue; }
    current += c; inToken = true;
  }
  if (quoted) return undefined;
  if (inToken) tokens.push(current);
  return tokens;
}
export function findHeapOverride(execArgv, nodeOptions) {
  const options = nodeOptions === undefined ? [] : tokenizeNodeOptions(nodeOptions);
  if (options === undefined) return 'malformed';
  let result = 'none';
  for (const token of [...execArgv, ...options]) {
    const match = HEAP_FLAG.exec(token);
    if (!match) continue;
    if (match[1] === undefined || !/^\d+(?:\.\d+)?$/.test(match[1])) result = 'malformed';
    else if (result === 'none') result = 'override';
  }
  return result;
}

export function validateRunId(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(value)) fail('COVERAGE_RUN_ID must be 1-64 characters of A-Z, a-z, 0-9, _ or -');
  return value;
}

// ---- discovery ----------------------------------------------------------------------------------------------------

/** Root-relative POSIX suite paths, sorted; rejects anything outside the root and any duplicate. */
export function normalizeSuites(paths, root = ROOT) {
  const seen = new Set();
  for (const p of paths) {
    if (typeof p !== 'string' || !path.isAbsolute(p)) fail(`Suite path is not absolute: ${p}`);
    const relative = path.relative(root, p);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) fail(`Suite outside the repository: ${p}`);
    const posix = relative.split(path.sep).join('/');
    if (seen.has(posix)) fail(`Duplicate suite: ${posix}`);
    seen.add(posix);
  }
  return [...seen].sort();
}

/** Both profiles nonempty and disjoint, and together exactly the original suite list. */
export function checkPartition(original, profiles) {
  const all = new Set(original), owner = new Map();
  for (const [name, suites] of Object.entries(profiles)) {
    if (!suites.length) fail(`Profile ${name} discovered no suites`);
    for (const s of suites) {
      if (owner.has(s)) fail(`Suite ${s} is in both ${owner.get(s)} and ${name}`);
      if (!all.has(s)) fail(`Suite ${s} in ${name} is not in ${ORIGINAL_CONFIG}`);
      owner.set(s, name);
    }
  }
  const missing = original.filter(s => !owner.has(s));
  if (missing.length) fail(`Suites in no profile: ${missing.slice(0, 10).join(', ')}${missing.length > 10 ? ` (+${missing.length - 10})` : ''}`);
}

// ---- report validation and aggregation ----------------------------------------------------------------------------

const CASE_STATUSES = new Set(['passed', 'failed', 'pending', 'todo', 'skipped', 'disabled', 'focused']);
const COUNTERS = ['numTotalTests', 'numPassedTests', 'numFailedTests', 'numPendingTests', 'numTodoTests',
  'numTotalTestSuites', 'numPassedTestSuites', 'numFailedTestSuites', 'numPendingTestSuites', 'numRuntimeErrorTestSuites'];
// Jest 30's aggregated snapshot summary (@jest/test-result makeEmptyAggregatedTestResult).
const SNAPSHOT_FIELDS = ['added', 'didUpdate', 'failure', 'filesAdded', 'filesRemoved', 'filesRemovedList', 'filesUnmatched', 'filesUpdated',
  'matched', 'total', 'unchecked', 'uncheckedKeysByFile', 'unmatched', 'updated'];

/** Jest 30's suite status (formatTestResult + jest-runner's skipped flag), recomputed from the suite's own cases. */
export function expectedSuiteStatus(suite) {
  const statuses = suite.assertionResults.map(a => a.status);
  const count = s => statuses.filter(x => x === s).length;
  if (count('failed') > 0) return 'failed';
  if (statuses.length === count('pending')) return statuses.length === 0 && suite.message ? 'failed' : 'skipped';
  return count('pending') > 0 ? 'focused' : 'passed';
}

/** Validates one profile's Jest JSON report against its discovered suites; returns per-report tallies. */
export function validateReport(report, discovered, label, root = ROOT) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) fail(`${label}: report is not a JSON object`);
  for (const key of [...COUNTERS, 'success', 'wasInterrupted', 'testResults', 'snapshot', 'startTime']) if (!(key in report)) fail(`${label}: report lacks ${key}`);
  for (const key of COUNTERS) if (!Number.isInteger(report[key]) || report[key] < 0) fail(`${label}: ${key} is not a count`);
  if (report.wasInterrupted !== false) fail(`${label}: run was interrupted`);
  if (!Array.isArray(report.testResults) || !report.testResults.length) fail(`${label}: no suite results`);
  const snapshot = report.snapshot;
  if (!snapshot || typeof snapshot !== 'object') fail(`${label}: snapshot summary missing`);
  for (const key of SNAPSHOT_FIELDS) if (!(key in snapshot)) fail(`${label}: snapshot summary lacks ${key}`);
  if (snapshot.failure !== false || snapshot.unmatched !== 0 || snapshot.filesUnmatched !== 0) fail(`${label}: snapshot failure`);

  const tally = Object.fromEntries(COUNTERS.map(k => [k, 0]));
  const names = [];
  for (const suite of report.testResults) {
    if (!suite || typeof suite.name !== 'string' || !Array.isArray(suite.assertionResults) || typeof suite.status !== 'string') fail(`${label}: malformed suite result`);
    // Jest fails a suite with no tests ("Your test suite must contain at least one test"), so an empty suite that is
    // not failed cannot come from a real run.
    if (!suite.assertionResults.length && suite.status !== 'failed') fail(`${label}: ${suite.name} has no cases`);
    names.push(suite.name);
    for (const a of suite.assertionResults) if (!a || !CASE_STATUSES.has(a.status)) fail(`${label}: ${suite.name} has a case with unknown status`);
    const expected = expectedSuiteStatus(suite);
    if (suite.status !== expected) fail(`${label}: ${suite.name} status ${suite.status} does not match its cases (${expected})`);
    const n = s => suite.assertionResults.filter(a => a.status === s).length;
    tally.numTotalTests += suite.assertionResults.length;
    tally.numPassedTests += n('passed'); tally.numFailedTests += n('failed'); tally.numPendingTests += n('pending'); tally.numTodoTests += n('todo');
    tally.numTotalTestSuites++;
    if (suite.status === 'failed' && n('failed') === 0) { tally.numFailedTestSuites++; tally.numRuntimeErrorTestSuites++; }
    else if (suite.status === 'failed') tally.numFailedTestSuites++;
    else if (suite.status === 'skipped') tally.numPendingTestSuites++;
    else tally.numPassedTestSuites++;
  }
  for (const key of COUNTERS) if (tally[key] !== report[key]) fail(`${label}: ${key} ${report[key]} does not match its results (${tally[key]})`);
  if (tally.numTotalTests === 0) fail(`${label}: no test cases ran`);
  const actual = normalizeSuites(names, root);
  const want = new Set(discovered);
  const unexpected = actual.filter(s => !want.has(s)), omitted = discovered.filter(s => !actual.includes(s));
  if (unexpected.length || omitted.length) fail(`${label}: results differ from discovery (unexpected ${unexpected.length}, omitted ${omitted.length})`);
  const failed = tally.numFailedTests > 0 || tally.numFailedTestSuites > 0 || tally.numRuntimeErrorTestSuites > 0 || report.success !== true;
  return { tally, failed };
}

/** Combines validated reports into one Jest-shaped summary; counters are sums and results are preserved unchanged. */
export function combineReports(reports, coverageMap, provenance) {
  const out = {};
  for (const key of COUNTERS) out[key] = reports.reduce((sum, r) => sum + r[key], 0);
  out.openHandles = reports.flatMap(r => r.openHandles ?? []);
  const snapshot = {};
  for (const key of Object.keys(reports[0].snapshot)) {
    const values = reports.map(r => r.snapshot[key]);
    if (values.every(v => typeof v === 'number')) snapshot[key] = values.reduce((a, b) => a + b, 0);
    else if (values.every(Array.isArray)) snapshot[key] = values.flat();
    else if (values.every(v => typeof v === 'boolean')) snapshot[key] = values.some(Boolean);
    else fail(`Unsupported snapshot field ${key}`);
  }
  out.snapshot = snapshot;
  out.startTime = Math.min(...reports.map(r => r.startTime));
  out.success = reports.every(r => r.success === true);
  out.testResults = reports.flatMap(r => r.testResults);
  out.wasInterrupted = false;
  const known = new Set([...COUNTERS, 'openHandles', 'snapshot', 'startTime', 'success', 'testResults', 'wasInterrupted', 'coverageMap']);
  for (const r of reports) for (const key of Object.keys(r)) if (!known.has(key)) fail(`Unsupported report field ${key}: update the aggregator before trusting it`);
  if (coverageMap) out.coverageMap = coverageMap;
  out.coverageProfiles = provenance; // written last, and only once every check has passed
  return out;
}

// ---- coverage -----------------------------------------------------------------------------------------------------

async function loadOriginalConfig(root, configPath) {
  const { readConfig } = require('jest-config');
  return readConfig({ config: configPath ?? path.join(root, ORIGINAL_CONFIG), coverage: true }, root);
}

/** Files the original jest.ci.config.cjs would instrument for all-file coverage, as Jest decides it. */
export async function expectedInventory(root = ROOT, configPath) {
  const { shouldInstrument } = require('@jest/transform');
  const { globalConfig, projectConfig } = await loadOriginalConfig(root, configPath);
  const files = [];
  const walk = dir => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p); } else if (/\.[cm]?[jt]sx?$/.test(e.name)) files.push(p); } };
  for (const r of projectConfig.roots) if (fs.existsSync(r)) walk(r);
  const options = { changedFiles: undefined, collectCoverage: true, collectCoverageFrom: globalConfig.collectCoverageFrom, coverageProvider: globalConfig.coverageProvider, globalRootDir: globalConfig.rootDir, sourcesRelatedToTestsInChangedFiles: undefined };
  return files.filter(f => shouldInstrument(f, options, projectConfig)).map(f => path.resolve(f)).sort();
}

/** For each file the inventory allows but every profile omitted, repeats the two steps by which Jest's all-file
 *  coverage decides to report an untested file, and returns those Jest WOULD report. Any returned file means both
 *  profiles lost real coverage.
 *  1. @jest/reporters generateEmptyCoverage: transform with the project's own transformer and instrumentation, then
 *     istanbul-lib-instrument readInitialCoverage (null for istanbul-ignored files).
 *  2. CoverageReporter: istanbul-lib-source-maps transformCoverage, which maps coverage back to the original source.
 *     A TypeScript type-only module compiles to module boilerplate with no original location, so nothing survives.
 *  Babel coverage only: the v8 provider reports every file. */
export async function filesWithExecutableCode(files, root = ROOT, configPath) {
  if (!files.length) return [];
  const { globalConfig, projectConfig } = await loadOriginalConfig(root, configPath);
  if ((globalConfig.coverageProvider ?? 'babel') !== 'babel') fail(`Unsupported coverageProvider ${globalConfig.coverageProvider}: the omission check reproduces Babel coverage only`);
  const { createScriptTransformer } = require('@jest/transform');
  const { readInitialCoverage } = require('istanbul-lib-instrument');
  const { createCoverageMap, createFileCoverage } = require('istanbul-lib-coverage');
  const { createSourceMapStore } = require('istanbul-lib-source-maps');
  const transformer = await createScriptTransformer(projectConfig);
  const executable = [];
  for (const file of files) {
    const { code } = await transformer.transformSourceAsync(file, fs.readFileSync(file, 'utf8'), { instrument: true, supportsDynamicImport: true, supportsExportNamespaceFrom: true, supportsStaticESM: true, supportsTopLevelAwait: true });
    const extracted = readInitialCoverage(code);
    if (!extracted) continue;
    const map = createCoverageMap({}); map.addFileCoverage(createFileCoverage(extracted.coverageData));
    const reported = (await createSourceMapStore().transformCoverage(map)).toJSON();
    // Count ANY surviving coverage, not only a record filed under this exact path: on Windows an alternate-case path
    // is remapped to the canonical name, and matching only this spelling would let a real omission pass.
    const hasCoverage = Object.values(reported).some(r => Object.keys(r.statementMap).length || Object.keys(r.fnMap).length || Object.keys(r.branchMap).length);
    if (hasCoverage) executable.push(file);
  }
  return executable;
}

const key = p => path.resolve(p);
/** Returns a map's resolved file list after checking it: each record's own `path` must name the file it is filed under
 *  (istanbul merges by that embedded path, so a mismatch would silently file coverage under another name), no file
 *  may repeat, and every file must be one the original config instruments. */
function inventoryOf(label, map, allowed) {
  const files = Object.keys(map).map(key);
  for (const [file, record] of Object.entries(map)) if (!record || typeof record !== 'object' || typeof record.path !== 'string' || key(record.path) !== key(file)) fail(`${label}: coverage record for ${file} names a different path`);
  if (new Set(files).size !== files.length) fail(`${label}: duplicate coverage file`);
  if (!files.length) fail(`${label}: coverage map is empty`);
  const extra = files.filter(f => !allowed.has(f));
  if (extra.length) fail(`${label}: coverage inventory includes files ${ORIGINAL_CONFIG} would not instrument (${extra.length}, e.g. ${extra[0]})`);
  return files.sort();
}
/** Both profiles collect all-file coverage from the same collectCoverageFrom, so their file sets must be identical:
 *  an absent or truncated profile fails rather than reading as zero coverage. Every file must be one Jest's own
 *  shouldInstrument accepts under the original config. Jest itself leaves out files with no executable code (type-only
 *  modules), identically in every profile and in a single run, so those are not required. Each report map must also
 *  equal its own coverage-final.json by location and hit count. Returns the agreed inventory. */
export function checkCoverageMaps(maps, inventory) {
  const allowed = new Set(inventory.map(key));
  let agreed;
  for (const [label, { reportMap, finalMap }] of Object.entries(maps)) {
    if (!reportMap || !finalMap || typeof reportMap !== 'object' || typeof finalMap !== 'object') fail(`${label}: coverage map missing`);
    const files = inventoryOf(label, reportMap, allowed);
    if (JSON.stringify(inventoryOf(`${label} coverage-final.json`, finalMap, allowed)) !== JSON.stringify(files)) fail(`${label}: report coverageMap and coverage-final.json cover different files`);
    for (const file of Object.keys(reportMap)) {
      const twin = Object.keys(finalMap).find(f => key(f) === key(file));
      if (!isDeepStrictEqual(reportMap[file], finalMap[twin])) fail(`${label}: report coverageMap and coverage-final.json disagree for ${file}`);
    }
    if (agreed === undefined) agreed = files;
    else if (JSON.stringify(agreed) !== JSON.stringify(files)) fail(`${label}: coverage inventory differs from the other profile's (${files.length} vs ${agreed.length} files)`);
  }
  return agreed;
}

export function mergeCoverage(maps, agreed) {
  const { createCoverageMap } = require('istanbul-lib-coverage');
  const merged = createCoverageMap({});
  for (const m of maps) merged.merge(JSON.parse(JSON.stringify(m))); // istanbul keeps references to merged input: never let it alias a report
  if (agreed && JSON.stringify(inventoryOf('merged', merged.toJSON(), new Set(agreed))) !== JSON.stringify([...agreed].sort())) fail('merged: coverage inventory differs from the profiles\'');
  return merged;
}

/** The original global thresholds, applied as Jest applies positive percentages; any other shape fails for review. */
export function readThresholds(root = ROOT) {
  const threshold = require(path.join(root, ORIGINAL_CONFIG)).coverageThreshold;
  const keys = threshold && Object.keys(threshold);
  if (!keys || keys.length !== 1 || keys[0] !== 'global') fail('Only a global coverageThreshold is supported by the profile aggregator');
  const global = threshold.global;
  for (const [metric, value] of Object.entries(global)) {
    if (!['branches', 'functions', 'lines', 'statements'].includes(metric) || typeof value !== 'number' || !(value > 0 && value <= 100)) fail(`Unsupported coverage threshold ${metric}: ${value}`);
  }
  return global;
}
export function checkThresholds(summary, thresholds) {
  const failures = [];
  for (const [metric, minimum] of Object.entries(thresholds)) {
    const actual = summary[metric].pct;
    if (actual < minimum) failures.push(`${metric} ${actual}% < ${minimum}%`);
  }
  return failures;
}

export function writeCoverageReports(coverageMap, dir) {
  const report = require('istanbul-lib-report'), reports = require('istanbul-reports');
  const context = report.createContext({ dir, coverageMap });
  for (const name of ['text', 'lcov', 'html', 'json-summary']) reports.create(name).execute(context);
}

// ---- publication ------------------------------------------------------------------------------------------------

export const COVERAGE_RUN_ID_FILE = '.coverage-run-id';

/** Moves the staged coverage directory (stamped with its run ID) and summary into place so the canonical pair never
 *  mixes runs. A run without a summary moves any older summary aside, since it no longer describes the coverage. Any
 *  failure rolls every completed step back. Readers pair the two through the run ID: the summary's coverageProfiles.runId
 *  must equal coverage/.coverage-run-id. `ops` is a seam for failure-injection tests. */
export function publish({ runDir, stagedCoverage, canonicalCoverage, stagedSummary, canonicalSummary }, ops = { rename: fs.renameSync, exists: fs.existsSync }) {
  const done = [];
  const move = (from, to) => { ops.rename(from, to); done.push([from, to]); };
  try {
    if (ops.exists(canonicalCoverage)) move(canonicalCoverage, path.join(runDir, 'previous-coverage'));
    if (ops.exists(canonicalSummary)) move(canonicalSummary, path.join(runDir, `previous-${SUMMARY_FILE}`));
    move(stagedCoverage, canonicalCoverage);
    if (stagedSummary) move(stagedSummary, canonicalSummary);
  } catch (error) {
    const unrestored = [];
    for (const [from, to] of done.reverse()) { try { ops.rename(to, from); } catch (undo) { unrestored.push(`${to} -> ${from}: ${undo.message}`); } }
    if (unrestored.length) throw new ProfileRunError(`Publication failed (${error.message}) and rollback was incomplete; restore by hand: ${unrestored.join('; ')}`);
    throw new ProfileRunError(`Publication failed and was rolled back: ${error.message}`);
  }
}

// ---- profile probes -----------------------------------------------------------------------------------------------

export const PROBE_DIR_ENV = 'COVERAGE_PROFILE_PROBE_DIR', PROBE_NAME_ENV = 'COVERAGE_PROFILE_NAME';
const MAIN_HEAP_FLOOR = 6144 * 1024 * 1024;
/** Each profile contains a probe suite (tests/unit/coverageProfileProbe.test.ts in main, tests/unit/blueprint/
 *  coverageProfileProbe.test.ts in Blueprint) that records, from inside the running Jest process, its node arguments,
 *  NODE_OPTIONS and heap limit. These checks show what each profile actually ran with, not what its config declares. */
export function checkProbes(probes, parentExecArgv, parentNodeOptions) {
  for (const p of PROFILES) {
    const probe = probes[p.name];
    if (!probe || probe.profile !== p.name || !Array.isArray(probe.execArgv) || !Number.isFinite(probe.heapSizeLimit)) fail(`${p.name}: profile probe missing or malformed`);
    if (probe.tree !== p.name) fail(`${p.name}: probe from the ${probe.tree} tree ran in the ${p.name} profile`);
    // Exactly the parent's arguments, in order and with any duplicates, followed by this profile's own heap arguments.
    const expected = [...parentExecArgv, ...p.heapArgs];
    if (!isDeepStrictEqual(probe.execArgv, expected)) fail(`${p.name}: ran with node arguments ${JSON.stringify(probe.execArgv)}, expected ${JSON.stringify(expected)}`);
    if ((probe.nodeOptions ?? null) !== (parentNodeOptions ?? null)) fail(`${p.name}: NODE_OPTIONS was not inherited unchanged`);
    if (p.heapArgs.length && probe.heapSizeLimit < MAIN_HEAP_FLOOR) fail(`${p.name}: heap limit ${probe.heapSizeLimit} is below the 6 GB allowance`);
    if (!p.heapArgs.length && findHeapOverride(probe.execArgv, probe.nodeOptions) !== 'none') fail(`${p.name}: ran with a heap-size option`);
  }
}

// ---- main ---------------------------------------------------------------------------------------------------------

function jestJson(args, label) {
  const child = spawnSync(process.execPath, [...process.execArgv, JEST_BIN, ...args], { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (child.status !== 0 || child.signal) fail(`${label}: discovery exited ${child.status ?? child.signal}\n${child.stderr}`);
  return JSON.parse(child.stdout);
}

export async function main(argv = process.argv.slice(2)) {
  const { summary } = parseArgs(argv);
  if (findHeapOverride(process.execArgv, process.env.NODE_OPTIONS) !== 'none') fail('This command must start without a Node heap-size option (NODE_OPTIONS or node arguments): the Blueprint profile cannot run under one. It is not removed for you.');
  const runId = validateRunId(process.env.COVERAGE_RUN_ID ?? `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`);
  const runDir = path.join(ROOT, 'test-results', 'coverage-profiles', runId);
  fs.mkdirSync(path.dirname(runDir), { recursive: true });
  await withLock(path.dirname(runDir), runId, () => runProfiles({ summary, runId, runDir }));
}

/** One run at a time per checkout: two runs publishing into the same coverage/ and test-summary.json could interleave.
 *  The lock file is created exclusively and removed only by the run that created it. */
export async function withLock(dir, runId, body) {
  const lock = path.join(dir, '.lock');
  let fd;
  try { fd = fs.openSync(lock, 'wx'); } catch (error) {
    if (error.code !== 'EEXIST') fail(`Could not create the coverage lock ${lock}: ${error.code ?? error.message}`);
    let holder = 'unknown'; try { holder = fs.readFileSync(lock, 'utf8') || 'unknown'; } catch { /* unreadable lock: report it as unknown */ }
    const held = path.join(dir, holder);
    fail(`Another coverage run (${holder}) holds ${lock}. If none is running, that run was killed. If ${held} contains previous-coverage or previous-${SUMMARY_FILE}, its publication was interrupted: move the current coverage/ and ${SUMMARY_FILE} aside first, move those two back into place, and check that the summary's coverageProfiles.runId equals coverage/${COVERAGE_RUN_ID_FILE}. Then remove the lock file and retry.`);
  }
  try {
    try { fs.writeSync(fd, runId); } finally { fs.closeSync(fd); }
    return await body();
  } finally { fs.unlinkSync(lock); }
}

async function runProfiles({ summary, runId, runDir }) {
  try { fs.mkdirSync(runDir); } catch { fail(`Run directory already exists: ${path.relative(ROOT, runDir)}`); }
  const record = (name, value) => fs.writeFileSync(path.join(runDir, name), JSON.stringify(value, null, 2));

  const original = normalizeSuites(jestJson(['--config', ORIGINAL_CONFIG, '--listTests', '--json'], 'original'));
  const discovered = {};
  for (const p of PROFILES) discovered[p.name] = normalizeSuites(jestJson(['--config', p.config, '--listTests', '--json'], p.name));
  record('discovery.json', { runId, original, ...discovered });
  checkPartition(original, discovered);

  const exits = [];
  for (const p of PROFILES) {
    const outputFile = path.join(runDir, `${p.name}.json`), coverageDirectory = path.join(runDir, `${p.name}-coverage`);
    for (const target of [outputFile, coverageDirectory]) if (fs.existsSync(target)) fail(`${p.name}: output path already exists`);
    console.log(`\n=== Coverage profile ${p.name}: ${discovered[p.name].length} suites ===`);
    // The environment is inherited unchanged apart from the two probe variables, which name where and as what the
    // profile's probe suite records its launch.
    const child = spawnSync(process.execPath, [...process.execArgv, ...p.heapArgs, JEST_BIN,
      `--config=${p.config}`, '--ci', '--coverage', '--json', `--outputFile=${outputFile}`, `--coverageDirectory=${coverageDirectory}`],
    { cwd: ROOT, stdio: 'inherit', env: { ...process.env, [PROBE_DIR_ENV]: runDir, [PROBE_NAME_ENV]: p.name } });
    exits.push({ name: p.name, exitCode: child.status, signal: child.signal, error: child.error ? String(child.error.message) : undefined });
    record('exits.json', exits);
  }

  const problems = [];
  const reports = [], maps = {};
  for (const [i, p] of PROFILES.entries()) {
    try {
      const file = path.join(runDir, `${p.name}.json`);
      if (!fs.existsSync(file)) fail(`${p.name}: no report`);
      const report = JSON.parse(fs.readFileSync(file, 'utf8'));
      const { failed } = validateReport(report, discovered[p.name], p.name);
      if (failed) problems.push(`${p.name}: tests failed`);
      if (exits[i].exitCode !== 0 || exits[i].signal || exits[i].error) problems.push(`${p.name}: Jest exited ${exits[i].exitCode ?? exits[i].signal ?? exits[i].error}`);
      const finalFile = path.join(runDir, `${p.name}-coverage`, 'coverage-final.json');
      maps[p.name] = { reportMap: report.coverageMap, finalMap: fs.existsSync(finalFile) ? JSON.parse(fs.readFileSync(finalFile, 'utf8')) : undefined };
      reports.push(report);
    } catch (error) { problems.push(error.message); }
  }
  if (reports.length === PROFILES.length) {
    const total = k => reports.reduce((s, r) => s + r[k], 0);
    console.log(`\n=== Combined: suites ${total('numPassedTestSuites')} passed, ${total('numFailedTestSuites')} failed, ${total('numPendingTestSuites')} skipped, ${total('numTotalTestSuites')} total; tests ${total('numPassedTests')} passed, ${total('numFailedTests')} failed, ${total('numPendingTests')} skipped, ${total('numTodoTests')} todo, ${total('numTotalTests')} total ===`);
  }
  try {
    const probes = {};
    for (const p of PROFILES) { const file = path.join(runDir, `probe-${p.name}.json`); if (fs.existsSync(file)) probes[p.name] = JSON.parse(fs.readFileSync(file, 'utf8')); }
    checkProbes(probes, process.execArgv, process.env.NODE_OPTIONS);
  } catch (error) { problems.push(error.message); }
  if (problems.length) fail(`Coverage profiles failed:\n- ${problems.join('\n- ')}`);

  const provenance = { runId, completed: true, profiles: PROFILES.map((p, i) => ({ name: p.name, config: p.config, exitCode: exits[i].exitCode, signal: exits[i].signal, suites: discovered[p.name].length })) };
  await finalize({ root: ROOT, runDir, reports, maps, inventory: await expectedInventory(), thresholds: readThresholds(), summary, provenance });
  console.log(`Coverage profiles complete (run ${runId}).`);
}

/** Inventory check, merge, staged reports, thresholds, then publication. Nothing canonical under `root` changes unless
 *  every step passes. `ops` is passed through to publish() for failure-injection tests. */
export async function finalize({ root, runDir, reports, maps, inventory, thresholds, summary, provenance, executableAmong = files => filesWithExecutableCode(files, root) }, ops) {
  const agreed = checkCoverageMaps(maps, inventory);
  const agreedSet = new Set(agreed);
  const omitted = inventory.map(key).filter(f => !agreedSet.has(f));
  const lost = await executableAmong(omitted);
  if (lost.length) fail(`Coverage for ${lost.length} file(s) with executable code is missing from every profile (e.g. ${lost[0]})`);
  const merged = mergeCoverage(Object.values(maps).map(m => m.reportMap), agreed);
  const stagedCoverage = path.join(runDir, 'coverage');
  writeCoverageReports(merged, stagedCoverage);
  fs.writeFileSync(path.join(stagedCoverage, COVERAGE_RUN_ID_FILE), provenance.runId);
  const thresholdFailures = checkThresholds(merged.getCoverageSummary().toJSON(), thresholds);
  if (thresholdFailures.length) fail(`Coverage thresholds not met: ${thresholdFailures.join('; ')}`);
  let stagedSummary;
  if (summary) {
    stagedSummary = path.join(runDir, SUMMARY_FILE);
    fs.writeFileSync(stagedSummary, JSON.stringify(combineReports(reports, merged.toJSON(), provenance)));
  }
  publish({ runDir, stagedCoverage, canonicalCoverage: path.join(root, 'coverage'), stagedSummary, canonicalSummary: path.join(root, SUMMARY_FILE) }, ops);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error instanceof ProfileRunError ? `::error::${error.message}` : error); process.exitCode = 1; });
}
