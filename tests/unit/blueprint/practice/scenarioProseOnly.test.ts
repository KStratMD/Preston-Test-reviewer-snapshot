import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const base = '8eea338b86ab44bf81ab89ffe5bc568d61ecadc9';
const directory = 'src/blueprint/practice/scenarios';
// SHA-256 of the base JSON after removing only the three allowlisted string arrays.
// These pins let shallow checkouts and sandboxes without child-process access run the guard.
const baseDigests = {
  'order-to-cash-discovery': 'b9ebcf08c6154a3bba4f44c2162bb3e8773c05a01b603c8a2234c599c584283e',
  'd-profile-comparison': 'ad038787b1d63adbb347e69a1ac8797443752c98ac93cb8f556d46ebc232c5b8',
  'd-handoff': '1a8108b1fd1fc2fa9bb0a73aa3727259566b08341e716bcf21911a09debaca1a',
  'd-import': '0fd014689f2913663017a7d0a823d65c5c3ad16d80bcdb1dc1a224ae2f262e26',
  'd-optional-connectors': '863a64c8383d5556f309705930484622fb6f74a0e1d2a3a4c64db1edbe4c0f28',
};

function withoutProse(json: string) {
  const scenario = JSON.parse(json) as { tasks: Record<string, unknown>[] };
  return {
    ...scenario,
    tasks: scenario.tasks.map(({ instructions, hints, solution, ...task }) => {
      for (const prose of [instructions, hints, solution]) {
        expect(Array.isArray(prose) && prose.every(line => typeof line === 'string')).toBe(true);
      }
      return task;
    }),
  };
}

function hasRevision(revision: string): boolean {
  const probe = spawnSync('git', ['rev-parse', '--verify', '--quiet', `${revision}^{commit}`]);
  if (probe.error) {
    const error = probe.error as NodeJS.ErrnoException;
    if (error.code === 'EPERM' || error.code === 'ENOENT') return false;
    throw error;
  }
  if (probe.status === 128 && probe.stderr.toString().includes('not a git repository')) return false;
  if (probe.status === 1) return false;
  expect(probe.status).toBe(0);
  return true;
}

const show = (revision: string, path: string) =>
  execFileSync('git', ['show', `${revision}:${path}`], { encoding: 'utf8' });
const digest = (scenario: unknown) => createHash('sha256').update(JSON.stringify(scenario)).digest('hex');

// The purpose answer corrects a claim about readiness. The original pin
// still protects the historical base. Pin the entire revised shape too.
const correctedPurpose = 'd4a3382da34d2a1083c52e7423d0d411ba96cff975c57563317831f4d6fc3379';
describe('lesson-text scenario invariants', () => {
  const hasBase = hasRevision(base);
  const hasHead = hasRevision('HEAD');

  it.each(Object.entries(baseDigests))('%s preserves the reviewed non-prose data', (id, expected) => {
    const path = `${directory}/${id}.scenario.json`;
    const original = hasBase ? withoutProse(show(base, path)) : undefined;
    if (original) expect(digest(original)).toBe(expected);

    const disk = withoutProse(readFileSync(path, 'utf8'));
    if (id === 'order-to-cash-discovery') expect(digest(disk)).toBe(correctedPurpose);
    const candidates = hasHead ? [withoutProse(show('HEAD', path)), disk] : [disk];
    for (const candidate of candidates) {
      if (id === 'order-to-cash-discovery' && digest(candidate) === correctedPurpose) continue;
      if (original) expect(candidate).toStrictEqual(original);
      else expect(digest(candidate)).toBe(expected);
    }
  });
});
