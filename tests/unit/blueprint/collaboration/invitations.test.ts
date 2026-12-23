import { createCollaborationCore } from '../../../../src/blueprint/collaboration';
import { createAuditLog } from '../../../../src/blueprint/collaboration/audit';
import type { Grant, Result, VerifiedPrincipal } from '../../../../src/blueprint/collaboration/contracts';
import { assembleCollaborationCore } from '../../../../src/blueprint/collaboration/facade';
import { commitInvitationRedemption, type InvitationInput } from '../../../../src/blueprint/collaboration/invitations';
import { validatePolicy } from '../../../../src/blueprint/collaboration/policy';
import { hmacHasher, SyntheticIdentityProvider } from '../../../../src/blueprint/collaboration/ports';
import { InMemoryCollaborationStore, transact, type CollaborationContext } from '../../../../src/blueprint/collaboration/store';
import { projectBaseline } from '../../../../src/blueprint/engagement/packages/projection';
import { emptyEngagement, hex, T0 } from '../engagement/fixtures';
import { freeze } from '../engagement/freeze';
import { copyPolicy, counterRandom, fixedClock, TEST_KEY } from './fixtures';

const engagementRef = 'eng_aaaaaaaaaaaa';
const otherRef = 'eng_bbbbbbbbbbbb';
const adminId = 'prn_0000000000000001';
const identifier = 'customer@example.test';
const adminAssertion = { synthetic: true, kind: 'internal', identifier: 'admin@example.test' } as const;
const customerAssertion = { synthetic: true, kind: 'customer', identifier } as const;
const registration = { engagementRef, plannedClose: '2024-02-29', retentionClass: 'ordinary', requiredResidency: 'synthetic-region' };
const invitation = { engagementRef, role: 'customer_reviewer', identifier } as const;
const denied = { ok: false, code: 'not_found_or_forbidden' };
const unusable = { ok: false, code: 'invitation_unusable' };
const bounds = { ok: false, code: 'bounds_exceeded' };

function ok<T>(result: Result<T>): T {
  if (result.ok === false) throw new Error('expected success, got ' + result.code);
  return result.value;
}

function setup(supplied = copyPolicy()) {
  const policy = validatePolicy(supplied);
  const random = counterRandom();
  const clock = fixedClock(Date.parse('2024-02-01T12:00:00.000Z'));
  const hasher = hmacHasher(TEST_KEY);
  const store = new InMemoryCollaborationStore(createAuditLog(policy, random));
  const identity = new SyntheticIdentityProvider(hasher, random, () => store.readIdentitySnapshot());
  const authority = { deploymentAdmins: [adminId] };
  const delivery = jest.fn(() => ({ ok: true, value: undefined } as const));
  const realIdentity = jest.fn(() => ({ ok: true, value: undefined } as const));
  const core = assembleCollaborationCore({
    ...authority, clock, random, hasher, identity,
    effectPorts: { real_invitation_delivery: delivery, real_identity_binding: realIdentity },
  }, supplied, store);
  const ctx: CollaborationContext = { policy, store, clock, random, hasher, identity, authority };
  const record = ok(core.registerEngagement(adminAssertion, registration));
  const admin = ok(identity.verify(adminAssertion)).principal;
  const issue = (input: Partial<InvitationInput> = {}) => core.issueInvitation(admin, { ...invitation, ...input });
  return { core, ctx, store, clock, hasher, identity, record, admin, delivery, realIdentity, issue };
}

function retained(store: InMemoryCollaborationStore) {
  const state = store.readSnapshot();
  return JSON.stringify({
    invitations: [...state.invitations], tokenLookup: [...state.invitationHashes], identities: [...state.identities],
    grants: [...state.grants], audit: [state.deploymentSegment, ...Array.from(state.registrations.values(), row => row.registrationId)]
      .flatMap(id => state.audit.readSegment(id)),
  });
}

function publication() {
  const { baseline } = freeze(emptyEngagement(), { newId: prefix => prefix + '_' + hex(2111), now: () => T0 });
  return projectBaseline({ ...baseline, externalRef: 'x-aaaaaaaaaaaa' }, 'external_review');
}

test('every guarded invitation and grant method refuses before reading dependencies without policy', () => {
  const read = jest.fn(() => { throw new Error('dependency read'); });
  const core = createCollaborationCore(new Proxy({}, { get: read, ownKeys: read, getOwnPropertyDescriptor: read }));
  const actor: VerifiedPrincipal = { principalId: adminId, kind: 'internal', identifierDigest: 'a'.repeat(64), assurance: 'synthetic' };
  for (const result of [
    core.issueInvitation(actor, invitation), core.revokeInvitation(actor, 'invalid'),
    core.redeemInvitation('invalid', customerAssertion), core.addPublicationToGrant(actor, 'invalid', 'invalid'),
    core.endGrant(actor, 'invalid', 'revoked'),
  ]) expect(result).toEqual({ ok: false, code: 'policy_unavailable' });
  expect(read).not.toHaveBeenCalled();
});

test('issues a one-time 32-byte token and never retains cleartext or calls real effects', () => {
  const { core, store, clock, hasher, issue, delivery, realIdentity } = setup();
  const issued = ok(issue());
  expect(issued.token).toMatch(/^bpinv_[A-Za-z0-9_-]{43}$/);
  expect(Buffer.from(issued.token.slice(6), 'base64url')).toHaveLength(32);
  expect(issued.invitation.expiresAt - clock.now()).toBe(259_200_000);
  expect(store.readSnapshot().invitationHashes.get(hasher.digest(issued.token))).toBe(issued.invitation.invitationId);
  expect(retained(store)).not.toContain(issued.token);
  expect(retained(store)).not.toContain('bpinv_');
  expect(retained(store)).not.toContain(identifier);

  const grant = ok(core.redeemInvitation(issued.token, { ...customerAssertion, identifier: '  CUSTOMER@example.TEST  ' }));
  expect(grant.publicationIds).toEqual([]);
  const snapshot = store.readSnapshot();
  expect(snapshot.invitations.size).toBe(0);
  expect(snapshot.invitationHashes.size).toBe(0);
  expect(snapshot.identities.size).toBe(2);
  expect(retained(store)).not.toContain(issued.invitation.tokenDigest);
  expect(core.redeemInvitation(issued.token, customerAssertion)).toEqual(unusable);
  expect(delivery).not.toHaveBeenCalled();
  expect(realIdentity).not.toHaveBeenCalled();
});

test.each([
  { defaultTtlMs: 259_200_000, maxTtlMs: 604_800_000, maxOutstanding: 50 },
  { defaultTtlMs: 200, maxTtlMs: 1_000, maxOutstanding: 2 },
])('uses injected default, maximum TTL and outstanding cap %#', limits => {
  const supplied = copyPolicy();
  Object.assign(supplied.invitations, limits);
  const { issue, clock, store } = setup(supplied);
  expect(ok(issue()).invitation.expiresAt - clock.now()).toBe(limits.defaultTtlMs);
  expect(ok(issue({ ttlMs: limits.maxTtlMs })).invitation.expiresAt - clock.now()).toBe(limits.maxTtlMs);
  expect(issue({ ttlMs: limits.maxTtlMs + 1 })).toEqual(bounds);
  for (let index = 2; index < limits.maxOutstanding; index++) ok(issue());
  const before = retained(store);
  expect(issue()).toEqual(bounds);
  expect(retained(store)).toBe(before);
  expect(store.readSnapshot().invitationHashes.size).toBe(limits.maxOutstanding);
});

test('uses a half-open redemption deadline and excludes expired invitations from the outstanding cap', () => {
  const supplied = copyPolicy();
  supplied.invitations.maxOutstanding = 1;
  const { core, clock, issue } = setup(supplied);
  const beforeDeadline = ok(issue({ ttlMs: 2 }));
  clock.advance(1);
  expect(core.redeemInvitation(beforeDeadline.token, customerAssertion)).toMatchObject({ ok: true });
  const atDeadline = ok(issue({ ttlMs: 2 }));
  clock.advance(2);
  expect(core.redeemInvitation(atDeadline.token, customerAssertion)).toEqual(unusable);
  expect(issue()).toMatchObject({ ok: true });
});

test.each(['unknown', 'revoked', 'expired', 'identity_mismatch', 'role_kind_mismatch', 'engagement_closed', 'residency_refused'] as const)(
  'returns a uniform invitation refusal while auditing the %s reason',
  reason => {
    const { core, ctx, store, identity, issue, clock, admin, record } = setup();
    const issued = ok(issue());
    let verdict: Result<Grant>;
    if (reason === 'unknown') {
      expect(core.redeemInvitation('malformed', customerAssertion)).toEqual(unusable);
      verdict = core.redeemInvitation('bpinv_' + 'A'.repeat(43), customerAssertion);
    } else if (reason === 'residency_refused') {
      const supplied = copyPolicy();
      supplied.registration.servedResidencies = ['other-region'];
      const alternate = { ...ctx, policy: validatePolicy(supplied) };
      verdict = commitInvitationRedemption(alternate, issued.token, ok(identity.verify(customerAssertion)));
    } else {
      if (reason === 'revoked') ok(core.revokeInvitation(admin, issued.invitation.invitationId));
      if (reason === 'expired') clock.advance(issued.invitation.expiresAt - clock.now());
      if (reason === 'engagement_closed') ok(core.closeEngagement(admin, engagementRef));
      const asserted = reason === 'identity_mismatch' ? { ...customerAssertion, identifier: 'wrong@example.test' }
        : reason === 'role_kind_mismatch' ? { ...customerAssertion, kind: 'internal' } : customerAssertion;
      verdict = core.redeemInvitation(issued.token, asserted);
    }
    expect(verdict).toEqual(unusable);
    const snapshot = store.readSnapshot();
    expect(snapshot.identities.size).toBe(1);
    expect(snapshot.grants.size).toBe(1);
    const segment = reason === 'unknown' ? snapshot.deploymentSegment : record.registrationId;
    expect(snapshot.audit.readSegment(segment).at(-1)).toMatchObject({ outcome: 'refused', reason, refusalCode: 'invitation_unusable' });
    expect(retained(store)).not.toContain(issued.token);
  },
);

test('two redemptions from one frozen identity snapshot can claim a token only once', () => {
  const { ctx, store, identity, issue } = setup();
  const token = ok(issue()).token;
  const first = ok(identity.verify(customerAssertion));
  const second = ok(identity.verify(customerAssertion));
  expect(first.principal.principalId).not.toBe(second.principal.principalId);
  expect(store.readIdentitySnapshot().has(first.principal.identifierDigest)).toBe(false);
  const grant = ok(commitInvitationRedemption(ctx, token, first));
  expect(commitInvitationRedemption(ctx, token, second)).toEqual(unusable);
  const saved = store.readSnapshot();
  expect([...saved.grants.values()].filter(row => row.role === 'customer_reviewer')).toEqual([grant]);
  expect([...saved.identities.values()].filter(row => row.kind === 'customer')).toEqual([first.proposedIndex]);
  expect(saved.invitationHashes.size).toBe(0);
});

test('two distinct valid invitations commit one canonical principal but keep distinct grants', () => {
  const { ctx, store, identity, issue } = setup();
  const token1 = ok(issue()).token;
  const token2 = ok(issue()).token;
  const first = ok(identity.verify(customerAssertion));
  const second = ok(identity.verify(customerAssertion));
  const firstGrant = ok(commitInvitationRedemption(ctx, token1, first));
  const secondGrant = ok(commitInvitationRedemption(ctx, token2, second));
  expect(firstGrant.principalId).toBe(secondGrant.principalId);
  expect(firstGrant.grantId).not.toBe(secondGrant.grantId);
  expect(store.readSnapshot().identities.size).toBe(2);
  expect(store.readSnapshot().grants.size).toBe(3);
  expect(store.readSnapshot().invitationHashes.size).toBe(0);
});

test('audit exhaustion keeps the token, grant and identity state byte-identical', () => {
  const supplied = copyPolicy();
  supplied.audit.maxEvents = 2;
  supplied.reserves = { global: 0, destination: 0, markers: 0 };
  const { core, store, issue } = setup(supplied);
  const issued = ok(issue());
  const before = retained(store);
  expect(core.redeemInvitation(issued.token, customerAssertion)).toEqual(unusable);
  expect(retained(store)).toBe(before);
});

test('rejects caller-supplied trusted authority before staging an invitation', () => {
  const { core, store, issue, admin } = setup();
  const before = retained(store);
  const forged = { ...invitation, trustedAuthority: { deploymentAdmins: [adminId] } };
  expect(core.issueInvitation(admin, forged)).toEqual(denied);
  expect(retained(store)).toBe(before);
  expect(issue()).toMatchObject({ ok: true });
});

test('grants only live same-engagement publications to authorized customer grants', () => {
  const { core, store, admin, identity, issue, clock } = setup();
  ok(core.registerEngagement(adminAssertion, { ...registration, engagementRef: otherRef }));
  const own = ok(core.publishProjection(admin, engagementRef, publication()));
  const foreign = ok(core.publishProjection(admin, otherRef, publication()));
  const grant = ok(core.redeemInvitation(ok(issue()).token, customerAssertion));
  const customer = ok(identity.verify(customerAssertion)).principal;
  const reviewerAssertion = { synthetic: true, kind: 'internal', identifier: 'reviewer@example.test' };
  ok(core.redeemInvitation(ok(issue({ role: 'internal_reviewer', identifier: reviewerAssertion.identifier })).token, reviewerAssertion));
  const reviewer = ok(identity.verify(reviewerAssertion)).principal;
  const before = retained(store);
  expect(core.addPublicationToGrant(customer, grant.grantId, own.publicationId)).toEqual(denied);
  expect(core.addPublicationToGrant(reviewer, grant.grantId, own.publicationId)).toEqual(denied);
  expect(core.addPublicationToGrant(admin, grant.grantId, foreign.publicationId)).toEqual(denied);
  expect(core.addPublicationToGrant(admin, 'grt_bbbbbbbbbbbbbbbb', own.publicationId)).toEqual(denied);
  expect(retained(store)).toBe(before);
  ok(core.addPublicationToGrant(admin, grant.grantId, own.publicationId));
  expect(store.readSnapshot().grants.get(grant.grantId)?.publicationIds).toEqual([own.publicationId]);
  ok(core.withdrawPublication(admin, own.publicationId));
  expect(core.addPublicationToGrant(admin, grant.grantId, own.publicationId)).toEqual(denied);
  clock.advance(grant.endsAt - clock.now());
  expect(core.addPublicationToGrant(admin, grant.grantId, own.publicationId)).toEqual(denied);
});

test('revoke and end are authorized and preserve history after grant termination', () => {
  const { core, store, identity, issue, admin } = setup();
  const issued = ok(issue());
  const own = ok(core.publishProjection(admin, engagementRef, publication()));
  const grant = ok(core.redeemInvitation(issued.token, customerAssertion));
  const customer = ok(identity.verify(customerAssertion)).principal;
  const pending = ok(issue({ identifier: 'second@example.test' }));
  expect(core.revokeInvitation(customer, pending.invitation.invitationId)).toEqual(denied);
  expect(core.revokeInvitation(admin, 'inv_bbbbbbbbbbbbbbbb')).toEqual(denied);
  expect(core.endGrant(customer, 'grt_bbbbbbbbbbbbbbbb', 'self')).toEqual(denied);
  ok(core.revokeInvitation(admin, pending.invitation.invitationId));
  expect(core.redeemInvitation(pending.token, { ...customerAssertion, identifier: 'second@example.test' })).toEqual(unusable);
  ok(core.addPublicationToGrant(admin, grant.grantId, own.publicationId));
  ok(core.endGrant(customer, grant.grantId, 'self'));
  expect(core.endGrant(admin, grant.grantId, 'revoked')).toEqual(denied);
  expect(core.addPublicationToGrant(admin, grant.grantId, own.publicationId)).toEqual(denied);
  expect(store.readSnapshot().grants.get(grant.grantId)).toMatchObject({ endedReason: 'self', publicationIds: [own.publicationId] });
});

test('an author may invite or revoke a customer role and cannot manage an internal-role invitation', () => {
  const { core, admin, issue, identity } = setup();
  const assertion = { synthetic: true, kind: 'internal', identifier: 'author@example.test' };
  ok(core.redeemInvitation(ok(issue({ role: 'internal_author', identifier: assertion.identifier })).token, assertion));
  const author = ok(identity.verify(assertion)).principal;
  const customer = ok(core.issueInvitation(author, invitation));
  ok(core.revokeInvitation(author, customer.invitation.invitationId));
  const internalInvitation = { ...invitation, role: 'internal_admin', identifier: 'other-admin@example.test' } as const;
  expect(core.issueInvitation(author, internalInvitation)).toEqual({ ok: false, code: 'role_not_grantable' });
  const internal = ok(core.issueInvitation(admin, internalInvitation));
  expect(core.revokeInvitation(author, internal.invitation.invitationId)).toEqual({ ok: false, code: 'role_not_grantable' });
});

test('after close an authorized maintenance actor may revoke another covered admin and cannot revoke self', () => {
  const { core, store, issue, admin, record } = setup();
  const alternate = { synthetic: true, kind: 'internal', identifier: 'alternate-admin@example.test' };
  const grant = ok(core.redeemInvitation(ok(issue({ role: 'internal_admin', identifier: alternate.identifier })).token, alternate));
  const bootstrap = store.readSnapshot().registrationGrants.get(record.registrationId);
  if (!bootstrap) throw new Error('missing bootstrap grant fixture');
  ok(core.closeEngagement(admin, engagementRef));
  expect(core.endGrant(admin, bootstrap, 'self')).toEqual(denied);
  ok(core.endGrant(admin, grant.grantId, 'revoked'));
  expect(store.readSnapshot().grants.get(grant.grantId)).toMatchObject({ mode: 'maintenance', endedReason: 'revoked' });
  expect(store.readSnapshot().grants.get(bootstrap)?.endedAt).toBeUndefined();
});

test('the last live administrator cannot be ended while the engagement is open', () => {
  const { core, store, identity, issue, admin, record } = setup();
  const bootstrap = store.readSnapshot().registrationGrants.get(record.registrationId);
  if (!bootstrap) throw new Error('missing bootstrap grant fixture');
  const before = retained(store);
  const uncovered = { ok: false, code: 'grant_does_not_cover_evidence' };
  expect(core.endGrant(admin, bootstrap, 'self')).toEqual(uncovered);
  expect(retained(store)).toBe(before);

  const alternate = { synthetic: true, kind: 'internal', identifier: 'alternate-admin@example.test' };
  const other = ok(core.redeemInvitation(ok(issue({ role: 'internal_admin', identifier: alternate.identifier })).token, alternate));
  const otherAdmin = ok(identity.verify(alternate)).principal;
  ok(core.endGrant(otherAdmin, bootstrap, 'revoked'));
  expect(core.endGrant(otherAdmin, other.grantId, 'self')).toEqual(uncovered);
  ok(core.closeEngagement(otherAdmin, engagementRef));
});

test('a transaction cannot rewrite, unauditably revoke or delete an existing invitation', () => {
  const { core, ctx, store, clock, issue, admin } = setup();
  const { invitation: row } = ok(issue());
  const before = retained(store);
  for (const patch of [{ role: 'internal_admin' as const }, { expiresAt: row.expiresAt + 1 }, { revokedAt: clock.now() }]) {
    expect(transact(ctx, draft => {
      draft.invitations.set(row.invitationId, { ...row, ...patch });
      return { ok: true, value: undefined };
    })).toEqual({ ok: false, code: 'audit_unavailable' });
    expect(retained(store)).toBe(before);
  }
  expect(transact(ctx, draft => {
    draft.invitations.delete(row.invitationId);
    draft.invitationHashes.delete(row.tokenDigest);
    return { ok: true, value: undefined };
  })).toEqual({ ok: false, code: 'audit_unavailable' });
  expect(retained(store)).toBe(before);
  ok(core.revokeInvitation(admin, row.invitationId));
  expect(store.readSnapshot().invitations.get(row.invitationId)?.revokedAt).toBe(clock.now());
});
