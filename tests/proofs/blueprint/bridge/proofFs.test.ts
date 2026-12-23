import path from 'node:path';
import { makeProofReader, protectedName } from './proofFs.cjs';

const root = path.resolve('VIRTUAL-P5-NOT-ON-DISK');
function virtualFs(symlink?: string) {
 const calls: string[] = [];
 const stat = (file: string) => ({ isSymbolicLink: () => file === symlink, isDirectory: () => true, isFile: () => true });
 const api = {
  lstatSync: (file: string) => { calls.push('lstat:' + file); return stat(file); },
  readdirSync: (file: string) => { calls.push('readdir:' + file); return []; },
  readFileSync: (file: string) => { calls.push('read:' + file); return 'synthetic'; },
  realpathSync: { native: (file: string) => { calls.push('realpath:' + file); return file; } },
 };
 return { calls, api };
}
it.each(['credential','credentials','credential.json','credentials.json','.env','.env.local','.env-backup','.envrc.ts','.ENVbackup','.codex','private-evals'])('virtual excluded %s causes no filesystem operation', name => {
 const f = virtualFs(); const reader = makeProofReader(root,[],f.api); const file = path.join(root,'src',name,'nested.ts');
 expect(protectedName('src/' + name + '/nested.ts')).toBe(true);
 expect(() => reader.read(file)).toThrow('protected reader access');
 expect(() => reader.exists(file)).toThrow('protected reader access');
 expect(() => reader.realpath(file)).toThrow('protected reader access');
 expect(f.calls).toEqual([]);
});
it.each(['src','src/blueprint/bridge','tests/unit/blueprint/bridge/closure.snapshot.json'])('virtual symlink %s refuses before following or content reads', relative => {
 const file = path.join(root,relative); const f = virtualFs(file); const reader = makeProofReader(root,[],f.api);
 if (relative.endsWith('.json')) expect(() => reader.read(file)).toThrow('reader source symlink');
 else expect(() => reader.sources(relative)).toThrow('reader source symlink');
 expect(f.calls.some(value => /^(read|readdir|realpath):/.test(value))).toBe(false);
});
it('virtual parent escape refuses without any filesystem operation', () => {
 const f = virtualFs(); const reader = makeProofReader(root,[],f.api);
 expect(() => reader.read(path.resolve(root,'../escaped.ts'))).toThrow('reader escapes worktree');
 expect(f.calls).toEqual([]);
});

describe('pure runtime Windows path comparison', () => {
 const ordinaryRoot = String.raw`C:\SYNTHETIC\.codex\worktrees\proof-repo`;
 const namespaceRoot = String.raw`\\?\C:\SYNTHETIC\.codex\worktrees\proof-repo`;
 const compare = (base: string, file: string) => require('./proofFs.cjs').runtimeReadLocation(base,file,path.win32);
 it.each([
  ['plain/plain',ordinaryRoot,ordinaryRoot + String.raw`\src\index.ts`],
  ['plain/namespace',ordinaryRoot,namespaceRoot + String.raw`\src\index.ts`],
  ['namespace/plain',namespaceRoot,ordinaryRoot + String.raw`\src\index.ts`],
  ['namespace/namespace',namespaceRoot,namespaceRoot + String.raw`\src\index.ts`],
 ])('%s has the same literal allowed relative path', (_name,base,file) => {
  expect(compare(base,file)).toEqual({ relative: 'src/index.ts',withinRepo: true });
 });
 it.each(['.codex','private-evals','.env.local','credentials.json'])('keeps nested %s excluded under either canonical spelling', name => {
  for (const base of [ordinaryRoot,namespaceRoot]) for (const prefix of [ordinaryRoot,namespaceRoot]) {
   const location = compare(base,prefix + '\\src\\' + name + '\\nested.ts');
   expect(location).toEqual({ relative: 'src/' + name + '/nested.ts',withinRepo: true });
   expect(protectedName(location.relative)).toBe(true);
  }
 });
 it.each([
  [String.raw`C:\SYNTHETIC\.codex\worktrees\private-evals\case.ts`,'../private-evals/case.ts'],
  [String.raw`\\?\C:\SYNTHETIC\.codex\worktrees\private-evals\case.ts`,'../private-evals/case.ts'],
  [String.raw`D:\private-evals\case.ts`,'D:/private-evals/case.ts'],
  [String.raw`\\?\D:\private-evals\case.ts`,'D:/private-evals/case.ts'],
 ])('retains outside exclusion for %s', (file,relative) => {
  const location = compare(ordinaryRoot,file);
  expect(location).toEqual({ relative,withinRepo: false });
  expect(protectedName(file)).toBe(true);
 });
 it.each([
  String.raw`\\?\UNC\server\share\private-evals\case.ts`,
  String.raw`\\.\C:\private-evals\case.ts`,
  namespaceRoot + String.raw`\src\..\private-evals\case.ts`,
  namespaceRoot + String.raw`\src\\private-evals\case.ts`,
 ])('does not expand supported forms for %s', file => {
  expect(compare(ordinaryRoot,file).withinRepo).toBe(false);
  expect(protectedName(file)).toBe(true);
 });
 it('retains POSIX comparison without namespace interpretation', () => {
  const location = require('./proofFs.cjs').runtimeReadLocation('/SYNTHETIC/.codex/repo','/SYNTHETIC/.codex/repo/src/index.ts',path.posix);
  expect(location).toEqual({ relative: 'src/index.ts',withinRepo: true });
 });
});
