import { expectSubprocessStderr } from '../../helpers/expectSubprocessStderr';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BlueprintSpecSchema } from '../../../src/blueprint/schema/blueprintSpec';
import { exportBlueprint } from '../../../src/blueprint/export/exportBlueprint';
import { validateBlueprint } from '../../../src/blueprint/validate';
import { fixture } from './helpers';

const fixturePath = 'tests/fixtures/blueprints/shopify-netsuite-order-to-cash.v1.json';
const probe = String.raw`
const Module = require('node:module');
const fs = require('node:fs');
const original = Module._load;
Module._load = function(request, parent, isMain) {
  const filename = String(Module._resolveFilename(request, parent, isMain)).replace(/\\/g, '/');
  if (/^(?:inversify(?:\/|$)|@inversify(?:js)?\/|reflect-metadata(?:\/|$)|dotenv(?:\/|$))/.test(request) ||
      /\/src\/(?:services\/|inversify\/|config(?:\/|\.ts$)|utils\/Logger(?:\/|\.ts$))/.test(filename)) {
    throw new Error('PORTABILITY_BOUNDARY: ' + request);
  }
  return original.call(this, request, parent, isMain);
};
globalThis.fetch = async () => { throw new Error('UNEXPECTED_NETWORK'); };
(async () => {
  const [mode, ...args] = process.argv.slice(1);
  if (mode === 'control') {
    require('./src/services/TransformationEngine');
  } else if (mode === 'kernel') {
    const { TransformationKernel } = require('./src/domain/mapping/TransformationKernel');
    const { silentTransformationLogger } = require('./src/domain/mapping/TransformationLogger');
    const result = await new TransformationKernel(silentTransformationLogger).transformRecord(
      { fields: { first: 'Ada' } },
      [{ sourceField: 'first', targetField: 'name', transformationType: 'direct', isRequired: true }], []);
    process.stdout.write(JSON.stringify(result));
  } else if (mode === 'validate') {
    const { validateBlueprint } = require('./src/blueprint/validate');
    process.stdout.write(JSON.stringify(await validateBlueprint(JSON.parse(fs.readFileSync(args[0], 'utf8')))));
  } else if (mode === 'cli') {
    process.exitCode = await require('./src/cli/blueprint').main(args);
  } else {
    throw new Error('Unknown probe mode');
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
`;

function runProbe(...args: string[]) {
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_OPTIONS: '', NODE_ENV: 'test',
    TS_NODE_PROJECT: path.resolve('tsconfig.dev.json'), GITHUB_TOKEN: '', GITHUB_REPOSITORY: '' };
  delete env.DOTENV_CONFIG_QUIET;
  return spawnSync(process.execPath, [
    '-r', require.resolve('ts-node/register/transpile-only'), '-e', probe, ...args,
  ], {
    cwd: process.cwd(), encoding: 'utf8', timeout: 30000,
    env,
  });
}

function expectExit(result: ReturnType<typeof runProbe>, status: number): void {
  expect(result.error).toBeUndefined();
  expect(result.signal).toBeNull();
  expect(result.status).toBe(status);
  expectSubprocessStderr(result.stderr);
}

it('preserves every fixed-time export byte from the pre-extraction baseline', async () => {
  const spec = BlueprintSpecSchema.parse(fixture());
  const validation = await validateBlueprint(spec);
  if (!validation.hash) throw new Error('Expected valid fixture content hash');
  const fixed = '2026-09-07T00:00:00.000Z';
  const out = exportBlueprint(spec, validation, [], {
    contentHash: validation.hash, headSha: 'local', reviewStateHash: null,
    registryHash: createHash('sha256').update('{}').digest('hex'), derivedAt: fixed,
  }, null, { exportedAt: fixed });
  const bytes = JSON.stringify(Object.keys(out).sort().map(key => [key, out[key as keyof typeof out]]));
  expect(createHash('sha256').update(bytes).digest('hex'))
    .toBe('e7007b4aa21a5609861ea7ea6efc9f77086e9b73b58e98225b12e1e1ac2c31ea');
});

it('proves that the fresh-process guard actually rejects a platform import', () => {
  const result = runProbe('control');
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('PORTABILITY_BOUNDARY');
});

it('runs the portable kernel without platform or DI imports', () => {
  const result = runProbe('kernel');
  expectExit(result, 0);
  expect(JSON.parse(result.stdout)).toEqual({ name: 'Ada' });
});

it('validates exact fixture golden cases without platform or DI imports', () => {
  const result = runProbe('validate', fixturePath);
  expectExit(result, 0);
  expect(JSON.parse(result.stdout)).toEqual({
    ok: true, issues: [], executable: false,
    reasons: ['evidence level is discovery',
      'system shopify evidence rung 1 is below 2',
      'system netsuite evidence rung 1 is below 2',
      'system shopify_payments evidence rung 1 is below 2',
      'attestations not verified against GitHub',
      'requires 1 distinct verified attestation(s), found 0'],
    hash: '9d670d1b1acedfb982755c5e59d2379bf312c7eaa2d03640e1ffd769ca80da75',
  });
});

it('keeps local CLI validation, export and questionnaire portable and non-executable', () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'blueprint-portability-'));
  try {
    const validation = runProbe('cli', 'validate', fixturePath);
    expectExit(validation, 0);
    expect(JSON.parse(validation.stdout)).toMatchObject({ ok: true, executable: false, issues: [] });
    const destination = path.join(parent, 'export');
    const exported = runProbe('cli', 'export', fixturePath, '--out', destination);
    expectExit(exported, 0);
    expect(fs.readdirSync(destination).sort()).toEqual([
      'backlog.md', 'blueprint.export.json', 'control-matrix.md', 'proposal.md', 'test-plan.md',
    ]);
    const envelope = JSON.parse(fs.readFileSync(path.join(destination, 'blueprint.export.json'), 'utf8'));
    expect(envelope.validation.executable).toBe(false);
    expect(envelope.source).toBeNull();
    expect(envelope.verification.reviewStateHash).toBeNull();
    const questionnaire = runProbe('cli', 'questionnaire');
    expectExit(questionnaire, 0);
    expect(questionnaire.stdout).toContain('Blueprint discovery questionnaire');
    const invalid = runProbe('cli', 'verify-and-validate', '--pull', '5', '--head', 'abc');
    expect(invalid.error).toBeUndefined();
    expect(invalid.status).toBe(2);
    expect(invalid.stderr).toContain('verify-and-validate requires');
    expect(invalid.stderr).not.toContain('UNEXPECTED_NETWORK');
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
}, 120000);