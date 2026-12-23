import { createHash } from 'node:crypto';
import {
  createAuthorityStore, type AuthorityStore, type ConsentInput, type SessionBinding, type WorkbenchBinding,
} from '../../../../src/blueprint/ai/authority';
import { canonicalDestination, type RoleBinding } from '../../../../src/blueprint/ai/destination';
import { serializeTurn } from '../../../../src/blueprint/ai/generator';
import { A7_LIMITS } from '../../../../src/blueprint/ai/limits';
import {
  createReceiptStore, type ClaimState, type LiveDispatchInputs, type ProbeReceipt,
  type ProviderBudget, type ReceiptBinding, type RunTurnReceipt, type SingleCallReceipt,
} from '../../../../src/blueprint/ai/receipts';
import {
  createLedger, estimateAttempt, remainingSpend, reserveAttempt, reserveManifest,
  settleAttempt, validateRequestLimits, type SpendCaps,
} from '../../../../src/blueprint/ai/spend';
import type { Turn } from '../../../../src/blueprint/ai/turn';

const role: RoleBinding = {
  role: 'generator', generation: 1,
  destination: canonicalDestination({ kind: 'openai', role: 'generator', requestedModel: 'fixture-model' }),
};
const screenedRole: RoleBinding = {
  role: 'screener', generation: 2,
  destination: canonicalDestination({
    kind: 'local_decisions', role: 'screener', requestedModel: 'fixture-choice', canonicalBaseUrl: 'http://localhost:39599',
  }),
};
const scope: WorkbenchBinding = {
  app: 'workbench', sessionId: 'workbench-session', engagementId: 'fixture-engagement',
  epoch: 4, replacementGeneration: 2, revision: 8,
};
const practice: Extract<SessionBinding, { app: 'practice' }> = {
  app: 'practice', sessionId: 'learner-session', epoch: 5, taskId: 'fixture-task',
  evidenceGeneration: 2, inputDigest: 'b'.repeat(64),
};
const restrictions = { processing: 'no restriction', provider: 'no restriction', onwardTransfer: 'no restriction' } as const;
const consent: ConsentInput = {
  authorizer: 'Fixture owner', basis: 'Fixture terms',
  features: [
    { feature: 'mapping', roles: ['generator'], dataClasses: ['D1'], optIns: [] },
    { feature: 'discovery', roles: ['generator', 'screener'], dataClasses: ['D2'], optIns: [] },
  ],
  recipients: [{ binding: role, restrictions }, { binding: screenedRole, restrictions, nonForwardingConfirmed: true }],
};
const digest = (body: Buffer): string => createHash('sha256').update(body).digest('hex');
const baseTurn: Turn = {
  system: 'fixture-system', maxOutputTokens: 43,
  messages: [{ role: 'user', blocks: [{ id: 't1', untrusted: true, text: 'original' }] }],
};
const bytes = serializeTurn(role.destination, baseTurn, 'json_schema');
const runCaps = { requests: 5, bodyBytes: 32_000, estimatedTokens: 48_000 };

function setup(options: { caps?: SpendCaps; provider?: ProviderBudget; authority?: AuthorityStore } = {}) {
  const clock = { now: 1_000, deadline: 2_000, disabled: false };
  const authority = options.authority ?? createAuthorityStore();
  const launch = createLedger(options.caps ?? A7_LIMITS.launch);
  const receipt = createReceiptStore(() => clock.now, launch, authority, options.provider);
  const consentId = authority.authorize(consent, scope).id;
  const common = { role, sha256: digest(bytes), expiresAt: 1_500, maxOutputTokens: 43 };
  const single: SingleCallReceipt = { ...common, kind: 'single', feature: 'mapping', scope, consentId };
  const probe: ProbeReceipt = { ...common, kind: 'probe', probeKind: 'tool_call', scope: { app: 'workbench', launchId: 'launch' } };
  const run: RunTurnReceipt = {
    ...common, kind: 'run', scope, feature: 'discovery', consentId, runId: 'frozen-run', manifestDigest: 'c'.repeat(64), ordinal: 1,
  };
  const live: LiveDispatchInputs = {
    current: () => true, rebuild: () => bytes, turn: () => baseTurn,
    deadline: () => clock.deadline, disabled: () => clock.disabled,
  };
  return { store: receipt, clock, authority, launch, live, single, probe, run, state: receipt.createClaimState(live) };
}

function expectUnused(ledger: ReturnType<typeof createLedger>, caps: SpendCaps = A7_LIMITS.launch) {
  expect(remainingSpend(ledger)).toEqual(caps);
}

test('captures immutable approved bytes and turn, consumes the handle once and releases only an unsent attempt', () => {
  const { store, launch, single, live } = setup();
  const input = Buffer.from(bytes);
  const staged = { ...single, scope: { ...scope } };
  const turn = { ...baseTurn };
  const preview = store.mint(staged, input);
  input.fill(0);
  staged.scope.revision += 1;
  const state = store.createClaimState({ ...live, turn: () => turn });
  const claim = store.claim(preview.handle, state);
  expect(preview).toMatchObject({ body: bytes.toString('utf8'), sha256: digest(bytes) });
  expect(claim.bytes).toEqual(bytes);
  claim.bytes.fill(0);
  expect(claim.bytes).toEqual(bytes);
  expect(claim.binding.scope).toEqual(scope);
  expect(claim.turn).toEqual(turn);
  expect(claim.turn).not.toBe(turn);
  expect(Object.isFrozen(claim.turn?.messages[0].blocks[0])).toBe(true);
  expect(() => store.claim(preview.handle, state)).toThrow(/^receipt_refused$/);
  store.settle(claim, null, false);
  store.settle(claim, { inputTokens: 99, outputTokens: 32 }, true);
  expectUnused(launch);
  expect(() => store.claim(preview.handle, state)).toThrow(/^receipt_refused$/);
});

test('declines forged and foreign claim states without consuming the genuine handle', () => {
  const owner = setup();
  const other = setup();
  const preview = owner.store.mint(owner.single, bytes);
  expect(() => owner.store.claim(preview.handle, {} as ClaimState)).toThrow(/^receipt_refused$/);
  expect(() => owner.store.claim(preview.handle, other.state)).toThrow(/^receipt_refused$/);
  expectUnused(owner.launch);
  expect(owner.store.claim(preview.handle, owner.state).attemptId).toBe(1);
});

test('discarding a replaced coach preview leaves only its replacement claimable', () => {
  const { store, launch, authority, state } = setup();
  const ack = authority.acknowledge(practice, role);
  const binding: SingleCallReceipt = {
    kind: 'single', feature: 'coach', scope: practice, role, acknowledgementId: ack.id,
    maxOutputTokens: 43, expiresAt: 1_500, sha256: digest(bytes),
  };
  const replaced = store.mint(binding, bytes);
  const replacement = store.mint(binding, bytes);
  store.discardPreview(replaced.handle);
  expect(() => store.claim(replaced.handle, state)).toThrow(/^receipt_refused$/);
  expectUnused(launch);
  const current = store.claim(replacement.handle, state);
  expect(current.bytes).toEqual(bytes);
  store.settle(current, null, false);
  expectUnused(launch);
});

test.each(['disabled', 'expiry', 'deadline', 'deadline-after-claim'] as const)('rechecks live %s without charging on refusal', condition => {
  const { store, single, launch, clock, state } = setup();
  const { handle } = store.mint(single, bytes);
  if (condition === 'deadline-after-claim') {
    const claim = store.claim(handle, state);
    expect(store.isCurrent(claim, state)).toBe(true);
    clock.now = clock.deadline;
    expect(store.isCurrent(claim, state)).toBe(false);
    store.settle(claim, null, false);
  } else {
    if (condition === 'expiry') clock.now = single.expiresAt;
    else if (condition === 'deadline') clock.deadline = clock.now;
    else clock.disabled = true;
    expect(() => store.claim(handle, state)).toThrow(/^receipt_refused$/);
  }
  expectUnused(launch);
});

test.each([
  ['stale session', { ...scope, sessionId: 'another-session' }],
  ['new epoch', { ...scope, epoch: scope.epoch + 1 }],
  ['new engagement', { ...scope, engagementId: 'another-engagement' }],
  ['same-engagement replacement', { ...scope, replacementGeneration: scope.replacementGeneration + 1 }],
  ['edit and revert', { ...scope, revision: scope.revision + 2 }],
] as const)('refuses a single call after %s even with the same rebuilt bytes', (_label, current) => {
  const { store, single, live, launch } = setup();
  const { handle } = store.mint(single, bytes);
  const state = store.createClaimState({ ...live, current: binding => JSON.stringify(binding.scope) === JSON.stringify(current) });
  expect(() => store.claim(handle, state)).toThrow(/^receipt_refused$/);
  expectUnused(launch);
});

test('rechecks consent ID, role generation, destination, model and feature authority independently', () => {
  const { store, single, launch, state } = setup();
  const changedModel = canonicalDestination({ ...role.destination, requestedModel: 'different-model' });
  const changedDestination = canonicalDestination({
    kind: 'openai_compatible', role: 'generator', requestedModel: role.destination.requestedModel,
    canonicalBaseUrl: 'https://fixture.example',
  });
  const variations: SingleCallReceipt[] = [
    { ...single, consentId: 'stale-consent' },
    { ...single, role: { ...role, generation: role.generation + 1 } },
    { ...single, role: { ...role, destination: changedModel } },
    { ...single, role: { ...role, destination: changedDestination } },
    { ...single, feature: 'qa' },
  ];
  for (const variation of variations) {
    const { handle } = store.mint(variation, bytes);
    expect(() => store.claim(handle, state)).toThrow(/^receipt_refused$/);
    expectUnused(launch);
  }
});

test('requires the exact learner acknowledgement and rechecks the coach context', () => {
  const { store, authority, live, launch, single } = setup();
  const acknowledgement = authority.acknowledge(practice, role);
  const learner: SingleCallReceipt = {
    kind: 'single', scope: practice, feature: 'coach', acknowledgementId: acknowledgement.id, role,
    sha256: single.sha256, expiresAt: single.expiresAt, maxOutputTokens: single.maxOutputTokens,
  };
  const wrongAck = store.mint({ ...learner, acknowledgementId: 'stale-ack' }, bytes);
  const wrongDigest = store.mint({ ...learner, scope: { ...practice, inputDigest: 'a'.repeat(64) } }, bytes);
  const state = store.createClaimState({
    ...live, current: binding => JSON.stringify(binding.scope) === JSON.stringify(practice),
  });
  expect(() => store.claim(wrongAck.handle, state)).toThrow(/^receipt_refused$/);
  expect(() => store.claim(wrongDigest.handle, state)).toThrow(/^receipt_refused$/);
  expectUnused(launch);
  const good = store.mint(learner, bytes);
  const claim = store.claim(good.handle, state);
  expect(store.isCurrent(claim, state)).toBe(true);
  authority.revokeConsent(practice);
  expect(claim.signal.aborted).toBe(true);
});

test('isolates practice_mistake_classifier receipts from coach acknowledgements and enforces revocation', () => {
  const { store, authority, live, launch, single } = setup();
  const coachAck = authority.acknowledge(practice, role, 'coach');
  const classifierAck = authority.acknowledge(practice, role, 'practice_mistake_classifier');
  expect(classifierAck.id).not.toBe(coachAck.id);
  const state = store.createClaimState({
    ...live, current: binding => JSON.stringify(binding.scope) === JSON.stringify(practice),
  });
  const baseClassifier: SingleCallReceipt = {
    kind: 'single', scope: practice, feature: 'practice_mistake_classifier', acknowledgementId: classifierAck.id, role,
    sha256: single.sha256, expiresAt: single.expiresAt, maxOutputTokens: single.maxOutputTokens,
  };
  // Coach acknowledgement cannot authorize a practice_mistake_classifier receipt, and vice versa.
  const crossFeature = store.mint({ ...baseClassifier, acknowledgementId: coachAck.id }, bytes);
  const reverseCrossFeature = store.mint({
    ...baseClassifier, feature: 'coach', acknowledgementId: classifierAck.id,
  }, bytes);
  expect(() => store.claim(crossFeature.handle, state)).toThrow(/^receipt_refused$/);
  expect(() => store.claim(reverseCrossFeature.handle, state)).toThrow(/^receipt_refused$/);
  expectUnused(launch);

  const valid = store.mint(baseClassifier, bytes);
  const claim = store.claim(valid.handle, state);
  expect(claim.binding).toMatchObject({ kind: 'single', feature: 'practice_mistake_classifier', acknowledgementId: classifierAck.id });
  expect(store.isCurrent(claim, state)).toBe(true);
  authority.revokeConsent(practice);
  expect(claim.signal.aborted).toBe(true);
  store.settle(claim, null, false);
  expectUnused(launch);
});

test.each(['single', 'probe'] as const)('requires matching rebuilt bytes and a matching generator turn for %s', key => {
  const data = setup();
  const { store, live, launch } = data;
  const { handle } = store.mint(data[key], bytes);
  for (const overrides of [
    { rebuild: () => null },
    { rebuild: () => Buffer.from('{"other":true}') },
    { turn: () => null },
    { turn: () => ({ ...baseTurn, maxOutputTokens: 44 }) },
  ]) {
    expect(() => store.claim(handle, store.createClaimState({ ...live, ...overrides }))).toThrow(/^receipt_refused$/);
    expectUnused(launch);
  }
  expect(() => store.mint({ ...data[key], sha256: '0'.repeat(64) }, bytes)).toThrow(/^receipt_refused$/);
  expect(() => store.mint({ ...data[key], maxOutputTokens: 8001 }, bytes)).toThrow(/^receipt_refused$/);
});

test.each(['single', 'run', 'probe'] as const)('compares the captured %s turn with the approved provider bytes before reserving', kind => {
  const ctx = setup();
  if (kind === 'run') expect(ctx.store.admitRun(ctx.run.runId, runCaps)).toBe(true);
  const binding = ctx[kind];
  const differentBody = serializeTurn(role.destination, { ...baseTurn, system: 'different approved system' }, 'json_schema');
  const differentLimit = Buffer.from(JSON.stringify({ ...JSON.parse(bytes.toString('utf8')), max_completion_tokens: 8_001 }));
  for (const candidate of [differentBody, differentLimit]) {
    const preview = ctx.store.mint({ ...binding, sha256: digest(candidate) }, candidate);
    const state = ctx.store.createClaimState({ ...ctx.live, rebuild: () => candidate });
    expect(() => ctx.store.claim(preview.handle, state)).toThrow(/^receipt_refused$/);
    expectUnused(ctx.launch);
  }
  const preview = ctx.store.mint(binding, bytes);
  expect(ctx.store.claim(preview.handle, ctx.state).bytes).toEqual(bytes);
});

test('claims a frozen run after an ordinary edit, and releases it without losing in-flight settlement', () => {
  const { store, run, launch, live } = setup();
  const rebuild = jest.fn(() => { throw new Error('run must use frozen bytes'); });
  const state = store.createClaimState({
    ...live, rebuild, current: binding => binding.kind === 'run' && binding.runId === run.runId
      && binding.manifestDigest === run.manifestDigest && binding.ordinal === run.ordinal,
  });
  const { handle } = store.mint(run, bytes);
  expect(() => store.claim(handle, state)).toThrow(/^receipt_refused$/);
  expectUnused(launch);
  expect(store.admitRun(run.runId, runCaps)).toBe(true);
  expect(store.admitRun(run.runId, runCaps)).toBe(false);
  for (const wrong of [{ manifestDigest: 'f'.repeat(64) }, { ordinal: run.ordinal + 1 }]) {
    expect(() => store.claim(store.mint({ ...run, ...wrong }, bytes).handle, state)).toThrow(/^receipt_refused$/);
  }
  expectUnused(launch);
  const claim = store.claim(handle, state);
  expect(claim.bytes).toEqual(bytes);
  expect(claim.turn).toEqual(baseTurn);
  expect(rebuild).not.toHaveBeenCalled();
  const pending = store.mint({ ...run, ordinal: 2 }, bytes);
  store.releaseRun(run.runId);
  expect(claim.signal.aborted).toBe(true);
  expect(() => store.claim(pending.handle, state)).toThrow(/^receipt_refused$/);
  expect(store.admitRun(run.runId, runCaps)).toBe(false);
  store.settle(claim, null, false);
  expectUnused(launch);
});

test('one remaining physical request cannot fund both an in-flight probe and a retry', async () => {
  const caps = { ...A7_LIMITS.launch, requests: 1 };
  const { store, single, probe, state, launch } = setup({ caps });
  const handles = [store.mint(probe, bytes), store.mint(single, bytes)];
  const results = await Promise.allSettled(handles.map(async ({ handle }) => store.claim(handle, state)));
  const claim = results[0];
  expect(claim.status).toBe('fulfilled');
  expect(results[1]).toMatchObject({ status: 'rejected', reason: new Error('receipt_refused') });
  if (claim.status !== 'fulfilled') throw new Error('expected accepted probe');
  store.settle(claim.value, null, true);
  expect(remainingSpend(launch)).toEqual({
    requests: 0, bodyBytes: caps.bodyBytes - bytes.length, estimatedTokens: caps.estimatedTokens - claim.value.reservedTokens,
  });
});

test('allows frozen screening through the authorized generator before a dedicated screener is configured', () => {
  const { store, run, state } = setup();
  expect(store.admitRun(run.runId, runCaps)).toBe(true);
  const screening: RunTurnReceipt = { ...run, feature: 'screening' };
  const claim = store.claim(store.mint(screening, bytes).handle, state);
  expect(claim.turn).toEqual(baseTurn);
  expect(claim.binding.role).toEqual(role);
});

test('scoped consent revocation aborts that scope and role invalidation aborts consentless probes', () => {
  const { store, authority, single, probe, state } = setup();
  const otherScope = { ...scope, sessionId: 'sibling-session' };
  const other = { ...single, scope: otherScope, consentId: authority.authorize(consent, otherScope).id };
  const active = [single, other, probe].map(binding => store.claim(store.mint(binding, bytes).handle, state));
  const oldProbe = store.mint(probe, bytes);
  authority.revokeConsent(scope);
  expect(active.map(claim => claim.signal.aborted)).toEqual([true, false, false]);
  store.invalidateRole({ ...role, generation: role.generation + 1 });
  expect(active.map(claim => claim.signal.aborted)).toEqual([true, false, false]);
  store.invalidateRole(role);
  expect(active.map(claim => claim.signal.aborted)).toEqual([true, true, true]);
  expect(() => store.claim(oldProbe.handle, state)).toThrow(/^receipt_refused$/);
});

test('disposes once, unsubscribes and permits a final settlement', () => {
  const base = createAuthorityStore();
  const notify = jest.fn<void, [SessionBinding]>();
  const unsubscribe = jest.fn<void, []>();
  const authority = {
    ...base,
    subscribe: (listener: Parameters<AuthorityStore['subscribe']>[0]) => {
      const off = base.subscribe(scope => { notify(scope); listener(scope); });
      return (): void => { unsubscribe(); off(); };
    },
  };
  const { store, state, single, probe, launch } = setup({ authority });
  const claim = store.claim(store.mint(single, bytes).handle, state);
  const pending = store.mint(probe, bytes);
  store.dispose();
  store.dispose();
  expect(unsubscribe).toHaveBeenCalledTimes(1);
  expect(claim.signal.aborted).toBe(true);
  base.revokeConsent(scope);
  expect(notify).not.toHaveBeenCalled();
  expect(() => store.claim(pending.handle, state)).toThrow(/^receipt_refused$/);
  store.settle(claim, null, false);
  expectUnused(launch);
});

test('operator-wide allowance is shared across roles, retains its estimate and rolls back other ledgers on refusal', () => {
  const stored = createLedger({ ...A7_LIMITS.launch, requests: 1, estimatedTokens: 200_000 });
  const forRole = jest.fn(() => stored);
  const { store, state, run, probe, launch } = setup({ provider: { forRole } });
  const decision: ReceiptBinding = { ...run, feature: 'screening', role: screenedRole, maxOutputTokens: 0 };
  expect(store.admitRun(run.runId, runCaps)).toBe(true);
  const first = store.claim(store.mint(probe, bytes).handle, state);
  store.settle(first, { inputTokens: 1, outputTokens: 1 }, true);
  const expected = {
    requests: A7_LIMITS.launch.requests - 1,
    bodyBytes: A7_LIMITS.launch.bodyBytes - bytes.length,
    estimatedTokens: A7_LIMITS.launch.estimatedTokens - 2,
  };
  expect(remainingSpend(launch)).toEqual(expected);
  expect(remainingSpend(stored).estimatedTokens).toBe(200_000 - first.reservedTokens);
  expect(() => store.claim(store.mint(decision, bytes).handle, state)).toThrow(/^receipt_refused$/);
  expect(remainingSpend(launch)).toEqual(expected);
  expect(forRole.mock.calls).toHaveLength(2);
});

test.each([
  { requests: 21, estimatedTokens: 200_000 },
  { requests: 20, estimatedTokens: 200_001 },
])('rejects an over-scoped supervised provider allocation %# without charging either ledger', providerCaps => {
  const caps = { ...A7_LIMITS.launch, ...providerCaps };
  const provider = createLedger(caps);
  const { store, state, probe, launch } = setup({ provider: { forRole: () => provider } });
  expect(() => store.claim(store.mint(probe, bytes).handle, state)).toThrow(/^receipt_refused$/);
  expectUnused(launch);
  expectUnused(provider, caps);
});

test('accepts exact A11 request and token ceilings and keeps the sent estimate', () => {
  const caps = { ...A7_LIMITS.launch, requests: 20, estimatedTokens: 200_000 };
  const provider = createLedger(caps);
  const { store, state, probe } = setup({ provider: { forRole: () => provider } });
  const claim = store.claim(store.mint(probe, bytes).handle, state);
  store.settle(claim, { inputTokens: 0, outputTokens: 0 }, true);
  expect(remainingSpend(provider)).toEqual({
    requests: 19, bodyBytes: caps.bodyBytes - bytes.length, estimatedTokens: 200_000 - claim.reservedTokens,
  });
});

test('validates each A7 per-request ceiling at equality and one over', () => {
  const limits = [1_048_576, 8_000, 4_194_304, 180_000] as const;
  expect(validateRequestLimits(...limits)).toBe(true);
  for (const index of limits.keys()) {
    const bigger: [number, number, number, number] = [...limits];
    bigger[index] += 1;
    expect(validateRequestLimits(...bigger)).toBe(false);
  }
});

test.each([-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])('rejects invalid budget counts %s', n => {
  expect(() => createLedger({ ...A7_LIMITS.launch, requests: n })).toThrow();
  expect(validateRequestLimits(n, 0, 0, 0)).toBe(false);
  const launch = createLedger(A7_LIMITS.launch);
  expect(reserveAttempt([launch], 1, n)).toBeNull();
  expect(reserveManifest(launch, { ...A7_LIMITS.launch, estimatedTokens: n })).toBeNull();
  expectUnused(launch);
});

test('reaches but cannot exceed each launch ceiling and keeps admission mutation-free', () => {
  const limits = { requests: 300, bodyBytes: 40 * 1024 * 1024, estimatedTokens: 6_000_000 };
  expect(A7_LIMITS.launch).toEqual(limits);
  for (const key of ['requests', 'bodyBytes', 'estimatedTokens'] as const) {
    const ledger = createLedger(limits);
    expect(reserveManifest(ledger, { ...limits, [key]: limits[key] + 1 })).toBeNull();
    expectUnused(ledger);
    expect(reserveManifest(ledger, limits)).not.toBeNull();
    const attempts = key === 'requests' ? 300 : 1;
    for (let index = 0; index < attempts; index++) {
      const reservation = reserveAttempt([ledger], key === 'bodyBytes' ? limits.bodyBytes : 1, key === 'estimatedTokens' ? limits.estimatedTokens : 1);
      expect(reservation).not.toBeNull();
      if (reservation) settleAttempt(reservation, null, true);
    }
    expect(remainingSpend(ledger)[key]).toBe(0);
    expect(reserveAttempt([ledger], 1, 1)).toBeNull();
  }
});

test('eventual settlement can exhaust the ledger, and malformed or overflowing usage keeps the estimate', () => {
  const n = Number.MAX_SAFE_INTEGER;
  const ledger = createLedger({ requests: 7, bodyBytes: 60, estimatedTokens: 100 });
  for (const usage of [
    { inputTokens: n, outputTokens: 1 }, { inputTokens: -1, outputTokens: 1 },
    { inputTokens: 1, outputTokens: Infinity }, { inputTokens: 3.5, outputTokens: 1 },
    { inputTokens: 1, outputTokens: n + 1 },
  ]) {
    const reservation = reserveAttempt([ledger], 1, 10);
    expect(reservation).not.toBeNull();
    if (reservation) settleAttempt(reservation, usage, true);
  }
  expect(remainingSpend(ledger)).toEqual({ requests: 2, bodyBytes: 55, estimatedTokens: 50 });
  const reservation = reserveAttempt([ledger], 1, 5);
  if (reservation) settleAttempt(reservation, { inputTokens: n, outputTokens: 0 }, true);
  expect(remainingSpend(ledger)).toEqual({ requests: 1, bodyBytes: 54, estimatedTokens: 0 });
  expect(reserveAttempt([ledger], 1, 1)).toBeNull();
});

test('estimates framing, serialized bytes and output, and adds an allowance for providers with reasoning usage', () => {
  const anthropic = { ...role, destination: canonicalDestination({ ...role.destination, kind: 'anthropic', canonicalBaseUrl: undefined }) };
  const framing = estimateAttempt(0, 0, anthropic);
  expect(framing).toBeGreaterThan(0);
  expect(estimateAttempt(101, 43, anthropic)).toBe(framing + 101 + 43);
  expect(estimateAttempt(101, 43, role)).toBeGreaterThan(estimateAttempt(101, 43, anthropic));
  expect(estimateAttempt(101, 0, screenedRole)).toBeGreaterThan(101);
});
