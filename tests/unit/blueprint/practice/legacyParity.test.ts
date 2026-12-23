import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { LEGACY_EVENTS, LEGACY_EXPLANATIONS, runLegacyEventOutcome, runLegacyStatus } from '../../../../src/blueprint/practice/legacySimulation';
import { runSimulation, DEFAULT_ASSET_DIR, SIMULATION_ACTIVITIES } from '../../../../src/blueprint/practice/simulations';
import { loadScenarioRepository } from '../../../../src/blueprint/practice/scenario';
import { PracticeRunner } from '../../../../src/blueprint/practice/runner';
import { loadCurriculum } from '../../../../src/blueprint/practice/curriculum';

// Frozen transcription of tutorial/simulation.ts::simulate at 0a205b21f71f70335ce3ff061f81332cbb8796e7.
// Explanations preserve the historical text except for the corrected withdrawal wording.
// Validation reasons are the current E21-pinned strings.
const expected = {
  clean: { freshness: 'fresh', executable: true, initialEligibility: true, reasons: [], explanation: 'The real verification code accepted fixture approvals and fresh synthetic content; this is not the trusted CI verifier and grants no live authorization.' },
  author: { freshness: 'not_executable', executable: false, initialEligibility: false, reasons: ['requires 1 distinct verified attestation(s), found 0'], explanation: 'The PR author is excluded even if active, registered and holding an approver role.' },
  role: { freshness: 'not_executable', executable: false, initialEligibility: false, reasons: ['requires 1 distinct verified attestation(s), found 0'], explanation: 'An active registered reviewer without a requested role contributes no eligible attestation.' },
  'old-review': { freshness: 'not_executable', executable: false, initialEligibility: false, reasons: ['requires 1 distinct verified attestation(s), found 0'], explanation: 'Approval must name the current head; approval of an older commit does not count.' },
  'two-approvers': { freshness: 'fresh', executable: true, initialEligibility: true, reasons: [], explanation: 'Two distinct eligible synthetic principals satisfy the two-approver policy. The extra principal exists in memory only.' },
  withdrawn: { freshness: 'verification_stale', executable: false, initialEligibility: true, reasons: [], explanation: 'The later review changes the review state. The saved verification envelope is now stale and cannot authorize execution.' },
  'stale-head': { freshness: 'verification_stale', executable: false, initialEligibility: true, reasons: [], explanation: 'The live synthetic head differs from the recorded envelope head.' },
  'stale-content': { freshness: 'verification_stale', executable: false, initialEligibility: true, reasons: [], explanation: 'Fetched content does not match the original sorted-key content hash.' },
  missing: { freshness: 'blueprint_not_in_pull', executable: false, initialEligibility: true, reasons: [], explanation: 'The configured Blueprint is absent from the changed-file list.' },
  removed: { freshness: 'blueprint_not_in_pull', executable: false, initialEligibility: true, reasons: [], explanation: 'Removed files do not yield an executable Blueprint.' },
  'renamed-out': { freshness: 'blueprint_not_in_pull', executable: false, initialEligibility: true, reasons: [], explanation: 'The old Blueprint path is absent after rename out of the namespace. A no-Blueprint status success is not an envelope.' },
  unavailable: { freshness: 'verification_unavailable', executable: false, initialEligibility: true, reasons: [], explanation: 'Verification cannot be completed. Fail closed; do not fall back to cached approval.' },
  'invalid-path': { freshness: 'usage_error', executable: false, initialEligibility: true, reasons: ['specPath must be under docs/blueprints/ and end in .json'], explanation: 'Invalid specPath is a usage exception, distinct from returned freshness failures.' },
  fork: { freshness: 'verification_stale', executable: false, initialEligibility: true, reasons: [], explanation: 'The consumer rejects a head repository other than its configured repository. The producer also rejects Blueprint-bearing forks.' },
  'merged-content': { freshness: 'verification_stale', executable: false, initialEligibility: true, reasons: [], explanation: 'Merged consumption requires approved content to match the current canonical branch content.' },
  'merged-revocation': { freshness: 'not_executable', executable: false, initialEligibility: true, reasons: ['requires 1 distinct verified attestation(s), found 0'], explanation: 'Merged consumption applies the current canonical registry; a revoked reviewer stops counting.' },
  'open-base-tip-revocation': { freshness: 'fresh', executable: true, initialEligibility: true, reasons: [], explanation: 'Open consumption uses recorded base.sha. A revocation only at the newer base tip is not detected by this policy.' },
} as const;

it('legacy_events_match_historical_eligibility_freshness_and_reasons', async () => {
  expect(LEGACY_EVENTS).toEqual(Object.keys(expected)); expect(LEGACY_EVENTS).toHaveLength(17);
  for (const event of LEGACY_EVENTS) {
    const { explanation, ...outcome } = expected[event];
    expect({ event, ...await runLegacyEventOutcome(event) }).toEqual({ event, ...outcome });
    expect(LEGACY_EXPLANATIONS[event].explanation).toBe(explanation);
    expect(await runSimulation({ activityId: 'legacy-verification', eventId: event })).toMatchObject({ verdict: outcome.freshness,
      executable: outcome.executable, initialEligibility: outcome.initialEligibility, reasons: outcome.reasons,
      explanation: `${SIMULATION_ACTIVITIES['legacy-verification'].verdicts[outcome.freshness]} ${explanation}` });
  }
}, 60000);

it('invalid_path_preserves_the_usage_error_reason', async () => {
  expect((await runLegacyEventOutcome('invalid-path')).reasons).toEqual(['specPath must be under docs/blueprints/ and end in .json']);
});

it('no_blueprint_status_success_is_distinct_from_assert_fresh_missing', async () => {
  for (const event of ['missing', 'removed', 'renamed-out'] as const) {
    expect(runLegacyStatus(event)).toEqual({ mode: 'fixture_only', state: 'success', reason: 'no_blueprint', executable: false });
    expect(await runLegacyEventOutcome(event)).toEqual({ freshness: 'blueprint_not_in_pull', executable: false, initialEligibility: true, reasons: [] });
  }
  expect(runLegacyStatus('clean')).toEqual({ mode: 'fixture_only', state: 'blueprint_present', reason: 'requires_verification', executable: false });
  expect(() => runLegacyStatus('../outside' as never)).toThrow();
});

it('legacy assets are synthetic and provenance pins every bundled byte', () => {
  const provenance = JSON.parse(fs.readFileSync(path.join(DEFAULT_ASSET_DIR, 'provenance.json'), 'utf8'));
  const { createHash } = require('node:crypto') as typeof import('node:crypto');
  for (const folder of ['legacy', 'simulations', 'examples']) {
    for (const file of fs.readdirSync(path.join(DEFAULT_ASSET_DIR, folder))) {
      const fixture = provenance.fixtures.find((f: { asset: string }) => f.asset === `${folder}/${file}`);
      expect(fixture).toMatchObject({ synthetic: true, revision: expect.stringMatching(/^[a-f0-9]{40}$/), origin: expect.any(String) });
      expect(fixture.sha256).toBe(createHash('sha256').update(fs.readFileSync(path.join(DEFAULT_ASSET_DIR, folder, file))).digest('hex'));
    }
  }
});

it('missing or changed synthetic provenance refuses a course launch', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'synthetic-provenance-'));
  const manifest = JSON.parse(fs.readFileSync(path.join(DEFAULT_ASSET_DIR, 'provenance.json'), 'utf8'));
  const file = path.join(dir, 'provenance.json'); const repository = loadScenarioRepository(undefined, { includeD2: true });
  try {
    fs.writeFileSync(file, JSON.stringify({ ...manifest, fixtures: [] }));
    expect(() => loadCurriculum(undefined, repository, file)).toThrow('provenance is incomplete');
    for (const fixture of manifest.fixtures) {
      const target = path.join(dir, fixture.asset); fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(path.join(DEFAULT_ASSET_DIR, fixture.asset), target);
    }
    fs.writeFileSync(file, JSON.stringify(manifest));
    expect(() => loadCurriculum(undefined, repository, file)).not.toThrow();
    manifest.fixtures[0].sha256 = '0'.repeat(64); fs.writeFileSync(file, JSON.stringify(manifest));
    expect(() => loadCurriculum(undefined, repository, file)).toThrow('differs from provenance');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

it('maintainer tasks cover all 17 events once and keep CLI material reference only', () => {
  const scenario = loadScenarioRepository(undefined, { includeD2: true }).get('d-maintainer-v1', 1)!;
  const criteria = scenario.tasks.flatMap(t => t.criteria).filter(c => c.kind === 'simulation_outcome');
  expect(criteria.map(c => c.kind === 'simulation_outcome' && c.args.eventId).sort()).toEqual([...LEGACY_EVENTS].sort());
  for (const c of criteria) if (c.kind === 'simulation_outcome') expect(c.args.outcomeId).toBe(expected[c.args.eventId as keyof typeof expected].freshness);
  expect(scenario.tasks.find(t => t.id === 'cli-reference')).toMatchObject({ kind: 'reasoning_only', criteria: [] });
});

it('the bounded worker reproduces every legacy fixture verdict', async () => {
  jest.useRealTimers(); const runner = new PracticeRunner({ includeD2: true });
  for (const eventId of LEGACY_EVENTS) {
    const slot = runner.acquire('synthetic-legacy'); if (!slot) throw new Error('worker busy');
    try { expect(await slot.run('simulation', { activityId: 'legacy-verification', eventId })).toMatchObject({ verdict: expected[eventId].freshness, executable: expected[eventId].executable, initialEligibility: expected[eventId].initialEligibility }); }
    finally { slot.release(); }
  }
}, 180000);
