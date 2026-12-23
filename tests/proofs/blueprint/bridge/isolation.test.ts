import path from 'node:path';
import { createHash } from 'node:crypto';
import ts from 'typescript';
import { makeProofReader, protectedName } from './proofFs.cjs';

const repo = path.resolve(__dirname, '../../../..');
const snapshotPath = 'tests/unit/blueprint/bridge/closure.snapshot.json';
const deltaPath = 'tests/proofs/blueprint/bridge/closure.foundation-delta.json';
const snapshotPin = '13e5af280c3b24f598c64c35464b022be1647ed72a69c2633a74bd9a10f42c2e';
const base = 'b4c64552b90a2837774e1776a69e6dc80c7e13d4';
const mapping = 'src/domain/mapping/MappingContract.ts';
const mappingTypes = 'src/domain/mapping/MappingTypes.ts';
const cardinalityTypes = 'src/domain/mapping/MappingCardinalityTypes.ts';
const retired = ['src/types/index.ts', 'src/types/cardinality.ts'];
const fixedRoots = ['src/blueprint/engagement/contract.ts','src/blueprint/engagement/readiness.ts','src/blueprint/engagement/baselines.ts','src/blueprint/engagement/canonical.ts','src/blueprint/engagement/authoring.ts','src/blueprint/engagement/packages/projection.ts',mapping];
const hash = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const slash = (value: string) => value.replace(/\\/g, '/');
const caseSensitive = process.platform !== 'win32';
const folded = (value: string) => caseSensitive ? value : value.toLowerCase();
const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
const protectedPath = protectedName;
const forbidden = (value: string) => /(?:^|\/)(?:connectors?|services?|middleware|routes?|workers?|providers?|database|inversify|reflect-metadata|dotenv)(?:\/|$)/i.test(slash(value)) || /^(?:node:)?(?:http2?|https|net|tls|dgram|dns(?:\/promises)?|fs(?:\/promises)?|child_process|worker_threads|cluster|inspector|undici)$/.test(value);

// Git object IDs document provenance. The closure walk checks source bytes by SHA-256.
const approvedDelta = {
  "schemaVersion": 2,
  "snapshot": {
    "path": "tests/unit/blueprint/bridge/closure.snapshot.json",
    "sha256": "13e5af280c3b24f598c64c35464b022be1647ed72a69c2633a74bd9a10f42c2e",
    "base": "b4c64552b90a2837774e1776a69e6dc80c7e13d4"
  },
  "sourceBase": "bf83ac22ce1d6938a94c68b442e797f5ea0ca3e1",
  "sourceAudit": {
    "safeReachableFiles": 19,
    "unchangedSnapshotMembers": 11,
    "changedSnapshotMembers": 6,
    "external": [
      "lodash",
      "node:crypto",
      "node:util/types",
      "zod"
    ]
  },
  "replacements": [
    {
      "path": "src/blueprint/engagement/authoring.ts",
      "oldBlob": "d99eeb19b4f265704c61cfa9457b343403f8aec5",
      "snapshotSha256": "e5487a4d5f41275960992a124f533f8a49f4e51f3e0f7f87a00bf737e0d17530",
      "blob": "536abea5cfed586223954e8faffdebd5b291d64b",
      "sha256": "bfc8e9f6bafe1c97dbe9e8e1d7b761cd4b0b795033c75df07febf1832c41bce5",
      "provenance": [
        "7c5966ccce0da8c4f7ef6472d039e39b1c116e8b"
      ]
    },
    {
      "path": "src/blueprint/engagement/immutable.ts",
      "oldBlob": "8a1e1a11f8a5210e1a9af3a9bcc6018d4b1ca56e",
      "snapshotSha256": "d23f01f8a3e1821b48b813558dfcef4719c298e53c63dee264eadedea5b1e948",
      "blob": "268c85243ebff0be967f9f7e295a02416c86f808",
      "sha256": "1e44fca4e52a041bb10b35ea5a94a68432f8164dd25e1d891af969b841091a5b",
      "provenance": [
        "2fb0f780e3ff6c50f3371a772b9a4dab30d0b211"
      ]
    },
    {
      "path": "src/blueprint/engagement/readiness.ts",
      "oldBlob": "f605c7d66b0a7d9362978bf9e8f01fa4b8c7f0d4",
      "snapshotSha256": "0137a35c81afe50a4c2afc3a00af60f4ad8d67306dd4bb6884060f9f0303e3e3",
      "blob": "81d61303b2e20e8c789526f5a394b392bb8dfd79",
      "sha256": "a9228ddb6a454234d6bd408ce6e53283f45673b695fd1785194c59ab2ec13b71",
      "provenance": [
        "cc0c920e0219ab94772253ec7e794368eece863d"
      ]
    },
    {
      "path": "src/blueprint/engagement/references.ts",
      "oldBlob": "bf147e35897e1520cf10b73d8d69cd018357cff8",
      "snapshotSha256": "fe148064c56d3b9be6708f750efbe19fe80590c20ace7453b9b8b6fe143d2f11",
      "blob": "ec747c9cc2c493385488c60c0c81f40f108fc180",
      "sha256": "cad4067078e18c65870ca43739a2826f0d1d06fe34a7dc494db50e4d3f48928a",
      "provenance": [
        "7c5966ccce0da8c4f7ef6472d039e39b1c116e8b"
      ]
    },
    {
      "path": "src/domain/mapping/MappingContract.ts",
      "oldBlob": "688fc69c16d4cb0bb6019de96eb9338a13758904",
      "snapshotSha256": "4fcab162172adf28bc33b5cbaa26fa341d6e48e7921a3badb131e55c7b495db0",
      "blob": "44dacbeb7e95a588b4c6133bf016fc1c31b015f6",
      "sha256": "35e3409be3ffada69e003f688ecf429067e5e6aec8afd726513471237036b569",
      "provenance": [
        "a28195294b4b803fbf42caea9c4aa54d8addd567",
        "46bf57a5d4deef3b6633e85158233fea69fa046d"
      ]
    },
    {
      "path": "src/utils/safeExprEval.ts",
      "oldBlob": "a686d65d1c2f076a0c70ecdb944fa602c1c6b33b",
      "snapshotSha256": "58397cef12e4ae4ee35420d4418a5532a609df73169b58d10c6608d718d9a7c1",
      "blob": "cc943986ee961811fed54b55c1d37c2f6dcceb8b",
      "sha256": "9a85316df8b797b2223e1b68860f18e1acd4bcf3b07329a4b1f1d1ffcb5333b6",
      "provenance": [
        "46bf57a5d4deef3b6633e85158233fea69fa046d"
      ]
    }
  ],
  "edges": [
    {
      "importer": "src/domain/mapping/MappingContract.ts",
      "specifier": "./MappingTypes",
      "kind": "import-type",
      "bindings": [
        "FieldMapping",
        "TransformationRule"
      ],
      "target": "src/domain/mapping/MappingTypes.ts",
      "blob": "d669a11bc363de61e119cc219453b6ffe8878c97",
      "sha256": "721a118e079ad4f826aa58efd1ae714fdb374d4335088fb8290a7c3e11beb0f3"
    },
    {
      "importer": "src/domain/mapping/MappingTypes.ts",
      "specifier": "./MappingCardinalityTypes",
      "kind": "import-type",
      "bindings": [
        "FieldCardinalityResolution"
      ],
      "target": "src/domain/mapping/MappingCardinalityTypes.ts",
      "blob": "486dc49cf965d808b5be3e9d68e9ecf908dc7afc",
      "sha256": "ad57f98582c523a52a7a3f024b9f3c17ac51ee72f345bc51e702d95ba6ed6c3c"
    }
  ],
  "retiredFoundationPaths": [
    {
      "path": "src/types/index.ts",
      "snapshotSha256": "c9d1e9fa175bd59215183b72883db3f9e6a90d3d125f08de26fca3937db1eee3"
    },
    {
      "path": "src/types/cardinality.ts",
      "snapshotSha256": "41cd73b46ea9ed07e5f4cba85287ab668ced9101f49c98db06afb1a6265753b3"
    }
  ]
};

interface Snapshot { base: string; roots: string[]; allowedExternalRoots: string[]; external: string[]; files: { file: string; sha256: string }[] }
interface Edge { specifier: string; kind: string; bindings: string[] }
interface EdgePin extends Edge { importer: string; target: string; sha256: string }
interface Policy { old: Map<string,string>; replacements: Map<string,string>; additions: EdgePin[]; retired: Set<string>; roots: Set<string>; external: Set<string>; directExternal: Set<string> }
interface Reader { read(file: string): string | undefined; exists(file: string): boolean; realpath(file: string): string; directoryExists(file: string): boolean }
function validateData(snapshotBytes: string, delta: unknown): Snapshot {
 if (hash(snapshotBytes) !== snapshotPin) throw Error('snapshot identity');
 const snapshot = JSON.parse(snapshotBytes) as Snapshot;
 if (!same(delta, approvedDelta) || snapshot.base !== base || !same(snapshot.roots,fixedRoots)) throw Error('delta shape');
 const members = new Map(snapshot.files.map(item => [item.file,item.sha256]));
 if (approvedDelta.replacements.length !== 6 || approvedDelta.edges.length !== 2) throw Error('delta shape');
 for (const entry of approvedDelta.replacements) {
  if (members.get(entry.path) !== entry.snapshotSha256 || protectedPath(entry.path)) throw Error('delta shape');
 }
 for (const entry of approvedDelta.retiredFoundationPaths) {
  if (!members.has(entry.path) || members.get(entry.path) !== entry.snapshotSha256 || [...fixedRoots,mappingTypes,cardinalityTypes,...snapshot.external].includes(entry.path)) throw Error('delta shape');
 }
 return snapshot;
}
function policy(snapshot: Snapshot): Policy {
 return { old: new Map(snapshot.files.map(item => [folded(item.file),item.sha256])), replacements: new Map(approvedDelta.replacements.map(entry => [folded(entry.path),entry.sha256])), additions: approvedDelta.edges, retired: new Set(retired.map(folded)), roots: new Set(fixedRoots.map(folded)), external: new Set(snapshot.external), directExternal: new Set(snapshot.allowedExternalRoots) };
}
/** Per-file parsing only. No compiler program, language service or eager source traversal. */
function edgesOf(file: string, source: string, strict = true): Edge[] {
 const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true); const edges: Edge[] = [];
 const literal = (node: ts.Node | undefined, kind: string, bindings: string[] = []) => {
  if (!node || !ts.isStringLiteralLike(node)) { if (strict) throw Error(`nonliteral dependency: ${file} ${kind}`); return; }
  edges.push({ specifier: node.text, kind, bindings });
 };
 const visit = (node: ts.Node): void => {
  if (ts.isImportDeclaration(node)) {
   const named = node.importClause?.namedBindings; const names = named && ts.isNamedImports(named) ? named.elements.map(n => (n.propertyName ?? n.name).text) : [];
   literal(node.moduleSpecifier,node.importClause?.isTypeOnly ? 'import-type' : 'import',names);
  } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) literal(node.moduleSpecifier,node.isTypeOnly ? 'export-type' : node.exportClause ? 'export-from' : 'export-star');
  else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) literal(node.moduleReference.expression,'import-equals');
  else if (ts.isImportTypeNode(node)) literal(ts.isLiteralTypeNode(node.argument) ? node.argument.literal : undefined,'import-query');
  else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || ts.isIdentifier(node.expression) && node.expression.text === 'require')) {
   if (node.arguments.length !== 1 && strict) throw Error('nonliteral dependency'); literal(node.arguments[0],node.expression.kind === ts.SyntaxKind.ImportKeyword ? 'dynamic-import' : 'require');
  }
  ts.forEachChild(node,visit);
 };
 visit(parsed);
 for (const ref of parsed.referencedFiles) edges.push({ specifier: ref.fileName, kind: 'reference-path', bindings: [] });
 for (const ref of parsed.typeReferenceDirectives) edges.push({ specifier: ref.fileName, kind: 'reference-types', bindings: [] });
 return edges;
}
function readerFor(root: string, log: string[]): Reader { return makeProofReader(root,log); }
function readMetadata(relative: string): string {
 const text = readerFor(repo,[]).read(path.resolve(repo,relative));
 if (text === undefined) throw Error('source unavailable'); return text;
}
/** Resolver content reads are limited to metadata and sources already admitted by BFS. */
function resolver(root: string, io: Reader, admitted: Map<string,string>, options: ts.CompilerOptions = {}) {
 const host: ts.ModuleResolutionHost = {
  fileExists: io.exists, directoryExists: io.directoryExists, realpath: io.realpath,
  readFile: file => { if (/(?:^|[\\/])(?:package|tsconfig)\.json$/.test(file)) { const relative = slash(path.relative(root,file)); if (protectedPath(relative)) throw Error('protected dependency reached'); if (relative === 'package.json' || relative === 'tsconfig.json' || relative.startsWith('src/')) return io.read(file); throw Error('resolver metadata scope'); } const text = admitted.get(folded(slash(path.resolve(file)))); if (text === undefined) throw Error('resolver source read denied'); return text; },
  getCurrentDirectory: () => root, useCaseSensitiveFileNames: caseSensitive,
 };
 return (importer: string, edge: Edge): string => {
  const specifier = edge.kind === 'reference-path' && !edge.specifier.startsWith('.') ? './' + edge.specifier : edge.specifier;
  const result = ts.resolveModuleName(specifier,importer,{ moduleResolution: ts.ModuleResolutionKind.Node10, baseUrl: root, ...options, paths: { 'src/*': ['src/*'], ...options.paths } },host).resolvedModule;
  if (!result) throw Error(`unresolved dependency: ${edge.specifier}`); return result.resolvedFileName;
 };
}
function walk(root: string, starts: string[], io: Reader, rules: Policy, options: ts.CompilerOptions = {}) {
 options = { baseUrl: root, ...options, paths: { 'src/*': ['src/*'], ...options.paths } };
 const seen = new Set<string>(); const external = new Set<string>(); const admitted = new Map<string,string>(); const resolve = resolver(root,io,admitted,options);
 const queue: { file: string; via?: { importer: string; edge: Edge } }[] = starts.map(file => ({ file: path.resolve(root,file) }));
 while (queue.length) {
  const item = queue.shift()!;
  const lexical = slash(path.relative(root,path.resolve(item.file)));
  if (lexical === '..' || lexical.startsWith('../') || path.isAbsolute(lexical)) throw Error('dependency escapes worktree');
  if (protectedPath(lexical)) throw Error('protected dependency reached');
  const real = io.realpath(item.file); const relative = slash(path.relative(root,real)); const file = folded(relative);
  if (relative.startsWith('../') || path.isAbsolute(relative)) throw Error('dependency escapes worktree');
  if (protectedPath(relative)) throw Error('protected dependency reached');
  if (forbidden(relative)) throw Error('forbidden dependency reached');
  if (rules.retired.has(file)) throw Error(`retired foundation path reached: ${item.via?.importer} ${item.via?.edge.specifier} ${item.via?.edge.kind}`);
  const bridge = file.startsWith('src/blueprint/bridge/');
  const added = rules.additions.find(edge => folded(edge.target) === file);
  if (!bridge && !rules.old.has(file) && !added) throw Error(`added dependency: ${file}`);
  if (added && (!item.via || !same({ importer: folded(item.via.importer), specifier: item.via.edge.specifier, kind: item.via.edge.kind, bindings: item.via.edge.bindings },{ importer: folded(added.importer), specifier: added.specifier, kind: added.kind, bindings: added.bindings }))) throw Error('unapproved foundation edge');
  if (item.via?.importer.startsWith('src/blueprint/bridge/') && !bridge && !rules.roots.has(file)) throw Error('bridge direct dependency');
  if (seen.has(file)) continue; seen.add(file);
  const text = io.read(real); if (text === undefined) throw Error('source unavailable');
  const expected = added?.sha256 ?? (rules.replacements.get(file) ?? rules.old.get(file));
  if (!bridge && hash(text) !== expected) throw Error(`foundation content drift: ${file}`);
  admitted.set(folded(slash(path.resolve(real))),text);
  const edges = edgesOf(file,text);
  if (added) {
   const outgoing = rules.additions.filter(edge => folded(edge.importer) === file).map(({ specifier,kind,bindings }) => ({ specifier,kind,bindings }));
   if (!same(edges,outgoing)) throw Error('new node outgoing edges');
  }
  for (const edge of edges) {
   if (protectedPath(edge.specifier)) throw Error('protected dependency reached');
   if (forbidden(edge.specifier)) throw Error('forbidden dependency reached');
   const bare = !edge.specifier.startsWith('.') && !path.isAbsolute(edge.specifier);
   const aliased = Object.keys(options.paths ?? {}).some(alias => alias.endsWith('*') ? edge.specifier.startsWith(alias.slice(0,-1)) : alias === edge.specifier);
   if (bare && !aliased) {
    const name = edge.specifier.startsWith('@') ? edge.specifier.split('/').slice(0,2).join('/') : edge.specifier.startsWith('node:') ? edge.specifier : edge.specifier.split('/')[0];
    if (!rules.external.has(name) || bridge && !rules.directExternal.has(name)) throw Error(`added dependency: ${name}`); external.add(name); continue;
   }
   queue.push({ file: resolve(real,edge), via: { importer: file, edge } });
  }
 }
 return { seen, external };
}
const forbiddenIdentifiers = new Set(['process','fetch','globalThis','require','http','https','net','fs','child_process','setTimeout','setInterval']);
function scanPublic(root: string, files: string[], io: Reader) {
 const failures: string[] = []; const resolve = resolver(root,io,new Map(),{ baseUrl: root, paths: { 'src/*': ['src/*'] } });
 for (const file of files) {
  if (protectedPath(file)) continue;
  const absolute = path.resolve(root,file); const text = io.read(absolute); if (text === undefined) throw Error('source unavailable');
  const parsed = ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true);
  if (folded(file).startsWith('src/blueprint/bridge/')) {
   const visit = (node: ts.Node): void => { if (ts.isIdentifier(node) && forbiddenIdentifiers.has(node.text)) failures.push(`forbidden identifier: ${file} ${node.text}`); ts.forEachChild(node,visit); }; visit(parsed);
  } else {
   for (const edge of edgesOf(file,text,false)) {
    if (protectedPath(edge.specifier) || forbidden(edge.specifier)) continue;
    // Only source-relative and configured source aliases can resolve to the bridge.
    if (!edge.specifier.startsWith('.') && !edge.specifier.startsWith('src/')) continue;
    try { const target = slash(path.relative(root,io.realpath(resolve(absolute,edge)))); if (folded(target).startsWith('src/blueprint/bridge/')) failures.push(`outside bridge importer: ${file} ${edge.kind}`); } catch (error) { if (!(error instanceof Error) || !error.message.startsWith('unresolved dependency')) throw error; }
   }
  }
 }
 return failures;
}
function publicSources(dir: string): string[] { return makeProofReader(repo,[]).sources(dir); }
function scratch(rootText = `import type {FieldMapping,TransformationRule} from './MappingTypes';`) {
 const root = path.resolve(repo,'tests/unit/blueprint/bridge/VIRTUAL-NOT-ON-DISK'); const entry = 'src/blueprint/bridge/probe.ts';
 const texts = new Map<string,string>([
  [entry,`import '../../domain/mapping/MappingContract';`], [mapping,rootText], [mappingTypes,`import type {FieldCardinalityResolution} from './MappingCardinalityTypes';`], [cardinalityTypes,'export type FieldCardinalityResolution = string;'],
  [retired[0],'SENTINEL: RETIRED MUST NEVER BE READ'], [retired[1],'SENTINEL: RETIRED MUST NEVER BE READ'], ['src/types/credentials.ts','SENTINEL: PROTECTED MUST NEVER BE READ'], ['src/utils/old.ts',`import '../types';`],
 ]);
 const reads: string[] = []; const lookup = (absolute: string) => [...texts.keys()].find(file => folded(file) === folded(slash(path.relative(root,absolute))));
 const io: Reader = { read: absolute => { const file = lookup(absolute); if (!file) return undefined; reads.push(file); if (retired.includes(file) || protectedPath(file)) throw Error('SENTINEL CONTENT READ'); return texts.get(file); }, exists: absolute => lookup(absolute) !== undefined, realpath: absolute => { const file = lookup(absolute); if (!file) throw Error('missing realpath'); return path.resolve(root,file); }, directoryExists: dir => [...texts.keys()].some(file => folded(path.resolve(root,file)).startsWith(folded(path.resolve(dir)) + path.sep)) };
 const rules: Policy = { old: new Map([[folded(mapping),hash(rootText)],...retired.map(file => [folded(file),hash(texts.get(file)!)] as [string,string]),['src/types/credentials.ts',hash(texts.get('src/types/credentials.ts')!)],['src/utils/old.ts',hash(texts.get('src/utils/old.ts')!)]]), replacements: new Map([[folded(mapping),hash(rootText)]]), additions: approvedDelta.edges.map(edge => ({ ...edge, sha256: hash(texts.get(edge.target)!) })), retired: new Set(retired.map(folded)), roots: new Set([mapping,'src/utils/old.ts'].map(folded)), external: new Set(['zod','lodash','node:crypto','node:util/types']), directExternal: new Set(['zod','node:crypto']) };
 return { root,entry,texts,reads,io,rules, run: (options?: ts.CompilerOptions) => walk(root,[entry],io,rules,options) };
}
it('executes the admitted real compiler-AST closure with immutable snapshot, six replacements, and exactly two type-only edges', () => {
 expect(readerFor(repo,[]).exists(path.resolve(repo,deltaPath))).toBe(true);
 const bytes = readMetadata(snapshotPath); const delta = JSON.parse(readMetadata(deltaPath));
 const snapshot = validateData(bytes,delta); const reads: string[] = []; const bridge = publicSources('src/blueprint/bridge'); const result = walk(repo,bridge,readerFor(repo,reads),policy(snapshot));
 expect([...result.external].sort()).toEqual(['lodash','node:crypto','node:util/types','zod']);
 for (const file of retired.concat(['src/types/credentials.ts','src/interfaces/IConnector.ts','src/types/serializedAsset.ts','src/types/api-responses.ts','src/types/legacy.ts'])) { expect(result.seen.has(folded(file))).toBe(false); expect(reads).not.toContain(file); }
 expect(result.seen.has(folded(mappingTypes))).toBe(true); expect(result.seen.has(folded(cardinalityTypes))).toBe(true);
});
it('scans all ordinary public source, including retired barrels, for outside importers and bridge runtime identifiers', () => {
 const reads: string[] = []; const files = publicSources('src'); expect(scanPublic(repo,files,readerFor(repo,reads))).toEqual([]);
 expect(reads).toContain(retired[0]); expect(reads).toContain(retired[1]); expect(reads).not.toContain('src/types/credentials.ts'); expect(files.length).toBeGreaterThan(100);
});
it('resolves a configured src alias when checking an outside importer', () => {
 const s = scratch(); s.texts.set('src/utils/old.ts',`import 'src/blueprint/bridge/probe';`);
 expect(scanPublic(s.root,['src/utils/old.ts'],s.io)).toEqual(['outside bridge importer: src/utils/old.ts import']);
});
it('accepts exactly the two approved synthetic edges and never opens unreachable retired/protected members', () => { const s = scratch(); expect(s.run().seen.has(folded(cardinalityTypes))).toBe(true); expect(s.reads.some(file => retired.includes(file) || protectedPath(file))).toBe(false); });
const retiredSyntax = [
 `import '../../types';`, `import type {X} from '../../types';`, `export * from '../../types';`, `export {X} from '../../types';`, `import X = require('../../types');`, `type T = import('../../types').X;`, `require('../../types');`, `import('../../types');`, `/// <reference path="../../types/index.ts" />`, `/// <reference types="../../types" />`, `import '../../types/index.js';`, `import '../../types/InDeX';`, `import '@retired';`,
];
it.each(retiredSyntax)('rejects retired route or unresolved case variant before content read: %s', syntax => {
 const s = scratch(); s.texts.set(s.entry,syntax); const error = caseSensitive && syntax.includes('../../types/InDeX') ? 'unresolved dependency: ../../types/InDeX' : 'retired foundation path reached';
 expect(() => s.run({ baseUrl: s.root, paths: { '@retired': ['src/types/index.ts'] } })).toThrow(error); expect(s.reads.some(file => retired.includes(file) || protectedPath(file))).toBe(false);
});
it('rejects indirect retired reachability with importer/specifier/edge-kind and no retired read', () => { const s = scratch(); s.texts.set(s.entry,`import '../../utils/old';`); expect(() => s.run()).toThrow('retired foundation path reached: src/utils/old.ts ../types import'); expect(s.reads).not.toContain(retired[0]); });
it.each(['./index','./cardinality','./index.js'])('a same-directory retired %s edge fails before reading either retired file', specifier => {
 const s = scratch(); const entry = 'src/types/entry.ts'; const text = `import '${specifier}';`; s.texts.set(entry,text); s.rules.old.set(folded(entry),hash(text)); expect(() => walk(s.root,[entry],s.io,s.rules)).toThrow('retired foundation path reached'); expect(s.reads.some(file => retired.includes(file))).toBe(false);
});
it('a retired file remains visible to the separate whole-public-source importer scan', () => { const s = scratch(); s.texts.set(retired[0],`export * from '../blueprint/bridge/probe';`); const io = { ...s.io, read: (absolute: string) => s.texts.get(slash(path.relative(s.root,absolute))) }; expect(scanPublic(s.root,[retired[0]],io)).toEqual(['outside bridge importer: src/types/index.ts export-star']); });
it('an unrelated computed require does not hide literal bridge importers in the whole-source scan', () => { const s = scratch(); s.texts.set('src/utils/old.ts',`require(pluginName); import '../blueprint/bridge/probe';`); expect(scanPublic(s.root,['src/utils/old.ts'],s.io)).toEqual(['outside bridge importer: src/utils/old.ts import']); });
it.each([`import '../../types/credentials';`,`require('../../types/credentials');`])('rejects protected target without content read: %s', syntax => { const s = scratch(); s.texts.set(s.entry,syntax); expect(() => s.run()).toThrow('protected dependency reached'); expect(s.reads).not.toContain('src/types/credentials.ts'); });
it.each([`import 'node:http';`,`import('../../connectors/DoesNotExist');`,`import 'dotenv';`,`require('child_process');`])('rejects forbidden raw dependency before resolution: %s', syntax => { const s = scratch(); s.texts.set(s.entry,syntax); expect(() => s.run()).toThrow('forbidden dependency reached'); });
it.each([`import(variable);`,`require(variable);`,`import './missing';`,`import 'new-package';`,`import '../../domain/mapping/MappingTypes';`])('rejects unadmitted dependency route: %s', syntax => { const s = scratch(); s.texts.set(s.entry,syntax); expect(() => s.run()).toThrow(/nonliteral dependency|unresolved dependency|added dependency|unapproved foundation edge/); });
it('distinguishes reached replacement content drift from dependency and retired errors', () => { const s = scratch(); s.texts.set(mapping,'export const changed = true;'); expect(() => s.run()).toThrow('foundation content drift'); });
it.each(approvedDelta.replacements.map(entry => entry.path))('the real admitted %s replacement rejects an in-memory changed-byte control', target => {
 const snapshot = validateData(readMetadata(snapshotPath),approvedDelta);
 const reads: string[] = []; const original = readerFor(repo,reads);
 const changed: Reader = { ...original, read: file => {
  const text = original.read(file);
  return slash(path.relative(repo,file)) === target && text !== undefined ? text + '\n// virtual changed-byte control' : text;
 } };
 expect(() => walk(repo,publicSources('src/blueprint/bridge'),changed,policy(snapshot))).toThrow('foundation content drift: ' + folded(target));
 expect(reads.some(protectedPath)).toBe(false);
});
it.each([`import '../../../.codex/never';`,`require('../../../.env');`])('virtual protected route refuses without filesystem access: %s', syntax => {
 const s = scratch(); s.texts.set(s.entry,syntax);
 expect(() => s.run()).toThrow('protected dependency reached');
 expect(s.reads.some(protectedPath)).toBe(false);
});
it('a reached snapshot-pinned plain old member rejects content drift before unrelated reads', () => {
 const plain = 'src/utils/plain.ts'; const original = 'export const value = 1;'; const s = scratch(`import '../../utils/plain';`);
 s.texts.set(plain,original); s.rules.old.set(folded(plain),hash(original));
 expect(s.run().seen.has(folded(plain))).toBe(true); expect(s.reads.some(file => retired.includes(file) || protectedPath(file))).toBe(false);
 s.reads.length = 0; s.texts.set(plain,'export const value = 2;');
 expect(() => s.run()).toThrow('foundation content drift: ' + plain); expect(s.reads).toContain(plain); expect(s.reads.some(file => retired.includes(file) || protectedPath(file))).toBe(false);
});
it.each(['bytes','extra-edge','missing-edge'] as const)('new-node %s mutation fails the pinned or structural check', mode => {
 const s = scratch(); s.texts.set(mappingTypes,mode === 'extra-edge' ? s.texts.get(mappingTypes)! + `\nimport 'zod';` : 'export const changed = true;');
 if (mode !== 'bytes') s.rules.additions[0].sha256 = hash(s.texts.get(mappingTypes)!);
 expect(() => s.run()).toThrow(mode === 'bytes' ? 'foundation content drift' : 'new node outgoing edges');
});
it('leaf node is structurally required to have zero outgoing edges even when its new bytes are pinned', () => { const s = scratch(); s.texts.set(cardinalityTypes,`import 'zod';`); s.rules.additions[1].sha256 = hash(s.texts.get(cardinalityTypes)!); expect(() => s.run()).toThrow('new node outgoing edges'); });
it('rejects canonical realpath escape before reading any outside source', () => { const s = scratch(); const io = { ...s.io, realpath: (file: string) => file.endsWith('MappingContract.ts') ? path.resolve(s.root,'../escaped.ts') : s.io.realpath(file) }; expect(() => walk(s.root,[s.entry],io,s.rules)).toThrow('dependency escapes worktree'); expect(s.reads).toEqual([s.entry]); });
it('snapshot tampering and every retired-delta-shape widening fail', () => {
 const bytes = readMetadata(snapshotPath); expect(() => validateData(bytes.replace('c9d1e9','a9d1e9'),approvedDelta)).toThrow('snapshot identity');
 for (const mode of ['third','nonmember','hash','overlap']) { const delta = structuredClone(approvedDelta); if (mode === 'third') delta.retiredFoundationPaths.push(delta.retiredFoundationPaths[0]); if (mode === 'nonmember') delta.retiredFoundationPaths[0].path = 'src/new.ts'; if (mode === 'hash') delta.retiredFoundationPaths[0].snapshotSha256 = 'a'.repeat(64); if (mode === 'overlap') delta.retiredFoundationPaths[0].path = mapping; expect(() => validateData(bytes,delta)).toThrow('delta shape'); }
});
it.each(['process','fetch','globalThis','require','http','https','net','fs','child_process','setTimeout','setInterval'])('planted forbidden identifier %s fails the ordinary bridge scan', identifier => { const s = scratch(); s.texts.set(s.entry,`const ${identifier} = 1;`); expect(scanPublic(s.root,[s.entry],s.io)).toEqual([`forbidden identifier: ${s.entry} ${identifier}`]); });
