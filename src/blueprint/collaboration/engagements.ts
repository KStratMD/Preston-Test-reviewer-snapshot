import { z } from 'zod';
import { authorize, type Authorization, type AuthorizationResource } from './authorize';
import { rollDeploymentIfDue, type AuditEventInput } from './audit';
import {
  collaborationIds, EngagementRefSchema, snapshotOwnData, type Action, type EngagementRegistration, type Grant,
  type IdentityVerification, type Result, type VerifiedPrincipal,
} from './contracts';
import { isCommittedPrincipal, stageIdentity, transactAuditedReply, wasRetiredId, type CollaborationContext, type StoreDelta } from './store';

const registrationInput = z.strictObject({
  engagementRef: EngagementRefSchema,
  retentionClass: z.string().min(1).max(64),
  requiredResidency: z.string().min(1).max(64),
  plannedClose: z.iso.date(),
});
export type RegistrationInput = z.infer<typeof registrationInput>;
type EngagementResource = Extract<AuthorizationResource, { kind: 'engagement' }>;

const denied = Object.freeze({ ok: false, code: 'not_found_or_forbidden' } as const);
const uncovered = Object.freeze({ ok: false, code: 'grant_does_not_cover_evidence' } as const);
const bounds = Object.freeze({ ok: false, code: 'bounds_exceeded' } as const);
const dayMs = 86_400_000;

export function decodeRegistration(input: unknown): Result<RegistrationInput> {
  const parsed = registrationInput.safeParse(snapshotOwnData(input));
  return parsed.success ? { ok: true, value: parsed.data } : denied;
}

export function addCalendarYears(at: number, years: number): number {
  const date = new Date(at);
  return date.setUTCFullYear(date.getUTCFullYear() + years);
}

export function engagementScope(record: EngagementRegistration): EngagementResource {
  return {
    kind: 'engagement',
    engagementRef: record.engagementRef,
    registrationId: record.registrationId,
    closed: record.closedAt !== null,
    finalExpiry: record.finalExpiry,
  };
}

export function authorizeEngagement(
  ctx: CollaborationContext, draft: StoreDelta, principal: VerifiedPrincipal, action: Action,
  resource: EngagementResource, now: number,
): Result<Authorization> {
  if (!isCommittedPrincipal(draft, principal)) return denied;
  return authorize(principal, [...draft.grants.values()], action, resource, now, ctx.authority);
}

export function appendEngagementAudit(
  draft: StoreDelta, record: EngagementRegistration, allowed: Authorization,
  event: Omit<AuditEventInput, 'actorRef' | 'role' | 'engagementRef' | 'outcome'> & { outcome?: AuditEventInput['outcome'] },
  now: number, useReserve = false,
): Result<void> {
  const role = allowed.kind === 'deployment' ? undefined : allowed.grant.role;
  const principalId = allowed.kind === 'deployment' ? allowed.principalId : allowed.grant.principalId;
  const segment = allowed.kind === 'deployment' ? draft.deploymentSegment : record.registrationId;
  const input: AuditEventInput = {
    ...event,
    actorRef: draft.audit.assignAlias(segment, principalId),
    ...(role ? { role } : {}),
    engagementRef: record.engagementRef,
    outcome: event.outcome ?? 'allowed',
  };
  const ordinary = draft.audit.append(segment, input, now);
  const result = ordinary.ok === false && useReserve ? draft.audit.appendReserved(segment, input, now) : ordinary;
  return result.ok === true ? { ok: true, value: undefined } : result;
}

export function auditRetiredRefusal(ctx: CollaborationContext, draft: StoreDelta, engagementRef: string, action: Action, now: number): Result<Result<never>> {
  const marker = draft.retiredRegistrations.get(engagementRef);
  if (!marker) return denied;
  if (now >= marker.expiresAt) return { ok: true, value: denied };
  rollDeploymentIfDue(draft, now, ctx.policy, true);
  const logged = draft.audit.append(draft.deploymentSegment, {
    actorRef: 'anonymous_retired', action, outcome: 'refused', refusalCode: denied.code,
    engagementRef, targetType: 'registration', targetRef: marker.registrationId,
  }, now);
  return logged.ok === true ? { ok: true, value: denied } : logged;
}

export function registerEngagement(
  ctx: CollaborationContext, verification: IdentityVerification, input: RegistrationInput,
): Result<EngagementRegistration> {
  const decoded = decodeRegistration(input);
  if (decoded.ok === false) return decoded;
  const request = decoded.value;
  const now = ctx.clock.now();

  return ctx.store.transact(draft => {
    const staged = stageIdentity(draft, verification);
    if (staged.ok === false) return staged;
    const actor = staged.value;
    const allowed = authorize(actor, [], 'register_engagement', { kind: 'registration', engagementRef: request.engagementRef },
      now, ctx.authority);
    if (allowed.ok === false) return allowed;
    if (!ctx.policy.registration.servedResidencies.includes(request.requiredResidency)) {
      return { ok: false, code: 'residency_refused' };
    }
    const start = Date.parse(request.plannedClose + 'T00:00:00.000Z');
    const endsAt = addCalendarYears(start, ctx.policy.retention.evidenceYears) + dayMs;
    if (!Number.isSafeInteger(endsAt) || endsAt <= now) return bounds;
    const retired = draft.retiredRegistrations.get(request.engagementRef);
    if (draft.registrations.has(request.engagementRef) || (retired && now < retired.expiresAt)) return denied;
    const activeRegistrations = Array.from(draft.registrations.values()).filter(record => record.closedAt === null).length;
    if (activeRegistrations >= ctx.policy.registration.maxActive ||
      draft.generation >= Number.MAX_SAFE_INTEGER) return bounds;

    const registrationId = 'reg_' + ctx.random.bytes(8).toString('hex');
    const grantId = 'grt_' + ctx.random.bytes(8).toString('hex');
    if (!collaborationIds.registration.safeParse(registrationId).success ||
      !collaborationIds.grant.safeParse(grantId).success || draft.registrationGrants.has(registrationId) ||
      draft.grants.has(grantId) || wasRetiredId(draft, registrationId) || wasRetiredId(draft, grantId)) return bounds;

    const record: EngagementRegistration = {
      ...request, registrationId, generation: draft.generation + 1, registeredAt: now,
      closedAt: null, finalExpiry: null, legalHold: false,
    };
    const grant: Grant = {
      grantId, registrationId, engagementRef: request.engagementRef, principalId: actor.principalId,
      role: 'internal_admin', publicationIds: [], mode: 'active', createdAt: now, endsAt,
    };
    rollDeploymentIfDue(draft, now, ctx.policy, true);
    const logged = appendEngagementAudit(draft, record, allowed.value, {
      action: 'register_engagement', targetType: 'registration', targetRef: registrationId,
    }, now);
    if (logged.ok === false) return logged;
    draft.registrations.set(record.engagementRef, record);
    draft.grants.set(grantId, grant);
    draft.registrationGrants.set(registrationId, grantId);
    draft.generation = record.generation;
    return { ok: true, value: record };
  }, now);
}

export function closeEngagement(ctx: CollaborationContext, actor: VerifiedPrincipal, engagementRef: string): Result<void> {
  const now = ctx.clock.now();
  const expiry = addCalendarYears(now, ctx.policy.retention.evidenceYears);
  if (!Number.isSafeInteger(expiry)) return bounds;
  return transactAuditedReply<void>(ctx, draft => {
    const record = draft.registrations.get(engagementRef);
    if (!record) return auditRetiredRefusal(ctx, draft, engagementRef, 'close_engagement', now);
    const authorization = authorizeEngagement(ctx, draft, actor, 'close_engagement', engagementScope(record), now);
    if (authorization.ok === false) return authorization;
    const covered = Array.from(draft.grants.values()).some(grant =>
      grant.registrationId === record.registrationId && grant.role === 'internal_admin' && grant.mode === 'active' &&
      grant.endedAt === undefined && grant.createdAt <= now && grant.endsAt > expiry,
    );
    if (!covered) return uncovered;
    const logged = appendEngagementAudit(draft, record, authorization.value, {
      action: 'close_engagement', targetType: 'registration', targetRef: record.registrationId,
    }, now);
    if (logged.ok === false) return logged;
    for (const grant of draft.grants.values()) {
      if (grant.registrationId !== record.registrationId || grant.endedAt !== undefined) continue;
      const next: Grant = grant.role === 'internal_admin' && grant.createdAt <= now && now < grant.endsAt
        ? { ...grant, mode: 'maintenance' }
        : { ...grant, endedAt: now, endedReason: 'engagement_closed' };
      draft.grants.set(grant.grantId, next);
    }
    draft.registrations.set(engagementRef, { ...record, closedAt: now, finalExpiry: expiry });
    return { ok: true, value: { ok: true, value: undefined } };
  }, now);
}

export function setLegalHold(ctx: CollaborationContext, actor: VerifiedPrincipal, engagementRef: string, held: boolean): Result<void> {
  if (typeof held !== 'boolean') return denied;
  const now = ctx.clock.now();
  return transactAuditedReply<void>(ctx, draft => {
    const record = draft.registrations.get(engagementRef);
    if (!record) return auditRetiredRefusal(ctx, draft, engagementRef, 'set_legal_hold', now);
    const authorization = authorizeEngagement(ctx, draft, actor, 'set_legal_hold', engagementScope(record), now);
    if (authorization.ok === false) return authorization;
    const logged = appendEngagementAudit(draft, record, authorization.value, {
      action: 'set_legal_hold', targetType: 'registration', targetRef: record.registrationId, count: held ? 1 : 0,
    }, now, record.legalHold && !held);
    if (logged.ok === false) return logged;
    draft.registrations.set(engagementRef, { ...record, legalHold: held });
    return { ok: true, value: { ok: true, value: undefined } };
  }, now);
}
