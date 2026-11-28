import { createHash } from 'node:crypto';
import { canonicalize, digestCanonical, CANONICALIZATION_VERSION } from './canonical';
import type { EngagementDocument, BaselineRecord, AcceptanceRecord } from './document';
import { AttachmentDigestsSchema } from './document';
import { verifyV1Attachment } from './contract';
import { newExternalAlias, commitMutation, type AuthoringDeps, type EditResult } from './authoring';
export { deepFreeze } from './immutable';

export const PACKAGE_GENERATION_VERSION = 1;
export const ACCEPTANCE_LABEL = 'Recorded external acceptance — not authenticated by this application';

/** Substantive content only: no readiness, no digests of itself, no history, no revision/save bookkeeping, attachment bodies by digest. */
export function coveredContent(doc: EngagementDocument): Record<string, unknown> {
  const { format, engagementSchemaVersion, engagementId, context, discovery, scope, delivery, technical, evidence, decisions, links, capabilities } = doc;
  const attachmentDigests = doc.attachments.map(a => ({ id: a.id, kind: a.kind, sha256: a.sha256 }));
  return { format, engagementSchemaVersion, engagementId, context, discovery, scope, delivery, technical, evidence, decisions, links, capabilities, attachmentDigests };
}
export function coveredDigest(doc: EngagementDocument): string { return digestCanonical(coveredContent(doc)); }
export function latestBaseline(doc: EngagementDocument): BaselineRecord | undefined { return doc.history.baselines[doc.history.baselines.length - 1]; }

export type CreateBaselineResult = { ok: true; document: EngagementDocument; baseline: BaselineRecord } | Exclude<EditResult, { ok: true }>;
/** Freezes the current covered content into an immutable baseline; rejected atomically when document bounds (20 embedded, 5 MiB, 2,000 records) would be exceeded (Codex R7). */
export function createBaseline(doc: EngagementDocument, deps: AuthoringDeps): CreateBaselineResult {
  let covered: Record<string, unknown>; let digest: string;
  try { covered = structuredClone(coveredContent(doc)); digest = digestCanonical(covered); }
  catch (error) { return { ok: false, code: 'rejected', message: error instanceof Error ? error.message : 'covered content cannot be canonicalized', currentRevision: doc.revision.number }; }
  const baseline: BaselineRecord = { id: deps.newId('bl'), externalRef: newExternalAlias(), createdAt: deps.now(), profile: doc.context.profile, packageGenerationVersion: PACKAGE_GENERATION_VERSION, canonicalizationVersion: CANONICALIZATION_VERSION, digest, coveredContent: covered };
  const document = structuredClone(doc); document.history.baselines.push(baseline);
  const committed = commitMutation(doc, document, deps); // commitMutation deep-freezes every retained baseline and original (Codex R9)
  if (committed.ok === false) return committed;
  const stored = committed.document.history.baselines[committed.document.history.baselines.length - 1];
  return { ok: true, document: committed.document, baseline: stored };
}
export function verifyBaseline(baseline: BaselineRecord): { ok: boolean; expected: string; actual: string | null } {
  if (baseline.canonicalizationVersion !== CANONICALIZATION_VERSION) return { ok: false, expected: baseline.digest, actual: null };
  try { const actual = createHash('sha256').update(canonicalize(baseline.coveredContent), 'utf8').digest('hex'); return { ok: actual === baseline.digest, expected: baseline.digest, actual }; }
  catch { return { ok: false, expected: baseline.digest, actual: null }; }
}

/** A frozen attachment reference has one current match, whose body and frozen
 * findings still verify. Later originals need not occur in an older baseline.
 */
export function verifyBaselineAttachments(baseline: BaselineRecord, attachments: EngagementDocument['attachments']): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  try {
    const covered = baseline.coveredContent;
    const schema = AttachmentDigestsSchema.safeParse(covered && typeof covered === 'object' ? (covered as Record<string, unknown>).attachmentDigests : undefined);
    if (!schema.success) return { ok: false, errors: [`baseline ${baseline.id} attachment references are invalid`] };
    const ids = new Set<string>(); const current = new Set<string>();
    for (const a of attachments) { if (current.has(a.id)) errors.push(`duplicate current attachment id ${a.id}`); current.add(a.id); }
    for (const recorded of schema.data) {
      if (ids.has(recorded.id)) errors.push(`baseline ${baseline.id} has duplicate attachment id ${recorded.id}`);
      ids.add(recorded.id);
      const matches = attachments.filter(a => a.id === recorded.id);
      if (matches.length !== 1 || matches[0].kind !== recorded.kind || matches[0].sha256 !== recorded.sha256) { errors.push(`baseline ${baseline.id} attachment ${recorded.id} has no unique matching original`); continue; }
      errors.push(...verifyV1Attachment(matches[0]).errors);
    }
  } catch { errors.push('baseline attachment association cannot be verified'); }
  return { ok: errors.length === 0, errors };
}

export interface AcceptanceInput { baselineId: string; audience: AcceptanceRecord['audience']; audienceDigest: string; actorRole: string; actorRef: string; sourceRef: string; disposition: AcceptanceRecord['disposition']; conditions: { statement: string }[]; supersedes?: string }
const hasOpenConditions = (review: AcceptanceRecord): boolean => review.disposition === 'accepted_with_conditions' && review.conditions.some(c => !c.disposition?.statement.trim());
export function recordAcceptance(doc: EngagementDocument, entry: AcceptanceInput, deps: AuthoringDeps): EditResult {
  const reject = (message: string): EditResult => ({ ok: false, code: 'rejected', message, currentRevision: doc.revision.number });
  if (!doc.history.baselines.some(b => b.id === entry.baselineId)) return reject('external review can be recorded only against an existing baseline');
  if (entry.disposition === 'accepted_with_conditions' && entry.conditions.length === 0) return reject('conditional acceptance requires at least one condition');
  if (entry.disposition === 'accepted' && entry.conditions.length > 0) return reject('unconditional acceptance cannot carry conditions');
  if (entry.disposition === 'accepted' && doc.history.acceptances.some(hasOpenConditions)) return reject('disposition every condition before recording unconditional reconfirmation');
  const document = structuredClone(doc);
  const recordedAt = deps.now();
  const reconfirmedAt = entry.disposition === 'accepted' && doc.history.acceptances.some(a => a.disposition === 'accepted_with_conditions') ? { reconfirmedAt: recordedAt } : {};
  const record: AcceptanceRecord = { id: deps.newId('acc'), baselineId: entry.baselineId, audience: entry.audience, audienceDigest: entry.audienceDigest, actorRole: entry.actorRole, actorRef: entry.actorRef, sourceRef: entry.sourceRef, recordedAt, disposition: entry.disposition, conditions: entry.conditions.map(c => ({ id: deps.newId('cond'), statement: c.statement })), ...reconfirmedAt, imported: false };
  if (entry.supersedes) { const prior = document.history.acceptances.find(a => a.id === entry.supersedes); if (!prior) return reject(`acceptance ${entry.supersedes} not found`); if (prior.baselineId !== entry.baselineId) return reject('a review can supersede only another review of the same baseline'); if (prior.supersededById) return reject(`acceptance ${entry.supersedes} is already superseded`); prior.supersededById = record.id; }
  document.history.acceptances.push(record);
  return commitMutation(doc, document, deps); // same schema/reference/bounds gate as every other mutation (Codex R7, R17)
}
export interface AcceptanceState { unconditional: boolean; current: boolean; reason?: 'no_baseline' | 'none_recorded' | 'rejected' | 'conditional' | 'awaiting_reconfirmation' | 'revoked_or_superseded' | 'audience_digest_unavailable' | 'audience_digest_mismatch' | 'draft_changed_since_baseline'; acceptanceId?: string }
/** Unconditional, unrevoked, unsuperseded acceptance of `baselineId` whose recomputed audience digest and the working draft's covered digest still match. */
export function acceptanceState(doc: EngagementDocument, baselineId: string, audienceDigestFor: (baselineId: string, audience: AcceptanceRecord['audience']) => string | undefined): AcceptanceState {
  const baseline = doc.history.baselines.find(b => b.id === baselineId);
  if (!baseline) return { unconditional: false, current: false, reason: 'no_baseline' };
  const entries = doc.history.acceptances.filter(a => a.baselineId === baselineId && !a.revokedAt && !a.supersededById);
  if (!entries.length) return { unconditional: false, current: false, reason: doc.history.acceptances.some(a => a.baselineId === baselineId) ? 'revoked_or_superseded' : 'none_recorded' };
  const latest = entries[entries.length - 1];
  if (latest.disposition === 'rejected') return { unconditional: false, current: false, reason: 'rejected', acceptanceId: latest.id };
  if (latest.disposition === 'accepted_with_conditions') return { unconditional: false, current: false, reason: hasOpenConditions(latest) ? 'conditional' : 'awaiting_reconfirmation', acceptanceId: latest.id };
  if (latest.conditions.length) return { unconditional: false, current: false, reason: 'conditional', acceptanceId: latest.id }; // fail closed on malformed direct callers
  // Same-baseline conditions persist; earlier conditions on other baselines also precede this reconfirmation.
  // Array order, not untrusted imported timestamps, establishes that relationship.
  const latestIndex = doc.history.acceptances.indexOf(latest);
  const relevant = doc.history.acceptances.map((review, index) => ({ review, index })).filter(({ review, index }) => review.disposition === 'accepted_with_conditions' && (review.baselineId === baselineId || index < latestIndex));
  const unresolved = relevant.find(({ review }) => hasOpenConditions(review));
  if (unresolved) return { unconditional: false, current: false, reason: 'conditional', acceptanceId: unresolved.review.id };
  // A later same-baseline conditional review cannot revive an older acceptance after disposition/revocation.
  // An accepted row after a conditional review needs a marker written when acceptance was explicitly recorded.
  if (relevant.some(({ index }) => index > latestIndex) || (relevant.length > 0 && !latest.reconfirmedAt?.trim())) return { unconditional: false, current: false, reason: 'awaiting_reconfirmation', acceptanceId: latest.id };
  const expected = audienceDigestFor(baselineId, latest.audience);
  if (!expected) return { unconditional: true, current: false, reason: 'audience_digest_unavailable', acceptanceId: latest.id };
  if (expected !== latest.audienceDigest) return { unconditional: true, current: false, reason: 'audience_digest_mismatch', acceptanceId: latest.id };
  if (coveredDigest(doc) !== baseline.digest) return { unconditional: true, current: false, reason: 'draft_changed_since_baseline', acceptanceId: latest.id };
  return { unconditional: true, current: true, acceptanceId: latest.id };
}
