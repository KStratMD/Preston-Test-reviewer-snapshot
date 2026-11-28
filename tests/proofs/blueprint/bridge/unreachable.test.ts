import path from 'node:path';
import ts from 'typescript';
import { makeProofReader } from './proofFs.cjs';
import * as surface from '../../../../src/blueprint/bridge';
const root = path.resolve(__dirname,'../../../..');
const bridge = path.join(root,'src/blueprint/bridge') + path.sep;
const normalize = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value;
const reader = makeProofReader(root,[]);
function sourceFiles(dir: string): string[] { return reader.sources(path.relative(root,dir)).map(file => path.resolve(root,file)); }
/** Literal module addresses are checked even inside import()/require() or computed expressions. */
function bridgeAddresses(file: string,source: string): string[] {
 const failures: string[] = []; const parsed = ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true);
 const visit = (node: ts.Node): void => {
  if (ts.isStringLiteralLike(node)) {
   const value = node.text.replace(/\\/g,'/'); const target = value.startsWith('src/') ? path.resolve(root,value) : path.resolve(path.dirname(file),value);
   if (value.includes('/blueprint/bridge') || normalize(target + path.sep).startsWith(normalize(bridge))) failures.push(value);
  }
  ts.forEachChild(node,visit);
 }; visit(parsed); return failures;
}
it('no ordinary public source outside the bridge addresses a bridge entry point', () => {
 const files = sourceFiles(path.join(root,'src')).filter(file => !normalize(file).startsWith(normalize(bridge)));
 const failures = files.flatMap(file => bridgeAddresses(file,reader.read(file)!).map(address => ({ file: path.relative(root,file),address })));
 expect(failures).toEqual([]); expect(files.some(file => file.endsWith(path.join('types','index.ts')))).toBe(true); expect(files.some(file => file.endsWith(path.join('types','cardinality.ts')))).toBe(true);
});
it.each([`import '../blueprint/bridge';`,`export * from '../blueprint/bridge';`,`require('../blueprint/bridge');`,`import('../blueprint/bridge');`,`const suffix = '../blueprint/bridge' + entry;`,`import('src/blueprint/bridge/activate');`])('planted outside address is caught: %s', source => { expect(bridgeAddresses(path.join(root,'src/types/index.ts'),source)).not.toEqual([]); });
it('explicit public facades expose no additional owner writers or capability constructors', () => {
 for (const name of ['activateRun','observeRun','deactivateRun']) expect(typeof surface[name as keyof typeof surface]).toBe('function');
 for (const name of ['append','begin','finalize','revoke','reconcileInternal','grantLedger','issueDispatchToken','attachWorld','receipts','activity','requestOrigin']) expect(surface).not.toHaveProperty(name);
});
