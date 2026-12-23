import { z } from 'zod';
import { draftSchema, EngagementEditSchema, type EngagementEdit } from '../engagement/authoring';
import { authorize, type Authorization } from './authorize';
import {
  collaborationIds, ContributionRequestSchema, EngagementRefSchema, roleKind, ScanResultSchema, snapshotOwnData,
  type Contribution, type ContributionRequest, type EngagementRegistration, type Grant, type Publication,
  type RehearsalEnvelope, type Result, type Role, type ScanResult, type VerifiedPrincipal,
} from './contracts';
import { appendEngagementAudit, authorizeEngagement, engagementScope } from './engagements';
import { nullScanner } from './ports';
import { validateStoredPublication } from './publications';
import { isCommittedPrincipal, transact, type CollaborationContext, type StoreDelta } from './store';

export type ContributionRequestInput = {
  engagementRef: string;
  prompt: string;
  recipientGrantIds: string[];
  publicationId?: string;
  closesAt: number;
};
export type ContributionView = Contribution & { scan?: ScanResult };
export type PromotionContribution = { id: string; text: string; submittedAt: string; submittedRole: Role; participantAlias: string };
export type StaffResponseInput = { questionId: string; recordedByRole: string };

const denied = Object.freeze({ ok: false, code: 'not_found_or_forbidden' } as const);
const bounds = Object.freeze({ ok: false, code: 'bounds_exceeded' } as const);
const unavailable = Object.freeze({ ok: false, code: 'audit_unavailable' } as const);
const maxChars = 20_000;
const maxPerParticipant = 20;
const customerRoles = z.enum(['customer_contributor', 'customer_reviewer']);
const requestInputSchema = z.strictObject({
  engagementRef: EngagementRefSchema,
  prompt: z.string().max(maxChars).refine(text => text.trim().length > 0),
  recipientGrantIds: z.array(collaborationIds.grant).min(1).max(2000),
  publicationId: collaborationIds.publication.optional(),
  closesAt: z.int().nonnegative(),
});
const promotionSchema = z.strictObject({
  id: collaborationIds.contribution,
  text: z.string().max(maxChars).refine(text => text.trim().length > 0),
  submittedAt: z.iso.datetime({ precision: 3 }),
  submittedRole: customerRoles,
  participantAlias: z.string().regex(/^act_[a-f0-9]{16}$/),
});
const responseInputSchema = z.strictObject({
  questionId: EngagementRefSchema,
  recordedByRole: z.string().max(maxChars).refine(text => text.trim().length > 0),
});

type RequestScope = { record: EngagementRegistration; request: ContributionRequest; publication?: Publication };
type ContributionAction = 'view_contributions' | 'submit_contribution' | 'withdraw_contribution' | 'promote_contribution' | 'decline_contribution';
type ActiveAuthorization = Extract<Authorization, { grant: Grant }>;

function findRequest(draft: StoreDelta, requestId: string): RequestScope | undefined {
  const request = draft.contributionRequests.get(requestId);
  const record = request && draft.registrations.get(request.engagementRef);
  if (!record || record.closedAt !== null || !request) return undefined;
  if (!request.publicationId) return { record, request };
  const publication = draft.publications.get(request.publicationId);
  if (!publication || publication.engagementRef !== request.engagementRef) return undefined;
  return { record, request, publication };
}

function eligibleRecipient(grant: Grant, scope: RequestScope, now: number): boolean {
  return grant.registrationId === scope.record.registrationId && roleKind(grant.role) === 'customer' &&
    grant.mode === 'active' && grant.endedAt === undefined && grant.createdAt <= now && now < grant.endsAt &&
    scope.request.recipientGrantIds.includes(grant.grantId) &&
    (scope.publication === undefined || grant.publicationIds.includes(scope.publication.publicationId));
}

function authorizeRequest(
  ctx: CollaborationContext, draft: StoreDelta, actor: VerifiedPrincipal, action: ContributionAction,
  scope: RequestScope, now: number, ownerGrant?: Grant,
): Result<ActiveAuthorization> {
  if (!isCommittedPrincipal(draft, actor)) return denied;
  const participants = Array.from(draft.grants.values());
  const candidates = actor.kind === 'customer'
    ? participants.filter(grant => eligibleRecipient(grant, scope, now) && (!ownerGrant || grant.grantId === ownerGrant.grantId))
    : participants;
  const allowed = authorize(actor, candidates, action, {
    ...engagementScope(scope.record), ownerPrincipalId: ownerGrant?.principalId ?? actor.principalId,
  }, now, ctx.authority);
  if (allowed.ok === false) return allowed;
  if (allowed.value.kind !== 'active') return denied;
  if (scope.publication) {
    if (scope.publication.withdrawnAt !== undefined &&
      !(actor.kind === 'internal' && (action === 'view_contributions' || action === 'decline_contribution'))) return denied;
    const verified = validateStoredPublication(scope.publication);
    if (verified.ok === false) return verified;
  }
  return { ok: true, value: allowed.value };
}

export function openRequest(
  ctx: CollaborationContext, actor: VerifiedPrincipal, input: ContributionRequestInput,
): Result<ContributionRequest> {
  const decoded = requestInputSchema.safeParse(snapshotOwnData(input));
  if (!decoded.success) return denied;
  const request = decoded.data;
  const now = ctx.clock.now();
  if (now >= request.closesAt || new Set(request.recipientGrantIds).size !== request.recipientGrantIds.length) return denied;
  return transact(ctx, draft => {
    const record = draft.registrations.get(request.engagementRef);
    if (!record) return denied;
    const allowed = authorizeEngagement(ctx, draft, actor, 'open_request', engagementScope(record), now);
    if (allowed.ok === false) return allowed;
    for (const grantId of request.recipientGrantIds) {
      const grant = draft.grants.get(grantId);
      if (!grant || grant.registrationId !== record.registrationId || roleKind(grant.role) !== 'customer' ||
        grant.mode !== 'active' || grant.endedAt !== undefined || grant.createdAt > now || now >= grant.endsAt) return denied;
    }
    if (request.publicationId) {
      const publication = draft.publications.get(request.publicationId);
      if (!publication || publication.engagementRef !== record.engagementRef || publication.withdrawnAt !== undefined) return denied;
      const verified = validateStoredPublication(publication);
      if (verified.ok === false) return verified;
    }
    const requestId = 'req_' + ctx.random.bytes(8).toString('hex');
    if (draft.contributionRequests.has(requestId)) return unavailable;
    const created = ContributionRequestSchema.safeParse({ ...request, requestId, openedAt: now });
    if (!created.success) return denied;
    const logged = appendEngagementAudit(draft, record, allowed.value, {
      action: 'open_request', targetType: 'request', targetRef: requestId,
    }, now);
    if (logged.ok === false) return logged;
    draft.contributionRequests.set(requestId, created.data);
    return { ok: true, value: created.data };
  });
}

export function closeRequest(ctx: CollaborationContext, actor: VerifiedPrincipal, requestId: string): Result<void> {
  if (!collaborationIds.request.safeParse(requestId).success) return denied;
  const now = ctx.clock.now();
  return transact(ctx, draft => {
    const request = draft.contributionRequests.get(requestId);
    const record = request && draft.registrations.get(request.engagementRef);
    if (!record || !request || request.closedAt !== undefined || now < request.openedAt) return denied;
    const allowed = authorizeEngagement(ctx, draft, actor, 'close_request', engagementScope(record), now);
    if (allowed.ok === false) return allowed;
    const logged = appendEngagementAudit(draft, record, allowed.value, {
      action: 'close_request', targetType: 'request', targetRef: requestId,
    }, now);
    if (logged.ok === false) return logged;
    draft.contributionRequests.set(requestId, { ...request, closedAt: now });
    return { ok: true, value: undefined };
  });
}

export function submitContribution(
  ctx: CollaborationContext, actor: VerifiedPrincipal, requestId: string, text: string,
): Result<Contribution> {
  if (typeof text !== 'string' || !collaborationIds.request.safeParse(requestId).success) return denied;
  if (text.length > maxChars) return bounds;
  if (!text.trim()) return denied;
  const now = ctx.clock.now();
  return transact(ctx, draft => {
    const scope = findRequest(draft, requestId);
    if (!scope || scope.request.closedAt !== undefined || now < scope.request.openedAt || now >= scope.request.closesAt) return denied;
    const allowed = authorizeRequest(ctx, draft, actor, 'submit_contribution', scope, now);
    if (allowed.ok === false) return allowed;
    const grant = allowed.value.grant;
    const submittedRole = customerRoles.safeParse(grant.role);
    if (!submittedRole.success) return denied;
    const count = Array.from(draft.contributions.values()).filter(row =>
      row.requestId === requestId && draft.grants.get(row.grantId)?.principalId === grant.principalId).length;
    if (count >= maxPerParticipant) return bounds;
    const contributionId = 'ctb_' + ctx.random.bytes(8).toString('hex');
    if (!collaborationIds.contribution.safeParse(contributionId).success || draft.contributions.has(contributionId)) return unavailable;

    const scan = ScanResultSchema.safeParse(snapshotOwnData((ctx.scanner ?? nullScanner).scan(text)));
    if (!scan.success) return unavailable;
    const row: Contribution = {
      contributionId, engagementRef: scope.record.engagementRef, requestId, grantId: grant.grantId,
      text, submittedAt: now, submittedRole: submittedRole.data,
      participantAlias: draft.audit.assignAlias(scope.record.registrationId, grant.principalId), status: 'submitted',
    };
    const logged = appendEngagementAudit(draft, scope.record, allowed.value, {
      action: 'submit_contribution', targetType: 'contribution', targetRef: contributionId,
    }, now);
    if (logged.ok === false) return logged;
    draft.contributions.set(contributionId, row);
    draft.contributionScans.set(contributionId, scan.data);
    return { ok: true, value: row };
  });
}

export function listContributions(
  ctx: CollaborationContext, actor: VerifiedPrincipal, requestId: string,
): Result<ContributionView[]> {
  if (!collaborationIds.request.safeParse(requestId).success) return denied;
  const now = ctx.clock.now();
  return transact(ctx, draft => {
    const scope = findRequest(draft, requestId);
    if (!scope) return denied;
    const allowed = authorizeRequest(ctx, draft, actor, 'view_contributions', scope, now);
    if (allowed.ok === false) return allowed;
    const staff = roleKind(allowed.value.grant.role) === 'internal';
    const view: ContributionView[] = [];
    for (const row of draft.contributions.values()) {
      if (row.requestId !== requestId) continue;
      if (staff) {
        const scan = draft.contributionScans.get(row.contributionId);
        if (scan === undefined) return unavailable;
        view.push({ ...row, scan });
      } else {
        const grant = draft.grants.get(row.grantId);
        if (grant && grant.principalId === allowed.value.grant.principalId && eligibleRecipient(grant, scope, now)) view.push(row);
      }
    }
    const logged = appendEngagementAudit(draft, scope.record, allowed.value, {
      action: 'view_contributions', targetType: 'request', targetRef: requestId,
    }, now);
    return logged.ok === true ? { ok: true, value: view } : logged;
  });
}

function withSubmission<T>(
  ctx: CollaborationContext, actor: VerifiedPrincipal, contributionId: string,
  action: 'promote_contribution' | 'withdraw_contribution' | 'decline_contribution',
  use: (draft: StoreDelta, row: Contribution) => T,
  auditAction: typeof action | 'prepare_contribution_promotion' = action,
): Result<T> {
  if (!collaborationIds.contribution.safeParse(contributionId).success) return denied;
  const now = ctx.clock.now();
  return transact(ctx, draft => {
    const row = draft.contributions.get(contributionId);
    const scope = row && findRequest(draft, row.requestId);
    const owner = row && draft.grants.get(row.grantId);
    if (!row || !scope || !owner || row.status !== 'submitted') return denied;
    const allowed = authorizeRequest(ctx, draft, actor, action, scope, now, owner);
    if (allowed.ok === false) return allowed;
    const logged = appendEngagementAudit(draft, scope.record, allowed.value, {
      action: auditAction, targetType: 'contribution', targetRef: contributionId,
    }, now);
    return logged.ok === true ? { ok: true, value: use(draft, row) } : logged;
  });
}

export function withdrawContribution(ctx: CollaborationContext, actor: VerifiedPrincipal, id: string): Result<void> {
  return withSubmission(ctx, actor, id, 'withdraw_contribution', (draft, row) => {
    draft.contributions.set(id, { ...row, status: 'withdrawn' });
  });
}

export function declineContribution(ctx: CollaborationContext, actor: VerifiedPrincipal, id: string): Result<void> {
  return withSubmission(ctx, actor, id, 'decline_contribution', (draft, row) => {
    draft.contributions.set(id, { ...row, status: 'declined' });
  });
}

export function markPromoted(ctx: CollaborationContext, actor: VerifiedPrincipal, id: string): Result<void> {
  return withSubmission(ctx, actor, id, 'promote_contribution', (draft, row) => {
    draft.contributions.set(id, { ...row, status: 'promoted' });
  });
}

export function prepareContributionPromotion(
  ctx: CollaborationContext, actor: VerifiedPrincipal, id: string,
): Result<PromotionContribution> {
  return withSubmission(ctx, actor, id, 'promote_contribution', (_draft, row) => ({
    id: row.contributionId, text: row.text, submittedAt: new Date(row.submittedAt).toISOString(),
    submittedRole: row.submittedRole, participantAlias: row.participantAlias,
  }), 'prepare_contribution_promotion');
}

export function contributionToResponseEdit(
  contribution: PromotionContribution, input: StaffResponseInput,
): Result<RehearsalEnvelope<EngagementEdit>> {
  const source = promotionSchema.safeParse(snapshotOwnData(contribution));
  const staff = responseInputSchema.safeParse(snapshotOwnData(input));
  if (!source.success || !staff.success) return denied;
  const record = draftSchema('response').safeParse({
    ...staff.data, respondentRole: source.data.submittedRole, respondentRef: source.data.participantAlias,
    sourceRef: 'collab:' + source.data.id, recordedAt: source.data.submittedAt, text: source.data.text, evidenceLabel: 'reported',
  });
  if (!record.success) return denied;
  const edit = EngagementEditSchema.safeParse({ op: 'add_record', type: 'response', record: record.data });
  return edit.success
    ? { ok: true, value: { policy: 'synthetic_rehearsal_unapproved', rehearsalOnly: true, payload: edit.data } }
    : denied;
}
