import { createCollaborationCore } from '../../../../src/blueprint/collaboration';
import { assembleCollaborationCore } from '../../../../src/blueprint/collaboration/facade';
import { createAuditLog } from '../../../../src/blueprint/collaboration/audit';
import type { Grant, Result, VerifiedPrincipal } from '../../../../src/blueprint/collaboration/contracts';
import { serializeExport } from '../../../../src/blueprint/collaboration/exports';
import { validatePolicy } from '../../../../src/blueprint/collaboration/policy';
import { hmacHasher, SyntheticIdentityProvider } from '../../../../src/blueprint/collaboration/ports';
import { InMemoryCollaborationStore, transact, type CollaborationContext } from '../../../../src/blueprint/collaboration/store';
import { projectBaseline } from '../../../../src/blueprint/engagement/packages/projection';
import { emptyEngagement, hex, T0 } from '../engagement/fixtures';
import { freeze } from '../engagement/freeze';
import { copyPolicy, counterRandom, fixedClock, readWithCorruptPublication, TEST_KEY } from './fixtures';

const firstRef = 'eng_aaaaaaaaaaaa';
const secondRef = 'eng_bbbbbbbbbbbb';
const adminRef = 'prn_0000000000000001';
const firstCustomerRef = 'prn_aaaaaaaaaaaaaaaa';
const secondCustomerRef = 'prn_bbbbbbbbbbbbbbbb';
const assertion = { synthetic: true, kind: 'internal', identifier: 'admin@example.test' };
const common = { requiredResidency: 'synthetic-region', retentionClass: 'ordinary' };
const noAccess = { ok: false, code: 'not_found_or_forbidden' };
const auditUnavailable = { ok: false, code: 'audit_unavailable' };

function success<T>(result: Result<T>): T {
  if (result.ok === false) throw new Error('expected success, got ' + result.code);
  return result.value;
}

function fixture(maxEvents?: number) {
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
  const authority = Object.freeze({ deploymentAdmins: Object.freeze([adminRef]) });
  const ctx: CollaborationContext = { store, clock, random, identity, policy, authority };
  const core = assembleCollaborationCore({ clock, random, hasher, identity, deploymentAdmins: authority.deploymentAdmins }, supplied, store);
  const principal = (principalId: string, alias: string, kind: VerifiedPrincipal['kind']): VerifiedPrincipal => ({
    principalId, kind, identifierDigest: hasher.digest(alias), assurance: 'synthetic',
  });
  const admin = principal(adminRef, 'admin@example.test', 'internal');
  const first = principal(firstCustomerRef, 'first@example.test', 'customer');
  const second = principal(secondCustomerRef, 'second@example.invalid', 'customer');
  return { ctx, core, clock, store, admin, first, second };
}

function projection(alias: string) {
  const { baseline } = freeze(emptyEngagement(), { newId: prefix => prefix + '_' + hex(5000), now: () => T0 });
  return projectBaseline({ ...baseline, externalRef: alias }, 'external_review');
}

function seed(ctx: CollaborationContext, actor: VerifiedPrincipal, grantId: string,
  registrationId: string, engagementRef: string, publicationId: string) {
  success(transact(ctx, draft => {
    const { principalId, identifierDigest, kind } = actor;
    draft.identities.set(identifierDigest, { principalId, identifierDigest, kind });
    const grant: Grant = {
      grantId, registrationId, engagementRef, principalId, role: 'customer_reviewer', mode: 'active',
      publicationIds: [publicationId], createdAt: ctx.clock.now(), endsAt: Date.parse('2030-06-17T00:00:00.000Z'),
    };
    draft.grants.set(grantId, grant);
    return { ok: true, value: undefined };
  }));
}

test('audit and export refuse without policy before consulting any dependencies', () => {
  const read = jest.fn(() => { throw new Error('unexpected dependency read'); });
  const core = createCollaborationCore(new Proxy({}, { get: read, ownKeys: read, getOwnPropertyDescriptor: read }));
  const actor: VerifiedPrincipal = { principalId: adminRef, identifierDigest: 'a'.repeat(64), kind: 'internal', assurance: 'synthetic' };
  expect(core.readAudit(actor, firstRef)).toEqual({ ok: false, code: 'policy_unavailable' });
  expect(core.exportEngagement(actor, firstRef)).toEqual({ ok: false, code: 'policy_unavailable' });
  expect(read).not.toHaveBeenCalled();
});

test('emits an exact labeled engagement export and exposes only each customer’s own safe audit rows', () => {
  const { core, ctx, store, admin, first, second, clock } = fixture();
  const a = success(core.registerEngagement(assertion, { ...common, engagementRef: firstRef, plannedClose: '2024-06-15' }));
  const b = success(core.registerEngagement(assertion, { ...common, engagementRef: secondRef, plannedClose: '2024-06-15' }));
  const publicationA = success(core.publishProjection(admin, firstRef, projection('x-aaaaaaaaaaaa')));
  const publicationB = success(core.publishProjection(admin, secondRef, projection('x-bbbbbbbbbbbb')));
  seed(ctx, first, 'grt_aaaaaaaaaaaaaaaa', a.registrationId, firstRef, publicationA.publicationId);
  seed(ctx, second, 'grt_bbbbbbbbbbbbbbbb', a.registrationId, firstRef, publicationA.publicationId);
  seed(ctx, first, 'grt_cccccccccccccccc', b.registrationId, secondRef, publicationB.publicationId);
  const firstViewAt = new Date(clock.now()).toISOString();
  success(core.readPublication(first, publicationA.publicationId));
  clock.advance(1);
  const secondViewAt = new Date(clock.now()).toISOString();
  success(core.readPublication(second, publicationA.publicationId));
  success(core.readPublication(first, publicationB.publicationId));
  success(transact(ctx, draft => {
    const actorRef = draft.audit.assignAlias(a.registrationId, first.principalId);
    const logged = draft.audit.append(a.registrationId, {
      actorRef, action: 'invitation_redeemed', outcome: 'refused', refusalCode: 'invitation_unusable',
      reason: 'identity_mismatch', targetRef: 'inv_aaaaaaaaaaaaaaaa', targetType: 'invitation',
      correlationRef: 'evt_aaaaaaaaaaaaaaaa', engagementRef: firstRef,
    }, clock.now());
    return logged.ok === true ? { ok: true, value: undefined } : logged;
  }));
  const own = success(core.readAudit(first, firstRef));
  expect(own).toEqual([{
    action: 'view_publication', outcome: 'allowed', at: firstViewAt,
    targetAlias: publicationA.publicationId,
  }]);
  expect(success(core.readAudit(second, firstRef))).toEqual([{ ...own[0], at: secondViewAt }]);
  expect(success(core.readAudit(first, secondRef)).map(row => row.targetAlias)).toEqual([publicationB.publicationId]);
  expect(core.readAudit(second, secondRef)).toEqual(noAccess);
  expect(core.exportEngagement(first, firstRef)).toEqual(noAccess);
  const knownKeys = ['action', 'actorAlias', 'at', 'outcome', 'reason', 'refusalCode', 'targetAlias', 'targetType'];
  const staff = success(core.readAudit(admin, firstRef)).find(row => row.action === 'invitation_redeemed');
  expect(Object.keys(staff ?? {}).sort()).toEqual(knownKeys);
  expect(staff).toMatchObject({ reason: 'identity_mismatch', refusalCode: 'invitation_unusable' });
  const access = jest.fn(() => first.kind);
  const accessor = { ...first, get kind() { return access(); } };
  expect(core.readAudit(accessor, firstRef)).toEqual(noAccess);
  expect(access).not.toHaveBeenCalled();

  const exportA = success(core.exportEngagement(admin, firstRef));
  expect(Object.keys(exportA).sort()).toEqual(['payload', 'policy', 'rehearsalOnly']);
  expect(Object.keys(exportA.payload).sort()).toEqual([
    'audit', 'closedAt', 'engagementRef', 'finalExpiry', 'legalHold', 'publications', 'registeredAt', 'registrationId',
  ]);
  expect(exportA.payload.publications.map(row => row.publicationId)).toEqual([publicationA.publicationId]);
  expect(Object.keys(exportA.payload.publications[0] ?? {}).sort()).toEqual([
    'audienceDigest', 'baselineExternalRef', 'model', 'publicationId', 'publishedAt',
  ]);
  const exportedRefusal = exportA.payload.audit.find(row => row.action === 'invitation_redeemed');
  expect(Object.keys(exportedRefusal ?? {}).sort()).toEqual(knownKeys.filter(key => key !== 'reason' && key !== 'refusalCode'));
  const serialized = serializeExport(exportA);
  expect(JSON.parse(serialized)).toEqual(exportA);
  expect(serialized).toContain('synthetic_rehearsal_unapproved');
  expect(Object.isFrozen(exportA.payload.publications)).toBe(true);
  for (const secret of [adminRef, firstCustomerRef, secondCustomerRef, first.identifierDigest, 'prevDigest', 'correlationRef']) {
    expect(serialized).not.toContain(secret);
  }
  const events = store.readSnapshot().audit.readSegment(a.registrationId);
  expect(events.at(-1)).toMatchObject({ action: 'export_engagement', targetRef: firstRef, outcome: 'allowed' });
});

test('withholds reads and exports when audit cannot commit', () => {
  const { core, store, admin } = fixture(1);
  const record = success(core.registerEngagement(assertion, { ...common, engagementRef: firstRef, plannedClose: '2024-06-15' }));
  const before = store.readSnapshot();
  expect(core.readAudit(admin, firstRef)).toEqual(auditUnavailable);
  expect(core.exportEngagement(admin, firstRef)).toEqual(auditUnavailable);
  const after = store.readSnapshot();
  for (const segment of [record.registrationId, before.deploymentSegment]) {
    expect(after.audit.readSegment(segment)).toEqual(before.audit.readSegment(segment));
    expect(after.audit.lookupAlias(segment, adminRef)).toBe(before.audit.lookupAlias(segment, adminRef));
  }
  expect(after.registrations).toEqual(before.registrations);
  expect(after.publications).toEqual(before.publications);
});

test('rejects and audits a tampered publication during export, while exhausted audit withholds its detail', () => {
  for (const maxEvents of [undefined, 2]) {
    const { core, store, admin } = fixture(maxEvents);
    const record = success(core.registerEngagement(assertion, { ...common, engagementRef: firstRef, plannedClose: '2024-06-15' }));
    const item = success(core.publishProjection(admin, firstRef, projection('x-aaaaaaaaaaaa')));
    const before = store.readSnapshot();
    const expected = maxEvents === undefined ? { ok: false, code: 'publication_integrity' } : auditUnavailable;
    const output = readWithCorruptPublication(store, item.publicationId,
      row => ({ ...row, model: { ...row.model, title: 'tampered export projection' } }),
      () => core.exportEngagement(admin, firstRef));
    expect(output).toEqual(expected);
    const after = store.readSnapshot();
    expect(after.publications).toEqual(before.publications);
    const segment = record.registrationId;
    if (maxEvents === undefined) {
      expect(after.audit.readSegment(segment).at(-1)).toMatchObject({
        action: 'export_engagement', outcome: 'refused', refusalCode: 'publication_integrity', targetRef: item.publicationId,
      });
    } else {
      expect(after.audit.readSegment(segment)).toEqual(before.audit.readSegment(segment));
    }
  }
});

test('does not serialize an envelope with a missing rehearsal label', () => {
  expect(() => Reflect.apply(serializeExport, undefined, [{ policy: 'ordinary', rehearsalOnly: false, payload: {} }]))
    .toThrow('invalid_rehearsal_export');
});

test.each([
  ['2024-06-15', '2024-05-15T12:00:00.000Z', '2030-05-15T12:00:00.000Z', '2030-06-16T00:00:00.000Z'],
  ['2024-06-15', '2024-06-15T23:59:59.999Z', '2030-06-15T23:59:59.999Z', '2030-06-16T00:00:00.000Z'],
  ['2024-02-29', '2024-02-29T12:00:00.000Z', '2030-03-01T12:00:00.000Z', '2030-03-02T00:00:00.000Z'],
  ['2024-02-29', '2024-03-01T12:00:00.000Z', '2030-03-01T12:00:00.000Z', '2030-03-02T00:00:00.000Z'],
])('closes planned %s at %s with a grant covering the stored actual deadline', (plannedClose, close, expiry, endsAt) => {
  const { core, store, admin, clock } = fixture();
  success(core.registerEngagement(assertion, { ...common, engagementRef: firstRef, plannedClose }));
  clock.advance(Date.parse(close) - clock.now());
  success(core.closeEngagement(admin, firstRef));
  const state = store.readSnapshot();
  const registration = state.registrations.get(firstRef);
  expect(registration).toMatchObject({ closedAt: Date.parse(close), finalExpiry: Date.parse(expiry) });
  const grant = [...state.grants.values()][0];
  expect(grant).toMatchObject({ mode: 'maintenance', endsAt: Date.parse(endsAt) });
  expect(grant?.endsAt).toBeGreaterThan(Date.parse(expiry));
  const exported = success(core.exportEngagement(admin, firstRef));
  expect(exported.payload.finalExpiry).toBe(Date.parse(expiry));
});

test.each(['2024-06-16T00:00:00.000Z', '2024-06-16T12:00:00.000Z'])('refuses ordinary next-day close at %s unchanged', close => {
  const { core, admin, clock, store } = fixture();
  const registration = success(core.registerEngagement(assertion, {
    ...common, engagementRef: firstRef, plannedClose: '2024-06-15',
  }));
  clock.advance(Date.parse(close) - clock.now());
  const before = store.readSnapshot();
  expect(core.closeEngagement(admin, firstRef)).toEqual({ ok: false, code: 'grant_does_not_cover_evidence' });
  const after = store.readSnapshot();
  expect(after.registrations).toEqual(before.registrations);
  expect(after.grants).toEqual(before.grants);
  expect(after.identities).toEqual(before.identities);
  expect(after.audit.readSegment(registration.registrationId)).toEqual(before.audit.readSegment(registration.registrationId));
});
