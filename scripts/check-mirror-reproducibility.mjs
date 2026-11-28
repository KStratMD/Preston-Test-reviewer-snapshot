#!/usr/bin/env node
/**
 * Reviewer-mirror reproducibility gate (defensible-A item 2).
 *
 * The public reviewer mirror ships a curated subset of the repo
 * (scripts/reviewer-mirror.allowlist.json). A unit test that ships in the
 * mirror but reads a repo file that DOESN'T ship is the single most
 * embarrassing failure for a hostile reviewer to hit — e.g. the AI-accuracy
 * benchmark data-leakage guard failing in the public snapshot because its
 * fixture was left behind. This gate exists so that class of break fails CI
 * here instead of in a reviewer's terminal.
 *
 * It works against the mirror file set computed from the allowlist via the
 * shared selectFiles() in build-reviewer-mirror.mjs (so the two never drift):
 *
 *   1. DIRECT DEP (default mode) — every mirror-shipped jest test is scanned
 *      for repo-relative string-literal file paths (resolved BOTH repo-root-
 *      and test-dir-relative). Any such path that resolves to a real repo file
 *      but is EXCLUDED from the mirror is a hard failure: that test cannot pass
 *      in the snapshot. High precision, runs at PR time before mirror CI does.
 *      This catches the resolvable-literal class (e.g. the data-leakage guard).
 *
 *   2. EXECUTION SET (`--list` mode) — prints every mirror-shipped test that
 *      reads repo files via a path the static scan can't fully resolve to a
 *      shipping file: a dynamic read (REPO_ROOT / process.cwd() / __dirname)
 *      OR an external-directory / parent-escaping literal. reviewer-mirror.yml
 *      runs exactly this set INSIDE the staged snapshot, so split-literal paths
 *      (`join(REPO_ROOT,'tests','spec','x.json')`), files named inside a JSON
 *      manifest, and MIXED readers (a resolvable literal AND a dynamic read of
 *      an excluded file) are all caught by execution — the ground-truth check
 *      no static path-extractor can provide. There is deliberately NO static
 *      "coverage" heuristic: anything that reads files dynamically is simply
 *      run in the snapshot.
 *
 *   3. INSTALL LIFECYCLE (default mode) — every repo file that a package.json
 *      install lifecycle hook (preinstall/install/postinstall/prepublish/
 *      [pre|post]prepare, following nested `npm run`) names must ship, or
 *      `npm ci` itself fails in the public snapshot before any test runs.
 *
 * The manifest (scripts/reviewer-mirror.test-manifest.json) holds the audit
 * recipes the workflow re-runs inside the snapshot and any additionalProbes
 * (tests to force into the execution set even if the detector misses them).
 *
 * Exit codes: 0 pass, 1 violation, 2 sanity failure (run from repo root).
 */
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const LIST_MODE = argv.includes('--list');

// `--root <dir>` overrides the repo root (used by the regression test to run
// synthetic fixture layouts in isolation); defaults to cwd for normal CI use.
function parseRoot(args) {
  const i = args.indexOf('--root');
  if (i !== -1 && args[i + 1]) return path.resolve(args[i + 1]);
  return process.cwd();
}
const REPO_ROOT = parseRoot(argv);
const MANIFEST_PATH = path.join(REPO_ROOT, 'scripts/reviewer-mirror.test-manifest.json');
const ALLOWLIST_PATH = 'scripts/reviewer-mirror.allowlist.json';

function fail(msg) {
  console.error(`[check-mirror-reproducibility] ${msg}`);
  process.exit(2);
}

const builder = await import(
  pathToFileURL(path.join(SCRIPT_DIR, 'build-reviewer-mirror.mjs')).href
);
const { readAllowlist, selectFiles } = builder;
if (typeof selectFiles !== 'function' || typeof readAllowlist !== 'function') {
  fail('build-reviewer-mirror.mjs did not export selectFiles/readAllowlist');
}

if (!existsSync(MANIFEST_PATH)) {
  fail(`manifest not found: ${MANIFEST_PATH}`);
}
const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
const additionalProbes = Array.isArray(manifest.additionalProbes) ? manifest.additionalProbes : [];

// Mirror file set, computed exactly as the builder would stage it.
const allowlist = readAllowlist(REPO_ROOT, ALLOWLIST_PATH);
const mirrorFiles = new Set(selectFiles(REPO_ROOT, allowlist));

const TEST_FILE_RE = /\.test\.(?:ts|tsx|js|cjs|mjs)$/;
const mirrorTests = [...mirrorFiles].filter((f) => f.startsWith('tests/') && TEST_FILE_RE.test(f));

const PATH_LITERAL_RE = /['"`]([^'"`\n]+\.[A-Za-z0-9]{1,6})['"`]/g;
function toRepoRel(absPath) {
  const rel = path.relative(REPO_ROOT, absPath).split(path.sep).join('/');
  return rel.startsWith('..') ? null : rel; // outside the repo
}
// Concrete repo files a test names by string literal, resolved BOTH repo-root-
// relative (e.g. 'scripts/golden/x.yaml') AND test-dir-relative (the
// '../../../src/routes/x.ts' __dirname forms). Returns repo-root-relative paths.
function extractRepoFileLiterals(src, testPath) {
  const out = new Set();
  const testDir = path.dirname(path.join(REPO_ROOT, testPath));
  let m;
  while ((m = PATH_LITERAL_RE.exec(src)) !== null) {
    const raw = m[1];
    if (raw.includes('://') || raw.startsWith('@') || raw.includes('*') || raw.startsWith('/')) continue;
    const candidates = [];
    if (raw.includes('/')) candidates.push(path.join(REPO_ROOT, raw));
    candidates.push(path.resolve(testDir, raw));
    for (const abs of candidates) {
      if (!existsSync(abs)) continue;
      const rel = toRepoRel(abs);
      if (rel) {
        out.add(rel);
        break;
      }
    }
  }
  return out;
}

// Reproduction-sensitive = reads repo files via a path the DIRECT DEP scan
// can't be trusted to fully resolve: a dynamic read (REPO_ROOT/cwd/__dirname)
// or an external-directory / parent-escaping literal. These are RUN in the
// staged snapshot (--list), not statically resolved — so mixed/split-literal/
// JSON-driven readers are all covered by execution.
const READS_FILE_RE = /readFileSync|fs\.readFile|readFile\s*\(|createReadStream/;
const DYNAMIC_SIGNAL_RE = /REPO_ROOT|process\.cwd\(\)|__dirname/;
const EXTERNAL_LITERAL_RE =
  /['"`](?:\.\.\/)+|['"`](?:scripts|docs|public|config|platform|openapi)\//;
function isReproSensitive(src) {
  if (!READS_FILE_RE.test(src)) return false;
  return DYNAMIC_SIGNAL_RE.test(src) || EXTERNAL_LITERAL_RE.test(src);
}

// --- --list mode: emit the execution set for reviewer-mirror.yml ---
if (LIST_MODE) {
  const set = new Set();
  for (const testPath of mirrorTests) {
    if (isReproSensitive(readFileSync(path.join(REPO_ROOT, testPath), 'utf8'))) set.add(testPath);
  }
  for (const probe of additionalProbes) {
    if (mirrorFiles.has(probe)) set.add(probe);
  }
  for (const p of [...set].sort()) console.log(p);
  process.exit(0);
}

// --- default mode: DIRECT DEP + manifest integrity ---
const directDepViolations = [];
let reproCount = 0;
for (const testPath of mirrorTests) {
  const src = readFileSync(path.join(REPO_ROOT, testPath), 'utf8');
  if (isReproSensitive(src)) reproCount += 1;
  for (const dep of extractRepoFileLiterals(src, testPath)) {
    if (dep === testPath) continue;
    if (!mirrorFiles.has(dep)) directDepViolations.push({ testPath, dep });
  }
}

// --- INSTALL LIFECYCLE: every repo file an npm install lifecycle script runs
// must ship. `npm ci` in the public snapshot runs these hooks before any test;
// a hook naming an excluded file (e.g. `prepare` -> scripts/configure-husky-
// hooks.mjs, left out of the November 2026 snapshot) breaks install for every
// reviewer and every snapshot CI job. Nested `npm run <name>` calls inside a
// hook and their implicit pre/post scripts are followed. Only checked when
// package.json itself ships.
const INSTALL_LIFECYCLE_HOOKS = [
  'preinstall',
  'install',
  'postinstall',
  'prepublish',
  'preprepare',
  'prepare',
  'postprepare',
];
const LIFECYCLE_FILE_TOKEN_RE = /^(?:\.\/)?[A-Za-z0-9_@.\-/]+\.(?:mjs|cjs|js|ts|sh|json)$/;
function lifecycleFileDeps(pkgScripts) {
  const deps = new Map(); // repo-rel file -> hook that runs it
  const visited = new Set();
  const walk = (name, hook) => {
    if (visited.has(name) || typeof pkgScripts[name] !== 'string') return;
    visited.add(name);
    const tokens = pkgScripts[name].split(/[\s;&|()<>"'`]+/).filter(Boolean);
    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i];
      if (tok === 'run' && tokens[i - 1] === 'npm' && tokens[i + 1]) {
        const nested = tokens[i + 1];
        if (typeof pkgScripts[nested] === 'string') {
          walk(`pre${nested}`, hook);
          walk(nested, hook);
          walk(`post${nested}`, hook);
        }
      }
      if (!LIFECYCLE_FILE_TOKEN_RE.test(tok) || tok.startsWith('/')) continue;
      const rel = toRepoRel(path.join(REPO_ROOT, tok));
      if (rel && existsSync(path.join(REPO_ROOT, rel)) && !deps.has(rel)) deps.set(rel, hook);
    }
  };
  for (const hook of INSTALL_LIFECYCLE_HOOKS) walk(hook, hook);
  return deps;
}
const lifecycleViolations = [];
const PACKAGE_JSON_PATH = path.join(REPO_ROOT, 'package.json');
if (mirrorFiles.has('package.json') && existsSync(PACKAGE_JSON_PATH)) {
  const pkg = JSON.parse(readFileSync(PACKAGE_JSON_PATH, 'utf8'));
  const deps = lifecycleFileDeps(pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {});
  for (const [dep, hook] of deps) {
    if (!mirrorFiles.has(dep)) lifecycleViolations.push({ hook, dep });
  }
}

const manifestIntegrity = [];
for (const probe of additionalProbes) {
  if (!mirrorFiles.has(probe)) {
    manifestIntegrity.push(`additionalProbe not in mirror (excluded or missing): ${probe}`);
  } else if (!TEST_FILE_RE.test(probe)) {
    manifestIntegrity.push(`additionalProbe is not a jest test file: ${probe}`);
  }
}

if (directDepViolations.length || lifecycleViolations.length || manifestIntegrity.length) {
  console.error('[check-mirror-reproducibility] FAIL');
  for (const v of lifecycleViolations) {
    console.error(
      `  - INSTALL LIFECYCLE: package.json "${v.hook}" runs '${v.dep}', which is excluded from the reviewer mirror,\n` +
        `      so \`npm ci\` fails in the public snapshot. Fix: add '${v.dep}' to scripts/reviewer-mirror.allowlist.json include.`,
    );
  }
  for (const v of directDepViolations) {
    console.error(
      `  - DIRECT DEP: ${v.testPath} reads '${v.dep}', which is excluded from the reviewer mirror.\n` +
        `      Fix: add '${v.dep}' (or its glob) to scripts/reviewer-mirror.allowlist.json include.`,
    );
  }
  for (const m of manifestIntegrity) {
    console.error(`  - MANIFEST: ${m}`);
  }
  process.exit(1);
}

console.log(
  `[check-mirror-reproducibility] OK — ${mirrorTests.length} mirror-shipped tests scanned; ` +
    `0 unallowed resolvable deps; install lifecycle files ship; ${reproCount} reproduction-sensitive test(s) run inside the staged ` +
    `snapshot via reviewer-mirror.yml (\`--list\`).`,
);
process.exit(0);
