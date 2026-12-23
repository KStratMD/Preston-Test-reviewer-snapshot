import type { AuditAction, AuditLog } from './audit';
import type { DecisionStream } from './acceptance';
import {
  CollabAcceptanceSchema, collaborationIds, ContributionRequestSchema, ContributionSchema, DecisionEventSchema, decodePrincipal,
  EngagementRegistrationSchema, GrantSchema, InvitationSchema, PrincipalSchema, PublicationSchema, roleKind,
  ScanResultSchema, snapshotOwnData,
} from './contracts';
import type {
  CollabAcceptance, Contribution, ContributionRequest, EngagementRegistration, Grant, IdentityIndexEntry, IdentityVerification,
  Invitation, Publication, Result, ScanResult, VerifiedPrincipal,
} from './contracts';
import type { CollaborationPolicy } from './policy';
import type { Clock, ContentScanner, IdentityPort, RandomSource, SecretHasher } from './ports';
import type { ErasurePlan, RetiredRange } from './retention';
import { audienceProjectionDigest } from '../engagement/packages/projection';
import { digestCanonical } from '../engagement/canonical';

export interface StoreDelta {
  registrations: Map<string, EngagementRegistration>;
  grants: Map<string, Grant>;
  invitations: Map<string, Invitation>;
  invitationHashes: Map<string, string>;
  contributionRequests: Map<string, ContributionRequest>;
  contributions: Map<string, Contribution>;
  contributionScans: Map<string, ScanResult>;
  decisionStreams: Map<string, DecisionStream>;
  decisionCommands: Map<string, string>;
  retainedDecisionEvidence: Map<string, RetainedDecisionEvidence>;
  retentionCheckpoints: Map<string, RetentionCheckpoint>;
  retiredRegistrations: Map<string, RetiredRegistration>;
  retirementMarkerUses: number;
  publications: Map<string, Publication>;
  identities: Map<string, IdentityIndexEntry>;
  retiredIdFingerprints: Set<string>;
  registrationGrants: Map<string, string>;
  generation: number;
  deploymentSegment: string;
  audit: AuditLog;
}

export interface StoreSnapshot {
  readonly registrations: ReadonlyMap<string, EngagementRegistration>;
  readonly grants: ReadonlyMap<string, Grant>;
  readonly invitations: ReadonlyMap<string, Invitation>;
  readonly invitationHashes: ReadonlyMap<string, string>;
  readonly contributionRequests: ReadonlyMap<string, ContributionRequest>;
  readonly contributions: ReadonlyMap<string, Contribution>;
  readonly contributionScans: ReadonlyMap<string, ScanResult>;
  readonly decisionStreams: ReadonlyMap<string, DecisionStream>;
  readonly decisionCommands: ReadonlyMap<string, string>;
  readonly retainedDecisionEvidence: ReadonlyMap<string, RetainedDecisionEvidence>;
  readonly retentionCheckpoints: ReadonlyMap<string, RetentionCheckpoint>;
  readonly retiredRegistrations: ReadonlyMap<string, RetiredRegistration>;
  readonly retirementMarkerUses: number;
  readonly publications: ReadonlyMap<string, Publication>;
  readonly identities: ReadonlyMap<string, IdentityIndexEntry>;
  readonly retiredIdFingerprints: ReadonlySet<string>;
  readonly registrationGrants: ReadonlyMap<string, string>;
  readonly generation: number;
  readonly deploymentSegment: string;
  readonly audit: AuditLog;
}

export type RetainedDecisionEvidence = Pick<DecisionStream, 'publicationId' | 'participantAlias' | 'events'> & {
  registrationId: string;
  decisions: readonly Omit<CollabAcceptance, 'principalId' | 'grantId'>[];
};

export interface RetentionCheckpoint {
  registrationId: string;
  count: number;
  headDigest: string;
  retiredAt: number;
  expiresAt: number;
}

export interface RetiredRegistration {
  registrationId: string;
  engagementRef: string;
  generation: number;
  retiredAt: number;
  expiresAt: number;
}

export type RetentionChange = {
  record: EngagementRegistration;
  expiredInvitationIds: readonly string[];
  ordinaryContentDue: boolean;
  retirement?: { checkpoint: RetentionCheckpoint; marker: RetiredRegistration };
};

export interface ParticipantErasure {
  principalId: string;
  identifierDigest: string;
  replacementRegistrationGrants: ReadonlyMap<string, string>;
}

export interface CollaborationContext {
  store: InMemoryCollaborationStore;
  policy: Readonly<CollaborationPolicy>;
  clock: Clock;
  random: RandomSource;
  identity: IdentityPort;
  hasher?: SecretHasher;
  scanner?: ContentScanner;
  authority: Readonly<{ deploymentAdmins: readonly string[] }>;
}

const unavailable = Object.freeze({ ok: false, code: 'audit_unavailable' } as const);
const invalidIdentity = Object.freeze({ ok: false, code: 'synthetic_identity_required' } as const);
const identityIndexSchema = PrincipalSchema.omit({ assurance: true });

function frozenData<T>(value: T): T {
  if (Array.isArray(value)) return Object.freeze(value.map(item => frozenData(item))) as T;
  if (value === null || typeof value !== 'object') return value;
  const entries = Object.entries(value).map(([key, member]: [string, unknown]) => [key, frozenData(member)]);
  return Object.freeze(Object.fromEntries(entries)) as T;
}

function freezeValues<T>(rows: ReadonlyMap<string, T>): Map<string, T> {
  return new Map(Array.from(rows, ([key, value]) => [key, frozenData(value)]));
}

function unchangedEntries<T>(previous: ReadonlyMap<string, T>, current: ReadonlyMap<string, T>): boolean {
  return previous.size === current.size && Array.from(previous).every(([key, value]) => current.get(key) === value);
}

export function wasRetiredId(snapshot: StoreSnapshot, id: string): boolean {
  return snapshot.retiredIdFingerprints.has(digestCanonical(id));
}

function hasNewTransition(
  draft: StoreDelta, previous: StoreSnapshot, record: EngagementRegistration,
  action: AuditAction, targetRef: string, detail: { at?: number; count?: number; correlationRef?: string },
): boolean {
  const before = previous.audit.checkpoint(record.registrationId).count;
  const at = detail.at === undefined ? undefined : new Date(detail.at).toISOString();
  return draft.audit.readSegment(record.registrationId).slice(before).some(event =>
    event.engagementRef === record.engagementRef && event.action === action && event.targetRef === targetRef &&
    event.outcome === 'allowed' && (at === undefined || event.at === at) &&
    (detail.count === undefined || event.count === detail.count) &&
    (detail.correlationRef === undefined || event.correlationRef === detail.correlationRef),
  );
}

function validRegistrationChange(
  draft: StoreDelta, previous: StoreSnapshot, prior: EngagementRegistration, record: EngagementRegistration,
): boolean {
  if (prior.generation !== record.generation || prior.engagementRef !== record.engagementRef ||
    prior.registeredAt !== record.registeredAt || prior.plannedClose !== record.plannedClose ||
    prior.retentionClass !== record.retentionClass || prior.requiredResidency !== record.requiredResidency) return false;
  if (prior.legalHold !== record.legalHold && (typeof record.legalHold !== 'boolean' ||
    !hasNewTransition(draft, previous, record, 'set_legal_hold', record.registrationId, { count: record.legalHold ? 1 : 0 }))) return false;
  return (prior.closedAt === record.closedAt && prior.finalExpiry === record.finalExpiry) ||
    (prior.closedAt === null && record.closedAt !== null && record.closedAt >= record.registeredAt &&
      record.finalExpiry !== null && record.finalExpiry > record.closedAt &&
      hasNewTransition(draft, previous, record, 'close_engagement', record.registrationId, { at: record.closedAt }));
}

function validGrantChange(
  draft: StoreDelta, previous: StoreSnapshot, record: EngagementRegistration, prior: Grant, grant: Grant,
): boolean {
  if (prior.registrationId !== grant.registrationId || prior.engagementRef !== grant.engagementRef ||
    prior.principalId !== grant.principalId || prior.role !== grant.role || prior.createdAt !== grant.createdAt ||
    prior.endsAt !== grant.endsAt) return false;
  if (prior.publicationIds !== grant.publicationIds) {
    const publicationId = grant.publicationIds.at(-1);
    const publication = publicationId && draft.publications.get(publicationId);
    if (roleKind(grant.role) !== 'customer' || !publication || publication.engagementRef !== record.engagementRef ||
      publication.withdrawnAt !== undefined || grant.publicationIds.length !== prior.publicationIds.length + 1 ||
      prior.publicationIds.includes(publicationId) || !prior.publicationIds.every((id, index) => grant.publicationIds[index] === id) ||
      !hasNewTransition(draft, previous, record, 'grant_publication', grant.grantId, { correlationRef: publicationId })) return false;
  }
  const justClosedAt = previous.registrations.get(record.engagementRef)?.closedAt === null ? record.closedAt : null;
  if (prior.mode !== grant.mode &&
    (justClosedAt === null || prior.mode !== 'active' || grant.mode !== 'maintenance' || grant.role !== 'internal_admin' ||
      prior.endedAt !== undefined || grant.createdAt > justClosedAt || grant.endsAt <= justClosedAt)) return false;
  if (prior.endedAt === grant.endedAt && prior.endedReason === grant.endedReason) return true;
  if (prior.endedAt !== undefined || grant.endedAt === undefined || grant.endedAt < grant.createdAt) return false;
  return (justClosedAt === grant.endedAt && grant.endedReason === 'engagement_closed') ||
    hasNewTransition(draft, previous, record, 'end_grant', grant.grantId, { at: grant.endedAt });
}

function validPublicationChange(
  draft: StoreDelta, previous: StoreSnapshot, record: EngagementRegistration, prior: Publication, publication: Publication,
): boolean {
  return prior.engagementRef === publication.engagementRef && prior.baselineExternalRef === publication.baselineExternalRef &&
    prior.audienceDigest === publication.audienceDigest && prior.model === publication.model &&
    prior.publishedAt === publication.publishedAt && prior.publishedBy === publication.publishedBy &&
    (prior.withdrawnAt === publication.withdrawnAt ||
      (prior.withdrawnAt === undefined && publication.withdrawnAt !== undefined && publication.withdrawnAt >= publication.publishedAt &&
        hasNewTransition(draft, previous, record, 'withdraw_publication', publication.publicationId, { at: publication.withdrawnAt })));
}

function validInvitationChange(
  draft: StoreDelta, previous: StoreSnapshot, record: EngagementRegistration, prior: Invitation, row: Invitation,
): boolean {
  if (prior.registrationId !== row.registrationId || prior.engagementRef !== row.engagementRef ||
    prior.tokenDigest !== row.tokenDigest || prior.identifierDigest !== row.identifierDigest || prior.role !== row.role ||
    prior.issuedBy !== row.issuedBy || prior.issuedAt !== row.issuedAt || prior.expiresAt !== row.expiresAt) return false;
  return prior.revokedAt === row.revokedAt ||
    (prior.revokedAt === undefined && row.revokedAt !== undefined && row.revokedAt >= row.issuedAt &&
      hasNewTransition(draft, previous, record, 'revoke_invitation', row.invitationId, { at: row.revokedAt }));
}

function validContributionRecords(draft: StoreDelta, previous: StoreSnapshot): boolean {
  for (const key of previous.contributionRequests.keys()) if (!draft.contributionRequests.has(key)) return false;
  for (const [key, request] of draft.contributionRequests) {
    const record = draft.registrations.get(request.engagementRef);
    const prior = previous.contributionRequests.get(key);
    if (request.requestId !== key || !record) return false;
    if (prior === request) continue;
    if (!ContributionRequestSchema.safeParse(snapshotOwnData(request)).success) return false;
    if (!prior) {
      const publication = request.publicationId && draft.publications.get(request.publicationId);
      if ((request.publicationId && (!publication || publication.engagementRef !== record.engagementRef ||
        publication.withdrawnAt !== undefined)) || request.closedAt !== undefined ||
        new Set(request.recipientGrantIds).size !== request.recipientGrantIds.length ||
        !request.recipientGrantIds.every(id => {
          const grant = draft.grants.get(id);
          return grant !== undefined && grant.registrationId === record.registrationId && roleKind(grant.role) === 'customer';
        }) || !hasNewTransition(draft, previous, record, 'open_request', key, { at: request.openedAt })) return false;
    } else if (prior.engagementRef !== request.engagementRef || prior.prompt !== request.prompt ||
      prior.recipientGrantIds !== request.recipientGrantIds || prior.publicationId !== request.publicationId ||
      prior.openedAt !== request.openedAt || prior.closesAt !== request.closesAt ||
      prior.closedAt !== undefined || request.closedAt === undefined || request.closedAt < request.openedAt ||
      !hasNewTransition(draft, previous, record, 'close_request', key, { at: request.closedAt })) return false;
  }
  if (draft.contributions.size !== draft.contributionScans.size) return false;
  for (const key of previous.contributions.keys()) if (!draft.contributions.has(key)) return false;
  for (const [key, row] of draft.contributions) {
    const prior = previous.contributions.get(key);
    const scan = draft.contributionScans.get(key);
    if (!scan || (prior && previous.contributionScans.get(key) !== scan)) return false;
    if (prior === row) continue;
    const record = draft.registrations.get(row.engagementRef);
    const request = draft.contributionRequests.get(row.requestId);
    const grant = draft.grants.get(row.grantId);
    if (row.contributionId !== key || !record || !request || request.engagementRef !== record.engagementRef ||
      !grant || grant.registrationId !== record.registrationId || grant.role !== row.submittedRole ||
      !ContributionSchema.safeParse(snapshotOwnData(row)).success) return false;
    if (!prior) {
      if (row.status !== 'submitted' || !request.recipientGrantIds.includes(row.grantId) ||
        draft.audit.lookupAlias(record.registrationId, grant.principalId) !== row.participantAlias ||
        !ScanResultSchema.safeParse(snapshotOwnData(scan)).success ||
        !hasNewTransition(draft, previous, record, 'submit_contribution', key, { at: row.submittedAt })) return false;
    } else {
      if (prior.engagementRef !== row.engagementRef || prior.requestId !== row.requestId || prior.grantId !== row.grantId ||
        prior.text !== row.text || prior.submittedAt !== row.submittedAt || prior.submittedRole !== row.submittedRole ||
        prior.participantAlias !== row.participantAlias || prior.status !== 'submitted' || row.status === 'submitted') return false;
      const action = row.status === 'withdrawn' ? 'withdraw_contribution'
        : row.status === 'declined' ? 'decline_contribution' : 'promote_contribution';
      if (!hasNewTransition(draft, previous, record, action, key, {})) return false;
    }
  }
  return true;
}

function validDecisionRecords(draft: StoreDelta, previous: StoreSnapshot): boolean {
  const newCommands = new Set<string>();
  for (const [command, key] of previous.decisionCommands) if (draft.decisionCommands.get(command) !== key) return false;
  for (const [command, key] of draft.decisionCommands) {
    if (previous.decisionCommands.has(command)) continue;
    if (!collaborationIds.command.safeParse(command).success || newCommands.has(key)) return false;
    newCommands.add(key);
  }
  for (const key of previous.decisionStreams.keys()) if (!draft.decisionStreams.has(key)) return false;
  for (const [key, stream] of draft.decisionStreams) {
    const prior = previous.decisionStreams.get(key);
    if (prior === stream) continue;
    const publication = draft.publications.get(stream.publicationId);
    const registration = publication && draft.registrations.get(publication.engagementRef);
    const tail = prior?.events.at(-1);
    const next = stream.events.at(-1);
    if (key !== stream.publicationId + ':' + stream.participantId || !publication || !registration ||
      !next || !newCommands.delete(key) || !/^par_[a-f0-9]{16}$/.test(stream.participantAlias) ||
      (prior && (prior.participantAlias !== stream.participantAlias ||
        !prior.events.every((event, index) => stream.events[index] === event) ||
        !prior.decisions.every((row, index) => stream.decisions[index] === row))) ||
      stream.events.length !== (prior?.events.length ?? 0) + 1) return false;
    if (!DecisionEventSchema.safeParse(snapshotOwnData(next)).success) return false;
    const { eventDigest, ...payload } = next;
    if (eventDigest !== digestCanonical(payload) ||
      next.publicationId !== stream.publicationId || next.participantAlias !== stream.participantAlias ||
      next.projectionDigest !== publication.audienceDigest || next.previousDecisionId !== (tail?.latestDecisionId ?? null) ||
      next.previousVersion !== (tail?.decisionVersion ?? 0) || next.decisionVersion !== next.previousVersion + 1) return false;
    const decision = stream.decisions.at(-1);
    if (!decision || stream.decisions.length !== (prior?.decisions.length ?? 0) + (next.kind === 'decision' ? 1 : 0) ||
      next.latestDecisionId !== decision.acceptanceId) return false;
    if (next.kind === 'decision') {
      const grant = draft.grants.get(decision.grantId);
      if (!CollabAcceptanceSchema.safeParse(snapshotOwnData(decision)).success ||
        decision.principalId !== stream.participantId || decision.publicationId !== publication.publicationId ||
        decision.engagementRef !== registration.engagementRef || decision.audienceDigest !== publication.audienceDigest ||
        !grant || grant.registrationId !== registration.registrationId || grant.principalId !== decision.principalId ||
        grant.role !== 'customer_reviewer' || next.decision.acceptanceId !== decision.acceptanceId ||
        next.decision.disposition !== decision.disposition || next.decision.recordedAt !== decision.recordedAt ||
        next.decision.role !== decision.role || next.decision.statementVersion !== decision.statementVersion ||
        digestCanonical(next.decision.conditions) !== digestCanonical(decision.conditions) ||
        !hasNewTransition(draft, previous, registration, 'record_acceptance', decision.acceptanceId, { at: decision.recordedAt })) return false;
    } else if (next.kind === 'withdrawal') {
      if (next.acceptanceId !== decision.acceptanceId ||
        !hasNewTransition(draft, previous, registration, 'withdraw_acceptance', next.acceptanceId, { at: next.withdrawnAt })) return false;
    } else if (!stream.decisions.some(row => row.acceptanceId === next.acceptanceId &&
      row.conditions.some(condition => condition.conditionId === next.conditionId)) ||
      !hasNewTransition(draft, previous, registration, 'disposition_condition', next.conditionId,
        { at: next.disposedAt, correlationRef: next.acceptanceId })) return false;
  }
  return newCommands.size === 0;
}

function validState(draft: StoreDelta, previous: StoreSnapshot): boolean {
  if (draft.deploymentSegment !== draft.audit.openDeployment || draft.retirementMarkerUses !== previous.retirementMarkerUses ||
    draft.retiredIdFingerprints.size !== previous.retiredIdFingerprints.size ||
    Array.from(previous.retiredIdFingerprints).some(fingerprint => !draft.retiredIdFingerprints.has(fingerprint)) ||
    !unchangedEntries(previous.retainedDecisionEvidence, draft.retainedDecisionEvidence) ||
    !unchangedEntries(previous.retentionCheckpoints, draft.retentionCheckpoints) ||
    !unchangedEntries(previous.retiredRegistrations, draft.retiredRegistrations) ||
    !Number.isSafeInteger(draft.generation) || draft.generation < previous.generation) return false;
  const priorRegistrations = new Map(Array.from(previous.registrations.values(), record => [record.registrationId, record]));
  const registrations = new Set<string>();
  const generations = new Set<number>();
  let added = 0;
  for (const [reference, record] of draft.registrations) {
    if (record.engagementRef !== reference || registrations.has(record.registrationId) ||
      generations.has(record.generation) || !Number.isSafeInteger(record.generation) ||
      record.generation < 1 || record.generation > draft.generation) return false;
    const prior = priorRegistrations.get(record.registrationId);
    if (prior) {
      if (previous.registrationGrants.get(record.registrationId) !== draft.registrationGrants.get(record.registrationId) ||
        (prior !== record && !validRegistrationChange(draft, previous, prior, record))) return false;
    } else {
      if (record.generation <= previous.generation || wasRetiredId(previous, record.registrationId) ||
        record.closedAt !== null || record.finalExpiry !== null || record.legalHold ||
        !EngagementRegistrationSchema.safeParse(snapshotOwnData(record)).success) return false;
      added++;
    }
    const originalId = draft.registrationGrants.get(record.registrationId);
    const original = originalId && draft.grants.get(originalId);
    if (!original || original.registrationId !== record.registrationId || original.role !== 'internal_admin') return false;
    registrations.add(record.registrationId);
    generations.add(record.generation);
  }
  if (registrations.size !== priorRegistrations.size + added ||
      registrations.size !== draft.registrationGrants.size || draft.generation - previous.generation !== added) return false;
  for (const [key, entry] of previous.identities) {
    const next = draft.identities.get(key);
    if (!next || next.principalId !== entry.principalId || next.kind !== entry.kind) return false;
  }
  const principalKinds = new Map<string, IdentityIndexEntry['kind']>();
  for (const [key, entry] of draft.identities) {
    if (entry.identifierDigest !== key || principalKinds.has(entry.principalId) ||
      (!previous.identities.has(key) && (!identityIndexSchema.safeParse(snapshotOwnData(entry)).success ||
        wasRetiredId(previous, entry.principalId)))) return false;
    principalKinds.set(entry.principalId, entry.kind);
  }
  for (const key of previous.grants.keys()) if (!draft.grants.has(key)) return false;
  for (const [key, grant] of draft.grants) {
    const record = draft.registrations.get(grant.engagementRef);
    const prior = previous.grants.get(key);
    if (grant.grantId !== key || !record || record.registrationId !== grant.registrationId ||
      (prior && prior !== grant && !validGrantChange(draft, previous, record, prior, grant))) return false;
    if (!prior && (wasRetiredId(previous, grant.grantId) || !GrantSchema.safeParse(snapshotOwnData(grant)).success ||
      principalKinds.get(grant.principalId) !== roleKind(grant.role) ||
      !grant.publicationIds.every(id => draft.publications.get(id)?.engagementRef === grant.engagementRef))) return false;
  }
  const previousPublicationIds = previous.publications.keys();
  for (const [key, publication] of draft.publications) {
    const record = draft.registrations.get(publication.engagementRef);
    const prior = previous.publications.get(key);
    const nextPriorKey = previousPublicationIds.next();
    if ((!nextPriorKey.done && nextPriorKey.value !== key) || publication.publicationId !== key || !record ||
      (prior && prior !== publication && !validPublicationChange(draft, previous, record, prior, publication))) return false;
    if (!prior) {
      const parsed = PublicationSchema.safeParse(snapshotOwnData(publication));
      if (!parsed.success || parsed.data.publishedBy === null || principalKinds.get(parsed.data.publishedBy) !== 'internal' ||
        parsed.data.model.baselineRef !== parsed.data.baselineExternalRef ||
        audienceProjectionDigest(parsed.data.model) !== parsed.data.audienceDigest) return false;
    }
  }
  if (previous.publications.size > draft.publications.size) return false;
  if (draft.invitations.size !== draft.invitationHashes.size) return false;
  for (const [key, row] of draft.invitations) {
    const registration = draft.registrations.get(row.engagementRef);
    const prior = previous.invitations.get(key);
    if (row.invitationId !== key || !registration || registration.registrationId !== row.registrationId ||
      draft.invitationHashes.get(row.tokenDigest) !== key ||
      (row.issuedBy === null ? !prior : principalKinds.get(row.issuedBy) !== 'internal') ||
      (prior !== row && !InvitationSchema.safeParse(snapshotOwnData(row)).success)) return false;
    if (!prior && (row.revokedAt !== undefined ||
      !hasNewTransition(draft, previous, registration, 'issue_invitation', key, { at: row.issuedAt }))) return false;
    if (prior && prior !== row && !validInvitationChange(draft, previous, registration, prior, row)) return false;
  }
  for (const [key, prior] of previous.invitations) {
    if (draft.invitations.has(key)) continue;
    const registration = draft.registrations.get(prior.engagementRef);
    if (!registration || prior.revokedAt !== undefined ||
      !hasNewTransition(draft, previous, registration, 'invitation_redeemed', key, {})) return false;
  }
  return validContributionRecords(draft, previous) && validDecisionRecords(draft, previous);
}

function removeInvitation(draft: StoreDelta, invitationId: string): boolean {
  const invitation = draft.invitations.get(invitationId);
  if (!invitation) return false;
  draft.invitationHashes.delete(invitation.tokenDigest);
  return draft.invitations.delete(invitationId);
}

function removeContribution(draft: StoreDelta, contributionId: string): void {
  draft.contributionScans.delete(contributionId);
  draft.contributions.delete(contributionId);
}

function removeDecisionStream(draft: StoreDelta, key: string): void {
  draft.decisionStreams.delete(key);
  for (const [commandId, streamKey] of draft.decisionCommands) {
    if (streamKey === key) draft.decisionCommands.delete(commandId);
  }
}

function visitIdentityLinks(
  snapshot: StoreSnapshot,
  visit: (engagementRef: string, principalId: string | null, identifierDigest?: string) => void,
): void {
  for (const grant of snapshot.grants.values()) visit(grant.engagementRef, grant.principalId);
  for (const invitation of snapshot.invitations.values()) visit(invitation.engagementRef, invitation.issuedBy, invitation.identifierDigest);
  for (const publication of snapshot.publications.values()) visit(publication.engagementRef, publication.publishedBy);
  for (const stream of snapshot.decisionStreams.values()) {
    const publication = snapshot.publications.get(stream.publicationId);
    if (publication) visit(publication.engagementRef, stream.participantId);
  }
}

export function affectedRegistrations(snapshot: StoreSnapshot, identity: IdentityIndexEntry): EngagementRegistration[] {
  const refs = new Set<string>();
  visitIdentityLinks(snapshot, (ref, principalId, identifierDigest) => {
    if (principalId === identity.principalId || identifierDigest === identity.identifierDigest) refs.add(ref);
  });
  return Array.from(snapshot.registrations.values()).filter(record => refs.has(record.engagementRef) ||
    snapshot.audit.lookupAlias(record.registrationId, identity.principalId) !== undefined);
}

function removeIdentity(draft: StoreDelta, { principalId, identifierDigest }: IdentityIndexEntry) {
  const aliases = draft.audit.removeActorAliases(principalId);
  // Keep a collision guard for this store instance without an identifier or registration link.
  draft.retiredIdFingerprints.add(digestCanonical(principalId));
  return { identityEntries: Number(draft.identities.delete(identifierDigest)), ...aliases };
}

function removeRetiredIdentities(draft: StoreDelta, record: EngagementRegistration, deploymentAdmins: readonly string[]): number {
  const retiring = new Set<string>();
  const retained = new Set(deploymentAdmins);
  visitIdentityLinks(draft, (ref, principalId, identifierDigest) => {
    const principals = ref === record.engagementRef ? retiring : retained;
    if (principalId !== null) principals.add(principalId);
    const addressed = identifierDigest === undefined ? undefined : draft.identities.get(identifierDigest);
    if (addressed) principals.add(addressed.principalId);
  });
  const otherRegistrations = Array.from(draft.registrations.values()).filter(item => item.registrationId !== record.registrationId);
  let removed = 0;
  for (const identity of draft.identities.values()) {
    const { principalId } = identity;
    if (retained.has(principalId) ||
      (!retiring.has(principalId) && draft.audit.lookupAlias(record.registrationId, principalId) === undefined) ||
      otherRegistrations.some(item => draft.audit.lookupAlias(item.registrationId, principalId) !== undefined)) continue;
    removed += removeIdentity(draft, identity).identityEntries;
  }
  return removed;
}

function retireRegistration(
  draft: StoreDelta, record: EngagementRegistration, retirement: NonNullable<RetentionChange['retirement']>,
  deploymentAdmins: readonly string[],
): number {
  const { count, headDigest } = draft.audit.checkpoint(record.registrationId);
  const { checkpoint, marker } = retirement;
  const receipts = draft.audit.readSegment(draft.deploymentSegment);
  const checkpointEvent = receipts.at(-2);
  const retirementEvent = receipts.at(-1);
  if (checkpoint.registrationId !== record.registrationId || checkpoint.count !== count || checkpoint.headDigest !== headDigest ||
    marker.registrationId !== record.registrationId || marker.engagementRef !== record.engagementRef || marker.generation !== record.generation ||
    checkpointEvent?.action !== 'retention_checkpoint' || checkpointEvent.targetRef !== record.registrationId ||
    checkpointEvent.count !== count || checkpointEvent.sourceHeadDigest !== headDigest ||
    retirementEvent?.action !== 'engagement_retired' || retirementEvent.targetRef !== record.registrationId) {
    throw new Error('invalid retirement custody');
  }
  let deleted = 1 + removeRetiredIdentities(draft, record, deploymentAdmins);
  for (const [id, grant] of draft.grants) {
    if (grant.registrationId !== record.registrationId) continue;
    draft.grants.delete(id);
    draft.retiredIdFingerprints.add(digestCanonical(id));
    deleted++;
  }
  for (const [id, invitation] of draft.invitations) {
    if (invitation.registrationId === record.registrationId && removeInvitation(draft, id)) deleted++;
  }
  for (const [key, stream] of draft.decisionStreams) {
    if (draft.publications.get(stream.publicationId)?.engagementRef !== record.engagementRef) continue;
    removeDecisionStream(draft, key);
    deleted++;
  }
  for (const [key, evidence] of draft.retainedDecisionEvidence) {
    if (evidence.registrationId !== record.registrationId) continue;
    draft.retainedDecisionEvidence.delete(key);
    deleted++;
  }
  draft.retentionCheckpoints.set(record.registrationId, checkpoint);
  draft.retiredRegistrations.set(record.engagementRef, marker);
  draft.retirementMarkerUses++;
  draft.registrations.delete(record.engagementRef);
  draft.registrationGrants.delete(record.registrationId);
  draft.retiredIdFingerprints.add(digestCanonical(record.registrationId));
  draft.audit.expireSegment(record.registrationId);
  return deleted;
}

export function protectedPublicationIds(snapshot: StoreSnapshot): Set<string> {
  return new Set([
    ...Array.from(snapshot.decisionStreams.values(), stream => stream.publicationId),
    ...Array.from(snapshot.retainedDecisionEvidence.values(), stream => stream.publicationId),
  ]);
}

function applyStoredRetention(draft: StoreDelta, change: RetentionChange | null, deploymentAdmins: readonly string[]): number {
  if (!change) return 0;
  const { record, retirement } = change;
  if (draft.registrations.get(record.engagementRef) !== record || record.legalHold ||
    change.expiredInvitationIds.some(id => draft.invitations.get(id)?.registrationId !== record.registrationId)) {
    throw new Error('invalid retention custody');
  }
  let deleted = retirement ? retireRegistration(draft, record, retirement, deploymentAdmins) :
    change.expiredInvitationIds.reduce((count, id) => count + Number(removeInvitation(draft, id)), 0);
  if (!change.ordinaryContentDue && !retirement) return deleted;

  for (const [id, contribution] of draft.contributions) {
    if (contribution.engagementRef !== record.engagementRef) continue;
    removeContribution(draft, id);
    deleted++;
  }
  for (const [id, request] of draft.contributionRequests) {
    if (request.engagementRef !== record.engagementRef) continue;
    draft.contributionRequests.delete(id);
    deleted++;
  }
  const protectedPublications = protectedPublicationIds(draft);
  const removedPublications = new Set<string>();
  for (const [id, publication] of draft.publications) {
    if (publication.engagementRef !== record.engagementRef || protectedPublications.has(id)) continue;
    draft.publications.delete(id);
    removedPublications.add(id);
    deleted++;
  }
  for (const [id, grant] of draft.grants) {
    if (grant.registrationId !== record.registrationId) continue;
    const publicationIds = grant.publicationIds.filter(publicationId => !removedPublications.has(publicationId));
    if (publicationIds.length !== grant.publicationIds.length) draft.grants.set(id, { ...grant, publicationIds });
  }
  return deleted;
}

function applyStoredErasure(draft: StoreDelta, change: ParticipantErasure): ErasurePlan {
  const { principalId, identifierDigest } = change;
  const identity = draft.identities.get(identifierDigest);
  if (identity?.principalId !== principalId) throw new Error('invalid erasure identity');
  const grants = new Set(Array.from(draft.grants.values()).filter(grant => grant.principalId === principalId).map(grant => grant.grantId));
  let invitations = 0;
  let requestRecipients = 0;
  let contributions = 0;
  let pseudonymisedDecisionStreams = 0;
  for (const [id, invitation] of draft.invitations) {
    if (invitation.identifierDigest === identifierDigest) {
      if (removeInvitation(draft, id)) invitations++;
    } else if (invitation.issuedBy === principalId) {
      draft.invitations.set(id, { ...invitation, issuedBy: null });
    }
  }
  for (const [id, request] of draft.contributionRequests) {
    const recipientGrantIds = request.recipientGrantIds.filter(grantId => !grants.has(grantId));
    if (recipientGrantIds.length === request.recipientGrantIds.length) continue;
    requestRecipients += request.recipientGrantIds.length - recipientGrantIds.length;
    if (recipientGrantIds.length) draft.contributionRequests.set(id, { ...request, recipientGrantIds });
    else draft.contributionRequests.delete(id);
  }
  for (const [id, contribution] of draft.contributions) {
    if (!grants.has(contribution.grantId)) continue;
    removeContribution(draft, id);
    contributions++;
  }
  for (const [key, stream] of draft.decisionStreams) {
    if (stream.participantId !== principalId) continue;
    const publication = draft.publications.get(stream.publicationId);
    const record = publication && draft.registrations.get(publication.engagementRef);
    if (!record) throw new Error('missing decision evidence ownership');
    const { publicationId, participantAlias, events } = stream;
    const decisions = stream.decisions.map(({ principalId: _principal, grantId: _grant, ...decision }) => decision);
    const keyForEvidence = `${record.registrationId}:${publicationId}:${participantAlias}`;
    if (draft.retainedDecisionEvidence.has(keyForEvidence)) throw new Error('duplicate decision evidence custody');
    draft.retainedDecisionEvidence.set(keyForEvidence, {
      registrationId: record.registrationId, publicationId, participantAlias, events, decisions,
    });
    removeDecisionStream(draft, key);
    pseudonymisedDecisionStreams++;
  }
  for (const [id, publication] of draft.publications) {
    if (publication.publishedBy === principalId) draft.publications.set(id, { ...publication, publishedBy: null });
  }
  for (const [id, replacement] of change.replacementRegistrationGrants) {
    const grant = draft.grants.get(replacement);
    const original = draft.registrationGrants.get(id);
    if (!grant || !original || !grants.has(original) || grants.has(replacement) || grant.registrationId !== id || grant.role !== 'internal_admin') {
      throw new Error('invalid erasure grant custody');
    }
    draft.registrationGrants.set(id, replacement);
  }
  if (Array.from(draft.registrationGrants.values()).some(id => grants.has(id))) throw new Error('missing successor registration grant');
  for (const id of grants) {
    draft.grants.delete(id);
    draft.retiredIdFingerprints.add(digestCanonical(id));
  }
  const { identityEntries, ...aliases } = removeIdentity(draft, identity);
  return {
    identityEntries, invitations, grants: grants.size, requestRecipients, contributions,
    pseudonymisedDecisionStreams, ...aliases, manualFollowUp: ['staff_p2', 'exported_copies'],
  };
}

function expireRetentionRecords(draft: StoreDelta, now: number): void {
  for (const [key, checkpoint] of draft.retentionCheckpoints) {
    if (now >= checkpoint.expiresAt) draft.retentionCheckpoints.delete(key);
  }
  for (const [ref, marker] of draft.retiredRegistrations) {
    if (now >= marker.expiresAt) draft.retiredRegistrations.delete(ref);
  }
}

export class InMemoryCollaborationStore {
  #state: StoreDelta;
  #inTransaction = false;

  constructor(audit: AuditLog) {
    this.#state = {
      registrations: new Map(), grants: new Map(),
      invitations: new Map(), invitationHashes: new Map(), publications: new Map(),
      contributionRequests: new Map(), contributions: new Map(), contributionScans: new Map(),
      decisionStreams: new Map(), decisionCommands: new Map(),
      retainedDecisionEvidence: new Map(), retentionCheckpoints: new Map(), retiredRegistrations: new Map(),
      retirementMarkerUses: 0,
      identities: new Map(), retiredIdFingerprints: new Set(), registrationGrants: new Map(), generation: 0,
      deploymentSegment: audit.openDeployment, audit: audit.clone(),
    };
  }

  #copy(): StoreDelta {
    return {
      ...this.#state,
      registrations: new Map(this.#state.registrations),
      grants: new Map(this.#state.grants),
      invitations: new Map(this.#state.invitations),
      invitationHashes: new Map(this.#state.invitationHashes),
      contributionRequests: new Map(this.#state.contributionRequests),
      contributions: new Map(this.#state.contributions),
      contributionScans: new Map(this.#state.contributionScans),
      decisionStreams: new Map(this.#state.decisionStreams),
      decisionCommands: new Map(this.#state.decisionCommands),
      retainedDecisionEvidence: new Map(this.#state.retainedDecisionEvidence),
      retentionCheckpoints: new Map(this.#state.retentionCheckpoints),
      retiredRegistrations: new Map(this.#state.retiredRegistrations),
      publications: new Map(this.#state.publications),
      identities: new Map(this.#state.identities),
      retiredIdFingerprints: new Set(this.#state.retiredIdFingerprints),
      registrationGrants: new Map(this.#state.registrationGrants),
      audit: this.#state.audit.clone(),
    };
  }

  readSnapshot(): StoreSnapshot {
    return Object.freeze(this.#copy());
  }

  readIdentitySnapshot(): ReadonlyMap<string, IdentityIndexEntry> {
    return new Map(this.#state.identities);
  }

  get auditCapacity(): number {
    return this.#state.audit.maxEvents;
  }

  transact<T>(build: (draft: StoreDelta) => Result<T>, observedAt?: number): Result<T> {
    return this.#transact(build, (draft, value) => {
      if (observedAt !== undefined) expireRetentionRecords(draft, observedAt);
      return value;
    });
  }

  transactRetention(
    build: (draft: StoreDelta) => Result<{ now: number; change: RetentionChange | null | 'retired_refusal' }>,
    deploymentAdmins: readonly string[],
  ): Result<Result<{ deleted: number }>> {
    return this.#transact(build, (draft, { change, now }) => {
      expireRetentionRecords(draft, now);
      return change === 'retired_refusal'
        ? { ok: false, code: 'not_found_or_forbidden' } as const
        : { ok: true, value: { deleted: applyStoredRetention(draft, change, deploymentAdmins) } } as const;
    });
  }

  transactDeploymentRetirement(build: (draft: StoreDelta) => Result<RetiredRange>): Result<RetiredRange> {
    return this.#transact(build, (draft, receipt) => {
      const segment = draft.audit.deploymentSegments().find(candidate => candidate.id === receipt.segmentId);
      const head = draft.audit.checkpoint(receipt.segmentId);
      const logged = draft.audit.readSegment(draft.deploymentSegment).at(-1);
      if (receipt.segmentId === draft.deploymentSegment || segment?.closedAt !== receipt.closedAt ||
        head.count !== receipt.count || head.headDigest !== receipt.headDigest ||
        logged?.action !== 'deployment_segment_retired' || logged.targetRef !== receipt.segmentId) {
        throw new Error('invalid deployment retirement custody');
      }
      expireRetentionRecords(draft, receipt.retiredAt);
      draft.audit.expireSegment(receipt.segmentId);
      return receipt;
    });
  }

  transactErasure(build: (draft: StoreDelta) => Result<ParticipantErasure>): Result<ErasurePlan> {
    return this.#transact(build, applyStoredErasure);
  }

  #transact<T, V>(build: (draft: StoreDelta) => Result<V>, finish: (draft: StoreDelta, approval: V) => T): Result<T> {
    if (this.#inTransaction) return unavailable;
    this.#inTransaction = true;
    try {
      const draft = this.#copy();
      const result = build(draft);
      if (result.ok === false) return result;
      if (draft.audit.maxEvents !== this.#state.audit.maxEvents || !this.#state.audit.isPreservedIn(draft.audit) ||
          !validState(draft, this.#state)) return unavailable;
      // Admit the ordinary draft and its audit before applying a scoped lifecycle change within the same transaction.
      const value = frozenData(finish(draft, result.value));
      const installed = {
        ...draft,
        registrations: freezeValues(draft.registrations),
        grants: freezeValues(draft.grants),
        invitations: freezeValues(draft.invitations),
        invitationHashes: new Map(draft.invitationHashes),
        contributionRequests: freezeValues(draft.contributionRequests),
        contributions: freezeValues(draft.contributions),
        contributionScans: freezeValues(draft.contributionScans),
        decisionStreams: freezeValues(draft.decisionStreams),
        decisionCommands: new Map(draft.decisionCommands),
        retainedDecisionEvidence: freezeValues(draft.retainedDecisionEvidence),
        retentionCheckpoints: freezeValues(draft.retentionCheckpoints),
        retiredRegistrations: freezeValues(draft.retiredRegistrations),
        publications: freezeValues(draft.publications),
        identities: freezeValues(draft.identities),
        retiredIdFingerprints: new Set(draft.retiredIdFingerprints),
        registrationGrants: new Map(draft.registrationGrants),
        audit: draft.audit.clone(),
      };
      this.#state = installed;
      return { ok: true, value };
    } catch {
      return unavailable;
    } finally {
      this.#inTransaction = false;
    }
  }
}

/** Trusted domain transaction. Request handlers establish authority before staging a change. */
export function transact<T>(ctx: CollaborationContext, build: (draft: StoreDelta) => Result<T>): Result<T> {
  return ctx.store.transact(build);
}

/** Used when a scoped refusal must commit its audit row before returning its code. */
export function transactAuditedReply<T>(ctx: CollaborationContext, build: (draft: StoreDelta) => Result<Result<T>>, now?: number): Result<T> {
  const committed = ctx.store.transact(build, now);
  return committed.ok === true ? committed.value : committed;
}

export function stageIdentity(draft: StoreDelta, verification: IdentityVerification): Result<VerifiedPrincipal> {
  const principal = decodePrincipal(verification.principal);
  if (!principal) return invalidIdentity;
  const { identifierDigest, kind } = principal;
  const proposed = verification.proposedIndex;
  if (proposed && (proposed.identifierDigest !== identifierDigest || proposed.kind !== kind ||
    proposed.principalId !== principal.principalId || !collaborationIds.principal.safeParse(proposed.principalId).success)) {
    return invalidIdentity;
  }
  const current = draft.identities.get(identifierDigest);
  if (current) {
    if (current.kind !== kind || (proposed === null && current.principalId !== principal.principalId)) return invalidIdentity;
    return { ok: true, value: { ...principal, principalId: current.principalId } };
  }
  if (!proposed || wasRetiredId(draft, proposed.principalId) ||
    Array.from(draft.identities.values()).some(entry => entry.principalId === proposed.principalId)) return invalidIdentity;
  draft.identities.set(identifierDigest, Object.freeze({ identifierDigest, kind, principalId: proposed.principalId }));
  return { ok: true, value: principal };
}

export function isCommittedPrincipal(snapshot: StoreSnapshot, principal: VerifiedPrincipal): boolean {
  const decoded = decodePrincipal(principal);
  if (!decoded) return false;
  const entry = snapshot.identities.get(decoded.identifierDigest);
  return entry?.principalId === decoded.principalId && entry?.kind === decoded.kind;
}
