import { collaborationIds, EngagementRefSchema, type EngagementRegistration, type Result, type VerifiedPrincipal } from './contracts';
import { rollDeploymentIfDue } from './audit';
import { authorize, type Authorization } from './authorize';
import { addCalendarYears, appendEngagementAudit, auditRetiredRefusal, authorizeEngagement, engagementScope } from './engagements';
import type { CollaborationPolicy } from './policy';
import { affectedRegistrations, isCommittedPrincipal, protectedPublicationIds, type CollaborationContext,
  type RetentionChange, type StoreDelta, type StoreSnapshot } from './store';

export interface RetentionPreview {
  engagementRef: string;
  expiredInvitations: number;
  ordinaryContentDue: boolean;
  evidenceDue: boolean;
  legalHold: boolean;
}

export interface ErasurePlan {
  identityEntries: number;
  invitations: number;
  grants: number;
  requestRecipients: number;
  contributions: number;
  pseudonymisedDecisionStreams: number;
  engagementAliases: number;
  deploymentAliases: number;
  manualFollowUp: readonly ('staff_p2' | 'exported_copies')[];
}

export interface RetiredRange {
  segmentId: string;
  count: number;
  headDigest: string;
  closedAt: number;
  retiredAt: number;
}

const denied = Object.freeze({ ok: false, code: 'not_found_or_forbidden' } as const);
const held = Object.freeze({ ok: false, code: 'legal_hold' } as const);
const uncovered = Object.freeze({ ok: false, code: 'grant_does_not_cover_evidence' } as const);
const auditUnavailable = Object.freeze({ ok: false, code: 'audit_unavailable' } as const);
const dayMs = 86_400_000;

function invitationIds(snapshot: StoreSnapshot, record: EngagementRegistration, purgeDays: number, now: number): string[] {
  return Array.from(snapshot.invitations.values()).filter(invitation => invitation.registrationId === record.registrationId &&
    now - (invitation.revokedAt ?? invitation.expiresAt) >= purgeDays * dayMs).map(invitation => invitation.invitationId);
}

function contentIsDue(record: EngagementRegistration, contentDays: number, now: number): boolean {
  return record.closedAt !== null && now - record.closedAt >= contentDays * dayMs;
}

export function evaluateRetention(snapshot: StoreSnapshot, policy: CollaborationPolicy, previewNow: number): RetentionPreview[] {
  if (!Number.isSafeInteger(previewNow) || previewNow < 0) return [];
  return Array.from(snapshot.registrations.values(), record => ({
    engagementRef: record.engagementRef,
    expiredInvitations: invitationIds(snapshot, record, policy.invitations.purgeDays, previewNow).length,
    ordinaryContentDue: contentIsDue(record, policy.retention.contentDays, previewNow),
    evidenceDue: record.closedAt !== null && previewNow >= addCalendarYears(record.closedAt, policy.retention.evidenceYears),
    legalHold: record.legalHold,
  }));
}

function ordinaryMaterialCount(draft: StoreDelta, ref: string): number {
  const protectedIds = protectedPublicationIds(draft);
  const requests = Array.from(draft.contributionRequests.values()).filter(request => request.engagementRef === ref).length;
  const contributions = Array.from(draft.contributions.values()).filter(row => row.engagementRef === ref).length;
  const publications = Array.from(draft.publications.values()).filter(row => row.engagementRef === ref && !protectedIds.has(row.publicationId)).length;
  return requests + contributions + publications;
}

function stageRetirement(
  ctx: CollaborationContext, draft: StoreDelta, actor: VerifiedPrincipal, record: EngagementRegistration, now: number,
): Result<NonNullable<RetentionChange['retirement']>> {
  const liveMarkers = Array.from(draft.retiredRegistrations.values()).filter(marker => now < marker.expiresAt).length;
  if (draft.retirementMarkerUses >= ctx.policy.reserves.markers || liveMarkers >= ctx.policy.audit.maxMarkers) return auditUnavailable;
  rollDeploymentIfDue(draft, now, ctx.policy);
  const { count, headDigest } = draft.audit.checkpoint(record.registrationId);
  const checkpoint = { registrationId: record.registrationId, count, headDigest, retiredAt: now,
    expiresAt: now + ctx.policy.retention.checkpointDays * dayMs };
  const marker = { registrationId: record.registrationId, engagementRef: record.engagementRef, generation: record.generation,
    retiredAt: now, expiresAt: now + ctx.policy.retention.markerDays * dayMs };
  const common = {
    actorRef: draft.audit.assignAlias(draft.deploymentSegment, actor.principalId),
    engagementRef: record.engagementRef, targetType: 'registration', targetRef: record.registrationId, outcome: 'allowed',
  } as const;
  const first = draft.audit.appendReserved(draft.deploymentSegment, { ...common, action: 'retention_checkpoint', count, sourceHeadDigest: headDigest }, now);
  if (first.ok === false) return first;
  const second = draft.audit.appendReserved(draft.deploymentSegment, { ...common, action: 'engagement_retired' }, now);
  return second.ok === true ? { ok: true, value: { checkpoint, marker } } : second;
}

export function applyRetention(ctx: CollaborationContext, actor: VerifiedPrincipal, engagementRef: string): Result<{ deleted: number }> {
  if (!EngagementRefSchema.safeParse(engagementRef).success) return denied;
  const result = ctx.store.transactRetention(draft => {
    const now = ctx.clock.now();
    const record = draft.registrations.get(engagementRef);
    if (!record) {
      const refused = auditRetiredRefusal(ctx, draft, engagementRef, 'execute_retention', now);
      return refused.ok === false ? refused : { ok: true, value: { now, change: 'retired_refusal' } };
    }
    const authorized = authorizeEngagement(ctx, draft, actor, 'execute_retention', engagementScope(record), now);
    if (authorized.ok === false) return authorized;
    if (record.legalHold) return held;
    const expiredInvitationIds = invitationIds(draft, record, ctx.policy.invitations.purgeDays, now);
    const ordinaryCount = contentIsDue(record, ctx.policy.retention.contentDays, now) ? ordinaryMaterialCount(draft, engagementRef) : 0;
    const work = { record, expiredInvitationIds, ordinaryContentDue: ordinaryCount > 0 };
    if (record.finalExpiry !== null && now >= record.finalExpiry) {
      const retirement = stageRetirement(ctx, draft, actor, record, now);
      return retirement.ok === true ? { ok: true, value: { now, change: { ...work, retirement: retirement.value } } } : retirement;
    }
    const count = expiredInvitationIds.length + ordinaryCount;
    if (count === 0) return { ok: true, value: { now, change: null } };
    const logged = appendEngagementAudit(draft, record, authorized.value, {
      action: 'execute_retention', targetType: 'registration', targetRef: record.registrationId, count,
    }, now);
    return logged.ok === true ? { ok: true, value: { now, change: work } } : logged;
  }, ctx.authority.deploymentAdmins);
  return result.ok === true ? result.value : result;
}

export function eraseParticipant(ctx: CollaborationContext, actor: VerifiedPrincipal, principalId: string): Result<ErasurePlan> {
  if (actor.kind !== 'internal' || !collaborationIds.principal.safeParse(principalId).success) return denied;
  return ctx.store.transactErasure(draft => {
    if (!isCommittedPrincipal(draft, actor)) return denied;
    const identity = Array.from(draft.identities.values()).find(entry => entry.principalId === principalId);
    if (!identity) return denied;
    const now = ctx.clock.now();
    const replacementRegistrationGrants = new Map<string, string>();
    const erasure = { principalId, identifierDigest: identity.identifierDigest, replacementRegistrationGrants };
    const affected = affectedRegistrations(draft, identity);
    if (!affected.length && !ctx.authority.deploymentAdmins.includes(actor.principalId)) return denied;

    const authorities = new Map<string, Authorization>();
    for (const record of affected) {
      const allowed = authorizeEngagement(ctx, draft, actor, 'erase_participant', { ...engagementScope(record), participantId: principalId }, now);
      if (allowed.ok === false) return allowed;
      authorities.set(record.registrationId, allowed.value);
    }
    if (affected.some(record => record.legalHold)) return held;
    for (const record of affected) {
      const initialGrantId = draft.registrationGrants.get(record.registrationId);
      const initial = initialGrantId && draft.grants.get(initialGrantId);
      if (!initial) return denied;
      const replacingInitial = initial.principalId === principalId;
      const coverage = Math.max(now, record.finalExpiry ?? now, replacingInitial ? initial.endsAt - 1 : now);
      const replacement = Array.from(draft.grants.values()).find(grant => grant.registrationId === record.registrationId &&
        grant.principalId !== principalId && grant.role === 'internal_admin' &&
        grant.mode === (record.closedAt === null ? 'active' : 'maintenance') &&
        grant.createdAt <= now && grant.endedAt === undefined && grant.endsAt > coverage);
      if (!replacement) return uncovered;
      if (replacingInitial) replacementRegistrationGrants.set(record.registrationId, replacement.grantId);
    }
    for (const record of affected) {
      const authorization = authorities.get(record.registrationId);
      if (!authorization) return denied;
      const logged = appendEngagementAudit(draft, record, authorization, {
        action: 'erase_participant', targetType: 'registration', targetRef: record.registrationId,
      }, now);
      if (logged.ok === false) return logged;
    }
    if (!affected.length) {
      rollDeploymentIfDue(draft, now, ctx.policy, true);
      const segment = draft.deploymentSegment;
      const logged = draft.audit.append(segment, {
        actorRef: draft.audit.assignAlias(segment, actor.principalId), action: 'erase_participant', targetType: 'participant',
        targetRef: 'par_0000000000000000', outcome: 'allowed',
      }, now);
      if (logged.ok === false) return logged;
    }
    return { ok: true, value: erasure };
  });
}

export function retireDeploymentSegment(ctx: CollaborationContext, actor: VerifiedPrincipal, segmentId: string): Result<RetiredRange> {
  return ctx.store.transactDeploymentRetirement(draft => {
    if (!isCommittedPrincipal(draft, actor)) return denied;
    const now = ctx.clock.now();
    const approved = authorize(actor, [], 'expire_deployment_segment', { kind: 'deployment_segment', segmentId }, now, ctx.authority);
    if (approved.ok === false) return approved;
    rollDeploymentIfDue(draft, now, ctx.policy);
    const segment = draft.audit.deploymentSegments().find(candidate => candidate.id === segmentId);
    if (!segment || segment.closedAt === null || now - segment.closedAt < ctx.policy.retention.deploymentDays * dayMs) return denied;
    const references = new Set(draft.audit.readSegment(segmentId)
      .filter(event => event.targetType === 'registration').map(event => event.targetRef));
    if (Array.from(draft.registrations.values()).some(record => record.legalHold && references.has(record.registrationId))) return held;
    const destination = draft.deploymentSegment;
    const { count, headDigest } = draft.audit.checkpoint(segmentId);
    const logged = draft.audit.appendReserved(destination, {
      actorRef: draft.audit.assignAlias(destination, actor.principalId), action: 'deployment_segment_retired',
      targetType: 'deployment_segment', targetRef: segmentId, count, outcome: 'allowed',
    }, now);
    return logged.ok === true ? { ok: true, value: { segmentId, count, headDigest, closedAt: segment.closedAt, retiredAt: now } } : logged;
  });
}
