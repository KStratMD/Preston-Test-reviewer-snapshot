import { readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const moduleRoot = 'src/blueprint/discovery';
const entry = 'scripts/blueprint-discovery-parser.mjs';
const heapPolicy = 'src/blueprint/runtime/workerHeapPolicy.ts';
const productionModules = [
  'anchors', 'canonical', 'contracts', 'limits',
  'extraction/admission', 'extraction/bytes', 'extraction/csv', 'extraction/docx',
  'extraction/liveArchive', 'extraction/ooxml', 'extraction/packetBuilder', 'extraction/pdf', 'extraction/text',
  'extraction/workerHost', 'extraction/workerJob', 'extraction/xlsx',
  'extraction/xml', 'extraction/xmlBounds', 'extraction/zipBounds',
];
const local = new Set(productionModules.map(module => path.posix.join(moduleRoot, module)));
local.add(heapPolicy.slice(0, -3));
const external = new Set([
  'node:crypto', 'node:path', 'node:util', 'node:util/types', 'node:worker_threads',
  'papaparse', 'sax', 'xml2js', 'yauzl', 'zod',
]);

function importsOf(source: string, filename: string, transpile = true): string[] {
  const content = transpile ? ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.Preserve, target: ts.ScriptTarget.ES2022 },
  }).outputText : source;
  const ast = ts.createSourceFile(filename, content, ts.ScriptTarget.Latest, true);
  const imports: string[] = [];
  function visit(node: ts.Node): void {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      if (!ts.isStringLiteralLike(node.moduleSpecifier)) throw new Error('Nonliteral parser import');
      imports.push(node.moduleSpecifier.text);
    }
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
      || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
      const [specifier] = node.arguments;
      if (!specifier || !ts.isStringLiteralLike(specifier)) throw new Error('Computed parser module loader');
      imports.push(`${node.expression.getText(ast)}:${specifier.text}`);
      return;
    }
    if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node))
      && (node.text === 'require' || node.text === 'getBuiltinModule')) throw new Error('Unreviewed parser module loader');
    ts.forEachChild(node, visit);
  }
  visit(ast);
  return imports.sort();
}

function assertModuleClosure(file: string, imports: string[]): void {
  for (const name of imports) {
    if (name === 'node:v8' && file === heapPolicy) continue;
    const relative = path.posix.join(path.posix.dirname(file), name);
    if (name.startsWith('.') ? !local.has(relative) : !external.has(name)) {
      throw new Error(`Unreviewed parser import: ${name}`);
    }
  }
}

it.each(productionModules)('keeps %s inside the fixed parser closure', module => {
  const file = path.posix.join(moduleRoot, `${module}.ts`);
  assertModuleClosure(file, importsOf(readFileSync(file, 'utf8'), file));
});

it('keeps V8 inspection inside the shared worker heap policy', () => {
  assertModuleClosure(heapPolicy, importsOf(readFileSync(heapPolicy, 'utf8'), heapPolicy));
  expect(() => assertModuleClosure(`${moduleRoot}/extraction/workerJob.ts`, ['node:v8'])).toThrow('Unreviewed parser import');
});

it('keeps the worker launcher package-local with a single fixed lazy PDF.js import', () => {
  expect(importsOf(readFileSync(entry, 'utf8'), entry, false)).toEqual([
    '../dist/blueprint/discovery/extraction/workerJob.js',
    '../dist/blueprint/discovery/limits.js',
    '../dist/blueprint/runtime/workerHeapPolicy.js',
    'import:pdfjs-dist/legacy/build/pdf.mjs',
    'node:worker_threads',
  ]);
});

it('refuses computed loaders and undeclared file or network imports', () => {
  expect(() => importsOf('export const load = value => import(value);', 'injected.ts')).toThrow('Computed parser module loader');
  for (const name of ['node:fs', 'node:https', '../unselected', './operatorOriginals']) {
    expect(() => assertModuleClosure(`${moduleRoot}/extraction/workerJob.ts`, [name])).toThrow('Unreviewed parser import');
  }
});
