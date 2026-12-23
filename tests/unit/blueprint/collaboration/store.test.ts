import type { Grant, Publication, Result, VerifiedPrincipal } from '../../../../src/blueprint/collaboration/contracts';
import { createAuditLog } from '../../../../src/blueprint/collaboration/audit';
import { appendEngagementAudit, registerEngagement } from '../../../../src/blueprint/collaboration/engagements';
import { createCollaborationCore } from '../../../../src/blueprint/collaboration';
import { assembleCollaborationCore } from '../../../../src/blueprint/collaboration/facade';
import { validatePolicy } from '../../../../src/blueprint/collaboration/policy';
import { hmacHasher, SyntheticIdentityProvider } from '../../../../src/blueprint/collaboration/ports';
import {
  InMemoryCollaborationStore, stageIdentity, transact, type CollaborationContext,
} from '../../../../src/blueprint/collaboration/store';
import { audienceProjectionDigest, projectBaseline } from '../../../../src/blueprint/engagement/packages/projection';
import { freeze } from '../engagement/freeze';
import { emptyEngagement, hex, T0 } from '../engagement/fixtures';
import { sentinelEngagement, SENTINELS } from '../engagement/packages/sentinels';
import { copyPolicy, counterRandom, fixedClock, readWithCorruptPublication, TEST_KEY } from './fixtures';

const engagementRef = 'eng_0123456789';
const anotherRef = 'eng_abcdef1234';
const adminId = 'prn_0000000000000001';
const customerId = 'prn_aaaaaaaaaaaaaaaa';
const customerGrantId = 'grt_aaaaaaaaaaaaaaaa';
const adminAssertion = { synthetic: true, kind: 'internal', identifier: 'admin@example.test' };
const draftInput = { engagementRef, requiredResidency: 'synthetic-region', retentionClass: 'ordinary', plannedClose: '2024-02-29' };
const denied = { ok: false, code: 'not_found_or_forbidden' };
const auditUnavailable = { ok: false, code: 'audit_unavailable' };

function requireOk<T>(result: Result<T>): T {
  if (!result.ok) throw Error('expected success, got ' + result.code);
  return result.value;
}

function setup(start = Date.parse('2024-02-01T12:00:00.000Z'), maxEvents?: number) {
  const supplied = copyPolicy();
  if (maxEvents !== undefined) {
    supplied.audit.maxEvents = maxEvents;
    supplied.reserves = { global: 0, destination: 0, markers: 0 };
  }
  const policy = validatePolicy(supplied);
  const clock = fixedClock(start);
  const random = counterRandom();
  const hasher = hmacHasher(TEST_KEY);
  const store = new InMemoryCollaborationStore(createAuditLog(policy, random));
  const identity = new SyntheticIdentityProvider(hasher, random, () => store.readIdentitySnapshot());
  const admin: VerifiedPrincipal = {
    principalId: adminId, kind: 'internal', identifierDigest: hasher.digest('admin@example.test'), assurance: 'synthetic',
  };
  const customer: VerifiedPrincipal = {
    principalId: customerId, kind: 'customer', identifierDigest: hasher.digest('customer@example.invalid'), assurance: 'synthetic',
  };
  const deploymentAdmins = [adminId];
  const ctx: CollaborationContext = {
    store, clock, random, identity, policy,
    authority: Object.freeze({ deploymentAdmins: Object.freeze([adminId]) }),
  };
  const core = assembleCollaborationCore({ clock, random, hasher, identity, deploymentAdmins }, supplied, store);
  return { ctx, core, clock, store, admin, customer, identity, deploymentAdmins };
}

function projection(audience: 'external_review' | 'internal_full' = 'external_review') {
  const doc = sentinelEngagement();
  doc.delivery.acceptanceCriteria[0].tolerance.value = '  0.01 \t';
  const { baseline } = freeze(doc, { newId: prefix => prefix + '_' + hex(1901), now: () => T0 });
  return projectBaseline({ ...baseline, externalRef: 'x-abababababab' }, audience);
}

function storeBytes(store: InMemoryCollaborationStore): string {
  const state = store.readSnapshot();
  const records = [...state.registrations.values()];
  return JSON.stringify({
    records, grants: [...state.grants], publications: [...state.publications], identities: [...state.identities],
    registrationGrants: [...state.registrationGrants], generation: state.generation,
    audits: [state.deploymentSegment, ...records.map(record => record.registrationId)].map(id => ({
      id, events: state.audit.readSegment(id),
      aliases: [adminId, customerId].map(principal => state.audit.lookupAlias(id, principal)),
    })),
  });
}

function addCustomer(ctx: CollaborationContext, actor: VerifiedPrincipal, registrationId: string, publicationIds: string[]) {
  const record: Grant = {
    registrationId, engagementRef, grantId: customerGrantId, principalId: actor.principalId,
    role: 'customer_reviewer', publicationIds, mode: 'active', createdAt: ctx.clock.now(),
    endsAt: Date.parse('2030-03-04T00:00:00.000Z'),
  };
  requireOk(transact(ctx, draft => {
    const { principalId, identifierDigest, kind } = actor;
    draft.identities.set(identifierDigest, { principalId, identifierDigest, kind });
    draft.grants.set(record.grantId, record);
    return { ok: true, value: record };
  }));
  return record;
}

test('opens no collaboration operation or dependency without an explicit policy', () => {
  const read = jest.fn(() => { throw Error('unexpected dependency read'); });
  const core = createCollaborationCore(new Proxy({}, { get: read, ownKeys: read, getOwnPropertyDescriptor: read }));
  const principal: VerifiedPrincipal = {
    principalId: adminId, identifierDigest: 'a'.repeat(64), kind: 'internal', assurance: 'synthetic',
  };
  for (const result of [
    core.registerEngagement(adminAssertion, draftInput), core.closeEngagement(principal, engagementRef),
    core.setLegalHold(principal, engagementRef, true), core.publishProjection(principal, engagementRef, {}),
    core.withdrawPublication(principal, 'pub_aaaaaaaaaaaaaaaa'), core.readPublication(principal, 'pub_aaaaaaaaaaaaaaaa'),
    core.listPublications(principal, engagementRef),
  ]) expect(result).toEqual({ ok: false, code: 'policy_unavailable' });
  expect(read).not.toHaveBeenCalled();
});

test('rejects request authority and unserved residency without installing identity data', () => {
  const { core, store, identity, deploymentAdmins } = setup();
  const verify = jest.spyOn(identity, 'verify');
  const before = storeBytes(store);
  const forged = { ...draftInput, deploymentAdmins: [adminId] };
  const result: unknown = Reflect.apply(core.registerEngagement, core, [adminAssertion, forged]);
  expect(result).toEqual(denied);
  expect(verify).not.toHaveBeenCalled();
  expect(storeBytes(store)).toBe(before);
  deploymentAdmins.length = 0;
  expect(core.registerEngagement(adminAssertion, draftInput)).toMatchObject({ ok: true });
  expect(store.readSnapshot().identities.size).toBe(1);
  const registered = storeBytes(store);
  expect(core.registerEngagement(adminAssertion, {
    ...draftInput, engagementRef: anotherRef, requiredResidency: 'synthetic-unserved',
  })).toEqual({ ok: false, code: 'residency_refused' });
  expect(storeBytes(store)).toBe(registered);
  verify.mockRestore();
});

test('unconfigured or customer-kind bootstrap cannot create a registration', () => {
  const { ctx, store } = setup();
  const customer = requireOk(ctx.identity.verify({ ...adminAssertion, kind: 'customer' }));
  const before = storeBytes(store);
  expect(registerEngagement(ctx, customer, draftInput)).toEqual(denied);
  expect(storeBytes(store)).toBe(before);
  const internal = requireOk(ctx.identity.verify(adminAssertion));
  expect(registerEngagement({ ...ctx, authority: { deploymentAdmins: [] } }, internal, draftInput)).toEqual(denied);
  expect(registerEngagement({ ...ctx, authority: { deploymentAdmins: [] } }, internal, {
    ...draftInput, requiredResidency: 'synthetic-unserved',
  })).toEqual(denied);
  expect(storeBytes(store)).toBe(before);
});

test('reuses the canonical principal when two verified proposals compete and checks the committed kind again', () => {
  const { ctx, store } = setup();
  const first = requireOk(ctx.identity.verify(adminAssertion));
  const competing = requireOk(ctx.identity.verify(adminAssertion));
  expect(first.principal.principalId).not.toBe(competing.principal.principalId);
  const firstReg = requireOk(registerEngagement(ctx, first, draftInput));
  const secondReg = requireOk(registerEngagement(ctx, competing, { ...draftInput, engagementRef: anotherRef }));
  const snapshot = store.readSnapshot();
  expect(firstReg.generation).toBe(1);
  expect(secondReg.generation).toBe(2);
  expect(secondReg.registrationId).not.toBe(firstReg.registrationId);
  expect([...snapshot.identities.values()]).toEqual([first.proposedIndex]);
  expect([...snapshot.grants.values()].map(record => record.principalId)).toEqual([adminId, adminId]);
  const before = storeBytes(store);
  const mismatched = { ...competing, principal: { ...competing.principal, kind: 'customer' as const }, proposedIndex: null };
  expect(transact(ctx, delta => stageIdentity(delta, mismatched))).toEqual({ ok: false, code: 'synthetic_identity_required' });
  expect(storeBytes(store)).toBe(before);
  expect(transact(ctx, delta => stageIdentity(delta, {
    principal: { ...first.principal, identifierDigest: 'b'.repeat(64) }, proposedIndex: null,
  }))).toEqual({ ok: false, code: 'synthetic_identity_required' });
  expect(storeBytes(store)).toBe(before);
});

test('registration rolls back the identity, generation, grants and aliases when audit is full', () => {
  const { core, store } = setup(undefined, 1);
  requireOk(core.registerEngagement(adminAssertion, draftInput));
  const before = storeBytes(store);
  expect(core.registerEngagement(adminAssertion, { ...draftInput, engagementRef: anotherRef })).toEqual(auditUnavailable);
  expect(storeBytes(store)).toBe(before);
});

test('transaction admission refuses duplicate registration generations', () => {
  const { core, ctx, store } = setup();
  const first = requireOk(core.registerEngagement(adminAssertion, draftInput));
  const second = requireOk(core.registerEngagement(adminAssertion, { ...draftInput, engagementRef: anotherRef }));
  const before = storeBytes(store);
  expect(transact(ctx, draft => {
    draft.registrations.set(anotherRef, { ...second, generation: first.generation });
    return { ok: true, value: undefined };
  })).toEqual(auditUnavailable);
  expect(storeBytes(store)).toBe(before);
});

test('transaction admission refuses decreasing the generation even with empty draft registrations', () => {
  const { core, ctx, store } = setup();
  requireOk(core.registerEngagement(adminAssertion, draftInput));
  const before = storeBytes(store);
  expect(transact(ctx, draft => {
    draft.registrations.clear();
    draft.registrationGrants.clear();
    draft.grants.clear();
    draft.generation = 0;
    return { ok: true, value: undefined };
  })).toEqual(auditUnavailable);
  expect(storeBytes(store)).toBe(before);
});

test('transaction admission preserves committed registrations', () => {
  const { ctx, core, store } = setup();
  const registration = requireOk(core.registerEngagement(adminAssertion, draftInput));
  const before = storeBytes(store);

  expect(transact(ctx, draft => {
    draft.registrations.delete(registration.engagementRef);
    draft.grants.delete(draft.registrationGrants.get(registration.registrationId) ?? '');
    draft.registrationGrants.delete(registration.registrationId);
    return { ok: true, value: undefined };
  })).toEqual(auditUnavailable);
  expect(storeBytes(store)).toBe(before);
});

test.each(['deployment', 'engagement'] as const)('transaction admission preserves existing %s audit history', scope => {
  const { ctx, core, store, admin } = setup();
  const registration = requireOk(core.registerEngagement(adminAssertion, draftInput));
  requireOk(core.closeEngagement(admin, engagementRef));
  const snapshot = store.readSnapshot();
  const segment = scope === 'deployment' ? snapshot.deploymentSegment : registration.registrationId;
  expect(snapshot.audit.readSegment(segment)).toHaveLength(1);
  expect(snapshot.audit.lookupAlias(segment, adminId)).toBeDefined();
  const before = storeBytes(store);

  expect(transact(ctx, draft => {
    draft.audit.expireSegment(segment);
    return { ok: true, value: undefined };
  })).toEqual(auditUnavailable);
  expect(storeBytes(store)).toBe(before);
});

test('closing a registration frees an active slot and preserves the closed registration', () => {
  const { ctx, core, store, admin } = setup();
  const thirdRef = 'eng_123456abcd';
  const fourthRef = 'eng_abcd123456';
  expect(ctx.policy.registration.maxActive).toBe(3);
  const first = requireOk(core.registerEngagement(adminAssertion, draftInput));
  requireOk(core.registerEngagement(adminAssertion, { ...draftInput, engagementRef: anotherRef }));
  requireOk(core.registerEngagement(adminAssertion, { ...draftInput, engagementRef: thirdRef }));
  const before = storeBytes(store);
  expect(core.registerEngagement(adminAssertion, { ...draftInput, engagementRef: fourthRef }))
    .toEqual({ ok: false, code: 'bounds_exceeded' });
  expect(storeBytes(store)).toBe(before);

  requireOk(core.closeEngagement(admin, engagementRef));
  expect(core.registerEngagement(adminAssertion, { ...draftInput, engagementRef: fourthRef }))
    .toMatchObject({ ok: true, value: { engagementRef: fourthRef, generation: 4 } });
  const snapshot = store.readSnapshot();
  expect(snapshot.registrations.get(engagementRef)).toMatchObject({
    registrationId: first.registrationId, closedAt: ctx.clock.now(),
  });
  expect(snapshot.registrations.size).toBe(4);
  expect(snapshot.audit.readSegment(first.registrationId)).toHaveLength(1);
});

test('a generic transaction cannot move the active deployment audit chain', () => {
  const { ctx, core, store } = setup();
  requireOk(core.registerEngagement(adminAssertion, draftInput));
  const before = storeBytes(store);
  expect(transact(ctx, draft => {
    draft.deploymentSegment = 'dep_0000000000000002';
    return { ok: true, value: undefined };
  })).toEqual(auditUnavailable);
  expect(storeBytes(store)).toBe(before);
});

test('registration scope is immutable and holds require their audited transition', () => {
  const { ctx, core, admin, store } = setup();
  const registration = requireOk(core.registerEngagement(adminAssertion, draftInput));
  const before = storeBytes(store);
  for (const patch of [
    { requiredResidency: 'another-region' }, { retentionClass: 'another-class' },
    { legalHold: true }, { closedAt: ctx.clock.now(), finalExpiry: ctx.clock.now() + 1 },
  ]) {
    expect(transact(ctx, draft => {
      draft.registrations.set(engagementRef, { ...registration, ...patch });
      return { ok: true, value: undefined };
    })).toEqual(auditUnavailable);
    expect(storeBytes(store)).toBe(before);
  }
  requireOk(core.setLegalHold(admin, engagementRef, true));
  expect(store.readSnapshot().registrations.get(engagementRef)?.legalHold).toBe(true);
});

test('a committed grant cannot change its role, principal, or lifetime', () => {
  const { ctx, core, store, customer, admin } = setup();
  const registration = requireOk(core.registerEngagement(adminAssertion, draftInput));
  const grant = addCustomer(ctx, customer, registration.registrationId, []);
  const before = storeBytes(store);
  for (const patch of [{ role: 'internal_admin' as const }, { principalId: admin.principalId }, { endsAt: grant.endsAt + 1 }]) {
    expect(transact(ctx, draft => {
      draft.grants.set(grant.grantId, { ...grant, ...patch });
      return { ok: true, value: undefined };
    })).toEqual(auditUnavailable);
    expect(storeBytes(store)).toBe(before);
  }
});

test('a transaction cannot reassign the registration bootstrap grant', () => {
  const { ctx, core, store } = setup();
  const registration = requireOk(core.registerEngagement(adminAssertion, draftInput));
  const before = storeBytes(store);
  expect(transact(ctx, draft => {
    const bootstrapId = draft.registrationGrants.get(registration.registrationId);
    const bootstrap = bootstrapId && draft.grants.get(bootstrapId);
    if (!bootstrap) throw new Error('missing bootstrap grant');
    const grantId = 'grt_bbbbbbbbbbbbbbbb';
    draft.grants.set(grantId, { ...bootstrap, grantId });
    draft.registrationGrants.set(registration.registrationId, grantId);
    return { ok: true, value: undefined };
  })).toEqual(auditUnavailable);
  expect(storeBytes(store)).toBe(before);
});

test('publication history survives a generic transaction and withdrawal is audited', () => {
  const { ctx, core, store, admin } = setup();
  requireOk(core.registerEngagement(adminAssertion, draftInput));
  const publication = requireOk(core.publishProjection(admin, engagementRef, projection()));
  const before = storeBytes(store);
  expect(transact(ctx, draft => {
    draft.publications.delete(publication.publicationId);
    return { ok: true, value: undefined };
  })).toEqual(auditUnavailable);
  expect(storeBytes(store)).toBe(before);
  expect(transact(ctx, draft => {
    draft.publications.set(publication.publicationId, { ...publication, withdrawnAt: ctx.clock.now() });
    return { ok: true, value: undefined };
  })).toEqual(auditUnavailable);
  expect(storeBytes(store)).toBe(before);
  requireOk(core.withdrawPublication(admin, publication.publicationId));
  expect(store.readSnapshot().publications.get(publication.publicationId)?.withdrawnAt).toBe(ctx.clock.now());
});

test('a transaction cannot remove or rebind a committed identity digest', () => {
  const { ctx, core, store, admin, customer } = setup();
  requireOk(core.registerEngagement(adminAssertion, draftInput));
  const before = storeBytes(store);
  expect(transact(ctx, draft => {
    draft.identities.delete(admin.identifierDigest);
    return { ok: true, value: undefined };
  })).toEqual(auditUnavailable);
  expect(storeBytes(store)).toBe(before);
  expect(transact(ctx, draft => {
    draft.identities.set(admin.identifierDigest, {
      principalId: customer.principalId, identifierDigest: admin.identifierDigest, kind: admin.kind,
    });
    return { ok: true, value: undefined };
  })).toEqual(auditUnavailable);
  expect(storeBytes(store)).toBe(before);
});

test('public construction keeps its store private from callers and their fixture state', () => {
  const { core, store, admin, ctx } = setup();
  requireOk(core.registerEngagement(adminAssertion, draftInput));
  const publication = requireOk(core.publishProjection(admin, engagementRef, projection()));
  const supplied = {
    store, clock: ctx.clock, random: counterRandom(), hasher: hmacHasher(TEST_KEY), deploymentAdmins: [adminId],
  };
  const isolated = createCollaborationCore(supplied, copyPolicy());
  expect(isolated.readPublication(admin, publication.publicationId)).toEqual(denied);
  requireOk(isolated.registerEngagement(adminAssertion, draftInput));
  expect(requireOk(core.readPublication(admin, publication.publicationId)).publicationId).toBe(publication.publicationId);
});

test('store admission refuses a new registration with an invalid planned close', () => {
  const { ctx, core, store } = setup();
  const row = requireOk(core.registerEngagement(adminAssertion, draftInput));
  const before = storeBytes(store);
  expect(transact(ctx, draft => {
    const original = draft.grants.get(draft.registrationGrants.get(row.registrationId) ?? '');
    if (!original) throw new Error('missing grant fixture');
    const registrationId = 'reg_bbbbbbbbbbbbbbbb';
    const grantId = 'grt_bbbbbbbbbbbbbbbb';
    draft.registrations.set(anotherRef, {
      ...row, engagementRef: anotherRef, registrationId, generation: row.generation + 1, plannedClose: '2024-02-31',
    });
    draft.grants.set(grantId, { ...original, grantId, registrationId, engagementRef: anotherRef });
    draft.registrationGrants.set(registrationId, grantId);
    draft.generation++;
    return { ok: true, value: undefined };
  })).toEqual(auditUnavailable);
  expect(storeBytes(store)).toBe(before);
});

test('store admission refuses new grants with invalid lifetime or foreign entitlements', () => {
  const { ctx, core, store } = setup();
  const row = requireOk(core.registerEngagement(adminAssertion, draftInput));
  const before = storeBytes(store);
  for (const invalid of [{ endsAt: ctx.clock.now() }, { publicationIds: ['pub_bbbbbbbbbbbbbbbb'] }]) {
    expect(transact(ctx, draft => {
      const bootstrap = draft.grants.get(draft.registrationGrants.get(row.registrationId) ?? '');
      if (!bootstrap) throw new Error('missing grant fixture');
      const grantId = 'grt_bbbbbbbbbbbbbbbb';
      draft.grants.set(grantId, { ...bootstrap, grantId, ...invalid });
      return { ok: true, value: undefined };
    })).toEqual(auditUnavailable);
    expect(storeBytes(store)).toBe(before);
  }
});

test('store admission refuses a new publication whose digest does not bind its model', () => {
  const { ctx, core, store, admin } = setup();
  requireOk(core.registerEngagement(adminAssertion, draftInput));
  const publication = requireOk(core.publishProjection(admin, engagementRef, projection()));
  const before = storeBytes(store);
  expect(transact(ctx, draft => {
    const publicationId = 'pub_bbbbbbbbbbbbbbbb';
    draft.publications.set(publicationId, { ...publication, publicationId, audienceDigest: '0'.repeat(64) });
    return { ok: true, value: undefined };
  })).toEqual(auditUnavailable);
  expect(storeBytes(store)).toBe(before);
});

test('store admission refuses a malformed new identity index row', () => {
  const { ctx, store } = setup();
  const before = storeBytes(store);
  expect(transact(ctx, draft => {
    draft.identities.set('invalid-digest', {
      identifierDigest: 'invalid-digest', principalId: adminId, kind: 'internal',
    });
    return { ok: true, value: undefined };
  })).toEqual(auditUnavailable);
  expect(storeBytes(store)).toBe(before);
});

test('transaction admission never changes a committed registration generation', () => {
  const { core, ctx, store } = setup();
  const first = requireOk(core.registerEngagement(adminAssertion, draftInput));
  const before = storeBytes(store);
  expect(transact(ctx, draft => {
    draft.generation++;
    draft.registrations.set(engagementRef, { ...first, generation: draft.generation });
    return { ok: true, value: undefined };
  })).toEqual(auditUnavailable);
  expect(storeBytes(store)).toBe(before);
});

test('the core refuses a supplied store whose audit capacity differs from its captured policy', () => {
  const { ctx, store } = setup(undefined, 1);
  const core = assembleCollaborationCore({
    clock: ctx.clock, random: ctx.random, identity: ctx.identity, deploymentAdmins: [adminId],
  }, copyPolicy(), store);
  const before = storeBytes(store);
  expect(core.registerEngagement(adminAssertion, draftInput)).toEqual(auditUnavailable);
  expect(storeBytes(store)).toBe(before);
});

test('close uses trusted actual time, ends customer grants and preserves the maintenance grant', () => {
  const { core, store, admin, customer, clock, ctx } = setup();
  const registered = requireOk(core.registerEngagement(adminAssertion, draftInput));
  const seeded = addCustomer(ctx, customer, registered.registrationId, []);
  const original = [...store.readSnapshot().grants.values()].find(record => record.principalId === adminId);
  expect(original?.endsAt).toBe(Date.parse('2030-03-02T00:00:00.000Z'));
  const actualClose = Date.parse('2024-03-01T12:00:00.000Z');
  clock.advance(actualClose - clock.now());
  expect(core.closeEngagement(admin, engagementRef)).toMatchObject({ ok: true });
  const closed = store.readSnapshot();
  expect(closed.registrations.get(engagementRef)).toMatchObject({
    closedAt: actualClose, finalExpiry: Date.parse('2030-03-01T12:00:00.000Z'),
  });
  expect(closed.grants.get(original?.grantId ?? '')).toMatchObject({ mode: 'maintenance' });
  expect(closed.grants.get(seeded.grantId)).toMatchObject({ endedAt: actualClose, endedReason: 'engagement_closed' });
  expect(core.setLegalHold(admin, engagementRef, true)).toMatchObject({ ok: true });
  expect(store.readSnapshot().registrations.get(engagementRef)?.legalHold).toBe(true);
  expect(core.setLegalHold(customer, engagementRef, false)).toEqual(denied);
});

test('refuses close at exact coverage equality without changing any records or chain', () => {
  const { core, store, admin, clock } = setup();
  requireOk(core.registerEngagement(adminAssertion, { ...draftInput, plannedClose: '2024-06-15' }));
  const boundary = Date.parse('2024-06-16T00:00:00.000Z');
  clock.advance(boundary - clock.now());
  const before = storeBytes(store);
  expect(core.closeEngagement(admin, engagementRef)).toEqual({ ok: false, code: 'grant_does_not_cover_evidence' });
  expect(storeBytes(store)).toBe(before);
});

test('a different live internal admin can close when their existing grant covers the evidence deadline', () => {
  const { core, ctx, store, clock, admin } = setup();
  const registration = requireOk(core.registerEngagement(adminAssertion, draftInput));
  const alternate: VerifiedPrincipal = {
    principalId: 'prn_bbbbbbbbbbbbbbbb', kind: 'internal', identifierDigest: 'b'.repeat(64), assurance: 'synthetic',
  };
  const replacementGrant = 'grt_bbbbbbbbbbbbbbbb';
  requireOk(transact(ctx, draft => {
    const original = [...draft.grants.values()].find(grant => grant.principalId === admin.principalId);
    if (!original) throw new Error('missing bootstrap grant');
    requireOk(appendEngagementAudit(draft, registration, { kind: 'active', grant: original }, {
      action: 'end_grant', targetType: 'grant', targetRef: original.grantId,
    }, clock.now()));
    draft.grants.set(original.grantId, { ...original, endedAt: clock.now(), endedReason: 'revoked' });
    const { principalId, identifierDigest, kind } = alternate;
    draft.identities.set(identifierDigest, { principalId, identifierDigest, kind });
    draft.grants.set(replacementGrant, { ...original, grantId: replacementGrant, principalId });
    return { ok: true, value: undefined };
  }));
  expect(core.closeEngagement(alternate, engagementRef)).toMatchObject({ ok: true });
  expect(store.readSnapshot().grants.get(replacementGrant)).toMatchObject({
    mode: 'maintenance', registrationId: registration.registrationId,
  });
});

test('publishes a recursively frozen external snapshot with exactly the real P2 digest', () => {
  const { core, store, admin } = setup();
  requireOk(core.registerEngagement(adminAssertion, draftInput));
  const model = projection();
  const published = requireOk(core.publishProjection(admin, engagementRef, model));
  expect(published.audienceDigest).toBe(audienceProjectionDigest(model));
  expect(published.model).toEqual(model);
  expect(Object.isFrozen(published)).toBe(true);
  expect(Object.isFrozen(published.model.acceptanceCriteria)).toBe(true);
  expect(Object.isFrozen(published.model.acceptanceCriteria[0]?.tolerance)).toBe(true);
  expect(() => { published.model.acceptanceCriteria[0].tolerance.required = true; }).toThrow(TypeError);
  const before = storeBytes(store);
  model.acceptanceCriteria[0].tolerance.value = 'changed caller-owned bytes';
  expect(storeBytes(store)).toBe(before);
  expect(requireOk(core.readPublication(admin, published.publicationId)).model.acceptanceCriteria[0]?.tolerance.value).toBe('  0.01 \t');
  for (const sentinel of Object.values(SENTINELS)) expect(before).not.toContain(sentinel);
  expect(before).not.toContain('admin@example.test');
});

test('publication refuses internal audience, unrecognized nested data, malformed refs and bounded inputs', () => {
  const { core, store, admin } = setup();
  requireOk(core.registerEngagement(adminAssertion, draftInput));
  const before = storeBytes(store);
  expect(core.publishProjection(admin, engagementRef, projection('internal_full')))
    .toEqual({ ok: false, code: 'internal_audience_refused' });
  const model = projection();
  const [criterion] = model.acceptanceCriteria;
  const blank = freeze(emptyEngagement(), { newId: prefix => prefix + '_' + hex(1902), now: () => T0 });
  const ordinary = projectBaseline(blank.baseline, 'external_review');
  const cycle: unknown[] = [];
  cycle.push(cycle);
  for (const bad of [
    { ...model, extra: 'private' }, { ...ordinary, baselineRef: 'private-ref' },
    { ...model, requirements: model.requirements.map(row => ({ ...row, privateId: 'bad' })) },
    { ...model, acceptanceCriteria: [{ ...criterion, tolerance: { ...criterion.tolerance, privateId: 'bad' } }] },
    { ...model, acceptanceCriteria: [{ ...criterion, tolerance: { ...criterion.tolerance, value: ' \t' } }] },
    { ...model, acceptanceCriteria: [{ ...criterion, deliverableRefs: [] }] },
    { ...model, acceptanceCriteria: [{ ...criterion, deliverableRefs: ['x-ffffffffffff', 'x-000000000000'] }] },
    { ...model, acceptanceCriteria: [{ ...criterion, deliverableRefs: ['x-ffffffffffff', 'x-ffffffffffff'] }] },
    { ...model, gaps: Array(2001).fill('a') }, { ...model, gaps: Array(500).fill('a'.repeat(20000)) },
    { ...model, gaps: cycle }, { ...model, links: [{ kind: 'delivers', from: 'x-ffffffffffff', to: 'x-000000000000' }] },
  ]) expect(core.publishProjection(admin, engagementRef, bad)).toEqual({ ok: false, code: 'projection_invalid' });
  expect(storeBytes(store)).toBe(before);
});

test('filters customer publications by entitlement and audits admitted publication refusals', () => {
  const { core, admin, customer, ctx, store } = setup();
  const record = requireOk(core.registerEngagement(adminAssertion, draftInput));
  const first = requireOk(core.publishProjection(admin, engagementRef, projection()));
  const second = requireOk(core.publishProjection(admin, engagementRef, { ...projection(), baselineRef: 'x-bbbbbbbbbbbb' }));
  addCustomer(ctx, customer, record.registrationId, [first.publicationId]);
  const list = requireOk(core.listPublications(customer, engagementRef));
  expect(list).toHaveLength(1);
  expect(list[0]).toMatchObject({ publicationId: first.publicationId, superseded: true });
  expect(core.readPublication(customer, second.publicationId)).toEqual(denied);
  const visible = requireOk(core.readPublication(customer, first.publicationId));
  expect(visible).toEqual(list[0]);
  expect(Object.keys(visible).sort()).toEqual([
    'audienceDigest', 'baselineExternalRef', 'engagementRef', 'model', 'publicationId', 'publishedAt', 'superseded',
  ]);
  expect(JSON.stringify(visible)).not.toContain(admin.principalId);
  expect(requireOk(core.readPublication(admin, second.publicationId))).toMatchObject({
    superseded: false, publishedBy: admin.principalId,
  });
  const tamper = (row: Publication): Publication => ({ ...row, model: { ...row.model, title: 'tampered bytes' } });
  expect(readWithCorruptPublication(store, first.publicationId, tamper, () => core.readPublication(customer, first.publicationId)))
    .toEqual({ ok: false, code: 'publication_integrity' });
  expect(store.readSnapshot().audit.readSegment(record.registrationId).at(-1)).toMatchObject({
    action: 'view_publication', outcome: 'refused', refusalCode: 'publication_integrity', targetRef: first.publicationId,
  });
  expect(readWithCorruptPublication(store, first.publicationId, tamper, () => core.listPublications(customer, engagementRef)))
    .toEqual({ ok: false, code: 'publication_integrity' });
  const wrongAudience = (row: Publication): Publication => ({ ...row, model: projection('internal_full') }) as unknown as Publication;
  expect(readWithCorruptPublication(store, first.publicationId, wrongAudience, () => core.readPublication(customer, first.publicationId)))
    .toEqual({ ok: false, code: 'publication_integrity' });
  expect(core.withdrawPublication(customer, second.publicationId)).toEqual(denied);
  expect(core.withdrawPublication(admin, second.publicationId)).toMatchObject({ ok: true });
  expect(core.readPublication(admin, second.publicationId)).toEqual({ ok: false, code: 'publication_withdrawn' });
  expect(store.readSnapshot().audit.readSegment(record.registrationId).at(-1)).toMatchObject({
    action: 'view_publication', outcome: 'refused', refusalCode: 'publication_withdrawn', targetRef: second.publicationId,
  });
  expect(core.withdrawPublication(admin, second.publicationId)).toEqual({ ok: false, code: 'publication_withdrawn' });
  expect(store.readSnapshot().audit.readSegment(record.registrationId).at(-1)).toMatchObject({
    action: 'withdraw_publication', outcome: 'refused', refusalCode: 'publication_withdrawn', targetRef: second.publicationId,
  });
});

test('audit failure withholds an admitted read or write and leaves records and aliases byte-identical', () => {
  const first = setup(undefined, 1);
  requireOk(first.core.registerEngagement(adminAssertion, draftInput));
  const fullBefore = storeBytes(first.store);
  expect(first.core.publishProjection(first.admin, engagementRef, projection())).toEqual(auditUnavailable);
  expect(storeBytes(first.store)).toBe(fullBefore);
  const second = setup(undefined, 2);
  requireOk(second.core.registerEngagement(adminAssertion, draftInput));
  const admitted = requireOk(second.core.publishProjection(second.admin, engagementRef, projection()));
  const before = storeBytes(second.store);
  expect(second.core.readPublication(second.admin, admitted.publicationId)).toEqual(auditUnavailable);
  expect(second.core.listPublications(second.admin, engagementRef)).toEqual(auditUnavailable);
  expect(storeBytes(second.store)).toBe(before);
});

test('audit failure also withholds a known publication refusal and retains the pre-call state', () => {
  const { core, admin, store } = setup(undefined, 2);
  requireOk(core.registerEngagement(adminAssertion, draftInput));
  const item = requireOk(core.publishProjection(admin, engagementRef, projection()));
  const tamper = (row: Publication): Publication => ({ ...row, model: { ...row.model, title: 'tampered bytes' } });
  const before = storeBytes(store);
  expect(readWithCorruptPublication(store, item.publicationId, tamper, () => core.readPublication(admin, item.publicationId)))
    .toEqual(auditUnavailable);
  expect(readWithCorruptPublication(store, item.publicationId, tamper, () => core.listPublications(admin, engagementRef)))
    .toEqual(auditUnavailable);
  expect(storeBytes(store)).toBe(before);
});
