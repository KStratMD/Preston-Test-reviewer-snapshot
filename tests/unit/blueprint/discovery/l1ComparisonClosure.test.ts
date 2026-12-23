import { readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

// List every allowed runtime edge of the L1 entry points and their dependencies.
const runtimeEdges = {
  l1ComparisonProtocol: ['./anchors', './canonical', './limits', 'zod'],
  l1ComparisonScore: ['./l1ComparisonProtocol', './limits', 'zod'],
  l1ComparisonDisposition: ['./l1ComparisonProtocol', './l1ComparisonScore', './limits', 'zod'],
  l1BindingBytes: ['../engagement/rawJson', './canonical', './l1ProspectiveRefusal', './limits', 'node:util/types'],
  l1MsiBindingAssembler: ['./canonical', './l1MsiBindingContract', './l1MsiBindingInputs', './l1ProspectiveProtocol', './l1ProspectiveRefusal'],
  l1MsiBindingContract: ['./l1ComparisonProtocol', './l1ProspectiveProtocol', './limits', 'zod'],
  l1MsiBindingInputs: [
    './l1BindingBytes', './l1ComparisonProtocol', './l1MsiBindingContract', './l1ProspectiveProtocol',
    './l1ProspectiveRefusal', 'node:util/types', 'zod',
  ],
  l1MsiBindingValidator: [
    './canonical', './l1BindingBytes', './l1MsiBindingContract', './l1MsiBindingInputs', './l1ProspectiveProtocol',
    './l1ProspectiveRefusal',
  ],
  l1ProspectiveProtocol: ['./canonical', './l1ComparisonProtocol', './l1ProspectiveRefusal', './l1ProspectiveRefusal', './limits', 'zod'],
  l1ProspectiveRefusal: [],
  anchors: ['./limits'],
  canonical: ['./limits', 'node:crypto', 'node:util/types'],
  limits: [],
  '../engagement/rawJson': ['./bounds'],
  '../engagement/bounds': [],
};

it('lists the complete local runtime closure of the L1 entry points', () => {
  for (const [module, edges] of Object.entries(runtimeEdges)) {
    for (const edge of edges.filter(edge => edge.startsWith('.'))) {
      const dependency = path.posix.join(path.posix.dirname(module), edge);
      expect(Object.hasOwn(runtimeEdges, dependency)).toBe(true);
    }
  }
});

function runtimeImports(source: string): string[] {
  const emitted = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.Preserve, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const parsed = ts.createSourceFile('comparison.js', emitted, ts.ScriptTarget.ES2022, true);
  const modules: string[] = [];
  function visit(node: ts.Node): void {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
      && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
      modules.push(node.moduleSpecifier.text);
    }
    if (ts.isCallExpression(node) && (
      node.expression.kind === ts.SyntaxKind.ImportKeyword
      || (ts.isIdentifier(node.expression) && node.expression.text === 'require')
    )) {
      modules.push(node.getText(parsed));
      return;
    }
    if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node))
      && (node.text === 'require' || node.text === 'process')) {
      modules.push(node.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(parsed);
  return modules.sort();
}

it.each(Object.entries(runtimeEdges))('%s has only the listed runtime imports', (module, imports) => {
  const file = path.resolve('src/blueprint/discovery', `${module}.ts`);
  expect(runtimeImports(readFileSync(file, 'utf8'))).toEqual(imports);
});

it('detects out-of-scope runtime imports, including dynamic imports and re-exports', () => {
  const detected = runtimeImports(`
    import type { ScreenLabel } from './screening';
    export { readFileSync } from 'node:fs';
    export const open = () => import('node:net');
    export const lookup = (name: ScreenLabel) => require(name);
  `);
  expect(detected).toEqual(["import('node:net')", 'node:fs', 'require(name)']);
  expect(detected).not.toEqual(runtimeEdges.limits);
});

it('detects module-loading aliases and Node process access', () => {
  const detected = runtimeImports(`
    import fs = require('node:fs');
    export const fileSystem = fs;
    export const load = globalThis['require'];
    export const builtin = process.getBuiltinModule('node:net');
  `);
  expect(detected).toEqual(['process', 'require', 'require("node:fs")']);
});
