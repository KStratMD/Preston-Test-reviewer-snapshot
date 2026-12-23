import { createCollaborationCore } from '../../../../src/blueprint/collaboration';
import { createAuditLog, verifyAuditChain } from '../../../../src/blueprint/collaboration/audit';
import type { EngagementRegistration, Result, Role, VerifiedPrincipal } from '../../../../src/blueprint/collaboration/contracts';
import { assembleCollaborationCore } from '../../../../src/blueprint/collaboration/facade';
import type { CollaborationPolicy } from '../../../../src/blueprint/collaboration/policy';
import { hmacHasher, SyntheticIdentityProvider } from '../../../../src/blueprint/collaboration/ports';
import { InMemoryCollaborationStore } from '../../../../src/blueprint/collaboration/store';
import { copyPolicy, counterRandom, fixedClock, retirementState, TEST_KEY } from './fixtures';

const day = 86_400_000;
const start = Date.parse('2024-01-19T12:00:00.000Z');
const refs = ['eng_aaaaaaaaaaaa', 'eng_bbbbbbbbbbbb', 'eng_cccccccccccc'] as const;
const adminId = 'prn_0000000000000001';
const assertion = { synthetic: true, kind: 'internal', identifier: 'admin@example.test' } as const;
const denied = { ok: false, code: 'not_found_or_forbidden' };
const unavailable = { ok: false, code: 'audit_unavailable' };

function ok<T>(result: Result<T>): T {
  if (result.ok === false) throw new Error('expected fixture success, got ' + result.code);
  return result.value;
}

function setup(tune: (policy: CollaborationPolicy) => void = () => undefined, mutate = false) {
  const policy = copyPolicy();
  tune(policy);
  const clock = fixedClock(start);
  const sequence = counterRandom();
  const forced: Buffer[] = [];
  const drawIds = (...references: string[]) => forced.push(...references.map(reference => Buffer.from(reference.split('_')[1], 'hex')));
  const random = { bytes: (size: number) => (size === 8 ? forced.shift() : undefined) ?? sequence.bytes(size) };
  const hasher = hmacHasher(TEST_KEY);
  const store = new InMemoryCollaborationStore(createAuditLog(policy, random));
  const identity = new SyntheticIdentityProvider(hasher, random, () => store.readIdentitySnapshot());
  const core = assembleCollaborationCore({ clock, random, hasher, identity, deploymentAdmins: [adminId] }, policy, store);
  if (mutate) Object.assign(policy.reserves, { global: 0, destination: 0, markers: 0 });
  const registerInput = (engagementRef: string, plannedClose = '2024-03-30') => ({
    engagementRef, plannedClose, requiredResidency: 'synthetic-region', retentionClass: 'ordinary',
  });
  const register = (engagementRef: string, plannedClose?: string) => ok(core.registerEngagement(assertion, registerInput(engagementRef, plannedClose)));
  const admin = () => ok(identity.verify(assertion)).principal;
  function issue(name: string, role: Role, engagementRef: string) {
    const person = { synthetic: true, kind: role.startsWith('internal_') ? 'internal' : 'customer', identifier: name + '@example.test' };
    const issued = ok(core.issueInvitation(admin(), { engagementRef, role, identifier: person.identifier }));
    return { person, issued };
  }
  const at = (time: number) => clock.advance(time - clock.now());
  const active = () => store.readSnapshot().deploymentSegment;
  const invite = (name: string, role: Role, ref: string) => {
    const { person, issued } = issue(name, role, ref);
    const grant = ok(core.redeemInvitation(issued.token, person));
    return { grant, actor: ok(identity.verify(person)).principal };
  };
  return { core, auditCapacity: policy.audit.maxEvents, admin, store, clock, at, register, registerInput, issue, invite, active, drawIds };
}

type Fixture = ReturnType<typeof setup>;

function fillOrdinaryAudit(fixture: Fixture, record: EngagementRegistration): number {
  return ok(fixture.store.transact(draft => {
    let count = 0;
    for (; count < fixture.auditCapacity; count++) {
      const append = draft.audit.append(record.registrationId, { actorRef: 'anonymous_unverified',
        action: 'read_audit', outcome: 'allowed', engagementRef: record.engagementRef, targetType: 'registration',
        targetRef: record.registrationId }, fixture.clock.now());
      if (append.ok === false) break;
    }
    return { ok: true, value: count };
  }));
}

type Step = 'clear_hold' | 'retire_engagement_1' | 'retire_engagement_2' | 'retire_deployment';

function runStaged(global: number, destination: number, markers: number, mutate = false) {
  const fixture = setup(policy => {
    policy.audit.maxEvents = 64;
    policy.reserves = { global, destination, markers };
  }, mutate);
  const { core, store, register, admin, at, active } = fixture;
  const first = register(refs[0]);
  const actor = admin();
  const source = active();
  ok(core.setLegalHold(actor, refs[0], true));
  at(start + 31 * day);
  const second = register(refs[1]);
  const third = register(refs[2]);
  ok(core.closeEngagement(actor, refs[0]));
  ok(core.closeEngagement(actor, refs[1]));
  at(Date.parse('2030-02-19T12:00:00.000Z'));
  const segments = [source, active(), first.registrationId, second.registrationId, third.registrationId];
  const snapshot = () => retirementState(store, segments, [actor.principalId]);
  const operations: [Step, () => Result<unknown>][] = [
    ['clear_hold', () => core.setLegalHold(actor, refs[0], false)],
    ['retire_engagement_1', () => core.applyRetention(actor, refs[0])],
    ['retire_engagement_2', () => core.applyRetention(actor, refs[1])],
    ['retire_deployment', () => core.retireDeploymentSegment(actor, source)],
  ];
  let totalFilled = fillOrdinaryAudit(fixture, third);
  const ordinaryRefused = core.readAudit(actor, refs[2]);
  for (const [step, operation] of operations) {
    const beforeRefusedStep = snapshot();
    const result = operation();
    if (result.ok === false) return { ok: false as const, step, code: result.code, beforeRefusedStep, after: snapshot(), ordinaryRefused };
    if (step !== 'retire_deployment') totalFilled += fillOrdinaryAudit(fixture, third);
  }
  const state = store.readSnapshot();
  return { ok: true as const, source, state, first, second, third, ordinaryRefused, totalFilled };
}

test('deployment retirement refuses before reading any dependency or decoding a request without policy', () => {
  const read = jest.fn(() => { throw new Error('unexpected dependency access'); });
  const core = createCollaborationCore(new Proxy({}, { get: read, ownKeys: read, getOwnPropertyDescriptor: read }));
  const actor: VerifiedPrincipal = { kind: 'internal', assurance: 'synthetic', principalId: adminId, identifierDigest: '0'.repeat(64) };
  expect(core.retireDeploymentSegment(actor, 'invalid')).toEqual({ ok: false, code: 'policy_unavailable' });
  expect(read).not.toHaveBeenCalled();
});

test.each([false, true])('consumes exactly 6/5/2 reserves with caller mutation=%s', mutate => {
  const result = runStaged(6, 5, 2, mutate);
  expect(result.ok).toBe(true);
  if (result.ok === false) throw new Error('unexpected workload refusal at ' + result.step);
  expect(result.ordinaryRefused).toEqual(unavailable);
  expect(result.totalFilled).toBe(55);
  const { state, source, first, second, third } = result;
  expect(state.audit.reserveUse(state.deploymentSegment)).toEqual({ global: 6, destination: 5 });
  expect(state.retirementMarkerUses).toBe(2);
  expect(state.registrations.get(third.engagementRef)).toEqual(third);
  expect([...state.retentionCheckpoints.keys()]).toEqual([first.registrationId, second.registrationId]);
  const final = state.audit.readSegment(state.deploymentSegment);
  expect(final.slice(-5).map(event => event.action)).toEqual([
    'retention_checkpoint', 'engagement_retired', 'retention_checkpoint', 'engagement_retired', 'deployment_segment_retired',
  ]);
  expect(final.at(-1)?.targetRef).toBe(source);
  expect(state.audit.readSegment(source)).toEqual([]);
  expect(verifyAuditChain(final).consistent).toBe(true);
});

test.each([
  [5, 5, 2, 'retire_deployment'],
  [6, 4, 2, 'retire_deployment'],
  [6, 5, 1, 'retire_engagement_2'],
] as const)('reserves %i/%i/%i refuse exactly at %s and leave all indexes and chains unchanged', (global, destination, markers, step) => {
  const result = runStaged(global, destination, markers);
  expect(result.ok).toBe(false);
  if (result.ok === true) throw new Error('expected a staged refusal');
  expect(result.ordinaryRefused).toEqual(unavailable);
  expect(result).toMatchObject({ step, code: 'audit_unavailable' });
  expect(result.after).toBe(result.beforeRefusedStep);
});

test('an idle rollover closes the prior segment at 30 days with a new destination and a separate actor alias', () => {
  const { core, at, store, register, admin, active } = setup();
  register(refs[0]);
  const actor = admin();
  const first = active();
  const alias = store.readSnapshot().audit.lookupAlias(first, actor.principalId);
  at(start + 30 * day - 1);
  expect(core.redeemInvitation('unknown', {})).toEqual({ ok: false, code: 'invitation_unusable' });
  expect(active()).toBe(first);
  at(start + 30 * day);
  register(refs[1]);
  const snapshot = store.readSnapshot();
  expect(snapshot.deploymentSegment).not.toBe(first);
  expect(snapshot.audit.deploymentSegments()).toContainEqual({ id: first, openedAt: start, closedAt: start + 30 * day });
  expect(snapshot.audit.deploymentSegments()).toContainEqual({ id: snapshot.deploymentSegment, openedAt: start + 30 * day, closedAt: null });
  expect(snapshot.audit.lookupAlias(snapshot.deploymentSegment, actor.principalId)).not.toBe(alias);
  expect(snapshot.audit.reserveUse(snapshot.deploymentSegment).destination).toBe(0);
});

function fillDeployment(fixture: Fixture, record: EngagementRegistration, reserved: number, ordinary = 495): Result<number> {
  const at = fixture.clock.now();
  return fixture.store.transact(draft => {
    const segment = draft.deploymentSegment;
    const base = { actorRef: 'anonymous_unverified', outcome: 'allowed', targetType: 'registration',
      targetRef: record.registrationId, engagementRef: record.engagementRef } as const;
    while (draft.audit.checkpoint(segment).count < ordinary) {
      const appended = draft.audit.append(segment, { ...base, action: 'register_engagement' }, at);
      if (appended.ok === false) return appended;
    }
    if (ordinary === 495) {
      const blocked = draft.audit.append(segment, { ...base, action: 'register_engagement' }, at);
      if (blocked.ok === true) return { ok: true, value: -1 };
    }
    const source = draft.audit.checkpoint(record.registrationId);
    for (let index = 0; index < reserved; index++) {
      const appended = draft.audit.appendReserved(segment, { ...base, action: 'retention_checkpoint', count: source.count,
        sourceHeadDigest: source.headDigest }, at);
      if (appended.ok === false) return appended;
    }
    return { ok: true, value: draft.audit.checkpoint(segment).count };
  });
}

test('500 events roll the deployment chain before day 30 and general writes cannot consume its five reserved slots', () => {
  const fixture = setup();
  const { active, store, register, at } = fixture;
  const first = register(refs[0]);
  const firstSegment = active();
  expect(fillDeployment(fixture, first, 5)).toEqual({ ok: true, value: 500 });
  at(start + 1);
  const next = register(refs[1]);
  const snapshot = store.readSnapshot();
  expect(snapshot.deploymentSegment).not.toBe(firstSegment);
  expect(snapshot.audit.checkpoint(firstSegment).count).toBe(500);
  expect(snapshot.audit.readSegment(snapshot.deploymentSegment)).toMatchObject([{ seq: 1, targetRef: next.registrationId }]);
  expect(snapshot.audit.reserveUse(snapshot.deploymentSegment)).toEqual({ global: 5, destination: 0 });
});

test('ordinary pressure advances deployment logging before using any of the reserved destination slots', () => {
  const fixture = setup();
  const { core, register, store, active, at } = fixture;
  const record = register(refs[0]);
  const first = active();
  expect(fillDeployment(fixture, record, 0)).toEqual({ ok: true, value: 495 });
  at(start + 1);
  expect(core.redeemInvitation('unknown', {})).toEqual({ ok: false, code: 'invitation_unusable' });
  expect(active()).not.toBe(first);
  expect(store.readSnapshot().audit.checkpoint(first).count).toBe(495);
  expect(store.readSnapshot().audit.reserveUse(active())).toEqual({ global: 0, destination: 0 });
});

test('repeated hold releases with ordinary space do not drain the independent retirement reserve', () => {
  const { core, register, admin, store, active } = setup();
  register(refs[0]);
  const actor = admin();
  for (let index = 0; index < 6; index++) {
    ok(core.setLegalHold(actor, refs[0], true));
    ok(core.setLegalHold(actor, refs[0], false));
  }
  expect(store.readSnapshot().audit.reserveUse(active())).toEqual({ global: 0, destination: 0 });
});

test('the same retained chain cannot spend two reserved hold releases', () => {
  const fixture = setup(policy => { policy.audit.maxEvents = 64; });
  const { core, register, admin, at, store, active } = fixture;
  const held = register(refs[0]);
  const expired = register(refs[1]);
  const carrier = register(refs[2]);
  const actor = admin();
  ok(core.setLegalHold(actor, refs[0], true));
  ok(core.closeEngagement(actor, refs[1]));
  at(Date.parse('2030-01-19T12:00:00.000Z'));
  expect(fillOrdinaryAudit(fixture, carrier)).toBeGreaterThan(0);
  ok(core.setLegalHold(actor, refs[0], false));
  expect(store.readSnapshot().audit.reserveUse(active()).global).toBe(1);
  ok(core.applyRetention(actor, refs[1]));
  ok(core.setLegalHold(actor, refs[0], true));
  const snapshot = () => retirementState(store, [held.registrationId, expired.registrationId, carrier.registrationId, active()],
    [actor.principalId]);
  const before = snapshot();
  expect(core.setLegalHold(actor, refs[0], false)).toEqual(unavailable);
  expect(snapshot()).toBe(before);
});

test('an out-of-order last event does not backdate the deployment segment close', () => {
  const fixture = setup();
  const { active, store, register, at } = fixture;
  const first = register(refs[0]);
  const firstSegment = active();
  at(start + 2000);
  expect(fillDeployment(fixture, first, 4)).toEqual({ ok: true, value: 499 });
  at(start + 1000);
  ok(store.transact(draft => {
    const source = draft.audit.checkpoint(first.registrationId);
    return draft.audit.appendReserved(firstSegment, { actorRef: 'anonymous_unverified', outcome: 'allowed',
      action: 'retention_checkpoint', targetType: 'registration', targetRef: first.registrationId, count: source.count,
      sourceHeadDigest: source.headDigest }, fixture.clock.now());
  }));
  at(start + 2001);
  register(refs[1]);
  expect(store.readSnapshot().audit.deploymentSegments().find(segment => segment.id === firstSegment)?.closedAt).toBe(start + 2000);
});

test('an almost-full open destination cannot roll midway through a two-event retirement', () => {
  const fixture = setup();
  const { core, at, register, admin, active, store } = fixture;
  const record = register(refs[0]);
  const actor = admin();
  ok(core.closeEngagement(actor, refs[0]));
  const due = Date.parse('2030-01-19T12:00:00.000Z');
  at(due - 1);
  expect(core.redeemInvitation('unknown', {})).toEqual({ ok: false, code: 'invitation_unusable' });
  const current = active();
  expect(fillDeployment(fixture, record, 4)).toEqual({ ok: true, value: 499 });
  const state = () => retirementState(store, [record.registrationId, current], [actor.principalId]);
  at(due);
  const before = state();
  expect(core.applyRetention(actor, refs[0])).toEqual(unavailable);
  expect(state()).toBe(before);
});

test('a full destination reserve refuses deployment-segment retirement with free global reserve and no rollover due', () => {
  const fixture = setup(policy => { policy.reserves.global = 8; });
  const { core, register, at, admin, active, store } = fixture;
  const old = register(refs[0], '2026-03-30');
  const first = active();
  at(start + 31 * day);
  const other = register(refs[1], '2026-03-30');
  const actor = admin();
  at(start + 2400 * day);
  expect(core.redeemInvitation('unknown', {})).toEqual({ ok: false, code: 'invitation_unusable' });
  const destination = active();
  expect(fillDeployment(fixture, other, 5, 494)).toEqual({ ok: true, value: 499 });
  expect(store.readSnapshot().audit.reserveUse(destination)).toEqual({ global: 5, destination: 5 });
  const snapshot = () => retirementState(store, [first, destination, old.registrationId, other.registrationId], [actor.principalId]);
  const before = snapshot();
  expect(core.retireDeploymentSegment(actor, first)).toEqual(unavailable);
  expect(snapshot()).toBe(before);
});

test('RF4 holds pin every segment referencing the registration and retirement goes into the then-open segment', () => {
  const { core, at, register, admin, store, active } = setup();
  const held = register(refs[0], '2026-03-30');
  const actor = admin();
  const first = active();
  ok(core.setLegalHold(actor, held.engagementRef, true));
  at(start + 31 * day);
  register(refs[1], '2026-03-30');
  const successor = active();
  at(start + 62 * day);
  register(refs[2], '2026-03-30');
  const third = active();
  at(start + 2400 * day);
  expect(core.redeemInvitation('unknown', {})).toEqual({ ok: false, code: 'invitation_unusable' });
  const open = active();
  expect(new Set([first, successor, third, open]).size).toBe(4);
  const state = () => retirementState(store, [first, successor, third, open, held.registrationId], [actor.principalId]);
  const unchanged = state();
  expect(core.retireDeploymentSegment(actor, first)).toEqual({ ok: false, code: 'legal_hold' });
  expect(state()).toBe(unchanged);
  ok(core.retireDeploymentSegment(actor, successor));
  ok(core.setLegalHold(actor, held.engagementRef, false));
  const receipt = ok(core.retireDeploymentSegment(actor, first));
  expect(receipt.segmentId).toBe(first);
  const after = store.readSnapshot();
  expect(after.audit.readSegment(open).at(-1)).toMatchObject({ action: 'deployment_segment_retired', targetRef: first });
  expect(after.audit.readSegment(successor)).toEqual([]);
  expect(after.audit.lookupAlias(first, actor.principalId)).toBeUndefined();
  expect(after.retentionCheckpoints.size).toBe(0);
});

test.each([-1, 0, 1])('closed deployment history retires at 2,191 days with offset %i ms', offset => {
  const { core, at, register, invite, admin, store, active } = setup();
  register(refs[0], '2026-03-30');
  const source = active();
  const ordinaryAdmin = invite('unconfigured', 'internal_admin', refs[0]).actor;
  at(start + 30 * day);
  register(refs[1], '2026-03-30');
  const closedAt = start + 30 * day;
  at(closedAt + 2191 * day + offset);
  const actor = admin();
  expect(core.retireDeploymentSegment(ordinaryAdmin, source)).toEqual(denied);
  const result = core.retireDeploymentSegment(actor, source);
  if (offset < 0) {
    expect(result).toEqual(denied);
    expect(store.readSnapshot().audit.checkpoint(source).count).toBeGreaterThan(0);
  } else {
    expect(ok(result)).toMatchObject({ segmentId: source, closedAt, retiredAt: closedAt + 2191 * day + offset });
    expect(store.readSnapshot().audit.deploymentSegments().some(segment => segment.id === source)).toBe(false);
  }
});

test('expired markers and digest checkpoints cannot restore retired history or reuse a registration generation', () => {
  const { core, at, register, invite, issue, registerInput, admin, store } = setup();
  const old = register(refs[0]);
  const actor = admin();
  const customer = invite('former', 'customer_reviewer', refs[0]);
  const pending = issue('pending', 'customer_reviewer', refs[0]);
  ok(core.closeEngagement(actor, refs[0]));
  const retiredAt = Date.parse('2030-01-19T12:00:00.000Z');
  at(retiredAt);
  ok(core.applyRetention(actor, refs[0]));
  const expiresAt = retiredAt + 2191 * day;
  expect(store.readSnapshot().retentionCheckpoints.get(old.registrationId)?.expiresAt).toBe(expiresAt);
  at(expiresAt - 1);
  expect(core.registerEngagement(assertion, registerInput(refs[0], '2040-01-30'))).toEqual(denied);
  at(expiresAt);
  const preRegister = store.readSnapshot();
  expect(core.readAudit(actor, refs[0])).toEqual(denied);
  expect(store.readSnapshot().audit.readSegment(preRegister.deploymentSegment)).toEqual(preRegister.audit.readSegment(preRegister.deploymentSegment));
  const freshResult = core.registerEngagement(assertion, registerInput(refs[0], '2040-01-30'));
  expect(freshResult.ok).toBe(true);
  const fresh = ok(freshResult);
  expect(fresh.generation).toBeGreaterThan(old.generation);
  expect(fresh.registrationId).not.toBe(old.registrationId);
  expect(store.readSnapshot().retiredRegistrations.has(refs[0])).toBe(false);
  expect(store.readSnapshot().retentionCheckpoints.has(old.registrationId)).toBe(false);
  expect(core.readAudit(customer.actor, refs[0])).toEqual(denied);
  expect(core.redeemInvitation(pending.issued.token, pending.person)).toEqual({ ok: false, code: 'invitation_unusable' });
  expect(store.readSnapshot().grants.has(customer.grant.grantId)).toBe(false);
});

test('a read observing a marker expiry cannot resurrect the retired record after a backwards clock change', () => {
  const { core, at, register, admin, store, active } = setup();
  const old = register(refs[0]);
  const actor = admin();
  ok(core.closeEngagement(actor, refs[0]));
  const deadline = Date.parse('2030-01-19T12:00:00.000Z');
  at(deadline);
  ok(core.applyRetention(actor, refs[0]));
  const markerExpiry = deadline + 2191 * day;
  const head = store.readSnapshot().audit.checkpoint(active()).headDigest;
  at(markerExpiry);
  expect(core.readAudit(actor, refs[0])).toEqual(denied);
  expect(store.readSnapshot().retiredRegistrations.has(refs[0])).toBe(false);
  expect(store.readSnapshot().retentionCheckpoints.has(old.registrationId)).toBe(false);
  at(markerExpiry - 1);
  expect(core.readAudit(actor, refs[0])).toEqual(denied);
  expect(store.readSnapshot().audit.checkpoint(active()).headDigest).toBe(head);
});

test('a repeated random draw cannot reuse retired registration or grant references', () => {
  const { core, at, register, registerInput, drawIds, admin, store } = setup();
  const old = register(refs[0]);
  const actor = admin();
  const grant = store.readSnapshot().registrationGrants.get(old.registrationId);
  if (!grant) throw new Error('original grant missing');
  ok(core.closeEngagement(actor, refs[0]));
  at(Date.parse('2030-01-19T12:00:00.000Z'));
  ok(core.applyRetention(actor, refs[0]));
  const input = registerInput(refs[1], '2040-01-30');
  drawIds(old.registrationId, 'grt_fffffffffffffff0');
  expect(core.registerEngagement(assertion, input)).toEqual({ ok: false, code: 'bounds_exceeded' });
  drawIds('reg_fffffffffffffff1', grant);
  expect(core.registerEngagement(assertion, input)).toEqual({ ok: false, code: 'bounds_exceeded' });
  expect(store.readSnapshot().grants.has(grant)).toBe(false);
  expect(register(refs[1], '2040-01-30').generation).toBeGreaterThan(old.generation);
});
