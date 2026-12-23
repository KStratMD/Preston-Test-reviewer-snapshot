import { z } from 'zod';
import { rollDeploymentIfDue, type AuditInvitationReason } from './audit';
import {
  collaborationIds, decodePrincipal, EngagementRefSchema, roleKind, ROLES, snapshotOwnData,
  type Grant, type IdentityVerification, type Invitation, type Result, type Role, type VerifiedPrincipal,
} from './contracts';
import { appendEngagementAudit, authorizeEngagement, engagementScope } from './engagements';
import { normaliseIdentifier, type SecretHasher } from './ports';
import { validateStoredPublication } from './publications';
import { stageIdentity, transact, transactAuditedReply, wasRetiredId, type CollaborationContext } from './store';

export type InvitationInput = { engagementRef: string; role: Role; identifier: string; ttlMs?: number };
export type IssuedInvitation = { invitation: Invitation; token: string };
export type EndGrantReason = NonNullable<Grant['endedReason']>;

const denied = Object.freeze({ ok: false, code: 'not_found_or_forbidden' } as const);
const unusable = Object.freeze({ ok: false, code: 'invitation_unusable' } as const);
const bounds = Object.freeze({ ok: false, code: 'bounds_exceeded' } as const);
const unavailable = Object.freeze({ ok: false, code: 'audit_unavailable' } as const);
const uncovered = Object.freeze({ ok: false, code: 'grant_does_not_cover_evidence' } as const);
const tokenPattern = /^bpinv_[A-Za-z0-9_-]{43}$/;
const digestPattern = /^[a-f0-9]{64}$/;
const requestSchema = z.strictObject({
  engagementRef: EngagementRefSchema,
  role: z.enum(ROLES),
  identifier: z.string().max(254),
  ttlMs: z.int().positive().optional(),
});

function digest(hasher: SecretHasher | undefined, value: string): string | undefined {
  const result = hasher?.digest(value);
  return typeof result === 'string' && digestPattern.test(result) ? result : undefined;
}

function isPending(row: Invitation, now: number): boolean {
  return row.revokedAt === undefined && row.issuedAt <= now && now < row.expiresAt;
}

export function issueInvitation(
  ctx: CollaborationContext, actor: VerifiedPrincipal, input: InvitationInput,
): Result<IssuedInvitation> {
  const parsed = requestSchema.safeParse(snapshotOwnData(input));
  if (!parsed.success) return denied;
  const request = parsed.data;
  const identifier = normaliseIdentifier(request.identifier);
  if (!identifier) return denied;
  const now = ctx.clock.now();
  const ttl = request.ttlMs ?? ctx.policy.invitations.defaultTtlMs;
  const expiresAt = now + ttl;
  if (ttl > ctx.policy.invitations.maxTtlMs || !Number.isSafeInteger(expiresAt)) return bounds;

  return transact(ctx, draft => {
    const record = draft.registrations.get(request.engagementRef);
    if (!record) return denied;
    const scope = { ...engagementScope(record), invitationRole: request.role };
    const auth = authorizeEngagement(ctx, draft, actor, 'issue_invitation', scope, now);
    if (auth.ok === false) return auth;
    if (auth.value.kind !== 'active') return denied;
    const outstanding = Array.from(draft.invitations.values()).filter(row =>
      row.registrationId === record.registrationId && isPending(row, now)).length;
    if (outstanding >= ctx.policy.invitations.maxOutstanding) return bounds;

    const tokenBytes = ctx.random.bytes(32);
    if (tokenBytes.length !== 32) return unavailable;
    const token = 'bpinv_' + tokenBytes.toString('base64url');
    const tokenDigest = digest(ctx.hasher, token);
    const identifierDigest = digest(ctx.hasher, identifier);
    if (!tokenDigest || !identifierDigest || draft.invitationHashes.has(tokenDigest)) return unavailable;
    const invitationId = 'inv_' + ctx.random.bytes(8).toString('hex');
    if (!collaborationIds.invitation.safeParse(invitationId).success || draft.invitations.has(invitationId)) return unavailable;
    const invitation: Invitation = {
      invitationId, registrationId: record.registrationId, engagementRef: record.engagementRef,
      tokenDigest, identifierDigest, role: request.role, issuedBy: auth.value.grant.principalId, issuedAt: now, expiresAt,
    };
    const logged = appendEngagementAudit(draft, record, auth.value, {
      action: 'issue_invitation', targetType: 'invitation', targetRef: invitationId,
    }, now);
    if (logged.ok === false) return logged;
    draft.invitations.set(invitationId, invitation);
    draft.invitationHashes.set(tokenDigest, invitationId);
    return { ok: true, value: { invitation, token } };
  });
}

export function revokeInvitation(ctx: CollaborationContext, actor: VerifiedPrincipal, invitationId: string): Result<void> {
  if (!collaborationIds.invitation.safeParse(invitationId).success) return denied;
  const now = ctx.clock.now();
  return transact(ctx, draft => {
    const row = draft.invitations.get(invitationId);
    const record = row && draft.registrations.get(row.engagementRef);
    if (!row || !record || row.registrationId !== record.registrationId || !isPending(row, now)) return denied;
    const auth = authorizeEngagement(ctx, draft, actor, 'revoke_invitation', {
      ...engagementScope(record), invitationRole: row.role,
    }, now);
    if (auth.ok === false) return auth;
    const logged = appendEngagementAudit(draft, record, auth.value, {
      action: 'revoke_invitation', targetType: 'invitation', targetRef: invitationId,
    }, now);
    if (logged.ok === false) return logged;
    draft.invitations.set(invitationId, { ...row, revokedAt: now });
    return { ok: true, value: undefined };
  });
}

export function redeemInvitation(ctx: CollaborationContext, token: string, assertion: unknown): Result<Grant> {
  if (typeof token !== 'string' || !tokenPattern.test(token)) return commitInvitationRedemption(ctx, token, undefined);
  try {
    const verified = ctx.identity.verify(assertion);
    return commitInvitationRedemption(ctx, token, verified.ok === true ? verified.value : undefined);
  } catch {
    return unusable;
  }
}

export function commitInvitationRedemption(
  ctx: CollaborationContext, token: string, verification: IdentityVerification | undefined,
): Result<Grant> {
  const now = ctx.clock.now();
  const result = transactAuditedReply<Grant>(ctx, draft => {
    const tokenDigest = typeof token === 'string' && tokenPattern.test(token) ? digest(ctx.hasher, token) : undefined;
    const invitationId = tokenDigest && draft.invitationHashes.get(tokenDigest);
    const row = invitationId && draft.invitations.get(invitationId);
    const record = row && draft.registrations.get(row.engagementRef);
    const known = record && row && record.registrationId === row.registrationId ? record : undefined;
    const refusal = (reason: AuditInvitationReason): Result<Result<Grant>> => {
      if (!known) rollDeploymentIfDue(draft, now, ctx.policy, true);
      const logged = draft.audit.append(known?.registrationId ?? draft.deploymentSegment, {
        actorRef: 'anonymous_unverified', action: 'invitation_redeemed', outcome: 'refused',
        refusalCode: 'invitation_unusable', targetType: 'invitation',
        targetRef: row ? row.invitationId : 'inv_0000000000000000',
        ...(known ? { engagementRef: known.engagementRef } : {}),
        reason,
      }, now);
      return logged.ok === true ? { ok: true, value: unusable } : logged;
    };
    if (!row || !known || !tokenDigest || row.tokenDigest !== tokenDigest) return refusal('unknown');
    if (row.revokedAt !== undefined) return refusal('revoked');
    if (!isPending(row, now)) return refusal('expired');
    if (known.closedAt !== null) return refusal('engagement_closed');
    if (!ctx.policy.registration.servedResidencies.includes(known.requiredResidency)) return refusal('residency_refused');

    const principal = verification && decodePrincipal(verification.principal);
    if (!verification || !principal || principal.identifierDigest !== row.identifierDigest) return refusal('identity_mismatch');
    if (principal.kind !== roleKind(row.role)) return refusal('role_kind_mismatch');
    const committed = draft.identities.get(row.identifierDigest);
    if (committed && committed.kind !== principal.kind) return refusal('role_kind_mismatch');
    const bootstrapId = draft.registrationGrants.get(row.registrationId);
    const bootstrap = bootstrapId && draft.grants.get(bootstrapId);
    if (!bootstrap || now >= bootstrap.endsAt) return refusal('expired');
    const grantId = 'grt_' + ctx.random.bytes(8).toString('hex');
    if (!collaborationIds.grant.safeParse(grantId).success || draft.grants.has(grantId) || wasRetiredId(draft, grantId)) return unavailable;

    const canonical = stageIdentity(draft, verification);
    if (canonical.ok === false) return refusal('identity_mismatch');
    const grant: Grant = {
      grantId, registrationId: known.registrationId, engagementRef: known.engagementRef,
      principalId: canonical.value.principalId, role: row.role, publicationIds: [],
      mode: 'active', createdAt: now, endsAt: bootstrap.endsAt,
    };
    const actor = { kind: 'active', grant } as const;
    const redeemed = appendEngagementAudit(draft, known, actor, {
      action: 'invitation_redeemed', targetType: 'invitation', targetRef: row.invitationId,
    }, now);
    if (redeemed.ok === false) return redeemed;
    const logged = appendEngagementAudit(draft, known, actor, {
      action: 'grant_created', targetType: 'grant', targetRef: grantId,
    }, now);
    if (logged.ok === false) return logged;
    draft.grants.set(grantId, grant);
    draft.invitations.delete(row.invitationId);
    draft.invitationHashes.delete(tokenDigest);
    return { ok: true, value: { ok: true, value: grant } };
  });
  return result.ok === true ? result : unusable;
}

export function addPublicationToGrant(
  ctx: CollaborationContext, actor: VerifiedPrincipal, grantId: string, publicationId: string,
): Result<void> {
  if (!collaborationIds.grant.safeParse(grantId).success || !collaborationIds.publication.safeParse(publicationId).success) return denied;
  const now = ctx.clock.now();
  return transact(ctx, draft => {
    const grant = draft.grants.get(grantId);
    const record = grant && draft.registrations.get(grant.engagementRef);
    const publication = draft.publications.get(publicationId);
    if (!grant || !record || !publication || publication.engagementRef !== record.engagementRef ||
      publication.withdrawnAt !== undefined || grant.registrationId !== record.registrationId) return denied;
    const auth = authorizeEngagement(ctx, draft, actor, 'grant_publication', {
      ...engagementScope(record), targetGrantId: grantId, publicationId,
    }, now);
    if (auth.ok === false) return auth;
    const admitted = validateStoredPublication(publication);
    if (admitted.ok === false) return admitted;
    if (grant.publicationIds.includes(publicationId)) return { ok: true, value: undefined };
    if (grant.publicationIds.length >= 2000) return bounds;
    const logged = appendEngagementAudit(draft, record, auth.value, {
      action: 'grant_publication', targetType: 'grant', targetRef: grantId, correlationRef: publicationId,
    }, now);
    if (logged.ok === false) return logged;
    draft.grants.set(grantId, { ...grant, publicationIds: [...grant.publicationIds, publicationId] });
    return { ok: true, value: undefined };
  });
}

export function endGrant(
  ctx: CollaborationContext, actor: VerifiedPrincipal, grantId: string, reason: EndGrantReason,
): Result<void> {
  if (!collaborationIds.grant.safeParse(grantId).success || (reason !== 'revoked' && reason !== 'self')) return denied;
  const now = ctx.clock.now();
  return transact(ctx, draft => {
    const grant = draft.grants.get(grantId);
    const record = grant && draft.registrations.get(grant.engagementRef);
    if (!grant || !record || record.registrationId !== grant.registrationId) return denied;
    const auth = authorizeEngagement(ctx, draft, actor, 'end_grant', { ...engagementScope(record), targetGrantId: grantId }, now);
    if (auth.ok === false) return auth;
    if (auth.value.kind === 'deployment' || (auth.value.grant.principalId === grant.principalId) !== (reason === 'self')) return denied;
    if (record.closedAt === null && grant.role === 'internal_admin' && !Array.from(draft.grants.values()).some(other =>
      other.grantId !== grantId && other.registrationId === record.registrationId && other.role === 'internal_admin' &&
      other.mode === 'active' && other.endedAt === undefined && other.createdAt <= now && now < other.endsAt,
    )) return uncovered;
    const logged = appendEngagementAudit(draft, record, auth.value, {
      action: 'end_grant', targetType: 'grant', targetRef: grantId,
    }, now);
    if (logged.ok === false) return logged;
    draft.grants.set(grantId, { ...grant, endedAt: now, endedReason: reason });
    return { ok: true, value: undefined };
  });
}
