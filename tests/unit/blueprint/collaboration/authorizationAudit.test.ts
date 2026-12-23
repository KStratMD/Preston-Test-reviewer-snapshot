import { digestCanonical } from '../../../../src/blueprint/engagement/canonical';
import { authorize, PERMISSIONS, type AuthorizationResource } from '../../../../src/blueprint/collaboration/authorize';
import { createAuditLog, projectActor, verifyAuditChain, type AuditEventInput } from '../../../../src/blueprint/collaboration/audit';
import { ACTIONS, ROLES, type Action, type Grant, type Role, type VerifiedPrincipal } from '../../../../src/blueprint/collaboration/contracts';
import { copyPolicy, counterRandom } from './fixtures';

const engagementRef = 'eng_0123456789';
const registrationId = 'reg_0123456789abcdef';
const publicationId = 'pub_0123456789abcdef';
const adminId = 'prn_aaaaaaaaaaaaaaaa';
const otherId = 'prn_bbbbbbbbbbbbbbbb';
const ownerGrantId = 'grt_aaaaaaaaaaaaaaaa';
const otherGrantId = 'grt_bbbbbbbbbbbbbbbb';
const auditSegment = registrationId;
const deploymentSegment = 'dep_0123456789abcdef';
const otherSegment = 'reg_bbbbbbbbbbbbbbbb';
const anonymous = 'anonymous_unverified';
const now = 150;
const untrusted = Object.freeze({ deploymentAdmins: Object.freeze([] as string[]) });
const trusted = Object.freeze({ deploymentAdmins: Object.freeze([adminId]) });
const forbidden = { ok: false, code: 'not_found_or_forbidden' };

function actor(kind: VerifiedPrincipal['kind'] = 'internal', principalId = adminId): VerifiedPrincipal {
  return { principalId, kind, identifierDigest: 'a'.repeat(64), assurance: 'synthetic' };
}

function grant(role: Role, overrides: Partial<Grant> = {}): Grant {
  return {
    grantId: ownerGrantId, engagementRef, registrationId, principalId: adminId, role,
    publicationIds: [publicationId], mode: 'active', createdAt: 100, endsAt: 300,
    ...overrides,
  };
}

function resource(overrides: Partial<Extract<AuthorizationResource, { kind: 'engagement' }>> = {}): AuthorizationResource {
  return {
    kind: 'engagement', engagementRef, registrationId, closed: false, finalExpiry: null,
    participantId: otherId, ownerPrincipalId: adminId, targetGrantId: otherGrantId, publicationId,
    ...overrides,
  };
}

const unrestricted = {
  register_engagement: [],
  close_engagement: ['internal_admin'],
  set_retention: ['internal_admin'],
  set_legal_hold: ['internal_admin'],
  publish: ['internal_admin', 'internal_author'],
  withdraw_publication: ['internal_admin', 'internal_author'],
  view_publication: ['internal_admin', 'internal_author', 'internal_reviewer', 'customer_contributor', 'customer_reviewer'],
  grant_publication: ['internal_admin', 'internal_author'],
  open_request: ['internal_admin', 'internal_author'],
  close_request: ['internal_admin', 'internal_author'],
  submit_contribution: [],
  withdraw_contribution: [],
  view_contributions: ['internal_admin', 'internal_author', 'internal_reviewer'],
  promote_contribution: ['internal_admin', 'internal_author'],
  decline_contribution: ['internal_admin', 'internal_author'],
  record_acceptance: [],
  withdraw_acceptance: [],
  disposition_condition: ['internal_admin', 'internal_author'],
  issue_invitation: ['internal_admin', 'internal_author'],
  revoke_invitation: ['internal_admin', 'internal_author'],
  end_grant: ['internal_admin'],
  execute_retention: ['internal_admin'],
  erase_participant: ['internal_admin'],
  read_audit: ['internal_admin', 'internal_author'],
  export_engagement: ['internal_admin'],
  export_own: [],
  export_participant: [],
  expire_deployment_segment: [],
} satisfies Record<Action, readonly Role[]>;

const ownRules: Partial<Record<Action, readonly Role[]>> = {
  submit_contribution: ['customer_contributor', 'customer_reviewer'],
  withdraw_contribution: ['customer_contributor', 'customer_reviewer'],
  view_contributions: ['customer_contributor', 'customer_reviewer'],
  record_acceptance: ['customer_reviewer'],
  withdraw_acceptance: ['customer_reviewer'],
  end_grant: ['customer_contributor', 'customer_reviewer'],
  read_audit: ['customer_contributor', 'customer_reviewer'],
  export_own: ['customer_contributor', 'customer_reviewer'],
};

test.each(Object.entries<readonly Role[]>(unrestricted))('authorizes %s against the independent role and ownership table', (name, allowed) => {
  const action = ACTIONS.find(candidate => candidate === name);
  if (!action) throw new Error('expected an action in the fixed catalogue');
  for (const role of ROLES) {
    const principal = actor(role.startsWith('customer_') ? 'customer' : 'internal');
    for (const scope of ['own', 'other', 'ungranted'] as const) {
      const own = scope === 'own';
      const target = action === 'end_grant' && own ? ownerGrantId : otherGrantId;
      const customerTarget = grant('customer_contributor', { principalId: otherId, grantId: otherGrantId });
      const grants = scope === 'ungranted' ? [customerTarget] : [grant(role), customerTarget];
      const scoped = resource({
        ownerPrincipalId: own ? adminId : otherId, targetGrantId: target,
      });
      const targetResource = action === 'issue_invitation' || action === 'revoke_invitation'
        ? { ...scoped, invitationRole: 'customer_reviewer' as const } : scoped;
      const result = authorize(principal, grants, action, targetResource, now, untrusted);
      const permitted = scope !== 'ungranted' && (allowed.includes(role) ||
        (own && (ownRules[action]?.includes(role) ?? false)) ||
        (action === 'end_grant' && role === 'internal_author' && !own));
      expect({ action, role, scope, allowed: result.ok }).toEqual({ action, role, scope, allowed: permitted });
    }
  }
});

test('the matrix marks invitation role and publication entitlement constraints', () => {
  expect(PERMISSIONS.issue_invitation).toEqual({ internal_admin: 'any', internal_author: 'customer_roles' });
  expect(PERMISSIONS.view_publication.customer_reviewer).toBe('granted_publications');
  expect(PERMISSIONS.end_grant.internal_author).toBe('customer_grants');
  const ungranted = grant('customer_reviewer', { publicationIds: [] });
  expect(authorize(actor('customer'), [ungranted], 'view_publication', resource(), now, untrusted)).toEqual(forbidden);
  expect(authorize(actor('customer'), [ungranted], 'record_acceptance', resource(), now, untrusted)).toEqual(forbidden);
});

test.each(['issue_invitation', 'revoke_invitation'] as const)('%s requires a role and limits authors to customer roles', action => {
  const authors = [grant('internal_author')];
  const admin = [grant('internal_admin')];
  const missing = resource();
  const customer = { ...missing, invitationRole: 'customer_reviewer' as const };
  const internal = { ...missing, invitationRole: 'internal_admin' as const };
  expect(authorize(actor(), authors, action, missing, now, untrusted)).toEqual(forbidden);
  expect(authorize(actor(), authors, action, internal, now, untrusted)).toEqual({ ok: false, code: 'role_not_grantable' });
  expect(authorize(actor(), authors, action, customer, now, untrusted)).toMatchObject({ ok: true });
  expect(authorize(actor(), admin, action, internal, now, untrusted)).toMatchObject({ ok: true });
  expect(authorize(actor(), admin, 'publish', customer, now, untrusted)).toEqual(forbidden);
});

test('deployment authority uses only the configured internal principal and proper resource kind', () => {
  const registration: AuthorizationResource = { kind: 'registration', engagementRef };
  const segment: AuthorizationResource = { kind: 'deployment_segment', segmentId: deploymentSegment };
  for (const [action, target] of [['register_engagement', registration], ['expire_deployment_segment', segment]] as const) {
    expect(authorize(actor(), [], action, target, now, trusted)).toEqual({ ok: true, value: {
      kind: 'deployment', principalId: adminId,
    } });
    expect(authorize(actor('internal', otherId), [], action, target, now, trusted)).toEqual(forbidden);
    expect(authorize(actor('customer'), [], action, target, now, trusted)).toEqual(forbidden);
    expect(authorize(actor(), [], action, resource(), now, trusted)).toEqual(forbidden);
  }
  expect(authorize(actor(), [], 'read_audit', resource(), now, trusted)).toEqual(forbidden);
});

test('uses half-open grants and rejects role, registration and revocation mismatches', () => {
  const active = grant('internal_admin', { endsAt: now + 1 });
  expect(authorize(actor(), [active], 'publish', resource(), active.createdAt, untrusted)).toMatchObject({ ok: true });
  expect(authorize(actor(), [active], 'publish', resource(), active.createdAt - 1, untrusted)).toEqual(forbidden);
  expect(authorize(actor(), [active], 'publish', resource(), active.endsAt, untrusted)).toEqual(forbidden);
  expect(authorize(actor(), [{ ...active, endedAt: now - 1, endedReason: 'revoked' }], 'publish', resource(), now, untrusted))
    .toEqual(forbidden);
  expect(authorize(actor(), [{ ...active, registrationId: otherSegment }], 'publish', resource(), now, untrusted))
    .toEqual(forbidden);
  expect(authorize(actor('customer'), [active], 'publish', resource(), now, untrusted))
    .toEqual({ ok: false, code: 'principal_kind_mismatch' });
});

test.each(['authority', 'trustedAuthority', 'deploymentAdmins'])('refuses caller-supplied %s on a resource envelope', extra => {
  const target = { kind: 'registration', engagementRef } as const;
  const original = JSON.stringify(trusted);
  const injected = { ...target, [extra]: [adminId] };
  const result: unknown = Reflect.apply(authorize, undefined, [actor(), [], 'register_engagement', injected, now, trusted]);
  expect(result).toEqual(forbidden);
  expect(authorize(actor(), [], 'register_engagement', target, now, trusted)).toMatchObject({ ok: true });
  expect(Object.isFrozen(trusted.deploymentAdmins)).toBe(true);
  expect(JSON.stringify(trusted)).toBe(original);
});

test('refuses missing required resource fields and inherited resource values', () => {
  const { publicationId: _id, ...missing } = resource() as Extract<AuthorizationResource, { kind: 'engagement' }>;
  expect(authorize(actor(), [grant('internal_admin')], 'view_publication', missing, now, untrusted)).toEqual(forbidden);
  const inherited: unknown = Object.create(resource());
  const result: unknown = Reflect.apply(authorize, undefined, [actor(), [grant('internal_admin')], 'publish', inherited, now, untrusted]);
  expect(result).toEqual(forbidden);
});

const maintenanceActions: readonly Action[] = [
  'set_legal_hold', 'execute_retention', 'erase_participant', 'read_audit', 'export_engagement', 'export_participant', 'end_grant',
];
const maintenance = grant('internal_admin', { mode: 'maintenance' });
const otherMaintenance = grant('internal_admin', {
  mode: 'maintenance', principalId: otherId, grantId: otherGrantId, endsAt: 250,
});
const closed = resource({ closed: true, finalExpiry: 200 });

test('restricts closed maintenance to the seven approved actions', () => {
  for (const action of ACTIONS) {
    const result = authorize(actor(), [maintenance, otherMaintenance], action, closed, now, trusted);
    expect({ action, allowed: result.ok }).toEqual({ action, allowed: maintenanceActions.includes(action) });
  }
  expect(authorize(actor(), [maintenance], 'read_audit', closed, maintenance.endsAt, trusted)).toEqual(forbidden);
  expect(authorize(actor(), [{ ...maintenance, endedAt: now - 1 }], 'read_audit', closed, now, trusted)).toEqual(forbidden);
});

test('refuses self, last or uncovered maintenance removal and protects the exclusive horizon', () => {
  expect(authorize(actor(), [maintenance], 'end_grant', resource({
    closed: true, finalExpiry: 200, targetGrantId: ownerGrantId,
  }), now, trusted)).toEqual(forbidden);
  for (const endsAt of [199, 200]) {
    expect(authorize(actor(), [{ ...maintenance, endsAt }, otherMaintenance], 'end_grant', closed, now, trusted))
      .toEqual({ ok: false, code: 'grant_does_not_cover_evidence' });
  }
  expect(authorize(actor(), [{ ...maintenance, endsAt: 201 }, otherMaintenance], 'end_grant', closed, now, trusted))
    .toMatchObject({ ok: true, value: { kind: 'maintenance' } });
  expect(authorize(actor(), [maintenance], 'export_participant', closed, 200, trusted)).toEqual(forbidden);
});

function event(overrides: Partial<AuditEventInput> = {}): AuditEventInput {
  return { actorRef: 'act_0123456789abcdef', role: 'internal_admin', action: 'view_publication',
    outcome: 'allowed', engagementRef, targetType: 'publication', targetRef: publicationId, ...overrides };
}

test('keeps engagements and deployment logs independent and rejects a fourth event at capacity', () => {
  const policy = copyPolicy();
  policy.audit.maxEvents = 3;
  policy.reserves = { global: 0, destination: 0, markers: 0 };
  const audit = createAuditLog(policy, counterRandom());
  expect(audit.append(auditSegment, event(), now)).toMatchObject({ ok: true, value: { seq: 1, prevDigest: '0'.repeat(64) } });
  expect(audit.append(otherSegment, event({ engagementRef: 'eng_bbbbbbbbbbbb' }), now))
    .toMatchObject({ ok: true, value: { seq: 1 } });
  expect(audit.append(deploymentSegment, event({ actorRef: anonymous, outcome: 'refused', refusalCode: 'invitation_unusable' }), now))
    .toMatchObject({ ok: true, value: { seq: 1 } });
  const saved = audit.readSegment(auditSegment);
  expect(audit.append(auditSegment, event(), now)).toEqual({ ok: false, code: 'audit_unavailable' });
  expect(audit.readSegment(auditSegment)).toEqual(saved);
  for (const id of [auditSegment, otherSegment, deploymentSegment]) {
    expect(verifyAuditChain(audit.readSegment(id)).consistent).toBe(true);
  }
});

test('rejects nonfinite audit capacity rather than opening an unbounded chain', () => {
  const policy = copyPolicy();
  policy.audit.maxEvents = NaN;
  expect(() => createAuditLog(policy, counterRandom())).toThrow('invalid_policy');
});

test('rejects free text, raw principal IDs and unknown audit keys', () => {
  const audit = createAuditLog(copyPolicy(), counterRandom());
  for (const bad of [event({ actorRef: 'hello world' }), event({ actorRef: adminId }),
    event({ targetRef: '<b>x</b>' }), event({ targetRef: adminId }), event({ correlationRef: adminId }),
    event({ engagementRef: adminId }), { ...event(), explanation: 'no prose' }]) {
    expect(audit.append(auditSegment, bad, now)).toEqual({ ok: false, code: 'audit_unavailable' });
  }
  expect(audit.readSegment(auditSegment)).toEqual([]);
  expect(audit.append(auditSegment, event(), now)).toMatchObject({ ok: true });
});

test('audit admission and verification require enumerable own data fields without reading accessors', () => {
  const audit = createAuditLog(copyPolicy(), counterRandom());
  const getter = jest.fn(() => publicationId);
  const accessor = { ...event(), get targetRef() { return getter(); } };
  const symbol = { ...event(), [Symbol('hidden')]: 'unused' };
  const nonenumerable = Object.defineProperty(event(), 'hidden', { value: 'unused' });
  for (const malformed of [accessor, symbol, nonenumerable]) {
    expect(audit.append(auditSegment, malformed, now)).toEqual({ ok: false, code: 'audit_unavailable' });
  }
  expect(getter).not.toHaveBeenCalled();
  expect(audit.readSegment(auditSegment)).toEqual([]);
  const appended = audit.append(auditSegment, event(), now);
  if (appended.ok === false) throw new Error('expected an admitted audit event');
  const digestGetter = jest.fn(() => appended.value.digest);
  const edited = { ...appended.value, get digest() { return digestGetter(); } };
  for (const malformed of [edited, { ...appended.value, [Symbol('hidden')]: true }]) {
    expect(verifyAuditChain([malformed], appended.value.digest)).toMatchObject({
      consistent: false, firstBadSeq: 1, matchesExpectedHead: false,
    });
  }
  expect(digestGetter).not.toHaveBeenCalled();
});

test('detects edits, reorder, internal gaps and corrupt genesis, and requires a trusted head for omission', () => {
  const audit = createAuditLog(copyPolicy(), counterRandom());
  for (let n = 0; n < 3; n++) expect(audit.append(auditSegment, event(), now + n)).toMatchObject({ ok: true });
  const [first, middle, last] = audit.readSegment(auditSegment);
  if (!first || !middle || !last) throw new Error('expected three events at the source');
  const head = audit.checkpoint(auditSegment).headDigest;
  expect(verifyAuditChain([first, middle, last], head)).toEqual({
    consistent: true, firstBadSeq: null, headDigest: head, matchesExpectedHead: true,
  });
  expect(verifyAuditChain([first, { ...middle, at: '2024-02-01T00:00:00.000Z' }, last]))
    .toMatchObject({ consistent: false, firstBadSeq: 2 });
  expect(verifyAuditChain([middle, first, last])).toMatchObject({ consistent: false, firstBadSeq: 1 });
  expect(verifyAuditChain([first, last])).toMatchObject({ consistent: false, firstBadSeq: 2 });
  expect(verifyAuditChain([{ ...first, prevDigest: 'a'.repeat(64) }, middle, last]))
    .toMatchObject({ consistent: false, firstBadSeq: 1 });
  const { digest: _digest, ...original } = last;
  const rechained = { ...original, seq: 2, prevDigest: first.digest };
  const omitted = [first, { ...rechained, digest: digestCanonical(rechained) }];
  expect(verifyAuditChain(omitted)).toMatchObject({ consistent: true, matchesExpectedHead: null });
  expect(verifyAuditChain(omitted, head)).toMatchObject({ consistent: true, matchesExpectedHead: false });
});

test('clones private aliases and heads without allocating from lookups', () => {
  const audit = createAuditLog(copyPolicy(), counterRandom());
  const actorRef = audit.assignAlias(auditSegment, adminId);
  const deploymentAlias = audit.assignAlias(deploymentSegment, adminId);
  expect(actorRef).toMatch(/^act_[a-f0-9]{16}$/);
  expect(deploymentAlias).toMatch(/^dpa_[a-f0-9]{16}$/);
  expect(audit.append(auditSegment, event({ actorRef }), now)).toMatchObject({ ok: true });
  const original = JSON.stringify(audit.readSegment(auditSegment));
  const checkpoint = audit.checkpoint(auditSegment);
  const clone = audit.clone();
  expect(clone.lookupAlias(auditSegment, adminId)).toBe(actorRef);
  expect(clone.lookupAlias(auditSegment, otherId)).toBeUndefined();
  expect(clone.lookupAlias(auditSegment, otherId)).toBeUndefined();
  expect(clone.assignAlias(auditSegment, otherId)).toBe('act_0000000000000003');
  expect(clone.append(auditSegment, event({ actorRef }), now + 1)).toMatchObject({ ok: true, value: { seq: 2 } });
  expect(clone.checkpoint(auditSegment).count).toBe(2);
  clone.expireSegment(auditSegment);
  expect(clone.lookupAlias(auditSegment, adminId)).toBeUndefined();
  expect(clone.lookupAlias(auditSegment, otherId)).toBeUndefined();
  expect(clone.readSegment(auditSegment)).toEqual([]);
  expect(clone.lookupAlias(deploymentSegment, adminId)).toBe(deploymentAlias);
  expect(audit.lookupAlias(auditSegment, adminId)).toBe(actorRef);
  expect(audit.lookupAlias(auditSegment, otherId)).toBeUndefined();
  expect(audit.checkpoint(auditSegment)).toEqual(checkpoint);
  expect(JSON.stringify(audit.readSegment(auditSegment))).toBe(original);
});

test('projects only own allowed events and exact safe keys across two actors and segments', () => {
  const audit = createAuditLog(copyPolicy(), counterRandom());
  const first = audit.assignAlias(auditSegment, adminId);
  const second = audit.assignAlias(auditSegment, otherId);
  const elsewhere = audit.assignAlias(otherSegment, adminId);
  expect(audit.append(auditSegment, event({ actorRef: first }), now)).toMatchObject({ ok: true });
  expect(audit.append(auditSegment, event({ actorRef: second }), now)).toMatchObject({ ok: true });
  expect(audit.append(auditSegment, event({
    actorRef: first, action: 'invitation_redeemed', outcome: 'refused', refusalCode: 'invitation_unusable',
  }), now)).toMatchObject({ ok: true });
  expect(audit.append(otherSegment, event({ actorRef: elsewhere }), now)).toMatchObject({ ok: true });
  expect(projectActor(audit.readSegment(auditSegment), first)).toEqual([{
    action: 'view_publication', outcome: 'allowed', targetAlias: publicationId, at: new Date(now).toISOString(),
  }]);
  expect(projectActor(audit.readSegment(otherSegment), first)).toEqual([]);
});
