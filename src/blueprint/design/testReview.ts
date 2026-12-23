import { commitMutation, defaultAuthoringDeps, RESERVED_SOURCE_REF_PREFIXES, type AuthoringDeps, type EditResult } from '../engagement/authoring';
import type { EngagementDocument } from '../engagement/document';
import { MAX_DOCUMENT_BYTES } from '../engagement/bounds';
import { measureSavedBytes } from '../engagement/documentBounds';
import { mappingDesignDigest, type TechnicalCheckResult } from '../engagement/readiness';

const REVIEW_PREFIX = RESERVED_SOURCE_REF_PREFIXES[0];
const SAVED_AT_PROBE = '2000-01-01T00:00:00.000Z';
export const TEST_REVIEW_LIMITATIONS = 'Operator-recorded review of synthetic golden cases that passed at the stated design digest. It does not authenticate the reviewer, prove live vendor compatibility, or show that the current design still passes.';
export type ReviewStatus = 'none' | 'current' | 'stale';

/** The host supplies its current session check; this is outside the generic edit union. */
export function recordMappingTestReview(
  doc: EngagementDocument,
  expectedRevision: number,
  input: { mappingId: string; reviewerRole: string; statement: string },
  check: TechnicalCheckResult,
  deps: AuthoringDeps = defaultAuthoringDeps,
): EditResult {
  const reject = (message: string): EditResult => ({ ok: false, code: 'rejected', message, currentRevision: doc.revision.number });
  if (expectedRevision !== doc.revision.number) return { ok: false, code: 'stale_revision', message: `expected revision ${expectedRevision}, current is ${doc.revision.number}`, currentRevision: doc.revision.number };
  // Review is an ordinary bounded mutation, never an oversized-document repair.
  const original = measureSavedBytes(doc, SAVED_AT_PROBE);
  if (original.status === 'invalid_or_traversal_limit') return reject('repair_measurement_unavailable');
  if (original.status === 'byte_limit_exceeded' || original.bytes > MAX_DOCUMENT_BYTES) return reject('document_too_large');
  const mapping = doc.technical.mappings.find(m => m.id === input.mappingId);
  if (!mapping || mapping.status !== 'active' || mapping.testsApplicability !== 'applicable' || !mapping.goldenCases.length) return reject('mapping must be active with applicable golden cases');
  const digest = mappingDesignDigest(mapping);
  if (check.coveredDesignDigest !== digest) return reject('stale_check');
  if (check.ok !== true || check.goldenPassed !== mapping.goldenCases.length || check.goldenTotal !== mapping.goldenCases.length) return reject('all current golden cases must pass');
  if (typeof input.reviewerRole !== 'string' || !input.reviewerRole.trim() || typeof input.statement !== 'string' || !input.statement.trim()) return reject('reviewer role and statement must be nonblank');
  const observedAt = deps.now();
  const candidate = structuredClone(doc);
  const evidenceId = deps.newId('ev');
  candidate.evidence.push({ id: evidenceId, status: 'active', label: 'synthetic_test', statement: `Golden cases reviewed by ${input.reviewerRole}: ${input.statement}`, sourceRef: `${REVIEW_PREFIX}v1:${digest}`, observedAt, environment: 'synthetic workbench', limitations: TEST_REVIEW_LIMITATIONS });
  candidate.links.push({ id: deps.newId('link'), kind: 'evidenced_by', from: { type: 'mapping', id: mapping.id }, to: { type: 'evidence', id: evidenceId } });
  return commitMutation(doc, candidate, { newId: prefix => deps.newId(prefix), now: () => observedAt });
}

/** Status describes a recorded digest, never a fresh technical-test result. */
export function mappingTestReviewStatus(doc: EngagementDocument, mappingId: string): ReviewStatus {
  const mapping = doc.technical.mappings.find(m => m.id === mappingId);
  if (!mapping) return 'none';
  const ids = new Set(doc.links.filter(link => link.kind === 'evidenced_by' && link.from.type === 'mapping' && link.from.id === mappingId && link.to.type === 'evidence').map(link => link.to.id));
  const reviews = doc.evidence.filter(e => e.status === 'active' && ids.has(e.id) && e.sourceRef?.startsWith(REVIEW_PREFIX));
  if (!reviews.length) return 'none';
  const current = `${REVIEW_PREFIX}v1:${mappingDesignDigest(mapping)}`;
  return reviews.some(e => e.sourceRef === current) ? 'current' : 'stale';
}
