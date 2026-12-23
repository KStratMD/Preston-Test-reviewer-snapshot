import { createCollaborationCore } from '../../../../src/blueprint/collaboration';
import type { AuthorizedDecisionEvent, DecisionEvent, DecisionInput } from '../../../../src/blueprint/collaboration/acceptance';
import { createAuditLog } from '../../../../src/blueprint/collaboration/audit';
import type { Result, Role, VerifiedPrincipal } from '../../../../src/blueprint/collaboration/contracts';
import { assembleCollaborationCore } from '../../../../src/blueprint/collaboration/facade';
import { validatePolicy } from '../../../../src/blueprint/collaboration/policy';
import { hmacHasher, SyntheticIdentityProvider } from '../../../../src/blueprint/collaboration/ports';
import { InMemoryCollaborationStore } from '../../../../src/blueprint/collaboration/store';
import { digestCanonical } from '../../../../src/blueprint/engagement/canonical';
import { projectBaseline } from '../../../../src/blueprint/engagement/packages/projection';
import { emptyEngagement, hex, T0 } from '../engagement/fixtures';
import { freeze } from '../engagement/freeze';
import { copyPolicy, counterRandom, fixedClock, TEST_KEY } from './fixtures';

const adminId = 'prn_0000000000000001';
const engagementRef = 'eng_aaaaaaaaaaaa';
const otherEngagementRef = 'eng_bbbbbbbbbbbb';
const assertion = { synthetic: true, kind: 'internal', identifier: 'admin@example.test' } as const;
const registrationInput = { engagementRef, plannedClose: '2024-02-29', retentionClass: 'ordinary', requiredResidency: 'synthetic-region' };
const denied = { ok: false, code: 'not_found_or_forbidden' };
const conflict = { ok: false, code: 'decision_conflict' };
const invalidConditions = { ok: false, code: 'conditions_invalid' };

function ok<T>(result: Result<T>): T {
  if (result.ok === false) throw new Error('expected success, got ' + result.code);
  return result.value;
}

function fence(number: number, expectedLatestDecisionId: string | null = null, expectedDecisionVersion = 0) {
  return { commandId: 'cmd_' + hex(number).padStart(16, '0'), expectedLatestDecisionId, expectedDecisionVersion };
}

function setup() {
  const supplied = copyPolicy();
  const policy = validatePolicy(supplied);
  const random = counterRandom();
  const clock = fixedClock(Date.parse('2024-02-01T12:00:00.000Z'));
  const hasher = hmacHasher(TEST_KEY);
  const store = new InMemoryCollaborationStore(createAuditLog(policy, random));
  const identity = new SyntheticIdentityProvider(hasher, random, () => store.readIdentitySnapshot());
  const realSignoff = jest.fn(() => ({ ok: true, value: undefined } as const));
  const core = assembleCollaborationCore({
    clock, random, hasher, identity, deploymentAdmins: [adminId], effectPorts: { real_customer_signoff: realSignoff },
  }, supplied, store);
  const registration = ok(core.registerEngagement(assertion, registrationInput));
  const staff = ok(identity.verify(assertion)).principal;
  const { baseline } = freeze(emptyEngagement(), { newId: prefix => prefix + '_' + hex(513), now: () => T0 });
  const model = projectBaseline({ ...baseline, externalRef: 'x-aaaaaaaaaaaa' }, 'external_review');
  const publication = ok(core.publishProjection(staff, engagementRef, model));

  function addParticipant(label: string, role: Role, ref = engagementRef) {
    const actorAssertion = {
      synthetic: true, kind: role.startsWith('customer_') ? 'customer' : 'internal', identifier: label + '@example.test',
    };
    const token = ok(core.issueInvitation(staff, { engagementRef: ref, role, identifier: actorAssertion.identifier })).token;
    const grant = ok(core.redeemInvitation(token, actorAssertion));
    return { grant, actor: ok(identity.verify(actorAssertion)).principal };
  }
  const first = addParticipant('first', 'customer_reviewer');
  const second = addParticipant('second', 'customer_reviewer');
  ok(core.addPublicationToGrant(staff, first.grant.grantId, publication.publicationId));
  ok(core.addPublicationToGrant(staff, second.grant.grantId, publication.publicationId));
  const decision = (disposition: DecisionInput['disposition'] = 'accepted', conditions: string[] = []): DecisionInput => ({
    publicationId: publication.publicationId, audienceDigest: publication.audienceDigest, disposition, conditions, statementVersion: 1,
  });
  const status = (actor = first.actor) => core.collabAcceptanceStatus(actor, publication.publicationId, actor.principalId);
  return { core, publication, staff, first, second, realSignoff, store, decision, status, addParticipant, model, registration, clock };
}

function decisions(store: InMemoryCollaborationStore) {
  const snapshot = store.readSnapshot();
  return JSON.stringify([[...snapshot.decisionStreams], [...snapshot.decisionCommands], [...snapshot.identities]]);
}

function checkDigest(event: AuthorizedDecisionEvent) {
  const { eventDigest, currentLatestDecisionId: _head, currentDecisionVersion: _version, ...payload } = event;
  expect(eventDigest).toBe(digestCanonical(payload));
}

test.each(['dispositionId', 'statement', 'disposedAt', 'withdrawnAt'] as const)(
  'rejects an invalid staged decision event field %s without committing its audit or command', malformed => {
    const { core, decision, first, publication, registration, staff, store, clock } = setup();
    const row = ok(core.recordCollabAcceptance(first.actor, { ...decision('accepted_with_conditions', ['Confirm scope']), ...fence(1) }));
    const before = decisions(store);
    const beforeAudit = store.readSnapshot().audit.readSegment(registration.registrationId);
    let staged = false;
    const result = store.transact(draft => {
      const key = publication.publicationId + ':' + first.actor.principalId;
      const stream = draft.decisionStreams.get(key);
      if (!stream) throw new Error('missing decision seed');
      const at = clock.now();
      const conditionId = row.conditions[0].conditionId;
      const base = {
        eventId: 'evt_ffffffffffffffff', publicationId: publication.publicationId,
        participantAlias: stream.participantAlias, projectionDigest: publication.audienceDigest,
        previousDecisionId: row.acceptanceId, latestDecisionId: row.acceptanceId,
        previousVersion: 1, decisionVersion: 2, acceptanceId: row.acceptanceId,
      };
      const payload: Omit<Extract<DecisionEvent, { kind: 'withdrawal' }>, 'eventDigest'> |
        Omit<Extract<DecisionEvent, { kind: 'disposition' }>, 'eventDigest'> = malformed === 'withdrawnAt'
          ? { ...base, kind: 'withdrawal', withdrawnAt: at }
          : { ...base, kind: 'disposition', conditionId, disposedAt: at,
            dispositionId: malformed === 'dispositionId' ? 'invalid' : 'dsp_ffffffffffffffff',
            statement: malformed === 'statement' ? '   ' : 'Scope confirmed' };
      if (malformed === 'disposedAt' || malformed === 'withdrawnAt') Reflect.deleteProperty(payload, malformed);
      const event: DecisionEvent = { ...payload, eventDigest: digestCanonical(payload) };
      const actorRef = draft.audit.assignAlias(registration.registrationId, staff.principalId);
      const target = event.kind === 'withdrawal'
        ? { action: 'withdraw_acceptance', targetType: 'acceptance', targetRef: row.acceptanceId } as const
        : { action: 'disposition_condition', targetType: 'condition', targetRef: conditionId, correlationRef: row.acceptanceId } as const;
      ok(draft.audit.append(registration.registrationId, { ...target, actorRef, engagementRef, outcome: 'allowed' }, at));
      draft.decisionStreams.set(key, { ...stream, events: [...stream.events, event] });
      draft.decisionCommands.set(fence(2).commandId, key);
      staged = true;
      return { ok: true, value: undefined };
    });
    expect(staged).toBe(true);
    expect(result).toEqual({ ok: false, code: 'audit_unavailable' });
    expect(decisions(store)).toBe(before);
    expect(store.readSnapshot().audit.readSegment(registration.registrationId)).toEqual(beforeAudit);
  },
);

test('all decision endpoints refuse before dependency reads without policy', () => {
  const read = jest.fn(() => { throw new Error('unexpected dependency read'); });
  const core = createCollaborationCore(new Proxy({}, { get: read, ownKeys: read, getOwnPropertyDescriptor: read }));
  const actor: VerifiedPrincipal = { kind: 'internal', identifierDigest: 'a'.repeat(64), principalId: adminId, assurance: 'synthetic' };
  const withdrawal = { publicationId: 'invalid', acceptanceId: 'invalid', ...fence(1) };
  for (const result of [
    core.recordCollabAcceptance(actor, { publicationId: 'invalid', audienceDigest: 'invalid', disposition: 'accepted', conditions: [], statementVersion: 1, ...fence(2) }),
    core.withdrawCollabAcceptance(actor, withdrawal),
    core.dispositionCollabCondition(actor, { ...withdrawal, participantId: 'invalid', conditionId: 'invalid', statement: 'invalid' }),
    core.collabAcceptanceStatus(actor, 'invalid', 'invalid'), core.snapshotBridgeEvents(actor, 'invalid', 'invalid'),
  ]) expect(result).toEqual({ ok: false, code: 'policy_unavailable' });
  expect(read).not.toHaveBeenCalled();
});

test('checks command replay, decision version and predecessor before mutating the independent streams', () => {
  const { core, decision, first, second, status, store, realSignoff } = setup();
  expect(ok(status())).toEqual({ status: 'none', current: false, latestDecisionId: null, decisionVersion: 0 });
  const command = { ...decision(), ...fence(1) };
  const initial = ok(core.recordCollabAcceptance(first.actor, command));
  const before = decisions(store);
  expect(core.recordCollabAcceptance(first.actor, command)).toEqual({ ok: false, code: 'command_replayed' });
  expect(core.recordCollabAcceptance(first.actor, { ...decision(), ...fence(2, initial.acceptanceId, 0) })).toEqual(conflict);
  expect(core.recordCollabAcceptance(first.actor, { ...decision(), ...fence(3, null, 1) })).toEqual(conflict);
  expect(decisions(store)).toBe(before);
  const other = ok(core.recordCollabAcceptance(second.actor, { ...decision('rejected'), ...fence(4) }));
  expect(ok(status())).toEqual({ status: 'accepted', current: true, latestDecisionId: initial.acceptanceId, decisionVersion: 1 });
  expect(ok(status(second.actor))).toEqual({ status: 'rejected', current: false, latestDecisionId: other.acceptanceId, decisionVersion: 1 });
  expect(realSignoff).not.toHaveBeenCalled();
});

test('refuses unauthorized actors, stale projection digests and withdrawn publications', () => {
  const { core, decision, staff, first, publication, addParticipant, store } = setup();
  const foreign = addParticipant('unentitled', 'customer_reviewer');
  const contributor = addParticipant('contributor', 'customer_contributor');
  ok(core.addPublicationToGrant(staff, contributor.grant.grantId, publication.publicationId));
  const before = decisions(store);
  for (const actor of [staff, foreign.actor, contributor.actor]) {
    expect(core.recordCollabAcceptance(actor, { ...decision(), ...fence(1) })).toEqual(denied);
  }
  expect(core.recordCollabAcceptance(first.actor, { ...decision(), audienceDigest: '0'.repeat(64), ...fence(2) }))
    .toEqual({ ok: false, code: 'stale_publication_digest' });
  ok(core.withdrawPublication(staff, publication.publicationId));
  expect(core.recordCollabAcceptance(first.actor, { ...decision(), ...fence(3) }))
    .toEqual({ ok: false, code: 'publication_withdrawn' });
  expect(decisions(store)).toBe(before);
});

test('keeps conditions unresolved until a staff disposition and requires a new explicit customer acceptance', () => {
  const { core, decision, staff, first, publication, status, store } = setup();
  expect(core.recordCollabAcceptance(first.actor, { ...decision('accepted_with_conditions'), ...fence(1) })).toEqual(invalidConditions);
  expect(core.recordCollabAcceptance(first.actor, { ...decision('accepted', ['unexpected']), ...fence(2) })).toEqual(invalidConditions);
  const reported = ok(core.recordCollabAcceptance(first.actor, { ...decision('accepted_with_conditions', ['Verify one dependency']), ...fence(3) }));
  expect(ok(status())).toMatchObject({ status: 'accepted_with_conditions', current: false, decisionVersion: 1 });
  const before = decisions(store);
  expect(core.recordCollabAcceptance(first.actor, { ...decision(), ...fence(4, reported.acceptanceId, 1) })).toEqual(invalidConditions);
  expect(decisions(store)).toBe(before);
  const disposition = {
    publicationId: publication.publicationId, participantId: first.actor.principalId, conditionId: reported.conditions[0].conditionId,
    acceptanceId: reported.acceptanceId, statement: 'Dependency reviewed by staff', ...fence(6, reported.acceptanceId, 1),
  };
  expect(core.dispositionCollabCondition(staff, { ...disposition, ...fence(5, reported.acceptanceId, 0) })).toEqual(conflict);
  expect(core.dispositionCollabCondition(first.actor, disposition)).toEqual(denied);
  expect(core.dispositionCollabCondition(staff, { ...disposition, conditionId: 'cnd_aaaaaaaaaaaaaaaa' })).toEqual(invalidConditions);
  ok(core.dispositionCollabCondition(staff, disposition));
  expect(ok(status())).toMatchObject({ status: 'awaiting_reconfirmation', current: false, decisionVersion: 2 });
  expect(core.dispositionCollabCondition(staff, disposition)).toEqual({ ok: false, code: 'command_replayed' });
  expect(core.recordCollabAcceptance(staff, { ...decision(), ...fence(7, reported.acceptanceId, 2) })).toEqual(denied);
  const accepted = ok(core.recordCollabAcceptance(first.actor, { ...decision(), ...fence(8, reported.acceptanceId, 2) }));
  expect(accepted.assurance).toBe('synthetic');
  expect(ok(status())).toEqual({ status: 'accepted', current: true, latestDecisionId: accepted.acceptanceId, decisionVersion: 3 });
});

test.each(['accepted', 'rejected', 'accepted_with_conditions'] as const)('withdrawing the latest %s never revives a prior acceptance', latest => {
  const { core, decision, first, second, publication, status, store } = setup();
  const firstDecision = ok(core.recordCollabAcceptance(first.actor, { ...decision(), ...fence(1) }));
  const next = ok(core.recordCollabAcceptance(first.actor, {
    ...decision(latest, latest === 'accepted_with_conditions' ? ['Check condition'] : []), ...fence(2, firstDecision.acceptanceId, 1),
  }));
  expect(ok(status())).toMatchObject({ status: latest, latestDecisionId: next.acceptanceId });
  const request = { publicationId: publication.publicationId, acceptanceId: next.acceptanceId, ...fence(3, next.acceptanceId, 2) };
  const before = decisions(store);
  expect(core.withdrawCollabAcceptance(second.actor, request)).toEqual(denied);
  expect(core.withdrawCollabAcceptance(first.actor, { ...request, ...fence(4, next.acceptanceId, 1) })).toEqual(conflict);
  expect(decisions(store)).toBe(before);
  ok(core.withdrawCollabAcceptance(first.actor, request));
  expect(ok(status())).toEqual({ status: 'withdrawn', current: false, latestDecisionId: next.acceptanceId, decisionVersion: 3 });
  expect(core.withdrawCollabAcceptance(first.actor, request)).toEqual({ ok: false, code: 'command_replayed' });
});

test('equal digests across different publication IDs do not transfer acceptance', () => {
  const { core, model, decision, publication, first, staff } = setup();
  ok(core.recordCollabAcceptance(first.actor, { ...decision(), ...fence(1) }));
  const another = ok(core.publishProjection(staff, engagementRef, model));
  expect(another.audienceDigest).toBe(publication.audienceDigest);
  expect(another.publicationId).not.toBe(publication.publicationId);
  ok(core.addPublicationToGrant(staff, first.grant.grantId, another.publicationId));
  expect(ok(core.collabAcceptanceStatus(first.actor, another.publicationId, first.actor.principalId)))
    .toEqual({ status: 'none', current: false, latestDecisionId: null, decisionVersion: 0 });
});

test('staff snapshots keep independent immutable event digests and current stream-head annotations', () => {
  const { core, decision, publication, first, second, staff, addParticipant } = setup();
  const left = ok(core.recordCollabAcceptance(first.actor, { ...decision('accepted_with_conditions', ['One condition']), ...fence(1) }));
  const right = ok(core.recordCollabAcceptance(second.actor, { ...decision('rejected'), ...fence(2) }));
  const snap = (actor: VerifiedPrincipal, participantId: string) => core.snapshotBridgeEvents(actor, publication.publicationId, participantId);
  const firstSnapshot = ok(snap(staff, first.actor.principalId));
  const secondSnapshot = ok(snap(staff, second.actor.principalId));
  expect(firstSnapshot[0].participantAlias).not.toBe(secondSnapshot[0].participantAlias);
  expect(firstSnapshot[0]).toMatchObject({
    previousVersion: 0, previousDecisionId: null, decisionVersion: 1, latestDecisionId: left.acceptanceId,
    currentDecisionVersion: 1, currentLatestDecisionId: left.acceptanceId, projectionDigest: publication.audienceDigest,
  });
  expect(secondSnapshot[0].currentLatestDecisionId).toBe(right.acceptanceId);
  expect(snap(first.actor, first.actor.principalId)).toEqual(denied);
  expect(core.collabAcceptanceStatus(first.actor, publication.publicationId, second.actor.principalId)).toEqual(denied);
  ok(core.registerEngagement(assertion, { ...registrationInput, engagementRef: otherEngagementRef }));
  const foreign = addParticipant('foreign-reviewer', 'internal_reviewer', otherEngagementRef);
  expect(snap(foreign.actor, first.actor.principalId)).toEqual(denied);

  ok(core.dispositionCollabCondition(staff, {
    publicationId: publication.publicationId, participantId: first.actor.principalId, acceptanceId: left.acceptanceId,
    conditionId: left.conditions[0].conditionId, statement: 'Reviewed the condition', ...fence(3, left.acceptanceId, 1),
  }));
  const updated = ok(snap(staff, first.actor.principalId));
  expect(updated).toHaveLength(2);
  expect(updated[0].eventDigest).toBe(firstSnapshot[0].eventDigest);
  expect(updated[0].participantAlias).toBe(firstSnapshot[0].participantAlias);
  expect(updated[0].currentDecisionVersion).toBe(2);
  expect(updated[1]).toMatchObject({
    kind: 'disposition', previousVersion: 1, previousDecisionId: left.acceptanceId,
    decisionVersion: 2, latestDecisionId: left.acceptanceId, currentDecisionVersion: 2, currentLatestDecisionId: left.acceptanceId,
  });
  expect(updated.every(Object.isFrozen)).toBe(true);
  for (const event of [...updated, ...firstSnapshot, ...secondSnapshot]) checkDigest(event);
  const publicBytes = JSON.stringify(updated);
  expect(publicBytes).not.toContain(first.actor.principalId);
  expect(publicBytes).not.toContain(first.grant.grantId);
  expect(publicBytes).not.toContain(first.actor.identifierDigest);
});
