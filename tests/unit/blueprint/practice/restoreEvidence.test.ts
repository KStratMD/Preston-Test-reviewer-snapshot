import { readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { sessionChecks } from '../../../../src/blueprint/practice/grader';

const source = (file: string) => readFileSync(path.resolve(__dirname, '../../../../src/blueprint/practice', file), 'utf8');

// Look for uses of the evaluator's evidence parameter, including calls through
// helpers such as readinessOf. restoredSession alone is supplied on reopen.
function sessionReads(file: string, name: string): string[] {
  const tree = ts.createSourceFile(file, source(file), ts.ScriptTarget.Latest, true);
  const fn = tree.statements.find((node): node is ts.FunctionDeclaration =>
    ts.isFunctionDeclaration(node) && node.name?.text === name);
  if (!fn?.body) throw Error('Missing evaluator ' + name);
  const evidence = fn.parameters[3].name.getText(tree);
  const reads = (node: ts.Node): boolean => {
    if (ts.isIdentifier(node) && node.text === evidence) {
      return !(ts.isPropertyAccessExpression(node.parent) && node.parent.name.text === 'restoredSession');
    }
    return !!ts.forEachChild(node, child => reads(child) || undefined);
  };
  const dispatch = fn.body.statements.find(ts.isSwitchStatement);
  if (!dispatch) throw Error('Missing rule dispatch in ' + name);
  const kinds: string[] = [];
  let aliases: string[] = [];
  for (const clause of dispatch.caseBlock.clauses) {
    if (!ts.isCaseClause(clause) || !ts.isStringLiteral(clause.expression)) continue;
    aliases.push(clause.expression.text);
    if (!clause.statements.length) continue;
    if (reads(clause)) kinds.push(...aliases);
    aliases = [];
  }
  return kinds;
}

it('rechecks every rule that reads session evidence on restore', () => {
  const reads = [...sessionReads('grader.ts','evaluateCriterion'), ...sessionReads('curriculumCriteria.ts','evaluateDRule')];
  const checks = [...sessionChecks];
  expect(checks.sort()).toEqual(reads.sort());
});
