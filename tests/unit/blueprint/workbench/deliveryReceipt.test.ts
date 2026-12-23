import { applyEdit } from '../../../../src/blueprint/engagement/authoring';
import { coveredDigest, createBaseline, recordAcceptance, type AcceptanceInput } from '../../../../src/blueprint/engagement/baselines';
import type { EngagementDocument } from '../../../../src/blueprint/engagement/document';
import { buildStoredZip } from '../../../../src/blueprint/engagement/packages/custody';
import { generatePackage } from '../../../../src/blueprint/engagement/packages/generate';
import { deriveReadiness } from '../../../../src/blueprint/engagement/readiness';
import {
  assessDelivery, buildResponseReceipt, prepareIssue, receiptDigest, type DeliveryEvidence, type IssueReceipt, type ResponseReceipt,
} from '../../../../src/blueprint/workbench/deliveryReceipt';
import { syntheticEngagement, T0 } from '../engagement/fixtures';

let nextId = 0;
const deps = { now: () => T0, newId: (prefix: string) => `${prefix}_${(++nextId + 0xabc0).toString(16).padStart(8, '0')}` };

/** Responses are recorded months after the package is generated, as in real use. */
const RECORDED_AT = '2026-12-11T15:00:00.000Z';

function ok<T extends { ok: boolean }>(result: T): Extract<T, { ok: true }> {
  if (!result.ok) throw new Error(JSON.stringify(result));
  return result as Extract<T, { ok: true }>;
}
/** A shared, review-ready engagement with one frozen baseline. */
function ready() {
  const doc = syntheticEngagement();
  const resolved = applyEdit(doc, doc.revision.number, { op: 'resolve_contradiction', contradictionId: doc.discovery.contradictions[0].id, decision: { statement: 'ERP owns customer', rationale: 'billing accountability', responsibleRole: 'engagement_lead', selectedValue: 'erp' }, affectedLinks: [] }, deps);
  if (resolved.ok === false) throw new Error(resolved.message);
  return structuredClone(resolved.document);
}
function frozen() {
  const doc = ready();
  const result = ok(createBaseline(doc, deps) as never) as unknown as { document: EngagementDocument; baseline: EngagementDocument['history']['baselines'][number] };
  return { doc: result.document, baselineId: result.baseline.id };
}
const zipFor = (doc: EngagementDocument, baselineId: string, audience: 'external_review' | 'internal_full' = 'external_review', packageId = 'pkg_00000001', generatedAt = T0) =>
  buildStoredZip(generatePackage(doc, baselineId, audience, { generatedAt, packageId }).artifacts).toString('base64');
/** Time zones can put the package a calendar day ahead of the reviewer, so the refused date is two days earlier. */
const T0_DAY_BEFORE = new Date(Date.parse(T0) - 2 * 86_400_000).toISOString().slice(0, 10);
const NOW = new Date('2026-12-12T12:00:00.000Z');
const issueInput = { preparerRef: 'preparer-1', reviewerRef: 'reviewer-2', reviewDate: '2026-12-10', deliveryRef: 'mail thread 2026-12-10', previewReviewed: true as const };
async function issued() {
  const { doc, baselineId } = frozen();
  const zipBase64 = zipFor(doc, baselineId);
  const { receipt } = ok(await prepareIssue(doc, { ...issueInput, baselineId, zipBase64 }, NOW));
  return { doc, baselineId, zipBase64, receipt };
}
const answer = { actorRole: 'sponsor', actorRef: 'Synthetic sponsor', sourceRef: 'reply 2026-12-11', disposition: 'accepted' as AcceptanceInput['disposition'], conditions: [] as { statement: string }[] };
function respond(doc: EngagementDocument, receipt: IssueReceipt, over: Partial<AcceptanceInput> = {}, recordedAt = RECORDED_AT) {
  const audienceDigest = over.audience === 'internal_full' ? 'a'.repeat(64) : receipt.projectionDigest;
  const result = ok(recordAcceptance(doc, { ...answer, baselineId: receipt.baselineId, audience: 'external_review', audienceDigest, ...over }, { ...deps, now: () => recordedAt }) as never) as unknown as { document: EngagementDocument };
  return { doc: result.document, row: result.document.history.acceptances[result.document.history.acceptances.length - 1] };
}
/** The full evidence set for a recorded unconditional response. */
async function answered(over: Partial<AcceptanceInput> = {}) {
  const base = await issued();
  const { doc, row } = respond(base.doc, base.receipt, over);
  const response = ok(buildResponseReceipt(doc, base.receipt, { acceptanceId: row.id, responseDate: '2026-12-11' })).receipt;
  const evidence: DeliveryEvidence = { zipBase64: base.zipBase64, issueReceipt: JSON.stringify(base.receipt), responseReceipt: JSON.stringify(response), confirmedDeliveryRef: base.receipt.deliveryRef };
  return { ...base, doc, row, response, evidence };
}

describe('prepareIssue', () => {
  it('binds the verified ZIP, its manifest and the baseline', async () => {
    const { doc, baselineId, receipt, zipBase64 } = await issued();
    const { createHash } = require('node:crypto') as typeof import('node:crypto');
    const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
    const baseline = doc.history.baselines[0];
    expect(receipt).toEqual({
      receiptVersion: 1, kind: 'issue', engagementId: doc.engagementId, baselineId, baselineDigest: baseline.digest, baselineRef: baseline.externalRef,
      audience: 'external_review', projectionDigest: expect.stringMatching(/^[a-f0-9]{64}$/), packageId: 'pkg_00000001', packageGeneratedAt: T0,
      zipSha256: sha(Buffer.from(zipBase64, 'base64')), manifestSha256: sha(generatePackage(doc, baselineId, 'external_review', { generatedAt: T0, packageId: 'pkg_00000001' }).artifacts['package-manifest.json']),
      preparerRef: 'preparer-1', reviewerRef: 'reviewer-2', reviewDate: '2026-12-10', deliveryRef: 'mail thread 2026-12-10',
    });
  });

  it.each([
    ['the same person twice', { reviewerRef: ' Preparer-1 ' }, 'same_reviewer'],
    ['a blank reviewer', { reviewerRef: ' ' }, 'invalid_input'],
    ['a blank delivery reference', { deliveryRef: '' }, 'invalid_input'],
    ['a date that does not exist', { reviewDate: '2026-02-30' }, 'invalid_input'],
    ['a review later than tomorrow', { reviewDate: '2026-12-14' }, 'invalid_review_date'],
    ['a review from before the package existed', { reviewDate: T0_DAY_BEFORE }, 'invalid_review_date'],
    ['no affirmative preview review', { previewReviewed: false as unknown as true }, 'invalid_input'],
  ])('refuses %s', async (_label, over, code) => {
    const { doc, baselineId } = frozen();
    expect(await prepareIssue(doc, { ...issueInput, baselineId, zipBase64: zipFor(doc, baselineId), ...over }, NOW)).toMatchObject({ ok: false, code });
  });

  it('refuses a draft that changed after the baseline, and an engagement that is not ready for business review', async () => {
    const { doc, baselineId } = frozen();
    const zipBase64 = zipFor(doc, baselineId);
    const changed = structuredClone(doc); changed.context.title = 'Changed after freezing';
    expect(await prepareIssue(changed, { ...issueInput, baselineId, zipBase64 }, NOW)).toMatchObject({ ok: false, code: 'draft_changed_since_baseline' });

    const gap = ready(); gap.context.purpose = '';
    const result = ok(createBaseline(gap, deps) as never) as unknown as { document: EngagementDocument; baseline: { id: string } };
    expect(deriveReadiness(result.document, {}).stages.business_review_ready.status).toBe('blocked');
    expect(await prepareIssue(result.document, { ...issueInput, baselineId: result.baseline.id, zipBase64: zipFor(result.document, result.baseline.id) }, NOW)).toMatchObject({ ok: false, code: 'not_ready_for_review' });
  });

  it('refuses an Internal ZIP and a damaged ZIP', async () => {
    const { doc, baselineId } = frozen();
    expect(await prepareIssue(doc, { ...issueInput, baselineId, zipBase64: zipFor(doc, baselineId, 'internal_full') }, NOW)).toMatchObject({ ok: false, code: 'package_audience_mismatch' });
    const bytes = Buffer.from(zipFor(doc, baselineId), 'base64'); bytes[60] ^= 1;
    expect(await prepareIssue(doc, { ...issueInput, baselineId, zipBase64: bytes.toString('base64') }, NOW)).toMatchObject({ ok: false, code: 'package_integrity_mismatch' });
  });
});

describe('assessDelivery', () => {
  const states = async (doc: EngagementDocument, evidence: DeliveryEvidence) => { const { state, reasons } = await assessDelivery(doc, evidence); return [state, ...reasons]; };

  it('climbs from nothing to a current external response', async () => {
    const { doc, evidence } = await answered();
    const manifestJson = (() => { const b = doc.history.baselines[0]; return generatePackage(doc, b.id, 'external_review', { generatedAt: T0, packageId: 'pkg_00000001' }).artifacts['package-manifest.json']; })();
    expect(await states(doc, {})).toEqual(['unverified', 'issue_receipt_missing']);
    expect(await states(doc, { issueReceipt: evidence.issueReceipt })).toEqual(['unverified', 'zip_missing']);
    expect(await states(doc, { issueReceipt: evidence.issueReceipt, manifestJson, responseReceipt: evidence.responseReceipt, confirmedDeliveryRef: evidence.confirmedDeliveryRef })).toEqual(['manifest_only', 'zip_missing']);
    expect(await states(doc, { issueReceipt: evidence.issueReceipt, zipBase64: evidence.zipBase64 })).toEqual(['zip_checked', 'response_receipt_missing']);
    expect(await states(doc, { ...evidence, confirmedDeliveryRef: undefined })).toEqual(['response_recorded', 'delivery_not_confirmed']);
    expect(await states(doc, evidence)).toEqual(['current_external']);
  });

  it('names the package only once the exact ZIP is verified for the current baseline', async () => {
    const { doc, baselineId, evidence, receipt } = await answered();
    const issued = { baselineId, projectionDigest: receipt.projectionDigest, packageId: receipt.packageId };
    expect((await assessDelivery(doc, evidence)).issued).toEqual(issued);
    expect((await assessDelivery(doc, { ...evidence, confirmedDeliveryRef: undefined })).issued).toEqual(issued);
    expect((await assessDelivery(doc, { issueReceipt: evidence.issueReceipt, zipBase64: evidence.zipBase64 })).issued).toEqual(issued);
    expect((await assessDelivery(doc, { issueReceipt: evidence.issueReceipt })).issued).toBeUndefined();
    expect((await assessDelivery({ ...doc, context: { ...doc.context, purpose: 'Changed' } }, evidence)).issued).toBeUndefined();
  });

  it('reports a regenerated ZIP of the same scope as stale', async () => {
    const { doc, baselineId, evidence, receipt } = await answered();
    const regeneratedSameScope = { ...evidence, zipBase64: zipFor(doc, baselineId, 'external_review', 'pkg_00000002', '2026-12-11T09:00:00.000Z') };
    expect(await assessDelivery(doc, regeneratedSameScope)).toMatchObject({ state: 'stale', reasons: ['zip_differs_from_issue'] });
    const samePackageId = { ...evidence, zipBase64: zipFor(doc, baselineId, 'external_review', receipt.packageId, '2026-12-11T09:00:00.000Z') };
    expect(await assessDelivery(doc, samePackageId)).toMatchObject({ state: 'stale' });
  });

  it.each(['zipSha256', 'manifestSha256', 'baselineDigest', 'projectionDigest'] as const)('never qualifies an issue receipt with an altered %s', async field => {
    const { doc, evidence, receipt } = await answered();
    const { state } = await assessDelivery(doc, { ...evidence, issueReceipt: JSON.stringify({ ...receipt, [field]: 'b'.repeat(64) }) });
    expect(['unverified', 'stale']).toContain(state);
  });

  it.each([
    ['another engagement', { engagementId: 'eng_99999999' }, 'engagement_mismatch'],
    ['an unknown baseline', { baselineId: 'bl_99999999' }, 'baseline_mismatch'],
    ['another reference', { baselineRef: 'x-999999999999' }, 'baseline_mismatch'],
    ['an Internal audience', { audience: 'internal_full' }, 'issue_receipt_invalid'],
    ['an extra field', { verified: true }, 'issue_receipt_invalid'],
    ['the same person twice', { reviewerRef: 'preparer-1' }, 'issue_receipt_invalid'],
  ])('leaves a receipt for %s unverified', async (_label, over, reason) => {
    const { doc, evidence, receipt } = await answered();
    expect(await states(doc, { ...evidence, issueReceipt: JSON.stringify({ ...receipt, ...over }) })).toEqual(['unverified', reason]);
  });

  it('refuses duplicate keys, oversized receipts and text that is not JSON', async () => {
    const { doc, evidence } = await answered();
    const duplicated = (evidence.issueReceipt as string).replace('{', '{"deliveryRef":"elsewhere",');
    for (const issueReceipt of [duplicated, 'not json', '[]', ' '.repeat(64 * 1024 + 1)]) expect(await states(doc, { ...evidence, issueReceipt })).toEqual(['unverified', 'issue_receipt_invalid']);
  });

  it('goes stale when the draft changes, and keeps the history', async () => {
    const { doc, evidence } = await answered();
    const changed = structuredClone(doc); changed.context.title = 'New scope';
    expect(coveredDigest(changed)).not.toBe(coveredDigest(doc));
    expect(await states(changed, evidence)).toEqual(['stale', 'draft_changed_since_baseline']);
    expect(changed.history.acceptances).toHaveLength(1);
  });

  it.each([
    ['rejected', { disposition: 'rejected' as const }, 'response_rejected'],
    ['conditional', { disposition: 'accepted_with_conditions' as const, conditions: [{ statement: 'Ten orders match' }] }, 'conditions_open'],
  ])('records a %s response without calling it current', async (_label, over, reason) => {
    const { doc, evidence } = await answered(over);
    expect(await states(doc, evidence)).toEqual(['response_recorded', reason]);
  });

  it('goes stale when the response is revoked or superseded', async () => {
    const { doc, evidence, row, receipt } = await answered();
    const revoked = structuredClone(doc); Object.assign(revoked.history.acceptances[0], { revokedAt: T0, revokedReason: 'Wrong sender' });
    expect(await states(revoked, evidence)).toEqual(['stale', 'response_revoked']);
    const superseded = respond(doc, receipt, { supersedes: row.id, sourceRef: 'second reply' }).doc;
    expect(await states(superseded, evidence)).toEqual(['stale', 'response_superseded']);
  });

  it('never lets a later Internal response qualify', async () => {
    const { doc, receipt, evidence } = await issued().then(async base => {
      const internal = respond(base.doc, base.receipt, { audience: 'internal_full' });
      return { ...base, doc: internal.doc, evidence: { zipBase64: base.zipBase64, issueReceipt: JSON.stringify(base.receipt), confirmedDeliveryRef: base.receipt.deliveryRef } };
    });
    const internalRow = doc.history.acceptances[0];
    expect(buildResponseReceipt(doc, receipt, { acceptanceId: internalRow.id, responseDate: '2026-12-11' })).toMatchObject({ ok: false, code: 'response_mismatch' });
    const forged: ResponseReceipt = { receiptVersion: 1, kind: 'response', issueReceiptSha256: receiptDigest(receipt), acceptanceId: internalRow.id, actorRole: internalRow.actorRole, actorRef: internalRow.actorRef, responseDate: '2026-12-11', disposition: 'accepted', sourceRef: internalRow.sourceRef };
    expect(await states(doc, { ...evidence, responseReceipt: JSON.stringify(forged) })).toEqual(['zip_checked', 'response_mismatch']);

    const external = await answered();
    const later = respond(external.doc, external.receipt, { audience: 'internal_full' });
    expect(await states(later.doc, external.evidence)).toEqual(['response_recorded', 'later_response_recorded']);
  });

  it.each([
    ['actor', { actorRef: 'Someone else' }], ['role', { actorRole: 'observer' }], ['source', { sourceRef: 'another reply' }],
    ['disposition', { disposition: 'rejected' as const }], ['row', { acceptanceId: 'acc_99999999' }], ['issue receipt', { issueReceiptSha256: 'c'.repeat(64) }],
  ])('does not accept a response receipt with another %s', async (_label, over) => {
    const { doc, evidence, response } = await answered();
    expect(await states(doc, { ...evidence, responseReceipt: JSON.stringify({ ...response, ...over }) })).toEqual(['zip_checked', 'response_mismatch']);
  });

  it('does not treat an imported history row as a response without its receipt', async () => {
    const { doc, evidence } = await answered();
    const reopened = structuredClone(doc); reopened.history.acceptances[0].imported = true;
    expect(await states(reopened, { ...evidence, responseReceipt: undefined })).toEqual(['zip_checked', 'response_receipt_missing']);
    expect(await states(reopened, evidence)).toEqual(['current_external']);
  });

  it('needs the delivery reference a person typed to match the one on the receipt', async () => {
    const { doc, evidence } = await answered();
    expect(await states(doc, { ...evidence, confirmedDeliveryRef: 'another thread' })).toEqual(['response_recorded', 'delivery_reference_mismatch']);
  });

  it('never ties an earlier response to a package generated after it', async () => {
    const { doc, baselineId, row } = await answered();
    const zipBase64 = zipFor(doc, baselineId, 'external_review', 'pkg_00000002', '2026-12-20T09:00:00.000Z');
    const { receipt } = ok(await prepareIssue(doc, { ...issueInput, reviewDate: '2026-12-20', baselineId, zipBase64 }, new Date('2026-12-20T12:00:00.000Z')));
    expect(buildResponseReceipt(doc, receipt, { acceptanceId: row.id, responseDate: '2026-12-20' })).toEqual({ ok: false, code: 'response_predates_package' });
    const made: ResponseReceipt = { receiptVersion: 1, kind: 'response', issueReceiptSha256: receiptDigest(receipt), acceptanceId: row.id, actorRole: row.actorRole, actorRef: row.actorRef, responseDate: '2026-12-20', disposition: 'accepted', sourceRef: row.sourceRef };
    expect(await states(doc, { zipBase64, issueReceipt: JSON.stringify(receipt), responseReceipt: JSON.stringify(made), confirmedDeliveryRef: receipt.deliveryRef })).toEqual(['zip_checked', 'response_predates_package']);
    const earlier = { ...receipt, packageGeneratedAt: T0 };
    expect(await states(doc, { zipBase64, issueReceipt: JSON.stringify(earlier), responseReceipt: JSON.stringify({ ...made, issueReceiptSha256: receiptDigest(earlier) }), confirmedDeliveryRef: receipt.deliveryRef })).toEqual(['stale', 'zip_differs_from_issue']);
  });

  it('refuses a recorded time it cannot read', async () => {
    const { doc, evidence } = await answered();
    const unreadable = structuredClone(doc); unreadable.history.acceptances[0].recordedAt = 'last week';
    expect(await states(unreadable, evidence)).toEqual(['zip_checked', 'response_predates_package']);
  });

  it('refuses a review or response dated after the response was recorded, allowing one day for time zones', async () => {
    const { doc, receipt, row, evidence, response } = await answered();
    expect(buildResponseReceipt(doc, receipt, { acceptanceId: row.id, responseDate: '2026-12-12' }).ok).toBe(true);
    expect(buildResponseReceipt(doc, receipt, { acceptanceId: row.id, responseDate: '2026-12-13' })).toEqual({ ok: false, code: 'date_after_recording' });
    expect(await states(doc, { ...evidence, responseReceipt: JSON.stringify({ ...response, responseDate: '9999-12-31' }) })).toEqual(['zip_checked', 'date_after_recording']);
  });

  it.each([
    ['rejected', { disposition: 'rejected' as const }],
    ['accepted with an open condition', { disposition: 'accepted_with_conditions' as const, conditions: [{ statement: 'Ten orders match' }] }],
    ['accepted', {}],
    ['not answered', undefined],
  ])('stops qualifying once a newer baseline is %s', async (_label, over) => {
    const { doc, evidence, receipt, baselineId, zipBase64 } = await answered();
    const next = ok(createBaseline(doc, deps) as never) as unknown as { document: EngagementDocument; baseline: { id: string } };
    const newest = over ? respond(next.document, { ...receipt, baselineId: next.baseline.id }, over).doc : next.document;
    expect(await states(newest, evidence)).toEqual(['stale', 'newer_baseline']);
    expect(await prepareIssue(newest, { ...issueInput, baselineId, zipBase64 }, NOW)).toEqual({ ok: false, code: 'newer_baseline' });
  });

  it.each([
    ['a date that does not exist', {}, '2026-02-30', 'invalid_response_date'],
    ['a blank source', { sourceRef: ' ' }, '2026-12-11', 'response_fields_missing'],
    ['a blank actor', { actorRef: ' ' }, '2026-12-11', 'response_fields_missing'],
    ['text too long for a receipt', { sourceRef: '\u20ac'.repeat(20000), actorRef: '\u20ac'.repeat(20000) }, '2026-12-11', 'receipt_too_large'],
  ])('names the cause when a response has %s', async (_label, over, responseDate, code) => {
    const base = await issued();
    const { doc, row } = respond(base.doc, base.receipt, over);
    expect(buildResponseReceipt(doc, base.receipt, { acceptanceId: row.id, responseDate })).toEqual({ ok: false, code });
  });

  it('refuses a response dated before the review', async () => {
    const { doc, receipt, row } = await answered();
    expect(buildResponseReceipt(doc, receipt, { acceptanceId: row.id, responseDate: '2026-12-09' })).toMatchObject({ ok: false, code: 'response_before_review' });
  });

  it('refuses a response dated before the package, even when the issue receipt was edited to an earlier review', async () => {
    const { doc, receipt, row } = await answered();
    const edited = { ...receipt, reviewDate: '2026-09-01' }; // the package is from 2026-09-15
    expect(buildResponseReceipt(doc, edited, { acceptanceId: row.id, responseDate: '2026-09-05' })).toEqual({ ok: false, code: 'response_predates_package' });
  });

  it('does not change the engagement', async () => {
    const { doc, evidence } = await answered();
    const before = JSON.stringify(doc);
    await assessDelivery(doc, evidence);
    expect(JSON.stringify(doc)).toBe(before);
  });
});
