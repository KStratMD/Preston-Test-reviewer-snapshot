import { createWorkbenchApi } from '../../../../src/blueprint/workbench/api';
import { SessionStore } from '../../../../src/blueprint/workbench/sessions';
import type { AuthoringDeps } from '../../../../src/blueprint/engagement/authoring';
import * as externalAliases from '../../../../src/blueprint/engagement/authoring';
import * as custody from '../../../../src/blueprint/engagement/packages/custody';
import { generatePackage } from '../../../../src/blueprint/engagement/packages/generate';
import { parseEngagementFile, serializeEngagement } from '../../../../src/blueprint/engagement/persistence';

const NOW = '2026-12-12T00:00:00.000Z';
type Body = Record<string, unknown> & { session: { sessionId: string; revision: number }; snapshot: unknown; mutationEpoch: number };

/** One Northwind session with a frozen baseline and an External ZIP. IDs and clock are fixed. */
async function open(options: { purpose?: boolean } = {}) {
  let serial = 0;
  const store = new SessionStore(() => 1_000_000);
  const authoring: AuthoringDeps = { newId: prefix => `${prefix}_${(++serial).toString(16).padStart(8, '0')}`, now: () => NOW };
  const runner = { terminateFor: jest.fn(async () => undefined), run: jest.fn(async () => { throw new Error('unexpected compute'); }) };
  const deps: Parameters<typeof createWorkbenchApi>[0] = { store, runner, authoring, now: () => NOW };
  const api = createWorkbenchApi(deps);
  const opened = await api.handle({ method: 'POST', path: '/api/workbench/sessions', body: { example: 'northwind' } });
  const id = (opened.body as Body).session.sessionId;
  const view = async () => (await api.handle({ method: 'GET', path: '/api/workbench/session', sessionId: id })).body as Body;
  const post = async (action: string, fields: Record<string, unknown>) => {
    const now = await view();
    return api.handle({ method: 'POST', path: `/api/workbench/session/${action}`, sessionId: id, mutationEpoch: now.mutationEpoch, body: { expectedRevision: now.session.revision, expectedSnapshot: now.snapshot, ...fields } });
  };
  // Northwind ships without a purpose, the one gap that blocks business review.
  if (options.purpose !== false) expect((await post('edit', { edit: { op: 'set_context', patch: { purpose: 'Move storefront orders into the ERP' } } })).status).toBe(200);
  expect((await post('baseline', {})).status).toBe(200);
  const session = await store.get(id, false);
  if (!session) throw new Error('missing');
  const live = session;
  const baselineId = live.document.history.baselines[0].id;
  const zip = (packageId = 'pkg_00000001') => custody.buildStoredZip(generatePackage(live.document, baselineId, 'external_review', { generatedAt: NOW, packageId }).artifacts).toString('base64');
  const issue = { baselineId, zipBase64: zip(), preparerRef: 'preparer-1', reviewerRef: 'reviewer-2', reviewDate: '2026-12-11', deliveryRef: 'mail 2026-12-10', previewReviewed: true };
  const response = { baselineId, audience: 'external_review', actorRole: 'sponsor', actorRef: 'northwind-sponsor', sourceRef: 'reply 2026-12-11', disposition: 'accepted', conditions: [] };
  return { api, deps, store, id, live, view, post, zip, issue, response, baselineId };
}
const body = (result: { body: unknown }) => result.body as Record<string, unknown>;
async function openIssued() {
  const context = await open();
  const prepared = await context.post('delivery/issue', context.issue);
  expect(prepared.status).toBe(200);
  return { ...context, issueReceipt: body(prepared).issueReceipt as string };
}

it('prepares an issue receipt without changing the engagement', async () => {
  const { live, post, issue } = await open();
  const before = JSON.stringify(live.document);
  const prepared = await post('delivery/issue', issue);
  expect(prepared).toMatchObject({ status: 200, body: { ok: true, delivery: { state: 'zip_checked', reasons: ['response_receipt_missing'] } } });
  expect(JSON.parse(body(prepared).issueReceipt as string)).toMatchObject({ kind: 'issue', reviewerRef: 'reviewer-2', deliveryRef: 'mail 2026-12-10' });
  expect(JSON.stringify(live.document)).toBe(before);
});

it.each([
  ['the same preparer and reviewer', { reviewerRef: 'preparer-1' }, 'same_reviewer'],
  ['no preview review', { previewReviewed: false }, 'invalid_request'],
  ['an unknown field', { verified: true }, 'invalid_request'],
  ['an unknown baseline', { baselineId: 'bl_99999999' }, 'baseline_mismatch'],
  ['bytes that are not a package', { zipBase64: Buffer.from('not a zip').toString('base64') }, 'package_integrity_mismatch'],
])('refuses to prepare an issue with %s', async (_label, over, error) => {
  const { post, issue } = await open();
  expect(await post('delivery/issue', { ...issue, ...over })).toMatchObject({ status: 422, body: { ok: false, error } });
});

it('keeps a formal issue closed while business review has gaps', async () => {
  const { post, issue } = await open({ purpose: false });
  expect(await post('delivery/issue', issue)).toMatchObject({ status: 422, body: { ok: false, error: 'not_ready_for_review' } });
});

it('records one response, returns its receipt and reaches current external', async () => {
  const { live, post, issue, response, issueReceipt, zip } = await openIssued();
  const recorded = await post('acceptance', { ...response, packageVerification: { kind: 'zip', zipBase64: issue.zipBase64 }, deliveryEvidence: { issueReceipt, responseDate: '2026-12-11' } });
  expect(recorded.status).toBe(200);
  expect(live.document.history.acceptances).toHaveLength(1);
  const responseReceipt = body(recorded).responseReceipt as string;
  expect(JSON.parse(responseReceipt)).toMatchObject({ kind: 'response', acceptanceId: live.document.history.acceptances[0].id, responseDate: '2026-12-11' });

  const evidence = { issueReceipt, responseReceipt, zipBase64: issue.zipBase64, confirmedDeliveryRef: 'mail 2026-12-10' };
  expect(await post('delivery/check', evidence)).toMatchObject({ status: 200, body: { ok: true, delivery: { state: 'current_external', reasons: [] } } });
  expect(await post('delivery/check', { ...evidence, zipBase64: zip('pkg_00000002') })).toMatchObject({ body: { delivery: { state: 'stale' } } });
  expect(live.document.history.acceptances).toHaveLength(1);
});

it('saves a master that is byte-identical to the ordinary path', async () => {
  const alias = jest.spyOn(externalAliases, 'newExternalAlias').mockReturnValue('x-0123456789ab');
  try {
    const save = async (evidenced: boolean) => {
      const context = evidenced ? await openIssued() : await open();
      const deliveryEvidence = 'issueReceipt' in context ? { deliveryEvidence: { issueReceipt: context.issueReceipt, responseDate: '2026-12-13' } } : {};
      const recorded = await context.post('acceptance', { ...context.response, packageVerification: { kind: 'zip', zipBase64: context.issue.zipBase64 }, ...deliveryEvidence });
      expect(recorded.status).toBe(200);
      expect('responseReceipt' in body(recorded)).toBe(evidenced);
      return serializeEngagement(context.live.document, NOW);
    };
    const ordinary = await save(false);
    const evidenced = await save(true);
    expect(evidenced).toBe(ordinary);
    for (const secret of ['preparer-1', 'reviewer-2', 'mail 2026-12-10', '2026-12-13']) expect(evidenced).not.toContain(secret);
    const reopened = parseEngagementFile(evidenced);
    if (reopened.ok === false) throw new Error('the saved master did not reopen');
    // Reopening marks rows as imported. Nothing else about the row changes, and nothing new appears in it.
    expect(reopened.document.history.acceptances).toEqual([{ ...JSON.parse(ordinary).history.acceptances[0], imported: true }]);
  } finally { alias.mockRestore(); }
});

it.each([
  ['no ZIP', (c: Awaited<ReturnType<typeof openIssued>>) => ({ deliveryEvidence: { issueReceipt: c.issueReceipt, responseDate: '2026-12-11' } }), 'invalid_request'],
  ['only a manifest', (c: Awaited<ReturnType<typeof openIssued>>) => ({ packageVerification: { kind: 'manifest', manifestJson: '{}' }, deliveryEvidence: { issueReceipt: c.issueReceipt, responseDate: '2026-12-11' } }), 'invalid_request'],
  ['no response date', (c: Awaited<ReturnType<typeof openIssued>>) => ({ packageVerification: { kind: 'zip', zipBase64: c.issue.zipBase64 }, deliveryEvidence: { issueReceipt: c.issueReceipt } }), 'invalid_request'],
  ['an Internal audience', (c: Awaited<ReturnType<typeof openIssued>>) => ({ audience: 'internal_full', packageVerification: { kind: 'zip', zipBase64: c.issue.zipBase64 }, deliveryEvidence: { issueReceipt: c.issueReceipt, responseDate: '2026-12-11' } }), 'invalid_request'],
  ['a regenerated ZIP', (c: Awaited<ReturnType<typeof openIssued>>) => ({ packageVerification: { kind: 'zip', zipBase64: c.zip('pkg_00000002') }, deliveryEvidence: { issueReceipt: c.issueReceipt, responseDate: '2026-12-11' } }), 'zip_differs_from_issue'],
  ['an invalid issue receipt', (c: Awaited<ReturnType<typeof openIssued>>) => ({ packageVerification: { kind: 'zip', zipBase64: c.issue.zipBase64 }, deliveryEvidence: { issueReceipt: '{}', responseDate: '2026-12-11' } }), 'issue_receipt_invalid'],
  ['a response dated before the review', (c: Awaited<ReturnType<typeof openIssued>>) => ({ packageVerification: { kind: 'zip', zipBase64: c.issue.zipBase64 }, deliveryEvidence: { issueReceipt: c.issueReceipt, responseDate: '2026-12-09' } }), 'response_before_review'],
])('records nothing when evidence has %s', async (_label, fields, error) => {
  const context = await openIssued();
  expect(await context.post('acceptance', { ...context.response, ...fields(context) })).toMatchObject({ status: 422, body: { ok: false, error } });
  expect(context.live.document.history.acceptances).toHaveLength(0);
});

it('rebuilds a lost response receipt from the recorded row and never records twice', async () => {
  const { live, post, issue, response, issueReceipt } = await openIssued();
  const recorded = await post('acceptance', { ...response, packageVerification: { kind: 'zip', zipBase64: issue.zipBase64 }, deliveryEvidence: { issueReceipt, responseDate: '2026-12-11' } });
  const rebuild = { issueReceipt, zipBase64: issue.zipBase64, acceptanceId: live.document.history.acceptances[0].id, responseDate: '2026-12-11', reviewerConfirmed: true };
  const rebuilt = await post('delivery/rebuild', rebuild);
  expect(rebuilt.status).toBe(200);
  expect(body(rebuilt).responseReceipt).toBe(body(recorded).responseReceipt);
  expect(live.document.history.acceptances).toHaveLength(1);
  expect(await post('delivery/rebuild', { ...rebuild, reviewerConfirmed: false })).toMatchObject({ status: 422, body: { error: 'invalid_request' } });
  expect(await post('delivery/rebuild', { ...rebuild, acceptanceId: 'acc_99999999' })).toMatchObject({ status: 422, body: { error: 'response_mismatch' } });
});

it('does not record the same evidenced response again after a lost reply', async () => {
  const { live, post, issue, response, issueReceipt } = await openIssued();
  const request = { ...response, packageVerification: { kind: 'zip', zipBase64: issue.zipBase64 }, deliveryEvidence: { issueReceipt, responseDate: '2026-12-11' } };
  expect((await post('acceptance', request)).status).toBe(200);
  expect(await post('acceptance', request)).toMatchObject({ status: 422, body: { ok: false, error: 'response_already_recorded' } });
  expect(live.document.history.acceptances).toHaveLength(1);
  // A different reply, or a deliberate replacement, is still a new response.
  expect((await post('acceptance', { ...request, supersedes: live.document.history.acceptances[0].id })).status).toBe(200);
  expect((await post('acceptance', { ...request, sourceRef: 'second reply' })).status).toBe(200);
  expect(live.document.history.acceptances).toHaveLength(3);
});

it.each([
  ['an evidence repair is open', { draftBlock: () => 'repairs' }, 422, 'evidence_repairs_open'],
  ['the baseline must be frozen again', { externalRefreezeRequired: () => true }, 409, 'external_refreeze_required'],
  ['the snapshot is not allowed outside', { allowsExternalSnapshot: () => false }, 422, 'package_failed'],
])('does not prepare an issue when %s', async (_label, gate, status, error) => {
  const { deps, post, issue } = await open();
  // Only the host decisions this route asks for.
  const host = { draftBlock: () => undefined, externalRefreezeRequired: () => false, allowsExternalSnapshot: () => true, allowsWorkbenchSink: () => true, describeDraft: () => ({}) };
  deps.aiHost = host as unknown as NonNullable<typeof deps.aiHost>;
  expect((await post('delivery/issue', issue)).status).toBe(200);
  Object.assign(host, gate);
  expect(await post('delivery/issue', issue)).toMatchObject({ status, body: { ok: false, error } });
});

it.each(['delivery/issue', 'delivery/check', 'delivery/client-brief', 'delivery/work-items'])('%s returns nothing when the session changes during verification', async action => {
  const { live, post, issue, issueReceipt } = await openIssued();
  const real = custody.verifyPackageForAcceptance;
  const spy = jest.spyOn(custody, 'verifyPackageForAcceptance').mockImplementation(async (...args) => {
    const result = await real(...args);
    live.document = { ...live.document, context: { ...live.document.context, purpose: 'Edited meanwhile' }, revision: { ...live.document.revision, number: live.document.revision.number + 1 } };
    return result;
  });
  try {
    expect(await post(action, action === 'delivery/issue' ? issue : { ...(['delivery/client-brief', 'delivery/work-items'].includes(action) ? { baselineId: issue.baselineId } : {}), issueReceipt, zipBase64: issue.zipBase64 })).toMatchObject({ status: 409, body: { ok: false, error: 'session_changed' } });
  } finally { spy.mockRestore(); }
});

it('stops when the request is cancelled', async () => {
  const { api, id, view, issue } = await open();
  const now = await view();
  const controller = new AbortController();
  const real = custody.verifyPackageForAcceptance;
  const spy = jest.spyOn(custody, 'verifyPackageForAcceptance').mockImplementation(async (...args) => { controller.abort(); return real(...args); });
  try {
    const result = await api.handle({ method: 'POST', path: '/api/workbench/session/delivery/issue', sessionId: id, mutationEpoch: now.mutationEpoch, signal: controller.signal, body: { expectedRevision: now.session.revision, expectedSnapshot: now.snapshot, ...issue } });
    expect(result.status).not.toBe(200);
    expect(JSON.stringify(result.body)).not.toContain('issueReceipt');
  } finally { spy.mockRestore(); }
});

describe('delivery/client-brief', () => {
  it('makes a discussion draft without evidence and an issued summary with it', async () => {
    const { live, post, issue, issueReceipt, baselineId } = await openIssued();
    const before = JSON.stringify(live.document);
    const draft = await post('delivery/client-brief', { baselineId });
    expect(draft).toMatchObject({ status: 200, body: { ok: true, brief: { status: 'discussion_draft', baselineRef: live.document.history.baselines[0].externalRef }, delivery: { state: 'unverified' } } });
    const issued = await post('delivery/client-brief', { baselineId, issueReceipt, zipBase64: issue.zipBase64 });
    expect(issued).toMatchObject({ status: 200, body: { brief: { status: 'issued' }, delivery: { state: 'zip_checked' } } });
    expect(JSON.stringify(live.document)).toBe(before);
  });

  it.each([
    ['an unknown field', { audience: 'internal_full' }, 'invalid_request'],
    ['an unknown baseline', { baselineId: 'bl_99999999' }, 'baseline_mismatch'],
  ])('refuses %s', async (_label, over, error) => {
    const { post, baselineId } = await open();
    expect(await post('delivery/client-brief', { baselineId, ...over })).toMatchObject({ status: 422, body: { ok: false, error } });
  });

  it.each([
    ['the baseline must be frozen again', { externalRefreezeRequired: () => true }, 409, 'external_refreeze_required'],
    ['the snapshot is not allowed outside', { allowsExternalSnapshot: () => false }, 422, 'package_failed'],
  ])('makes nothing for a client when %s', async (_label, gate, status, error) => {
    const { deps, post, baselineId } = await open();
    const host = { draftBlock: () => undefined, externalRefreezeRequired: () => false, allowsExternalSnapshot: () => true, allowsWorkbenchSink: () => true, describeDraft: () => ({}), ...gate };
    deps.aiHost = host as unknown as NonNullable<typeof deps.aiHost>;
    expect(await post('delivery/client-brief', { baselineId })).toMatchObject({ status, body: { ok: false, error } });
  });

  it('makes nothing when the output would hold a secret', async () => {
    const { deps, post, baselineId } = await open();
    const host = { draftBlock: () => undefined, externalRefreezeRequired: () => false, allowsExternalSnapshot: () => true, allowsWorkbenchSink: ({ sink }: { sink: string }) => sink !== 'package', describeDraft: () => ({}) };
    deps.aiHost = host as unknown as NonNullable<typeof deps.aiHost>;
    expect(await post('delivery/client-brief', { baselineId })).toMatchObject({ status: 422, body: { ok: false, error: 'package_failed' } });
  });
});

describe('delivery/estimate', () => {
  type Sheet = { rows: { key: string; status: string }[]; subtotal: Record<string, unknown> };
  const sheetOf = (result: { body: unknown }) => (body(result).estimate as { worksheet: Sheet }).worksheet;
  const full = (key: string) => ({ key, quantity: 2, lowMinutes: 30, highMinutes: 60, rationale: 'Two similar ones', reviewerRef: 'manager-1' });

  it('returns a private worksheet, its file and a page, and stores nothing', async () => {
    const { live, post, baselineId } = await open(); const before = JSON.stringify(live.document);
    const empty = await post('delivery/estimate', { baselineId });
    expect(empty.status).toBe(200);
    const keys = sheetOf(empty).rows.map(row => row.key); expect(keys.length).toBeGreaterThan(3);
    const done = await post('delivery/estimate', { baselineId, rows: keys.map(full) });
    expect(sheetOf(done).subtotal).toMatchObject({ low: 60 * keys.length, high: 120 * keys.length });
    const estimate = body(done).estimate as Record<string, string>;
    expect(estimate.json).toContain('squire-estimate-worksheet'); expect(estimate.html).toContain('Private'); expect(estimate.text).toContain('Internal estimate worksheet');
    expect(JSON.stringify(live.document)).toBe(before);
  });

  it('continues from a saved worksheet and reports the changes', async () => {
    const { post, baselineId } = await open();
    const [key] = sheetOf(await post('delivery/estimate', { baselineId })).rows.map(row => row.key);
    const previousJson = (body(await post('delivery/estimate', { baselineId, rows: [full(key)] })).estimate as { json: string }).json;
    const opened = await post('delivery/estimate', { baselineId, previousJson });
    expect(sheetOf(opened).rows[0]).toMatchObject({ key, status: 'estimated' });
    const changed = await post('delivery/estimate', { baselineId, previousJson, rows: [{ ...full(key), quantity: 3 }] });
    expect(body(changed).estimate).toMatchObject({ changes: { added: [], removed: [], changed: [key] } });
  });

  it('names the row it refuses', async () => {
    const { post, baselineId } = await open();
    const [key] = sheetOf(await post('delivery/estimate', { baselineId })).rows.map(row => row.key);
    expect(await post('delivery/estimate', { baselineId, rows: [{ ...full(key), lowMinutes: 90 }] })).toMatchObject({ status: 422, body: { ok: false, error: 'range_reversed', key } });
    expect(await post('delivery/estimate', { baselineId, rows: [{ ...full(key), rate: 200 }] })).toMatchObject({ status: 422, body: { error: 'invalid_request' } });
    expect(await post('delivery/estimate', { baselineId, previousJson: '{}' })).toMatchObject({ status: 422, body: { error: 'estimate_file_invalid' } });
    expect(await post('delivery/estimate', { baselineId: 'bl_99999999' })).toMatchObject({ status: 422, body: { error: 'baseline_mismatch' } });
  });
});

describe('delivery/work-items', () => {
  type Pack = { status: string; blockers: string[]; baselineRef: string; zipBase64: string; text: string; sha256: string };
  const packOf = (result: { body: unknown }) => body(result).pack as Pack;

  it('makes a draft without a client response, with every file in one ZIP, and stores nothing', async () => {
    const { live, post, baselineId } = await open(); const before = JSON.stringify(live.document);
    const made = await post('delivery/work-items', { baselineId });
    expect(made).toMatchObject({ status: 200, body: { ok: true, delivery: { state: 'unverified' }, pack: { status: 'draft', baselineRef: live.document.history.baselines[0].externalRef } } });
    const bytes = Buffer.from(packOf(made).zipBase64, 'base64');
    for (const name of ['work-items.csv', 'configuration.csv', 'uat.csv', 'walkthrough.md', 'delivery-manifest.private.json']) expect(bytes.includes(Buffer.from(name))).toBe(true);
    expect(packOf(made).text).toContain('Internal draft');
    expect(packOf(await post('delivery/work-items', { baselineId })).sha256).toBe(packOf(made).sha256);
    expect(JSON.stringify(live.document)).toBe(before);
  });

  it('drops the client-response blocker only with the full evidence', async () => {
    const context = await openIssued(); const { post, issue, issueReceipt, baselineId, response } = context;
    const recorded = await post('acceptance', { ...response, packageVerification: { kind: 'zip', zipBase64: issue.zipBase64 }, deliveryEvidence: { issueReceipt, responseDate: '2026-12-11' } });
    const evidence = { issueReceipt, responseReceipt: body(recorded).responseReceipt, zipBase64: issue.zipBase64, confirmedDeliveryRef: 'mail 2026-12-10' };
    const withReceipts = packOf(await post('delivery/work-items', { baselineId, ...evidence }));
    const without = packOf(await post('delivery/work-items', { baselineId }));
    expect(without.blockers).toContain('No issued package was checked. Reason: issue receipt missing.');
    expect(withReceipts.blockers.some(line => line.startsWith('No issued package'))).toBe(false);
    // Northwind has no mapping test yet, so it is still a draft.
    expect(withReceipts).toMatchObject({ status: 'draft' }); expect(withReceipts.blockers.join(' ')).toContain('synthetic test');
  });

  it('does not let the old ZIP speak for a newer baseline', async () => {
    const { live, post, issue, issueReceipt, response } = await openIssued();
    const recorded = await post('acceptance', { ...response, packageVerification: { kind: 'zip', zipBase64: issue.zipBase64 }, deliveryEvidence: { issueReceipt, responseDate: '2026-12-11' } });
    expect((await post('baseline', {})).status).toBe(200);
    const evidence = { issueReceipt, responseReceipt: body(recorded).responseReceipt, zipBase64: issue.zipBase64, confirmedDeliveryRef: 'mail 2026-12-10' };
    const newer = packOf(await post('delivery/work-items', { baselineId: live.document.history.baselines[1].id, ...evidence }));
    expect(newer.status).toBe('draft'); expect(newer.blockers[0]).toMatch(/another baseline|does not settle|out of date/);
  });

  it('stays a draft when the baseline has to be frozen again', async () => {
    const { deps, post, baselineId } = await open();
    const host = { draftBlock: () => undefined, externalRefreezeRequired: () => true, allowsExternalSnapshot: () => true, allowsWorkbenchSink: () => true, describeDraft: () => ({}) };
    deps.aiHost = host as unknown as NonNullable<typeof deps.aiHost>;
    expect(packOf(await post('delivery/work-items', { baselineId })).blockers.join(' ')).toContain('external refreeze required');
  });

  it.each([
    ['an unknown field', { status: 'formal' }, 'invalid_request'],
    ['an unknown baseline', { baselineId: 'bl_99999999' }, 'baseline_mismatch'],
  ])('refuses %s', async (_label, over, error) => {
    const { post, baselineId } = await open();
    expect(await post('delivery/work-items', { baselineId, ...over })).toMatchObject({ status: 422, body: { ok: false, error } });
  });

  it('makes nothing when a file would hold a secret', async () => {
    const { deps, post, baselineId } = await open();
    const host = { draftBlock: () => undefined, externalRefreezeRequired: () => false, allowsExternalSnapshot: () => true, allowsWorkbenchSink: ({ sink }: { sink: string }) => sink !== 'package', describeDraft: () => ({}) };
    deps.aiHost = host as unknown as NonNullable<typeof deps.aiHost>;
    expect(await post('delivery/work-items', { baselineId })).toMatchObject({ status: 422, body: { ok: false, error: 'secret_detected' } });
  });

  it('labels a title that a spreadsheet could run as a formula', async () => {
    const { post, live } = await open();
    live.document.delivery.milestones.push({ id: 'ms_0000beef', status: 'active', shareable: false, title: '=HYPERLINK("http://example.test")' });
    expect((await post('baseline', {})).status).toBe(200);
    const made = await post('delivery/work-items', { baselineId: live.document.history.baselines[1].id });
    expect(made.status).toBe(200);
    expect(Buffer.from(packOf(made).zipBase64, 'base64').toString('utf8')).toContain('"Text: =HYPERLINK(""http://example.test"")"');
  });

  it('names the cell that a spreadsheet cannot keep', async () => {
    const { post, live } = await open();
    live.document.delivery.milestones.push({ id: 'ms_0000beef', status: 'active', shareable: false, title: `HYPERLINK${String.fromCharCode(1)}` });
    expect((await post('baseline', {})).status).toBe(200);
    const refused = await post('delivery/work-items', { baselineId: live.document.history.baselines[1].id });
    expect(refused).toMatchObject({ status: 422, body: { ok: false, error: 'cell_control_character', key: expect.stringMatching(/^work-items\.csv, row \d+, title$/) } });
    expect(JSON.stringify(refused.body)).not.toContain('HYPERLINK');
  });
});

describe('delivery/impact', () => {
  // The client never reads the purpose, so this change stays inside.
  it('compares two frozen baselines and stores nothing', async () => {
    const { live, post, baselineId } = await open();
    expect((await post('edit', { edit: { op: 'set_context', patch: { purpose: 'A new purpose' } } })).status).toBe(200);
    expect((await post('baseline', {})).status).toBe(200);
    const before = JSON.stringify(live.document); const [first, second] = live.document.history.baselines;
    const made = await post('delivery/impact', { beforeId: baselineId, baselineId: second.id });
    expect(made).toMatchObject({ status: 200, body: { ok: true, impact: { beforeRef: first.externalRef, afterRef: second.externalRef, externalScopeChanged: false } } });
    const impact = body(made).impact as Record<string, string>;
    expect(impact.html).toContain('Change report'); expect(impact.html).not.toContain('A newer baseline exists'); expect(impact.text).toContain('purpose'); expect(impact.csv).toContain('item_key');
    expect(JSON.stringify(live.document)).toBe(before);
  });
  it('keeps the report when the revised list cannot be written', async () => {
    const { live, post } = await open();
    live.document.delivery.milestones.push({ id: 'ms_0000beef', status: 'active', shareable: false, title: `Go live${String.fromCharCode(1)}` });
    expect((await post('baseline', {})).status).toBe(200);
    live.document.delivery.milestones[live.document.delivery.milestones.length - 1].status = 'retired';
    expect((await post('baseline', {})).status).toBe(200);
    const [, older, newer] = live.document.history.baselines;
    const made = await post('delivery/impact', { beforeId: older.id, baselineId: newer.id });
    expect(made).toMatchObject({ status: 200, body: { impact: { csvProblem: { code: 'cell_control_character', key: expect.stringMatching(/^revised-work\.csv, row \d+, title$/) } } } });
    expect(body(made).impact).not.toHaveProperty('csv');
  });
  it('says in every private file that a newer baseline exists', async () => {
    const { live, post, baselineId } = await open(); const words = 'A newer baseline exists';
    const texts = async (beforeId: string, id: string) => {
      const answers = [await post('delivery/estimate', { baselineId: id }), await post('delivery/work-items', { baselineId: id }), await post('delivery/impact', { beforeId, baselineId: id })];
      return answers.map(answer => { expect(answer.status).toBe(200); const { estimate, pack, impact } = body(answer) as Record<string, { text: string } | undefined>; return (estimate ?? pack ?? impact)?.text ?? ''; });
    };
    expect((await post('baseline', {})).status).toBe(200);
    const second = live.document.history.baselines[1].id;
    for (const text of await texts(baselineId, second)) expect(text).not.toContain(words);
    expect((await post('baseline', {})).status).toBe(200);
    for (const text of await texts(baselineId, second)) expect(text).toContain(words);
  });
  it('compares forwards only', async () => {
    const { live, post } = await open(); expect((await post('baseline', {})).status).toBe(200);
    const [first, second] = live.document.history.baselines;
    expect(await post('delivery/impact', { beforeId: second.id, baselineId: first.id })).toMatchObject({ status: 422, body: { ok: false, error: 'baseline_order' } });
  });
  it.each([
    ['the same baseline twice', {}, 'same_baseline'],
    ['an unknown earlier baseline', { beforeId: 'bl_99999999' }, 'baseline_mismatch'],
    ['an unknown field', { accepted: true }, 'invalid_request'],
  ])('refuses %s', async (_label, over, error) => {
    const { post, baselineId } = await open();
    expect(await post('delivery/impact', { beforeId: baselineId, baselineId, ...over })).toMatchObject({ status: 422, body: { ok: false, error } });
  });
});
