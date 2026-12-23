import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { RehearsalEnvelope } from '../../../../src/blueprint/collaboration/contracts';
import type { ScenarioOutput, ScenarioReport } from './scenario';

type WrittenReport = RehearsalEnvelope<Omit<ScenarioReport, 'p2Outputs'> & {
  evidence: {
    storage: string;
    execution: string;
    containmentVerification: string;
    candidatePair: string;
    phaseEvents: string;
    reserves: string;
  };
  p2Outputs: readonly (ScenarioOutput & Pick<RehearsalEnvelope<unknown>, 'policy' | 'rehearsalOnly'>)[];
}>;

const runner = resolve(__dirname, '../../../../scripts/blueprint-p6-rehearsal.cjs');
const scenario = resolve(__dirname, 'scenario.ts');
const reportName = 'rehearsal-report.json';
const marker = { policy: 'synthetic_rehearsal_unapproved', rehearsalOnly: true };
const privateIdentityMaterial = /bpinv_|prn_[a-f0-9]{16}|"(?:identifierDigest|tokenDigest|principalId)"\s*:|@example\.(?:test|invalid)/;
const scratch: string[] = [];

function freshDirectory(): string {
  const path = mkdtempSync(join(tmpdir(), 'blueprint-p6-report-'));
  scratch.push(path);
  return path;
}

function invoke(cwd: string, ...args: string[]) {
  return spawnSync(process.execPath, [runner, ...args], { cwd, encoding: 'utf8', windowsHide: true });
}

function invokeInTempDir(): Buffer {
  const cwd = freshDirectory();
  const response = invoke(cwd, reportName);
  expect({ status: response.status, stderr: response.stderr, error: response.error })
    .toEqual({ status: 0, stderr: '', error: undefined });
  expect(readdirSync(cwd)).toEqual([reportName]);
  return readFileSync(join(cwd, reportName));
}

function parse(bytes: Buffer): WrittenReport {
  return JSON.parse(bytes.toString('utf8')) as WrittenReport;
}

afterEach(() => {
  for (const path of scratch.splice(0)) rmSync(path, { recursive: true, force: true });
});

test('importing the writer from an unrelated directory leaves the CLI and TypeScript loader idle', () => {
  const cwd = freshDirectory();
  const result = spawnSync(process.execPath, [
    '-e', [
      'const original = require.extensions[".ts"];',
      'const writer = require(process.argv[1]).writeRehearsalReport;',
      'if (typeof writer !== "function" || require.extensions[".ts"] !== original) process.exitCode = 1;',
    ].join(' '),
    runner, reportName,
  ], { cwd, encoding: 'utf8', windowsHide: true });
  expect({ status: result.status, stderr: result.stderr, error: result.error })
    .toEqual({ status: 0, stderr: '', error: undefined });
  expect(readdirSync(cwd)).toEqual([]);
});

test('the checkout CLI writes only the requested readable file and repeats its bytes', () => {
  const first = invokeInTempDir();
  expect(invokeInTempDir()).toEqual(first);
  expect(first.toString('utf8')).toMatch(/^\{\n {2}"policy": "synthetic_rehearsal_unapproved",/);
  expect(first.toString('utf8').endsWith('\n')).toBe(true);
  expect(createHash('sha256').update(first).digest('hex')).toBe('072d4d86ef616d10d41ca9a901dd06f3477f8e31b1630a4fe4f784c26d45ec2c');
});

test('every expected P2 output retains its own rehearsal labels and complete payload', () => {
  const report = parse(invokeInTempDir());
  expect(report).toMatchObject(marker);
  expect(report.payload.p2Outputs.map(({ kind, phase }) => ({ kind, phase }))).toEqual([
    { kind: 'promotion_edit', phase: 'contribution' },
    { kind: 'candidate_pair', phase: 'acceptance' },
    { kind: 'engagement_export', phase: 'close_and_hold' },
    { kind: 'participant_export', phase: 'retention' },
  ]);
  for (const output of report.payload.p2Outputs) {
    expect(output).toMatchObject(marker);
    expect(output.envelope).toMatchObject(marker);
  }
  expect(report.payload.p2Outputs.map(output => output.envelope.payload)).toMatchObject([
    { op: 'add_record', type: 'response', record: { sourceRef: 'collab:ctb_0000000000000012', evidenceLabel: 'reported',
      text: 'The synthetic order key is assigned in the storefront.' } },
    { document: { revision: { number: 5 } }, mapping: { version: 1, baselines: {
      bl_000002be: { selectionVersion: 1, selectedDecisionId: 'cac_0000000000000015' },
    } } },
    { publications: [{ publicationId: 'pub_0000000000000010' }, { publicationId: 'pub_0000000000000013' }],
      audit: expect.any(Array) },
    { publications: [{ publicationId: 'pub_0000000000000013' }],
      decisions: [{ acceptanceId: 'cac_0000000000000015', baselineExternalRef: 'x-bbbbbbbbbbbb', disposition: 'accepted' }],
      audit: expect.any(Array) },
  ]);
});

test('the report preserves ordered phases, audit events, the checkpoint and containment scope', () => {
  const { payload } = parse(invokeInTempDir());
  expect(payload.phases.map(({ phase, events, count }) => ({ phase, count, events: events.length }))).toEqual([
    { phase: 'registration', count: 7, events: 7 },
    { phase: 'contribution', count: 7, events: 7 },
    { phase: 'acceptance', count: 4, events: 4 },
    { phase: 'close_and_hold', count: 3, events: 3 },
    { phase: 'retention', count: 3, events: 3 },
    { phase: 'retirement', count: 3, events: 3 },
  ]);
  expect(payload.checkpoints).toEqual([{
    registrationId: 'reg_0000000000000002',
    count: 23,
    headDigest: 'f36fcfb8c267764872fdeddae6f33f01daff11e740cbdef316ca5c880d94d182',
    retiredAt: Date.parse('2032-09-16T12:00:00.000Z'),
    expiresAt: Date.parse('2032-09-16T12:00:00.000Z') + 2191 * 86_400_000,
  }]);
  expect(payload.reserves).toEqual({ global: 2, destination: 2, markers: 1 });
  expect(payload.evidence).toEqual({
    storage: 'synthetic_in_memory', execution: 'checkout_without_os_containment',
    containmentVerification: 'separate_linux_only', candidatePair: 'full_synthetic_staff_local',
    phaseEvents: 'committed_audit_actions_and_refusals', reserves: 'observed_use',
  });
  expect(payload.refusals).toEqual(expect.arrayContaining([
    { action: 'retention_during_hold', code: 'legal_hold' },
    { action: 'read_after_retirement', code: 'not_found_or_forbidden' },
    { action: 'real_deletion_and_key_destruction', code: 'effect_unavailable_deletion' },
  ]));
});

test('the serialized file excludes identity lookups, addresses, invitation tokens and principal IDs', () => {
  expect(invokeInTempDir().toString('utf8')).not.toMatch(privateIdentityMaterial);
  for (const planted of [
    '{"identifierDigest":"synthetic"}', '{"tokenDigest":"synthetic"}', '{"principalId":"synthetic"}',
    'participant@example.test', 'bpinv_synthetic', 'prn_0000000000000001',
  ]) expect(planted).toMatch(privateIdentityMaterial);
});

test('an occupied destination refuses without changing its bytes or creating another file', () => {
  const cwd = freshDirectory();
  const target = join(cwd, reportName);
  const original = Buffer.from('an existing report belongs to the caller\n');
  writeFileSync(target, original);
  const response = invoke(cwd, reportName);
  expect(response.status).toBe(1);
  expect(response.stderr).toContain('Rehearsal report destination already exists.');
  expect(readFileSync(target)).toEqual(original);
  expect(readdirSync(cwd)).toEqual([reportName]);
});

test('a missing parent reports the operating system error and creates nothing', () => {
  const cwd = freshDirectory();
  const response = invoke(cwd, join('missing', reportName));
  expect(response.status).toBe(1);
  expect(response.stderr).toContain('Could not write the rehearsal report (ENOENT).');
  expect(readdirSync(cwd)).toEqual([]);
});

test('a rehearsal generation failure is reported before any file creation', () => {
  const fixture = join(freshDirectory(), 'failed-scenario.cjs');
  writeFileSync(fixture, 'require.cache[' + JSON.stringify(scenario) +
    '] = { exports: { runRehearsal() { throw new Error("synthetic scenario failure"); } } };');
  const cwd = freshDirectory();
  const response = spawnSync(process.execPath, ['--require', fixture, runner, reportName],
    { cwd, encoding: 'utf8', windowsHide: true });
  expect(response.status).toBe(1);
  expect(response.stderr).toContain('Could not generate the rehearsal report.');
  expect(readdirSync(cwd)).toEqual([]);
});

test('the CLI requires exactly one destination argument', () => {
  const cwd = freshDirectory();
  for (const args of [[], [reportName, 'second.json']]) {
    const response = invoke(cwd, ...args);
    expect(response.status).toBe(1);
    expect(response.stderr).toContain('Usage:');
    expect(readdirSync(cwd)).toEqual([]);
  }
});
