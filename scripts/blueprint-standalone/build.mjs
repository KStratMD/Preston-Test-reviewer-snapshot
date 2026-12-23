#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { builtinModules, createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { normalizeLauncherModes } from './launcher-modes.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));
const defaultRepo = path.resolve(here, '../..');
const require = createRequire(import.meta.url);
const ts = require('typescript');
export const bundledDependencyNames = Object.freeze(['lodash', 'papaparse', 'pdfjs-dist', 'pend', 'sax', 'xml2js', 'xmlbuilder', 'yauzl', 'zod']);
const packages = bundledDependencyNames;
const parserPayload = new Map([
  ['papaparse', /^(?:LICENSE|package\.json|papaparse\.js)$/],
  ['pdfjs-dist', /^(?:LICENSE|package\.json|legacy\/build\/pdf(?:\.worker)?\.mjs)$/],
  ['pend', /^(?:LICENSE|package\.json|index\.js)$/],
  ['sax', /^(?:LICENSE\.md|package\.json|lib\/sax\.js)$/],
  ['xml2js', /^(?:LICENSE|package\.json|lib\/[^/]+\.js)$/],
  ['xmlbuilder', /^(?:LICENSE|package\.json|lib\/[^/]+\.js)$/],
  ['yauzl', /^(?:LICENSE|package\.json|index\.js|fd-slicer\.js|crc32\.js)$/],
]);
const readJson = f => JSON.parse(fs.readFileSync(f, 'utf8'));
export const sha256 = f => createHash('sha256').update(fs.readFileSync(f)).digest('hex');
// Windows Node 22.23.x fs.cpSync silently copies nothing when a path holds a non-ASCII character,
// so trees are copied with an explicit walk. Symlinks and special files are refused (as filesBelow does).
export function copyTree(source, target) {
  const stat = fs.lstatSync(source);
  if (stat.isSymbolicLink()) throw new Error(`Symlink input forbidden: ${source}`);
  if (stat.isDirectory()) {
    fs.mkdirSync(target, { recursive: true });
    for (const entry of fs.readdirSync(source)) copyTree(path.join(source, entry), path.join(target, entry));
  } else if (stat.isFile()) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(source, target);
  } else throw new Error(`Unsupported file input: ${source}`);
}
// Git Bash resolves bare tar to GNU tar, which reads drive-letter paths as a remote host; use Windows' bsdtar there.
export function tarExecutable(platform = process.platform, env = process.env, exists = fs.existsSync) {
  if (platform !== 'win32') return 'tar';
  const candidate = path.win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  return exists(candidate) ? candidate : 'tar';
}
export function filesBelow(root) {
  const rootStat = fs.lstatSync(root);
  if (rootStat.isSymbolicLink()) throw new Error(`Symlink input forbidden: ${root}`);
  if (!rootStat.isDirectory()) throw new Error(`Directory input required: ${root}`);
  const files = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`Symlink input forbidden: ${file}`);
      if (entry.isDirectory()) walk(file);
      else if (entry.isFile()) files.push(path.relative(root, file).split(path.sep).join('/'));
      else throw new Error(`Unsupported file input: ${file}`);
    }
  }
  walk(root); return files.sort();
}
const contained = (root, file) => file === root || file.startsWith(root + path.sep);
function physicalPath(file) {
  let current = path.resolve(file);
  const suffix = [];
  for (;;) {
    try { return path.join(fs.realpathSync(current), ...suffix); }
    catch (error) {
      if (error.code !== 'ENOENT' || fs.lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) throw error;
      const parent = path.dirname(current);
      if (parent === current) throw error;
      suffix.unshift(path.basename(current)); current = parent;
    }
  }
}
function unsafeOutput(root, output, assets, inputs) {
  const within = (parent, child) => {
    const relative = path.relative(parent, child);
    return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
  };
  return (within(root, output) && !within(path.join(root, 'build'), output)) || within(output, root) || within(output, assets) || inputs.some(input => within(input, output) || within(output, input));
}
export function sourceState(repoRoot) {
  const git = args => execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' }).trim();
  return { sourceSha: git(['rev-parse', 'HEAD']), sourceClean: git(['status', '--porcelain', '--untracked-files=all']) === '' };
}
export function npmCli() {
  const dir = path.dirname(process.execPath);
  const cli = process.platform === 'win32' ? path.join(dir, 'node_modules/npm/bin/npm-cli.js') : path.resolve(dir, '../lib/node_modules/npm/bin/npm-cli.js');
  if (!fs.existsSync(cli)) throw new Error(`npm CLI absent next to running Node: ${cli}`);
  return cli;
}
function runNode(args, cwd) { return execFileSync(process.execPath, args, { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }); }
function sameSet(actual, expected, label) {
  const a = new Set(actual), e = new Set(expected);
  const diff = [...actual.filter(v => !e.has(v)).map(v => `unexpected ${v}`), ...expected.filter(v => !a.has(v)).map(v => `missing ${v}`)];
  if (diff.length || a.size !== actual.length || e.size !== expected.length) throw new Error(`${label}: ${diff.join(', ') || 'duplicate entries'}`);
}
// The worker heap policy reads the effective V8 heap ceiling. node:v8 stays out of allowedBuiltins: it is accepted only
// in this one emitted file, as the exact shape tsc emits for `import { getHeapStatistics } from 'node:v8'` —
// `const x = require("node:v8")` once, with every use `x.getHeapStatistics` called directly or as `(0, x.getHeapStatistics)()`.
// No other export (setFlagsFromString, ...), alias, element access or second binding is accepted.
const V8_SPEC = 'node:v8', V8_POLICY_FILE = 'blueprint/runtime/workerHeapPolicy.js';
function checkV8Use(relative, ast, requires) {
  const fail = why => [`${relative}: unsupported ${V8_SPEC} use (${why})`];
  if (requires.length !== 1) return fail('more than one require');
  const declaration = requires[0].parent;
  if (!ts.isVariableDeclaration(declaration) || declaration.initializer !== requires[0] || !ts.isIdentifier(declaration.name)) return fail('not a plain binding');
  if (!(declaration.parent.flags & ts.NodeFlags.Const)) return fail('binding is not const');
  const name = declaration.name.text;
  let uses = 0, bad = false;
  (function walk(node) {
    if (ts.isIdentifier(node) && node.text === name && node !== declaration.name) {
      const access = node.parent;
      const ok = ts.isPropertyAccessExpression(access) && access.expression === node && access.name.text === 'getHeapStatistics' &&
        ((ts.isCallExpression(access.parent) && access.parent.expression === access) ||
          (ts.isBinaryExpression(access.parent) && access.parent.operatorToken.kind === ts.SyntaxKind.CommaToken && access.parent.right === access &&
            ts.isNumericLiteral(access.parent.left) && ts.isParenthesizedExpression(access.parent.parent) &&
            ts.isCallExpression(access.parent.parent.parent) && access.parent.parent.parent.expression === access.parent.parent));
      if (ok) uses++; else bad = true;
    }
    ts.forEachChild(node, walk);
  })(ast);
  if (bad) return fail('binding used other than to call getHeapStatistics');
  if (!uses) return fail('binding unused');
  return [];
}
export function checkRequires(libDir, bundled) {
  const violations = [], builtins = new Set(builtinModules.flatMap(v => [v.replace(/^node:/, ''), 'node:' + v.replace(/^node:/, '')]));
  const allowedBuiltins = new Set(['crypto', 'fs', 'path', 'perf_hooks', 'util/types', 'worker_threads']);
  const transport = 'blueprint/ai/transport.js';
  const builtinOwners = new Map([
    ['http', new Set([transport, 'blueprint/practice/server.js', 'blueprint/workbench/server.js'])],
    ['https', new Set([transport])],
    ['dns/promises', new Set([transport])],
    ['net', new Set([transport, 'blueprint/ai/destination.js'])],
    ['tls', new Set([transport])],
    ['async_hooks', new Set(['blueprint/workbench/aiHost.js'])],
    ['os', new Set(['blueprint/ai/listeners.js', 'blueprint/practice/server.js', 'blueprint/standalone/launch.js'])],
    ['util', new Set(['blueprint/ai/credentials.js', 'blueprint/ai/generator.js', 'blueprint/discovery/extraction/workerHost.js'])],
  ]);
  for (const relative of filesBelow(libDir).filter(f => f.endsWith('.js'))) {
    const filename = path.join(libDir, relative);
    const ast = ts.createSourceFile(filename, fs.readFileSync(filename, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    let resolverCount = 0;
    const v8Requires = [];
    function visit(node) {
      // Drift checks over trusted emitted code, not a JavaScript sandbox.
      if (ts.isPropertyAccessExpression(node) && (['getBuiltinModule', '_load', '_resolveFilename'].includes(node.name.text) || (node.expression.getText(ast) === 'module' && node.name.text === 'constructor'))) violations.push(`${relative}: unsupported module loader ${node.getText(ast)}`);
      if (ts.isElementAccessExpression(node)) {
        const key = node.argumentExpression;
        if ((ts.isStringLiteralLike(key) && ['require', 'createRequire', 'getBuiltinModule', '_load', '_resolveFilename'].includes(key.text)) || (!ts.isStringLiteralLike(key) && ['module', 'process'].includes(node.expression.getText(ast)))) violations.push(`${relative}: unsupported module loader ${node.getText(ast)}`);
      }
      if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && node.expression.getText(ast) === 'require') {
        resolverCount++;
        const call = node.parent, arrow = call?.parent, parameter = arrow?.parent;
        if (!(relative === 'blueprint/runtime/workerLaunch.js' && ts.isCallExpression(call) && call.expression === node && call.getText(ast) === "require.resolve('ts-node/register/transpile-only')" && ts.isArrowFunction(arrow) && ts.isParameter(parameter) && parameter.name.getText(ast) === 'resolveTsNode')) violations.push(`${relative}: unexpected resolver expression ${node.getText(ast)}`);
      }
      if (ts.isIdentifier(node) && node.text === 'require') {
        const parent = node.parent;
        const directCall = ts.isCallExpression(parent) && parent.expression === node;
        const resolver = (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === node;
        if (!directCall && !resolver) violations.push(`${relative}: require used as a value`);
      }
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        if (callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isPropertyAccessExpression(callee) && ['require', 'createRequire'].includes(callee.name.text)) || (ts.isElementAccessExpression(callee) && ts.isStringLiteralLike(callee.argumentExpression) && ['require', 'createRequire'].includes(callee.argumentExpression.text)) || (ts.isIdentifier(callee) && callee.text === 'createRequire')) violations.push(`${relative}: unsupported module loader ${callee.getText(ast)}`);
        if (ts.isIdentifier(callee) && callee.text === 'require') {
          const arg = node.arguments[0];
          if (node.arguments.length !== 1 || !arg || !ts.isStringLiteralLike(arg)) violations.push(`${relative}: dynamic require`);
          else {
            const spec = arg.text;
            if (spec.startsWith('.')) {
              try { const resolved = createRequire(filename).resolve(spec); if (!contained(fs.realpathSync(libDir), fs.realpathSync(resolved))) throw new Error(); }
              catch { violations.push(`${relative}: unresolved/outside relative require ${spec}`); }
            } else if (spec === V8_SPEC && relative === V8_POLICY_FILE) {
              v8Requires.push(node); // shape checked after the walk: one const binding read only by getHeapStatistics()
            } else if (builtins.has(spec) && !allowedBuiltins.has(spec.replace(/^node:/, ''))
              && !builtinOwners.get(spec.replace(/^node:/, ''))?.has(relative)) {
              violations.push(`${relative}: forbidden builtin ${spec}`);
            } else if (!builtins.has(spec)) {
              const identity = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
              if (!bundled.includes(identity)) violations.push(`${relative}: forbidden require ${spec}`);
              else {
                try {
                  const staged = path.resolve(libDir, '../node_modules', identity);
                  const root = fs.existsSync(staged) ? staged : path.join(defaultRepo, 'node_modules', identity);
                  const resolved = createRequire(path.join(root, 'package.json')).resolve(spec);
                  if (!contained(fs.realpathSync(root), fs.realpathSync(resolved))) throw new Error();
                } catch { violations.push(`${relative}: unresolved bundled subpath ${spec}`); }
              }
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(ast);
    if (v8Requires.length) violations.push(...checkV8Use(relative, ast, v8Requires));
    if (resolverCount && (relative !== 'blueprint/runtime/workerLaunch.js' || resolverCount !== 1)) violations.push(`${relative}: unexpected resolver count ${resolverCount}`);
    if (relative === 'blueprint/githubReviews.js' || relative.startsWith('cli/')) violations.push(`${relative}: forbidden product module`);
  }
  return violations;
}
export function verifyDependencyTree(name, root, stage) {
  const record = readJson(path.join(here, 'dependency-integrity.json')).dependencies[name];
  if (!record || !['source', 'shipped'].includes(stage)) throw new Error(`Unknown dependency integrity scope: ${name}/${stage}`);
  const files = filesBelow(root), digest = createHash('sha256');
  for (const file of files) digest.update(file + '\0' + sha256(path.join(root, file)) + '\n');
  if (files.length !== record[stage].count || digest.digest('hex') !== record[stage].sha256) throw new Error(`Dependency integrity mismatch: ${name}/${stage}`);
  const meta = readJson(path.join(root, 'package.json'));
  const optional = Object.keys(meta.optionalDependencies ?? {});
  const knownOptional = name === 'pdfjs-dist' && stage === 'source' ? ['@napi-rs/canvas'] : [];
  if (meta.version !== record.version || Object.keys(meta.dependencies ?? {}).some(dependency => !packages.includes(dependency)) ||
    Object.keys(meta.peerDependencies ?? {}).length || optional.join(',') !== knownOptional.join(',') ||
    ['preinstall', 'install', 'postinstall', 'prepare'].some(key => Object.hasOwn(meta.scripts ?? {}, key))) throw new Error(`Dependency metadata mismatch: ${name}`);
  if (name === 'pdfjs-dist' && stage === 'shipped') checkBundledPdfLoaders(root, record.loaders);
  return files;
}
function dependencyInventory(repoRoot) {
  return Object.fromEntries(packages.map(name => {
    const root = path.join(repoRoot, 'node_modules', name), before = verifyDependencyTree(name, root, 'source');
    const parserFiles = parserPayload.get(name);
    const shipped = parserFiles ? before.filter(file => parserFiles.test(file)) : before.filter(file => name !== 'zod' || !file.startsWith('src/'));
    return [name, { before, shipped }];
  }));
}

function bundledPackageMetadata(name, source) {
  if (name !== 'pdfjs-dist' && name !== 'xmlbuilder') return fs.readFileSync(source);
  const metadata = readJson(source);
  if (name === 'pdfjs-dist') {
    delete metadata.optionalDependencies;
    delete metadata.types;
    metadata.main = 'legacy/build/pdf.mjs';
    metadata.description += ' Package metadata modified for the Squire Blueprint standalone text extractor.';
  } else {
    delete metadata.typings;
    delete metadata.types;
  }
  return Buffer.from(JSON.stringify(metadata, null, 2) + '\n');
}

function replacePdfLoader(source, match, replacement) {
  assert.equal([...source.matchAll(match)].length, 1, 'Expected one pinned PDF.js loader');
  return source.replace(match, replacement);
}

function bundledPdfSource(file, source) {
  const notice = '/* Modified for the Squire Blueprint standalone text extractor. */\n';
  if (file === 'legacy/build/pdf.mjs') {
    // This package extracts text. Loading a native renderer from an ancestor
    // node_modules would bypass the dependency closure even without metadata.
    source = replacePdfLoader(source, / {2}let canvas;\r?\n {2}try \{[\s\S]*?(?= {2}if \(!globalThis\.DOMMatrix\))/g, '  const canvas = undefined;\n');
    source = replacePdfLoader(source, / {4}const require = process\.getBuiltinModule\("module"\)\.createRequire\(import\.meta\.url\);\s+const canvas = require\("@napi-rs\/canvas"\);\s+return canvas\.createCanvas\(width, height\);/g,
      '    throw new Error("Canvas rendering is unavailable in standalone text extraction");');
    return notice + replacePdfLoader(source, /await import\(\s*\/\*webpackIgnore: true\*\/\s*\/\*@vite-ignore\*\/\s*this\.workerSrc\)/g,
      'await import("./pdf.worker.mjs")');
  }
  if (file === 'legacy/build/pdf.worker.mjs') {
    return notice + replacePdfLoader(source, /await import\(\s*\/\*webpackIgnore: true\*\/\s*\/\*@vite-ignore\*\/\s*`\$\{WasmImage\.#wasmUrl\}\$\{this\._noWasmFilename\}`\)/g,
      'await Promise.reject(new Error("Image decoder assets are unavailable in standalone text extraction"))');
  }
  return source;
}

function checkBundledPdfLoaders(root, expected) {
  const loaders = {};
  for (const file of ['legacy/build/pdf.mjs', 'legacy/build/pdf.worker.mjs']) {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const dynamic = [], builtins = [];
    (function visit(node) {
      if (ts.isCallExpression(node)) {
        const callee = node.expression.getText(ast);
        if (node.expression.kind === ts.SyntaxKind.ImportKeyword || callee === 'process.getBuiltinModule') {
          assert.equal(node.arguments.length, 1, 'Pinned PDF.js loader arity');
          assert.ok(ts.isStringLiteral(node.arguments[0]), 'Pinned PDF.js loader target must be literal');
          (callee === 'process.getBuiltinModule' ? builtins : dynamic).push(node.arguments[0].text);
        }
        assert.ok(!/\b(?:createRequire|require)\b/.test(callee), 'Unexpected PDF.js require loader');
      }
      ts.forEachChild(node, visit);
    })(ast);
    loaders[file] = { dynamic, builtins };
  }
  assert.deepEqual(loaders, expected, 'Reviewed PDF.js loader inventory');
}

export function expectedWorkerInventory() {
  const { parserWorker: entry, parserFormats: formats } = readJson(path.join(here, 'assets.json'));
  const { parserWorker: { dependencies, runtimeImport }, dependencies: pins } = readJson(path.join(here, 'dependency-integrity.json'));
  assert.equal(entry, 'scripts/blueprint-discovery-parser.mjs');
  sameSet(dependencies, [...parserPayload.keys()], 'Parser dependency ownership');
  assert.ok(dependencies.every(name => pins[name] && packages.includes(name)), 'Parser dependencies must be pinned and shipped');
  return { entry, formats, dependencies, runtimeImport };
}

export function acceptsParserWorkerLoader(file, source) {
  try {
    assertParserWorkerLoaders(file, source);
    return true;
  } catch {
    return false;
  }
}

function assertParserWorkerLoaders(worker, source) {
  const { entry, runtimeImport } = expectedWorkerInventory();
  assert.equal(worker, entry);
  const relativeImports = [
    '../dist/blueprint/discovery/limits.js',
    '../dist/blueprint/discovery/extraction/workerJob.js',
    '../dist/blueprint/runtime/workerHeapPolicy.js',
  ];
  const ast = ts.createSourceFile(worker, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const imported = ast.statements.filter(ts.isImportDeclaration).map(node => node.moduleSpecifier.text);
  sameSet(imported, ['node:worker_threads', ...relativeImports], 'Parser worker imports');
  const dynamic = [];
  (function walk(node) {
    if ((ts.isExportDeclaration(node) && node.moduleSpecifier) || ts.isImportEqualsDeclaration(node)) {
      throw new Error('Unexpected standalone parser worker module declaration');
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText(ast);
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        assert.equal(node.arguments.length, 1);
        assert.ok(ts.isStringLiteral(node.arguments[0]));
        dynamic.push(node.arguments[0].text);
      } else if (/\b(?:require|createRequire|getBuiltinModule)\b/.test(callee)) {
        throw new Error('Unexpected standalone parser worker loader');
      }
    }
    ts.forEachChild(node, walk);
  })(ast);
  assert.deepEqual(dynamic, [runtimeImport]);
}

function bundledParserWorker(repoRoot, worker) {
  const source = fs.readFileSync(path.join(repoRoot, worker), 'utf8').replace(/\r\n/g, '\n');
  assertParserWorkerLoaders(worker, source);
  return source.replaceAll("from '../dist/blueprint/", "from '../lib/blueprint/");
}

export function expectedParserWorkerSha256(repoRoot = defaultRepo) {
  const { entry } = expectedWorkerInventory();
  return createHash('sha256').update(bundledParserWorker(repoRoot, entry), 'utf8').digest('hex');
}
export function checkExports(root, inventory) {
  const unsupported = [], supported = [];
  function walk(value, conditions = []) {
    if (typeof value === 'string') {
      if (conditions.includes('@zod/source')) { unsupported.push({ conditions, target: value, supported: false }); return; }
      const unknown = conditions.find(c => !['import', 'require', 'default', 'types', 'node', 'module-sync'].includes(c) && !c.startsWith('.'));
      if (unknown) throw new Error(`Unknown export condition ${unknown}`);
      const target = value.replace(/^\.\//, '');
      if (!value.startsWith('./') || target.split('/').includes('..')) throw new Error(`Invalid export target ${value}`);
      const pattern = new RegExp('^' + target.split('*').map(v => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
      const matches = inventory.filter(f => pattern.test(f));
      if (!matches.length) throw new Error(`Missing supported export target ${value}`);
      for (const file of matches) if (!fs.statSync(path.join(root, file)).isFile()) throw new Error(`Missing export ${file}`);
      supported.push({ conditions, target: value, files: matches });
    } else if (Array.isArray(value)) value.forEach(v => walk(v, conditions));
    else if (value && typeof value === 'object') for (const [condition, child] of Object.entries(value)) walk(child, [...conditions, condition]);
  }
  walk(readJson(path.join(root, 'package.json')).exports);
  return { supported, unsupported };
}

function bundledThirdPartyNotices(modulesRoot) {
  let notices = '# Third-party notices\n';
  for (const name of packages) {
    const root = path.join(modulesRoot, name);
    const meta = readJson(path.join(root, 'package.json'));
    const license = ['LICENSE', 'LICENSE.md'].find(file => fs.existsSync(path.join(root, file)));
    if (!license) throw new Error(`Missing licence ${name}`);
    notices += `\n## ${meta.name} ${meta.version} (${meta.license})\n\n`;
    if (name === 'pdfjs-dist') notices += 'The standalone text extractor modifies the Node builds and package metadata. It uses a bundled worker and disables native rendering and external image decoder assets.\n\n';
    notices += fs.readFileSync(path.join(root, license), 'utf8') + '\n';
  }
  return notices;
}

export async function buildStandalone({ repoRoot = defaultRepo, outRoot = 'build/blueprint-standalone', allowDirty = false, stagingHook, assetSourceRoot = repoRoot, closureOverride } = {}) {
  repoRoot = path.resolve(repoRoot);
  const controlBuild = stagingHook !== undefined || closureOverride !== undefined || physicalPath(assetSourceRoot) !== physicalPath(repoRoot) || physicalPath(repoRoot) !== physicalPath(defaultRepo);
  if (controlBuild && !allowDirty) throw new Error('Control build requires allowDirty');
  outRoot = path.resolve(repoRoot, outRoot);
  // Protect the actual builder inputs even when a test supplies a different repo root.
  const assetRoot = path.resolve(assetSourceRoot);
  const assetPaths = readJson(path.join(here, 'assets.json')).roots.map(root => path.resolve(assetRoot, root));
  const inputs = [path.join(repoRoot, 'src'), path.join(repoRoot, 'scripts'), path.join(repoRoot, 'node_modules'), path.join(defaultRepo, 'src'), path.join(defaultRepo, 'scripts'), path.join(defaultRepo, 'node_modules'), here, ...assetPaths];
  if (unsafeOutput(repoRoot, outRoot, assetRoot, inputs)) throw new Error(`Unsafe build outRoot: ${outRoot}`);
  try {
    if (unsafeOutput(physicalPath(repoRoot), physicalPath(outRoot), physicalPath(assetRoot), inputs.map(physicalPath))) throw new Error('Output aliases protected input');
    const stat = fs.lstatSync(outRoot, { throwIfNoEntry: false });
    if (stat && (!stat.isDirectory() || stat.isSymbolicLink() || fs.readdirSync(outRoot).length !== 0)) throw new Error('Output directory must be absent or empty');
  } catch (cause) { throw new Error(`Unsafe build outRoot: ${outRoot}`, { cause }); }
  const source = sourceState(repoRoot);
  if (!source.sourceClean && !allowDirty) throw new Error('Dirty source requires --allow-dirty; not a release build');
  const state = { ...source, sourceClean: source.sourceClean && !controlBuild };
  const lock = readJson(path.join(repoRoot, 'package-lock.json'));
  const dependencies = Object.fromEntries(packages.map(name => {
    const dependencyRoot = path.join(repoRoot, 'node_modules', name);
    const dependencyStat = fs.lstatSync(dependencyRoot);
    if (dependencyStat.isSymbolicLink()) throw new Error(`Symlink input forbidden: ${dependencyRoot}`);
    if (!dependencyStat.isDirectory()) throw new Error(`Directory input required: ${dependencyRoot}`);
    const locked = lock.packages[`node_modules/${name}`];
    const pinned = readJson(path.join(here, 'dependency-integrity.json')).dependencies[name];
    if (!pinned || locked.integrity !== pinned.integrity || locked.version !== pinned.version) throw new Error(`Dependency lock integrity mismatch: ${name}`);
    const version = locked.version;
    if (readJson(path.join(repoRoot, 'node_modules', name, 'package.json')).version !== version) throw new Error(`Installed ${name} does not match lockfile`);
    return [name, version];
  }));
  const stagingDir = path.join(outRoot, 'staging'); fs.mkdirSync(stagingDir, { recursive: true });
  const compiled = runNode([path.join(repoRoot, 'node_modules/typescript/bin/tsc'), '--project', path.join(here, 'tsconfig.json'), '--outDir', path.join(stagingDir, 'lib'), '--listEmittedFiles'], repoRoot);
  const sources = (closureOverride ?? readJson(path.join(here, 'closure.json'))).sources;
  const assets = readJson(path.join(here, 'assets.json'));
  for (const source of sources) if (!/^src\/.*\.ts$/.test(source) || /(^src\/types\/|^src\/cli\/|githubReviews|^src\/interfaces\/IConnector\.ts)/.test(source)) throw new Error(`Forbidden closure source ${source}`);
  const emitted = compiled.split(/\r?\n/).filter(v => v.startsWith('TSFILE: ')).map(v => path.relative(stagingDir, v.slice(8)).split(path.sep).join('/'));
  sameSet(emitted, [...sources.map(f => f.replace(/^src\//, 'lib/').replace(/\.ts$/, '.js')),
    ...assets.compiled.map(file => file.replace(/^src\//, 'lib/'))], 'Compiler closure');
  const violations = checkRequires(path.join(stagingDir, 'lib'), packages);
  if (violations.length) throw new Error(violations.join('\n'));
  const actualAssets = assets.roots.flatMap(root => filesBelow(path.join(assetSourceRoot, root)).map(f => `${root}/${f}`));
  sameSet(actualAssets, [...assets.include, ...assets.excluded.map(v => v.path)], 'Asset inventory');
  for (const file of [...assets.include, ...assets.compiled]) {
    const target = path.join(stagingDir, file.replace(/^src\//, 'lib/'));
    fs.mkdirSync(path.dirname(target), { recursive: true }); fs.copyFileSync(path.join(assetSourceRoot, file), target);
  }
  const worker = path.join(stagingDir, assets.parserWorker);
  fs.mkdirSync(path.dirname(worker), { recursive: true });
  fs.writeFileSync(worker, bundledParserWorker(repoRoot, assets.parserWorker));
  copyTree(path.join(here, 'template'), stagingDir);
  for (const kind of ['practice', 'workbench']) fs.chmodSync(path.join(stagingDir, `bin/squire-blueprint-${kind}.cjs`), 0o755);
  fs.copyFileSync(path.join(repoRoot, 'LICENSE'), path.join(stagingDir, 'LICENSE'));
  const inventory = dependencyInventory(repoRoot);
  for (const name of packages) {
    const source = path.join(repoRoot, 'node_modules', name), target = path.join(stagingDir, 'node_modules', name);
    for (const file of inventory[name].shipped) {
      const destination = path.join(target, file);
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      const input = path.join(source, file);
      if (file === 'package.json') fs.writeFileSync(destination, bundledPackageMetadata(name, input));
      else if (name === 'pdfjs-dist' && file.endsWith('.mjs')) fs.writeFileSync(destination, bundledPdfSource(file, fs.readFileSync(input, 'utf8')));
      else fs.copyFileSync(input, destination);
    }
    const stagedRoot = fs.lstatSync(target);
    if (stagedRoot.isSymbolicLink() || !stagedRoot.isDirectory()) throw new Error(`Unsafe staged dependency root: ${target}`);
    sameSet(filesBelow(target), inventory[name].shipped, `${name} staged inventory`);
    verifyDependencyTree(name, target, 'shipped');
    inventory[name].exports = checkExports(target, inventory[name].shipped);
  }
  fs.writeFileSync(path.join(stagingDir, 'THIRD-PARTY-NOTICES.md'), bundledThirdPartyNotices(path.join(stagingDir, 'node_modules')));
  const node = readJson(path.join(repoRoot, 'package.json')).engines.node;
  const pkg = { name: 'squire-blueprint-workbench', version: '0.1.0', private: true, license: 'MIT', engines: { node }, bin: { 'squire-blueprint-practice': 'bin/squire-blueprint-practice.cjs', 'squire-blueprint-workbench': 'bin/squire-blueprint-workbench.cjs' }, dependencies, bundleDependencies: packages };
  fs.writeFileSync(path.join(stagingDir, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
  if (stagingHook) await stagingHook(stagingDir);
  const files = Object.fromEntries(filesBelow(stagingDir).map(f => [f, sha256(path.join(stagingDir, f))]));
  const distribution = { version: pkg.version, ...state, node, dependencies, dependencyInventory: inventory, files };
  fs.writeFileSync(path.join(stagingDir, 'DISTRIBUTION.json'), JSON.stringify(distribution, null, 2) + '\n');
  const destination = path.join(outRoot, 'out'); fs.mkdirSync(destination);
  const result = JSON.parse(runNode([npmCli(), 'pack', '--ignore-scripts', '--json', '--pack-destination', destination], stagingDir));
  const tarball = path.join(destination, result[0].filename);
  normalizeLauncherModes(tarball);
  const digest = sha256(tarball);
  fs.writeFileSync(tarball + '.sha256', `${digest}  ${path.basename(tarball)}\n`);
  return { tarball, sha256: digest, stagingDir, distribution };
}
export function checkPackageEntryPoints(pkg) {
  assert.deepEqual(pkg.bin, {
    'squire-blueprint-practice': 'bin/squire-blueprint-practice.cjs',
    'squire-blueprint-workbench': 'bin/squire-blueprint-workbench.cjs',
  }, 'Unexpected package launcher');
  for (const field of ['main', 'module', 'exports', 'imports', 'browser', 'types', 'typings', 'typesVersions']) {
    assert.equal(Object.hasOwn(pkg, field), false, `Unexpected package entry point: ${field}`);
  }
}
export function checkContents({ repoRoot = defaultRepo, tarball }) {
  const allEntries = execFileSync(tarExecutable(), ['-tzf', tarball], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).trim().split(/\r?\n/);
  const entries = allEntries.filter(f => !f.endsWith('/'));
  for (const f of allEntries) {
    if (!f.startsWith('package/') || f.split('/').some(p => p === '..' || p === '.')) throw new Error(`Unsafe tar path ${f}`);
    const declaration = /^package\/node_modules\/zod\/(?!src\/).*\.d\.(?:ts|cts)$/.test(f);
    if (/(?:tsconfig|ts-node|typescript|(^|\/)src\/|(^|\/)cli\/|githubReviews|\.env|squire-practice\.json|synthetic-credential|holdout|private-evals)/.test(f) || (!declaration && /\.ts$/.test(f))) throw new Error(`Forbidden package path ${f}`);
  }
  const closure = readJson(path.join(here, 'closure.json')), assets = readJson(path.join(here, 'assets.json'));
  const inventory = dependencyInventory(repoRoot);
  const expected = ['package.json', 'README.md', 'LICENSE', 'THIRD-PARTY-NOTICES.md', 'DISTRIBUTION.json', 'bin/node-check.cjs', 'bin/squire-blueprint-practice.cjs', 'bin/squire-blueprint-workbench.cjs', assets.parserWorker, ...closure.sources.map(f => f.replace(/^src\//, 'lib/').replace(/\.ts$/, '.js')), ...[...assets.include, ...assets.compiled].map(f => f.replace(/^src\//, 'lib/')), ...packages.flatMap(name => inventory[name].shipped.map(f => `node_modules/${name}/${f}`))];
  sameSet(entries, expected.map(f => 'package/' + f), 'Tarball contents');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'blueprint-content-'));
  try {
    const verbose = execFileSync(tarExecutable(), ['-tvzf', tarball], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
    for (const line of verbose.trim().split(/\r?\n/)) if (!['-', 'd'].includes(line[0])) throw new Error(`Non-regular tar entry ${line}`);
    execFileSync(tarExecutable(), ['-xzf', tarball, '-C', temp]);
    const root = path.join(temp, 'package'), distribution = readJson(path.join(root, 'DISTRIBUTION.json'));
    sameSet(Object.keys(distribution.files), expected.filter(f => f !== 'DISTRIBUTION.json'), 'Distribution inventory');
    for (const [file, digest] of Object.entries(distribution.files)) assert.equal(sha256(path.join(root, file)), digest, `Distribution hash ${file}`);
    for (const file of [...assets.include, ...assets.compiled]) assert.equal(sha256(path.join(root, file.replace(/^src\//, 'lib/'))), sha256(path.join(repoRoot, file)), `Asset bytes ${file}`);
    assert.equal(fs.readFileSync(path.join(root, assets.parserWorker), 'utf8'), bundledParserWorker(repoRoot, assets.parserWorker));
    const pkg = readJson(path.join(root, 'package.json')), lock = readJson(path.join(repoRoot, 'package-lock.json'));
    assert.equal(pkg.private, true); assert.equal(pkg.scripts, undefined); assert.equal(pkg.engines.node, readJson(path.join(repoRoot, 'package.json')).engines.node);
    assert.equal(pkg.name, 'squire-blueprint-workbench'); assert.equal(pkg.version, '0.1.0'); assert.equal(pkg.license, 'MIT');
    checkPackageEntryPoints(pkg);
    assert.deepEqual(Object.keys(pkg.dependencies).sort(), packages); assert.deepEqual(pkg.bundleDependencies, packages);
    assert.deepEqual(distribution.dependencies, pkg.dependencies); assert.equal(distribution.node, pkg.engines.node); assert.equal(distribution.version, pkg.version);
    for (const name of packages) {
      assert.equal(pkg.dependencies[name], lock.packages[`node_modules/${name}`].version);
      verifyDependencyTree(name, path.join(root, 'node_modules', name), 'shipped');
      assert.equal(lock.packages[`node_modules/${name}`].integrity, readJson(path.join(here, 'dependency-integrity.json')).dependencies[name].integrity, `Dependency lock integrity ${name}`);
      assert.equal(readJson(path.join(root, 'node_modules', name, 'package.json')).version, pkg.dependencies[name]);
      assert.deepEqual(fs.readFileSync(path.join(root, 'node_modules', name, 'package.json')),
        bundledPackageMetadata(name, path.join(repoRoot, 'node_modules', name, 'package.json')));
      checkExports(path.join(root, 'node_modules', name), inventory[name].shipped);
      assert.deepEqual(distribution.dependencyInventory[name].shipped, inventory[name].shipped);
    }
    for (const kind of ['practice', 'workbench']) {
      const name = `bin/squire-blueprint-${kind}.cjs`, file = path.join(root, name);
      assert.equal(fs.readFileSync(file, 'utf8').split('\n')[0], '#!/usr/bin/env node');
      assert.equal(sha256(file), sha256(path.join(here, 'template', name)));
      const line = verbose.split(/\r?\n/).find(v => v.endsWith('package/' + name));
      // npm pack marks declared launchers executable in the archive on every OS.
      // Require those bits regardless of the verifier platform.
      assert.match(line, /^-rwxr-xr-x/);
    }
    assert.deepEqual(checkRequires(path.join(root, 'lib'), packages), []);
    return distribution;
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.some(v => v !== '--allow-dirty') || args.length > 1) throw new Error('Usage: build.mjs [--allow-dirty]');
  buildStandalone({ allowDirty: args.includes('--allow-dirty') }).then(result => console.log(JSON.stringify(result, null, 2))).catch(error => { console.error(error); process.exitCode = 1; });
}
