#!/usr/bin/env node
/**
 * Standalone Blueprint Discovery calibration harness CLI (PR 2A).
 *
 * Strictly separate from the Workbench runtime host (which continues to discard
 * raw `body.model` per docs/superpowers/specs/2026-11-29-blueprint-ai-integration-design.md).
 *
 * Subcommands:
 *   collect  — Fail-closed offline calibration collector requiring explicit named
 *              corpus authorization, explicit request & spend budgets, diagnostics-
 *              safe launch posture, SecretRegistry/scanSink confinement, and
 *              explicit acknowledgement of docs/blueprint/calibration-offline-amendment.md.
 *              Records exact serving model identifiers + classification outcomes
 *              only in the standalone calibration dataset file (never in Workbench
 *              engagement files or activity logs).
 *   score    — Strictly network-free offline scorer (local filesystem only; UNC
 *              raw & resolved paths rejected) producing a CalibrationReport and
 *              MeasuredCalibrationRecord bound atomically to (datasetDigest,
 *              protocolDigest, reportDigest, endpoint, expectedServingModel,
 *              task, rubricVersion, rubricDigest).
 *
 * Exit codes:
 *   0  — Success (`collect` succeeded, or `score` verdict === 'pass')
 *   1  — `score` completed cleanly with verdict === 'fail' (gate failure)
 *   2  — Usage, authorization, budget, security, schema, I/O, or validation refusal
 */
import { randomBytes } from 'node:crypto';
import {
  accessSync,
  closeSync,
  constants as fsConstants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
const DEFAULT_PROTOCOL_PATH = path.join(REPO_ROOT, 'tests', 'fixtures', 'blueprint-benchmark', 'protocol.json');
const AMENDMENT_DOC_PATH = 'docs/blueprint/calibration-offline-amendment.md';

const MAX_CLI_JSON_BYTES = 16 * 1024 * 1024;
const MAX_API_KEY_FILE_BYTES = 8 * 1024;
const READ_CHUNK_BYTES = 64 * 1024;
const MICRO_DOLLARS_PER_USD = 1_000_000n;
const MAX_SPEND_MICRO_USD = 10_000n * MICRO_DOLLARS_PER_USD;
const MAX_COST_PER_REQ_MICRO_USD = 100n * MICRO_DOLLARS_PER_USD;

const require = createRequire(import.meta.url);
let tsNodeRegistered = false;
let cachedSrcBlueprintMtimeMs;

function latestBlueprintSourceMtimeMs() {
  if (cachedSrcBlueprintMtimeMs !== undefined) return cachedSrcBlueprintMtimeMs;
  const srcRoot = path.join(REPO_ROOT, 'src', 'blueprint');
  if (!existsSync(srcRoot)) {
    cachedSrcBlueprintMtimeMs = null;
    return null;
  }
  let maxMtime = 0;
  const stack = [srcRoot];
  while (stack.length > 0) {
    const dir = stack.pop();
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile() && /\.(ts|js|json)$/i.test(entry.name)) {
        const mtime = statSync(full).mtimeMs;
        if (mtime > maxMtime) maxMtime = mtime;
      }
    }
  }
  cachedSrcBlueprintMtimeMs = maxMtime;
  return maxMtime;
}

function loadBlueprintModule(relPathNoExt) {
  const distPath = path.join(REPO_ROOT, 'dist', `${relPathNoExt}.js`);
  const srcPath = path.join(REPO_ROOT, 'src', `${relPathNoExt}.ts`);
  const latestSrcMtime = latestBlueprintSourceMtimeMs();
  if (
    existsSync(distPath)
    && (!existsSync(srcPath) || latestSrcMtime === null || statSync(distPath).mtimeMs >= latestSrcMtime)
  ) {
    return require(distPath);
  }
  if (!tsNodeRegistered) {
    require('ts-node').register({
      transpileOnly: true,
      project: path.join(REPO_ROOT, 'tsconfig.dev.json'),
    });
    tsNodeRegistered = true;
  }
  return require(srcPath);
}

function failUsage(code, message) {
  console.error(JSON.stringify({ ok: false, error: code, message }));
  process.exit(2);
}

function isUncPath(value) {
  return /^[\\/]{2}/.test(value) || /^[\\/][?.][\\/]UNC[\\/]/i.test(value);
}

function resolveCanonicalPath(rawPath) {
  // Use realpathSync.native (OS realpath(3)/uv_fs_realpath) instead of realpathSync
  // (which lexically calls path.resolve first), so symlinkdir/.. matches OS lstatSync/openSync.
  if (existsSync(rawPath)) {
    try {
      return realpathSync.native(rawPath);
    } catch {
      return path.resolve(rawPath);
    }
  }
  const trailing = [];
  let cursor = rawPath;
  while (!existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    trailing.unshift(path.basename(cursor));
    cursor = parent;
  }
  if (trailing.includes('..')) {
    failUsage('invalid_path', 'Path cannot traverse ".." through a nonexistent directory.');
  }
  let realBase;
  if (existsSync(cursor)) {
    try {
      realBase = realpathSync.native(cursor);
    } catch {
      realBase = path.resolve(cursor);
    }
  } else {
    realBase = path.resolve(cursor);
  }
  return trailing.length > 0 ? path.join(realBase, ...trailing) : realBase;
}

function normalizedPathKey(canonicalPath) {
  return process.platform === 'win32' ? canonicalPath.toLowerCase() : canonicalPath;
}

function assertLocalFilesystemPath(rawPath, flagName) {
  if (typeof rawPath !== 'string' || rawPath.trim().length === 0) {
    failUsage('invalid_path', `${flagName} must be a non-empty local filesystem path.`);
  }
  if (/[\x00-\x1f\x7f]/.test(rawPath)) {
    failUsage('invalid_path', `${flagName} contains forbidden control characters.`);
  }
  if (isUncPath(rawPath)) {
    failUsage(
      'forbidden_unc_path',
      `${flagName} refuses UNC / network filesystem paths. Only local filesystem paths are permitted.`,
    );
  }
  const canonical = resolveCanonicalPath(rawPath);
  if (isUncPath(canonical)) {
    failUsage(
      'forbidden_unc_path',
      `${flagName} resolves to a UNC / network filesystem path. Only local filesystem paths are permitted.`,
    );
  }
  return canonical;
}

function assertNotWorkbenchArtifactPath(filePath, flagName) {
  const canonical = assertLocalFilesystemPath(filePath, flagName).replace(/\\/g, '/').toLowerCase();
  const base = path.basename(canonical);
  if (
    base.includes('.squire-engagement')
    || base === 'blueprint-session-activity.json'
    || base === 'blueprint-launch-activity.json'
    || base.includes('session-activity')
    || base.includes('launch-activity')
    || base.includes('activity-log')
    || base.includes('activity_log')
    || base.includes('ai-activity')
    || base.includes('ai_activity')
    || canonical.includes('/workbench/')
  ) {
    failUsage(
      'forbidden_workbench_output_path',
      `${flagName} refuses Workbench engagement or activity log paths. Calibration artifacts must stay strictly outside Workbench files.`,
    );
  }
}

function fileIdentityKeys(filePath, canonicalPath) {
  const keys = new Set();
  for (const candidate of [filePath, canonicalPath]) {
    for (const statFn of [lstatSync, statSync]) {
      try {
        const st = statFn(candidate, { bigint: true });
        if (st.ino !== 0n) {
          keys.add(`${st.dev.toString()}:${st.ino.toString()}`);
        }
      } catch {
        // Non-existent output target has no inode yet.
      }
    }
  }
  return [...keys];
}

function assertNoPathCollisions(entries) {
  const seenPaths = new Map();
  const seenInodes = new Map();
  for (const { flag, filePath, isOutput } of entries) {
    if (!filePath) continue;
    const canonical = resolveCanonicalPath(filePath);
    const pathKey = normalizedPathKey(canonical);
    const prevPath = seenPaths.get(pathKey);
    if (prevPath && (isOutput || prevPath.isOutput)) {
      failUsage(
        'output_path_collision',
        `Path collision between ${prevPath.flag} and ${flag}. Output paths must be distinct from all input and other output paths.`,
      );
    }
    seenPaths.set(pathKey, { flag, isOutput });

    for (const inodeKey of fileIdentityKeys(filePath, canonical)) {
      const prevInode = seenInodes.get(inodeKey);
      if (prevInode && prevInode.flag !== flag && (isOutput || prevInode.isOutput)) {
        failUsage(
          'output_path_collision',
          `Hardlink/file-identity collision between ${prevInode.flag} and ${flag}. Output paths must be distinct from all input and other output paths.`,
        );
      }
      if (!prevInode) {
        seenInodes.set(inodeKey, { flag, isOutput });
      }
    }
  }
}

function assertOutputTargetRegularOrAbsent(resolvedPath, flagName) {
  let lstat;
  try {
    lstat = lstatSync(resolvedPath);
  } catch (error) {
    if (error && error.code === 'ENOENT') return;
    failUsage('output_not_writable', `${flagName} cannot be inspected: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (lstat.isSymbolicLink() || !lstat.isFile()) {
    failUsage(
      'output_not_writable',
      `${flagName} refuses symlink, directory, or special-file output target.`,
    );
  }
}

function resolveOutputTarget(filePath, flagName) {
  assertNotWorkbenchArtifactPath(filePath, flagName);
  const base = path.basename(filePath);
  if (/[\\/]$/.test(filePath) || base === '' || base === '.' || base === '..') {
    failUsage('output_not_writable', `${flagName} must name a regular output file.`);
  }
  const dir = path.dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const dirReal = realpathSync.native(dir);
  if (isUncPath(dirReal)) {
    failUsage('forbidden_unc_path', `${flagName} parent directory resolves to a UNC / network path.`);
  }
  const targetPath = path.join(dirReal, base);
  assertNotWorkbenchArtifactPath(targetPath, flagName);
  return { dirReal, targetPath };
}

function ensureWritableOutputPath(filePath, flagName) {
  try {
    const { dirReal, targetPath } = resolveOutputTarget(filePath, flagName);
    accessSync(dirReal, fsConstants.W_OK);
    assertOutputTargetRegularOrAbsent(targetPath, flagName);
    if (existsSync(targetPath)) {
      accessSync(targetPath, fsConstants.W_OK);
    }
  } catch (error) {
    failUsage(
      'output_not_writable',
      `${flagName} is not writable: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function parseArgs(argv, allowedValueFlags, allowedBoolFlags) {
  const values = new Map();
  const bools = new Set();
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) {
      failUsage('unexpected_argument', `Unexpected positional argument: ${token}`);
    }
    if (token === '--api-key' || token.startsWith('--api-key=')) {
      failUsage(
        'forbidden_cli_secret',
        'Passing API keys via --api-key is forbidden (leaks in process lists). Use --api-key-file <path> for hosted endpoints.',
      );
    }
    if (allowedBoolFlags.has(token)) {
      bools.add(token);
      continue;
    }
    if (allowedValueFlags.has(token)) {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        failUsage('missing_flag_value', `Flag ${token} requires a value.`);
      }
      if (values.has(token)) {
        failUsage('duplicate_flag', `Flag ${token} may only be specified once.`);
      }
      values.set(token, next);
      i += 1;
      continue;
    }
    failUsage('unknown_flag', `Unknown flag: ${token}`);
  }
  return { values, bools };
}

/**
 * Reject raw UNC/control paths, lstatSync(filePath) to refuse direct symlinks &
 * special files/FIFOs, verify realpathSync(filePath) is non-UNC, open the exact
 * same filePath with O_NONBLOCK|O_NOFOLLOW when available, verify fstatSync(fd)
 * matches (dev, ino) & regular file, and read bounded chunks without TOCTOU.
 */
function readBoundedFile(filePath, label, flagName, maxBytes) {
  if (typeof filePath !== 'string' || filePath.trim().length === 0 || /[\x00-\x1f\x7f]/.test(filePath)) {
    failUsage('invalid_path', `${flagName} must be a non-empty local filesystem path without control characters.`);
  }
  if (isUncPath(filePath)) {
    failUsage('forbidden_unc_path', `${flagName} refuses UNC / network filesystem paths.`);
  }
  let preStat;
  try {
    preStat = lstatSync(filePath, { bigint: true });
  } catch {
    failUsage('file_read_error', `Unable to stat ${label} file.`);
  }
  if (preStat.isSymbolicLink() || !preStat.isFile()) {
    failUsage('file_read_error', `${label} path must be a regular local file (symlinks and special files are refused).`);
  }
  let realTarget;
  try {
    realTarget = realpathSync.native(filePath);
  } catch {
    failUsage('file_read_error', `Unable to resolve ${label} file.`);
  }
  if (isUncPath(realTarget)) {
    failUsage('forbidden_unc_path', `${flagName} resolves to a UNC / network filesystem path.`);
  }
  const openFlags = fsConstants.O_RDONLY
    | (typeof fsConstants.O_NONBLOCK === 'number' ? fsConstants.O_NONBLOCK : 0)
    | (typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0);
  let fd;
  try {
    fd = openSync(filePath, openFlags);
  } catch {
    failUsage('file_read_error', `Unable to open ${label} file.`);
  }
  try {
    const stats = fstatSync(fd, { bigint: true });
    if (!stats.isFile() || stats.dev !== preStat.dev || stats.ino !== preStat.ino) {
      failUsage('file_read_error', `${label} path changed or is not a regular file.`);
    }
    if (stats.size > BigInt(maxBytes)) {
      failUsage('file_too_large', `${label} file (${stats.size.toString()} bytes) exceeds maximum allowed size (${maxBytes} bytes).`);
    }
    const chunks = [];
    let total = 0;
    const scratch = Buffer.allocUnsafe(Math.min(READ_CHUNK_BYTES, maxBytes + 1));
    while (true) {
      const toRead = Math.min(scratch.length, maxBytes + 1 - total);
      const bytesRead = readSync(fd, scratch, 0, toRead, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > maxBytes) {
        failUsage('file_too_large', `${label} file grew beyond maximum allowed size (${maxBytes} bytes).`);
      }
      chunks.push(Buffer.from(scratch.subarray(0, bytesRead)));
    }
    return Buffer.concat(chunks, total);
  } catch {
    failUsage('file_read_error', `Unable to read ${label} file.`);
  } finally {
    try {
      closeSync(fd);
    } catch {
      // Ignore close error after read failure.
    }
  }
}

function readJsonFile(filePath, label, flagName) {
  const rawBytes = readBoundedFile(filePath, label, flagName, MAX_CLI_JSON_BYTES);
  let parsed;
  try {
    parsed = JSON.parse(rawBytes.toString('utf8'));
  } catch {
    // Fixed static message: never forward JSON.parse error text (which may quote secrets from file content).
    failUsage('invalid_json', `Invalid JSON in ${label} file.`);
  }
  return { rawBytes, parsed };
}

/** Write canonical output via exclusive temp file + atomic rename, refusing symlinks/special files. */
function writeCanonicalFile(filePath, content, flagName) {
  let tmpPath = null;
  let fd = null;
  try {
    const { dirReal, targetPath } = resolveOutputTarget(filePath, flagName);
    assertOutputTargetRegularOrAbsent(targetPath, flagName);
    tmpPath = path.join(dirReal, `.bp-calibrate-${process.pid}-${randomBytes(8).toString('hex')}.tmp`);
    const flags = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL;
    fd = openSync(tmpPath, flags, 0o600);
    writeFileSync(fd, `${content}\n`, 'utf8');
    closeSync(fd);
    fd = null;
    assertOutputTargetRegularOrAbsent(targetPath, flagName);
    renameSync(tmpPath, targetPath);
    tmpPath = null;
  } catch (error) {
    if (fd !== null) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
    if (tmpPath !== null) {
      try { unlinkSync(tmpPath); } catch { /* ignore */ }
    }
    failUsage(
      'file_write_error',
      `Unable to write ${flagName}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function runScore(argv) {
  // Bootstrap seed and replicates are fixed to canonical defaults in CLI `score`
  // so verdicts cannot be gamed under identical (datasetDigest, protocolDigest).
  const { values } = parseArgs(
    argv,
    new Set(['--dataset', '--protocol', '--out-report', '--out-record']),
    new Set([]),
  );

  const datasetPath = values.get('--dataset');
  if (!datasetPath) {
    failUsage('missing_required_flag', 'score requires --dataset <path>.');
  }
  const protocolPath = values.get('--protocol') ?? DEFAULT_PROTOCOL_PATH;
  const outReportPath = values.get('--out-report');
  const outRecordPath = values.get('--out-record');

  assertNotWorkbenchArtifactPath(datasetPath, '--dataset');
  assertLocalFilesystemPath(protocolPath, '--protocol');
  if (outReportPath) assertNotWorkbenchArtifactPath(outReportPath, '--out-report');
  if (outRecordPath) assertNotWorkbenchArtifactPath(outRecordPath, '--out-record');

  assertNoPathCollisions([
    { flag: '--dataset', filePath: datasetPath, isOutput: false },
    { flag: '--protocol', filePath: protocolPath, isOutput: false },
    { flag: '--out-report', filePath: outReportPath, isOutput: true },
    { flag: '--out-record', filePath: outRecordPath, isOutput: true },
  ]);

  if (outReportPath) ensureWritableOutputPath(outReportPath, '--out-report');
  if (outRecordPath) ensureWritableOutputPath(outRecordPath, '--out-record');

  const protocolBytes = readBoundedFile(protocolPath, 'protocol', '--protocol', MAX_CLI_JSON_BYTES);
  const { parsed: rawDataset } = readJsonFile(datasetPath, 'dataset', '--dataset');

  const calibration = loadBlueprintModule('blueprint/discovery/calibration');
  const canonical = loadBlueprintModule('blueprint/discovery/canonical');

  let result;
  try {
    result = calibration.scoreCalibrationDataset(rawDataset, { protocolBytes });
  } catch (error) {
    if (error && error.name === 'CalibrationValidationError') {
      failUsage(error.code, error.message);
    }
    failUsage('scoring_error', error instanceof Error ? error.message : String(error));
  }

  if (outReportPath) {
    writeCanonicalFile(outReportPath, canonical.canonicalJson(result.report), '--out-report');
  }
  if (outRecordPath) {
    writeCanonicalFile(outRecordPath, canonical.canonicalJson(result.record), '--out-record');
  }

  const output = {
    subcommand: 'score',
    verdict: result.record.verdict,
    gateFailures: result.record.gateFailures,
    datasetDigest: result.record.datasetDigest,
    protocolDigest: result.record.protocolDigest,
    reportDigest: result.reportDigest,
    endpoint: result.record.endpoint,
    expectedServingModel: result.record.expectedServingModel,
    task: result.record.task,
    rubricVersion: result.record.rubricVersion,
    rubricDigest: result.record.rubricDigest,
    summary: result.record.summary,
    record: result.record,
  };
  console.log(JSON.stringify(output, null, 2));
  process.exit(result.record.verdict === 'pass' ? 0 : 1);
}

function parsePositiveInt(raw, flagName, max) {
  if (raw === undefined) failUsage('missing_required_flag', `collect requires ${flagName}.`);
  if (!/^\d+$/.test(raw)) failUsage('invalid_flag_value', `${flagName} must be a positive integer.`);
  const num = Number(raw);
  if (!Number.isSafeInteger(num) || num < 1 || num > max) {
    failUsage('invalid_flag_value', `${flagName} must be an integer in [1, ${max}].`);
  }
  return num;
}

/** Parse a non-negative USD decimal string (up to 6 decimal places) into exact BigInt micro-dollars. */
function parseMicroUsd(raw, flagName, maxMicroUsd, requirePositive) {
  if (raw === undefined) failUsage('missing_required_flag', `collect requires ${flagName}.`);
  const match = /^(0|[1-9]\d*)(?:\.(\d{1,6}))?$/.exec(raw);
  if (!match) {
    failUsage('invalid_flag_value', `${flagName} must be a non-negative decimal with at most 6 decimal places.`);
  }
  const whole = BigInt(match[1]);
  const frac = BigInt((match[2] ?? '').padEnd(6, '0'));
  const micro = whole * MICRO_DOLLARS_PER_USD + frac;
  if (micro > maxMicroUsd) {
    failUsage('invalid_flag_value', `${flagName} exceeds allowed maximum.`);
  }
  if (requirePositive && micro <= 0n) {
    failUsage('invalid_flag_value', `${flagName} must be strictly greater than 0 for hosted endpoints.`);
  }
  return micro;
}

function formatMicroUsd(micro) {
  const whole = micro / MICRO_DOLLARS_PER_USD;
  const frac = (micro % MICRO_DOLLARS_PER_USD).toString().padStart(6, '0');
  return `${whole}.${frac}`;
}

function readApiKeyFile(filePath) {
  const bytes = readBoundedFile(filePath, 'API key', '--api-key-file', MAX_API_KEY_FILE_BYTES);
  const raw = bytes.toString('utf8').trim();
  if (raw.length < 12 || raw.length > 512 || !/^[\x21-\x7e]+$/.test(raw)) {
    failUsage('invalid_api_key', 'API key must be 12..512 printable ASCII non-whitespace characters.');
  }
  return raw;
}

function validateScreenInputShape(rawInput, expectedPairId, contracts, screening, canonical) {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
    return { ok: false, message: 'screenInput must be a plain object' };
  }
  const keys = Object.keys(rawInput).sort();
  const expectedKeys = ['claim', 'context', 'excerpt', 'gaps', 'gapsOmitted', 'pairId', 'rubric'];
  if (keys.length !== expectedKeys.length || keys.some((k, i) => k !== expectedKeys[i])) {
    return { ok: false, message: 'screenInput keys must match exact ScreenInput shape' };
  }
  if (rawInput.pairId !== expectedPairId) {
    return { ok: false, message: 'screenInput.pairId must match pairId' };
  }
  if (typeof rawInput.claim !== 'string' || rawInput.claim.length < 1 || rawInput.claim.length > 2000) {
    return { ok: false, message: 'screenInput.claim must be a non-empty string up to 2000 chars' };
  }
  const excerpt = rawInput.excerpt;
  if (!excerpt || typeof excerpt !== 'object' || Array.isArray(excerpt)) {
    return { ok: false, message: 'screenInput.excerpt must be an object' };
  }
  const excerptKeys = Object.keys(excerpt).sort();
  if (excerptKeys.join(',') !== 'anchor,passageId,sourceId,text') {
    return { ok: false, message: 'screenInput.excerpt has invalid keys' };
  }
  if (typeof excerpt.sourceId !== 'string' || !/^s(0[1-9]|1[0-2])$/.test(excerpt.sourceId)) {
    return { ok: false, message: 'screenInput.excerpt.sourceId is invalid' };
  }
  if (typeof excerpt.passageId !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(excerpt.passageId)) {
    return { ok: false, message: 'screenInput.excerpt.passageId is invalid' };
  }
  if (typeof excerpt.text !== 'string' || excerpt.text.length < 1 || excerpt.text.length > 8000) {
    return { ok: false, message: 'screenInput.excerpt.text is invalid' };
  }
  const parsedAnchor = contracts.AnchorSchema.safeParse(excerpt.anchor);
  if (!parsedAnchor.success) {
    return { ok: false, message: 'screenInput.excerpt.anchor is invalid' };
  }
  if (
    (parsedAnchor.data.kind === 'text' || parsedAnchor.data.kind === 'xml')
    && parsedAnchor.data.end - parsedAnchor.data.start !== excerpt.text.length
  ) {
    return { ok: false, message: 'screenInput.excerpt anchor span must equal excerpt.text.length' };
  }

  if (!Array.isArray(rawInput.context) || rawInput.context.length > 8) {
    return { ok: false, message: 'screenInput.context must be an array of at most 8 passages' };
  }
  const contextIds = new Set();
  for (const ctxItem of rawInput.context) {
    if (!ctxItem || typeof ctxItem !== 'object' || Array.isArray(ctxItem)) {
      return { ok: false, message: 'screenInput.context entry must be an object' };
    }
    if (Object.keys(ctxItem).sort().join(',') !== 'passageId,text') {
      return { ok: false, message: 'screenInput.context entry has invalid keys' };
    }
    if (typeof ctxItem.passageId !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(ctxItem.passageId)) {
      return { ok: false, message: 'screenInput.context.passageId is invalid' };
    }
    if (ctxItem.passageId === excerpt.passageId || contextIds.has(ctxItem.passageId)) {
      return { ok: false, message: 'screenInput.context passageIds must be unique and exclude excerpt.passageId' };
    }
    contextIds.add(ctxItem.passageId);
    if (typeof ctxItem.text !== 'string' || ctxItem.text.length < 1 || ctxItem.text.length > 8000) {
      return { ok: false, message: 'screenInput.context.text is invalid' };
    }
  }
  if (!Array.isArray(rawInput.gaps) || rawInput.gaps.length > screening.MAX_SCREEN_GAPS) {
    return { ok: false, message: `screenInput.gaps must have at most ${screening.MAX_SCREEN_GAPS} entries` };
  }
  for (const gap of rawInput.gaps) {
    if (!gap || typeof gap !== 'object' || Array.isArray(gap)) {
      return { ok: false, message: 'screenInput.gaps entry must be an object' };
    }
    if (Object.keys(gap).sort().join(',') !== 'anchor,code,note') {
      return { ok: false, message: 'screenInput.gaps entry has invalid keys' };
    }
    if (typeof gap.code !== 'string' || !Object.hasOwn(screening.GAP_NOTES, gap.code)) {
      return { ok: false, message: 'screenInput.gaps.code is invalid' };
    }
    if (gap.note !== screening.GAP_NOTES[gap.code]) {
      return { ok: false, message: 'screenInput.gaps.note must match fixed GAP_NOTES' };
    }
    if (!contracts.AnchorSchema.safeParse(gap.anchor).success) {
      return { ok: false, message: 'screenInput.gaps.anchor is invalid' };
    }
  }
  if (typeof rawInput.gapsOmitted !== 'number' || !Number.isSafeInteger(rawInput.gapsOmitted) || rawInput.gapsOmitted < 0) {
    return { ok: false, message: 'screenInput.gapsOmitted must be a non-negative integer' };
  }
  let rubricDigest;
  try {
    rubricDigest = canonical.contentDigest(rawInput.rubric);
  } catch {
    return { ok: false, message: 'screenInput.rubric is not canonical JSON' };
  }
  if (rubricDigest !== screening.SCREEN_RUBRIC_DIGEST) {
    return { ok: false, message: 'screenInput.rubric digest does not match SCREEN_RUBRIC_DIGEST' };
  }
  return { ok: true };
}

function validateCollectInput(
  rawInput,
  corpusAuth,
  destination,
  contract,
  calibration,
  canonical,
  screening,
  contracts,
  decisionClients,
) {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
    failUsage('invalid_collect_input', 'Collection input must be a JSON object.');
  }
  if (typeof rawInput.corpusName !== 'string' || rawInput.corpusName.length < 1 || rawInput.corpusName.length > 128 || /[\p{Cc}]/u.test(rawInput.corpusName)) {
    failUsage('invalid_collect_input', 'Collection input must declare a valid non-empty corpusName.');
  }
  if (rawInput.corpusName !== corpusAuth) {
    failUsage(
      'corpus_authorization_mismatch',
      '--corpus-authorization does not match input corpusName.',
    );
  }

  const adjParsed = calibration.CalibrationAdjudicationSchema.safeParse(rawInput.adjudication);
  if (!adjParsed.success) {
    const issue = adjParsed.error.issues[0];
    failUsage(
      'invalid_collect_input',
      `Invalid adjudication metadata (code=${issue?.code ?? 'invalid'}, path=${issue?.path?.join('.') || 'adjudication'}).`,
    );
  }
  const splitParsed = calibration.CalibrationSplitRuleSchema.safeParse(rawInput.splitRule);
  if (!splitParsed.success) {
    const issue = splitParsed.error.issues[0];
    failUsage(
      'invalid_collect_input',
      `Invalid splitRule metadata (code=${issue?.code ?? 'invalid'}, path=${issue?.path?.join('.') || 'splitRule'}).`,
    );
  }

  if (!Array.isArray(rawInput.devSplit) || rawInput.devSplit.length < 1 || rawInput.devSplit.length > calibration.MAX_ITEMS_PER_SPLIT) {
    failUsage('invalid_collect_input', 'Collection input requires a bounded non-empty devSplit.');
  }
  if (!Array.isArray(rawInput.holdoutRequests) || rawInput.holdoutRequests.length < 1 || rawInput.holdoutRequests.length > calibration.MAX_ITEMS_PER_SPLIT) {
    failUsage('invalid_collect_input', 'Collection input requires a bounded non-empty holdoutRequests array.');
  }

  const devPairs = new Set();
  const devFamilies = new Set();
  const validatedDev = rawInput.devSplit.map((item, idx) => {
    const parsed = calibration.CalibrationDevItemSchema.safeParse(item);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      failUsage('invalid_collect_input', `Invalid devSplit[${idx}] (code=${issue?.code ?? 'invalid'}, path=${issue?.path?.join('.') || 'item'}).`);
    }
    if (devPairs.has(parsed.data.pairId)) {
      failUsage('duplicate_pair_id', `Duplicate pairId in devSplit[${idx}].`);
    }
    devPairs.add(parsed.data.pairId);
    devFamilies.add(parsed.data.familyId);
    return parsed.data;
  });

  const holdoutPairs = new Set();
  const holdoutFamilies = new Set();
  const validatedItems = rawInput.holdoutRequests.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      failUsage('invalid_collect_input', `Invalid holdoutRequests[${idx}].`);
    }
    const base = calibration.CalibrationDevItemSchema.safeParse({
      pairId: item.pairId,
      familyId: item.familyId,
      goldLabel: item.goldLabel,
    });
    if (!base.success) {
      const issue = base.error.issues[0];
      failUsage('invalid_collect_input', `Invalid holdoutRequests[${idx}] metadata (code=${issue?.code ?? 'invalid'}, path=${issue?.path?.join('.') || 'item'}).`);
    }
    if (holdoutPairs.has(base.data.pairId) || devPairs.has(base.data.pairId)) {
      failUsage('duplicate_pair_id', `Duplicate pairId in holdoutRequests[${idx}].`);
    }
    holdoutPairs.add(base.data.pairId);
    holdoutFamilies.add(base.data.familyId);
    if (devFamilies.has(base.data.familyId)) {
      failUsage(
        'dev_holdout_family_leakage',
        `holdoutRequests[${idx}] leaks a devSplit familyId into holdout.`,
      );
    }

    if (item.status === 'missed' || item.status === 'abstained') {
      if (item.screenInput !== undefined && item.screenInput !== null) {
        failUsage('invalid_collect_input', `Non-dispatched holdoutRequests[${idx}] (${item.status}) must not include screenInput.`);
      }
      if (item.reason !== undefined && (typeof item.reason !== 'string' || item.reason.length < 1 || item.reason.length > 128)) {
        failUsage('invalid_collect_input', `holdoutRequests[${idx}].reason must be 1..128 characters.`);
      }
      return {
        kind: 'non_dispatched',
        ...base.data,
        status: item.status,
        reason: item.reason,
      };
    }

    if (item.status !== undefined && item.status !== 'dispatch') {
      failUsage('invalid_collect_input', `holdoutRequests[${idx}].status must be "dispatch", "missed", "abstained", or omitted.`);
    }
    if (typeof item.formulaCacheDependent !== 'boolean') {
      failUsage('invalid_collect_input', `holdoutRequests[${idx}].formulaCacheDependent must be an explicit boolean.`);
    }

    const shape = validateScreenInputShape(item.screenInput, base.data.pairId, contracts, screening, canonical);
    if (!shape.ok) {
      failUsage('invalid_collect_input', `Invalid holdoutRequests[${idx}].screenInput: ${shape.message}`);
    }

    if (!screening.withinL1ProjectionLimit(item.screenInput)) {
      return {
        kind: 'projection_limit',
        ...base.data,
      };
    }

    let wireBody;
    try {
      wireBody = decisionClients.serializeDecision(destination, item.screenInput, contract);
    } catch {
      failUsage('invalid_collect_input', `holdoutRequests[${idx}] failed preflight wire serialization.`);
    }

    const formulaCacheDependent = item.formulaCacheDependent
      || item.screenInput.gaps.some(gap => gap.code === 'formula_not_evaluated');

    return {
      kind: 'dispatch',
      ...base.data,
      formulaCacheDependent,
      wireBody,
    };
  });

  if (holdoutFamilies.size > calibration.MAX_HOLDOUT_FAMILIES) {
    failUsage('invalid_collect_input', `Holdout family count (${holdoutFamilies.size}) exceeds maximum (${calibration.MAX_HOLDOUT_FAMILIES}).`);
  }

  return {
    corpusName: rawInput.corpusName,
    adjudication: adjParsed.data,
    splitRule: splitParsed.data,
    devSplit: validatedDev,
    holdoutItems: validatedItems,
  };
}

function buildOutboundHeaders(targetUrl, bodyBytes, apiKey) {
  return {
    'content-type': 'application/json',
    'accept': 'application/json',
    'accept-encoding': 'identity',
    'host': targetUrl.host,
    'content-length': String(bodyBytes.length),
    'connection': 'close',
    ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
  };
}

function waitSocketEvent(socket, event, remainingMs) {
  return new Promise((resolve, reject) => {
    if (remainingMs <= 0) {
      reject(new Error('timeout'));
      return;
    }
    let settled = false;
    const finish = err => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.off(event, onSuccess);
      socket.off('error', onError);
      socket.off('close', onError);
      if (err) reject(err);
      else resolve();
    };
    const onSuccess = () => finish(null);
    const onError = () => finish(new Error('transport_error'));
    const timer = setTimeout(() => finish(new Error('timeout')), remainingMs);
    socket.once(event, onSuccess);
    socket.once('error', onError);
    socket.once('close', onError);
    if (socket.destroyed) onError();
  });
}

async function sendStandaloneDecisionRequest(
  targetUrl,
  bodyBytes,
  headers,
  local,
  timeoutMs,
  maxResponseBytes,
  destinationMod,
  listenersMod,
) {
  const [{ lookup }, httpMod, httpsMod, netMod, tlsMod] = await Promise.all([
    import('node:dns/promises'),
    import('node:http'),
    import('node:https'),
    import('node:net'),
    import('node:tls'),
  ]);

  if (!local && process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
    throw new Error('insecure_tls_refused');
  }

  const secure = targetUrl.protocol === 'https:';
  const port = targetUrl.port ? Number(targetUrl.port) : secure ? 443 : 80;

  if (local && await listenersMod.isListener(port)) {
    throw new Error('forbidden_workbench_listener_port');
  }

  const deadlineMs = Date.now() + timeoutMs;
  const remainingMs = () => deadlineMs - Date.now();
  const host = targetUrl.hostname.startsWith('[') ? targetUrl.hostname.slice(1, -1) : targetUrl.hostname;
  const ipKind = netMod.isIP(host);

  let answers;
  if (ipKind === 4 || ipKind === 6) {
    answers = [{ address: host, family: ipKind }];
  } else {
    const dnsRemaining = remainingMs();
    if (dnsRemaining <= 0) throw new Error('timeout');
    let dnsTimer;
    try {
      answers = await Promise.race([
        lookup(host, { all: true, verbatim: true }),
        new Promise((_, reject) => {
          dnsTimer = setTimeout(() => reject(new Error('timeout')), dnsRemaining);
        }),
      ]);
    } finally {
      clearTimeout(dnsTimer);
    }
  }

  if (!Array.isArray(answers) || answers.length === 0) {
    throw new Error('dns_empty');
  }
  for (const ans of answers) {
    if (ans.family !== 4 && ans.family !== 6) throw new Error('forbidden_address');
    if (local) {
      const okLoopback = ans.family === 4
        ? ans.address === '127.0.0.1'
        : !ans.address.includes('%') && new URL(`http://[${ans.address}]`).hostname === '[::1]';
      if (!okLoopback) throw new Error('forbidden_non_loopback_address');
    } else if (!destinationMod.isPublicAddress(ans.address)) {
      throw new Error('forbidden_private_address');
    }
  }

  const chosen = answers[0];
  const rawSocket = netMod.connect({ host: chosen.address, port, family: chosen.family, autoSelectFamily: false });
  rawSocket.on('error', () => undefined);
  let socket = rawSocket;
  const agent = secure ? new httpsMod.Agent({ keepAlive: false }) : new httpMod.Agent({ keepAlive: false });
  let req = null;

  const destroyAll = () => {
    if (req && !req.destroyed) req.destroy();
    if (!socket.destroyed) socket.destroy();
    if (rawSocket !== socket && !rawSocket.destroyed) rawSocket.destroy();
    agent.destroy();
  };

  try {
    await waitSocketEvent(rawSocket, 'connect', remainingMs());

    if (secure) {
      const encrypted = tlsMod.connect({
        socket: rawSocket,
        ...(ipKind === 0 ? { servername: host } : {}),
        rejectUnauthorized: true,
        checkServerIdentity: (_name, cert) => tlsMod.checkServerIdentity(host, cert),
        ALPNProtocols: ['http/1.1'],
      });
      encrypted.on('error', () => undefined);
      socket = encrypted;
      await waitSocketEvent(encrypted, 'secureConnect', remainingMs());
    }

    // Recheck live Workbench/Practice listener port immediately before writing bytes onto the wire.
    if (local && await listenersMod.isListener(port)) {
      throw new Error('forbidden_workbench_listener_port');
    }
    if (!local && process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
      throw new Error('insecure_tls_refused');
    }

    const reqRemaining = remainingMs();
    if (reqRemaining <= 0) throw new Error('timeout');

    agent.createConnection = () => socket;

    return await new Promise((resolve, reject) => {
      let settled = false;
      const finish = (err, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) reject(err);
        else resolve(value);
      };

      const timer = setTimeout(() => {
        destroyAll();
        finish(new Error('timeout'));
      }, reqRemaining);

      socket.once('error', () => finish(new Error('transport_error')));

      req = (secure ? httpsMod : httpMod).request(
        {
          protocol: targetUrl.protocol,
          hostname: host,
          port,
          path: targetUrl.pathname,
          method: 'POST',
          headers,
          agent,
        },
        res => {
          const status = res.statusCode ?? 0;
          const encoding = res.headers['content-encoding'];
          const contentType = res.headers['content-type'] ?? null;
          if (
            (status >= 300 && status < 400)
            || (encoding !== undefined && String(encoding).toLowerCase() !== 'identity')
          ) {
            res.destroy();
            finish(new Error('invalid_response_envelope'));
            return;
          }
          const chunks = [];
          let total = 0;
          res.on('data', chunk => {
            if (total + chunk.length > maxResponseBytes) {
              res.destroy();
              finish(new Error('response_too_large'));
              return;
            }
            total += chunk.length;
            chunks.push(chunk);
          });
          res.on('error', () => finish(new Error('transport_error')));
          res.on('end', () => {
            if (!res.complete) {
              finish(new Error('truncated_response'));
              return;
            }
            finish(null, { status, contentType, bytes: Buffer.concat(chunks, total) });
          });
        },
      );

      req.once('upgrade', (_res, upgradeSocket) => {
        if (upgradeSocket && !upgradeSocket.destroyed) upgradeSocket.destroy();
        finish(new Error('unexpected_upgrade'));
      });
      req.once('error', () => finish(new Error('transport_error')));
      req.end(bodyBytes);
    });
  } finally {
    destroyAll();
  }
}

async function runCollect(argv) {
  const diagnosticsMod = loadBlueprintModule('blueprint/ai/diagnostics');

  if (diagnosticsMod.discardDeprecatedKeyVariables(process.env)) {
    failUsage(
      'forbidden_env_api_key',
      'Refusing collect because a forbidden BLUEPRINT_*_API_KEY environment variable was set. Per Spec Section 7, pass hosted keys only via --api-key-file <path>.',
    );
  }

  const reportFlags = process.report
    ? {
      reportOnSignal: Boolean(process.report.reportOnSignal),
      reportOnFatalError: Boolean(process.report.reportOnFatalError),
      reportOnUncaughtException: Boolean(process.report.reportOnUncaughtException),
    }
    : { reportOnSignal: false, reportOnFatalError: false, reportOnUncaughtException: false };

  if (!diagnosticsMod.diagnosticsSafe(process.execArgv, process.env, reportFlags)) {
    failUsage(
      'unsafe_diagnostics_environment',
      'Refusing collect under diagnostics-unsafe Node options or environment (NODE_DEBUG, NODE_DEBUG_NATIVE, execArgv, NODE_OPTIONS, or process.report). Relaunch without diagnostic options.',
    );
  }

  const { values, bools } = parseArgs(
    argv,
    new Set([
      '--input',
      '--output',
      '--corpus-authorization',
      '--max-requests',
      '--max-spend-usd',
      '--estimated-cost-per-request-usd',
      '--kind',
      '--endpoint',
      '--expected-model',
      '--api-key-file',
      '--timeout-ms',
    ]),
    new Set(['--acknowledge-calibration-amendment']),
  );

  const corpusAuth = values.get('--corpus-authorization');
  if (!corpusAuth || corpusAuth.trim().length === 0) {
    failUsage(
      'missing_corpus_authorization',
      'collect requires explicit named --corpus-authorization <corpusName> matching the authorized corpus.',
    );
  }
  if (!bools.has('--acknowledge-calibration-amendment')) {
    failUsage(
      'missing_amendment_acknowledgement',
      `collect requires --acknowledge-calibration-amendment confirming the calibration-only offline spec amendment (${AMENDMENT_DOC_PATH}) allowing this standalone runner — never the Workbench host — to record serving model identifiers and classification outcomes.`,
    );
  }

  const maxRequests = parsePositiveInt(values.get('--max-requests'), '--max-requests', 10_000);
  const inputPath = values.get('--input');
  const outputPath = values.get('--output');
  const kind = values.get('--kind');
  const endpoint = values.get('--endpoint');
  const expectedModel = values.get('--expected-model');
  const apiKeyFile = values.get('--api-key-file');

  if (!inputPath) failUsage('missing_required_flag', 'collect requires --input <path>.');
  if (!outputPath) failUsage('missing_required_flag', 'collect requires --output <path>.');
  if (!kind) failUsage('missing_required_flag', 'collect requires --kind <openai_decisions|typesafe_jev|openrouter_decisions|local_decisions>.');
  if (!endpoint) failUsage('missing_required_flag', 'collect requires --endpoint <canonicalBaseUrl>.');
  if (!expectedModel) failUsage('missing_required_flag', 'collect requires --expected-model <modelId>.');

  assertNotWorkbenchArtifactPath(inputPath, '--input');
  assertNotWorkbenchArtifactPath(outputPath, '--output');
  if (apiKeyFile) assertNotWorkbenchArtifactPath(apiKeyFile, '--api-key-file');
  assertNoPathCollisions([
    { flag: '--input', filePath: inputPath, isOutput: false },
    { flag: '--api-key-file', filePath: apiKeyFile, isOutput: false },
    { flag: '--output', filePath: outputPath, isOutput: true },
  ]);

  const timeoutMs = values.has('--timeout-ms')
    ? parsePositiveInt(values.get('--timeout-ms'), '--timeout-ms', 60_000)
    : 10_000;
  if (timeoutMs < 500) {
    failUsage('invalid_flag_value', '--timeout-ms must be at least 500.');
  }

  const calibration = loadBlueprintModule('blueprint/discovery/calibration');
  const canonical = loadBlueprintModule('blueprint/discovery/canonical');
  const contracts = loadBlueprintModule('blueprint/discovery/contracts');
  const screening = loadBlueprintModule('blueprint/discovery/screening');
  const destinationMod = loadBlueprintModule('blueprint/ai/destination');
  const decisionClients = loadBlueprintModule('blueprint/ai/decisionClients');
  const decisionDistribution = loadBlueprintModule('blueprint/ai/decisionDistribution');
  const credentialsMod = loadBlueprintModule('blueprint/ai/credentials');
  const listenersMod = loadBlueprintModule('blueprint/ai/listeners');
  const aiLimits = loadBlueprintModule('blueprint/ai/limits');

  let destination;
  let targetUrl;
  let contract;
  try {
    destination = destinationMod.canonicalDestination({
      kind,
      role: 'screener',
      canonicalBaseUrl: endpoint,
      requestedModel: expectedModel,
      versionLabel: null,
    });
    contract = decisionClients.decisionContract(destination.kind);
    if (!contract) throw new Error('decision_contract_unavailable');
    targetUrl = destinationMod.requestTarget(destination);
  } catch (error) {
    failUsage('invalid_destination', `Invalid decision endpoint or model: ${error instanceof Error ? error.message : String(error)}`);
  }

  const isLocal = destination.destinationClass === 'local';
  const maxSpendMicroUsd = parseMicroUsd(
    values.get('--max-spend-usd'),
    '--max-spend-usd',
    MAX_SPEND_MICRO_USD,
    !isLocal,
  );

  if (!isLocal && !apiKeyFile) {
    failUsage('missing_api_key_file', `Hosted decision kind "${destination.kind}" requires --api-key-file <path>.`);
  }
  if (!isLocal && process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
    failUsage('insecure_tls_refused', 'Refusing hosted collection when NODE_TLS_REJECT_UNAUTHORIZED=0.');
  }

  let estimatedCostMicroUsd;
  if (values.has('--estimated-cost-per-request-usd')) {
    estimatedCostMicroUsd = parseMicroUsd(
      values.get('--estimated-cost-per-request-usd'),
      '--estimated-cost-per-request-usd',
      MAX_COST_PER_REQ_MICRO_USD,
      !isLocal,
    );
  } else if (isLocal) {
    estimatedCostMicroUsd = 0n;
  } else {
    failUsage(
      'missing_cost_estimate',
      'Hosted collection requires explicit strictly positive --estimated-cost-per-request-usd <number> to enforce --max-spend-usd before dispatch.',
    );
  }

  const { parsed: rawInput } = readJsonFile(inputPath, 'collect input', '--input');
  const validated = validateCollectInput(
    rawInput,
    corpusAuth,
    destination,
    contract,
    calibration,
    canonical,
    screening,
    contracts,
    decisionClients,
  );

  const dispatchableItems = validated.holdoutItems.filter(item => item.kind === 'dispatch');
  if (dispatchableItems.length > maxRequests) {
    failUsage(
      'request_budget_exceeded',
      `Corpus holdout requires ${dispatchableItems.length} requests, exceeding --max-requests ${maxRequests}. Refusing before dispatch.`,
    );
  }
  const projectedSpendMicroUsd = BigInt(dispatchableItems.length) * estimatedCostMicroUsd;
  if (projectedSpendMicroUsd > maxSpendMicroUsd) {
    failUsage(
      'spend_budget_exceeded',
      `Projected spend $${formatMicroUsd(projectedSpendMicroUsd)} exceeds --max-spend-usd $${formatMicroUsd(maxSpendMicroUsd)}. Refusing before dispatch.`,
    );
  }

  if (isLocal) {
    const port = targetUrl.port ? Number(targetUrl.port) : (targetUrl.protocol === 'https:' ? 443 : 80);
    if (await listenersMod.isListener(port)) {
      failUsage(
        'forbidden_workbench_listener_port',
        `Refusing local_decisions collection targeting live Workbench/Practice listener port ${port}.`,
      );
    }
  }

  ensureWritableOutputPath(outputPath, '--output');

  const registry = credentialsMod.createSecretRegistry(() => {});
  const initialBinding = Object.freeze({ role: 'screener', destination, generation: 0 });
  const rawApiKey = apiKeyFile ? readApiKeyFile(apiKeyFile) : '';
  const boundRole = credentialsMod.submitKey({ binding: initialBinding, key: rawApiKey }, initialBinding, registry);
  if (!boundRole) {
    failUsage('invalid_api_key', 'API key registration failed SecretRegistry validation.');
  }
  const authKey = registry.authKey(boundRole);

  for (const item of dispatchableItems) {
    const headers = buildOutboundHeaders(targetUrl, item.wireBody, authKey);
    const scan = credentialsMod.scanSink(
      {
        sink: 'provider_request',
        direction: 'outbound',
        role: boundRole,
        content: {
          target: targetUrl.href,
          model: destination.requestedModel,
          versionLabel: null,
          headers,
          body: item.wireBody,
        },
      },
      registry,
    );
    if (scan.action !== 'allow') {
      // Fixed message: never echo pairId or request content in diagnostics.
      failUsage(
        'secret_detected_outbound',
        'Refusing collection before dispatch: registered secret detected in an outbound request.',
      );
    }
  }

  let dispatchedRequests = 0;
  const holdoutSplit = [];

  for (const item of validated.holdoutItems) {
    if (item.kind === 'non_dispatched') {
      holdoutSplit.push({
        pairId: item.pairId,
        familyId: item.familyId,
        goldLabel: item.goldLabel,
        status: item.status,
        predictedLabel: null,
        distribution: null,
        ...(item.reason ? { reason: item.reason } : {}),
      });
      continue;
    }

    if (item.kind === 'projection_limit') {
      holdoutSplit.push({
        pairId: item.pairId,
        familyId: item.familyId,
        goldLabel: item.goldLabel,
        status: 'unavailable',
        predictedLabel: null,
        distribution: null,
        reason: 'projection_limit',
      });
      continue;
    }

    if (dispatchedRequests >= maxRequests) {
      holdoutSplit.push({
        pairId: item.pairId,
        familyId: item.familyId,
        goldLabel: item.goldLabel,
        status: 'unavailable',
        predictedLabel: null,
        distribution: null,
        reason: 'request_budget_exhausted',
      });
      continue;
    }

    const headers = buildOutboundHeaders(targetUrl, item.wireBody, authKey);
    const dispatchScan = credentialsMod.scanSink(
      {
        sink: 'provider_request',
        direction: 'outbound',
        role: boundRole,
        content: {
          target: targetUrl.href,
          model: destination.requestedModel,
          versionLabel: null,
          headers,
          body: item.wireBody,
        },
      },
      registry,
    );
    if (dispatchScan.action !== 'allow') {
      failUsage(
        'secret_detected_outbound',
        'Refusing collection at dispatch: registered secret detected in an outbound request.',
      );
    }

    dispatchedRequests += 1;
    let wireReply;
    try {
      wireReply = await sendStandaloneDecisionRequest(
        targetUrl,
        item.wireBody,
        headers,
        isLocal,
        timeoutMs,
        aiLimits.A7_LIMITS.request.responseBytes,
        destinationMod,
        listenersMod,
      );
    } catch (error) {
      const reason = error instanceof Error ? error.message.slice(0, 128) : 'transport_error';
      if (reason === 'forbidden_workbench_listener_port') {
        failUsage('forbidden_workbench_listener_port', 'Refused connecting to live Workbench/Practice listener port.');
      }
      holdoutSplit.push({
        pairId: item.pairId,
        familyId: item.familyId,
        goldLabel: item.goldLabel,
        status: 'unavailable',
        predictedLabel: null,
        distribution: null,
        reason,
      });
      continue;
    }

    const inboundScan = credentialsMod.scanSink(
      {
        sink: 'provider_response',
        direction: 'inbound',
        role: boundRole,
        content: { contentType: wireReply.contentType, bytes: wireReply.bytes },
      },
      registry,
    );
    if (inboundScan.action !== 'allow') {
      holdoutSplit.push({
        pairId: item.pairId,
        familyId: item.familyId,
        goldLabel: item.goldLabel,
        status: 'unavailable',
        predictedLabel: null,
        distribution: null,
        reason: 'secret_detected_in_response',
      });
      continue;
    }

    if (
      wireReply.status < 200
      || wireReply.status >= 300
      || !wireReply.contentType
      || !/^application\/(?:[a-z0-9.+-]+\+)?json(?:\s*;|$)/i.test(wireReply.contentType.trim())
    ) {
      holdoutSplit.push({
        pairId: item.pairId,
        familyId: item.familyId,
        goldLabel: item.goldLabel,
        status: 'unavailable',
        predictedLabel: null,
        distribution: null,
        reason: wireReply.status < 200 || wireReply.status >= 300 ? `http_${wireReply.status}` : 'non_json_content_type',
      });
      continue;
    }

    let rawModel = null;
    try {
      const parsedBody = JSON.parse(wireReply.bytes.toString('utf8'));
      if (parsedBody && typeof parsedBody === 'object' && typeof parsedBody.model === 'string') {
        rawModel = parsedBody.model;
      }
    } catch {
      rawModel = null;
    }

    if (rawModel === null || !calibration.isValidCalibrationModelId(rawModel)) {
      holdoutSplit.push({
        pairId: item.pairId,
        familyId: item.familyId,
        goldLabel: item.goldLabel,
        status: 'unavailable',
        predictedLabel: null,
        distribution: null,
        reason: 'missing_or_invalid_serving_model',
      });
      continue;
    }

    const normalized = decisionDistribution.normalizeDecision(wireReply.bytes, contract, {
      pairId: item.pairId,
      requestedModel: rawModel,
      versionLabel: null,
    });
    if (!normalized.ok) {
      holdoutSplit.push({
        pairId: item.pairId,
        familyId: item.familyId,
        goldLabel: item.goldLabel,
        status: 'unavailable',
        predictedLabel: null,
        distribution: null,
        reason: normalized.reason,
      });
      continue;
    }

    // Apply runtime Discovery's formula-cache withholding policy so offline calibration
    // matches live availability semantics (decisive labels on formula-cache-dependent
    // evidence become `unavailable` with `formula_cache_unverified`).
    const settled = screening.applyScreenPolicy(
      {
        pairId: item.pairId,
        availability: 'available',
        label: normalized.answer.label,
        modelId: rawModel,
        distribution: normalized.answer.distribution,
        reason: null,
      },
      { formulaCacheDependent: item.formulaCacheDependent },
    );
    if (settled.availability !== 'available' || settled.label === null || settled.distribution === null) {
      holdoutSplit.push({
        pairId: item.pairId,
        familyId: item.familyId,
        goldLabel: item.goldLabel,
        status: 'unavailable',
        predictedLabel: null,
        distribution: null,
        reason: settled.reason ?? 'formula_cache_unverified',
      });
      continue;
    }

    holdoutSplit.push({
      pairId: item.pairId,
      familyId: item.familyId,
      goldLabel: item.goldLabel,
      status: 'evaluated',
      predictedLabel: settled.label,
      distribution: settled.distribution,
      observedServingModel: rawModel,
    });
  }

  const dataset = {
    format: calibration.CALIBRATION_DATASET_FORMAT,
    schemaVersion: 1,
    corpusName: validated.corpusName,
    task: calibration.CALIBRATION_TASK,
    rubricVersion: screening.SCREEN_RUBRIC.rubricVersion,
    rubricDigest: screening.SCREEN_RUBRIC_DIGEST,
    endpoint: destination.canonicalBaseUrl,
    expectedServingModel: destination.requestedModel,
    adjudication: validated.adjudication,
    splitRule: validated.splitRule,
    devSplit: validated.devSplit,
    holdoutSplit,
  };

  let verifiedDataset;
  try {
    verifiedDataset = calibration.parseCalibrationDataset(dataset);
  } catch (error) {
    const code = error && error.name === 'CalibrationValidationError' ? error.code : 'invalid_dataset';
    failUsage(code, `Collected dataset failed schema validation (${code}).`);
  }

  const serializedDataset = canonical.canonicalJson(verifiedDataset);
  const saveScan = credentialsMod.scanSink(
    { sink: 'save', direction: 'outbound', content: serializedDataset },
    registry,
  );
  if (saveScan.action !== 'allow') {
    failUsage('secret_detected_in_output', 'Refusing to write calibration dataset containing a registered secret.');
  }

  writeCanonicalFile(outputPath, serializedDataset, '--output');

  const datasetDigest = canonical.contentDigest(verifiedDataset);
  console.log(
    JSON.stringify(
      {
        subcommand: 'collect',
        ok: true,
        corpusName: verifiedDataset.corpusName,
        endpoint: verifiedDataset.endpoint,
        expectedServingModel: verifiedDataset.expectedServingModel,
        rubricVersion: verifiedDataset.rubricVersion,
        rubricDigest: verifiedDataset.rubricDigest,
        dispatchedRequests,
        maxRequests,
        maxSpendUsd: formatMicroUsd(maxSpendMicroUsd),
        holdoutPairs: verifiedDataset.holdoutSplit.length,
        evaluatedPairs: verifiedDataset.holdoutSplit.filter(entry => entry.status === 'evaluated').length,
        datasetDigest,
        outputPath: path.resolve(outputPath),
      },
      null,
      2,
    ),
  );
  process.exit(0);
}

const subcommand = process.argv[2];
if (subcommand === 'score') {
  runScore(process.argv.slice(3));
} else if (subcommand === 'collect') {
  runCollect(process.argv.slice(3)).catch(error => {
    failUsage('collect_failed', error instanceof Error ? error.message : String(error));
  });
} else {
  failUsage(
    'invalid_subcommand',
    'Usage: node scripts/blueprint-discovery-calibrate.mjs <collect|score> [flags]',
  );
}
