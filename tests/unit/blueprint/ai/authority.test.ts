import {
  createAuthorityStore, type ConsentInput, type RecipientConsent, type SessionBinding,
  type TransferDetermination, type WorkbenchBinding,
} from '../../../../src/blueprint/ai/authority';
import { canonicalDestination, type RoleBinding } from '../../../../src/blueprint/ai/destination';

const workbench: WorkbenchBinding = {
  app: 'workbench', sessionId: 'fixture-session', engagementId: 'fixture-engagement', epoch: 2, replacementGeneration: 3, revision: 5,
};
const learner: Extract<SessionBinding, { app: 'practice' }> = {
  app: 'practice', sessionId: 'fixture-learner', epoch: 1, taskId: 'fixture-task', evidenceGeneration: 2, inputDigest: 'a'.repeat(64),
};
function generator(kind = 'openai', canonicalBaseUrl?: string, requestedModel = 'fixture-model', versionLabel?: string): RoleBinding {
  return { role: 'generator', generation: 1, destination: canonicalDestination({
    role: 'generator', kind, canonicalBaseUrl, requestedModel, versionLabel,
  }) };
}
function screener(): RoleBinding {
  return {
    role: 'screener', generation: 2, destination: canonicalDestination({
      role: 'screener', kind: 'openai_decisions', canonicalBaseUrl: 'https://api.openai.com', requestedModel: 'fixture-decision',
    }),
  };
}
const local = () => generator('openai_compatible', 'http://127.0.0.1:38221/v1');
const custom = () => generator('openai_compatible', 'https://compatible.example/v1');
const terms = { operator: 'Fixture operator', retention: 'Fixture retention', training: 'Fixture training' };
const clear = { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' } as const;
function input(binding = generator(), patch: Partial<RecipientConsent> = {}): ConsentInput {
  return {
    authorizer: 'Fixture approver', basis: 'Fixture engagement agreement',
    features: [{ feature: 'mapping', roles: ['generator'], dataClasses: ['D1'], optIns: [] }],
    recipients: [{ binding, restrictions: clear, ...patch }],
  };
}

test.each([
  { taskId: undefined }, { taskId: ' ' }, { epoch: -1 }, { epoch: 1.5 },
  { evidenceGeneration: undefined }, { evidenceGeneration: Number.MAX_SAFE_INTEGER + 1 }, { inputDigest: 'not-a-digest' },
])('refuses incomplete Practice authority %# while retaining the valid acknowledgement', invalid => {
  const authority = createAuthorityStore();
  const role = generator();
  expect(() => authority.acknowledge({ ...learner, ...invalid }, role)).toThrow(/^consent_unavailable$/);
  expect(authority.currentAck(learner.sessionId, role)).toBeNull();
  const ack = authority.acknowledge(learner, role);
  expect(() => authority.acknowledge({ ...learner, ...invalid }, role)).toThrow(/^consent_unavailable$/);
  expect(authority.currentAck(learner.sessionId, role)).toBe(ack);
});

test('issues and revokes live workbench consent across ordinary revisions', () => {
  const store = createAuthorityStore();
  const witness = jest.fn();
  const stop = store.subscribe(witness);
  const role = generator();
  const approval = input(role);
  const grant = store.authorize(approval, workbench);
  expect(grant).toMatchObject({ ...approval, scope: workbench, id: expect.any(String), time: expect.any(String) });
  expect(store.requireConsent(grant.id, generator(), workbench)).toBe(grant);
  const edited = { ...workbench, revision: 6 };
  expect(store.requireConsent(grant.id, role, edited)).toBe(grant);
  store.revokeConsent(edited);
  expect(witness).toHaveBeenCalledTimes(1);
  expect(witness).toHaveBeenCalledWith(edited);
  expect(() => store.requireConsent(grant.id, role, workbench)).toThrow('consent_unavailable');
  store.revokeConsent(workbench);
  expect(witness).toHaveBeenCalledTimes(1);
  stop();
  store.authorize(approval, workbench);
  store.revokeConsent(workbench);
  expect(witness).toHaveBeenCalledTimes(1);
});

test('matches every workbench scope and role fence and refuses reopened evidence', () => {
  const store = createAuthorityStore();
  const role = generator();
  const grant = store.authorize(input(role), workbench);
  for (const changed of [
    { ...workbench, sessionId: 'other' }, { ...workbench, engagementId: 'other' },
    { ...workbench, epoch: 3 }, { ...workbench, replacementGeneration: 4 },
  ]) expect(() => store.requireConsent(grant.id, role, changed)).toThrow('consent_unavailable');
  for (const changed of [
    { ...role, generation: 2 }, generator('anthropic'), generator('openai', undefined, 'other-model'),
    generator('openai', undefined, 'fixture-model', 'other-version'), screener(),
    generator('openai_compatible', 'https://other.example/v1'),
    { ...role, destination: { ...role.destination, destinationClass: 'local' as const } },
  ]) expect(() => store.requireConsent(grant.id, changed, workbench)).toThrow('consent_unavailable');
  expect(() => createAuthorityStore().requireConsent(grant.id, role, workbench)).toThrow('consent_unavailable');
  expect(store.requireConsent(grant.id, role, workbench)).toBe(grant);
});

test('replaces consent for a new document or opt-ins and owns an immutable snapshot', () => {
  const store = createAuthorityStore();
  const witness = jest.fn();
  store.subscribe(witness);
  const role = generator();
  const first = store.authorize(input(role), workbench);
  const revised = { ...workbench, replacementGeneration: workbench.replacementGeneration + 1 };
  const optIns = ['fieldDescriptions' as const];
  const second = store.authorize({ ...input(role), features: [
    { feature: 'mapping', roles: ['generator'], dataClasses: ['D1', 'D2'], optIns },
  ] }, revised);
  optIns.pop();
  expect(second.features[0].optIns).toEqual(['fieldDescriptions']);
  expect(witness).toHaveBeenCalledTimes(1);
  expect(witness).toHaveBeenCalledWith(workbench);
  expect(() => store.requireConsent(first.id, role, workbench)).toThrow('consent_unavailable');
  expect(store.requireConsent(second.id, role, revised)).toBe(second);
});

const badMetadata: readonly [string, () => ConsentInput][] = [
  ['missing authorizer', () => ({ ...input(), authorizer: undefined })],
  ['blank authorizer', () => ({ ...input(), authorizer: '   ' })],
  ['missing basis', () => ({ ...input(), basis: undefined })],
  ['blank basis', () => ({ ...input(), basis: '  ' })],
  ['custom operator', () => input(custom(), { terms: { ...terms, operator: '' } })],
  ['custom retention', () => input(custom(), { terms: { ...terms, retention: '' } })],
  ['custom training', () => input(custom(), { terms: { ...terms, training: '' } })],
  ['local confirmation', () => input(local(), { nonForwardingConfirmed: false })],
];

test.each(badMetadata)('refuses missing %s and leaves existing authority active', (_label, make) => {
  const store = createAuthorityStore();
  const role = generator();
  const good = store.authorize(input(role), workbench);
  const witness = jest.fn();
  store.subscribe(witness);
  expect(() => store.authorize(make(), workbench)).toThrow('consent_unavailable');
  expect(store.requireConsent(good.id, role, workbench)).toBe(good);
  expect(witness).not.toHaveBeenCalled();
});

const determinations: readonly TransferDetermination[] = ['restricted', 'not yet determined'];
test.each(determinations)('holds each used local, hosted, and custom role for %s onward transfer', determination => {
  const store = createAuthorityStore();
  for (const role of [local(), generator(), custom()]) {
    const details = { terms, nonForwardingConfirmed: true };
    const approved = store.authorize(input(role, details), workbench);
    expect(() => store.authorize(input(role, { ...details, restrictions: { ...clear, onwardTransfer: determination } }), workbench))
      .toThrow('consent_restricted');
    expect(store.requireConsent(approved.id, role, workbench)).toBe(approved);
  }
});

test('excludes an unused restricted screener and binds both used roles on discovery', () => {
  const store = createAuthorityStore();
  const primary = generator();
  const secondary = screener();
  const request = input(primary);
  const held = { binding: secondary, restrictions: { ...clear, provider: 'restricted' as const } };
  const grant = store.authorize({ ...request, recipients: [...request.recipients, held] }, workbench);
  expect(store.requireConsent(grant.id, primary, workbench)).toBe(grant);
  expect(grant.recipients.map(recipient => recipient.binding.role)).toEqual(['generator']);
  expect(() => store.requireConsent(grant.id, secondary, workbench)).toThrow('consent_unavailable');
  const discovery = { ...request, features: [{ feature: 'discovery' as const,
    roles: ['generator', 'screener'] as const, dataClasses: ['D2', 'D3'] as const, optIns: [] }] };
  expect(() => store.authorize({ ...discovery, recipients: [...request.recipients, held] }, workbench)).toThrow('consent_restricted');
  const both = store.authorize({ ...discovery, recipients: [...request.recipients, { binding: secondary, restrictions: clear }] }, workbench);
  expect(store.requireConsent(both.id, secondary, workbench)).toBe(both);
  store.invalidateRole(secondary);
  expect(() => store.requireConsent(both.id, primary, workbench)).toThrow('consent_unavailable');
});

test('retains practice acknowledgement across call fences, then revokes all roles for one learner', () => {
  const store = createAuthorityStore();
  const a = generator();
  const b = screener();
  const sibling = { ...learner, sessionId: 'fixture-sibling' };
  const first = store.acknowledge(learner, a);
  const other = store.acknowledge(sibling, a);
  store.acknowledge(learner, b);
  const changed = [
    { ...learner, taskId: 'next-task' }, { ...learner, epoch: 3 },
    { ...learner, evidenceGeneration: 3 }, { ...learner, inputDigest: 'b'.repeat(64) },
  ];
  for (const scope of changed) expect(store.acknowledge(scope, a)).toBe(first);
  expect(store.currentAck('other-session', a)).toBeNull();
  expect(store.currentAck(learner.sessionId, { ...a, generation: 2 })).toBeNull();
  expect(store.currentAck(learner.sessionId, generator('gemini'))).toBeNull();
  const witness = jest.fn();
  store.subscribe(witness);
  store.revokeConsent(changed[3]);
  expect(store.currentAck(learner.sessionId, a)).toBeNull();
  expect(store.currentAck(learner.sessionId, b)).toBeNull();
  expect(store.currentAck(sibling.sessionId, a)).toBe(other);
  expect(witness.mock.calls).toEqual([[changed[3]]]);
  store.revokeConsent(learner);
  expect(witness).toHaveBeenCalledTimes(1);
});

test('invalidates a role across two learners and a workbench once per affected scope', () => {
  const store = createAuthorityStore();
  const role = generator();
  const unaffectedRole = generator('anthropic');
  const learnerB = { ...learner, sessionId: 'fixture-learner-b' };
  const untouched = { ...learner, sessionId: 'fixture-unaffected' };
  const grant = store.authorize(input(role), workbench);
  store.acknowledge(learner, role);
  store.acknowledge(learnerB, role);
  const unaffected = store.acknowledge(untouched, unaffectedRole);
  const witness = jest.fn();
  store.subscribe(witness);
  store.invalidateRole(role);
  expect(witness.mock.calls).toEqual(expect.arrayContaining([[workbench], [learner], [learnerB]]));
  expect(witness).toHaveBeenCalledTimes(3);
  expect(store.currentAck(learner.sessionId, role)).toBeNull();
  expect(store.currentAck(learnerB.sessionId, role)).toBeNull();
  expect(store.currentAck(untouched.sessionId, unaffectedRole)).toBe(unaffected);
  expect(() => store.requireConsent(grant.id, role, workbench)).toThrow('consent_unavailable');
  store.invalidateRole(role);
  expect(witness).toHaveBeenCalledTimes(3);
});
