// Guided-practice D maintainer appendix: the 17 legacy v1 verification events ported from the source-checkout tutorial
// simulator supplied in the lineage reference. It runs the real approval,
// attestation, validation, export and freshness functions against bundled synthetic assets and a fixture-only in-memory
// ReviewsApi. The only envelope it ever parses is the one `runLegacyEventOutcome` just exported in memory: callers pass
// an allowlisted event ID, never an envelope, path, coordinate, token or file. It returns only a closed freshness verdict.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { ApproverRegistrySchema, REGISTRY_PATH } from '../approvals';
import { deriveAttestations, type ReviewsApi } from '../attestations';
import { assertFresh } from '../freshness';
import { validateBlueprint } from '../validate';
import { exportBlueprint } from '../export/exportBlueprint';
import { BlueprintExportSchema } from '../export/exportSchema';
import { BlueprintSpecSchema } from '../schema/blueprintSpec';

export const LEGACY_EVENTS = ['clean', 'author', 'role', 'old-review', 'two-approvers', 'withdrawn', 'stale-head', 'stale-content', 'missing', 'removed', 'renamed-out', 'unavailable', 'invalid-path', 'fork', 'merged-content', 'merged-revocation', 'open-base-tip-revocation'] as const;
export type LegacyEvent = typeof LEGACY_EVENTS[number];
export const LEGACY_VERDICTS = ['fresh', 'not_executable', 'verification_stale', 'blueprint_not_in_pull', 'verification_unavailable', 'usage_error'] as const;
export type LegacyVerdict = typeof LEGACY_VERDICTS[number];
export const LEGACY_VERDICT_TEXT: Record<LegacyVerdict, string> = {
  fresh: 'fresh: the consumer may use the returned spec',
  not_executable: 'not_executable: current eligibility fails',
  verification_stale: 'verification_stale: the recorded envelope no longer matches',
  blueprint_not_in_pull: 'blueprint_not_in_pull: the Blueprint is not in the pull request',
  verification_unavailable: 'verification_unavailable: fail closed',
  usage_error: 'usage_error: the request itself is invalid',
};
/** Titles and explanations carried over from the legacy simulator (fixed text). */
export const LEGACY_EXPLANATIONS: Record<LegacyEvent, { title: string; explanation: string }> = {
  clean: { title: 'Clean approval of current content', explanation: 'The real verification code accepted fixture approvals and fresh synthetic content; this is not the trusted CI verifier and grants no live authorization.' },
  author: { title: 'The pull request author approves', explanation: 'The PR author is excluded even if active, registered and holding an approver role.' },
  role: { title: 'A reviewer without an approver role', explanation: 'An active registered reviewer without a requested role contributes no eligible attestation.' },
  'old-review': { title: 'Approval of an older commit', explanation: 'Approval must name the current head; approval of an older commit does not count.' },
  'two-approvers': { title: 'Two distinct approvers required', explanation: 'Two distinct eligible synthetic principals satisfy the two-approver policy. The extra principal exists in memory only.' },
  withdrawn: { title: 'A later review requests changes', explanation: 'The later review changes the review state. The saved verification envelope is now stale and cannot authorize execution.' },
  'stale-head': { title: 'The head commit moved', explanation: 'The live synthetic head differs from the recorded envelope head.' },
  'stale-content': { title: 'The content changed', explanation: 'Fetched content does not match the original sorted-key content hash.' },
  missing: { title: 'The Blueprint is not in the changed files', explanation: 'The configured Blueprint is absent from the changed-file list.' },
  removed: { title: 'The Blueprint file was removed', explanation: 'Removed files do not yield an executable Blueprint.' },
  'renamed-out': { title: 'The Blueprint was renamed out of the namespace', explanation: 'The old Blueprint path is absent after rename out of the namespace. A no-Blueprint status success is not an envelope.' },
  unavailable: { title: 'The review API is unavailable', explanation: 'Verification cannot be completed. Fail closed; do not fall back to cached approval.' },
  'invalid-path': { title: 'An invalid spec path is requested', explanation: 'Invalid specPath is a usage exception, distinct from returned freshness failures.' },
  fork: { title: 'The head repository is a fork', explanation: 'The consumer rejects a head repository other than its configured repository. The producer also rejects Blueprint-bearing forks.' },
  'merged-content': { title: 'Merged, but the canonical content differs', explanation: 'Merged consumption requires approved content to match the current canonical branch content.' },
  'merged-revocation': { title: 'Merged, and the approver was revoked', explanation: 'Merged consumption applies the current canonical registry; a revoked reviewer stops counting.' },
  'open-base-tip-revocation': { title: 'Open, revoked only at the newer base tip', explanation: 'Open consumption uses recorded base.sha. A revocation only at the newer base tip is not detected by this policy.' },
};
export const LEGACY_ASSET_FILES = { registry: 'approvers.json', spec: 'order-to-cash.v1.json' } as const;

/** The approvals exercise spec: the bundled synthetic Blueprint with validated evidence (the legacy `scenario('approvals')`). */
function readLegacyAsset(name: typeof LEGACY_ASSET_FILES[keyof typeof LEGACY_ASSET_FILES]): unknown {
  const file = path.join(__dirname, 'assets', 'legacy', name);
  if (fs.statSync(file).size > 96 * 1024) throw new Error('legacy asset too large');
  const bytes = fs.readFileSync(file);
  if (bytes.length > 96 * 1024) throw new Error('legacy asset too large');
  return JSON.parse(bytes.toString('utf8'));
}
function approvalsSpec() {
  const spec = BlueprintSpecSchema.parse(readLegacyAsset(LEGACY_ASSET_FILES.spec));
  spec.architecture.summary = 'Proposed engagement: observe source and target, reconcile discrepancies and review proposed corrections. Blueprint Factory produces specifications, not writes.';
  spec.metadata.evidenceLevel = 'validated'; spec.systems.forEach(s => { s.evidenceLevel = 2; });
  return spec;
}

export interface LegacyOutcome { freshness: LegacyVerdict; executable: boolean; initialEligibility: boolean; reasons: string[] }

/** Closed, synthetic producer status. A success with no Blueprint never grants consumption authority. */
export function runLegacyStatus(event: LegacyEvent) {
  if (arguments.length !== 1 || !(LEGACY_EVENTS as readonly string[]).includes(event)) throw new Error('unknown legacy event');
  const absent = ['missing', 'removed', 'renamed-out'].includes(event);
  return { mode: 'fixture_only' as const, state: absent ? 'success' : 'blueprint_present', reason: absent ? 'no_blueprint' : 'requires_verification', executable: false as const };
}

export async function runLegacyEventOutcome(event: LegacyEvent): Promise<LegacyOutcome> {
  if (arguments.length !== 1) throw new Error('legacy simulation accepts an event ID only');
  if (!(LEGACY_EVENTS as readonly string[]).includes(event)) throw new Error('unknown legacy event');
  const spec = approvalsSpec();
  const registry = ApproverRegistrySchema.parse(readLegacyAsset(LEGACY_ASSET_FILES.registry));
  const owner = 'tutorial-fixture'; const repo = 'blueprint-fixture'; const pullNumber = 1;
  const specPath = ['docs', 'blueprints', 'tutorial-fixture.json'].join('/'); // synthetic API coordinates, not a repository file
  const head = 'a'.repeat(40); const base = 'b'.repeat(40); const canonical = 'c'.repeat(40);
  const pull: Awaited<ReturnType<ReviewsApi['getPull']>> = { user: { login: 'consultant-fixture-gh' }, state: 'open', merged: false, head: { sha: head, repo: { full_name: `${owner}/${repo}` } }, base: { sha: base, ref: 'Working-Branch' } };
  const reviews: Awaited<ReturnType<ReviewsApi['listReviews']>> = [{ id: 1, state: 'APPROVED', commit_id: head, submitted_at: '2026-09-15T00:00:00Z', user: { login: 'reviewer-fixture-gh' } }];
  if (event === 'author') pull.user.login = 'reviewer-fixture-gh';
  const reviewer = registry.approvers.find(p => p.id === 'reviewer-fixture');
  if (!reviewer) throw new Error('bundled approver asset is missing reviewer-fixture');
  if (event === 'role') reviewer.roles = ['requester'];
  if (event === 'old-review') reviews[0].commit_id = 'd'.repeat(40);
  if (event === 'two-approvers') {
    spec.approvals.requiredApprovers = 2;
    registry.approvers.push({ id: 'second-fixture', githubLogin: 'second-fixture-gh', roles: ['approver'], active: true });
    reviews.push({ ...reviews[0], id: 2, user: { login: 'second-fixture-gh' } });
  }
  const initialRegistryBytes = JSON.stringify(registry);
  let currentRegistryBytes = initialRegistryBytes;
  let specBytes = JSON.stringify(spec); let canonicalBytes = specBytes;
  let files = [{ filename: specPath, status: 'modified' }]; let unavailable = false;
  const api: ReviewsApi = { // fixture-only: every answer comes from the in-memory synthetic state above
    getPull: async () => { if (unavailable) throw new Error('synthetic unavailable API'); return structuredClone(pull); },
    listReviews: async () => structuredClone(reviews), listFiles: async () => structuredClone(files), getBranchHead: async () => canonical,
    getFileAtRef: async (file, ref) => {
      if (file === REGISTRY_PATH) return ref === base ? initialRegistryBytes : currentRegistryBytes;
      if (file === specPath) return ref === canonical ? canonicalBytes : specBytes;
      throw new Error('Unknown synthetic blob');
    },
  };
  const derived = await deriveAttestations({ owner, repo, pullNumber, headSha: head, registry, spec, api });
  const initial = await validateBlueprint(spec, { registry, attestations: derived.attestations });
  // The in-memory envelope: produced here by the real exporter and parsed immediately; never read from a request or file.
  const envelope = BlueprintExportSchema.parse(JSON.parse(exportBlueprint(spec, initial, derived.attestations.items, {
    contentHash: initial.hash ?? '', headSha: head, reviewStateHash: derived.reviewStateHash,
    registryHash: createHash('sha256').update(initialRegistryBytes).digest('hex'), derivedAt: '2026-09-15T00:00:00.000Z',
  }, { owner, repo, pullNumber, path: specPath })['blueprint.export.json']));
  if (event === 'withdrawn') reviews.push({ ...reviews[0], id: 3, state: 'CHANGES_REQUESTED', submitted_at: '2026-09-15T01:00:00Z' });
  if (event === 'stale-head') pull.head.sha = 'e'.repeat(40);
  if (event === 'stale-content') specBytes = JSON.stringify({ ...spec, metadata: { ...spec.metadata, name: 'Changed fixture' } });
  if (event === 'missing') files = [];
  if (event === 'removed') files[0].status = 'removed';
  if (event === 'renamed-out') files = [{ filename: ['docs', 'elsewhere.json'].join('/'), status: 'renamed' }];
  if (event === 'unavailable') unavailable = true;
  if (event === 'fork') pull.head.repo = { full_name: 'external/fork-fixture' };
  if (event.startsWith('merged-')) { pull.state = 'closed'; pull.merged = true; }
  if (event === 'merged-content') canonicalBytes = JSON.stringify({ ...spec, metadata: { ...spec.metadata, name: 'Canonical changed' } });
  if (['merged-revocation', 'open-base-tip-revocation'].includes(event)) {
    registry.approvers.forEach(p => { p.active = false; }); currentRegistryBytes = JSON.stringify(registry);
  }
  let verdict: string; let executable = false; let reasons: string[] = [];
  try {
    const fresh = await assertFresh(envelope, { owner, repo, pullNumber, specPath: event === 'invalid-path' ? 'outside.json' : specPath, api });
    verdict = 'reason' in fresh ? fresh.reason : 'fresh';
    executable = fresh.executable;
    if ('reason' in fresh && fresh.reason === 'not_executable') reasons = [...fresh.reasons];
  } catch (error) {
    if (event !== 'invalid-path') throw error;
    verdict = 'usage_error'; reasons = [error instanceof Error ? error.message : String(error)];
  }
  if (!(LEGACY_VERDICTS as readonly string[]).includes(verdict)) throw new Error('legacy verdict outside its vocabulary');
  return { freshness: verdict as LegacyVerdict, executable, initialEligibility: initial.executable, reasons };
}

/** Compatibility helper: never accepts an asset directory or envelope. */
export async function runLegacyEvent(event: LegacyEvent): Promise<LegacyVerdict> {
  if (arguments.length !== 1) throw new Error('legacy simulation accepts an event ID only');
  return (await runLegacyEventOutcome(event)).freshness;
}
