import { A7_LIMITS } from '../../../../src/blueprint/ai/limits';
import { DESIGN_LIMITS } from '../../../../src/blueprint/design/limits';
import { createDesignSuggestionAdapter } from '../../../../src/blueprint/design/suggestions/adapter';
import { normalizeDescriptor } from '../../../../src/blueprint/design/suggestions/pending';
import type { LiveDescriptor } from '../../../../src/blueprint/design/suggestions/types';
import { readLiveMappingProvenance } from '../../../../src/blueprint/workbench/designSuggestions';
import { body } from '../design/suggestions/fixtures';
import { approvedPreview, lookup, mappingHost, mappingOptions, secret, testPattern, values } from './aiMappingFixture';

test('live descriptors carry provider provenance while replay and inert remain closed', () => {
  const descriptor: LiveDescriptor = { adapterId: 'fixture-live', mode: 'live', egress: 'provider',
    dataUseRow: 'A5', provenance: 'live_model', scriptId: null, scriptSha256: null,
    destination: 'http://127.0.0.1:9/v1', model: 'synthetic-model' };
  const suggest = jest.fn(async () => ({ kind: 'ok' as const, body: body() }));
  const adapter = createDesignSuggestionAdapter({ mode: 'live', descriptor, suggest });
  expect(normalizeDescriptor(adapter)).toEqual(descriptor);
  expect(() => normalizeDescriptor({ ...adapter, descriptor: { ...descriptor, egress: 'none' } })).toThrow('Invalid design adapter descriptor');
  expect(createDesignSuggestionAdapter().descriptor).toMatchObject({ mode: 'inert', egress: 'none' });
});

test.each(mappingOptions)('same path discloses only $side $option and sends the exact reviewed bytes', async option => {
  const host = await mappingHost();
  const preview = await approvedPreview(host, [option]);
  for (const other of mappingOptions) {
    const marker = other.option === 'enum' ? values[other.side] : lookup[other.side];
    if (other.side === option.side && other.option === option.option) expect(preview.body).toContain(marker);
    else expect(preview.body).not.toContain(marker);
  }
  expect(preview.body).not.toContain('OBJECT-ID-SENTINEL');
  expect(preview.body).not.toContain('CATALOG-LABEL-SENTINEL');
  expect(preview.body).not.toContain('CATALOG-DESCRIPTION-SENTINEL');
  expect(preview.body).not.toContain('SYNTHETIC-PRIVATE-ENGAGEMENT-PURPOSE');
  expect(preview.body).not.toContain('#1001');
  expect(preview.body).not.toContain(secret);
  const command = { handle: preview.handle, sha256: preview.sha256 };
  const response = await host.session.ai('mapping/dispatch', command);
  expect(response.status).toBe(200);
  const attempt = await response.json();
  expect(attempt).toMatchObject({ kind: 'ok', attemptId: expect.stringMatching(/^[a-f0-9]{64}$/) });
  expect(host.sent).toEqual([Buffer.from(preview.body, 'utf8')]);
  expect(readLiveMappingProvenance(host.session.live, attempt.attemptId)).toMatchObject({
    attemptId: attempt.attemptId, requestDigest: preview.sha256, options: [option], matchStatus: 'matched',
  });
  expect((await host.session.ai('mapping/dispatch', command)).status).toBe(403);
  expect(host.sent).toHaveLength(1);
  host.advance(2 * A7_LIMITS.request.wallTimeMs);
  expect(readLiveMappingProvenance(host.session.live, attempt.attemptId)).toBeNull();
});

test('consent is required and one disclosure opt-in cannot authorize another', async () => {
  const host = await mappingHost({ grant: false });
  const { session } = host;
  const command = { mappingId: session.mappingId, options: [mappingOptions[0]] };
  expect((await session.ai('mapping/preview', command)).status).toBe(403);
  await host.grantMapping(session, ['fieldDescriptions']);
  expect((await session.ai('mapping/preview', command)).status).toBe(403);
  expect((await session.ai('mapping/preview', { ...command, options: [mappingOptions[1]] })).status).toBe(200);
  await host.grantMapping(session, ['mappingEnums'], ['D1']);
  expect((await session.ai('mapping/preview', command)).status).toBe(403);
  expect(host.sent).toEqual([]);
});

test('a mapping preview with empty or duplicated field options refuses and sends nothing', async () => {
  const host = await mappingHost();
  const { session } = host;
  await approvedPreview(host, [mappingOptions[0]]);
  for (const options of [[{ ...mappingOptions[0], path: '' }], [mappingOptions[0], mappingOptions[0]]]) {
    const response = await session.ai('mapping/preview', { mappingId: session.mappingId, options });
    expect(response.status).toBe(403);
  }
  expect(host.sent).toEqual([]);
});

test('forged digest, cross-session handle, and changed catalog cannot send', async () => {
  const host = await mappingHost();
  const preview = await approvedPreview(host, [mappingOptions[0]]);
  const other = await host.open();
  await host.grantMapping(other);
  const approved = { handle: preview.handle, sha256: preview.sha256 };
  expect((await other.ai('mapping/dispatch', approved)).status).toBe(403);
  expect((await host.session.ai('mapping/dispatch', { ...approved, body: 'unapproved replacement' })).status).toBe(403);
  expect((await host.session.ai('mapping/dispatch', { ...approved, sha256: '0'.repeat(64) })).status).toBe(403);
  const current = await approvedPreview(host, [mappingOptions[0]]);
  expect((await host.session.replaceBindings()).status).toBe(200);
  expect((await host.session.ai('mapping/dispatch', { handle: current.handle, sha256: current.sha256 })).status).toBe(403);
  expect(host.sent).toEqual([]);
});

test('changing the launch binding invalidates mapping previews in both sessions', async () => {
  const host = await mappingHost();
  const first = await approvedPreview(host, [mappingOptions[0]]);
  const other = await host.open();
  await host.grantMapping(other);
  const response = await other.ai('mapping/preview', { mappingId: other.mappingId, options: [mappingOptions[2]] });
  expect(response.status).toBe(200);
  const second = (await response.json()).preview;
  expect((await host.apply('synthetic-replacement-model')).status).toBe(200);
  expect((await host.session.ai('mapping/dispatch', { handle: first.handle, sha256: first.sha256 })).status).toBe(403);
  expect((await other.ai('mapping/dispatch', { handle: second.handle, sha256: second.sha256 })).status).toBe(403);
  expect(host.sent).toEqual([]);
});

test('a pattern confirmation is bounded, origin-bound and can be used only once', async () => {
  const host = await mappingHost({ description: 'Fixture token-shaped text ' + testPattern });
  const { session } = host;
  const command = { mappingId: session.mappingId, options: [mappingOptions[1]] };
  const response = await session.ai('mapping/preview', command);
  const review = await response.json() as { code: string; confirmation: { id: string; excerpt: string; originRef: string } };
  expect(review).toMatchObject({ code: 'confirmation_required', confirmation: { id: expect.any(String), originRef: expect.any(String) } });
  expect(review.confirmation.excerpt.length).toBeGreaterThan(0);
  expect(review.confirmation.excerpt.length).toBeLessThanOrEqual(200);
  expect((await session.ai('mapping/confirm', { id: review.confirmation.id, originRef: 'forged' })).status).toBe(403);
  const other = await host.open();
  await host.grantMapping(other);
  expect((await other.ai('mapping/confirm', { id: review.confirmation.id })).status).toBe(403);
  expect((await session.ai('mapping/confirm', { id: review.confirmation.id })).status).toBe(200);
  expect((await session.ai('mapping/confirm', { id: review.confirmation.id })).status).toBe(403);
  const preview = await approvedPreview(host, [mappingOptions[1]]);
  const repeat = await session.ai('mapping/preview', command);
  expect(await repeat.json()).toMatchObject({ code: 'confirmation_required', confirmation: { id: expect.any(String) } });
  expect((await session.ai('mapping/dispatch', { handle: preview.handle, sha256: preview.sha256 })).status).toBe(200);
  expect(host.sent).toEqual([Buffer.from(preview.body, 'utf8')]);
});

test('a registered secret refuses preview without offering confirmation', async () => {
  const host = await mappingHost({ description: secret });
  const { session } = host;
  await approvedPreview(host, [mappingOptions[2]]);
  const response = await session.ai('mapping/preview', { mappingId: session.mappingId, options: [mappingOptions[1]] });
  expect(response.status).toBe(403);
  const refusal = await response.text();
  expect(refusal).not.toContain(secret);
  expect(refusal).not.toContain('confirmation_required');
  expect(host.sent).toEqual([]);
});

test('the same pattern in another side requires its own confirmation', async () => {
  const host = await mappingHost({ description: testPattern, targetDescription: testPattern });
  const { session } = host;
  const preview = () => session.ai('mapping/preview', { mappingId: session.mappingId, options: [mappingOptions[1], mappingOptions[3]] });
  const first = await (await preview()).json();
  expect(first).toMatchObject({ code: 'confirmation_required', confirmation: { originRef: 'source/s002/description' } });
  expect((await session.ai('mapping/confirm', { id: first.confirmation.id })).status).toBe(200);
  const second = await (await preview()).json();
  expect(second).toMatchObject({ code: 'confirmation_required', confirmation: { originRef: 'target/t002/description' } });
  expect(second.confirmation.id).not.toBe(first.confirmation.id);
  expect((await session.ai('mapping/confirm', { id: first.confirmation.id })).status).toBe(403);
  expect((await session.ai('mapping/confirm', { id: second.confirmation.id })).status).toBe(200);
  expect(await (await preview()).json()).toMatchObject({ ok: true, preview: { sha256: expect.stringMatching(/^[a-f0-9]{64}$/) } });
  expect(host.sent).toEqual([]);
});

test('a validated live attempt cannot be accepted or dispatched via replay endpoints', async () => {
  const host = await mappingHost();
  const { session } = host;
  const preview = await approvedPreview(host, [mappingOptions[0]]);
  const dispatched = await session.ai('mapping/dispatch', { handle: preview.handle, sha256: preview.sha256 });
  expect(dispatched.status).toBe(200);
  const { attemptId } = await dispatched.json();
  const inventedDigest = '0'.repeat(64);
  const request = await session.legacy('request', { requestPreviewId: inventedDigest, requestDigest: preview.sha256 });
  expect(request.status).toBe(503);
  const accepted = await session.legacy('accept', { attemptId, selectionPreviewId: inventedDigest,
    selectionDigest: inventedDigest, reviewerRole: 'Synthetic operator' });
  expect(accepted.status).toBe(503);
  expect(host.sent).toHaveLength(1);
  expect(session.live.document.evidence).toEqual([]);
  expect((await session.replaceBindings()).status).toBe(200);
  expect(readLiveMappingProvenance(session.live, attemptId)).toBeNull();
});

test('provider failure sends once and produces no live mapping provenance', async () => {
  const host = await mappingHost({ peerStatus: 503 });
  const preview = await approvedPreview(host, [mappingOptions[0]]);
  const command = { handle: preview.handle, sha256: preview.sha256 };
  const attempt = await host.session.ai('mapping/dispatch', command);
  expect(attempt.status).toBe(200);
  const failure = await attempt.json();
  expect(failure).toMatchObject({ kind: 'unavailable' });
  expect(failure).not.toHaveProperty('attemptId');
  expect(readLiveMappingProvenance(host.session.live, '0'.repeat(64))).toBeNull();
  expect((await host.session.ai('mapping/dispatch', command)).status).toBe(403);
  expect(host.sent).toEqual([Buffer.from(preview.body, 'utf8')]);
  const next = await approvedPreview(host, [mappingOptions[2]]);
  const nextAttempt = await host.session.ai('mapping/dispatch', { handle: next.handle, sha256: next.sha256 });
  expect(await nextAttempt.json()).toEqual({ kind: 'unavailable', reason: 'adapter_failure' });
  expect(host.sent).toEqual([preview, next].map(approved => Buffer.from(approved.body, 'utf8')));
});

test('live mapping reserves one in-flight call per session before sending', async () => {
  let arrives: () => void = () => undefined;
  let release: () => void = () => undefined;
  const firstArrived = new Promise<void>(resolve => { arrives = resolve; });
  const firstCanFinish = new Promise<void>(resolve => { release = resolve; });
  const host = await mappingHost({ beforeReply: async request => {
    if (request === 1) {
      arrives();
      await firstCanFinish;
    }
  } });
  const { session } = host;
  const first = await approvedPreview(host, [mappingOptions[0]]);
  const other = await host.open();
  await host.grantMapping(other);
  const separateResult = await other.ai('mapping/preview', { mappingId: other.mappingId, options: [] });
  expect(separateResult.status).toBe(200);
  const separate = (await separateResult.json()).preview as { handle: string; sha256: string; body: string };
  const approve = ({ handle, sha256 }: { handle: string; sha256: string }) => ({ handle, sha256 });
  const pending = session.ai('mapping/dispatch', approve(first));
  try {
    await Promise.race([firstArrived, pending.then(() => { throw new Error('First call did not reach the synthetic peer'); })]);
    const second = await approvedPreview(host, [mappingOptions[2]]);
    const refused = await session.ai('mapping/dispatch', approve(second));
    expect(refused.status).toBe(403);
    expect(host.sent).toEqual([Buffer.from(first.body, 'utf8')]);
    const independent = await other.ai('mapping/dispatch', approve(separate));
    expect(independent.status).toBe(200);
    expect(await independent.json()).toMatchObject({ kind: 'ok' });
    release();
    expect(await (await pending).json()).toMatchObject({ kind: 'ok' });
    expect(await (await session.ai('mapping/dispatch', approve(second))).json()).toMatchObject({ kind: 'ok' });
    expect(host.sent).toEqual([first, separate, second].map(preview => Buffer.from(preview.body, 'utf8')));
  } finally {
    release();
    await pending.catch(() => undefined);
  }
});

test('a fresh mapping preview replaces the old approval without dispatching it', async () => {
  const host = await mappingHost();
  const earlier = await approvedPreview(host, [mappingOptions[0]]);
  const latest = await approvedPreview(host, [mappingOptions[2]]);
  expect(latest.handle).not.toBe(earlier.handle);
  expect((await host.session.ai('mapping/dispatch', { handle: earlier.handle, sha256: earlier.sha256 })).status).toBe(403);
  expect(host.sent).toEqual([]);
  const response = await host.session.ai('mapping/dispatch', { handle: latest.handle, sha256: latest.sha256 });
  expect(await response.json()).toMatchObject({ kind: 'ok' });
  expect(host.sent).toEqual([Buffer.from(latest.body, 'utf8')]);
});

test('live mapping refuses a further attempt after the session P4 quota even if results expired', async () => {
  const host = await mappingHost();
  const attemptIds: string[] = [];
  const maxAttempts = DESIGN_LIMITS.suggestions.maxAttempts;
  for (let admitted = 0; admitted < maxAttempts; admitted++) {
    const preview = await approvedPreview(host, []);
    const response = await host.session.ai('mapping/dispatch', { handle: preview.handle, sha256: preview.sha256 });
    expect(response.status).toBe(200);
    const result = await response.json() as { kind: string; attemptId: string };
    expect(result.kind).toBe('ok');
    attemptIds.push(result.attemptId);
  }
  expect(attemptIds).toHaveLength(DESIGN_LIMITS.suggestions.maxRetainedAttempts);
  for (const id of attemptIds) expect(readLiveMappingProvenance(host.session.live, id)).not.toBeNull();

  host.advance(DESIGN_LIMITS.suggestions.previewLifetimeMs);
  expect(readLiveMappingProvenance(host.session.live, attemptIds[0])).toBeNull();
  const another = await approvedPreview(host, []);
  expect((await host.session.ai('mapping/dispatch', { handle: another.handle, sha256: another.sha256 })).status).toBe(403);
  expect(host.sent).toHaveLength(maxAttempts);
});

test('PR 1C mapping/preview refuses stale expectedCatalogGeneration or expectedBindingsGeneration', async () => {
  const host = await mappingHost();
  const { session } = host;
  const base = {
    mappingId: session.mappingId,
    options: [],
    expectedCatalogGeneration: session.live.catalogGeneration,
    expectedBindingsGeneration: session.live.bindingsGeneration,
  };
  expect((await session.ai('mapping/preview', {
    ...base,
    expectedCatalogGeneration: base.expectedCatalogGeneration + 1,
  })).status).toBe(403);
  expect((await session.ai('mapping/preview', {
    ...base,
    expectedBindingsGeneration: base.expectedBindingsGeneration + 1,
  })).status).toBe(403);
  expect((await session.ai('mapping/preview', base)).status).toBe(200);
});
