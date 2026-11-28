import { createHash } from 'node:crypto';
import { contentHash } from './v1ContentHash';
import type { ApproverRegistry, Attestation } from './approvals';
import type { BlueprintSpec } from './schema/blueprintSpec';
export class HeadMovedError extends Error { constructor(public readonly asked: string, public readonly live: string) { super(`head moved: asked ${asked}, live ${live}`); } }
export interface ReviewsApi {
  getPull(): Promise<{ user: { login: string }; state: 'open' | 'closed'; merged: boolean; head: { sha: string; repo?: { full_name: string } | null }; base: { sha: string; ref: string } }>;
  getBranchHead(branch: string): Promise<string>; // GET /repos/{o}/{r}/branches/{branch} → commit.sha
  getFileAtRef(path: string, ref: string): Promise<string>; // GET /repos/{o}/{r}/contents/{path}?ref=<sha> with Accept: application/vnd.github.raw+json (raw bytes, no 1 MB base64 ceiling; above the API's 100 MB raw limit the call fails and the caller fails closed)
  listReviews(): Promise<{ id: number; state: string; commit_id: string; submitted_at: string; user: { login: string } }[]>;
  listFiles(): Promise<{ filename: string; status: string }[]>; // GET /repos/{o}/{r}/pulls/{n}/files, paginated
}
export interface VerifiedAttestations { readonly items: readonly Attestation[] }
const VERIFIED = new WeakSet<object>(); // module-private: the only registration is inside deriveAttestations
export function isVerified(x: unknown): x is VerifiedAttestations { return typeof x === 'object' && x !== null && VERIFIED.has(x); }
const DECISIVE = new Set(['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED']);
export async function deriveAttestations(args: { owner: string; repo: string; pullNumber: number; headSha: string; registry: ApproverRegistry; spec: BlueprintSpec; api: ReviewsApi }) {
  const { pullNumber, headSha, registry, spec, api } = args;
  const pull = await api.getPull(); if (pull.head.sha !== headSha) throw new HeadMovedError(headSha, pull.head.sha); // never derive for a head that is no longer live
  const authorLogin = pull.user.login; const issues: string[] = []; const hash = contentHash(spec);
  // GitHub returns reviews chronologically; a CHANGES_REQUESTED after an APPROVED blocks until a later APPROVED. Keep each login's latest decisive review.
  const latest = new Map<string, { id: number; state: string; commit_id: string; submitted_at: string }>();
  const reviews = await api.listReviews();
  const after = await api.getPull(); if (after.head.sha !== headSha) throw new HeadMovedError(headSha, after.head.sha); // the reviews were read while the head was headSha at both bounds
  const reviewStateHash = createHash('sha256').update(JSON.stringify(reviews.map(r => [String(r.id), r.state, r.commit_id, r.user.login, r.submitted_at]).sort())).digest('hex'); // every review read, not only the decisive ones
  const ordered = [...reviews].sort((a, b) => a.submitted_at.localeCompare(b.submitted_at) || a.id - b.id); // never trust page order
  for (const review of ordered) if (DECISIVE.has(review.state)) latest.set(review.user.login, review);
  const items: Attestation[] = [];
  for (const [login, review] of latest) {
    if (review.state !== 'APPROVED' || review.commit_id !== headSha) continue; // an approval of an earlier commit never counts
    const entry = registry.approvers.find(p => p.active && p.githubLogin === login);
    if (!entry) continue;
    if (login === authorLogin) { issues.push(`author_cannot_attest: ${login}`); continue; }
    const role = spec.approvals.roles.find(r => entry.roles.includes(r)); if (!role) continue;
    items.push({ approver: entry.id, role, hash, at: review.submitted_at, source: 'github_review', reviewId: String(review.id), pullNumber });
  }
  const attestations: VerifiedAttestations = Object.freeze({ items: Object.freeze(items.map(i => Object.freeze(i))) }); // AC-04: each item frozen, so a strict-mode write to it throws
  VERIFIED.add(attestations);
  return { attestations, authorLogin, issues, reviewStateHash };
}
