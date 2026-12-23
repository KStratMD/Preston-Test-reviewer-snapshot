'use strict';
const fs = require('node:fs');
const path = require('node:path');
const slash = value => value.replace(/\\/g,'/');
const excludedSegmentPattern = '(?:\\.env[^/]*|credentials?(?:\\.[^/]*)?|\\.codex|\\.claude|\\.agents|memories|synthetic-credential\\.txt|holdout-restricted|private-evals|blueprint-l1-holdout)';
const excluded = new RegExp('(?:^|/)' + excludedSegmentPattern + '(?:/|$)','i');
const protectedName = value => excluded.test(slash(value));
function runtimeReadLocation(root,inputPath,pathApi = path) {
 const comparisonPath = value => {
  if (pathApi.sep === '\\' && /^\\\\\?\\[A-Za-z]:\\/.test(value)) {
   const plain = value.slice(4);
   if (pathApi.toNamespacedPath(plain) === value) return plain;
  }
  return value;
 };
 const relative = slash(pathApi.relative(comparisonPath(root),pathApi.resolve(comparisonPath(inputPath))));
 const withinRepo = relative !== '..' && !relative.startsWith('../') && !pathApi.isAbsolute(relative);
 return { relative,withinRepo };
}
// The selected repository root and its ancestry are trusted launcher inputs.
// Every relative component beneath it is checked without following symlinks.
// This is a stable-checkout proof; it is not an adversarial OS/TOCTOU sandbox.
function makeProofReader(root,log = [],api = fs) {
 root = path.resolve(root);
 function checked(file) {
  const absolute = path.resolve(file); const relative = slash(path.relative(root,absolute));
  if (relative === '..' || relative.startsWith('../') || path.isAbsolute(relative)) throw Error('reader escapes worktree');
  if (protectedName(relative)) throw Error('protected reader access');
  try {
   let current = root; let stat = api.lstatSync(current);
   if (stat.isSymbolicLink()) throw Error('reader source symlink');
   for (const part of relative.split('/').filter(Boolean)) {
    current = path.join(current,part); stat = api.lstatSync(current);
    if (stat.isSymbolicLink()) throw Error('reader source symlink');
   }
   return stat;
  } catch (error) {
   if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return undefined;
   throw error;
  }
 }
 function read(file) {
  if (!checked(file)?.isFile()) return undefined;
  log.push(slash(path.relative(root,file)));
  return api.readFileSync(file,'utf8');
 }
 function sources(relative) {
  if (protectedName(relative)) return [];
  const directory = path.resolve(root,relative);
  if (!checked(directory)?.isDirectory()) throw Error('source directory unavailable');
  return api.readdirSync(directory,{ withFileTypes: true }).flatMap(entry => {
   const file = slash(path.join(relative,entry.name));
   if (protectedName(file)) return [];
   if (entry.isSymbolicLink()) throw Error('reader source symlink');
   return entry.isDirectory() ? sources(file) : /\.(?:[cm]?[jt]sx?)$/.test(entry.name) ? [file] : [];
  });
 }
 return Object.freeze({ read, sources,
  exists: file => checked(file)?.isFile() ?? false,
  directoryExists: file => checked(file)?.isDirectory() ?? false,
  realpath: file => { if (!checked(file)) throw Error('source unavailable'); return api.realpathSync.native(file); },
 });
}
module.exports = Object.freeze({ protectedName, excludedSegmentPattern, makeProofReader, runtimeReadLocation });
