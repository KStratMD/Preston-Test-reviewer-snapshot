import type { Authorization } from './authorize';
import {
  roleKind, collaborationIds, type EngagementRegistration, type Grant, type Publication, type Result, type VerifiedPrincipal,
} from './contracts';
import { appendEngagementAudit, auditRetiredRefusal, authorizeEngagement, engagementScope } from './engagements';
import { isCommittedPrincipal, transact, transactAuditedReply, type CollaborationContext, type StoreDelta } from './store';
import { validateExternalProjection } from './validateExternalProjection';

const denied = Object.freeze({ ok: false, code: 'not_found_or_forbidden' } as const);
type PublicationRefusal = 'publication_integrity' | 'publication_withdrawn';
export type PublicationView = Omit<Publication, 'publishedBy'> & { publishedBy?: string; superseded: boolean };

function hasInternalAudience(model: unknown): boolean {
  if (!model || typeof model !== 'object') return false;
  try {
    return Object.getOwnPropertyDescriptor(model, 'audience')?.value === 'internal_full';
  } catch {
    return false;
  }
}

export function validateStoredPublication(publication: Publication): Result<Publication> {
  const projection = validateExternalProjection(publication.model);
  if (!projection.ok || projection.value.baselineRef !== publication.baselineExternalRef ||
    projection.digest !== publication.audienceDigest) return { ok: false, code: 'publication_integrity' };
  return { ok: true, value: { ...publication, model: projection.value } };
}

export function auditedPublicationRefusal(
  draft: StoreDelta, record: EngagementRegistration, allowed: Authorization,
  notice: {
    action: 'view_publication' | 'withdraw_publication' | 'export_engagement' | 'export_own' | 'export_participant';
    publicationId: string;
    code: PublicationRefusal;
  },
  now: number,
): Result<Result<never>> {
  const logged = appendEngagementAudit(draft, record, allowed, {
    action: notice.action, outcome: 'refused', refusalCode: notice.code, targetType: 'publication', targetRef: notice.publicationId,
  }, now);
  return logged.ok === true ? { ok: true, value: { ok: false, code: notice.code } } : logged;
}

function supersededPublications(publications: ReadonlyMap<string, Publication>, engagementRef: string): ReadonlySet<string> {
  const laterBaselines = new Set<string>();
  const superseded = new Set<string>();
  for (const item of Array.from(publications.values()).reverse()) {
    if (item.engagementRef !== engagementRef) continue;
    if (laterBaselines.size > 1 || (laterBaselines.size === 1 && !laterBaselines.has(item.baselineExternalRef))) {
      superseded.add(item.publicationId);
    }
    laterBaselines.add(item.baselineExternalRef);
  }
  return superseded;
}

function presentation(publication: Publication, allowed: Authorization, superseded: boolean): PublicationView {
  const { publicationId, engagementRef, baselineExternalRef, audienceDigest, model, publishedAt, publishedBy, withdrawnAt } = publication;
  return {
    publicationId, engagementRef, baselineExternalRef, audienceDigest, model, publishedAt, superseded,
    ...(withdrawnAt === undefined ? {} : { withdrawnAt }),
    ...(publishedBy !== null && allowed.kind !== 'deployment' && roleKind(allowed.grant.role) === 'internal' ? { publishedBy } : {}),
  };
}

export function publishProjection(
  ctx: CollaborationContext, actor: VerifiedPrincipal, engagementRef: string, model: unknown,
): Result<Publication> {
  const now = ctx.clock.now();
  return transact(ctx, draft => {
    const record = draft.registrations.get(engagementRef);
    if (!record) return denied;
    const allowed = authorizeEngagement(ctx, draft, actor, 'publish', engagementScope(record), now);
    if (allowed.ok === false) return allowed;
    if (hasInternalAudience(model)) return { ok: false, code: 'internal_audience_refused' };
    const projection = validateExternalProjection(model);
    if (!projection.ok) return { ok: false, code: 'projection_invalid' };
    const publicationId = 'pub_' + ctx.random.bytes(8).toString('hex');
    if (!collaborationIds.publication.safeParse(publicationId).success || draft.publications.has(publicationId)) {
      return { ok: false, code: 'bounds_exceeded' };
    }
    const publication: Publication = {
      publicationId, engagementRef, baselineExternalRef: projection.value.baselineRef,
      audienceDigest: projection.digest, model: projection.value,
      publishedBy: allowed.value.kind === 'deployment' ? allowed.value.principalId : allowed.value.grant.principalId,
      publishedAt: now,
    };
    const logged = appendEngagementAudit(draft, record, allowed.value, {
      action: 'publish', targetType: 'publication', targetRef: publicationId,
    }, now);
    if (logged.ok === false) return logged;
    draft.publications.set(publicationId, publication);
    return { ok: true, value: publication };
  });
}

export function withdrawPublication(ctx: CollaborationContext, actor: VerifiedPrincipal, publicationId: string): Result<void> {
  const now = ctx.clock.now();
  return transactAuditedReply<void>(ctx, draft => {
    const publication = draft.publications.get(publicationId);
    const record = publication && draft.registrations.get(publication.engagementRef);
    if (!publication || !record) return denied;
    const allowed = authorizeEngagement(ctx, draft, actor, 'withdraw_publication', { ...engagementScope(record), publicationId }, now);
    if (allowed.ok === false) return allowed;
    if (publication.withdrawnAt !== undefined) {
      return auditedPublicationRefusal(draft, record, allowed.value, {
        action: 'withdraw_publication', publicationId, code: 'publication_withdrawn',
      }, now);
    }
    const logged = appendEngagementAudit(draft, record, allowed.value, {
      action: 'withdraw_publication', targetType: 'publication', targetRef: publicationId,
    }, now);
    if (logged.ok === false) return logged;
    draft.publications.set(publicationId, { ...publication, withdrawnAt: now });
    return { ok: true, value: { ok: true, value: undefined } };
  });
}

export function readPublication(ctx: CollaborationContext, actor: VerifiedPrincipal, publicationId: string): Result<PublicationView> {
  const now = ctx.clock.now();
  return transactAuditedReply<PublicationView>(ctx, draft => {
    const publication = draft.publications.get(publicationId);
    const record = publication && draft.registrations.get(publication.engagementRef);
    if (!publication || !record) return denied;
    const allowed = authorizeEngagement(ctx, draft, actor, 'view_publication', { ...engagementScope(record), publicationId }, now);
    if (allowed.ok === false) return allowed;
    if (publication.withdrawnAt !== undefined) {
      return auditedPublicationRefusal(draft, record, allowed.value, {
        action: 'view_publication', publicationId, code: 'publication_withdrawn',
      }, now);
    }
    const admitted = validateStoredPublication(publication);
    if (admitted.ok === false) {
      return auditedPublicationRefusal(draft, record, allowed.value, {
        action: 'view_publication', publicationId, code: 'publication_integrity',
      }, now);
    }
    const superseded = supersededPublications(draft.publications, record.engagementRef).has(publicationId);
    const logged = appendEngagementAudit(draft, record, allowed.value, {
      action: 'view_publication', targetType: 'publication', targetRef: publicationId,
    }, now);
    if (logged.ok === false) return logged;
    return { ok: true, value: { ok: true, value: presentation(admitted.value, allowed.value, superseded) } };
  });
}

function canList(grant: Grant, actor: VerifiedPrincipal, registrationId: string, now: number): boolean {
  return grant.registrationId === registrationId && grant.principalId === actor.principalId &&
    roleKind(grant.role) === actor.kind && grant.mode === 'active' && grant.endedAt === undefined &&
    grant.createdAt <= now && now < grant.endsAt;
}

export function listPublications(
  ctx: CollaborationContext, actor: VerifiedPrincipal, engagementRef: string,
): Result<readonly PublicationView[]> {
  const now = ctx.clock.now();
  return transactAuditedReply<readonly PublicationView[]>(ctx, draft => {
    const record = draft.registrations.get(engagementRef);
    if (!record) return auditRetiredRefusal(ctx, draft, engagementRef, 'view_publication', now);
    if (record.closedAt !== null || !isCommittedPrincipal(draft, actor)) return denied;
    const grant = [...draft.grants.values()].find(candidate => canList(candidate, actor, record.registrationId, now));
    if (!grant) return denied;

    const visible: PublicationView[] = [];
    const scope = engagementScope(record);
    const superseded = supersededPublications(draft.publications, engagementRef);
    for (const [publicationId, publication] of draft.publications) {
      if (publication.engagementRef !== engagementRef || publication.withdrawnAt !== undefined) continue;
      const allowed = authorizeEngagement(ctx, draft, actor, 'view_publication', { ...scope, publicationId }, now);
      if (!allowed.ok) continue;
      const admitted = validateStoredPublication(publication);
      if (admitted.ok === false) {
        return auditedPublicationRefusal(draft, record, allowed.value, {
          action: 'view_publication', publicationId, code: 'publication_integrity',
        }, now);
      }
      visible.push(presentation(admitted.value, allowed.value, superseded.has(publicationId)));
    }
    const logged = appendEngagementAudit(draft, record, { kind: 'active', grant }, {
      action: 'view_publication', targetType: 'engagement', targetRef: engagementRef,
    }, now);
    return logged.ok === true ? { ok: true, value: { ok: true, value: visible } } : logged;
  }, now);
}
