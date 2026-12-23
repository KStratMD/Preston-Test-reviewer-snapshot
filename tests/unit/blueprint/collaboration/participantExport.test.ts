import { createCollaborationCore } from '../../../../src/blueprint/collaboration';
import { createAuditLog } from '../../../../src/blueprint/collaboration/audit';
import type { Grant, Result, VerifiedPrincipal } from '../../../../src/blueprint/collaboration/contracts';
import { serializeExport } from '../../../../src/blueprint/collaboration/exports';
import { assembleCollaborationCore } from '../../../../src/blueprint/collaboration/facade';
import { validatePolicy } from '../../../../src/blueprint/collaboration/policy';
import { hmacHasher, SyntheticIdentityProvider } from '../../../../src/blueprint/collaboration/ports';
import { InMemoryCollaborationStore, type CollaborationContext, transact } from '../../../../src/blueprint/collaboration/store';
import { projectBaseline } from '../../../../src/blueprint/engagement/packages/projection';
import { emptyEngagement, hex, T0 } from '../engagement/fixtures';
import { freeze } from '../engagement/freeze';
import { copyPolicy, counterRandom, fixedClock, TEST_KEY } from './fixtures';

const engagementRef = 'eng_aaaaaaaaaaaa';
const adminId = 'prn_0000000000000001';
const day = 86_400_000;
const staffAssertion = { synthetic: true, kind: 'internal', identifier: 'admin@example.test' } as const;
const denied = { ok: false, code: 'not_found_or_forbidden' };
const unavailable = { ok: false, code: 'audit_unavailable' };
const firstSentinel = 'FIRST_SYNTHETIC_CONTRIBUTION';
const secondSentinel = 'SECOND_SYNTHETIC_CONTRIBUTION';

function ok<T>(result: Result<T>): T {
  if (result.ok === false) throw new Error('expected success, got ' + result.code);
  return result.value;
}

function setup(maxEvents?: number) {
  const supplied = copyPolicy();
  if (maxEvents !== undefined) {
    supplied.audit.maxEvents = maxEvents;
    supplied.reserves = { global: 0, destination: 0, markers: 0 };
  }
  const policy = validatePolicy(supplied);
  const clock = fixedClock(Date.parse('2024-02-01T12:00:00.000Z'));
  const random = counterRandom();
  const hasher = hmacHasher(TEST_KEY);
  const store = new InMemoryCollaborationStore(createAuditLog(policy, random));
  const identity = new SyntheticIdentityProvider(hasher, random, () => store.readIdentitySnapshot());
  const authority = { deploymentAdmins: [adminId] };
  const core = assembleCollaborationCore({ ...authority, clock, random, hasher, identity }, supplied, store);
  const ctx: CollaborationContext = { clock, random, hasher, identity, policy, authority, store };
  const record = ok(core.registerEngagement(staffAssertion, {
    engagementRef, plannedClose: '2024-02-29', retentionClass: 'ordinary', requiredResidency: 'synthetic-region',
  }));
  const admin = ok(identity.verify(staffAssertion)).principal;
  const { baseline } = freeze(emptyEngagement(), { newId: prefix => prefix + '_' + hex(2111), now: () => T0 });
  const publication = (alias: string) => ok(core.publishProjection(admin, engagementRef,
    projectBaseline({ ...baseline, externalRef: alias }, 'external_review')));
  const left = publication('x-aaaaaaaaaaaa');
  const right = publication('x-bbbbbbbbbbbb');
  const ordinary = publication('x-cccccccccccc');
  function login(name: string, role: 'customer_reviewer' | 'internal_admin' = 'customer_reviewer') {
    const assertion = { synthetic: true, kind: role === 'internal_admin' ? 'internal' : 'customer', identifier: name + '@example.test' };
    const invitation = ok(core.issueInvitation(admin, { engagementRef, role, identifier: assertion.identifier }));
    const grant = ok(core.redeemInvitation(invitation.token, assertion));
    const actor = ok(identity.verify(assertion)).principal;
    return { actor, grant };
  }
  const first = login('first');
  const second = login('second');
  ok(core.addPublicationToGrant(admin, first.grant.grantId, left.publicationId));
  ok(core.addPublicationToGrant(admin, first.grant.grantId, ordinary.publicationId));
  ok(core.addPublicationToGrant(admin, second.grant.grantId, right.publicationId));
  const request = ok(core.openRequest(admin, {
    engagementRef, recipientGrantIds: [first.grant.grantId, second.grant.grantId], prompt: 'Report one synthetic result',
    closesAt: clock.now() + day,
  }));
  const contribution1 = ok(core.submitContribution(first.actor, request.requestId, firstSentinel));
  const contribution2 = ok(core.submitContribution(second.actor, request.requestId, secondSentinel));
  const command = (n: number) => 'cmd_' + hex(n).padStart(16, '0');
  const firstDecision = ok(core.recordCollabAcceptance(first.actor, {
    publicationId: left.publicationId, audienceDigest: left.audienceDigest, disposition: 'accepted_with_conditions',
    conditions: ['Check rehearsal condition'], statementVersion: 1,
    commandId: command(1), expectedLatestDecisionId: null, expectedDecisionVersion: 0,
  }));
  const secondDecision = ok(core.recordCollabAcceptance(second.actor, {
    publicationId: right.publicationId, audienceDigest: right.audienceDigest, disposition: 'rejected',
    conditions: [], statementVersion: 1, commandId: command(2), expectedLatestDecisionId: null, expectedDecisionVersion: 0,
  }));
  ok(core.dispositionCollabCondition(admin, {
    publicationId: left.publicationId, participantId: first.actor.principalId, acceptanceId: firstDecision.acceptanceId,
    conditionId: firstDecision.conditions[0].conditionId, statement: 'Rehearsal condition reviewed',
    commandId: command(3), expectedLatestDecisionId: firstDecision.acceptanceId, expectedDecisionVersion: 1,
  }));
  const firstAlias = contribution1.participantAlias;
  const secondAlias = contribution2.participantAlias;
  return { core, ctx, store, record, clock, admin, first, second, firstAlias, secondAlias,
    firstDecision, secondDecision, left, right, ordinary, login, contribution1, contribution2 };
}

test('both export methods refuse before dependency reads when no policy is supplied', () => {
  const read = jest.fn(() => { throw new Error('unexpected dependency read'); });
  const core = createCollaborationCore(new Proxy({}, { get: read, ownKeys: read, getOwnPropertyDescriptor: read }));
  const actor: VerifiedPrincipal = { kind: 'internal', identifierDigest: 'a'.repeat(64), principalId: adminId, assurance: 'synthetic' };
  const refusal = { ok: false, code: 'policy_unavailable' };
  expect(core.exportOwn(actor, engagementRef)).toEqual(refusal);
  expect(core.exportParticipant(actor, engagementRef, 'act_0000000000000001')).toEqual(refusal);
  expect(read).not.toHaveBeenCalled();
});

test('own exports restrict content, projections and audit to the verified live participant', () => {
  const f = setup();
  const first = ok(f.core.exportOwn(f.first.actor, engagementRef));
  const second = ok(f.core.exportOwn(f.second.actor, engagementRef));
  expect(first).toMatchObject({ policy: 'synthetic_rehearsal_unapproved', rehearsalOnly: true });
  expect(first.payload.contributions.map(row => row.text)).toEqual([firstSentinel]);
  expect(second.payload.contributions.map(row => row.text)).toEqual([secondSentinel]);
  expect(first.payload.publications.map(row => row.publicationId)).toEqual([f.left.publicationId, f.ordinary.publicationId]);
  expect(second.payload.publications.map(row => row.publicationId)).toEqual([f.right.publicationId]);
  expect(first.payload.decisions.map(row => row.acceptanceId)).toEqual([f.firstDecision.acceptanceId]);
  expect(second.payload.decisions.map(row => row.acceptanceId)).toEqual([f.secondDecision.acceptanceId]);
  expect(first.payload.audit.every(event => Object.keys(event).sort().join(',') === 'action,at,outcome,targetAlias')).toBe(true);
  const serialized = serializeExport(first);
  expect(JSON.parse(serialized)).toEqual(first);
  for (const hidden of [secondSentinel, f.secondAlias, f.first.grant.grantId, f.first.actor.principalId, 'prevDigest', 'invitation_redeemed']) {
    expect(serialized).not.toContain(hidden);
  }
  expect(f.core.exportParticipant(f.admin, engagementRef, f.firstAlias)).toEqual(denied);
  expect(f.core.exportOwn(f.admin, engagementRef)).toEqual(denied);
  expect(f.core.exportOwn(f.first.actor, 'eng_999999999999')).toEqual(denied);
  ok(f.core.endGrant(f.admin, f.first.grant.grantId, 'revoked'));
  expect(f.core.exportOwn(f.first.actor, engagementRef)).toEqual(denied);
});

test('maintenance export uses historic entitlements, one allowlisted participant and the real audit actor', () => {
  const f = setup();
  ok(f.core.closeEngagement(f.admin, engagementRef));
  expect(f.core.exportOwn(f.first.actor, engagementRef)).toEqual(denied);
  expect(f.core.exportOwn(f.second.actor, engagementRef)).toEqual(denied);
  expect(f.core.exportParticipant(f.first.actor, engagementRef, f.firstAlias)).toEqual(denied);
  expect(f.core.exportParticipant(f.admin, engagementRef, 'act_aaaaaaaaaaaaaaaa')).toEqual(denied);
  expect(f.core.exportParticipant(f.admin, 'eng_999999999999', f.firstAlias)).toEqual(denied);
  const first = ok(f.core.exportParticipant(f.admin, engagementRef, f.firstAlias));
  const second = ok(f.core.exportParticipant(f.admin, engagementRef, f.secondAlias));
  expect(Object.keys(first.payload).sort()).toEqual(['audit', 'contributions', 'decisions', 'engagementRef', 'participantAlias', 'publications']);
  expect(first.payload.participantAlias).toBe(f.firstAlias);
  expect(first.payload.contributions).toEqual([{
    contributionId: f.contribution1.contributionId, requestId: f.contribution1.requestId, text: firstSentinel,
    submittedAt: f.contribution1.submittedAt, submittedRole: 'customer_reviewer', participantAlias: f.firstAlias, status: 'submitted',
  }]);
  expect(first.payload.decisions[0].conditions).toMatchObject([{ disposition: { statement: 'Rehearsal condition reviewed' } }]);
  expect(first.payload.publications.map(row => row.publicationId)).toEqual([f.left.publicationId, f.ordinary.publicationId]);
  expect(second.payload.contributions.map(row => row.text)).toEqual([secondSentinel]);
  expect(second.payload.publications.map(row => row.publicationId)).toEqual([f.right.publicationId]);
  expect(JSON.stringify(first)).not.toContain(secondSentinel);
  expect(JSON.stringify(first)).not.toContain(f.secondAlias);

  const audit = f.store.readSnapshot().audit;
  expect(audit.readSegment(f.record.registrationId).at(-1)).toMatchObject({
    action: 'export_participant', actorRef: audit.lookupAlias(f.record.registrationId, f.admin.principalId), targetRef: f.secondAlias,
  });
});

test('at ordinary content expiry maintenance exposes only retained decision evidence and its exact reviewed projection', () => {
  const f = setup();
  ok(f.core.closeEngagement(f.admin, engagementRef));
  f.clock.advance(90 * day - 1);
  expect(ok(f.core.exportParticipant(f.admin, engagementRef, f.firstAlias)).payload.contributions).toHaveLength(1);
  f.clock.advance(1);
  const after = ok(f.core.exportParticipant(f.admin, engagementRef, f.firstAlias)).payload;
  expect(after.contributions).toEqual([]);
  expect(after.publications.map(row => row.publicationId)).toEqual([f.left.publicationId]);
  expect(after.publications[0].model).toEqual(f.left.model);
  expect(after.decisions[0]).toMatchObject({ acceptanceId: f.firstDecision.acceptanceId, publicationId: f.left.publicationId });
  expect(ok(f.core.exportParticipant(f.admin, engagementRef, f.secondAlias)).payload.publications.map(row => row.publicationId))
    .toEqual([f.right.publicationId]);
  const expiry = f.store.readSnapshot().registrations.get(engagementRef)?.finalExpiry;
  if (expiry === null || expiry === undefined) throw new Error('expected closed engagement');
  f.clock.advance(expiry - f.clock.now());
  expect(f.core.exportParticipant(f.admin, engagementRef, f.firstAlias)).toEqual(denied);
});

test('a revoked or expired administrator cannot export another participant', () => {
  const f = setup();
  const revoked = f.login('revoked-admin', 'internal_admin');
  const expired: VerifiedPrincipal = {
    principalId: 'prn_aaaaaaaaaaaaaaaa', identifierDigest: 'a'.repeat(64), kind: 'internal', assurance: 'synthetic',
  };
  const ticking: Grant = {
    grantId: 'grt_aaaaaaaaaaaaaaaa', registrationId: f.record.registrationId, engagementRef,
    principalId: expired.principalId, role: 'internal_admin', publicationIds: [],
    mode: 'active', createdAt: f.clock.now(), endsAt: f.clock.now() + 1_000,
  };
  ok(transact(f.ctx, draft => {
    const { principalId, kind, identifierDigest } = expired;
    draft.identities.set(identifierDigest, { principalId, kind, identifierDigest });
    draft.grants.set(ticking.grantId, ticking);
    return { ok: true, value: undefined };
  }));
  ok(f.core.closeEngagement(f.admin, engagementRef));
  expect(f.core.exportParticipant(expired, engagementRef, f.firstAlias)).toMatchObject({ ok: true });
  ok(f.core.endGrant(f.admin, revoked.grant.grantId, 'revoked'));
  expect(f.core.exportParticipant(revoked.actor, engagementRef, f.firstAlias)).toEqual(denied);
  f.clock.advance(ticking.endsAt - f.clock.now());
  expect(f.core.exportParticipant(expired, engagementRef, f.firstAlias)).toEqual(denied);
  expect(f.core.exportParticipant(f.admin, engagementRef, f.firstAlias)).toMatchObject({ ok: true });
});

test('audit exhaustion prevents both own and maintenance data release', () => {
  for (const close of [false, true]) {
    const f = setup(45);
    if (close) ok(f.core.closeEngagement(f.admin, engagementRef));
    for (let i = 0; i < 46; i++) {
      const audited = f.core.readAudit(f.admin, engagementRef);
      if (audited.ok === false) {
        expect(audited).toEqual(unavailable);
        break;
      }
    }
    const before = f.store.readSnapshot().audit.readSegment(f.record.registrationId);
    const out = close ? f.core.exportParticipant(f.admin, engagementRef, f.firstAlias) : f.core.exportOwn(f.first.actor, engagementRef);
    expect(out).toEqual(unavailable);
    expect(f.store.readSnapshot().audit.readSegment(f.record.registrationId)).toEqual(before);
  }
});
