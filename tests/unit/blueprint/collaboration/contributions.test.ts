import { createCollaborationCore } from '../../../../src/blueprint/collaboration';
import { createAuditLog } from '../../../../src/blueprint/collaboration/audit';
import { contributionToResponseEdit } from '../../../../src/blueprint/collaboration/contributions';
import type { Result, Role, VerifiedPrincipal } from '../../../../src/blueprint/collaboration/contracts';
import { assembleCollaborationCore } from '../../../../src/blueprint/collaboration/facade';
import { validatePolicy } from '../../../../src/blueprint/collaboration/policy';
import { hmacHasher, SyntheticIdentityProvider, type ContentScanner } from '../../../../src/blueprint/collaboration/ports';
import { InMemoryCollaborationStore } from '../../../../src/blueprint/collaboration/store';
import { applyEdit, EngagementEditSchema } from '../../../../src/blueprint/engagement/authoring';
import { projectBaseline } from '../../../../src/blueprint/engagement/packages/projection';
import { emptyEngagement, hex, syntheticEngagement, T0 } from '../engagement/fixtures';
import { freeze } from '../engagement/freeze';
import { copyPolicy, counterRandom, fixedClock, TEST_KEY } from './fixtures';

const engagementRef = 'eng_aaaaaaaaaaaa';
const otherRef = 'eng_bbbbbbbbbbbb';
const adminId = 'prn_0000000000000001';
const assertion = { synthetic: true, kind: 'internal', identifier: 'admin@example.test' } as const;
const input = { engagementRef, plannedClose: '2024-02-29', retentionClass: 'ordinary', requiredResidency: 'synthetic-region' };
const denied = { ok: false, code: 'not_found_or_forbidden' };
const bounds = { ok: false, code: 'bounds_exceeded' };
const role = 'customer_contributor' as const;

function ok<T>(result: Result<T>): T {
  if (result.ok === false) throw new Error('expected success, got ' + result.code);
  return result.value;
}

function projected() {
  const { baseline } = freeze(emptyEngagement(), { newId: prefix => prefix + '_' + hex(2111), now: () => T0 });
  return projectBaseline({ ...baseline, externalRef: 'x-aaaaaaaaaaaa' }, 'external_review');
}

function setup(scanner?: ContentScanner) {
  const supplied = copyPolicy();
  const policy = validatePolicy(supplied);
  const random = counterRandom();
  const clock = fixedClock(Date.parse('2024-02-01T12:00:00.000Z'));
  const hasher = hmacHasher(TEST_KEY);
  const store = new InMemoryCollaborationStore(createAuditLog(policy, random));
  const identity = new SyntheticIdentityProvider(hasher, random, () => store.readIdentitySnapshot());
  const core = assembleCollaborationCore({ clock, random, hasher, identity, scanner, deploymentAdmins: [adminId] }, supplied, store);
  const record = ok(core.registerEngagement(assertion, input));
  const admin = ok(identity.verify(assertion)).principal;
  function participant(name: string, grantedRole: Role = role, ref = engagementRef) {
    const person = { synthetic: true, kind: 'customer', identifier: name + '@example.test' };
    const issued = ok(core.issueInvitation(admin, { engagementRef: ref, role: grantedRole, identifier: person.identifier }));
    const grant = ok(core.redeemInvitation(issued.token, person));
    return { grant, actor: ok(identity.verify(person)).principal };
  }
  const first = participant('first');
  const second = participant('second', 'customer_reviewer');
  const outsider = participant('third');
  const publication = ok(core.publishProjection(admin, engagementRef, projected()));
  function request(recipients = [first.grant.grantId, second.grant.grantId], publicationId?: string) {
    return core.openRequest(admin, {
      engagementRef, prompt: 'Share one rehearsal answer', recipientGrantIds: recipients,
      ...(publicationId === undefined ? {} : { publicationId }), closesAt: clock.now() + 60_000,
    });
  }
  return { core, store, admin, first, second, outsider, publication, request, clock, record, participant };
}

test('all contribution methods refuse before any dependency read without policy', () => {
  const read = jest.fn(() => { throw new Error('unexpected dependency read'); });
  const core = createCollaborationCore(new Proxy({}, { get: read, ownKeys: read, getOwnPropertyDescriptor: read }));
  const staff: VerifiedPrincipal = { kind: 'internal', identifierDigest: 'a'.repeat(64), principalId: adminId, assurance: 'synthetic' };
  for (const result of [
    core.openRequest(staff, { engagementRef, prompt: 'x', recipientGrantIds: [], closesAt: 0 }),
    core.closeRequest(staff, 'bad'), core.submitContribution(staff, 'bad', 'x'), core.listContributions(staff, 'bad'),
    core.withdrawContribution(staff, 'bad'), core.declineContribution(staff, 'bad'), core.markPromoted(staff, 'bad'),
    core.prepareContributionPromotion(staff, 'bad'),
  ]) expect(result).toEqual({ ok: false, code: 'policy_unavailable' });
  expect(read).not.toHaveBeenCalled();
});

test('admits 20,000 characters and the twentieth contribution and refuses each next boundary', () => {
  const { core, first, request, store } = setup();
  const row = ok(request());
  expect(ok(core.submitContribution(first.actor, row.requestId, 'a'.repeat(20_000)))).toMatchObject({ text: 'a'.repeat(20_000) });
  expect(core.submitContribution(first.actor, row.requestId, 'a'.repeat(20_001))).toEqual(bounds);
  for (let count = 1; count < 20; count++) ok(core.submitContribution(first.actor, row.requestId, 'reply ' + count));
  expect(core.submitContribution(first.actor, row.requestId, 'twenty-one')).toEqual(bounds);
  expect(store.readSnapshot().contributions.size).toBe(20);
});

test('publication-free requests have an explicit audience and customers see only their own contribution', () => {
  const { core, first, second, outsider, request, admin } = setup();
  expect(request([])).toEqual(denied);
  const row = ok(request());
  const left = ok(core.submitContribution(first.actor, row.requestId, 'first contribution'));
  const right = ok(core.submitContribution(second.actor, row.requestId, 'second contribution'));
  expect(ok(core.listContributions(first.actor, row.requestId)).map(item => item.contributionId)).toEqual([left.contributionId]);
  expect(ok(core.listContributions(second.actor, row.requestId)).map(item => item.contributionId)).toEqual([right.contributionId]);
  expect(ok(core.listContributions(admin, row.requestId))).toHaveLength(2);
  expect(core.submitContribution(outsider.actor, row.requestId, 'outsider')).toEqual(denied);
  expect(core.listContributions(outsider.actor, row.requestId)).toEqual(denied);
  expect(core.withdrawContribution(second.actor, left.contributionId)).toEqual(denied);
});

test('cross-engagement publication and recipient links are refused', () => {
  const { core, admin, first, request, participant } = setup();
  ok(core.registerEngagement(assertion, { ...input, engagementRef: otherRef }));
  const foreignGrant = participant('foreign', role, otherRef).grant;
  const foreignPublication = ok(core.publishProjection(admin, otherRef, projected()));
  expect(request([foreignGrant.grantId])).toEqual(denied);
  expect(request([first.grant.grantId], foreignPublication.publicationId)).toEqual(denied);
});

test.each(['withdrawn publication', 'ended grant', 'expired grant', 'closed engagement'] as const)(
  'rechecks customer access at use time after %s',
  change => {
    const { core, admin, first, second, publication, request, clock } = setup();
    const row = ok(request([first.grant.grantId, second.grant.grantId], publication.publicationId));
    expect(core.submitContribution(first.actor, row.requestId, 'unentitled')).toEqual(denied);
    expect(core.listContributions(first.actor, row.requestId)).toEqual(denied);
    ok(core.addPublicationToGrant(admin, first.grant.grantId, publication.publicationId));
    const own = ok(core.submitContribution(first.actor, row.requestId, 'allowed'));
    expect(ok(core.listContributions(first.actor, row.requestId)).map(value => value.contributionId)).toEqual([own.contributionId]);
    if (change === 'withdrawn publication') ok(core.withdrawPublication(admin, publication.publicationId));
    if (change === 'ended grant') ok(core.endGrant(admin, first.grant.grantId, 'revoked'));
    if (change === 'expired grant') clock.advance(first.grant.endsAt - clock.now());
    if (change === 'closed engagement') ok(core.closeEngagement(admin, engagementRef));
    expect(core.submitContribution(first.actor, row.requestId, 'no longer eligible').ok).toBe(false);
    expect(core.listContributions(first.actor, row.requestId)).toEqual(denied);
  },
);

test('closing and the exact request deadline halt new submissions', () => {
  const { core, admin, first, request, clock } = setup();
  const explicitlyClosed = ok(request());
  ok(core.closeRequest(admin, explicitlyClosed.requestId));
  expect(core.submitContribution(first.actor, explicitlyClosed.requestId, 'late')).toEqual(denied);
  const deadline = ok(request());
  clock.advance(deadline.closesAt - clock.now());
  expect(core.submitContribution(first.actor, deadline.requestId, 'at the deadline')).toEqual(denied);
});

test('after publication withdrawal staff can read and decline retained submissions', () => {
  const { core, admin, first, publication, request } = setup();
  ok(core.addPublicationToGrant(admin, first.grant.grantId, publication.publicationId));
  const row = ok(request([first.grant.grantId], publication.publicationId));
  const submitted = ok(core.submitContribution(first.actor, row.requestId, 'Historical contribution'));
  ok(core.withdrawPublication(admin, publication.publicationId));
  expect(core.listContributions(first.actor, row.requestId)).toEqual(denied);
  expect(ok(core.listContributions(admin, row.requestId))).toMatchObject([{ contributionId: submitted.contributionId }]);
  expect(core.prepareContributionPromotion(admin, submitted.contributionId)).toEqual(denied);
  ok(core.declineContribution(admin, submitted.contributionId));
  expect(ok(core.listContributions(admin, row.requestId))[0].status).toBe('declined');
});

test('preserves contribution text and stored attribution, with scanner results visible only to staff', () => {
  const inspect = jest.fn(() => ({ status: 'warnings', codes: ['synthetic_warning'] } as const));
  const { core, first, admin, request, store, record } = setup({ scan: text => {
    const result = inspect(text);
    return { status: result.status, codes: [...result.codes] };
  } });
  const row = ok(request());
  const text = '<script>synthetic-marker</script>\n' + String.fromCharCode(96).repeat(3) + '\nhttps://example.invalid/';
  const fetch = jest.spyOn(globalThis, 'fetch').mockImplementation(() => { throw new Error('unexpected fetch'); });
  try {
    const contribution = ok(core.submitContribution(first.actor, row.requestId, text));
    expect(contribution).toMatchObject({
      text, grantId: first.grant.grantId, submittedRole: role,
      participantAlias: store.readSnapshot().audit.lookupAlias(record.registrationId, first.actor.principalId),
    });
    expect(ok(core.listContributions(admin, row.requestId))[0]).toMatchObject({ scan: { status: 'warnings', codes: ['synthetic_warning'] } });
    expect(ok(core.listContributions(first.actor, row.requestId))[0]).not.toHaveProperty('scan');
    expect(inspect).toHaveBeenCalledWith(text);
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    fetch.mockRestore();
  }
});

test('promotion uses only stored attribution, validates both schemas and applies to a P2 clone', () => {
  const { core, first, admin, request, store } = setup();
  const row = ok(request());
  const contribution = ok(core.submitContribution(first.actor, row.requestId, 'A reported answer'));
  const staffOnly = ok(core.listContributions(admin, row.requestId))[0];
  expect(staffOnly.scan).toEqual({ status: 'not_scanned', codes: [] });
  expect(core.prepareContributionPromotion(first.actor, contribution.contributionId)).toEqual(denied);
  const stored = ok(core.prepareContributionPromotion(admin, contribution.contributionId));
  expect(Object.keys(stored).sort()).toEqual(['id', 'participantAlias', 'submittedAt', 'submittedRole', 'text']);
  const original = syntheticEngagement();
  const before = structuredClone(original);
  const questionId = original.discovery.questions[0].id;
  const staff = { questionId, recordedByRole: 'engagement_lead' };
  const envelope = ok(contributionToResponseEdit(stored, staff));
  expect(envelope).toMatchObject({ policy: 'synthetic_rehearsal_unapproved', rehearsalOnly: true });
  expect(EngagementEditSchema.safeParse(envelope.payload).success).toBe(true);
  const deps = { newId: (prefix: string) => prefix + '_' + hex(999), now: () => T0 };
  const candidate = applyEdit(structuredClone(original), original.revision.number, envelope.payload, deps);
  expect(candidate.ok).toBe(true);
  if (candidate.ok === true) expect(candidate.document.discovery.responses.at(-1)).toMatchObject({
    questionId, recordedByRole: 'engagement_lead', text: contribution.text, respondentRef: contribution.participantAlias,
    respondentRole: role, evidenceLabel: 'reported', sourceRef: 'collab:' + contribution.contributionId,
  });
  expect(contributionToResponseEdit(stored, { ...staff, questionId: 'invalid question reference' }).ok).toBe(false);
  const missingQuestion = ok(contributionToResponseEdit(stored, { ...staff, questionId: 'q_' + hex(555) }));
  expect(applyEdit(structuredClone(original), original.revision.number, missingQuestion.payload, deps)).toMatchObject({ ok: false, code: 'rejected' });
  expect(applyEdit(structuredClone(original), original.revision.number + 1, envelope.payload, deps)).toMatchObject({ ok: false, code: 'stale_revision' });
  const oversized = structuredClone(original);
  const requirement = oversized.scope.requirements[0];
  oversized.scope.requirements = Array.from({ length: 290 }, (_, index) => ({
    ...structuredClone(requirement), id: 'req_' + hex(index + 1),
    externalAlias: 'x-' + hex(index + 65536).padStart(12, '0'), statement: 'x'.repeat(19_000),
  }));
  const beforeOversized = JSON.stringify(oversized);
  expect(applyEdit(oversized, oversized.revision.number, envelope.payload, deps, { mode: 'normal' })).toMatchObject({
    ok: false, code: 'document_too_large',
  });
  expect(JSON.stringify(oversized)).toBe(beforeOversized);
  expect(original).toEqual(before);
  const retained = JSON.stringify([...store.readSnapshot().contributions]);
  expect(retained).not.toContain('questionId');
  expect(retained).not.toContain(questionId);
  for (const hidden of [first.actor.principalId, first.actor.identifierDigest, 'PRIVATE-MARGIN-SENTINEL']) {
    expect(retained).not.toContain(hidden);
    expect(JSON.stringify(envelope)).not.toContain(hidden);
  }
  expect(core.markPromoted(first.actor, contribution.contributionId)).toEqual(denied);
  ok(core.markPromoted(admin, contribution.contributionId));
  expect(store.readSnapshot().contributions.get(contribution.contributionId)?.status).toBe('promoted');
});

test('records preparation separately and logs one promotion only when the submitted status changes', () => {
  const { core, first, admin, request, store, record } = setup();
  const target = ok(core.submitContribution(first.actor, ok(request()).requestId, 'A candidate')).contributionId;
  const actions = () => store.readSnapshot().audit.readSegment(record.registrationId)
    .filter(event => event.targetRef === target).map(event => event.action);
  ok(core.prepareContributionPromotion(admin, target));
  ok(core.prepareContributionPromotion(admin, target));
  expect(store.readSnapshot().contributions.get(target)?.status).toBe('submitted');
  expect(actions()).toEqual(['submit_contribution', 'prepare_contribution_promotion', 'prepare_contribution_promotion']);
  ok(core.markPromoted(admin, target));
  expect(core.markPromoted(admin, target)).toEqual(denied);
  expect(store.readSnapshot().contributions.get(target)?.status).toBe('promoted');
  expect(actions()).toEqual([
    'submit_contribution', 'prepare_contribution_promotion', 'prepare_contribution_promotion', 'promote_contribution',
  ]);
});

test('withdraw and decline append distinct terminal statuses under the owning roles', () => {
  const { core, first, admin, request, store } = setup();
  const row = ok(request());
  const left = ok(core.submitContribution(first.actor, row.requestId, 'withdraw me'));
  const right = ok(core.submitContribution(first.actor, row.requestId, 'decline me'));
  expect(core.declineContribution(first.actor, right.contributionId)).toEqual(denied);
  expect(core.withdrawContribution(admin, left.contributionId)).toEqual(denied);
  ok(core.withdrawContribution(first.actor, left.contributionId));
  ok(core.declineContribution(admin, right.contributionId));
  expect(store.readSnapshot().contributions.get(left.contributionId)?.status).toBe('withdrawn');
  expect(store.readSnapshot().contributions.get(right.contributionId)?.status).toBe('declined');
  expect(core.prepareContributionPromotion(admin, right.contributionId)).toEqual(denied);
});
