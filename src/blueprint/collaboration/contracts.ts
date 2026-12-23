import { z } from 'zod';
import type { RealEffect } from '../effectSwitches';
import { validateExternalProjection } from './validateExternalProjection';

export const ROLES = Object.freeze([
  'internal_admin', 'internal_author', 'internal_reviewer', 'customer_contributor', 'customer_reviewer',
] as const);
export const ACTIONS = Object.freeze([
  'register_engagement', 'close_engagement', 'set_retention', 'set_legal_hold', 'publish', 'withdraw_publication',
  'view_publication', 'grant_publication', 'open_request', 'close_request', 'submit_contribution', 'withdraw_contribution',
  'view_contributions', 'promote_contribution', 'decline_contribution', 'record_acceptance', 'withdraw_acceptance',
  'disposition_condition', 'issue_invitation', 'revoke_invitation', 'end_grant', 'execute_retention', 'erase_participant',
  'read_audit', 'export_engagement', 'export_own', 'export_participant', 'expire_deployment_segment',
] as const);
export const REFUSALS = Object.freeze([
  'not_found_or_forbidden', 'invitation_unusable', 'role_not_grantable', 'principal_kind_mismatch',
  'stale_publication_digest', 'publication_withdrawn', 'publication_integrity', 'internal_audience_refused',
  'conditions_invalid', 'projection_invalid', 'bridge_mapping_invalid', 'decision_conflict', 'command_replayed',
  'engagement_closed', 'residency_refused', 'legal_hold', 'bounds_exceeded', 'audit_unavailable',
  'synthetic_identity_required', 'policy_unavailable', 'grant_does_not_cover_evidence',
  'effect_unavailable_identity', 'effect_unavailable_channel', 'effect_unavailable_invitation', 'effect_unavailable_signoff',
  'effect_unavailable_deletion', 'effect_unavailable_recovery', 'effect_unavailable_residency', 'effect_unavailable_audit_view',
] as const);

export type Role = typeof ROLES[number];
export type Action = typeof ACTIONS[number];
export type Refusal = typeof REFUSALS[number];
export type Result<T> = { ok: true; value: T } | { ok: false; code: Refusal };
export type RehearsalEnvelope<T> = { policy: 'synthetic_rehearsal_unapproved'; rehearsalOnly: true; payload: T };

export function roleKind(role: Role): 'internal' | 'customer' {
  return role === 'customer_contributor' || role === 'customer_reviewer' ? 'customer' : 'internal';
}

function id(prefix: string): z.ZodString {
  return z.string().regex(new RegExp(`^${prefix}[a-f0-9]{16}$`));
}

export const collaborationIds = Object.freeze({
  principal: id('prn_'),
  grant: id('grt_'),
  invitation: id('inv_'),
  publication: id('pub_'),
  request: id('req_'),
  contribution: id('ctb_'),
  acceptance: id('cac_'),
  condition: id('cnd_'),
  disposition: id('dsp_'),
  command: id('cmd_'),
  registration: id('reg_'),
  deploymentActor: id('dpa_'),
  event: id('evt_'),
});

export const EngagementRefSchema = z.string().regex(/^[a-z]+_[a-f0-9]{8,32}$/);
const externalRef = z.string().regex(/^x-[a-f0-9]{12}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const epoch = z.int().nonnegative();
const text = z.string().max(20_000);
const nonblank = text.refine(value => value.trim().length > 0);
const classification = z.string().min(1).max(64);
const customerRole = z.enum(['customer_contributor', 'customer_reviewer']);
const disposition = z.enum(['accepted', 'accepted_with_conditions', 'rejected']);

export const PrincipalSchema = z.strictObject({
  principalId: collaborationIds.principal,
  kind: z.enum(['internal', 'customer']),
  identifierDigest: digest,
  assurance: z.literal('synthetic'),
});

export const GrantSchema = z.strictObject({
  grantId: collaborationIds.grant,
  registrationId: collaborationIds.registration,
  engagementRef: EngagementRefSchema,
  principalId: collaborationIds.principal,
  role: z.enum(ROLES),
  publicationIds: z.array(collaborationIds.publication).max(2000),
  mode: z.enum(['active', 'maintenance']),
  createdAt: epoch,
  endsAt: epoch,
  endedAt: epoch.optional(),
  endedReason: z.enum(['revoked', 'self', 'engagement_closed', 'expired']).optional(),
}).refine(grant => grant.endsAt > grant.createdAt);

export const InvitationSchema = z.strictObject({
  invitationId: collaborationIds.invitation,
  registrationId: collaborationIds.registration,
  engagementRef: EngagementRefSchema,
  tokenDigest: digest,
  identifierDigest: digest,
  role: z.enum(ROLES),
  issuedBy: collaborationIds.principal.nullable(),
  issuedAt: epoch,
  expiresAt: epoch,
  revokedAt: epoch.optional(),
}).refine(invitation => invitation.expiresAt > invitation.issuedAt);

export const ExternalProjectionSchema = z.unknown().transform((input, ctx) => {
  const result = validateExternalProjection(input);
  if (result.ok) return result.value;
  ctx.addIssue({ code: 'custom', message: 'Invalid external projection' });
  return z.NEVER;
});

export const PublicationSchema = z.strictObject({
  publicationId: collaborationIds.publication,
  engagementRef: EngagementRefSchema,
  baselineExternalRef: externalRef,
  audienceDigest: digest,
  model: ExternalProjectionSchema,
  publishedBy: collaborationIds.principal.nullable(),
  publishedAt: epoch,
  withdrawnAt: epoch.optional(),
});

export const ContributionRequestSchema = z.strictObject({
  requestId: collaborationIds.request,
  engagementRef: EngagementRefSchema,
  prompt: nonblank,
  recipientGrantIds: z.array(collaborationIds.grant).min(1).max(2000),
  publicationId: collaborationIds.publication.optional(),
  openedAt: epoch,
  closesAt: epoch,
  closedAt: epoch.optional(),
}).refine(request => request.closesAt > request.openedAt);

export const ContributionSchema = z.strictObject({
  contributionId: collaborationIds.contribution,
  engagementRef: EngagementRefSchema,
  requestId: collaborationIds.request,
  grantId: collaborationIds.grant,
  text: nonblank,
  submittedAt: epoch,
  submittedRole: customerRole,
  participantAlias: z.string().min(1).max(64),
  status: z.enum(['submitted', 'withdrawn', 'promoted', 'declined']),
});

export const ConditionSchema = z.strictObject({
  conditionId: collaborationIds.condition,
  text: nonblank,
});

export const ConditionDispositionSchema = z.strictObject({
  dispositionId: collaborationIds.disposition,
  conditionId: collaborationIds.condition,
  statement: nonblank,
  disposedAt: epoch,
});

export const CollabAcceptanceSchema = z.strictObject({
  acceptanceId: collaborationIds.acceptance,
  engagementRef: EngagementRefSchema,
  publicationId: collaborationIds.publication,
  baselineExternalRef: externalRef,
  audienceDigest: digest,
  principalId: collaborationIds.principal,
  grantId: collaborationIds.grant,
  role: z.literal('customer_reviewer'),
  disposition,
  conditions: z.array(ConditionSchema).max(2000),
  statementVersion: z.int().positive(),
  recordedAt: epoch,
  assurance: z.literal('synthetic'),
}).refine(decision => (decision.disposition === 'accepted_with_conditions') === (decision.conditions.length > 0));

const decisionEventBase = z.strictObject({
  eventId: collaborationIds.event,
  eventDigest: digest,
  publicationId: collaborationIds.publication,
  participantAlias: id('par_'),
  projectionDigest: digest,
  previousDecisionId: collaborationIds.acceptance.nullable(),
  latestDecisionId: collaborationIds.acceptance.nullable(),
  previousVersion: epoch,
  decisionVersion: z.int().positive(),
});
const recordedDecisionEvent = decisionEventBase.extend({
  kind: z.literal('decision'),
  decision: z.strictObject({
    acceptanceId: collaborationIds.acceptance, disposition, conditions: z.array(ConditionSchema).max(2000),
    statementVersion: z.int().positive(), recordedAt: epoch, role: z.literal('customer_reviewer'),
  }),
});
const dispositionEvent = decisionEventBase.extend({
  kind: z.literal('disposition'), acceptanceId: collaborationIds.acceptance, ...ConditionDispositionSchema.shape,
});
const withdrawalEvent = decisionEventBase.extend({
  kind: z.literal('withdrawal'), acceptanceId: collaborationIds.acceptance, withdrawnAt: epoch,
});
const authorizedHead = {
  currentLatestDecisionId: collaborationIds.acceptance.nullable(), currentDecisionVersion: z.int().positive(),
};
export const DecisionEventSchema = z.discriminatedUnion('kind', [recordedDecisionEvent, dispositionEvent, withdrawalEvent]);
export const AuthorizedDecisionEventSchema = z.discriminatedUnion('kind', [
  recordedDecisionEvent.extend(authorizedHead), dispositionEvent.extend(authorizedHead), withdrawalEvent.extend(authorizedHead),
]);
export type DecisionEvent = z.infer<typeof DecisionEventSchema>;
export type AuthorizedDecisionEvent = z.infer<typeof AuthorizedDecisionEventSchema>;

export const DecisionFenceSchema = z.strictObject({
  commandId: collaborationIds.command,
  expectedLatestDecisionId: collaborationIds.acceptance.nullable(),
  expectedDecisionVersion: epoch,
});
export const DecisionWithdrawalSchema = DecisionFenceSchema.extend({ acceptanceId: collaborationIds.acceptance });
export const DecisionSupersessionSchema = DecisionWithdrawalSchema.extend({ supersededAcceptanceId: collaborationIds.acceptance });

export const EngagementRegistrationSchema = z.strictObject({
  registrationId: collaborationIds.registration,
  generation: z.int().nonnegative(),
  engagementRef: EngagementRefSchema,
  retentionClass: classification,
  requiredResidency: classification,
  plannedClose: z.iso.date(),
  registeredAt: epoch,
  closedAt: epoch.nullable(),
  finalExpiry: epoch.nullable(),
  legalHold: z.boolean(),
});

export type VerifiedPrincipal = z.infer<typeof PrincipalSchema>;
export interface IdentityIndexEntry {
  readonly identifierDigest: string;
  readonly principalId: string;
  readonly kind: VerifiedPrincipal['kind'];
}
export interface IdentityVerification {
  principal: VerifiedPrincipal;
  proposedIndex: IdentityIndexEntry | null;
}
export const ScanResultSchema = z.strictObject({
  status: z.enum(['not_scanned', 'clean', 'warnings']),
  codes: z.array(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)).max(20),
});
export type ScanResult = z.infer<typeof ScanResultSchema>;

/** Copies a flat request record without evaluating properties on the source. */
export function snapshotOwnData(input: unknown): Record<string, unknown> | undefined {
  if (input === null || typeof input !== 'object') return undefined;
  try {
    const prototype: unknown = Object.getPrototypeOf(input);
    if (prototype !== Object.prototype && prototype !== null) return undefined;
    const descriptors = Object.getOwnPropertyDescriptors(input);
    const entries: [string, unknown][] = [];
    for (const key of Reflect.ownKeys(descriptors)) {
      if (typeof key !== 'string') return undefined;
      const descriptor = descriptors[key];
      if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) return undefined;
      entries.push([key, descriptor.value as unknown]);
    }
    return Object.setPrototypeOf(Object.fromEntries(entries), null);
  } catch {
    return undefined;
  }
}

export function decodePrincipal(input: unknown): VerifiedPrincipal | undefined {
  const parsed = PrincipalSchema.safeParse(snapshotOwnData(input));
  return parsed.success ? Object.freeze(parsed.data) : undefined;
}
export type Grant = z.infer<typeof GrantSchema>;
export type Invitation = z.infer<typeof InvitationSchema>;
export type ExternalProjection = z.infer<typeof ExternalProjectionSchema>;
export type Publication = z.infer<typeof PublicationSchema>;
export type ContributionRequest = z.infer<typeof ContributionRequestSchema>;
export type Contribution = z.infer<typeof ContributionSchema>;
export type CollabAcceptance = z.infer<typeof CollabAcceptanceSchema>;
export type EngagementRegistration = z.infer<typeof EngagementRegistrationSchema>;

const effectRequests = {
  real_identity_binding: z.strictObject({
    kind: z.literal('real_identity_binding'), principalRef: collaborationIds.principal,
  }),
  hosted_publication_channel: z.strictObject({
    kind: z.literal('hosted_publication_channel'), engagementRef: EngagementRefSchema,
    publicationRef: collaborationIds.publication,
  }),
  real_invitation_delivery: z.strictObject({
    kind: z.literal('real_invitation_delivery'), invitationRef: collaborationIds.invitation,
  }),
  real_customer_signoff: z.strictObject({
    kind: z.literal('real_customer_signoff'), publicationRef: collaborationIds.publication,
    participantRef: collaborationIds.principal,
  }),
  real_deletion_and_key_destruction: z.strictObject({
    kind: z.literal('real_deletion_and_key_destruction'), registrationRef: collaborationIds.registration,
  }),
  maintenance_recovery_issuance: z.strictObject({
    kind: z.literal('maintenance_recovery_issuance'), registrationRef: collaborationIds.registration,
    principalRef: collaborationIds.principal,
  }),
  residency_claims: z.strictObject({
    kind: z.literal('residency_claims'), engagementRef: EngagementRefSchema, residencyCode: classification,
  }),
  customer_audit_exposure: z.strictObject({
    kind: z.literal('customer_audit_exposure'), engagementRef: EngagementRefSchema,
    participantRef: collaborationIds.principal,
  }),
};

export type EffectRequest = { [K in RealEffect]: z.infer<(typeof effectRequests)[K]> };
export type EffectPorts = { [K in RealEffect]: (request: EffectRequest[K]) => Result<void> };

export function matchesEffectRequest(kind: RealEffect, request: unknown): boolean {
  return effectRequests[kind].safeParse(snapshotOwnData(request)).success;
}
