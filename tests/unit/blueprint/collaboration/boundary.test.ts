import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import * as ts from 'typescript';

type EdgeKind = 'import' | 'dynamic import' | 'require' | 're-export' | 'ambient';
type ScopeRule = 'production_caller' | 'collaboration_dependency' | 'store_acceptance';
type Violation = { source: string; target: string; via: EdgeKind; rule: ScopeRule };
type Source = { path: string; text: string };
const root = resolve(__dirname, '../../../..');
const collaboration = 'src/blueprint/collaboration/';
const reportRunner = 'scripts/blueprint-p6-rehearsal.cjs';
const store = collaboration + 'store.ts';
const acceptance = collaboration + 'acceptance.ts';
const baselines = 'src/blueprint/engagement/baselines.ts';
const pureDependencies = new Set(['zod', 'lodash', 'crypto', 'node:crypto', 'util/types', 'node:util/types']);
const reviewedSchemaSources = new Set([
  'src/blueprint/effectSwitches.ts', 'src/blueprint/schema/blueprintSpec.ts', 'src/blueprint/v1ContentHash.ts',
  'src/domain/mapping/MappingContract.ts', 'src/utils/safeExprEval.ts',
]);
const writerPath = /\/(?:persistence|save|sessions?|workers?|storage|io)(?:[/.]|$)/i;
const networkGlobals = new Set(['fetch', 'WebSocket']);
const processEffects = new Set(['getBuiltinModule', 'binding', '_linkedBinding', 'dlopen', 'kill']);

type Edge = Omit<Violation, 'rule'> & { runtime: boolean; names: readonly string[] };

function display(path: string): string {
  return relative(root, resolve(root, path)).replaceAll('\\', '/');
}

function property(node: ts.Node): { receiver: ts.Expression; name: string } | undefined {
  if (ts.isPropertyAccessExpression(node)) return { receiver: node.expression, name: node.name.text };
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
    return { receiver: node.expression, name: node.argumentExpression.text };
  }
  return undefined;
}

function identifier(node: ts.Node, name: string): boolean {
  return ts.isIdentifier(node) && node.text === name;
}

function ambientEffect(node: ts.Node): string | undefined {
  if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
    const callee = node.expression;
    if (ts.isIdentifier(callee) && networkGlobals.has(callee.text)) return callee.text;
  }
  const member = property(node);
  if (!member) return undefined;
  if (identifier(member.receiver, 'globalThis') && networkGlobals.has(member.name)) return 'globalThis.' + member.name;
  if (!processEffects.has(member.name)) return undefined;
  const parent = property(member.receiver);
  if (identifier(member.receiver, 'process') || (parent?.name === 'process' && identifier(parent.receiver, 'globalThis'))) {
    return 'process.' + member.name;
  }
  return undefined;
}

function moduleEdges(source: Source, resolveSpecifier: (specifier: string, source: string) => string): Edge[] {
  const path = display(source.path);
  const parsed = ts.createSourceFile(source.path, source.text, ts.ScriptTarget.Latest, true);
  const edges: Edge[] = [];
  function add(node: ts.Node | undefined, via: EdgeKind, names: string[] = [], runtime = true) {
    const target = node && ts.isStringLiteralLike(node) ? resolveSpecifier(node.text, source.path) : '<computed module>';
    edges.push({ source: path, target, via, names, runtime });
  }
  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const elements = clause?.namedBindings && ts.isNamedImports(clause.namedBindings) ? clause.namedBindings.elements : undefined;
      const names = elements ? elements.filter(item => !item.isTypeOnly).map(item => (item.propertyName ?? item.name).text) : [];
      if (clause?.name) names.push('default');
      add(node.moduleSpecifier, 'import', names, !clause?.isTypeOnly && (!elements?.length || names.length > 0));
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      const elements = node.exportClause && ts.isNamedExports(node.exportClause) ? node.exportClause.elements : undefined;
      const names = elements ? elements.filter(item => !item.isTypeOnly).map(item => (item.propertyName ?? item.name).text) : [];
      add(node.moduleSpecifier, 're-export', names, !node.isTypeOnly && (!elements?.length || names.length > 0));
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      add(node.moduleReference.expression, 'require', [], !node.isTypeOnly);
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (callee.kind === ts.SyntaxKind.ImportKeyword) add(node.arguments[0], 'dynamic import');
      else if ((ts.isIdentifier(callee) && callee.text === 'require') ||
        (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) &&
          ((callee.expression.text === 'module' && callee.name.text === 'require') ||
           (callee.expression.text === 'require' && callee.name.text === 'resolve')))) add(node.arguments[0], 'require');
    }
    const effect = ambientEffect(node);
    if (effect) edges.push({ source: path, target: effect, via: 'ambient', names: [], runtime: true });
    ts.forEachChild(node, visit);
  }
  visit(parsed);
  return edges;
}

function pureSource(target: string): boolean {
  return target.startsWith(collaboration) || reviewedSchemaSources.has(target) ||
    (target.startsWith('src/blueprint/engagement/') && !writerPath.test(target));
}

function scanBoundaries(files: readonly Source[], options: ts.CompilerOptions): Violation[] {
  const normalized = new Map(files.map(file => [display(file.path), file]));
  const host = { ...ts.sys, fileExists: (path: string) => normalized.has(display(path)) || ts.sys.fileExists(path),
    readFile: (path: string) => normalized.get(display(path))?.text ?? ts.sys.readFile(path) };
  const cache = ts.createModuleResolutionCache(root, name => ts.sys.useCaseSensitiveFileNames ? name : name.toLowerCase(), options);
  const resolveSpecifier = (specifier: string, source: string) => {
    if (pureDependencies.has(specifier)) return specifier;
    const found = ts.resolveModuleName(specifier, resolve(root, source), options, host, cache).resolvedModule?.resolvedFileName;
    return found ? display(found) : specifier;
  };
  const graph = new Map(Array.from(normalized, ([name, source]) => [name, moduleEdges(source, resolveSpecifier)]));
  const violations: Violation[] = [];
  const report = ({ source, target, via }: Edge, rule: ScopeRule) => violations.push({ source, target, via, rule });

  for (const [source, edges] of graph) {
    if (!source.startsWith('src/') || source.startsWith(collaboration)) continue;
    for (const edge of edges) {
      if (edge.target.startsWith(collaboration) || edge.target === reportRunner) report(edge, 'production_caller');
    }
  }

  function checkReachable(start: readonly string[], fromStore: boolean): void {
    const visited = new Set<string>();
    const pending = [...start];
    while (pending.length) {
      const path = pending.pop();
      if (!path || visited.has(path)) continue;
      visited.add(path);
      for (const edge of graph.get(path) ?? []) {
        if (!edge.runtime) continue;
        if (fromStore) {
          if (edge.target === acceptance || (edge.target === baselines &&
            (!edge.names.length || edge.names.some(name => name !== 'verifyBaseline')))) report(edge, 'store_acceptance');
        } else if (!pureDependencies.has(edge.target) && !pureSource(edge.target)) {
          report(edge, 'collaboration_dependency');
        }
        if (pureSource(edge.target)) pending.push(edge.target);
      }
    }
  }
  checkReachable([...graph.keys()].filter(path => path.startsWith(collaboration)), false);
  checkReachable([store], true);
  return violations;
}

const external = ['src', 'blueprint', 'boundary-probe.ts'].join('/');
const internal = ['src', 'blueprint', 'collaboration', 'boundary-probe.ts'].join('/');
const validator = 'src/blueprint/collaboration/validateExternalProjection.ts';
const fixtureOptions: ts.CompilerOptions = {
  baseUrl: root, paths: { '@rehearsal/*': ['src/blueprint/collaboration/*'] },
  moduleResolution: ts.ModuleResolutionKind.Node10,
};

test.each([
  ['import', "import { validateExternalProjection } from './collaboration/validateExternalProjection';"],
  ['dynamic import', "export const load = () => import('./collaboration/validateExternalProjection');"],
  ['require', "const validator = require('./collaboration/validateExternalProjection');"],
  ['re-export', "export { validateExternalProjection as validate } from './collaboration/validateExternalProjection';"],
  ['import', "import { validateExternalProjection } from '@rehearsal/validateExternalProjection';"],
] as const)('reports the exact source and target of a production %s', (via, text) => {
  expect(scanBoundaries([{ path: external, text }], fixtureOptions)).toEqual([
    { source: external, target: validator, via, rule: 'production_caller' },
  ]);
});

test.each([
  ['require', "const runner = require('../../scripts/blueprint-p6-rehearsal.cjs');"],
  ['dynamic import', "export const runner = () => import('../../scripts/blueprint-p6-rehearsal.cjs');"],
] as const)('reports a production %s of the actual checkout report runner', (via, text) => {
  expect(scanBoundaries([{ path: external, text }], fixtureOptions)).toEqual([
    { source: external, target: reportRunner, via, rule: 'production_caller' },
  ]);
});

test.each([
  ['import', "import { readFile } from 'node:fs/promises';", 'node:fs/promises'],
  ['dynamic import', "export const load = () => import('node:worker_threads');", 'node:worker_threads'],
  ['require', "const net = require('net');", 'net'],
  ['require', "const network = module.require('node:net');", 'node:net'],
  ['require', "const path = require.resolve('node:child_process');", 'node:child_process'],
  ['require', "import network = require('node:net');", 'node:net'],
  ['re-export', "export * from 'node:child_process';", 'node:child_process'],
  ['ambient', "fetch('http://127.0.0.1:1/');", 'fetch'],
  ['ambient', "new WebSocket('ws://127.0.0.1:1/');", 'WebSocket'],
  ['ambient', "const client = globalThis['WebSocket'];", 'globalThis.WebSocket'],
  ['ambient', "globalThis.fetch('http://127.0.0.1:1/');", 'globalThis.fetch'],
  ['ambient', "const binding = process.binding;", 'process.binding'],
  ['ambient', "process._linkedBinding('synthetic');", 'process._linkedBinding'],
  ['ambient', "process['dlopen']({}, 'synthetic');", 'process.dlopen'],
  ['ambient', "process.kill(process.pid, 0);", 'process.kill'],
  ['ambient', "globalThis.process.getBuiltinModule('fs');", 'process.getBuiltinModule'],
] as const)('reports the exact source and target of a forbidden collaboration %s', (via, text, target) => {
  expect(scanBoundaries([{ path: internal, text }], fixtureOptions)).toEqual([
    { source: internal, target, via, rule: 'collaboration_dependency' },
  ]);
});

test('resolves the actual target of a transitive store acceptance dependency', () => {
  const store = 'src/blueprint/collaboration/store.ts';
  const files = [
    { path: store, text: "import { undo } from './boundary-probe';" },
    { path: internal, text: "export { recordAcceptance as undo } from '../engagement/baselines';" },
  ];
  expect(scanBoundaries(files, fixtureOptions)).toEqual([
    { source: internal, target: 'src/blueprint/engagement/baselines.ts', via: 're-export', rule: 'store_acceptance' },
  ]);
});

test('allows the reviewed pure dependencies and type-only references', () => {
  const store = 'src/blueprint/collaboration/store.ts';
  expect(scanBoundaries([{ path: store,
    text: "import { verifyBaseline } from '../engagement/baselines'; import type { DecisionStream } from './acceptance';" }], fixtureOptions)).toEqual([]);
  expect(scanBoundaries([{ path: internal, text: "import { validateExternalProjection } from '@rehearsal/validateExternalProjection';" }], fixtureOptions)).toEqual([]);
  expect(scanBoundaries([{ path: external, text: "export const call = () => fetch('http://127.0.0.1:1/');" }], fixtureOptions)).toEqual([]);
});

test('the clean production source graph respects the boundary and preserves the two adopted blobs', () => {
  const config = ts.readConfigFile(resolve(root, 'tsconfig.json'), ts.sys.readFile);
  expect(config.error).toBeUndefined();
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  expect(parsed.errors).toEqual([]);
  const files = ts.sys.readDirectory(resolve(root, 'src'), ['.ts', '.tsx', '.js', '.jsx', '.cts', '.mts', '.cjs', '.mjs']);
  const sources = files.map(path => ({ path, text: readFileSync(path, 'utf8') }));
  expect(sources.length).toBeGreaterThan(0);
  expect(scanBoundaries(sources, parsed.options)).toEqual([]);
  for (const [path, blob] of [
    [validator, '7aebee72c8cb155edc6b4bb006a8f814862cf5a2'],
    ['src/blueprint/collaboration/projectionSnapshot.ts', 'ae17d1be54b782014850fed0afc954b4adad35dd'],
  ]) {
    const bytes = Buffer.from(readFileSync(resolve(root, path), 'utf8').replaceAll('\r\n', '\n'), 'utf8');
    const hash = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
    expect(hash).toBe(blob);
  }
});
