import type { CollaborationCore } from '../../../../src/blueprint/collaboration';
import type { EffectRequest } from '../../../../src/blueprint/collaboration/contracts';
import { EFFECT_SWITCHES, type RealEffect } from '../../../../src/blueprint/effectSwitches';
import { copyPolicy } from './fixtures';

const switchPath = '../../../../src/blueprint/effectSwitches';
const corePath = '../../../../src/blueprint/collaboration';
const portsPath = '../../../../src/blueprint/collaboration/effects';

const rows = [
  ['real_identity_binding', 'effect_unavailable_identity', { kind: 'real_identity_binding', principalRef: 'prn_0123456789abcdef' }],
  ['hosted_publication_channel', 'effect_unavailable_channel', {
    kind: 'hosted_publication_channel', engagementRef: 'eng_0123456789', publicationRef: 'pub_0123456789abcdef',
  }],
  ['real_invitation_delivery', 'effect_unavailable_invitation', {
    kind: 'real_invitation_delivery', invitationRef: 'inv_0123456789abcdef',
  }],
  ['real_customer_signoff', 'effect_unavailable_signoff', {
    kind: 'real_customer_signoff', publicationRef: 'pub_0123456789abcdef', participantRef: 'prn_0123456789abcdef',
  }],
  ['real_deletion_and_key_destruction', 'effect_unavailable_deletion', {
    kind: 'real_deletion_and_key_destruction', registrationRef: 'reg_0123456789abcdef',
  }],
  ['maintenance_recovery_issuance', 'effect_unavailable_recovery', {
    kind: 'maintenance_recovery_issuance', registrationRef: 'reg_0123456789abcdef', principalRef: 'prn_0123456789abcdef',
  }],
  ['residency_claims', 'effect_unavailable_residency', {
    kind: 'residency_claims', engagementRef: 'eng_0123456789', residencyCode: 'synthetic-region',
  }],
  ['customer_audit_exposure', 'effect_unavailable_audit_view', {
    kind: 'customer_audit_exposure', engagementRef: 'eng_0123456789', participantRef: 'prn_0123456789abcdef',
  }],
] as const;

function withCore(
  enabled: RealEffect | undefined,
  check: (core: typeof import('../../../../src/blueprint/collaboration'),
    ports: typeof import('../../../../src/blueprint/collaboration/effects')) => void,
): void {
  try {
    jest.isolateModules(() => {
      if (enabled) jest.doMock(switchPath, () => ({ EFFECT_SWITCHES: { ...EFFECT_SWITCHES, [enabled]: true } }));
      check(jest.requireActual(corePath), jest.requireActual(portsPath));
    });
  } finally {
    jest.dontMock(switchPath);
    jest.resetModules();
  }
}

function invoke(core: CollaborationCore, kind: unknown, request: unknown): unknown {
  return Reflect.apply(core.invokeEffect, core, [kind, request]);
}

test('the source switches expose only the eight frozen false values', () => {
  expect(Object.isFrozen(EFFECT_SWITCHES)).toBe(true);
  expect(Object.entries(EFFECT_SWITCHES)).toEqual(rows.map(([kind]) => [kind, false]));
});

test.each(rows)('%s refuses before consulting ports, and its default port independently refuses', (kind, code, request) => {
  withCore(undefined, ({ createCollaborationCore }, { refusingPorts }) => {
    const read = jest.fn(() => { throw new Error('unexpected port read'); });
    const deps = new Proxy({}, { get: read });
    const core = createCollaborationCore(deps, copyPolicy());
    expect(core.invokeEffect(kind, request)).toEqual({ ok: false, code });
    expect(read).not.toHaveBeenCalled();
    const requestedPort = refusingPorts[kind] as (value: EffectRequest[RealEffect]) => unknown;
    expect(requestedPort(request)).toEqual({ ok: false, code });
  });
});

test.each(rows)('%s routes its exact request once when only its test switch is enabled', (kind, _code, request) => {
  withCore(kind, ({ createCollaborationCore }) => {
    const port = jest.fn((_request: unknown) => ({ ok: true, value: undefined } as const));
    const effectPorts = Object.fromEntries(rows.map(([effect]) => [effect, port]));
    const core = createCollaborationCore({ effectPorts }, copyPolicy());
    expect(core.invokeEffect(kind, request)).toEqual({ ok: true, value: undefined });
    expect(port).toHaveBeenCalledTimes(1);
    expect(port.mock.calls[0]?.[0]).toBe(request);
    for (const [other, refusal, otherRequest] of rows) {
      if (other !== kind) expect(core.invokeEffect(other, otherRequest)).toEqual({ ok: false, code: refusal });
    }
    expect(port).toHaveBeenCalledTimes(1);
  });
});

test.each(rows)('%s first refuses without a policy, in both switch states', (kind, _code, request) => {
  for (const enabled of [undefined, kind]) {
    withCore(enabled, ({ createCollaborationCore }) => {
      const read = jest.fn(() => { throw new Error('unexpected read'); });
      const core = createCollaborationCore(new Proxy({}, { get: read, ownKeys: read }));
      const unopened = new Proxy(request, { get: read, ownKeys: read });
      expect(core.invokeEffect(kind, unopened)).toEqual({ ok: false, code: 'policy_unavailable' });
      expect(read).not.toHaveBeenCalled();
    });
  }
});

test.each(rows)('%s rejects unknown, mismatched and extra request fields before reading enabled ports', (kind, _code, request) => {
  withCore(kind, ({ createCollaborationCore }) => {
    const read = jest.fn(() => { throw new Error('unexpected port read'); });
    const core = createCollaborationCore(new Proxy({}, { get: read }), copyPolicy());
    const { kind: _unused, ...missing } = request;
    const refusal = { ok: false, code: 'not_found_or_forbidden' };
    expect(invoke(core, 'toString', request)).toEqual(refusal);
    expect(invoke(core, undefined, request)).toEqual(refusal);
    expect(invoke(core, kind, missing)).toEqual(refusal);
    expect(invoke(core, kind, { ...request, kind: 'other_effect' })).toEqual(refusal);
    expect(invoke(core, kind, { ...request, extra: 'unexpected' })).toEqual(refusal);
    expect(read).not.toHaveBeenCalled();
  });
});
