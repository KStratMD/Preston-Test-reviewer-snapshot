import { z } from 'zod';
import { digestCanonical } from '../engagement/canonical';
import type { Authorization } from './authorize';
import {
  CollabAcceptanceSchema, collaborationIds, DecisionFenceSchema, DecisionWithdrawalSchema, snapshotOwnData,
  type Action, type AuthorizedDecisionEvent, type CollabAcceptance, type DecisionEvent, type EngagementRegistration,
  type Publication, type Result, type VerifiedPrincipal,
} from './contracts';
import { appendEngagementAudit, authorizeEngagement, engagementScope } from './engagements';
import { validateStoredPublication } from './publications';
import { transact, type CollaborationContext, type StoreDelta } from './store';

export type DecisionFence = {
  commandId: string;
  expectedLatestDecisionId: string | null;
  expectedDecisionVersion: number;
};
export type DecisionInput = {
  publicationId: string;
  audienceDigest: string;
  disposition: CollabAcceptance['disposition'];
  conditions: string[];
  statementVersion: number;
};
export type WithdrawInput = { publicationId: string; acceptanceId: string };
export type DispositionInput = WithdrawInput & { participantId: string; conditionId: string; statement: string };
export type ParticipantStatus = {
  status: 'none' | 'accepted' | 'accepted_with_conditions' | 'awaiting_reconfirmation' | 'rejected' | 'withdrawn';
  current: boolean;
  latestDecisionId: string | null;
  decisionVersion: number;
};

type DecisionEventData = (
  | { kind: 'decision'; decision: Pick<CollabAcceptance, 'acceptanceId' | 'disposition' | 'conditions' | 'statementVersion' | 'recordedAt' | 'role'> }
  | { kind: 'disposition'; acceptanceId: string; conditionId: string; dispositionId: string; statement: string; disposedAt: number }
  | { kind: 'withdrawal'; acceptanceId: string; withdrawnAt: number }
);
export type { AuthorizedDecisionEvent, DecisionEvent } from './contracts';
export type DecisionStream = {
  publicationId: string;
  participantId: string;
  participantAlias: string;
  decisions: readonly CollabAcceptance[];
  events: readonly DecisionEvent[];
};


const denied = Object.freeze({ ok: false, code: 'not_found_or_forbidden' } as const);
const replay = Object.freeze({ ok: false, code: 'command_replayed' } as const);
const conflict = Object.freeze({ ok: false, code: 'decision_conflict' } as const);
const invalidConditions = Object.freeze({ ok: false, code: 'conditions_invalid' } as const);
const unavailable = Object.freeze({ ok: false, code: 'audit_unavailable' } as const);
const conditionText = z.string().max(20_000).refine(value => value.trim().length > 0);
const recordSchema = DecisionFenceSchema.extend({
  publicationId: collaborationIds.publication,
  audienceDigest: z.string().regex(/^[a-f0-9]{64}$/),
  disposition: z.enum(['accepted', 'accepted_with_conditions', 'rejected']),
  conditions: z.array(conditionText).max(2000),
  statementVersion: z.int().positive(),
});
const withdrawSchema = DecisionWithdrawalSchema.extend({ publicationId: collaborationIds.publication });
const dispositionSchema = withdrawSchema.extend({
  participantId: collaborationIds.principal, conditionId: collaborationIds.condition, statement: conditionText,
});

type Access = { record: EngagementRegistration; publication: Publication; allowed: Authorization };
type StreamHead = { latestDecisionId: string | null; decisionVersion: number };
type DecisionAction = Extract<Action, 'view_publication' | 'record_acceptance' | 'withdraw_acceptance' | 'disposition_condition'>;

function accessPublication(
  ctx: CollaborationContext, draft: StoreDelta, actor: VerifiedPrincipal, publicationId: string,
  action: DecisionAction, participantId: string, now: number,
): Result<Access> {
  const publication = draft.publications.get(publicationId);
  const record = publication && draft.registrations.get(publication.engagementRef);
  if (!record || !publication || (actor.kind === 'customer' && actor.principalId !== participantId)) return denied;
  const allowed = authorizeEngagement(ctx, draft, actor, action, {
    ...engagementScope(record), publicationId, ownerPrincipalId: participantId,
  }, now);
  if (allowed.ok === false) return allowed;
  if (publication.withdrawnAt !== undefined) return { ok: false, code: 'publication_withdrawn' };
  const verified = validateStoredPublication(publication);
  if (verified.ok === false) return verified;
  return { ok: true, value: { record, publication: verified.value, allowed: allowed.value } };
}

function streamKey(publicationId: string, principalId: string): string {
  return publicationId + ':' + principalId;
}

function streamHead(stream: DecisionStream | undefined): StreamHead {
  const tail = stream?.events.at(-1);
  return { latestDecisionId: tail?.latestDecisionId ?? null, decisionVersion: tail?.decisionVersion ?? 0 };
}

function checkFence(draft: StoreDelta, stream: DecisionStream | undefined, fence: z.infer<typeof DecisionFenceSchema>): Result<StreamHead> {
  if (draft.decisionCommands.has(fence.commandId)) return replay;
  const head = streamHead(stream);
  if (fence.expectedLatestDecisionId !== head.latestDecisionId || fence.expectedDecisionVersion !== head.decisionVersion) return conflict;
  return { ok: true, value: head };
}

function createStream(ctx: CollaborationContext, draft: StoreDelta, publicationId: string, participantId: string): DecisionStream | undefined {
  const participantAlias = 'par_' + ctx.random.bytes(8).toString('hex');
  if (!/^par_[a-f0-9]{16}$/.test(participantAlias) ||
    Array.from(draft.decisionStreams.values()).some(row => row.participantAlias === participantAlias) ||
    Array.from(draft.retainedDecisionEvidence.values()).some(row => row.participantAlias === participantAlias)) return undefined;
  return { publicationId, participantId, participantAlias, decisions: [], events: [] };
}

function createEvent(
  ctx: CollaborationContext, stream: DecisionStream, publication: Publication, detail: DecisionEventData,
): Result<DecisionEvent> {
  const head = streamHead(stream);
  const eventId = 'evt_' + ctx.random.bytes(8).toString('hex');
  const decisionVersion = head.decisionVersion + 1;
  if (!Number.isSafeInteger(decisionVersion) || !collaborationIds.event.safeParse(eventId).success ||
    stream.events.some(event => event.eventId === eventId)) return unavailable;
  const payload = {
    eventId, publicationId: stream.publicationId, participantAlias: stream.participantAlias,
    projectionDigest: publication.audienceDigest, previousDecisionId: head.latestDecisionId,
    latestDecisionId: detail.kind === 'decision' ? detail.decision.acceptanceId : head.latestDecisionId,
    previousVersion: head.decisionVersion, decisionVersion, ...detail,
  };
  return { ok: true, value: { ...payload, eventDigest: digestCanonical(payload) } };
}

function installEvent(
  draft: StoreDelta, stream: DecisionStream, event: DecisionEvent, commandId: string, decision?: CollabAcceptance,
): void {
  const key = streamKey(stream.publicationId, stream.participantId);
  draft.decisionStreams.set(key, {
    ...stream, events: [...stream.events, event], decisions: decision ? [...stream.decisions, decision] : stream.decisions,
  });
  draft.decisionCommands.set(commandId, key);
}

function isWithdrawn(stream: DecisionStream, acceptanceId: string): boolean {
  return stream.events.some(event => event.kind === 'withdrawal' && event.acceptanceId === acceptanceId);
}

function isDispositioned(stream: DecisionStream, conditionId: string): boolean {
  return stream.events.some(event => event.kind === 'disposition' && event.conditionId === conditionId);
}

function hasOpenConditions(stream: DecisionStream): boolean {
  const disposed = new Set(stream.events.flatMap(event => event.kind === 'disposition' ? [event.conditionId] : []));
  return stream.decisions.some(row => row.conditions.some(condition => !disposed.has(condition.conditionId)));
}

export function recordCollabAcceptance(
  ctx: CollaborationContext, actor: VerifiedPrincipal, input: DecisionInput & DecisionFence,
): Result<CollabAcceptance> {
  const snapshot = snapshotOwnData(input);
  const parsed = recordSchema.safeParse(snapshot);
  if (!parsed.success) {
    return parsed.error.issues.some(issue => issue.path[0] === 'conditions') ? invalidConditions : denied;
  }
  const request = parsed.data;
  const now = ctx.clock.now();
  return transact(ctx, draft => {
    const access = accessPublication(ctx, draft, actor, request.publicationId, 'record_acceptance', actor.principalId, now);
    if (access.ok === false) return access;
    const { record, publication, allowed } = access.value;
    if (allowed.kind !== 'active' || allowed.grant.role !== 'customer_reviewer') return denied;
    if (request.audienceDigest !== publication.audienceDigest) return { ok: false, code: 'stale_publication_digest' };

    const prior = draft.decisionStreams.get(streamKey(publication.publicationId, actor.principalId));
    const checked = checkFence(draft, prior, request);
    if (checked.ok === false) return checked;
    if ((request.disposition === 'accepted_with_conditions') !== (request.conditions.length > 0) ||
      (request.disposition === 'accepted' && prior && hasOpenConditions(prior))) return invalidConditions;

    const stream = prior ?? createStream(ctx, draft, publication.publicationId, allowed.grant.principalId);
    if (!stream) return unavailable;
    const acceptanceId = 'cac_' + ctx.random.bytes(8).toString('hex');
    const knownConditions = new Set(stream.decisions.flatMap(row => row.conditions.map(condition => condition.conditionId)));
    const conditions: CollabAcceptance['conditions'] = [];
    for (const text of request.conditions) {
      const conditionId = 'cnd_' + ctx.random.bytes(8).toString('hex');
      if (knownConditions.has(conditionId)) return unavailable;
      knownConditions.add(conditionId);
      conditions.push({ conditionId, text });
    }
    if (stream.decisions.some(row => row.acceptanceId === acceptanceId)) return unavailable;
    const checkedRow = CollabAcceptanceSchema.safeParse({
      acceptanceId, engagementRef: record.engagementRef, publicationId: publication.publicationId,
      baselineExternalRef: publication.baselineExternalRef, audienceDigest: publication.audienceDigest,
      principalId: allowed.grant.principalId, grantId: allowed.grant.grantId, role: allowed.grant.role,
      disposition: request.disposition, conditions, statementVersion: request.statementVersion,
      recordedAt: now, assurance: 'synthetic',
    });
    if (!checkedRow.success) return unavailable;
    const row = checkedRow.data;
    const event = createEvent(ctx, stream, publication, {
      kind: 'decision',
      decision: { acceptanceId, disposition: row.disposition, conditions: row.conditions,
        statementVersion: row.statementVersion, recordedAt: row.recordedAt, role: row.role },
    });
    if (event.ok === false) return event;
    const logged = appendEngagementAudit(draft, record, allowed, {
      action: 'record_acceptance', targetType: 'acceptance', targetRef: acceptanceId,
    }, now);
    if (logged.ok === false) return logged;
    const previousId = checked.value.latestDecisionId;
    if (previousId && !isWithdrawn(stream, previousId)) {
      const superseded = appendEngagementAudit(draft, record, allowed, {
        action: 'acceptance_superseded', targetType: 'acceptance', targetRef: previousId, correlationRef: acceptanceId,
      }, now);
      if (superseded.ok === false) return superseded;
    }
    installEvent(draft, stream, event.value, request.commandId, row);
    return { ok: true, value: row };
  });
}

export function withdrawCollabAcceptance(
  ctx: CollaborationContext, actor: VerifiedPrincipal, input: WithdrawInput & DecisionFence,
): Result<void> {
  const parsed = withdrawSchema.safeParse(snapshotOwnData(input));
  if (!parsed.success) return denied;
  const request = parsed.data;
  const now = ctx.clock.now();
  return transact(ctx, draft => {
    const access = accessPublication(ctx, draft, actor, request.publicationId, 'withdraw_acceptance', actor.principalId, now);
    if (access.ok === false) return access;
    const { record, publication, allowed } = access.value;
    const stream = draft.decisionStreams.get(streamKey(request.publicationId, actor.principalId));
    if (!stream) return denied;
    const checked = checkFence(draft, stream, request);
    if (checked.ok === false) return checked;
    if (checked.value.latestDecisionId !== request.acceptanceId || isWithdrawn(stream, request.acceptanceId)) return conflict;
    const event = createEvent(ctx, stream, publication, { kind: 'withdrawal', acceptanceId: request.acceptanceId, withdrawnAt: now });
    if (event.ok === false) return event;
    const logged = appendEngagementAudit(draft, record, allowed, {
      action: 'withdraw_acceptance', targetType: 'acceptance', targetRef: request.acceptanceId,
    }, now);
    if (logged.ok === false) return logged;
    installEvent(draft, stream, event.value, request.commandId);
    return { ok: true, value: undefined };
  });
}

export function dispositionCollabCondition(
  ctx: CollaborationContext, actor: VerifiedPrincipal, input: DispositionInput & DecisionFence,
): Result<void> {
  const parsed = dispositionSchema.safeParse(snapshotOwnData(input));
  if (!parsed.success) return parsed.error.issues.some(issue => issue.path[0] === 'statement') ? invalidConditions : denied;
  const request = parsed.data;
  const now = ctx.clock.now();
  return transact(ctx, draft => {
    const access = accessPublication(ctx, draft, actor, request.publicationId, 'disposition_condition', request.participantId, now);
    if (access.ok === false) return access;
    const { record, publication, allowed } = access.value;
    const stream = draft.decisionStreams.get(streamKey(request.publicationId, request.participantId));
    if (!stream) return denied;
    const checked = checkFence(draft, stream, request);
    if (checked.ok === false) return checked;
    const decision = stream.decisions.find(row => row.acceptanceId === request.acceptanceId);
    if (!decision?.conditions.some(condition => condition.conditionId === request.conditionId) ||
      isDispositioned(stream, request.conditionId)) return invalidConditions;
    const dispositionId = 'dsp_' + ctx.random.bytes(8).toString('hex');
    if (!collaborationIds.disposition.safeParse(dispositionId).success ||
      stream.events.some(event => event.kind === 'disposition' && event.dispositionId === dispositionId)) return unavailable;
    const event = createEvent(ctx, stream, publication, {
      kind: 'disposition', acceptanceId: request.acceptanceId, conditionId: request.conditionId, dispositionId,
      statement: request.statement, disposedAt: now,
    });
    if (event.ok === false) return event;
    const logged = appendEngagementAudit(draft, record, allowed, {
      action: 'disposition_condition', targetType: 'condition', targetRef: request.conditionId, correlationRef: request.acceptanceId,
    }, now);
    if (logged.ok === false) return logged;
    installEvent(draft, stream, event.value, request.commandId);
    return { ok: true, value: undefined };
  });
}

function participantKnown(draft: StoreDelta, access: Access, principalId: string, now: number): boolean {
  return Array.from(draft.grants.values()).some(grant => grant.principalId === principalId &&
    grant.registrationId === access.record.registrationId && grant.role === 'customer_reviewer' &&
    grant.mode === 'active' && grant.endedAt === undefined && grant.createdAt <= now && now < grant.endsAt &&
    grant.publicationIds.includes(access.publication.publicationId));
}

function participantStatus(stream: DecisionStream | undefined): ParticipantStatus {
  const head = streamHead(stream);
  const latest = stream?.decisions.at(-1);
  let status: ParticipantStatus['status'] = 'none';
  if (stream && latest) {
    status = latest.disposition;
    if (isWithdrawn(stream, latest.acceptanceId)) status = 'withdrawn';
    else if (status === 'accepted_with_conditions' && !hasOpenConditions(stream)) {
      status = 'awaiting_reconfirmation';
    }
  }
  return { ...head, status, current: status === 'accepted' };
}

export function collabAcceptanceStatus(
  ctx: CollaborationContext, actor: VerifiedPrincipal, publicationId: string, participantId: string,
): Result<ParticipantStatus> {
  if (!collaborationIds.publication.safeParse(publicationId).success || !collaborationIds.principal.safeParse(participantId).success) return denied;
  const now = ctx.clock.now();
  return transact(ctx, draft => {
    const access = accessPublication(ctx, draft, actor, publicationId, 'view_publication', participantId, now);
    if (access.ok === false) return access;
    const stream = draft.decisionStreams.get(streamKey(publicationId, participantId));
    if (!stream && !participantKnown(draft, access.value, participantId, now)) return denied;
    const { record, allowed } = access.value;
    const logged = appendEngagementAudit(draft, record, allowed, {
      action: 'view_publication', targetType: 'publication', targetRef: publicationId,
    }, now);
    return logged.ok === true ? { ok: true, value: participantStatus(stream) } : logged;
  });
}

export function snapshotBridgeEvents(
  ctx: CollaborationContext, actor: VerifiedPrincipal, publicationId: string, participantId: string,
): Result<readonly AuthorizedDecisionEvent[]> {
  if (actor.kind !== 'internal' || !collaborationIds.publication.safeParse(publicationId).success ||
    !collaborationIds.principal.safeParse(participantId).success) return denied;
  const now = ctx.clock.now();
  return transact(ctx, draft => {
    const access = accessPublication(ctx, draft, actor, publicationId, 'view_publication', participantId, now);
    if (access.ok === false) return access;
    const stream = draft.decisionStreams.get(streamKey(publicationId, participantId));
    if (!stream) return denied;
    const { record, allowed } = access.value;
    const { latestDecisionId, decisionVersion } = streamHead(stream);
    const logged = appendEngagementAudit(draft, record, allowed, {
      action: 'view_publication', targetType: 'publication', targetRef: publicationId,
    }, now);
    if (logged.ok === false) return logged;
    return { ok: true, value: stream.events.map(event => ({
      ...event, currentLatestDecisionId: latestDecisionId, currentDecisionVersion: decisionVersion,
    })) };
  });
}
