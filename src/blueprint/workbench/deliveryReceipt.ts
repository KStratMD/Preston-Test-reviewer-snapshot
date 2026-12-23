import { createHash } from 'node:crypto';
import { z } from 'zod';
import { acceptanceState, coveredDigest, latestBaseline } from '../engagement/baselines';
import { MAX_DOCUMENT_BYTES } from '../engagement/bounds';
import { digestCanonical } from '../engagement/canonical';
import type { DeliveryAssessment, DeliveryReason, DeliveryState } from '../engagement/deliveryAssessment';
import type { AcceptanceRecord, BaselineRecord, EngagementDocument } from '../engagement/document';
import { verifyPackageForAcceptance, type PackageVerificationResult } from '../engagement/packages/custody';
import { audienceProjectionDigest, projectBaseline } from '../engagement/packages/projection';
import { checkRawJsonKeys } from '../engagement/rawJson';
import { deriveReadiness } from '../engagement/readiness';
import { readBoundedZip } from '../discovery/extraction/zipBounds';

/**
 * Private companion records that tie one issued ZIP to one recorded response. They live beside the private master, never
 * inside it and never in a client file. Names are assertions that a person typed: nothing here proves who prepared,
 * reviewed or answered, and replacing both the files and the typed reference cannot be detected.
 */
export const MAX_RECEIPT_BYTES = 64 * 1024;

const Sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const Reference = z.string().max(2000).refine(value => value.trim().length > 0);
const RecordedText = z.string().max(20000).refine(value => value.trim().length > 0);
const CalendarDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const time = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(value);
});
/** A calendar day ends last at UTC-12, so a day is before the package only once it has ended everywhere. */
const beforePackage = (date: string, generatedAt: string): boolean => Date.parse(`${date}T00:00:00.000Z`) + 36 * 60 * 60 * 1000 < Date.parse(generatedAt);
/** A typed calendar date may run one day ahead of the UTC clock, never more. */
const afterRecording = (date: string, recordedAt: string): boolean => Date.parse(`${date}T00:00:00.000Z`) > Date.parse(recordedAt) + 24 * 60 * 60 * 1000;
const samePerson = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

const IssueReceiptSchema = z.object({
  receiptVersion: z.literal(1),
  kind: z.literal('issue'),
  engagementId: z.string().min(1).max(64),
  baselineId: z.string().min(1).max(64),
  baselineDigest: Sha256,
  baselineRef: z.string().min(1).max(64),
  audience: z.literal('external_review'),
  projectionDigest: Sha256,
  packageId: z.string().regex(/^pkg_[a-f0-9]{8,32}$/),
  /** Copied from the manifest, so an answer recorded before this package existed cannot be tied to it. */
  packageGeneratedAt: z.iso.datetime(),
  zipSha256: Sha256,
  manifestSha256: Sha256,
  preparerRef: Reference,
  reviewerRef: Reference,
  reviewDate: CalendarDate,
  deliveryRef: Reference,
}).strict().refine(value => !samePerson(value.preparerRef, value.reviewerRef));
export type IssueReceipt = z.infer<typeof IssueReceiptSchema>;

const ResponseReceiptSchema = z.object({
  receiptVersion: z.literal(1),
  kind: z.literal('response'),
  issueReceiptSha256: Sha256,
  acceptanceId: z.string().min(1).max(64),
  actorRole: RecordedText,
  actorRef: RecordedText,
  responseDate: CalendarDate,
  disposition: z.enum(['accepted', 'accepted_with_conditions', 'rejected']),
  sourceRef: RecordedText,
}).strict();
export type ResponseReceipt = z.infer<typeof ResponseReceiptSchema>;

export interface DeliveryEvidence {
  issueReceipt?: string;
  responseReceipt?: string;
  zipBase64?: string;
  manifestJson?: string;
  /** Typed by a person from the sent message or ticket, not read from the receipt. */
  confirmedDeliveryRef?: string;
}
type Refused<Code extends string> = { ok: false; code: Code };
export type PrepareIssueResult = { ok: true; receipt: IssueReceipt }
  | Refused<'invalid_input' | 'invalid_review_date' | 'same_reviewer' | 'baseline_mismatch' | 'draft_changed_since_baseline' | 'newer_baseline' | 'not_ready_for_review' | 'package_audience_mismatch' | 'package_integrity_mismatch'>;

const sha256 = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex');

/** Digest of the receipt's content, so saving it with other spacing or key order does not break the link. */
export const receiptDigest = (receipt: IssueReceipt): string => digestCanonical(receipt);

function parseReceipt<T>(raw: string, schema: z.ZodType<T>): T | undefined {
  if (Buffer.byteLength(raw, 'utf8') > MAX_RECEIPT_BYTES) return undefined;
  try {
    checkRawJsonKeys(raw);
    const parsed = schema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch { return undefined; }
}
export const serializeReceipt = (receipt: IssueReceipt | ResponseReceipt): string => `${JSON.stringify(receipt, null, 2)}\n`;
export const parseIssueReceipt = (raw: string): IssueReceipt | undefined => parseReceipt(raw, IssueReceiptSchema);

type VerifiedZip = { packageId: string; packageGeneratedAt: string; projectionDigest: string; zipSha256: string; manifestSha256: string };
/** Verifies the ZIP against the baseline, then hashes the same bytes. */
async function verifyZip(doc: EngagementDocument, baselineId: string, zipBase64: string): Promise<VerifiedZip | Refused<Extract<PackageVerificationResult, { ok: false }>['code']>> {
  const verified = await verifyPackageForAcceptance(doc, baselineId, 'external_review', { kind: 'zip', zipBase64 });
  if (verified.ok === false) return { ok: false, code: verified.code };
  const bytes = Buffer.from(zipBase64, 'base64');
  const unzipped = await readBoundedZip(bytes, name => name === 'package-manifest.json', { maxEntries: 5, maxEntryExpandedBytes: MAX_DOCUMENT_BYTES, maxArchiveExpandedBytes: MAX_DOCUMENT_BYTES });
  const manifest = unzipped.ok ? unzipped.parts.get('package-manifest.json') : undefined;
  if (!manifest) return { ok: false, code: 'package_integrity_mismatch' };
  return { packageId: verified.manifest.packageId, packageGeneratedAt: verified.manifest.generatedAt, projectionDigest: verified.audienceDigest, zipSha256: sha256(bytes), manifestSha256: sha256(manifest) };
}

const audienceDigestFor = (doc: EngagementDocument) => (baselineId: string, audience: AcceptanceRecord['audience']): string | undefined => {
  const baseline = doc.history.baselines.find(item => item.id === baselineId);
  return baseline ? audienceProjectionDigest(projectBaseline(baseline, audience)) : undefined;
};

export interface PrepareIssueInput { baselineId: string; zipBase64: string; preparerRef: string; reviewerRef: string; reviewDate: string; deliveryRef: string; previewReviewed: true }

/** Makes the issue receipt for a formal delivery. Every gate is recomputed here; the only claim taken on trust is the typed names. */
export async function prepareIssue(doc: EngagementDocument, input: PrepareIssueInput, now: Date): Promise<PrepareIssueResult> {
  if (samePerson(input.preparerRef, input.reviewerRef)) return { ok: false, code: 'same_reviewer' };
  const named = [input.preparerRef, input.reviewerRef, input.deliveryRef].every(value => Reference.safeParse(value).success);
  if (input.previewReviewed !== true || !named || !CalendarDate.safeParse(input.reviewDate).success) return { ok: false, code: 'invalid_input' };
  if (afterRecording(input.reviewDate, now.toISOString())) return { ok: false, code: 'invalid_review_date' };
  const baseline = doc.history.baselines.find(item => item.id === input.baselineId);
  if (!baseline) return { ok: false, code: 'baseline_mismatch' };
  if (coveredDigest(doc) !== baseline.digest) return { ok: false, code: 'draft_changed_since_baseline' };
  if (latestBaseline(doc)?.id !== baseline.id) return { ok: false, code: 'newer_baseline' };
  if (deriveReadiness(doc, { audienceDigestFor: audienceDigestFor(doc) }).stages.business_review_ready.status !== 'met') return { ok: false, code: 'not_ready_for_review' };
  const zip = await verifyZip(doc, baseline.id, input.zipBase64);
  if ('ok' in zip) return zip;
  if (beforePackage(input.reviewDate, zip.packageGeneratedAt)) return { ok: false, code: 'invalid_review_date' };
  const receipt = IssueReceiptSchema.safeParse({
    receiptVersion: 1, kind: 'issue', engagementId: doc.engagementId, baselineId: baseline.id, baselineDigest: baseline.digest, baselineRef: baseline.externalRef,
    audience: 'external_review', ...zip,
    preparerRef: input.preparerRef, reviewerRef: input.reviewerRef, reviewDate: input.reviewDate, deliveryRef: input.deliveryRef,
  });
  return receipt.success ? { ok: true, receipt: receipt.data } : { ok: false, code: 'invalid_input' };
}

/** Reads the recorded row; it never adds one. Used right after a response is saved, and to rebuild a lost receipt. */
export function buildResponseReceipt(
  doc: EngagementDocument, issue: IssueReceipt, input: { acceptanceId: string; responseDate: string },
): { ok: true; receipt: ResponseReceipt } | Refused<'response_mismatch' | 'response_before_review' | 'response_predates_package' | 'date_after_recording' | 'invalid_response_date' | 'response_fields_missing' | 'receipt_too_large'> {
  const row = doc.history.acceptances.find(item => item.id === input.acceptanceId);
  if (!row || !rowMatchesIssue(row, issue)) return { ok: false, code: 'response_mismatch' };
  if (!CalendarDate.safeParse(input.responseDate).success) return { ok: false, code: 'invalid_response_date' };
  const receipt = ResponseReceiptSchema.safeParse({
    receiptVersion: 1, kind: 'response', issueReceiptSha256: receiptDigest(issue), acceptanceId: row.id,
    actorRole: row.actorRole, actorRef: row.actorRef, responseDate: input.responseDate, disposition: row.disposition, sourceRef: row.sourceRef,
  });
  if (!receipt.success) return { ok: false, code: 'response_fields_missing' };
  if (Buffer.byteLength(serializeReceipt(receipt.data), 'utf8') > MAX_RECEIPT_BYTES) return { ok: false, code: 'receipt_too_large' };
  const code = timingProblem(row, issue, input.responseDate);
  return code ? { ok: false, code } : { ok: true, receipt: receipt.data };
}
/** The typed dates are assertions, but they still have to fit between the package and the saved row. */
function timingProblem(row: AcceptanceRecord, issue: IssueReceipt, responseDate: string): 'response_predates_package' | 'response_before_review' | 'date_after_recording' | undefined {
  if (!(Date.parse(row.recordedAt) >= Date.parse(issue.packageGeneratedAt))) return 'response_predates_package';
  if (responseDate < issue.reviewDate) return 'response_before_review';
  // A genuine review date already rules this out. An issue receipt that was edited by hand may not.
  if (beforePackage(responseDate, issue.packageGeneratedAt)) return 'response_predates_package';
  // The response date is on or after the review date, so this bounds both.
  return afterRecording(responseDate, row.recordedAt) ? 'date_after_recording' : undefined;
}
const rowMatchesIssue = (row: AcceptanceRecord, issue: IssueReceipt): boolean =>
  row.baselineId === issue.baselineId && row.audience === 'external_review' && row.audienceDigest === issue.projectionDigest;

/** Recomputes the delivery state from the files supplied now. Nothing saved earlier counts as proof. */
export async function assessDelivery(doc: EngagementDocument, evidence: DeliveryEvidence): Promise<DeliveryAssessment> {
  const result = (state: DeliveryState, ...reasons: DeliveryReason[]): DeliveryAssessment => ({ state, reasons });
  if (evidence.issueReceipt === undefined) return result('unverified', 'issue_receipt_missing');
  const issue = parseIssueReceipt(evidence.issueReceipt);
  if (!issue) return result('unverified', 'issue_receipt_invalid');
  if (issue.engagementId !== doc.engagementId) return result('unverified', 'engagement_mismatch');
  const baseline: BaselineRecord | undefined = doc.history.baselines.find(item => item.id === issue.baselineId);
  if (!baseline || baseline.digest !== issue.baselineDigest || baseline.externalRef !== issue.baselineRef) return result('unverified', 'baseline_mismatch');

  // A response to an older baseline says nothing about the one frozen after it, even when the content is the same.
  const outdated = coveredDigest(doc) !== baseline.digest ? 'draft_changed_since_baseline' as const : latestBaseline(doc)?.id !== baseline.id ? 'newer_baseline' as const : undefined;

  if (evidence.zipBase64 === undefined) {
    if (evidence.manifestJson === undefined) return result('unverified', 'zip_missing');
    const manifest = await verifyPackageForAcceptance(doc, baseline.id, 'external_review', { kind: 'manifest', manifestJson: evidence.manifestJson });
    if (manifest.ok === false) return result('unverified', manifest.code);
    if (sha256(Buffer.from(evidence.manifestJson, 'utf8')) !== issue.manifestSha256) return result('stale', 'zip_differs_from_issue');
    return outdated ? result('stale', outdated) : result('manifest_only', 'zip_missing');
  }
  const zip = await verifyZip(doc, baseline.id, evidence.zipBase64);
  if ('ok' in zip) return result('unverified', zip.code);
  if (zip.zipSha256 !== issue.zipSha256 || zip.manifestSha256 !== issue.manifestSha256 || zip.packageId !== issue.packageId || zip.packageGeneratedAt !== issue.packageGeneratedAt || zip.projectionDigest !== issue.projectionDigest) return result('stale', 'zip_differs_from_issue');
  if (outdated) return result('stale', outdated);
  const issued = { baselineId: baseline.id, projectionDigest: zip.projectionDigest, packageId: zip.packageId };
  const verified = (state: DeliveryState, ...reasons: DeliveryReason[]): DeliveryAssessment => ({ state, reasons, issued });

  if (evidence.responseReceipt === undefined) return verified('zip_checked', 'response_receipt_missing');
  const response = parseReceipt(evidence.responseReceipt, ResponseReceiptSchema);
  if (!response) return verified('zip_checked', 'response_receipt_invalid');
  const row = doc.history.acceptances.find(item => item.id === response.acceptanceId);
  if (!row || response.issueReceiptSha256 !== receiptDigest(issue) || !rowMatchesIssue(row, issue)
    || row.actorRole !== response.actorRole || row.actorRef !== response.actorRef || row.sourceRef !== response.sourceRef || row.disposition !== response.disposition) return verified('zip_checked', 'response_mismatch');
  const timing = timingProblem(row, issue, response.responseDate);
  if (timing) return verified('zip_checked', timing);
  if (row.revokedAt) return result('stale', 'response_revoked');
  if (row.supersededById) return result('stale', 'response_superseded');
  if (row.disposition === 'rejected') return verified('response_recorded', 'response_rejected');

  const acceptance = acceptanceState(doc, baseline.id, audienceDigestFor(doc));
  // Only the row named by the receipt can qualify. A later row for either audience has to be dealt with first.
  if (acceptance.acceptanceId !== row.id && acceptance.reason !== 'conditional') return verified('response_recorded', 'later_response_recorded');
  if (!acceptance.current) return verified('response_recorded', acceptance.reason === 'conditional' ? 'conditions_open' : 'awaiting_reconfirmation');
  if (evidence.confirmedDeliveryRef === undefined || !evidence.confirmedDeliveryRef.trim()) return verified('response_recorded', 'delivery_not_confirmed');
  if (evidence.confirmedDeliveryRef.trim() !== issue.deliveryRef.trim()) return verified('response_recorded', 'delivery_reference_mismatch');
  return verified('current_external');
}
