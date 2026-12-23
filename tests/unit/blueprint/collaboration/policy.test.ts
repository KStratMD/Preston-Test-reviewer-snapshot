import {
  ACTIONS, ROLES, REFUSALS, roleKind, collaborationIds, PrincipalSchema, GrantSchema, InvitationSchema,
  PublicationSchema, ExternalProjectionSchema, ContributionRequestSchema, ContributionSchema,
  CollabAcceptanceSchema, EngagementRegistrationSchema, ConditionSchema, ConditionDispositionSchema,
  DecisionFenceSchema, DecisionWithdrawalSchema, DecisionSupersessionSchema,
} from '../../../../src/blueprint/collaboration/contracts';
import { createCollaborationCore } from '../../../../src/blueprint/collaboration';
import { validatePolicy } from '../../../../src/blueprint/collaboration/policy';
import { copyPolicy } from './fixtures';

const digest = 'a'.repeat(64);
const id = (prefix: string) => prefix + 'a'.repeat(16);
const engagementRef = 'eng_0123456789';
const baselineExternalRef = 'x-abababababab';
const model = {
  audience: 'external_review', profile: 'business_only', baselineRef: baselineExternalRef,
  title: 'Synthetic baseline', purpose: 'Rehearse collaboration', requirements: [], outcomes: [],
  inclusions: [], exclusions: [], deliverables: [], milestones: [],
  acceptanceCriteria: [{ ref: 'x-acacacacacac', statement: 'Synthetic criterion', tolerance: { required: false } }],
  decisions: [], links: [], gaps: [],
};
const principal = { principalId: id('prn_'), kind: 'internal', identifierDigest: digest, assurance: 'synthetic' };
const grant = {
  grantId: id('grt_'), engagementRef, registrationId: id('reg_'), principalId: principal.principalId,
  role: 'customer_reviewer', publicationIds: [id('pub_')], mode: 'active', createdAt: 10, endsAt: 20,
};
const invitation = {
  invitationId: id('inv_'), engagementRef, registrationId: id('reg_'), tokenDigest: digest,
  identifierDigest: digest, role: 'customer_reviewer', issuedBy: principal.principalId, issuedAt: 10, expiresAt: 20,
};
const condition = { conditionId: id('cnd_'), text: 'Review again' };
const acceptance = {
  acceptanceId: id('cac_'), engagementRef, publicationId: id('pub_'), baselineExternalRef,
  audienceDigest: digest, principalId: principal.principalId, grantId: id('grt_'), role: 'customer_reviewer',
  disposition: 'accepted_with_conditions', conditions: [condition], statementVersion: 1, recordedAt: 10,
  assurance: 'synthetic',
};
const fence = { commandId: id('cmd_'), expectedLatestDecisionId: id('cac_'), expectedDecisionVersion: 1 };

describe('P6 collaboration policy', () => {
  test('absent and invalid policies differ at construction', () => {
    const read = jest.fn(() => { throw new Error('unexpected dependency read'); });
    const deps = new Proxy({}, { get: read });
    expect(() => createCollaborationCore(deps, { ...copyPolicy(), id: 'other' } as never)).toThrow('invalid_policy');
    expect(() => createCollaborationCore(deps, null as never)).toThrow('invalid_policy');
    expect(createCollaborationCore(deps)).toBeDefined();
    expect(read).not.toHaveBeenCalled();
  });

  test('captures and recursively freezes an independent policy', () => {
    const supplied = copyPolicy();
    const captured = validatePolicy(supplied);
    supplied.reserves.global = 0;
    supplied.registration.servedResidencies.push('synthetic-extra');
    expect(captured.reserves.global).toBe(6);
    expect(captured.registration.servedResidencies).toEqual(['synthetic-region']);
    for (const member of [captured, captured.invitations, captured.retention, captured.audit,
      captured.reserves, captured.registration, captured.registration.servedResidencies]) {
      expect(Object.isFrozen(member)).toBe(true);
    }
    expect(Object.keys(createCollaborationCore({}, copyPolicy()))).not.toEqual(expect.arrayContaining(['policy']));
  });

  test('the public effect entry refuses without reading dependencies when policy is absent', () => {
    const read = jest.fn(() => { throw new Error('unexpected dependency read'); });
    const core = createCollaborationCore(new Proxy({}, { get: read, ownKeys: read }));
    expect(core.invokeEffect('real_identity_binding', {
      kind: 'real_identity_binding', principalRef: 'prn_0123456789abcdef',
    })).toEqual({ ok: false, code: 'policy_unavailable' });
    expect(read).not.toHaveBeenCalled();
  });

  test('allows smaller consistent reserves for the refusal workload', () => {
    expect(validatePolicy({ ...copyPolicy(), reserves: { global: 3, destination: 2, markers: 0 } }).reserves)
      .toEqual({ global: 3, destination: 2, markers: 0 });
  });

  test.each<[string, (policy: ReturnType<typeof copyPolicy>) => unknown]>([
    ['unexpected top-level key', policy => ({ ...policy, extra: true })],
    ['unexpected nested key', policy => ({ ...policy, reserves: { ...policy.reserves, extra: true } })],
    ['missing controls', policy => ({ ...policy, registration: undefined })],
    ['zero period', policy => ({ ...policy, retention: { ...policy.retention, evidenceYears: 0 } })],
    ['fractional period', policy => ({ ...policy, audit: { ...policy.audit, segmentMaxDays: 1.5 } })],
    ['nonfinite bound', policy => ({ ...policy, audit: { ...policy.audit, maxEvents: Infinity } })],
    ['unsafe integer', policy => ({ ...policy, invitations: { ...policy.invitations, maxTtlMs: Number.MAX_SAFE_INTEGER + 1 } })],
    ['inverted invitation durations', policy => ({ ...policy, invitations: { ...policy.invitations, maxTtlMs: 1 } })],
    ['oversized deployment reserve', policy => ({ ...policy, reserves: { ...policy.reserves, destination: 7 } })],
    ['negative reserve', policy => ({ ...policy, reserves: { ...policy.reserves, markers: -1 } })],
    ['oversized marker reserve', policy => ({ ...policy, reserves: { ...policy.reserves, markers: policy.audit.maxMarkers + 1 } })],
    ['oversized global reserve', policy => ({ ...policy, reserves: { ...policy.reserves, global: policy.audit.maxEvents + 1 } })],
    ['invalid registration bound', policy => ({ ...policy, registration: { ...policy.registration, maxActive: 0 } })],
    ['duplicate residency codes', policy => ({ ...policy, registration: { ...policy.registration, servedResidencies: ['synthetic-a', 'synthetic-a'] } })],
  ])('rejects %s', (_name, candidate) => {
    expect(() => validatePolicy(candidate(copyPolicy()))).toThrow('invalid_policy');
  });
});

describe('closed collaboration contracts', () => {
  test('lists exactly the five roles and maps each to its principal kind', () => {
    expect(ROLES).toEqual(['internal_admin', 'internal_author', 'internal_reviewer', 'customer_contributor', 'customer_reviewer']);
    expect(ROLES.map(roleKind)).toEqual(['internal', 'internal', 'internal', 'customer', 'customer']);
  });

  test('pins the actions and fixed refusal catalogue', () => {
    expect(ACTIONS).toEqual([
      'register_engagement', 'close_engagement', 'set_retention', 'set_legal_hold', 'publish', 'withdraw_publication',
      'view_publication', 'grant_publication', 'open_request', 'close_request', 'submit_contribution', 'withdraw_contribution',
      'view_contributions', 'promote_contribution', 'decline_contribution', 'record_acceptance', 'withdraw_acceptance',
      'disposition_condition', 'issue_invitation', 'revoke_invitation', 'end_grant', 'execute_retention', 'erase_participant',
      'read_audit', 'export_engagement', 'export_own', 'export_participant', 'expire_deployment_segment',
    ]);
    expect(REFUSALS).toEqual([
      'not_found_or_forbidden', 'invitation_unusable', 'role_not_grantable', 'principal_kind_mismatch',
      'stale_publication_digest', 'publication_withdrawn', 'publication_integrity', 'internal_audience_refused',
      'conditions_invalid', 'projection_invalid', 'bridge_mapping_invalid', 'decision_conflict', 'command_replayed',
      'engagement_closed', 'residency_refused', 'legal_hold', 'bounds_exceeded', 'audit_unavailable',
      'synthetic_identity_required', 'policy_unavailable', 'grant_does_not_cover_evidence',
      'effect_unavailable_identity', 'effect_unavailable_channel', 'effect_unavailable_invitation', 'effect_unavailable_signoff',
      'effect_unavailable_deletion', 'effect_unavailable_recovery', 'effect_unavailable_residency', 'effect_unavailable_audit_view',
    ]);
  });

  test.each([
    ['principal', 'prn_'], ['grant', 'grt_'], ['invitation', 'inv_'], ['publication', 'pub_'], ['request', 'req_'],
    ['contribution', 'ctb_'], ['acceptance', 'cac_'], ['condition', 'cnd_'], ['disposition', 'dsp_'], ['command', 'cmd_'],
    ['registration', 'reg_'], ['deploymentActor', 'dpa_'], ['event', 'evt_'],
  ] as const)('binds the %s ID to its exact prefix and length', (kind, prefix) => {
    const schema = collaborationIds[kind];
    expect(schema.safeParse(id(prefix)).success).toBe(true);
    expect(schema.safeParse(id('bad_')).success).toBe(false);
    expect(schema.safeParse(id(prefix) + 'a').success).toBe(false);
    expect(schema.safeParse(prefix + 'g'.repeat(16)).success).toBe(false);
  });

  test.each([
    ['principal', PrincipalSchema, principal],
    ['grant', GrantSchema, grant],
    ['invitation', InvitationSchema, invitation],
    ['publication', PublicationSchema, {
      publicationId: id('pub_'), engagementRef, baselineExternalRef, audienceDigest: digest, model,
      publishedBy: principal.principalId, publishedAt: 10,
    }],
    ['request', ContributionRequestSchema, {
      requestId: id('req_'), engagementRef, prompt: 'Describe the process', recipientGrantIds: [id('grt_')],
      publicationId: id('pub_'), openedAt: 10, closesAt: 20,
    }],
    ['contribution', ContributionSchema, {
      contributionId: id('ctb_'), engagementRef, requestId: id('req_'), grantId: id('grt_'), text: 'Synthetic answer',
      submittedAt: 10, submittedRole: 'customer_reviewer', participantAlias: id('prn_'), status: 'submitted',
    }],
    ['acceptance', CollabAcceptanceSchema, acceptance],
    ['registration', EngagementRegistrationSchema, {
      registrationId: id('reg_'), generation: 1, engagementRef, retentionClass: 'ordinary',
      requiredResidency: 'synthetic-region', plannedClose: '2024-02-29', registeredAt: 10,
      closedAt: null, finalExpiry: null, legalHold: false,
    }],
    ['condition', ConditionSchema, condition],
    ['condition disposition', ConditionDispositionSchema, {
      dispositionId: id('dsp_'), conditionId: id('cnd_'), statement: 'Addressed', disposedAt: 10,
    }],
    ['decision fence', DecisionFenceSchema, fence],
    ['withdrawal', DecisionWithdrawalSchema, { ...fence, acceptanceId: id('cac_') }],
    ['supersession', DecisionSupersessionSchema, {
      ...fence, acceptanceId: id('cac_'), supersededAcceptanceId: 'cac_bbbbbbbbbbbbbbbb',
    }],
    ['external projection', ExternalProjectionSchema, model],
  ] as const)('requires the exact %s resource keys', (_name, schema, value) => {
    expect(schema.safeParse(value).success).toBe(true);
    expect(schema.safeParse({ ...value, unrecognized: true }).success).toBe(false);
  });

  test('enforces per-resource text, nested collection and date bounds', () => {
    expect(GrantSchema.safeParse({ ...grant, publicationIds: Array(2001).fill(id('pub_')) }).success).toBe(false);
    expect(ContributionRequestSchema.safeParse({
      requestId: id('req_'), engagementRef, prompt: 'a'.repeat(20001), recipientGrantIds: [],
      openedAt: 10, closesAt: 20,
    }).success).toBe(false);
    expect(CollabAcceptanceSchema.safeParse({ ...acceptance, conditions: [{ ...condition, extra: true }] }).success).toBe(false);
    expect(CollabAcceptanceSchema.safeParse({ ...acceptance, conditions: Array(2001).fill(condition) }).success).toBe(false);
    expect(CollabAcceptanceSchema.safeParse({ ...acceptance, disposition: 'accepted', conditions: [condition] }).success).toBe(false);
    expect(PrincipalSchema.safeParse({ ...principal, assurance: 'external' }).success).toBe(false);
    expect(PrincipalSchema.safeParse({ ...principal, identifierDigest: 'not-a-digest' }).success).toBe(false);
    expect(GrantSchema.safeParse({ ...grant, endsAt: grant.createdAt }).success).toBe(false);
    expect(InvitationSchema.safeParse({ ...invitation, expiresAt: invitation.issuedAt }).success).toBe(false);
    expect(DecisionFenceSchema.safeParse({ ...fence, expectedDecisionVersion: Number.MAX_SAFE_INTEGER + 1 }).success).toBe(false);
    expect(EngagementRegistrationSchema.safeParse({
      registrationId: id('reg_'), generation: 1, engagementRef, retentionClass: 'ordinary',
      requiredResidency: 'synthetic-region', plannedClose: '2024-02-30', registeredAt: 10,
      closedAt: null, finalExpiry: null, legalHold: false,
    }).success).toBe(false);
  });

  test('retains the external validator on nested and aggregate projection boundaries', () => {
    expect(ExternalProjectionSchema.safeParse(model).success).toBe(true);
    expect(ExternalProjectionSchema.safeParse({
      ...model, acceptanceCriteria: [{ ...model.acceptanceCriteria[0], tolerance: { required: false, extra: true } }],
    }).success).toBe(false);
    expect(ExternalProjectionSchema.safeParse({ ...model, audience: 'internal_full' }).success).toBe(false);
    expect(ExternalProjectionSchema.safeParse({ ...model, gaps: Array(2001).fill('a') }).success).toBe(false);
  });
});
