/** Classify selection using discovered test sets, never silently omitting a path. */
export function classify(selected, profiles) {
  if (new Set(selected).size !== selected.length) throw new Error('duplicate selection');
  const result = Object.fromEntries(Object.keys(profiles).map(name => [name, []]));
  for (const path of selected) {
    const matches = Object.keys(profiles).filter(name => profiles[name].includes(path));
    if (matches.length === 0) throw new Error('unclassified path');
    if (matches.length !== 1) throw new Error('overlap in profiles');
    result[matches[0]].push(path);
  }
  return result;
}

/** Reconcile selected staged test paths with Jest's result metadata. */
export function reconcile(selected, result) {
  if (!Array.isArray(selected) || new Set(selected).size !== selected.length) throw new Error('invalid selection');
  if (!result || result.success !== true || !Array.isArray(result.testResults)) throw new Error('invalid result');
  const expected = new Set(selected);
  const seen = new Set();
  const pending = [];
  for (const suite of result.testResults) {
    if (!suite || typeof suite.name !== 'string' || !expected.has(suite.name)) throw new Error('unexpected suite');
    if (seen.has(suite.name)) throw new Error('duplicate suite');
    seen.add(suite.name);
    if (suite.status !== 'passed' || suite.testExecError || !Array.isArray(suite.assertionResults)) throw new Error('suite failure');
    if (!suite.assertionResults.some(test => test.status === 'passed')) throw new Error('zero executed tests');
    if (suite.assertionResults.some(test => test.status !== 'passed' && test.status !== 'pending' && test.status !== 'todo')) throw new Error('test failure');
    for (const item of suite.assertionResults) {
      if (item.status === 'pending' || item.status === 'todo') {
        if (typeof item.fullName !== 'string') throw new Error('invalid pending identity');
        pending.push({ suite: suite.name, name: item.fullName, status: item.status });
      }
    }
  }
  if (seen.size !== expected.size) throw new Error('missing suite');
  return pending;
}
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export function normalizePaths(root, paths) {
  const base = path.resolve(root);
  const normalized = paths.map(item => {
    if (typeof item !== 'string' || !item || item.includes('\0')) throw new Error('invalid path');
    const relative = path.relative(base, path.resolve(base, item));
    if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error('invalid path');
    return relative.split(path.sep).join('/');
  });
  if (new Set(normalized).size !== normalized.length) throw new Error('duplicate path');
  return normalized;
}

export function checkPending(pending, baseline) {
  const allowed = new Set(baseline.map(item => JSON.stringify(item)));
  if (pending.some(item => !allowed.has(JSON.stringify(item)))) throw new Error('unreviewed pending test');
}

export function validateStagedFiles(stage, selected) {
  const canonical = fs.realpathSync(stage);
  for (const item of selected) {
    const filename = path.join(stage, item);
    if (!fs.statSync(filename).isFile()) throw new Error('missing staged test');
    const relative = path.relative(canonical, fs.realpathSync(filename));
    if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error('test outside stage');
  }
}


export function writeSlowWrapper(stage, temporary) {
  const slow = path.join(temporary, 'slow-wrapper.cjs');
  fs.writeFileSync(slow, `const c=require(${JSON.stringify(path.join(stage, 'jest.slow.config.cjs'))}); if(!c || typeof c !== 'object' || Array.isArray(c) || (Object.getPrototypeOf(c) !== Object.prototype && Object.getPrototypeOf(c) !== null) || 'projects' in c) throw new Error('unsupported slow config'); module.exports={...c,rootDir:${JSON.stringify(stage)},roots:['<rootDir>/tests/integration']};`);
  return slow;
}

function childEnvironment(postgres = false) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (['DATABASE_URL', 'DB_TYPE', 'MIRROR_POSTGRES_DATABASE_URL'].includes(key) || /^PG(HOST|PORT|USER|PASSWORD|DATABASE|SSLMODE|SERVICE|SERVICEFILE|PASSFILE|OPTIONS|APPNAME|CONNECT_TIMEOUT)$/.test(key)) delete env[key];
  }
  if (postgres) {
    const url = process.env.MIRROR_POSTGRES_DATABASE_URL;
    if (url) env.DATABASE_URL = url;
    env.DB_TYPE = 'postgres';
  }
  return env;
}

export function runCommand(executable, args, options) {
  const result = spawnSync(executable, args, options);
  if (result.error || result.status !== 0) throw new Error('subprocess failed');
  return result;
}

function invokeJest(stage, args, postgres = false) {
  const jest = path.join(stage, 'node_modules/jest/bin/jest.js');
  const discovery = args.includes('--listTests');
  const nodeArgs = buildNodeArgs(process.execArgv, jest, args, process.cwd(), stage);
  if (!nodeArgs) throw new Error('unsupported parent Node invocation');
  try {
    return runCommand(process.execPath, nodeArgs, { cwd: stage, env: childEnvironment(postgres), encoding: 'utf8', stdio: discovery ? ['ignore', 'pipe', 'ignore'] : 'ignore', maxBuffer: 16 * 1024 * 1024, timeout: discovery ? 120000 : 720000 }).stdout;
  } catch { throw new Error('Jest subprocess failed'); }
}

/** Preserve inherited Node policy without reinterpreting relative flags in a new cwd. */
export function buildNodeArgs(parentArgs, entry, args, parentCwd, childCwd) {
  if (!Array.isArray(parentArgs) || parentArgs.some(value => typeof value !== 'string')) return undefined;
  const normalized = value => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
  if (parentArgs.length && normalized(parentCwd) !== normalized(childCwd)) return undefined;
  if (parentArgs.some(value => /^(?:-[epci]|--(?:eval|print|check|interactive|test|watch|inspect|debug|input-type))/.test(value))) return undefined;
  return [...parentArgs, entry, ...args];
}

export function discoverProfiles(stage, configs) {
  const discoveries = {};
  for (const [name, config] of Object.entries(configs)) {
    const output = invokeJest(stage, ['--config', config, '--listTests', '--json', '--runInBand'], name === 'postgres');
    let list;
    try { list = JSON.parse(output); } catch { throw new Error('invalid discovery result'); }
    if (!Array.isArray(list)) throw new Error('invalid discovery result');
    discoveries[name] = normalizePaths(stage, list);
  }
  return discoveries;
}

/** Run discovery and selected suites inside the staging tree; raw output stays private. */
export function runProfiles(root, selected, baseline) {
  const stage = path.resolve(root);
  const wanted = normalizePaths(stage, selected);
  validateStagedFiles(stage, wanted);
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'reviewer-mirror-'));
  try {
    const slow = writeSlowWrapper(stage, temporary);
    const configs = { fast: path.join(stage, 'jest.fast.config.cjs'), slow, postgres: path.join(stage, 'jest.postgres.config.cjs'), bridgeProof: path.join(stage, 'tests/proofs/blueprint/bridge/proof.jest.config.cjs') };
    const discoveries = discoverProfiles(stage, configs);
    const groups = classify(wanted, discoveries);
    if (groups.postgres?.length && !process.env.MIRROR_POSTGRES_DATABASE_URL?.trim()) throw new Error('dedicated postgres URL required');
    for (const [name, items] of Object.entries(groups)) {
      if (!items.length) continue;
      const resultFile = path.join(temporary, `${name}.json`);
      invokeJest(stage, ['--config', configs[name], '--ci', ...(name === 'fast' ? [] : ['--runInBand']), '--runTestsByPath', ...items, '--json', '--outputFile', resultFile], name === 'postgres');
      let result;
      try { result = JSON.parse(fs.readFileSync(resultFile, 'utf8')); } catch { throw new Error('invalid result file'); }
      if (!result || !Array.isArray(result.testResults)) throw new Error('invalid result file');
      for (const suite of result.testResults) {
        if (suite && typeof suite.name === 'string') suite.name = normalizePaths(stage, [suite.name])[0];
      }
      checkPending(reconcile(items, result), baseline);
      console.log(`${name}: ${items.length} suites reconciled`);
    }
    return groups;
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

export function runAudits(root, recipes) {
  if (!Array.isArray(recipes) || !recipes.length) throw new Error('no audit recipes');
  for (const recipe of recipes) {
    if (typeof recipe !== 'string' || !/^[\w./:= -]+$/.test(recipe)) throw new Error('invalid audit recipe');
    const [command, ...args] = recipe.split(/ +/);
    if (!['node', 'npm', 'bash'].includes(command)) throw new Error('invalid audit command');
    const nodeArgs = command === 'node' ? buildNodeArgs(process.execArgv, args[0], args.slice(1), process.cwd(), root) : args;
    if (!nodeArgs) throw new Error('unsupported parent Node invocation');
    try { runCommand(command === 'node' ? process.execPath : command, nodeArgs, { cwd: root, env: childEnvironment(), stdio: 'ignore', timeout: 300000 }); }
    catch { throw new Error('audit subprocess failed'); }
  }
  console.log(`audits: ${recipes.length} completed`);
  return recipes.length;
}

const entryPath = process.argv[1] && fs.realpathSync(process.argv[1]);
const modulePath = fs.realpathSync(fileURLToPath(import.meta.url));
const samePath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
if (entryPath && samePath(entryPath, modulePath)) {
  try {
    const [stage, selectionFile, manifestFile] = process.argv.slice(2);
    if (!stage || !path.isAbsolute(stage) || !selectionFile || !manifestFile || process.argv.length !== 5) throw new Error('invalid arguments');
    const selected = fs.readFileSync(selectionFile, 'utf8').split(/\r?\n/).filter(Boolean);
    if (!selected.length) throw new Error('empty selection');
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    // No pending baseline is approved yet: fail closed on all pending cases.
    runProfiles(stage, selected, []);
    runAudits(stage, manifest.auditRecipes);
    console.log('MIRROR_VALIDATION_COMPLETE');
  } catch (error) {
    const codes = new Map([
      ['Jest subprocess failed', 'JEST_SUBPROCESS_FAILED'], ['invalid discovery result', 'DISCOVERY_INVALID'],
      ['invalid result file', 'RESULT_FILE_INVALID'], ['invalid result', 'RESULT_INVALID'],
      ['missing suite', 'SUITE_MISSING'], ['duplicate suite', 'SUITE_DUPLICATE'],
      ['unexpected suite', 'SUITE_UNEXPECTED'], ['suite failure', 'SUITE_FAILED'],
      ['zero executed tests', 'SUITE_NO_TESTS'], ['test failure', 'TEST_FAILED'],
      ['unreviewed pending test', 'PENDING_UNREVIEWED'], ['unclassified path', 'PATH_UNCLASSIFIED'],
      ['overlap in profiles', 'PROFILE_OVERLAP'], ['audit subprocess failed', 'AUDIT_FAILED'],
      ['dedicated postgres URL required', 'POSTGRES_URL_REQUIRED'],
    ]);
    const code = codes.get(error?.message) ?? 'VALIDATION_FAILED';
    console.error(`Reviewer mirror validation failed: ${code}. Raw output was suppressed.`);
    process.exitCode = 1;
  }
}
