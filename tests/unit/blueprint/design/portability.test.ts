import { spawnSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import ts from 'typescript';

const probe = String.raw`
const Module = require('node:module'); const original = Module._load;
const Path = require('node:path');
Module._load = function(request, parent, isMain) {
  const requested = request.replace(/\\/g, '/');
  const candidate = request.startsWith('.') && parent?.filename
    ? Path.resolve(Path.dirname(parent.filename), request).replace(/\\/g, '/') : requested;
  // Match future edges before resolution: MODULE_NOT_FOUND must never count as a trap.
  if (/(?:^|\/)engagement\/(?:interchange|packages)(?:\/|$)/.test(candidate)) throw new Error('PORTABILITY_BOUNDARY: ' + request);
  if (/^(?:node:)?(?:http|https|http2|net|tls|dgram|dns)(?:\/|$)/.test(request) ||
      /^(?:axios|pg|ioredis|better-sqlite3|jsonwebtoken)(?:\/|$)/.test(request) ||
      /^(?:@aws-sdk|@azure)\//.test(request) ||
      /^(?:inversify(?:\/|$)|@inversify(?:js)?\/|reflect-metadata(?:\/|$)|dotenv(?:\/|$))/.test(request)) throw new Error('PORTABILITY_BOUNDARY: ' + request);
  const filename = String(Module._resolveFilename(request, parent, isMain)).replace(/\\/g, '/');
  if (/\/src\/(?:blueprint\/(?:validate|githubReviews|approvals|freshness)\.ts$|blueprint\/export\/|cli\/|domain\/mapping\/TransformationKernel\.ts$)/.test(filename) ||
      (/\/src\/blueprint\/engagement\/(?:interchange|packages)\//.test(filename))) throw new Error('PORTABILITY_BOUNDARY: ' + request);
  if (/\/src\/blueprint\/tutorial\/limits\.ts$/.test(filename)) return original.call(this, request, parent, isMain);
  if (/\/src\/(?:services\/|inversify\/|config(?:\/|\.ts$)|utils\/Logger(?:\/|\.ts$)|database\/|blueprint\/tutorial\/|integrations\/|connectors\/|security\/|middleware\/)/.test(filename)) throw new Error('PORTABILITY_BOUNDARY: ' + request);
  return original.call(this, request, parent, isMain);
};
globalThis.fetch = () => { throw new Error('PORTABILITY_BOUNDARY: fetch'); };
const fs = require('node:fs');
const originalRead = fs.readFileSync;
fs.readFileSync = function(filename, ...args) {
  if (/(?:^|[\\/])\.env(?:\.|$)/i.test(String(filename))) throw new Error('PORTABILITY_DATA: file');
  return originalRead.call(this, filename, ...args);
};
fs.writeFileSync = () => { throw new Error('PORTABILITY_DATA: write'); };
process.env.P4_PORTABILITY_SYNTHETIC = 'synthetic-only';
process.env = new Proxy(process.env, { get(target, key) {
  if (key === 'P4_PORTABILITY_SYNTHETIC') throw new Error('PORTABILITY_DATA: environment');
  return Reflect.get(target, key);
} });
function discover(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const filename = Path.join(dir, entry.name);
    return entry.isDirectory() ? discover(filename) : filename.endsWith('.ts') ? [filename] : [];
  }).sort();
}
const modules = discover(process.env.DESIGN_PROBE_ROOT || Path.resolve('src/blueprint/design'));
for (const filename of modules) require(filename);
/* PORTABILITY_PROBE_INJECTION */
process.stdout.write(JSON.stringify(modules.map(filename => Path.relative(process.cwd(), filename).replace(/\\/g, '/'))));
`;
function runProbe(extra = '', probeRoot?: string) {
  const env: NodeJS.ProcessEnv = { ...process.env, ...(probeRoot ? {DESIGN_PROBE_ROOT:probeRoot} : {}), NODE_OPTIONS: '', NODE_ENV: 'test', TS_NODE_PROJECT: path.resolve('tsconfig.dev.json') }; delete env.DOTENV_CONFIG_QUIET; delete env.FORCE_COLOR; delete env.NO_COLOR; // a colour-mode conflict inherited from the shell prints a Node warning to stderr and would fail the empty-stderr assertion for the wrong reason (seen when executing the probe)
  return spawnSync(process.execPath, ['-r', require.resolve('ts-node/register/transpile-only'), '-e', probe.replace('/* PORTABILITY_PROBE_INJECTION */', extra)], { cwd: process.cwd(), encoding: 'utf8', timeout: 60000, env });
}
function withoutKnownProxyWarning(stderr:string):string {
  // NODE_USE_ENV_PROXY stays enabled; only this observed Node warning is non-fatal.
  return stderr.replace(/^\(node:\d+\) \[UNDICI-EHPA\] Warning: EnvHttpProxyAgent is experimental, expect them to change at any time\.\r?\n\(Use `node --trace-warnings \.\.\.` to show where the warning was created\)\r?\n/,'');
}

it('every design module loads with platform, network and fetch trapped', () => {
  const result = runProbe();
  const stderr=withoutKnownProxyWarning(result.stderr);
  if(stderr!==result.stderr)process.stderr.write(result.stderr);
  expect({ status: result.status, stderr }).toEqual({ status: 0, stderr: '' });
  const files: string[] = JSON.parse(result.stdout);
  expect(files).toContain('src/blueprint/design/binding.ts');
  expect(files).toContain('src/blueprint/design/catalog.ts');
});
it('the warning exception preserves unknown warnings and residual errors',()=>{
  const warning='(node:123) [UNDICI-EHPA] Warning: EnvHttpProxyAgent is experimental, expect them to change at any time.\n(Use `node --trace-warnings ...` to show where the warning was created)\n';
  expect(withoutKnownProxyWarning(warning)).toBe('');
  expect(withoutKnownProxyWarning(warning.replace(/\n/g,'\r\n'))).toBe('');
  expect(withoutKnownProxyWarning(warning+'Unknown warning\n')).toBe('Unknown warning\n');
  expect(withoutKnownProxyWarning(warning.replace('experimental','different'))).not.toBe('');
  expect(withoutKnownProxyWarning('MODULE_NOT_FOUND\n')).toBe('MODULE_NOT_FOUND\n');
});
it.each([
  './src/middleware/asyncHandler', './src/blueprint/engagement/packages/generate',
  './src/blueprint/engagement/interchange/v1Import', 'node:https',
])('positive control traps forbidden module path %s', edge => {
  const result = runProbe(`require(${JSON.stringify(edge)});`);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('PORTABILITY_BOUNDARY');
  expect(result.stderr).not.toContain('MODULE_NOT_FOUND');
});
it('positive control attempts fetch after importing design modules', () => {
  const result = runProbe("require('./src/blueprint/design/catalog'); globalThis.fetch('https://example.invalid');");
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('PORTABILITY_BOUNDARY: fetch');
});
it.each([
  ["require('./src/blueprint/design/binding'); require('node:fs').readFileSync(Path.resolve('never-created-synthetic', '.env'));", 'file'],
  ["require('./src/blueprint/design/binding'); require('node:fs').writeFileSync(Path.resolve('never-created-synthetic'), 'synthetic');", 'write'],
  ["require('./src/blueprint/design/binding'); void process.env.P4_PORTABILITY_SYNTHETIC;", 'environment'],
])('real binding child preserves data denial controls', (source, code) => {
  const result=runProbe(source); expect(result.status).toBe(1); expect(result.stderr).toContain('PORTABILITY_DATA: '+code);
  expect(result.stderr).not.toContain('ENOENT');
});
it('recursive discovery catches a future nested design module that imports network', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'p4-design-portability-probe-'));
  try {
    fs.mkdirSync(path.join(dir, 'nested'));
    fs.writeFileSync(path.join(dir, 'nested', 'forbidden.ts'), "require('node:https');\n");
    const result = runProbe('',dir);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('PORTABILITY_BOUNDARY: node:https');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

function isPortableEngagementPath(engagementRoot:string, resolved:string, pathApi:typeof path=path):boolean {
  const relative=pathApi.relative(engagementRoot,resolved).replace(/\\/g,'/');
  if(!relative||pathApi.isAbsolute(relative))return false;
  const first=relative.split('/')[0];
  return first!=='..'&&first!=='packages'&&first!=='interchange';
}
type ImportSource = { file:string; text:string };
type ImportEdge = { file:string; module:string; names:string[]; kind:'named'|'other'|'reexport'; value:boolean };
function productionImports(root:string, sources?:ImportSource[]): ImportEdge[] {
  const selected = sources ?? fs.readdirSync(root,{recursive:true}).filter(name=>String(name).endsWith('.ts')).map(name=>{const file=path.join(root,String(name));return {file,text:fs.readFileSync(file,'utf8')};});
  return selected.flatMap(({file,text})=>{
    const source=ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true);
    const imports:ImportEdge[]=[];
    function visit(node:ts.Node):void {
      if(ts.isImportEqualsDeclaration(node))throw Error('Import-equals production import: '+file);
      if(ts.isImportDeclaration(node)&&ts.isStringLiteral(node.moduleSpecifier)){
        const bindings=node.importClause?.namedBindings;
        const named=!node.importClause?.name&&bindings&&ts.isNamedImports(bindings)?bindings:undefined;
        imports.push({file,module:node.moduleSpecifier.text,names:named?named.elements.map(part=>(part.propertyName??part.name).text):['*'],kind:named?'named':'other',value:!node.importClause?.isTypeOnly&&!!named&&named.elements.every(part=>!part.isTypeOnly)});
      }
      if(ts.isExportDeclaration(node)&&node.moduleSpecifier&&ts.isStringLiteral(node.moduleSpecifier))imports.push({file,module:node.moduleSpecifier.text,names:['*'],kind:'reexport',value:!node.isTypeOnly});
      if(ts.isCallExpression(node)&&(node.expression.kind===ts.SyntaxKind.ImportKeyword||node.expression.getText(source)==='require'))throw Error('Dynamic production import: '+file);
      ts.forEachChild(node,visit);
    }
    visit(source);
    return imports;
  });
}
function verifyProductionImports(root:string, sources?:ImportSource[]) {
  for(const edge of productionImports(root,sources)){
    const resolved=path.resolve(path.dirname(edge.file),edge.module).replace(/\\/g,'/'),names=(allowed:string[])=>edge.kind==='named'&&edge.names.length>0&&edge.names.every(name=>allowed.includes(name));
    const allowed=edge.module==='zod'||edge.module==='node:crypto'||edge.module==='lodash'&&names(['toPath','has','get','set'])||
      edge.module.startsWith('.') && (resolved.startsWith(root.replace(/\\/g,'/')+'/')||
      isPortableEngagementPath(path.resolve('src/blueprint/engagement'),resolved)||
      resolved===path.resolve('src/blueprint/discovery/contracts').replace(/\\/g,'/')&&names(['boundedArray','whenClean','toIssues','ContractIssue'])||
      resolved===path.resolve('src/blueprint/discovery/limits').replace(/\\/g,'/')&&names(['deepFreeze','DeepReadonly'])||
      resolved===path.resolve('src/blueprint/discovery/canonical').replace(/\\/g,'/')&&path.resolve(edge.file)===path.resolve('src/blueprint/design/diagnostics.ts')&&edge.value&&names(['jsonStringByteLength'])||
      resolved===path.resolve('src/domain/mapping/MappingContract').replace(/\\/g,'/')||
      resolved===path.resolve('src/utils/safeExprEval').replace(/\\/g,'/')&&path.resolve(edge.file)===path.resolve('src/blueprint/design/binding.ts')&&edge.value&&names(['expressionIdentifiers'])||
      resolved===path.resolve('src/blueprint/tutorial/limits').replace(/\\/g,'/')&&names(['checkMappingExecutionBounds']));
    expect({file:path.relative(process.cwd(),edge.file),module:edge.module,allowed}).toMatchObject({allowed:true});
  }
}
it('every direct production import follows the explicit design allowlist',()=>{
  verifyProductionImports(path.resolve('src/blueprint/design'));
});
it.each(["import fs from 'node:fs';", "import { template } from 'lodash';", "import fs = require('node:fs');"])('rejects a forbidden bare import %s', source => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'p4-design-import-'));
  try { fs.writeFileSync(path.join(dir,'candidate.ts'),source); expect(()=>verifyProductionImports(dir)).toThrow(); }
  finally { fs.rmSync(dir,{recursive:true,force:true}); }
});

const designRoot=path.resolve('src/blueprint/design'),bindingFile=path.join(designRoot,'binding.ts');
it.each([
  "import '../../utils/safeExprEval';",
  "import parser from '../../utils/safeExprEval';",
  "import * as parser from '../../utils/safeExprEval';",
  "import {} from '../../utils/safeExprEval';",
  "import { safeEvaluate } from '../../utils/safeExprEval';",
  "import { safeEvaluate as expressionIdentifiers } from '../../utils/safeExprEval';",
  "export { expressionIdentifiers } from '../../utils/safeExprEval';",
  "export * from '../../utils/safeExprEval';",
])('rejects parser import bypass %s',text=>{
  expect(()=>verifyProductionImports(designRoot,[{file:bindingFile,text}])).toThrow();
});
it('allows only the imported parser name, including a local alias, in binding.ts',()=>{
  const text="import { expressionIdentifiers as identifiers } from '../../utils/safeExprEval';";
  expect(()=>verifyProductionImports(designRoot,[{file:bindingFile,text}])).not.toThrow();
  expect(()=>verifyProductionImports(designRoot,[{file:path.join(designRoot,'diagnostics.ts'),text}])).toThrow();
});
it('rejects a mixed allowed and forbidden named parser import without a vacuous name check',()=>{
  const text="import { expressionIdentifiers, safeEvaluate } from '../../utils/safeExprEval';";
  const edges=productionImports(designRoot,[{file:bindingFile,text}]);
  expect(edges).toHaveLength(1);expect(edges[0]).toMatchObject({kind:'named',value:true,names:['expressionIdentifiers','safeEvaluate']});
  expect(()=>verifyProductionImports(designRoot,[{file:bindingFile,text}])).toThrow();
});
it.each(['lodash','../discovery/contracts','../discovery/limits','../tutorial/limits'])('rejects empty named import from name-scoped %s',module=>{
  expect(()=>verifyProductionImports(designRoot,[{file:bindingFile,text:`import {} from '${module}';`}])).toThrow();
});
it('rejects parser type-only imports and classifies re-exports explicitly',()=>{
  for(const text of ["import type { expressionIdentifiers } from '../../utils/safeExprEval';","import { type expressionIdentifiers } from '../../utils/safeExprEval';"])expect(()=>verifyProductionImports(designRoot,[{file:bindingFile,text}])).toThrow();
  const edges=productionImports(designRoot,[{file:bindingFile,text:"export { expressionIdentifiers as identifiers } from '../../utils/safeExprEval';"}]);
  expect(edges[0]).toHaveProperty('kind','reexport');
});
it('the named parser helper has no static or dynamic import closure',()=>{
  const file=path.resolve('src/utils/safeExprEval.ts');
  expect(productionImports(designRoot,[{file,text:fs.readFileSync(file,'utf8')}])).toEqual([]);
});

it.each([
  { api: path.win32, root: 'C:\\packages\\engagement', resolved: 'C:\\packages\\engagement\\document.ts', allowed: true },
  { api: path.win32, root: 'C:\\repo\\engagement', resolved: 'C:\\repo\\engagement\\packages\\x.ts', allowed: false },
  { api: path.win32, root: 'C:\\repo\\engagement', resolved: 'C:\\repo\\engagement\\interchange\\x.ts', allowed: false },
  { api: path.win32, root: 'C:\\repo\\engagement', resolved: 'C:\\repo\\engagement\\packages-x\\x.ts', allowed: true },
  { api: path.win32, root: 'C:\\repo\\engagement', resolved: 'C:\\repo\\engagement\\interchanges\\x.ts', allowed: true },
  { api: path.win32, root: 'C:\\repo\\engagement', resolved: 'C:\\repo\\packages\\x.ts', allowed: false },
  { api: path.win32, root: 'C:\\repo\\engagement', resolved: 'D:\\elsewhere\\x.ts', allowed: false },
  { api: path.posix, root: '/packages/engagement', resolved: '/packages/engagement/document.ts', allowed: true },
  { api: path.posix, root: '/repo/engagement', resolved: '/repo/engagement/packages/x.ts', allowed: false },
  { api: path.posix, root: '/repo/engagement', resolved: '/repo/engagement/interchange/x.ts', allowed: false },
  { api: path.posix, root: '/repo/engagement', resolved: '/repo/engagement/packages-x/x.ts', allowed: true },
  { api: path.posix, root: '/repo/engagement', resolved: '/repo/engagement/interchanges/x.ts', allowed: true },
  { api: path.posix, root: '/repo/engagement', resolved: '/repo/packages/x.ts', allowed: false },
])('portable engagement path $resolved from $root is $allowed', ({api,root,resolved,allowed}) => {
  expect(isPortableEngagementPath(root, resolved, api)).toBe(allowed);
});

it('accepts only the exact expressionIdentifiers import from safeExprEval', () => {
  // The evaluator may be imported only by binding.ts, as a value named import of exactly expressionIdentifiers.
  const module=path.relative(designRoot,path.resolve('src/utils/safeExprEval')).replace(/\\/g,'/');
  const source=(statement:string,file=bindingFile)=>()=>verifyProductionImports(designRoot,[{file,text:statement.replaceAll('MODULE',module)}]);
  expect(source("import { expressionIdentifiers } from 'MODULE';")).not.toThrow();
  for (const statement of [
    "import { expressionIdentifiers, evaluateExpression } from 'MODULE';",
    "import defaultExport, { expressionIdentifiers } from 'MODULE';",
    "import defaultExport from 'MODULE';",
    "import * as evaluator from 'MODULE';",
    "import 'MODULE';",
    "export { expressionIdentifiers } from 'MODULE';",
    "export { expressionIdentifiers as renamed } from 'MODULE';",
    "export * from 'MODULE';",
    "import evaluator = require('MODULE');",
    "const evaluator = require('MODULE');",
    "const evaluator = import('MODULE');",
  ]) expect(source(statement)).toThrow();
  // Aliases are allowed in binding.ts (see the alias test above) but never outside it.
  for (const statement of [
    "import { expressionIdentifiers as renamed } from 'MODULE';",
    "import { expressionIdentifiers as expressionIdentifiers } from 'MODULE';",
    "import { expressionIdentifiers } from 'MODULE';",
  ]) expect(source(statement,path.join(designRoot,'candidate.ts'))).toThrow();
});

it('does not admit engagement subtrees or repo packages through the outer import allowlist', () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'p4-design-import-'));
  try {
    const candidate=path.join(dir,'candidate.ts');
    const allowed=path.relative(dir,path.resolve('src/blueprint/engagement/document')).replace(/\\/g,'/');
    fs.writeFileSync(candidate,`import '${allowed}';`);
    expect(()=>verifyProductionImports(dir)).not.toThrow();
    for (const forbidden of [
      // Synthetic module names, joined from segments so the inbound-link gate does not read them as repository paths.
      path.resolve('src/blueprint/engagement','packages','x'),
      path.resolve('src/blueprint/engagement','interchange','x'),
      path.resolve('src/blueprint','packages','x'),
    ]) {
      const module=path.relative(dir,forbidden).replace(/\\/g,'/');
      fs.writeFileSync(candidate,`import '${module}';`);
      expect(()=>verifyProductionImports(dir)).toThrow();
    }
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});
