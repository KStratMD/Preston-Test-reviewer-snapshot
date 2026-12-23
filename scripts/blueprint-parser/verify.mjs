#!/usr/bin/env node

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { filesBelow, npmCli, sha256, sourceState } from '../blueprint-standalone/build.mjs';

const scriptsRoot = path.dirname(fileURLToPath(import.meta.url));
const repo = realpathSync(path.resolve(scriptsRoot, '../..'));
const packageName = 'blueprint-discovery-parser-proof';
const worker = 'scripts/blueprint-discovery-parser.mjs';
const host = 'dist/blueprint/discovery/extraction/workerHost.js';
const dependencyNames = ['papaparse', 'pdfjs-dist', 'sax', 'xml2js', 'yauzl', 'zod'];
const adapters = [
  'admission', 'bytes', 'csv', 'docx', 'liveArchive', 'ooxml', 'packetBuilder', 'pdf', 'text',
  'workerHost', 'workerJob', 'xlsx', 'xml', 'xmlBounds', 'zipBounds',
];
const payload = [
  'package.json',
  worker,
  'dist/blueprint/runtime/workerHeapPolicy.js',
  ...['anchors', 'canonical', 'contracts', 'limits'].map(module => `dist/blueprint/discovery/${module}.js`),
  ...adapters.map(module => `dist/blueprint/discovery/extraction/${module}.js`),
].sort();

const childEnvironment = { ...process.env };
delete childEnvironment.NODE_PATH;
delete childEnvironment.NODE_OPTIONS;

function runNode(args, cwd) {
  return execFileSync(process.execPath, args, {
    cwd,
    env: childEnvironment,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 8 * 1024 * 1024,
    timeout: 120_000,
  });
}

function manifestFor(sourceSha, lock) {
  const dependencies = Object.fromEntries(dependencyNames.map(name => {
    const entry = lock.packages[`node_modules/${name}`];
    assert.ok(entry?.version && entry.integrity, `Missing locked parser dependency ${name}`);
    return [name, entry.version];
  }));
  return {
    name: packageName,
    version: '0.0.0',
    private: true,
    exports: { '.': `./${host}` },
    files: ['dist', worker],
    blueprintProofSource: sourceSha,
    dependencies,
  };
}

function pack(directory, files) {
  const [packed] = JSON.parse(runNode([npmCli(), 'pack', '--offline', '--ignore-scripts', '--json'], directory));
  assert.deepEqual(packed.files.map(file => file.path).sort(), files);
  return path.join(directory, packed.filename);
}

function buildArchive(session, manifest, withCompiledWorker) {
  const directory = path.join(session, withCompiledWorker ? 'archive' : 'missing-worker-archive');
  mkdirSync(path.join(directory, 'scripts'), { recursive: true });
  copyFileSync(path.join(repo, worker), path.join(directory, worker));
  writeFileSync(path.join(directory, 'package.json'), JSON.stringify(manifest));
  if (withCompiledWorker) {
    const tsc = path.join(repo, 'node_modules/typescript/bin/tsc');
    runNode([tsc, '--project', path.join(scriptsRoot, 'tsconfig.json'), '--outDir', path.join(directory, 'dist')], repo);
  }
  const files = withCompiledWorker ? payload : ['package.json', worker].sort();
  const fileSha256 = payloadDigests(directory, files);
  return { archive: pack(directory, files), fileSha256 };
}

function payloadDigests(directory, files) {
  assert.deepEqual(filesBelow(directory), files, 'Parser payload file list differs from the fixed closure');
  return Object.fromEntries(files.map(file => [file, sha256(path.join(directory, file))]));
}

export function verifyPayload(directory, referenceDigests) {
  const files = Object.keys(referenceDigests).sort();
  const actual = payloadDigests(directory, files);
  for (const file of files) {
    assert.equal(actual[file], referenceDigests[file], `Parser payload differs from the clean build: ${file}`);
  }
  return actual;
}

function lockedLocation(packages, from, name) {
  let parent = from;
  for (;;) {
    const key = path.posix.join(parent, 'node_modules', name);
    if (Object.hasOwn(packages, key)) return key;
    if (parent === '') throw new Error(`Missing locked parser dependency: ${name}`);
    const boundary = parent.lastIndexOf('/node_modules/');
    parent = boundary < 0 ? '' : parent.slice(0, boundary);
  }
}

function requiredDependencies(entry) {
  const direct = Object.keys(entry.dependencies ?? {}).filter(name => !Object.hasOwn(entry.optionalDependencies ?? {}, name));
  const peers = Object.keys(entry.peerDependencies ?? {}).filter(name => entry.peerDependenciesMeta?.[name]?.optional !== true);
  return [...new Set([...direct, ...peers])].sort();
}

export function verifyDependencyLock(source, consumer, dependencies, consumerPackage = '') {
  const checked = new Set();
  const resolved = new Set();
  function check(name, fromSource, fromConsumer) {
    const sourceKey = lockedLocation(source, fromSource, name);
    const consumerKey = lockedLocation(consumer, fromConsumer, name);
    const pair = `${sourceKey}\n${consumerKey}`;
    if (checked.has(pair)) return;
    checked.add(pair);
    const expected = source[sourceKey];
    const actual = consumer[consumerKey];
    assert.ok(expected.version && expected.integrity, `Missing source-lock identity: ${name}`);
    assert.equal(actual.version, expected.version, `Source lock version differs: ${name}`);
    assert.equal(actual.integrity, expected.integrity, `Source lock integrity differs: ${name}`);
    resolved.add(consumerKey);
    const children = requiredDependencies(expected);
    assert.deepEqual(requiredDependencies(actual), children, `Source lock dependencies differ: ${name}`);
    for (const child of children) check(child, sourceKey, consumerKey);
  }
  for (const name of dependencies) check(name, '', consumerPackage);
  return [...resolved].sort();
}

export function verifyModuleAncestors(consumer) {
  let directory = realpathSync(consumer);
  while (path.dirname(directory) !== directory) {
    directory = path.dirname(directory);
    const modules = path.join(directory, 'node_modules');
    if (lstatSync(modules, { throwIfNoEntry: false })) {
      throw new Error(`Ancestor node_modules can supply parser dependencies: ${modules}`);
    }
  }
}

function installAndVerify(session, mode, archive, sourceSha, manifest, referenceDigests, sourceLock) {
  const consumer = path.join(session, mode);
  mkdirSync(consumer);
  verifyModuleAncestors(consumer);
  writeFileSync(path.join(consumer, 'package.json'), JSON.stringify({ name: 'parser-verification-consumer', private: true }));
  runNode([npmCli(), 'install', archive, '--offline', '--omit=optional', '--ignore-scripts', '--no-audit', '--no-fund'], consumer);

  const installed = path.join(consumer, 'node_modules', packageName);
  const installedManifest = JSON.parse(readFileSync(path.join(installed, 'package.json'), 'utf8'));
  assert.deepEqual(installedManifest, manifest);
  const fileSha256 = verifyPayload(installed, referenceDigests);
  const consumerLockPath = path.join(consumer, 'package-lock.json');
  const consumerLock = JSON.parse(readFileSync(consumerLockPath, 'utf8'));
  const dependencyPaths = verifyDependencyLock(
    sourceLock.packages, consumerLock.packages, dependencyNames, `node_modules/${packageName}`,
  );
  const consumerModules = realpathSync(path.join(consumer, 'node_modules')) + path.sep;
  for (const location of dependencyPaths) {
    const metadata = realpathSync(path.join(consumer, location, 'package.json'));
    assert.ok(metadata.startsWith(consumerModules), 'Parser dependency escaped the external consumer');
    const version = JSON.parse(readFileSync(metadata, 'utf8')).version;
    assert.equal(version, consumerLock.packages[location].version, `Installed dependency version differs: ${location}`);
  }
  const fixturePath = path.join(repo, 'tests/unit/blueprint/discovery/extraction/generatedParserFixtures.ts');
  const { outputText } = ts.transpileModule(readFileSync(fixturePath, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  writeFileSync(path.join(consumer, 'generated-fixtures.cjs'), outputText);
  const proofPath = path.join(consumer, 'installed-proof.cjs');
  copyFileSync(path.join(scriptsRoot, 'installed-proof.cjs'), proofPath);
  process.stdout.write(runNode(['--no-global-search-paths', proofPath, mode, sourceSha], consumer));
  return {
    consumerLockSha256: sha256(consumerLockPath),
    lockedDependencyCount: dependencyPaths.length,
    fileSha256,
  };
}

function main(args) {
  const source = sourceState(repo);
  assert.ok(source.sourceClean, 'Parser verification needs a clean checkout');
  assert.ok(args.length === 0 || (args.length === 4 && args[0] === '--archive' && args[2] === '--sha256'
    && /^[a-f0-9]{64}$/.test(args[3])), 'Use verify.mjs [--archive FILE --sha256 HEX]');
  const session = mkdtempSync(path.join(realpathSync(os.tmpdir()), 'blueprint-parser-proof-'));
  const relative = path.relative(repo, session);
  assert.ok(relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative), 'Parser consumer must be outside the checkout');
  const sourceLockPath = path.join(repo, 'package-lock.json');
  const sourceLock = JSON.parse(readFileSync(sourceLockPath, 'utf8'));
  assert.equal(ts.version, sourceLock.packages['node_modules/typescript']?.version, 'Parser compiler differs from the source lock');
  const manifest = manifestFor(source.sourceSha, sourceLock);
  const supplied = args.length ? path.resolve(args[1]) : undefined;
  if (supplied !== undefined) assert.equal(sha256(supplied), args[3], 'Parser archive digest mismatch');
  const reference = buildArchive(session, manifest, true);
  const archive = supplied ?? reference.archive;
  const archiveSha256 = sha256(archive);
  if (supplied !== undefined) assert.equal(archiveSha256, args[3], 'Parser archive digest mismatch');

  const installed = installAndVerify(session, 'installed', archive, source.sourceSha, manifest, reference.fileSha256, sourceLock);
  const missingControl = buildArchive(session, manifest, false);
  const missing = installAndVerify(session, 'missing', missingControl.archive, source.sourceSha, manifest, missingControl.fileSha256, sourceLock);
  const finalSource = sourceState(repo);
  assert.deepEqual(finalSource, source, 'Parser sources changed during verification');
  assert.equal(sha256(archive), archiveSha256, 'Installed proof changed the supplied archive');

  const receipt = path.join(session, 'proof.json');
  writeFileSync(receipt, JSON.stringify({
    archive,
    archiveSha256,
    sourceSha: source.sourceSha,
    platform: process.platform,
    node: process.version,
    sourceLockSha256: sha256(sourceLockPath),
    compilerVersion: ts.version,
    installed,
    missing,
  }, null, 2) + '\n', { flag: 'wx' });
  process.stdout.write(JSON.stringify({ archive, archiveSha256, receipt }) + '\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write((error.stderr?.toString().trim() || error.message) + '\n');
    process.exitCode = 1;
  }
}
