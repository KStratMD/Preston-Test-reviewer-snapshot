import { createCollaborationCore } from '../../../../src/blueprint/collaboration';
import { createAuditLog, verifyAuditChain } from '../../../../src/blueprint/collaboration/audit';
import type { Result, Role, VerifiedPrincipal } from '../../../../src/blueprint/collaboration/contracts';
import { refusingPorts } from '../../../../src/blueprint/collaboration/effects';
import { assembleCollaborationCore } from '../../../../src/blueprint/collaboration/facade';
import type { CollaborationPolicy } from '../../../../src/blueprint/collaboration/policy';
import { hmacHasher, SyntheticIdentityProvider } from '../../../../src/blueprint/collaboration/ports';
import { evaluateRetention } from '../../../../src/blueprint/collaboration/retention';
import { InMemoryCollaborationStore, stageIdentity } from '../../../../src/blueprint/collaboration/store';
import { projectBaseline } from '../../../../src/blueprint/engagement/packages/projection';
import { emptyEngagement, hex, T0 } from '../engagement/fixtures';
import { freeze } from '../engagement/freeze';
import { copyPolicy, counterRandom, fixedClock, TEST_KEY } from './fixtures';

const day = 86_400_000;
const ref = 'eng_aaaaaaaaaaaa';
const otherRef = 'eng_bbbbbbbbbbbb';
const adminId = 'prn_0000000000000001';
const adminAssertion = { synthetic: true, kind: 'internal', identifier: 'admin@example.test' } as const;
const denied = { ok: false, code: 'not_found_or_forbidden' };
const unavailable = { ok: false, code: 'audit_unavailable' };
const policyRefusal = { ok: false, code: 'policy_unavailable' };
const cutoffOffsets = [-1, 0, 1];
const deletion = 'real_deletion_and_key_destruction';
const recovery = 'maintenance_recovery_issuance';
const rehearsalFollowUp = ['staff_p2', 'exported_copies'];

function ok<T>(result: Result<T>): T {
  if (result.ok === false) throw new Error('expected fixture success, got ' + result.code);
  return result.value;
}

function setup(policy: CollaborationPolicy = copyPolicy()) {
  const sequence = counterRandom();
  let nextId: Buffer | undefined;
  const drawId = (reference: string) => { nextId = Buffer.from(reference.split('_')[1], 'hex'); };
  const random = { bytes(size: number): Buffer {
    if (size !== 8 || !nextId) return sequence.bytes(size);
    const chosen = nextId;
    nextId = undefined;
    return chosen;
  } };
  const clock = fixedClock(Date.parse('2024-01-19T12:00:00.000Z'));
  const hasher = hmacHasher(TEST_KEY);
  const store = new InMemoryCollaborationStore(createAuditLog(policy, random));
  const identity = new SyntheticIdentityProvider(hasher, random, () => store.readIdentitySnapshot());
  const deletePort = jest.fn(() => ({ ok: true, value: undefined } as const));
  const recoveryPort = jest.fn(() => ({ ok: true, value: undefined } as const));
  const core = assembleCollaborationCore({ clock, random, hasher, identity, deploymentAdmins: [adminId],
    effectPorts: { [deletion]: deletePort, [recovery]: recoveryPort } }, policy, store);
  const register = (engagementRef: string, plannedClose = '2024-02-29') => ok(core.registerEngagement(adminAssertion, {
    engagementRef, plannedClose, retentionClass: 'ordinary', requiredResidency: 'synthetic-region',
  }));
  const record = register(ref);
  const actor = ok(identity.verify(adminAssertion)).principal;
  function invite(name: string, role: Role, engagementRef = ref) {
    const kind = role.startsWith('internal_') ? 'internal' : 'customer';
    const assertion = { synthetic: true, kind, identifier: name + '@example.test' };
    const invited = ok(core.issueInvitation(actor, { engagementRef, role, identifier: assertion.identifier }));
    return { assertion, invited };
  }
  function enroll(name: string, role: Role = 'customer_reviewer', engagementRef = ref) {
    const { assertion, invited } = invite(name, role, engagementRef);
    const grant = ok(core.redeemInvitation(invited.token, assertion));
    return { assertion, grant, principal: ok(identity.verify(assertion)).principal };
  }
  const at = (time: number) => clock.advance(time - clock.now());
  return { at, clock, core, policy, record, actor, register, enroll, invite, store, identity, deletePort, recoveryPort, drawId };
}

type Fixture = ReturnType<typeof setup>;

function addContent(fixture: Fixture) {
  const { core, actor, enroll, clock, store, record } = fixture;
  const participant = enroll('reviewer');
  const other = enroll('other', 'customer_contributor');
  const { baseline } = freeze(emptyEngagement(), { newId: prefix => prefix + '_' + hex(734), now: () => T0 });
  const reviewed = ok(core.publishProjection(actor, ref, projectBaseline({ ...baseline, externalRef: 'x-aaaaaaaaaaaa' }, 'external_review')));
  const ordinary = ok(core.publishProjection(actor, ref, projectBaseline({ ...baseline, externalRef: 'x-bbbbbbbbbbbb' }, 'external_review')));
  ok(core.addPublicationToGrant(actor, participant.grant.grantId, reviewed.publicationId));
  ok(core.addPublicationToGrant(actor, participant.grant.grantId, ordinary.publicationId));
  const request = ok(core.openRequest(actor, {
    engagementRef: ref, prompt: 'Offer one synthetic answer',
    recipientGrantIds: [participant.grant.grantId, other.grant.grantId], closesAt: clock.now() + day,
  }));
  const contribution = ok(core.submitContribution(participant.principal, request.requestId, 'private rehearsal answer'));
  const decision = ok(core.recordCollabAcceptance(participant.principal, {
    publicationId: reviewed.publicationId, audienceDigest: reviewed.audienceDigest, disposition: 'accepted_with_conditions',
    conditions: ['Synthetic condition evidence'], statementVersion: 1, commandId: 'cmd_0000000000000001',
    expectedLatestDecisionId: null, expectedDecisionVersion: 0,
  }));
  ok(core.dispositionCollabCondition(actor, {
    publicationId: reviewed.publicationId, acceptanceId: decision.acceptanceId, participantId: participant.principal.principalId,
    conditionId: decision.conditions[0].conditionId, statement: 'Synthetic disposition evidence', commandId: 'cmd_0000000000000002',
    expectedLatestDecisionId: decision.acceptanceId, expectedDecisionVersion: 1,
  }));
  ok(core.withdrawCollabAcceptance(participant.principal, {
    publicationId: reviewed.publicationId, acceptanceId: decision.acceptanceId, commandId: 'cmd_0000000000000003',
    expectedLatestDecisionId: decision.acceptanceId, expectedDecisionVersion: 2,
  }));
  const alias = store.readSnapshot().audit.lookupAlias(record.registrationId, participant.principal.principalId);
  if (!alias) throw new Error('expected participant alias');
  return { participant, other, reviewed, ordinary, request, contribution, decision, alias };
}

function snapshotBytes(fixture: Fixture, ...extraSegments: string[]) {
  const { audit, ...indexes } = fixture.store.readSnapshot();
  const rows = Object.entries(indexes).map(([key, value]) => [key,
    value instanceof Map ? [...value.entries()] : value instanceof Set ? [...value] : value]);
  const segments = [fixture.record.registrationId, indexes.deploymentSegment, ...extraSegments];
  return JSON.stringify({ rows, chains: segments.map(segment => audit.readSegment(segment)) });
}

function seedDeploymentAlias(fixture: Fixture, principal: VerifiedPrincipal) {
  return ok(fixture.store.transact(draft => ({ ok: true, value: draft.audit.assignAlias(draft.deploymentSegment, principal.principalId) })));
}

test('retention and erasure refuse before decoding or reading dependencies without policy', () => {
  const read = jest.fn(() => { throw new Error('unexpected dependency access'); });
  const core = createCollaborationCore(new Proxy({}, { get: read, ownKeys: read, getOwnPropertyDescriptor: read }));
  const actor = new Proxy({ kind: 'internal', assurance: 'synthetic', principalId: adminId, identifierDigest: '0'.repeat(64) } as const,
    { get: read, ownKeys: read, getOwnPropertyDescriptor: read });
  expect(core.applyRetention(actor, 'invalid')).toEqual(policyRefusal);
  expect(core.eraseParticipant(actor, 'invalid')).toEqual(policyRefusal);
  expect(read).not.toHaveBeenCalled();
});

describe.each(['expired', 'revoked'] as const)('pending invitation %s', state => {
  test.each(cutoffOffsets)('purges at 30 days with offset %i ms while an engagement is open', offset => {
    const fixture = setup();
    const { core, actor, at, clock, store, policy, invite } = fixture;
    const { invited } = invite('pending', 'customer_reviewer');
    const row = store.readSnapshot().invitations.get(invited.invitation.invitationId);
    if (!row) throw new Error('expected pending invitation');
    const edge = state === 'revoked' ? clock.now() : row.expiresAt;
    if (state === 'revoked') ok(core.revokeInvitation(actor, invited.invitation.invitationId));
    at(edge + 30 * day + offset);
    expect(evaluateRetention(store.readSnapshot(), policy, clock.now())).toContainEqual({
      engagementRef: ref, expiredInvitations: offset < 0 ? 0 : 1, ordinaryContentDue: false, evidenceDue: false, legalHold: false,
    });
    expect(ok(core.applyRetention(actor, ref)).deleted).toBe(offset < 0 ? 0 : 1);
    const after = store.readSnapshot();
    expect(after.invitations.has(row.invitationId)).toBe(offset < 0);
    expect(after.invitationHashes.has(row.tokenDigest)).toBe(offset < 0);
    expect(ok(core.applyRetention(actor, ref)).deleted).toBe(0);
    at(edge + 30 * day - 2);
    expect(ok(core.applyRetention(actor, ref)).deleted).toBe(0);
  });
});

test.each(cutoffOffsets)('applies the 90-day ordinary cutoff at offset %i ms and keeps withdrawn-decision evidence', offset => {
  const fixture = setup();
  const { core, store, at, actor, record } = fixture;
  const { reviewed, ordinary, request, contribution, alias } = addContent(fixture);
  const close = Date.parse('2024-02-29T14:45:00.000Z');
  at(close);
  ok(core.closeEngagement(actor, ref));
  at(close + 90 * day + offset);
  const result = ok(core.applyRetention(actor, ref));
  expect(result.deleted > 0).toBe(offset >= 0);
  const snapshot = store.readSnapshot();
  expect(snapshot.publications.has(ordinary.publicationId)).toBe(offset < 0);
  expect(snapshot.contributionRequests.has(request.requestId)).toBe(offset < 0);
  expect(snapshot.contributions.has(contribution.contributionId)).toBe(offset < 0);
  expect(snapshot.publications.get(reviewed.publicationId)).toEqual(reviewed);
  expect(snapshot.audit.checkpoint(record.registrationId).count).toBeGreaterThan(0);
  const exported = ok(core.exportParticipant(actor, ref, alias)).payload;
  expect(exported.decisions[0]).toMatchObject({
    withdrawnAt: expect.any(Number), conditions: [{ text: 'Synthetic condition evidence', disposition: { statement: 'Synthetic disposition evidence' } }],
  });
  expect(exported.publications.some(row => row.publicationId === reviewed.publicationId)).toBe(true);
  expect(ok(core.applyRetention(actor, ref)).deleted).toBe(0);
  at(close + 90 * day - 2);
  expect(ok(core.applyRetention(actor, ref)).deleted).toBe(0);
});

describe.each([
  ['one-month-early close', '2024-01-29T14:45:00.000Z', '2030-01-29T14:45:00.000Z'],
  ['planned leap-day close', '2024-02-29T14:45:00.000Z', '2030-03-01T14:45:00.000Z'],
] as const)('%s', (_label, closeText, expiryText) => {
  test.each(cutoffOffsets)('retires evidence at its sixth calendar anniversary with offset %i ms', offset => {
    const fixture = setup();
    const { at, core, actor, record, store } = fixture;
    const { reviewed } = addContent(fixture);
    const close = Date.parse(closeText);
    const expiry = Date.parse(expiryText);
    const original = store.readSnapshot().registrationGrants.get(record.registrationId);
    at(close);
    ok(core.closeEngagement(actor, ref));
    expect(store.readSnapshot().grants.get(original ?? '')).toMatchObject({ mode: 'maintenance', principalId: actor.principalId });
    expect(store.readSnapshot().registrations.get(ref)?.finalExpiry).toBe(expiry);
    at(close + 90 * day);
    ok(core.applyRetention(actor, ref));
    const before = store.readSnapshot();
    const terminalHead = before.audit.checkpoint(record.registrationId);
    at(expiry + offset);
    expect(ok(core.applyRetention(actor, ref)).deleted > 0).toBe(offset >= 0);
    const after = store.readSnapshot();
    expect(after.publications.has(reviewed.publicationId)).toBe(offset < 0);
    expect(after.decisionStreams.size).toBe(offset < 0 ? 1 : 0);
    expect(after.registrations.has(ref)).toBe(offset < 0);
    expect(after.audit.checkpoint(record.registrationId).count).toBe(offset < 0 ? terminalHead.count : 0);
    if (offset >= 0) {
      expect(after.grants.has(original ?? '')).toBe(false);
      expect(after.retentionCheckpoints.get(record.registrationId)).toEqual(expect.objectContaining({
        count: terminalHead.count, headDigest: terminalHead.headDigest, retiredAt: expiry + offset,
      }));
      expect(after.retiredRegistrations.get(ref)).toEqual(expect.objectContaining({
        registrationId: record.registrationId, generation: record.generation, retiredAt: expiry + offset,
      }));
      expect(after.audit.readSegment(after.deploymentSegment)).toEqual(expect.arrayContaining([
        expect.objectContaining({ action: 'retention_checkpoint', count: terminalHead.count, sourceHeadDigest: terminalHead.headDigest }),
        expect.objectContaining({ action: 'engagement_retired' }),
      ]));
      expect(core.exportEngagement(actor, ref)).toEqual(denied);
      expect(core.readAudit(actor, ref)).toEqual(denied);
      const retired = store.readSnapshot();
      expect(retired.audit.readSegment(retired.deploymentSegment).slice(-2)).toEqual([
        expect.objectContaining({ actorRef: 'anonymous_retired', action: 'export_engagement' }),
        expect.objectContaining({ actorRef: 'anonymous_retired', action: 'read_audit' }),
      ]);
      expect(retired.audit.lookupAlias(record.registrationId, actor.principalId)).toBeUndefined();
      expect(retired.audit.readSegment(record.registrationId)).toEqual([]);
    }
    for (const time of [expiry + offset, expiry - 2]) {
      at(time);
      const repeated = core.applyRetention(actor, ref);
      expect(repeated.ok === true ? repeated.value.deleted : 0).toBe(0);
    }
  });
});

test('future, forged and differently configured previews cannot select or authorize deletion', () => {
  const fixture = setup();
  const { at, core, store, actor, policy } = fixture;
  const { ordinary } = addContent(fixture);
  const close = Date.parse('2024-02-29T14:45:00.000Z');
  at(Date.parse('2024-02-28T14:45:00.000Z'));
  expect(ok(core.applyRetention(actor, ref)).deleted).toBe(0);
  at(close);
  ok(core.closeEngagement(actor, ref));
  const previewPolicy = structuredClone(policy);
  previewPolicy.retention.contentDays = 2;
  previewPolicy.retention.evidenceYears = 1;
  at(close + 3 * day);
  expect(evaluateRetention(store.readSnapshot(), previewPolicy, close + 3650 * day)).toContainEqual(expect.objectContaining({
    engagementRef: ref, ordinaryContentDue: true, evidenceDue: true,
  }));
  policy.retention.contentDays = 2;
  expect(core.applyRetention(actor, 'eng_ffffffffffff')).toEqual(denied);
  expect(ok(core.applyRetention(actor, ref)).deleted).toBe(0);
  expect(store.readSnapshot().publications.has(ordinary.publicationId)).toBe(true);
});

test('hold added after preview preserves all chains and indexes, then the original maintenance actor may clear it', () => {
  const fixture = setup();
  const { core, actor, at, store, policy } = fixture;
  const { participant } = addContent(fixture);
  const subject = participant.principal.principalId;
  const when = Date.parse('2024-02-29T14:45:00.000Z');
  at(when);
  ok(core.closeEngagement(actor, ref));
  at(when + 90 * day);
  expect(evaluateRetention(store.readSnapshot(), policy, when + 90 * day)[0].ordinaryContentDue).toBe(true);
  seedDeploymentAlias(fixture, participant.principal);
  ok(core.setLegalHold(actor, ref, true));
  const before = snapshotBytes(fixture);
  const aliases = store.readSnapshot().audit;
  expect(core.applyRetention(actor, ref)).toEqual({ ok: false, code: 'legal_hold' });
  expect(core.eraseParticipant(actor, subject)).toEqual({ ok: false, code: 'legal_hold' });
  expect(snapshotBytes(fixture)).toBe(before);
  const after = store.readSnapshot();
  expect(after.audit.lookupAlias(after.deploymentSegment, subject)).toBe(aliases.lookupAlias(after.deploymentSegment, subject));
  expect(after.audit.lookupAlias(fixture.record.registrationId, subject)).toBe(aliases.lookupAlias(fixture.record.registrationId, subject));
  ok(core.setLegalHold(actor, ref, false));
  expect(ok(core.applyRetention(actor, ref)).deleted).toBeGreaterThan(0);
  expect(ok(core.eraseParticipant(actor, subject)).identityEntries).toBe(1);
});

test('revoked and expired maintenance grants cannot use a preview to retire an engagement', () => {
  const fixture = setup();
  const { at, core, actor, enroll, store, record } = fixture;
  const replacement = enroll('other-admin', 'internal_admin');
  const original = store.readSnapshot().registrationGrants.get(record.registrationId);
  const originalGrant = original && store.readSnapshot().grants.get(original);
  if (!originalGrant) throw new Error('expected original maintenance grant');
  const close = Date.parse('2024-01-29T14:45:00.000Z');
  at(close);
  ok(core.closeEngagement(actor, ref));
  ok(core.endGrant(replacement.principal, originalGrant.grantId, 'revoked'));
  at(Date.parse('2030-01-29T14:45:00.000Z'));
  const before = snapshotBytes(fixture);
  expect(core.applyRetention(actor, ref)).toEqual(denied);
  at(replacement.grant.endsAt);
  expect(core.applyRetention(replacement.principal, ref)).toEqual(denied);
  expect(snapshotBytes(fixture)).toBe(before);
});

test.each([false, true])('erasure cannot remove the last live administrator when closed=%s', closed => {
  const fixture = setup();
  const { core, actor, enroll, store, record } = fixture;
  const remaining = enroll('last-admin', 'internal_admin').principal;
  const original = store.readSnapshot().registrationGrants.get(record.registrationId);
  if (!original) throw new Error('expected original registration grant');
  if (closed) ok(core.closeEngagement(actor, ref));
  ok(core.endGrant(remaining, original, 'revoked'));
  const before = snapshotBytes(fixture);
  expect(core.eraseParticipant(remaining, remaining.principalId)).toEqual({ ok: false, code: 'grant_does_not_cover_evidence' });
  expect(snapshotBytes(fixture)).toBe(before);
});

test('erasing an issuer anonymizes their attribution without revoking invitations addressed to another identity', () => {
  const { core, actor, enroll, store, identity } = setup();
  const issuer = enroll('issuer', 'internal_author').principal;
  const addressed = { synthetic: true, kind: 'customer', identifier: 'recipient@example.test' } as const;
  const pending = ok(core.issueInvitation(issuer, { engagementRef: ref, role: 'customer_reviewer', identifier: addressed.identifier }));
  expect(ok(core.eraseParticipant(actor, issuer.principalId)).invitations).toBe(0);
  expect(store.readSnapshot().invitations.get(pending.invitation.invitationId)?.issuedBy).toBeNull();
  const redeemed = ok(core.redeemInvitation(pending.token, addressed));
  expect(redeemed.principalId).toBe(ok(identity.verify(addressed)).principal.principalId);
});

test('a repeated random draw cannot reconnect a recreated principal to erased evidence', () => {
  const fixture = setup();
  const { core, actor, drawId, invite, identity, store } = fixture;
  const { participant } = addContent(fixture);
  ok(core.eraseParticipant(actor, participant.principal.principalId));
  const { invited, assertion } = invite('reviewer', 'customer_reviewer');
  drawId(participant.principal.principalId);
  expect(core.redeemInvitation(invited.token, assertion)).toEqual({ ok: false, code: 'invitation_unusable' });
  expect(store.readSnapshot().identities.has(participant.principal.identifierDigest)).toBe(false);
  ok(core.redeemInvitation(invited.token, assertion));
  expect(ok(identity.verify(assertion)).principal.principalId).not.toBe(participant.principal.principalId);
});

test('an erased audit alias cannot be allocated again in a retained chain', () => {
  const fixture = setup();
  const { core, actor, drawId, store, record } = fixture;
  const { participant, alias } = addContent(fixture);
  ok(core.eraseParticipant(actor, participant.principal.principalId));
  drawId(alias);
  const reusedActor = store.transact(draft => ({ ok: true, value: draft.audit.assignAlias(record.registrationId, 'prn_ffffffffffffffff') }));
  expect(reusedActor).toEqual(unavailable);
});

test('a recreated reviewer cannot acquire the alias of their pseudonymized decision stream', () => {
  const fixture = setup();
  const { core, actor, drawId, store, enroll } = fixture;
  const { participant, reviewed } = addContent(fixture);
  const stream = [...store.readSnapshot().decisionStreams.values()][0];
  if (!stream) throw new Error('expected decision stream fixture');
  ok(core.eraseParticipant(actor, participant.principal.principalId));
  const again = enroll('reviewer');
  ok(core.addPublicationToGrant(actor, again.grant.grantId, reviewed.publicationId));
  const input = { publicationId: reviewed.publicationId, audienceDigest: reviewed.audienceDigest, disposition: 'accepted' as const,
    conditions: [], statementVersion: 1, commandId: 'cmd_0000000000000004', expectedLatestDecisionId: null, expectedDecisionVersion: 0 };
  drawId(stream.participantAlias);
  expect(core.recordCollabAcceptance(again.principal, input)).toEqual(unavailable);
  expect(store.readSnapshot().retainedDecisionEvidence.size).toBe(1);
  expect(core.recordCollabAcceptance(again.principal, input).ok).toBe(true);
});

test('erasure removes private associations, retains pseudonymous decision evidence and lists staff follow-up', () => {
  const fixture = setup();
  const { core, actor, store, record, identity, invite, enroll } = fixture;
  const { participant, other, contribution, request } = addContent(fixture);
  const { principal, grant, assertion } = participant;
  const subject = principal.principalId;
  const pending = invite('reviewer', 'customer_reviewer').invited;
  const oldDeploymentAlias = seedDeploymentAlias(fixture, principal);
  const before = store.readSnapshot();
  const history = before.audit.readSegment(record.registrationId);
  const deploymentHistory = before.audit.readSegment(before.deploymentSegment);
  const erased = ok(core.eraseParticipant(actor, subject));
  expect(erased).toMatchObject({ identityEntries: 1, invitations: 1, grants: 1, requestRecipients: 1,
    contributions: 1, pseudonymisedDecisionStreams: 1, engagementAliases: 1, deploymentAliases: 1, manualFollowUp: rehearsalFollowUp });
  const after = store.readSnapshot();
  expect(after.identities.has(principal.identifierDigest)).toBe(false);
  expect(after.invitations.has(pending.invitation.invitationId)).toBe(false);
  expect(after.invitationHashes.size).toBe(0);
  expect(after.grants.has(grant.grantId)).toBe(false);
  expect(after.contributions.has(contribution.contributionId)).toBe(false);
  expect(after.contributionScans.has(contribution.contributionId)).toBe(false);
  expect(after.contributionRequests.get(request.requestId)?.recipientGrantIds).toEqual([other.grant.grantId]);
  expect([...after.decisionStreams.values()].some(stream => stream.participantId === subject)).toBe(false);
  expect([...after.decisionCommands.values()].some(streamKey => streamKey.includes(subject))).toBe(false);
  const evidence = [...after.retainedDecisionEvidence.values()];
  expect(evidence).toEqual([expect.objectContaining({
    registrationId: record.registrationId, decisions: [expect.objectContaining({
      conditions: [expect.objectContaining({ text: 'Synthetic condition evidence' })],
    })], events: expect.arrayContaining([expect.objectContaining({ statement: 'Synthetic disposition evidence' })]),
  })]);
  expect(JSON.stringify(evidence)).not.toContain(subject);
  expect(JSON.stringify(evidence)).not.toContain(grant.grantId);
  expect(after.audit.lookupAlias(record.registrationId, subject)).toBeUndefined();
  expect(after.audit.lookupAlias(before.deploymentSegment, subject)).toBeUndefined();
  expect(after.audit.readSegment(record.registrationId).slice(0, history.length)).toEqual(history);
  expect(after.audit.readSegment(before.deploymentSegment).slice(0, deploymentHistory.length)).toEqual(deploymentHistory);
  expect(verifyAuditChain(after.audit.readSegment(record.registrationId)).consistent).toBe(true);
  const preview = ok(identity.verify(assertion));
  expect(preview.proposedIndex).not.toBeNull();
  expect(preview.principal.principalId).not.toBe(subject);
  const recreated = enroll('reviewer');
  expect(recreated.principal.principalId).not.toBe(subject);
  expect(seedDeploymentAlias(fixture, recreated.principal)).not.toBe(oldDeploymentAlias);
  expect(JSON.stringify(erased)).not.toContain(subject);
  expect(JSON.stringify(erased)).not.toContain(principal.identifierDigest);
});

test('all still-linked registrations require current administrator authority before exposing a hold or deleting', () => {
  const fixture = setup();
  const { core, actor, enroll, register, store } = fixture;
  const second = register(otherRef, '2024-03-30');
  const subject = enroll('two-scopes').principal.principalId;
  enroll('two-scopes', 'customer_reviewer', otherRef);
  const limited = enroll('limited-admin', 'internal_admin').principal;
  ok(core.setLegalHold(actor, otherRef, true));
  const before = snapshotBytes(fixture, second.registrationId);
  expect(core.eraseParticipant(limited, subject)).toEqual(denied);
  expect(core.eraseParticipant(actor, subject)).toEqual({ ok: false, code: 'legal_hold' });
  expect(snapshotBytes(fixture, second.registrationId)).toBe(before);
  expect(store.readIdentitySnapshot().size).toBeGreaterThan(1);
});

test('a retired registration requires no recovered grant when a second still-linked registration is open', () => {
  const fixture = setup();
  const { core, at, actor, enroll, register, store } = fixture;
  register(otherRef, '2024-03-30');
  const subject = enroll('retired-and-open').principal;
  const secondGrant = enroll('retired-and-open', 'customer_reviewer', otherRef).grant;
  const remainingAdmin = enroll('remaining-admin', 'internal_admin', otherRef).principal;
  at(Date.parse('2024-01-29T14:45:00.000Z'));
  ok(core.closeEngagement(actor, ref));
  at(Date.parse('2030-01-29T14:45:00.000Z'));
  ok(core.applyRetention(actor, ref));
  expect(store.readSnapshot().audit.lookupAlias(fixture.record.registrationId, subject.principalId)).toBeUndefined();
  expect([...store.readSnapshot().grants.values()].some(grant => grant.registrationId === fixture.record.registrationId)).toBe(false);
  expect(ok(core.eraseParticipant(remainingAdmin, subject.principalId))).toMatchObject({ identityEntries: 1, grants: 1 });
  expect(store.readSnapshot().grants.has(secondGrant.grantId)).toBe(false);
});

test('terminal retirement lets a sole-engagement participant rejoin as a new principal', () => {
  const fixture = setup();
  const { core, at, actor, enroll, register, store } = fixture;
  const old = enroll('retired-only').principal;
  const deploymentAlias = seedDeploymentAlias(fixture, old);
  const originalDeployment = store.readSnapshot().deploymentSegment;
  at(Date.parse('2024-01-29T14:45:00.000Z'));
  ok(core.closeEngagement(actor, ref));
  at(Date.parse('2030-01-29T14:45:00.000Z'));
  expect(store.readSnapshot().audit.lookupAlias(originalDeployment, old.principalId)).toBe(deploymentAlias);
  ok(core.applyRetention(actor, ref));
  const retired = store.readSnapshot();
  register(otherRef, '2030-03-30');
  const fresh = enroll('retired-only', 'customer_reviewer', otherRef);
  expect(fresh.grant.principalId).not.toBe(old.principalId);
  expect(retired.identities.has(old.identifierDigest)).toBe(false);
  expect(retired.audit.lookupAlias(originalDeployment, old.principalId)).toBeUndefined();
  expect(retired.identities.get(actor.identifierDigest)?.principalId).toBe(actor.principalId);
});

test('retirement preserves a principal linked through an invitation for a different registration', () => {
  const fixture = setup();
  const { core, at, actor, enroll, invite, register, store } = fixture;
  const shared = enroll('later-invite').principal;
  at(Date.parse('2024-01-29T14:45:00.000Z'));
  ok(core.closeEngagement(actor, ref));
  at(Date.parse('2030-01-29T14:45:00.000Z'));
  register(otherRef, '2030-03-30');
  const { invited, assertion } = invite('later-invite', 'customer_reviewer', otherRef);
  ok(core.applyRetention(actor, ref));
  expect(store.readSnapshot().identities.get(shared.identifierDigest)?.principalId).toBe(shared.principalId);
  expect(ok(core.redeemInvitation(invited.token, assertion)).principalId).toBe(shared.principalId);
});

test('retirement preserves the collision guard when randomness repeats a removed principal ID', () => {
  const fixture = setup();
  const { core, at, actor, enroll, invite, register, drawId, store } = fixture;
  const old = enroll('repeat-retired-id').principal;
  at(Date.parse('2024-01-29T14:45:00.000Z'));
  ok(core.closeEngagement(actor, ref));
  at(Date.parse('2030-01-29T14:45:00.000Z'));
  ok(core.applyRetention(actor, ref));
  register(otherRef, '2030-03-30');
  const { invited, assertion } = invite('repeat-retired-id', 'customer_reviewer', otherRef);
  drawId(old.principalId);
  expect(core.redeemInvitation(invited.token, assertion)).toEqual({ ok: false, code: 'invitation_unusable' });
  expect(store.readIdentitySnapshot().has(old.identifierDigest)).toBe(false);
  expect(ok(core.redeemInvitation(invited.token, assertion)).principalId).not.toBe(old.principalId);
});

test('retiring one engagement preserves an interleaved held engagement and its audit bytes', () => {
  const fixture = setup();
  const { core, at, actor, register, enroll, store } = fixture;
  const kept = register(otherRef, '2024-03-30');
  const keptGrant = enroll('kept', 'customer_reviewer', otherRef).grant;
  at(Date.parse('2024-01-29T14:45:00.000Z'));
  ok(core.closeEngagement(actor, ref));
  ok(core.closeEngagement(actor, otherRef));
  ok(core.setLegalHold(actor, otherRef, true));
  const before = store.readSnapshot();
  at(Date.parse('2030-01-29T14:45:00.000Z'));
  expect(ok(core.applyRetention(actor, ref)).deleted).toBeGreaterThan(0);
  expect(core.applyRetention(actor, otherRef)).toEqual({ ok: false, code: 'legal_hold' });
  const after = store.readSnapshot();
  expect(after.registrations.get(otherRef)).toEqual(before.registrations.get(otherRef));
  expect(after.grants.get(keptGrant.grantId)).toEqual(before.grants.get(keptGrant.grantId));
  expect(after.audit.readSegment(kept.registrationId)).toEqual(before.audit.readSegment(kept.registrationId));
});

test('without a linked registration only a committed configured deployment administrator may erase', () => {
  const fixture = setup();
  const { core, store, identity, actor, enroll } = fixture;
  const subject = ok(store.transact(draft => stageIdentity(draft, ok(identity.verify({
    synthetic: true, kind: 'customer', identifier: 'unattached@example.test',
  })))));
  const limited = enroll('only-engagement-admin', 'internal_admin').principal;
  expect(core.eraseParticipant(subject, subject.principalId)).toEqual(denied);
  expect(core.eraseParticipant(limited, subject.principalId)).toEqual(denied);
  expect(core.eraseParticipant({ ...actor, identifierDigest: 'a'.repeat(64) }, subject.principalId)).toEqual(denied);
  expect(ok(core.eraseParticipant(actor, subject.principalId))).toMatchObject({ identityEntries: 1, grants: 0 });
});

test('a failed checkpoint append leaves the expired segment and every association intact', () => {
  const policy = copyPolicy();
  policy.audit.maxEvents = 40;
  policy.reserves = { global: 0, destination: 0, markers: 0 };
  const fixture = setup(policy);
  const { core, at, actor, store, clock, record } = fixture;
  addContent(fixture);
  at(Date.parse('2024-01-29T14:45:00.000Z'));
  ok(core.closeEngagement(actor, ref));
  at(Date.parse('2030-01-29T14:45:00.000Z'));
  const age = clock.now();
  ok(store.transact(draft => {
    for (let count = 0; count < policy.audit.maxEvents; count++) {
      const row = draft.audit.append(record.registrationId, {
        action: 'read_audit', actorRef: 'anonymous_unverified', outcome: 'allowed', targetType: 'engagement', targetRef: ref, engagementRef: ref,
      }, age);
      if (row.ok === false) break;
    }
    return { ok: true, value: undefined };
  }));
  const before = snapshotBytes(fixture);
  expect(core.applyRetention(actor, ref)).toEqual(unavailable);
  expect(snapshotBytes(fixture)).toBe(before);
});

test('synthetic expiry and erasure exercise neither explicitly refused real effect', () => {
  const fixture = setup();
  const { core, actor, record, clock, at, enroll, invite, deletePort, recoveryPort } = fixture;
  const subject = enroll('erasable').principal;
  invite('expired', 'customer_reviewer');
  const deleteInput = { kind: deletion, registrationRef: record.registrationId } as const;
  const recoverInput = { kind: recovery, registrationRef: record.registrationId, principalRef: subject.principalId } as const;
  expect(core.invokeEffect(deletion, deleteInput)).toEqual({ ok: false, code: 'effect_unavailable_deletion' });
  expect(core.invokeEffect(recovery, recoverInput)).toEqual({ ok: false, code: 'effect_unavailable_recovery' });
  expect(refusingPorts[deletion](deleteInput)).toEqual({ ok: false, code: 'effect_unavailable_deletion' });
  expect(refusingPorts[recovery](recoverInput)).toEqual({ ok: false, code: 'effect_unavailable_recovery' });
  at(clock.now() + 33 * day);
  expect(ok(core.applyRetention(actor, ref)).deleted).toBe(1);
  expect(ok(core.eraseParticipant(actor, subject.principalId)).identityEntries).toBe(1);
  expect(deletePort).not.toHaveBeenCalled();
  expect(recoveryPort).not.toHaveBeenCalled();
});
