import { projectActor, type AuditEvent, type AuditInvitationReason, type AuditTarget, type AuditView } from './audit';
import type { Authorization } from './authorize';
import {
  EngagementRefSchema, roleKind, type CollabAcceptance, type Contribution, type EngagementRegistration,
  type ExternalProjection, type Grant, type Publication, type Refusal, type RehearsalEnvelope, type Result, type Role, type VerifiedPrincipal,
} from './contracts';
import { appendEngagementAudit, auditRetiredRefusal, authorizeEngagement, engagementScope } from './engagements';
import { auditedPublicationRefusal, validateStoredPublication } from './publications';
import { transactAuditedReply, type CollaborationContext, type StoreDelta } from './store';

export interface ExportedPublication {
  publicationId: string;
  baselineExternalRef: string;
  audienceDigest: string;
  model: ExternalProjection;
  publishedAt: number;
  withdrawnAt?: number;
}

export type StaffAuditRow = AuditView[number] & {
  actorAlias: string;
  targetType: AuditTarget;
  role?: Role;
  refusalCode?: Refusal;
  reason?: AuditInvitationReason;
};

export type ExportedAuditRow = Omit<StaffAuditRow, 'refusalCode' | 'reason'>;

export interface EngagementExport {
  engagementRef: string;
  registrationId: string;
  registeredAt: number;
  closedAt: number | null;
  finalExpiry: number | null;
  legalHold: boolean;
  publications: readonly ExportedPublication[];
  audit: readonly ExportedAuditRow[];
}

export type ExportedContribution = Pick<Contribution,
  'contributionId' | 'requestId' | 'text' | 'submittedAt' | 'submittedRole' | 'participantAlias' | 'status'
>;
export type ExportedParticipantDecision = Pick<CollabAcceptance,
  'acceptanceId' | 'publicationId' | 'baselineExternalRef' | 'audienceDigest' | 'role' |
  'disposition' | 'statementVersion' | 'recordedAt' | 'assurance'
> & {
  conditions: readonly { conditionId: string; text: string; disposition?: { statement: string; disposedAt: number } }[];
  withdrawnAt?: number;
};
export interface ParticipantExport {
  engagementRef: string;
  participantAlias: string;
  contributions: readonly ExportedContribution[];
  decisions: readonly ExportedParticipantDecision[];
  publications: readonly ExportedPublication[];
  audit: AuditView;
}

const denied = Object.freeze({ ok: false, code: 'not_found_or_forbidden' } as const);
const dayMs = 86_400_000;

function exportedPublication(row: Publication): ExportedPublication {
  const { publicationId, baselineExternalRef, audienceDigest, model, publishedAt, withdrawnAt } = row;
  return { publicationId, baselineExternalRef, audienceDigest, model, publishedAt,
    ...(withdrawnAt === undefined ? {} : { withdrawnAt }) };
}

function staffView(events: readonly AuditEvent[]): readonly StaffAuditRow[] {
  return events.map(event => ({
    action: event.action,
    outcome: event.outcome,
    targetAlias: event.targetRef,
    at: event.at,
    actorAlias: event.actorRef,
    targetType: event.targetType,
    ...(event.role === undefined ? {} : { role: event.role }),
    ...(event.refusalCode === undefined ? {} : { refusalCode: event.refusalCode }),
    ...(event.reason === undefined ? {} : { reason: event.reason }),
  }));
}

export function readAudit(ctx: CollaborationContext, actor: VerifiedPrincipal, engagementRef: string): Result<AuditView> {
  const now = ctx.clock.now();
  return transactAuditedReply<AuditView>(ctx, draft => {
    const record = draft.registrations.get(engagementRef);
    if (!record) return auditRetiredRefusal(ctx, draft, engagementRef, 'read_audit', now);
    const allowed = authorizeEngagement(ctx, draft, actor, 'read_audit', {
      ...engagementScope(record), ownerPrincipalId: actor.principalId,
    }, now);
    if (allowed.ok === false) return allowed;

    const events = draft.audit.readSegment(record.registrationId);
    if (allowed.value.kind === 'deployment') return denied;
    const alias = draft.audit.lookupAlias(record.registrationId, allowed.value.grant.principalId);
    const view = roleKind(allowed.value.grant.role) === 'internal'
      ? staffView(events)
      : alias === undefined ? [] : projectActor(events, alias);
    const logged = appendEngagementAudit(draft, record, allowed.value, {
      action: 'read_audit', targetType: 'engagement', targetRef: engagementRef,
    }, now);
    return logged.ok === true ? { ok: true, value: { ok: true, value: view } } : logged;
  }, now);
}

export function exportEngagement(
  ctx: CollaborationContext, actor: VerifiedPrincipal, engagementRef: string,
): Result<RehearsalEnvelope<EngagementExport>> {
  const now = ctx.clock.now();
  return transactAuditedReply<RehearsalEnvelope<EngagementExport>>(ctx, draft => {
    const record = draft.registrations.get(engagementRef);
    if (!record) return auditRetiredRefusal(ctx, draft, engagementRef, 'export_engagement', now);
    const allowed = authorizeEngagement(ctx, draft, actor, 'export_engagement', engagementScope(record), now);
    if (allowed.ok === false) return allowed;

    const publications: ExportedPublication[] = [];
    for (const item of draft.publications.values()) {
      if (item.engagementRef !== engagementRef) continue;
      const parsed = validateStoredPublication(item);
      if (parsed.ok === false) {
        return auditedPublicationRefusal(draft, record, allowed.value, {
          action: 'export_engagement', publicationId: item.publicationId, code: 'publication_integrity',
        }, now);
      }
      publications.push(exportedPublication(parsed.value));
    }
    const { registrationId, registeredAt, closedAt, finalExpiry, legalHold } = record;
    const audit = staffView(draft.audit.readSegment(registrationId))
      .map(({ reason: _reason, refusalCode: _refusalCode, ...row }) => row);
    const logged = appendEngagementAudit(draft, record, allowed.value, {
      action: 'export_engagement', targetType: 'engagement', targetRef: engagementRef,
    }, now);
    if (logged.ok === false) return logged;

    return {
      ok: true,
      value: {
        ok: true,
        value: {
          policy: 'synthetic_rehearsal_unapproved', rehearsalOnly: true,
          payload: { engagementRef, registrationId, registeredAt, closedAt, finalExpiry, legalHold, publications, audit },
        },
      },
    };
  }, now);
}

export function serializeExport<T>(value: RehearsalEnvelope<T>): string {
  if (!value || value.policy !== 'synthetic_rehearsal_unapproved' || value.rehearsalOnly !== true ||
    !Object.hasOwn(value, 'payload') || value.payload === undefined) throw new Error('invalid_rehearsal_export');
  return JSON.stringify({ policy: value.policy, rehearsalOnly: true, payload: value.payload });
}

function exportDecisions(
  draft: StoreDelta, participantId: string, grants: readonly Grant[], permitted: ReadonlySet<string>,
): ExportedParticipantDecision[] {
  const grantIds = new Set(grants.map(grant => grant.grantId));
  const rows: ExportedParticipantDecision[] = [];
  for (const stream of draft.decisionStreams.values()) {
    if (stream.participantId !== participantId || !permitted.has(stream.publicationId)) continue;
    const dispositions = new Map<string, { statement: string; disposedAt: number }>();
    const withdrawals = new Map<string, number>();
    for (const event of stream.events) {
      if (event.kind === 'disposition') dispositions.set(event.conditionId, { statement: event.statement, disposedAt: event.disposedAt });
      if (event.kind === 'withdrawal') withdrawals.set(event.acceptanceId, event.withdrawnAt);
    }
    for (const decision of stream.decisions) {
      if (!grantIds.has(decision.grantId)) continue;
      const { acceptanceId, publicationId, baselineExternalRef, audienceDigest, role, disposition, statementVersion, recordedAt, assurance } = decision;
      const withdrawnAt = withdrawals.get(acceptanceId);
      const conditions = decision.conditions.map(({ conditionId, text }) => {
        const disposition = dispositions.get(conditionId);
        return { conditionId, text, ...(disposition === undefined ? {} : { disposition }) };
      });
      rows.push({
        acceptanceId, publicationId, baselineExternalRef, audienceDigest, role, disposition, statementVersion, recordedAt, assurance, conditions,
        ...(withdrawnAt === undefined ? {} : { withdrawnAt }),
      });
    }
  }
  return rows;
}

type ParticipantExportAccess = {
  action: 'export_own' | 'export_participant';
  subjectId: string;
  participantAlias: string;
  grants: readonly Grant[];
  authorization: Authorization;
};

function buildParticipantExport(
  draft: StoreDelta, record: EngagementRegistration, access: ParticipantExportAccess, now: number, contentDays: number,
): Result<Result<RehearsalEnvelope<ParticipantExport>>> {
  const retainOrdinary = record.closedAt === null || now - record.closedAt < contentDays * dayMs;
  const permitted = new Set(access.grants.flatMap(grant => grant.publicationIds));
  const historical = access.action === 'export_participant';
  const decisions = exportDecisions(draft, access.subjectId, access.grants, permitted);
  const evidencePublications = new Set(decisions.map(decision => decision.publicationId));
  const publications: ExportedPublication[] = [];
  for (const row of draft.publications.values()) {
    if (row.engagementRef !== record.engagementRef || !permitted.has(row.publicationId) ||
      (!historical && row.withdrawnAt !== undefined) || (!retainOrdinary && !evidencePublications.has(row.publicationId))) continue;
    const verified = validateStoredPublication(row);
    if (verified.ok === false) {
      return auditedPublicationRefusal(draft, record, access.authorization, {
        action: access.action, publicationId: row.publicationId, code: 'publication_integrity',
      }, now);
    }
    publications.push(exportedPublication(verified.value));
  }
  const grantIds = new Set(access.grants.map(grant => grant.grantId));
  const contributions: ExportedContribution[] = retainOrdinary
    ? Array.from(draft.contributions.values()).filter(row => row.engagementRef === record.engagementRef && grantIds.has(row.grantId))
      .map(({ contributionId, requestId, text, submittedAt, submittedRole, participantAlias, status }) => ({
        contributionId, requestId, text, submittedAt, submittedRole, participantAlias, status,
      }))
    : [];
  const audit = projectActor(draft.audit.readSegment(record.registrationId), access.participantAlias);
  const logged = appendEngagementAudit(draft, record, access.authorization, {
    action: access.action, targetType: 'participant', targetRef: access.participantAlias,
  }, now);
  if (logged.ok === false) return logged;
  return { ok: true, value: { ok: true, value: {
    policy: 'synthetic_rehearsal_unapproved', rehearsalOnly: true,
    payload: { engagementRef: record.engagementRef, participantAlias: access.participantAlias, contributions, decisions, publications, audit },
  } } };
}

export function exportOwn(
  ctx: CollaborationContext, actor: VerifiedPrincipal, engagementRef: string,
): Result<RehearsalEnvelope<ParticipantExport>> {
  if (!EngagementRefSchema.safeParse(engagementRef).success) return denied;
  const now = ctx.clock.now();
  return transactAuditedReply(ctx, draft => {
    const record = draft.registrations.get(engagementRef);
    if (!record) return auditRetiredRefusal(ctx, draft, engagementRef, 'export_own', now);
    const allowed = authorizeEngagement(ctx, draft, actor, 'export_own', {
      ...engagementScope(record), ownerPrincipalId: actor.principalId,
    }, now);
    if (allowed.ok === false) return allowed;
    if (allowed.value.kind !== 'active') return denied;
    const subjectId = allowed.value.grant.principalId;
    const participantAlias = draft.audit.lookupAlias(record.registrationId, subjectId);
    if (!participantAlias) return denied;
    const grants = Array.from(draft.grants.values()).filter(grant =>
      grant.registrationId === record.registrationId && grant.principalId === subjectId && roleKind(grant.role) === 'customer' &&
      grant.mode === 'active' && grant.endedAt === undefined && grant.createdAt <= now && now < grant.endsAt);
    return buildParticipantExport(draft, record, { action: 'export_own', subjectId, participantAlias, grants, authorization: allowed.value },
      now, ctx.policy.retention.contentDays);
  }, now);
}

export function exportParticipant(
  ctx: CollaborationContext, actor: VerifiedPrincipal, engagementRef: string, participantRef: string,
): Result<RehearsalEnvelope<ParticipantExport>> {
  if (actor.kind !== 'internal' || !EngagementRefSchema.safeParse(engagementRef).success ||
      typeof participantRef !== 'string' || !/^act_[a-f0-9]{16}$/.test(participantRef)) return denied;
  const now = ctx.clock.now();
  return transactAuditedReply(ctx, draft => {
    const record = draft.registrations.get(engagementRef);
    if (!record) return auditRetiredRefusal(ctx, draft, engagementRef, 'export_participant', now);
    if (record.closedAt === null) return denied;
    const grants = Array.from(draft.grants.values()).filter(grant => grant.registrationId === record.registrationId &&
      roleKind(grant.role) === 'customer' && draft.audit.lookupAlias(record.registrationId, grant.principalId) === participantRef);
    const subjectId = grants[0]?.principalId;
    if (!subjectId) return denied;
    const allowed = authorizeEngagement(ctx, draft, actor, 'export_participant', { ...engagementScope(record), participantId: subjectId }, now);
    if (allowed.ok === false) return allowed;
    if (allowed.value.kind !== 'maintenance') return denied;
    return buildParticipantExport(draft, record, {
      action: 'export_participant', subjectId, participantAlias: participantRef, grants, authorization: allowed.value,
    }, now, ctx.policy.retention.contentDays);
  }, now);
}
