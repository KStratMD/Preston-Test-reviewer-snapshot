import { expectSubprocessStderr } from '../../../helpers/expectSubprocessStderr';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const probe = String.raw`
const Module = require('node:module'); const original = Module._load;
const Path = require('node:path');
const persistenceOnly = /* PERSISTENCE_ONLY */;
Module._load = function(request, parent, isMain) {
  const requested = request.replace(/\\/g, '/');
  const candidate = request.startsWith('.') && parent?.filename
    ? Path.resolve(Path.dirname(parent.filename), request).replace(/\\/g, '/') : requested;
  // Match future edges before resolution: MODULE_NOT_FOUND must never count as a trap.
  if (persistenceOnly && /(?:^|\/)engagement\/(?:interchange|packages)(?:\/|$)/.test(candidate)) throw new Error('PORTABILITY_BOUNDARY: ' + request);
  if (/^(?:node:)?(?:http|https|http2|net|tls|dgram|dns)(?:\/|$)/.test(request) ||
      /^(?:axios|pg|ioredis|better-sqlite3|jsonwebtoken)(?:\/|$)/.test(request) ||
      /^(?:@aws-sdk|@azure)\//.test(request) ||
      /^(?:inversify(?:\/|$)|@inversify(?:js)?\/|reflect-metadata(?:\/|$)|dotenv(?:\/|$))/.test(request)) throw new Error('PORTABILITY_BOUNDARY: ' + request);
  const filename = String(Module._resolveFilename(request, parent, isMain)).replace(/\\/g, '/');
  if (/\/src\/(?:blueprint\/(?:validate|githubReviews|approvals|freshness)\.ts$|blueprint\/export\/|cli\/|domain\/mapping\/TransformationKernel\.ts$)/.test(filename) ||
      (persistenceOnly && /\/src\/blueprint\/engagement\/(?:interchange|packages)\//.test(filename))) throw new Error('PORTABILITY_BOUNDARY: ' + request);
  if (/\/src\/(?:services\/|inversify\/|config(?:\/|\.ts$)|utils\/Logger(?:\/|\.ts$)|database\/|blueprint\/tutorial\/|integrations\/|connectors\/|security\/|middleware\/)/.test(filename)) throw new Error('PORTABILITY_BOUNDARY: ' + request);
  return original.call(this, request, parent, isMain);
};
globalThis.fetch = () => { throw new Error('PORTABILITY_BOUNDARY: fetch'); };
/* PORTABILITY_PROBE_INJECTION */
const fixed = '2026-09-15T00:00:00.000Z'; let counter = 1;
const deps = { newId: p => p + '_' + (counter++).toString(16).padStart(8, '0'), now: () => fixed };
const rawSpec = require('node:fs').readFileSync('./tests/fixtures/blueprints/shopify-netsuite-order-to-cash.v1.json', 'utf8');
(async () => {
if (persistenceOnly) {
  const p = require('./src/blueprint/engagement/persistence');
  if (p.detectFileFormat({}) !== 'unknown') throw new Error('persistence probe did not run');
  const c = require('./src/blueprint/engagement/contract');
  const a = require('./src/blueprint/engagement/authoring');
  const b = require('./src/blueprint/engagement/baselines');
  const h = require('./src/blueprint/v1ContentHash');
  const spec = c.normalizeV1(JSON.parse(rawSpec));
  const doc = a.createEngagement(deps, { title: 't', customerRef: 'c', profile: 'business_only', responsibleStaffRole: 'r' });
  doc.attachments.push({ id: deps.newId('att'), kind: 'raw_v1_import', importedAt: fixed, sha256: h.contentHash(spec), document: spec, findings: c.importV1FindingsV1(spec) });
  const frozen = b.createBaseline(doc, deps); if (!frozen.ok) throw new Error('baseline probe did not run');
  const raw = p.serializeEngagement(frozen.document, fixed);
  if (!p.parseEngagementFile(raw).ok) throw new Error('valid persistence probe refused');
  const changed = JSON.parse(raw); changed.attachments[0].findings.push('tampered');
  const refused = p.parseEngagementFile(JSON.stringify(changed));
  if (refused.ok || !refused.errors.some(x => x.includes('frozen v1 findings mismatch'))) throw new Error('tampered persistence probe was not refused by integrity gate');
  process.stdout.write(JSON.stringify({ format: 'unknown', reopened: true, tamperedRefused: true }));
} else {
const e = require('./src/blueprint/engagement');
const doc = e.createEngagement({ newId: p => p + '_0000000000000001', now: () => '2026-09-15T00:00:00.000Z' }, { title: 't', customerRef: 'c', profile: 'business_only', responsibleStaffRole: 'r' });
const imported = await e.importRawV1(rawSpec, deps); if (!imported.ok) throw new Error('import probe refused valid input');
const projected = e.projectToV1(imported.document);
if (!projected.ok || projected.hash !== imported.document.attachments[0].sha256) throw new Error('v1 projection probe did not preserve the hash');
const frozen = e.createBaseline(imported.document, deps); if (!frozen.ok) throw new Error('baseline probe refused');
const pkg = e.generatePackage(frozen.document, frozen.baseline.id, 'external_review', { generatedAt: fixed, packageId: 'pkg_00000001' });
if (!e.verifyPackage(pkg.artifacts, 'external_review').ok || Object.keys(pkg.artifacts).length !== 5) throw new Error('generation probe did not produce a valid package');
process.stdout.write(JSON.stringify({ digest: e.coveredDigest(doc), stage: e.deriveReadiness(doc, {}).stages.draft_preservable.status, imported: true, projected: true, generated: true }));
}
})().catch(error => { process.stderr.write(String(error)); process.exitCode = 1; });
`;
function runProbe(extra = '', persistenceOnly = false) {
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_OPTIONS: '', NODE_ENV: 'test', TS_NODE_PROJECT: path.resolve('tsconfig.dev.json') }; delete env.DOTENV_CONFIG_QUIET; delete env.FORCE_COLOR; delete env.NO_COLOR; // a colour-mode conflict inherited from the shell prints a Node warning to stderr and would fail the empty-stderr assertion for the wrong reason (seen when executing the probe)
  return spawnSync(process.execPath, ['-r', require.resolve('ts-node/register/transpile-only'), '-e', probe.replace('/* PERSISTENCE_ONLY */', String(persistenceOnly)).replace('/* PORTABILITY_PROBE_INJECTION */', extra)], { cwd: process.cwd(), encoding: 'utf8', timeout: 60000, env });
}
it('loads the engagement library without platform, DI, database, tutorial or network imports', () => {
  const result = runProbe();
  expect(result.status).toBe(0);
  expectSubprocessStderr(result.stderr);
  expect(JSON.parse(result.stdout)).toEqual({ digest: expect.stringMatching(/^[a-f0-9]{64}$/), stage: 'met', imported: true, projected: true, generated: true });
}, 90000);
it('loads persistence directly without executable validation or interchange/package imports', () => {
  const result = runProbe('', true);
  expect(result.status).toBe(0);
  expectSubprocessStderr(result.stderr);
  expect(JSON.parse(result.stdout)).toEqual({ format: 'unknown', reopened: true, tamperedRefused: true });
}, 90000);
it.each([
  './src/blueprint/validate',
  './src/blueprint/githubReviews',
  './src/blueprint/approvals',
  './src/blueprint/freshness',
  './src/blueprint/export/exportBlueprint',
  './src/cli/blueprint',
  './src/domain/mapping/TransformationKernel',
])('proves the executable-boundary trap rejects %s', forbiddenImport => {
  const result = runProbe(`require(${JSON.stringify(forbiddenImport)});`);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('PORTABILITY_BOUNDARY: ' + forbiddenImport);
  expect(result.stderr).not.toContain('MODULE_NOT_FOUND');
}, 90000);
it.each(['interchange/v1Import', 'packages/generate'])('traps the future persistence edge %s before module resolution', edge => {
  const forbiddenImport = './src/blueprint/engagement/' + edge;
  const result = runProbe(`require(${JSON.stringify(forbiddenImport)});`, true);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('PORTABILITY_BOUNDARY: ' + forbiddenImport);
  expect(result.stderr).not.toContain('MODULE_NOT_FOUND');
  const relative = './' + edge;
  const relativeResult = runProbe(`Module._load(${JSON.stringify(relative)}, { filename: Path.resolve('./src/blueprint/engagement/persistence.ts') }, false);`, true);
  expect(relativeResult.status).toBe(1);
  expect(relativeResult.stderr).toContain('PORTABILITY_BOUNDARY: ' + relative);
  expect(relativeResult.stderr).not.toContain('MODULE_NOT_FOUND');
}, 90000);
it.each([
  ['network module', "require('node:https')"],
  ['credential package', "require('@azure/identity')"],
  ['integration source path', "require('./src/middleware/asyncHandler')"],
  ['fetch', "globalThis.fetch('https://example.invalid')"],
])('proves the %s trap rejects a forbidden edge', (_label, forbiddenImport) => {
  const result = runProbe(forbiddenImport + ';');
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('PORTABILITY_BOUNDARY');
}, 90000);
