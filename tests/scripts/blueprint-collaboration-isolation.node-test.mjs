import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';

const repo = process.cwd();
const launchers = [
  'scripts/blueprint-workbench.cjs', 'scripts/blueprint-practice.cjs', 'scripts/blueprint-discovery-parser.mjs',
  ...ts.sys.readDirectory('scripts/blueprint-standalone/template/bin', ['.js', '.cjs', '.mjs']),
];
const compiledOrSource = /^(?:src|dist|lib|scripts\/blueprint-standalone\/template\/lib|squire-blueprint-workbench\/lib)\/blueprint\/collaboration(?:\/|$)/i;
const relative = name => path.relative(repo, name).split(path.sep).join('/');
const productionConfig = ts.readConfigFile('tsconfig.json', ts.sys.readFile);
assert.equal(productionConfig.error, undefined);
const { options, errors } = ts.parseJsonConfigFileContent(productionConfig.config, ts.sys, repo);
assert.equal(errors.length, 0);
const cache = ts.createModuleResolutionCache(repo, ts.sys.useCaseSensitiveFileNames ? name => name : name => name.toLowerCase(), options);

function checkModule(file, source) {
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const problems = [];
  function edge(node, kind) {
    if (!node || !ts.isStringLiteralLike(node)) {
      // Existing application configuration loader. Its argument is the configured file,
      // and the Blueprint hosts do not use it. Changes to this expression require review.
      if (file === 'src/utils/DynamicConfiguration.ts' && ['require', 'require.resolve'].includes(kind)
          && node?.getText(parsed) === 'this.filePath') return;
      problems.push(file + ': review nonliteral ' + kind);
      return;
    }
    const spec = node.text.replaceAll('\\', '/');
    const target = spec.startsWith('.') ? path.resolve(path.dirname(file), spec) : path.resolve(repo, spec);
    // Built output and standalone paths can be absent in a clean checkout. Check
    // their lexical destinations as well as the compiler's paths/alias resolution.
    const resolved = ts.resolveModuleName(spec, path.resolve(file), options, ts.sys, cache).resolvedModule?.resolvedFileName;
    if (!compiledOrSource.test(file) && (compiledOrSource.test(relative(target)) || (resolved && compiledOrSource.test(relative(resolved))))) {
      problems.push(file + ': ' + kind + ' reaches collaboration');
    }
  }
  function visit(node) {
    if (ts.isIdentifier(node) && node.text === 'require') {
      const parent = node.parent;
      const directCall = ts.isCallExpression(parent) && parent.expression === node;
      const member = ts.isPropertyAccessExpression(parent) && parent.expression === node;
      const directResolve = member && parent.name.text === 'resolve'
        && ts.isCallExpression(parent.parent) && parent.parent.expression === parent;
      const moduleRequire = ts.isPropertyAccessExpression(parent) && parent.name === node
        && ts.isIdentifier(parent.expression) && parent.expression.text === 'module'
        && ts.isCallExpression(parent.parent) && parent.parent.expression === parent;
      if (!directCall && !moduleRequire && !directResolve && !(member && ['cache', 'main'].includes(parent.name.text))) {
        problems.push(file + ': review indirect require');
      }
    }
    if (ts.isIdentifier(node) && (node.text === 'createRequire' || node.text === 'getBuiltinModule')) {
      problems.push(file + ': review module loader ' + node.text);
    }
    if (ts.isImportDeclaration(node)) edge(node.moduleSpecifier, 'import');
    else if (ts.isExportDeclaration(node) && node.moduleSpecifier) edge(node.moduleSpecifier, 're-export');
    else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) edge(node.moduleReference.expression, 'import-equals');
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) edge(node.argument.literal, 'import type');
    else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (callee.kind === ts.SyntaxKind.ImportKeyword) edge(node.arguments[0], 'dynamic import');
      else if (ts.isIdentifier(callee) && callee.text === 'require') edge(node.arguments[0], 'require');
      else if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)) {
        if (callee.expression.text === 'require' && callee.name.text === 'resolve') edge(node.arguments[0], 'require.resolve');
        if (callee.expression.text === 'module' && callee.name.text === 'require') edge(node.arguments[0], 'module.require');
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(parsed);
  return problems;
}

test('all production modules and Blueprint launchers keep collaboration isolated', () => {
  const sources = ts.sys.readDirectory('src', ['.ts', '.js', '.cts', '.mts', '.tsx', '.jsx', '.cjs', '.mjs']);
  assert.ok(sources.includes('src/index.ts'));
  assert.ok(launchers.includes('scripts/blueprint-standalone/template/bin/squire-blueprint-workbench.cjs'));
  assert.ok(launchers.includes('scripts/blueprint-standalone/template/bin/squire-blueprint-practice.cjs'));
  const problems = [...sources, ...launchers].flatMap(file => checkModule(file, fs.readFileSync(file, 'utf8')));
  assert.deepEqual(problems, []);
});

// Package entry points can expose an otherwise unreferenced compiled module.
test('the application package keeps its reviewed entry surface', () => {
  const manifest = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  assert.equal(manifest.main, 'dist/index.js');
  for (const key of ['module', 'exports', 'imports', 'bin', 'browser', 'types', 'typings', 'typesVersions']) {
    assert.equal(manifest[key], undefined, 'Review new package field: ' + key);
  }
  for (const [name, command] of Object.entries(manifest.scripts)) {
    assert.doesNotMatch(command.replaceAll('\\', '/'), /\b(?:src|dist|lib)\/blueprint\/collaboration\//i, name);
  }
});

const probe = 'src/blueprint/workbench/server.ts';
const target = '../collaboration/validateExternalProjection';
for (const [kind, program] of [
  ['import', "import { validateExternalProjection } from '" + target + "';"],
  ['re-export', "export * from '" + target + "';"],
  ['dynamic import', "import('" + target + ".js');"],
  ['require', "require('" + target + "');"],
  ['require.resolve', "require.resolve('" + target + "');"],
  ['module.require', "module.require('" + target + "');"],
  ['import-equals', "import validator = require('" + target + "');"],
]) {
  test('detects an independent incoming ' + kind + ' edge', () => {
    assert.deepEqual(checkModule(probe, program), [probe + ': ' + kind + ' reaches collaboration']);
  });
}

test('detects a named re-export and an exported dynamic loader', () => {
  assert.deepEqual(checkModule(probe, "export { validateExternalProjection as check } from '" + target + "';"), [probe + ': re-export reaches collaboration']);
  assert.deepEqual(checkModule(probe, "export const load = () => import('" + target + "');"), [probe + ': dynamic import reaches collaboration']);
});

test('checks helpers, compiled launcher targets and computed loaders', () => {
  const bin = 'scripts/blueprint-standalone/template/bin/squire-blueprint-workbench.cjs';
  assert.deepEqual(checkModule(bin, "require('../lib/blueprint/collaboration/helper.js')"), [bin + ': require reaches collaboration']);
  assert.deepEqual(checkModule(probe, 'import(selectedModule)'), [probe + ': review nonliteral dynamic import']);
  assert.deepEqual(checkModule(probe, "import 'squire-blueprint-workbench/lib/blueprint/collaboration/helper.js'"), [probe + ': import reaches collaboration']);
  assert.deepEqual(checkModule(probe, 'const load = require; load(selectedModule)'), [probe + ': review indirect require']);
  assert.deepEqual(checkModule(probe, 'const resolve = require.resolve; resolve(selectedModule)'), [probe + ': review indirect require']);
  assert.deepEqual(checkModule('src/blueprint/collaboration/validateExternalProjection.ts', "import './helper'"), []);
});
