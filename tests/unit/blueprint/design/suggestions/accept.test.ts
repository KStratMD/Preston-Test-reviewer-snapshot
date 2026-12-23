import { applyEdit } from '../../../../../src/blueprint/engagement/authoring';
import { EngagementDocumentSchema } from '../../../../../src/blueprint/engagement/document';
import { createBaseline } from '../../../../../src/blueprint/engagement/baselines';
import { parseEngagementFile, serializeEngagement } from '../../../../../src/blueprint/engagement/persistence';
import { generatePackage, PACKAGE_ARTIFACTS, verifyPackage } from '../../../../../src/blueprint/engagement/packages/generate';
import { deriveReadiness, mappingDesignDigest } from '../../../../../src/blueprint/engagement/readiness';
import { mappingTestReviewStatus, recordMappingTestReview } from '../../../../../src/blueprint/design/testReview';
import { buildAcceptedDocument } from '../../../../../src/blueprint/design/suggestions/accept';
import * as compiler from '../../../../../src/blueprint/design/suggestions/compile';
import * as executionBounds from '../../../../../src/blueprint/tutorial/limits';
import type { SuggestionTransition } from '../../../../../src/blueprint/design/suggestions/types';
import { digestCanonical } from '../../../../../src/blueprint/engagement/canonical';
import { installNetworkGuard } from '../networkGuard';
import { drain, fixture, hex, mappingId, success, syntheticEngagement, T0 } from './fixtures';
let restore: () => void;
beforeEach(() => { restore = installNetworkGuard(); }); afterEach(() => restore());
type F = ReturnType<typeof fixture>;
const command = (f: F, p: { attemptId: string; selectionPreviewId: string; selectionDigest: string }) => ({ attemptId: p.attemptId, selectionPreviewId: p.selectionPreviewId, selectionDigest: p.selectionDigest, ...f.expected(), reviewerRole: '  synthetic reviewer  ' });
it.each([['mappings',11],['fieldMappings',21],['goldenCases',11]] as const)('accepts worker-supported golden data named %s with %i values', async (key,count) => {
  const doc = syntheticEngagement();
  doc.technical.mappings[0].goldenCases[0].input.fields[key] = Array(count).fill('synthetic');
  const f = fixture({ doc }), preview = await f.selection();
  expect(await f.session.acceptDesignSuggestions(command(f,preview),f.fence)).toMatchObject({ ok: true });
  expect(f.host.state.document.technical.mappings[0].goldenCases).toEqual(doc.technical.mappings[0].goldenCases);
});
it.each(['items[10001]','items.length',Array(31).fill('child').join('.')])('refuses worker-out-of-bounds suggestion target %s before issuing a receipt', async targetPath => {
  const f = fixture({ targetPath }), attempt = await f.start();
  const before = f.host.state, receipt = before.suggestionState;
  expect(await f.session.previewSelection({ kind: 'selection', attemptId: attempt.attemptId, suggestionIds: ['g01'], ...f.expected() },f.fence)).toEqual({ ok: false, error: 'invalid_candidate' });
  expect(f.host.state.document).toBe(before.document);
  expect(f.host.state.suggestionState).toBe(receipt);
});
it.each(['items[10001]','items.length',Array(31).fill('child').join('.')])('rechecks worker bounds at acceptance for %s without consuming document or receipt', async targetPath => {
  const f = fixture({ targetPath });
  // Model a previously issued eligible receipt; final admission must stand alone.
  const previewOnly = jest.spyOn(executionBounds,'checkMappingExecutionBounds').mockImplementation(() => undefined);
  let preview: Awaited<ReturnType<F['selection']>>;
  try { preview = await f.selection(); } finally { previewOnly.mockRestore(); }
  const document = f.host.state.document, receipt = f.host.state.suggestionState;
  expect(await f.session.acceptDesignSuggestions(command(f,preview),f.fence)).toEqual({ ok: false, error: 'invalid_candidate' });
  expect(f.host.state.document).toBe(document);
  expect(f.host.state.suggestionState).toBe(receipt);
});
it('refuses session expiry during final validation without installing document or consuming receipt', async () => {
  const f = fixture(), p = await f.selection();
  f.host.change({ expiresAt: f.clock.now() + 1 });
  const before = f.host.state, document = before.document, receipt = before.suggestionState;
  f.host.validationAdvanceMs = 1;

  expect(await f.session.acceptDesignSuggestions(command(f, p), f.fence)).toEqual({ ok: false, error: 'stale_binding' });
  expect(f.host.state).toBe(before);
  expect(f.host.state.document).toBe(document);
  expect(f.host.state.suggestionState).toBe(receipt);
});
it('applies exactly the canonical receipt list once and lost acceptance recovers accepted status', async () => {
  const f = fixture(), original = structuredClone(f.host.state.document), p = await f.selection(['g02', 'g01']);
  expect(p.suggestionIds).toEqual(['g01', 'g02']); const result = success(await f.session.acceptDesignSuggestions(command(f, p), f.fence));
  expect(result.result).toEqual({ state: 'accepted', selectionDigest: p.selectionDigest, revision: 2 });
  expect(f.host.state.document.technical.mappings[0].fieldMappings).toEqual(p.fieldMappings); expect(f.host.state.documentGeneration).toBe(0); expect(f.host.state.document.revision.number).toBe(2);
  expect(await f.session.status(p.attemptId, f.fence)).toMatchObject({ result: result.result });
  expect(await f.session.acceptDesignSuggestions(command(f, p), f.fence)).toEqual({ ok: false, error: 'already_accepted' });
  expect(await f.session.cancel(p.attemptId, f.fence)).toMatchObject({ result: result.result }); expect(f.host.state.document.revision.number).toBe(2);
  const after = f.host.state.document;
  expect({ ...after.technical.mappings[0], fieldMappings: original.technical.mappings[0].fieldMappings }).toEqual(original.technical.mappings[0]);
  for (const key of ['scope', 'context', 'discovery', 'delivery', 'history', 'attachments', 'decisions', 'capabilities'] as const) expect(after[key]).toEqual(original[key]);
  expect(after.technical.ownership).toEqual(original.technical.ownership);
  expect(after.evidence.at(-1)).toMatchObject({ status: 'active', label: 'inferred', sourceRef: expect.stringMatching(/^blueprint-design-suggestion:v1:replay:design-replay-v1:[a-f0-9]{64}$/), observedAt: T0, environment: 'synthetic workbench', limitations: 'Operator-recorded acceptance of scripted mock (replay) suggestions, not a model result. It does not authenticate the reviewer or establish current passing tests or live vendor compatibility.' });
  expect(after.evidence.at(-1)?.statement).toContain('synthetic reviewer'); expect(after.evidence.at(-1)?.statement).toContain('scripted_mock'); expect(after.evidence.at(-1)?.statement).toContain('synthetic-task10'); expect(after.evidence.at(-1)?.statement).toContain(f.adapter.descriptor.scriptSha256);
  expect(after.links.at(-1)).toMatchObject({ kind: 'evidenced_by', from: { type: 'mapping', id: mappingId }, to: { type: 'evidence', id: after.evidence.at(-1)?.id } }); expect(JSON.stringify(after)).not.toContain('RATIONALE-SENTINEL');
});
it('changed selection requires a replacement preview; duplicates/empty/unknown are refused', async () => {
  const f = fixture(), a = await f.start();
  for (const [ids, error] of [[[], 'invalid_request'], [['g01', 'g01'], 'invalid_request'], [['g20'], 'unknown_suggestion']] as const) expect(await f.session.previewSelection({ kind: 'selection', attemptId: a.attemptId, suggestionIds: ids, ...f.expected() }, f.fence)).toEqual({ ok: false, error });
  const p = success(await f.session.previewSelection({ kind: 'selection', attemptId: a.attemptId, suggestionIds: ['g01'], ...f.expected() }, f.fence));
  const q = success(await f.session.previewSelection({ kind: 'selection', attemptId: a.attemptId, suggestionIds: ['g02'], ...f.expected() }, f.fence));
  expect(await f.session.acceptDesignSuggestions(command(f, p), f.fence)).toEqual({ ok: false, error: 'preview_missing' });
  expect(await f.session.acceptDesignSuggestions({ ...command(f, q), fieldMappings: [] }, f.fence)).toEqual({ ok: false, error: 'invalid_request' });
  expect(await f.session.acceptDesignSuggestions(command(f, q), f.fence)).toMatchObject({ ok: true }); expect(f.host.state.document.technical.mappings[0].fieldMappings).toEqual(q.fieldMappings);
});
it('unknown and foreign receipt IDs are indistinguishable and reject-all persists nothing', async () => {
  const a = fixture(), b = fixture(), p = await a.selection(), q = await b.selection();
  expect(await b.session.acceptDesignSuggestions({ ...command(b, q), selectionPreviewId: p.selectionPreviewId }, b.fence)).toEqual({ ok: false, error: 'preview_missing' });
  expect(await a.session.acceptDesignSuggestions({ ...command(a, p), selectionPreviewId: 'f'.repeat(64) }, a.fence)).toEqual({ ok: false, error: 'preview_missing' });
  const before = a.host.state.document; expect(await a.session.cancel(p.attemptId, a.fence)).toMatchObject({ result: { state: 'cancelled', reason: 'operator_cancelled' } });
  expect(await a.session.acceptDesignSuggestions(command(a, p), a.fence)).toEqual({ ok: false, error: 'preview_missing' }); expect(a.host.state.document).toBe(before);
});
it.each(['reviewerRole', 'digest', 'revision', 'snapshot'] as const)('validation %s retains eligible receipt', async kind => {
  const f = fixture(), p = await f.selection(), c = command(f, p);
  const patch = kind === 'reviewerRole' ? { reviewerRole: ' ' } : kind === 'digest' ? { selectionDigest: 'f'.repeat(64) } : kind === 'revision' ? { expectedRevision: 0 } : { expectedSnapshot: { digest: 'f'.repeat(64), generation: 0 } };
  expect(await f.session.acceptDesignSuggestions({ ...c, ...patch }, f.fence)).toMatchObject({ ok: false }); expect(f.host.state.document.revision.number).toBe(1);
  expect(await f.session.acceptDesignSuggestions(c, f.fence)).toMatchObject({ ok: true });
});
it('checks-present preserves checks/document/receipt; explicit clear then accept leaves empty checks and stale persisted review', async () => {
  const doc = syntheticEngagement(), mapping = doc.technical.mappings[0]; let id = 100;
  const check = { ok: true, issues: [] as string[], goldenPassed: 1, goldenTotal: 1, coveredDesignDigest: mappingDesignDigest(mapping) };
  const reviewed = recordMappingTestReview(doc, 1, { mappingId, reviewerRole: 'Reviewer', statement: 'Reviewed' }, check, { now: () => T0, newId: p => `${p}_${hex(id++)}` }); if (reviewed.ok === false) throw Error('review fixture');
  const f = fixture({ doc: reviewed.document }), p = await f.selection(); f.host.change({ technicalChecks: { [mappingId]: check }, contractValidation: { ok: true, issues: [], reasons: [], coveredContractDigest: '0'.repeat(64) } });
  const before = f.host.state.document, sidecar = f.host.state.suggestionState, checks = f.host.state.technicalChecks;
  expect(await f.session.acceptDesignSuggestions(command(f, p), f.fence)).toEqual({ ok: false, error: 'evidence_present' }); expect(f.host.state.document).toBe(before); expect(f.host.state.suggestionState).toBe(sidecar); expect(f.host.state.technicalChecks).toBe(checks);
  f.host.change({ technicalChecks: {}, contractValidation: undefined }); expect(await f.session.acceptDesignSuggestions(command(f, p), f.fence)).toMatchObject({ ok: true });
  expect(f.host.state.technicalChecks).toEqual({}); expect(f.host.state.contractValidation).toBeUndefined(); expect(mappingTestReviewStatus(EngagementDocumentSchema.parse(f.host.state.document), mappingId)).toBe('stale');
});
it.each(['authoring', 'host validation', 'host final expiry', 'host replacement'] as const)('atomic refusal retains originals for %s', async kind => {
  const f = fixture(), p = await f.selection(), before = f.host.state.document, receipt = f.host.state.suggestionState;
  if (kind === 'authoring') f.authoring.now = () => { throw Error('PRIVATE-SENTINEL'); };
  if (kind === 'host validation') f.host.failInstall = true;
  if (kind === 'host final expiry') f.host.afterTransition = () => { f.clock.advance(300000, false); };
  if (kind === 'host replacement') f.host.afterTransition = () => { f.host.change({ sessionInstanceId: 'replacement' }); };
  expect(await f.session.acceptDesignSuggestions(command(f, p), f.fence)).toMatchObject({ ok: false }); expect(f.host.state.document).toBe(before); expect(f.host.state.suggestionState).toBe(receipt);
  f.authoring.now = () => T0; f.host.failInstall = false; f.host.afterTransition = undefined;
  if (kind === 'authoring' || kind === 'host validation') expect(await f.session.acceptDesignSuggestions(command(f, p), f.fence)).toMatchObject({ ok: true });
  else expect(await f.session.acceptDesignSuggestions(command(f, p), f.fence)).toMatchObject({ ok: false });
});
it('synchronous authoring expiry invalidates receipt without committing; polls cannot extend selection lifetime', async () => {
  const f = fixture(), p = await f.selection(), c = command(f, p), before = f.host.state.suggestionState; f.clock.advance(299999, false); await f.session.status(p.attemptId, f.fence);
  f.authoring.now = () => { f.clock.advance(1, false); return T0; };
  expect(await f.session.acceptDesignSuggestions(c, f.fence)).toEqual({ ok: false, error: 'preview_expired' }); expect(f.host.state.document.revision.number).toBe(1); expect(f.host.state.suggestionState).toBe(before);
  expect(await f.session.acceptDesignSuggestions(c, f.fence)).toEqual({ ok: false, error: 'preview_expired' });
  expect(await f.session.acceptDesignSuggestions(c, f.fence)).toEqual({ ok: false, error: 'preview_missing' });
});
it.each([[19, ['g01'], true], [19, ['g01', 'g02'], false], [20, ['g01'], false]] as const)('capacity %i + %j accepts=%s without truncation', async (count, ids, accepted) => {
  const doc = syntheticEngagement(); doc.technical.mappings[0].fieldMappings = Array.from({ length: count }, (_, n) => ({ sourceField: `existing${n}`, targetField: `existing${n}`, transformationType: 'direct', isRequired: false }));
  const f = fixture({ doc }), a = await f.start(), before = f.host.state.document;
  const p = await f.session.previewSelection({ kind: 'selection', attemptId: a.attemptId, suggestionIds: ids, ...f.expected() }, f.fence);
  if (accepted) { const ready = success(p); expect(await f.session.acceptDesignSuggestions(command(f, ready), f.fence)).toMatchObject({ ok: true }); expect(f.host.state.document.technical.mappings[0].fieldMappings).toHaveLength(20); }
  else { expect(p).toEqual({ ok: false, error: 'mapping_limit' }); expect(f.host.state.document).toBe(before); }
});
it('worker-equivalent limits visibly refuse overdeep golden inputs before issuing a selection receipt', async () => {
  const doc = syntheticEngagement(); let deep: Record<string, unknown> = {}; for (let i = 0; i < 31; i++) deep = { child: deep }; doc.technical.mappings[0].goldenCases[0].input.fields = deep;
  const f = fixture({ doc }), a = await f.start(); expect(await f.session.previewSelection({ kind: 'selection', attemptId: a.attemptId, suggestionIds: ['g01'], ...f.expected() }, f.fence)).toEqual({ ok: false, error: 'invalid_candidate' }); expect(f.host.state.document.revision.number).toBe(1);
});
it('save/reopen preserves exact rows/provenance/link and requires fresh session tests; every internal/external artifact obeys projection', async () => {
  const f = fixture(), p = await f.selection(); success(await f.session.acceptDesignSuggestions(command(f, p), f.fence));
  const doc = EngagementDocumentSchema.parse(f.host.state.document), saved = serializeEngagement(doc, T0), loaded = parseEngagementFile(saved); if (loaded.ok === false) throw Error(loaded.errors.join(';'));
  expect(loaded.document.technical.mappings).toEqual(doc.technical.mappings); expect(loaded.document.evidence).toEqual(doc.evidence); expect(loaded.document.links).toEqual(doc.links);
  const reopened = fixture({ doc: loaded.document }); expect(reopened.host.state.technicalChecks).toEqual({}); expect(deriveReadiness(loaded.document, { technicalChecks: {} }).stages.technical_handoff_ready.findings.map(x => x.code)).toContain('synthetic_tests_not_run');
  for (const hidden of ['CATALOG-DESCRIPTION-SENTINEL', 'RATIONALE-SENTINEL', 'catalog-SENTINEL', 'requestPreviewId', 'selectionPreviewId']) expect(saved).not.toContain(hidden);
  const frozen = createBaseline(loaded.document, f.authoring); if (frozen.ok === false) throw Error(frozen.message);
  for (const audience of ['internal_full', 'external_review'] as const) {
    const pkg = generatePackage(frozen.document, frozen.baseline.id, audience, { generatedAt: T0, packageId: `pkg_${hex(999)}` }); expect(verifyPackage(pkg.artifacts, audience)).toEqual({ ok: true, errors: [] }); expect(Object.keys(pkg.artifacts).sort()).toEqual([...PACKAGE_ARTIFACTS].sort());
    for (const text of Object.values(pkg.artifacts)) for (const hidden of ['CATALOG-DESCRIPTION-SENTINEL', 'RATIONALE-SENTINEL', 'catalog-SENTINEL']) expect(text).not.toContain(hidden);
    if (audience === 'internal_full') {
      expect(pkg.artifacts['discovery.md']).toContain('Source provenance'); expect(pkg.artifacts['index.html']).toContain('evidenced_by'); expect(pkg.artifacts['scope-proposal.md']).toContain('evidenced');
      for (const token of ['synthetic-task10', 'scripted_mock', f.adapter.descriptor.scriptSha256!, doc.evidence.at(-1)!.limitations!, doc.evidence.at(-1)!.id]) expect(pkg.artifacts['index.html']).toContain(token);
      expect(pkg.artifacts['index.html']).toContain(`<td data-label="From">mapping ${mappingId}</td><td data-label="Link">evidenced_by</td><td data-label="To">evidence ${doc.evidence.at(-1)!.id}</td>`);
    }
    else for (const text of Object.values(pkg.artifacts)) for (const hidden of ['blueprint-design-suggestion:', 'synthetic-task10', 'scripted_mock', f.adapter.descriptor.scriptSha256!, doc.evidence.at(-1)!.id, doc.evidence.at(-1)!.limitations!]) expect(text).not.toContain(hidden);
  }
  reopened.session.destroy(); f.session.destroy(); await drain();
});
it('generic edits cannot forge acceptance or reserved evidence', () => {
  const doc = syntheticEngagement(), deps = { now: () => T0, newId: () => 'ev_0000aaaa' };
  expect(applyEdit(doc, 1, { op: 'accept_design_suggestions', mappingId, fieldMappings: [] }, deps)).toMatchObject({ ok: false });
  expect(applyEdit(doc, 1, { op: 'add_record', type: 'evidence', record: { label: 'inferred', statement: 'forged', sourceRef: 'blueprint-design-suggestion:v1:replay:forged' } }, deps)).toMatchObject({ ok: false });
});
it.each([299999, 300000])('independent receipt clock from290s refuses only at its own %ims expiry', async elapsed => {
  const f = fixture(), a = await f.start(); f.clock.advance(290000, false); await f.session.status(a.attemptId, f.fence);
  const p = success(await f.session.previewSelection({ kind: 'selection', attemptId: a.attemptId, suggestionIds: ['g01'], ...f.expected() }, f.fence)); f.clock.advance(elapsed, false);
  const result = await f.session.acceptDesignSuggestions(command(f, p), f.fence);
  if (elapsed < 300000) expect(result).toMatchObject({ result: { state: 'accepted' } });
  else {
    expect(result).toEqual({ ok: false, error: 'preview_expired' }); expect(await f.session.status(a.attemptId, f.fence)).toMatchObject({ result: { state: 'ready' } });
    const next = success(await f.session.previewSelection({ kind: 'selection', attemptId: a.attemptId, suggestionIds: ['g01'], ...f.expected() }, f.fence)); expect(next.selectionPreviewId).not.toBe(p.selectionPreviewId);
    expect(await f.session.acceptDesignSuggestions(command(f, next), f.fence)).toMatchObject({ ok: true });
  }
});
it.each([299999, 300000])('presenter time counts toward original issuance window: %i', async elapsed => {
  const timing: { advance?: () => void } = {}; const f = fixture({ presenter: () => { timing.advance?.(); return { before: [], beforeOmitted: 0, after: [], afterOmitted: 0 }; } });
  const a = await f.start(), original = success(await f.session.previewSelection({ kind: 'selection', attemptId: a.attemptId, suggestionIds: ['g01'], ...f.expected() }, f.fence)), old = f.host.state.suggestionState;
  timing.advance = () => f.clock.advance(elapsed, false);
  const p = await f.session.previewSelection({ kind: 'selection', attemptId: a.attemptId, suggestionIds: ['g02'], ...f.expected() }, f.fence);
  if (elapsed === 300000) { expect(p).toEqual({ ok: false, error: 'preview_expired' }); expect(f.host.state.suggestionState).toBe(old); }
  else { const q = success(p); f.clock.advance(1, false); expect(await f.session.acceptDesignSuggestions(command(f, q), f.fence)).toEqual({ ok: false, error: 'preview_expired' }); }
  expect(f.host.state.document.revision.number).toBe(1); expect(original.selectionPreviewId).toMatch(/^[a-f0-9]{64}$/);
});
it.each([299999, 300000])('host validation last clock enforces accept boundary %i with full rollback', async elapsed => {
  const f = fixture(), p = await f.selection(), doc = f.host.state.document, receipt = f.host.state.suggestionState;
  f.host.validationAdvanceMs = elapsed;
  const r = await f.session.acceptDesignSuggestions(command(f, p), f.fence);
  if (elapsed === 299999) expect(r).toMatchObject({ ok: true });
  else { expect(r).toEqual({ ok: false, error: 'preview_expired' }); expect(f.host.state.document).toBe(doc); expect(f.host.state.suggestionState).toBe(receipt); }
  f.host.validationAdvanceMs = 0;
});
it.each([NaN, Infinity, 'not-a-number'])('host rejects invalid nonpersistent commit deadline %s', async deadline => {
  const f = fixture(), before = f.host.state;
  await expect(f.host.transact(f.fence, () => ({ next: f.host.state, value: true, commitDeadlineAt: deadline as number }))).rejects.toThrow(); expect(f.host.state).toBe(before);
});
it('wire candidate-list mutation never changes the private accepted rows', async () => {
  const f = fixture(), p = await f.selection(), expected = structuredClone(p.fieldMappings);
  try { Object.assign(p.fieldMappings[0], { targetField: 'forged' }); } catch { /* Frozen projection is also safe. */ }
  expect(await f.session.acceptDesignSuggestions(command(f, p), f.fence)).toMatchObject({ ok: true }); expect(f.host.state.document.technical.mappings[0].fieldMappings).toEqual(expected);
});
it('original size and unavailable measurement refuse before authoring, preserving the eligible receipt', async () => {
  const doc = syntheticEngagement(); doc.scope.requirements = Array.from({ length: 290 }, (_, i) => ({ id: `req_${hex(i + 1)}`, status: 'active', shareable: false, statement: 'x'.repeat(19000), kind: 'business', sourceResponseIds: [] as string[] }));
  const f = fixture({ doc }), p = await f.selection(), original = f.host.state.document, state = f.host.state.suggestionState;
  f.authoring.now = () => { throw Error('must premeasure before authoring'); };
  // Original-admission refusal has priority over downstream candidate refusal.
  const downstream = jest.spyOn(compiler, 'compileSuggestions').mockReturnValue({ ok: false, error: 'invalid_candidate' });
  try { expect(await f.session.acceptDesignSuggestions(command(f, p), f.fence)).toEqual({ ok: false, error: 'repair_original_too_large' }); }
  finally { downstream.mockRestore(); }
  expect(f.host.state.document).toBe(original); expect(f.host.state.suggestionState).toBe(state);
  const invalid = syntheticEngagement(); invalid.technical.v1.transformations = [undefined];
  expect(buildAcceptedDocument(invalid, mappingId, invalid.technical.mappings[0].fieldMappings, { descriptor: f.adapter.descriptor, requestDigest: '0'.repeat(64) }, 'Reviewer', f.authoring)).toEqual({ ok: false, error: 'repair_measurement_unavailable' });
});
it('host calls the final transition once and rejects throws or thenables without either install', async () => {
  const f = fixture(), p = await f.selection(), before = f.host.state, calls = f.host.calls;
  await expect(f.host.transact(f.fence, () => { throw Error('synthetic transition failure'); })).rejects.toThrow('synthetic transition'); expect(f.host.calls).toBe(calls + 1); expect(f.host.state).toBe(before);
  await expect(f.host.transact(f.fence, () => Promise.resolve({ next: f.host.state, value: true }) as unknown as SuggestionTransition<boolean>)).rejects.toThrow('thenable transition'); expect(f.host.calls).toBe(calls + 2); expect(f.host.state).toBe(before);
  expect(await f.session.acceptDesignSuggestions(command(f, p), f.fence)).toMatchObject({ ok: true });
});
it('an escape-heavy oversized replacement presentation leaves the earlier receipt eligible', async () => {
  const state = { oversized: false };
  const f = fixture({ presenter: () => state.oversized ? { text: '\u0000'.repeat(400000) } : { before: [], beforeOmitted: 0, after: [], afterOmitted: 0 } }), p = await f.selection(), receipt = f.host.state.suggestionState;
  state.oversized = true;
  expect(await f.session.previewSelection({ kind: 'selection', attemptId: p.attemptId, suggestionIds: ['g02'], ...f.expected() }, f.fence)).toEqual({ ok: false, error: 'response_too_large' }); expect(f.host.state.suggestionState).toBe(receipt);
  expect(await f.session.acceptDesignSuggestions(command(f, p), f.fence)).toMatchObject({ ok: true });
});
it('uses host-derived committed identity and response snapshot with a distinct derivation', async () => {
  const f = fixture({ derive: (document, sessionId, generation) => ({ documentDigest: digestCanonical({ hostDocument: document }), snapshot: { digest: digestCanonical({ hostSnapshot: { sessionId, document } }), generation: generation + 73 } }) });
  const p = await f.selection();
  const beforeClear = { documentDigest: f.host.state.documentDigest, snapshot: f.host.state.snapshot };
  f.host.change({ technicalChecks: { [mappingId]: { ok: true, issues: [], goldenPassed: 1, goldenTotal: 1, coveredDesignDigest: '0'.repeat(64) } } });
  expect(await f.session.acceptDesignSuggestions(command(f, p), f.fence)).toEqual({ ok: false, error: 'evidence_present' });
  f.host.change({ technicalChecks: {}, contractValidation: undefined });
  expect({ documentDigest: f.host.state.documentDigest, snapshot: f.host.state.snapshot }).toEqual(beforeClear);
  const accepted = success(await f.session.acceptDesignSuggestions(command(f, p), f.fence));
  expect(accepted.context.snapshot).toEqual(f.host.state.snapshot); expect(accepted.context.snapshot.generation).toBe(73);
  expect(f.host.state.documentDigest).toBe(digestCanonical({ hostDocument: f.host.state.document }));
  expect(await f.session.previewRequest({ kind: 'request', mappingId, optInKeys: [], expectedRevision: accepted.context.revision, expectedSnapshot: accepted.context.snapshot }, f.fence)).toMatchObject({ ok: true });
});
it('caller wire fields cannot supply committed identity or consume its receipt', async () => {
  const f = fixture(), p = await f.selection(), original = f.host.state.document, receipt = f.host.state.suggestionState;
  expect(await f.session.acceptDesignSuggestions({ ...command(f, p), committedIdentity: { documentDigest: 'f'.repeat(64), snapshot: { digest: 'f'.repeat(64), generation: 0 } } }, f.fence)).toEqual({ ok: false, error: 'invalid_request' });
  expect(f.host.state.document).toBe(original); expect(f.host.state.suggestionState).toBe(receipt);
  expect(await f.session.acceptDesignSuggestions(command(f, p), f.fence)).toMatchObject({ ok: true });
});
