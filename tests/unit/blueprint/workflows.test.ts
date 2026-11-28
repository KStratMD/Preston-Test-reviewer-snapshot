import fs from 'node:fs';
import yaml from 'js-yaml';
import ts from 'typescript';
// A source-level tripwire, not data-flow proof: even aliases and multi-statement consumers
// must not access the stored envelope schema outside its two producer modules.
const storedEnvelopeParser = (source: string): boolean => /\bBlueprintExportSchema\b/.test(source);
it.each([
  'BlueprintExportSchema.parse(JSON.parse(fs.readFileSync(path)))',
  'const j = JSON.parse(readFileSync(path)); BlueprintExportSchema.parse(j)',
  'import { BlueprintExportSchema as Stored } from "./export/exportSchema"; Stored.safeParse(data)',
])('observes the stored-envelope tripwire firing on %s', source => {
  expect(storedEnvelopeParser(source)).toBe(true);
});
it('pins verifier code to base and checks out the PR only as data', () => {
  const workflow = yaml.load(fs.readFileSync('.github/workflows/blueprint-verify.yml', 'utf8')) as Record<string, unknown>;
  expect(workflow.on).toEqual({ pull_request_target: { types: ['opened', 'synchronize', 'reopened', 'ready_for_review'] }, workflow_dispatch: { inputs: { pull: { description: 'Pull request number', required: true, type: 'number' } } } });
  const jobs = workflow.jobs as Record<string, { permissions: object; steps: { uses?: string; if?: string; with?: Record<string, unknown>; run?: string; env?: object }[] }>;
  expect(jobs.resolve.permissions).toEqual({ 'pull-requests': 'read' });
  expect(jobs.verify.permissions).toEqual({ contents: 'read', 'pull-requests': 'read', statuses: 'write' });
  const checkouts = jobs.verify.steps.filter(s => s.uses?.startsWith('actions/checkout@'));
  expect(checkouts[0].with?.ref).toBe('${{ needs.resolve.outputs.base_sha }}');
  expect(checkouts[1].with).toMatchObject({ ref: '${{ needs.resolve.outputs.head_sha }}', path: 'pr', 'persist-credentials': false });
  expect(checkouts[1].if).toBe('${{ needs.resolve.outputs.head_repo == github.repository }}');
  expect(checkouts.some(s => s.with?.['allow-unsafe-pr-checkout'])).toBe(false);
  expect(jobs.verify.steps.some(s => /cd pr|npm.*--prefix pr/.test(s.run ?? ''))).toBe(false);
});
it('dispatches review events without checking out or executing PR code', () => {
  const workflow = yaml.load(fs.readFileSync('.github/workflows/blueprint-verify-dispatch.yml', 'utf8')) as { on: object; jobs: Record<string, { permissions: object; steps: { run: string; env: object }[] }> };
  expect(workflow.on).toEqual({ pull_request_review: { types: ['submitted', 'dismissed'] } });
  expect(workflow.jobs.dispatch.permissions).toEqual({ actions: 'write' });
  expect(workflow.jobs.dispatch.steps).toHaveLength(1);
  expect(workflow.jobs.dispatch.steps[0].run).toContain('gh workflow run blueprint-verify.yml');
});
// Plan D Task 6 (the single reviewed exception): the practice maintainer simulation may parse an envelope only as the
// immediate `BlueprintExportSchema.parse(JSON.parse(exportBlueprint(...)[...]))` of its own export, inside `runLegacyEventOutcome`,
// whose only parameter is an event ID. Structural, not data-flow proof; bad sources must fail it.
function legacyParseIsInMemory(source: string): boolean {
  const file = ts.createSourceFile('legacy.ts', source, ts.ScriptTarget.Latest, true);
  const uses: ts.Identifier[] = []; const visit = (n: ts.Node) => { if (ts.isIdentifier(n) && n.text === 'BlueprintExportSchema') uses.push(n); ts.forEachChild(n, visit); }; visit(file);
  const inCode = uses.filter(u => !ts.isImportSpecifier(u.parent));
  if (inCode.length !== 1) return false;
  const access = inCode[0].parent; if (!ts.isPropertyAccessExpression(access) || access.name.text !== 'parse' || !ts.isCallExpression(access.parent)) return false;
  const call = access.parent; const arg = call.arguments[0];
  if (call.arguments.length !== 1 || !arg || !ts.isCallExpression(arg) || arg.expression.getText(file) !== 'JSON.parse' || arg.arguments.length !== 1) return false;
  const inner = arg.arguments[0]; if (!ts.isElementAccessExpression(inner) || !ts.isCallExpression(inner.expression) || inner.expression.expression.getText(file) !== 'exportBlueprint') return false;
  if (!inner.argumentExpression || !ts.isStringLiteral(inner.argumentExpression) || inner.argumentExpression.text !== 'blueprint.export.json' || inner.expression.arguments.length !== 5) return false;
  const bindings: string[] = [];
  for (const statement of file.statements) if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
    const named = statement.importClause?.namedBindings;
    if (named && ts.isNamedImports(named)) for (const element of named.elements) {
      if (element.propertyName) return false; // aliases cannot widen the one reviewed use
      bindings.push(`${statement.moduleSpecifier.text}:${element.name.text}`);
    }
  }
  if (!bindings.includes('../export/exportSchema:BlueprintExportSchema') || !bindings.includes('../export/exportBlueprint:exportBlueprint')) return false;
  let fn: ts.Node | undefined = call; while (fn && !ts.isFunctionDeclaration(fn)) fn = fn.parent;
  if (!fn || !ts.isFunctionDeclaration(fn) || fn.name?.text !== 'runLegacyEventOutcome') return false;
  if (fn.parameters.map(p => p.name.getText(file)).join(',') !== 'event') return false;
  return !/readFileSync\([^\n]*\.export\.json/.test(source) && !/envelope\s*[:,)]/.test(fn.parameters.map(p => p.getText(file)).join(','));
}
it.each([
  ['a parse of file bytes', 'import { BlueprintExportSchema } from "../export/exportSchema";\nexport async function runLegacyEventOutcome(event: string, assetDir: string) { return BlueprintExportSchema.parse(JSON.parse(fs.readFileSync(assetDir, "utf8"))); }'],
  ['a parse of a caller envelope', 'export async function runLegacyEventOutcome(event: string, assetDir: string, envelope: unknown) { return BlueprintExportSchema.parse(JSON.parse(exportBlueprint(a, b, c, d, e)["blueprint.export.json"])) && BlueprintExportSchema.parse(envelope); }'],
  ['an extra envelope parameter', 'export async function runLegacyEventOutcome(event: string, assetDir: string, envelope: string) { return BlueprintExportSchema.parse(JSON.parse(exportBlueprint(a, b, c, d, e)["blueprint.export.json"])); }'],
  ['an extra input parameter', 'export async function runLegacyEventOutcome(event: string, assetDir: string, input: string) { return BlueprintExportSchema.parse(JSON.parse(exportBlueprint(a, b, c, d, e)["blueprint.export.json"])); }'],
  ['a parse in another function', 'export async function consume(event: string, assetDir: string) { return BlueprintExportSchema.parse(JSON.parse(exportBlueprint(a, b, c, d, e)["blueprint.export.json"])); }'],
  ['a safeParse of stored text', 'export async function runLegacyEventOutcome(event: string, assetDir: string) { return BlueprintExportSchema.safeParse(JSON.parse(stored)); }'],
  ['an aliased schema', 'import { BlueprintExportSchema as Stored } from "../export/exportSchema";\nexport async function runLegacyEventOutcome(event: string, assetDir: string) { return Stored.parse(JSON.parse(exportBlueprint(a, b, c, d, e)["blueprint.export.json"])) || BlueprintExportSchema; }'],
  ['another artifact', 'export async function runLegacyEventOutcome(event: string) { return BlueprintExportSchema.parse(JSON.parse(exportBlueprint(a,b,c,d,e)["proposal.md"])); }'],
  ['a substituted exporter', 'import { BlueprintExportSchema } from "../export/exportSchema"; import { exportBlueprint } from "caller"; export async function runLegacyEventOutcome(event: string) { return BlueprintExportSchema.parse(JSON.parse(exportBlueprint(a,b,c,d,e)["blueprint.export.json"])); }'],
])('the practice legacy exception refuses %s', (_name, source) => {
  expect(storedEnvelopeParser(source)).toBe(true); expect(legacyParseIsInMemory(source)).toBe(false);
});
it('has no stored-envelope consumer in src and the CLI cannot read an export', () => {
  const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(`${dir}/${e.name}`) : e.name.endsWith('.ts') ? [`${dir}/${e.name}`] : []);
  const diskParsers = walk('src').filter(file => {
    const source = fs.readFileSync(file, 'utf8');
    return storedEnvelopeParser(source);
  });
  expect(diskParsers.sort()).toEqual(['src/blueprint/export/exportBlueprint.ts', 'src/blueprint/export/exportSchema.ts', 'src/blueprint/practice/legacySimulation.ts']);
  expect(legacyParseIsInMemory(fs.readFileSync('src/blueprint/practice/legacySimulation.ts', 'utf8'))).toBe(true);
  expect(fs.readFileSync('src/cli/blueprint.ts', 'utf8')).not.toMatch(/readFileSync\([^\n]*\.export\.json/);
});
