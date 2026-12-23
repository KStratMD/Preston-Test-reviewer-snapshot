import { createAuditLog, type AuditView } from './audit';
import {
  collabAcceptanceStatus, dispositionCollabCondition, recordCollabAcceptance, snapshotBridgeEvents, withdrawCollabAcceptance,
  type DecisionFence, type DecisionInput, type DispositionInput, type WithdrawInput,
} from './acceptance';
import { EFFECT_SWITCHES, type RealEffect } from '../effectSwitches';
import {
  collaborationIds, decodePrincipal, matchesEffectRequest, type EffectRequest, type Result,
  type EngagementRegistration, type Publication, type RehearsalEnvelope, type VerifiedPrincipal,
} from './contracts';
import { effectRefusals, refusingPorts } from './effects';
import {
  closeRequest, declineContribution, listContributions, markPromoted, openRequest, prepareContributionPromotion,
  submitContribution, withdrawContribution, type ContributionRequestInput,
} from './contributions';
import { validatePolicy, type CollaborationPolicy } from './policy';
import { closeEngagement, decodeRegistration, registerEngagement, setLegalHold, type RegistrationInput } from './engagements';
import { exportEngagement, exportOwn, exportParticipant, readAudit, type EngagementExport } from './exports';
import {
  addPublicationToGrant, endGrant, issueInvitation, redeemInvitation, revokeInvitation,
  type EndGrantReason, type InvitationInput,
} from './invitations';
import { listPublications, publishProjection, readPublication, withdrawPublication, type PublicationView } from './publications';
import { SyntheticIdentityProvider } from './ports';
import { applyRetention, eraseParticipant, retireDeploymentSegment } from './retention';
import { InMemoryCollaborationStore, type CollaborationContext } from './store';
import type { CollaborationCore, CollaborationDeps } from './index';

function captureAuthority(deps: CollaborationDeps): CollaborationContext['authority'] {
  const raw: unknown = Object.getOwnPropertyDescriptor(deps, 'deploymentAdmins')?.value;
  const admins = Array.isArray(raw) ? (raw as unknown[]).filter((id): id is string => collaborationIds.principal.safeParse(id).success) : [];
  return Object.freeze({ deploymentAdmins: Object.freeze(admins) });
}

/** Internal assembly for synthetic fixtures. The public constructor owns its store. */
export function assembleCollaborationCore(
  deps: CollaborationDeps, policy?: CollaborationPolicy, fixtureStore?: InMemoryCollaborationStore,
): CollaborationCore {
  const capturedPolicy = policy === undefined ? undefined : validatePolicy(policy);

  function withPolicy<T>(run: (policy: Readonly<CollaborationPolicy>) => Result<T>): Result<T> {
    if (capturedPolicy === undefined) return { ok: false, code: 'policy_unavailable' };
    return run(capturedPolicy);
  }

  const authority = capturedPolicy === undefined ? undefined : captureAuthority(deps);
  let context: CollaborationContext | undefined;

  function withContext<T>(run: (ctx: CollaborationContext) => Result<T>): Result<T> {
    return withPolicy(activePolicy => {
      if (!context) {
        const { clock, random, hasher, identity, scanner } = deps;
        if (!authority || !clock || !random || (!identity && !hasher)) return { ok: false, code: 'audit_unavailable' };
        const store = fixtureStore ?? new InMemoryCollaborationStore(createAuditLog(activePolicy, random));
        if (store.auditCapacity !== activePolicy.audit.maxEvents) return { ok: false, code: 'audit_unavailable' };
        const identityPort = identity ?? (hasher && new SyntheticIdentityProvider(hasher, random, () => store.readIdentitySnapshot()));
        if (!identityPort) return { ok: false, code: 'audit_unavailable' };
        context = { policy: activePolicy, store, authority, clock, random, hasher, identity: identityPort, scanner };
      }
      return run(context);
    });
  }

  function withActor<T>(raw: unknown, run: (ctx: CollaborationContext, actor: VerifiedPrincipal) => Result<T>): Result<T> {
    return withPolicy(() => {
      const actor = decodePrincipal(raw);
      if (!actor) return { ok: false, code: 'not_found_or_forbidden' };
      return withContext(ctx => run(ctx, actor));
    });
  }

  return Object.freeze({
    registerEngagement(assertion: unknown, input: RegistrationInput): Result<EngagementRegistration> {
      return withPolicy(() => {
        const request = decodeRegistration(input);
        if (request.ok === false) return request;
        return withContext(ctx => {
          const verification = ctx.identity.verify(assertion);
          return verification.ok === true ? registerEngagement(ctx, verification.value, request.value) : verification;
        });
      });
    },
    closeEngagement(actor: VerifiedPrincipal, engagementRef: string): Result<void> {
      return withActor(actor, (ctx, verified) => closeEngagement(ctx, verified, engagementRef));
    },
    setLegalHold(actor: VerifiedPrincipal, engagementRef: string, held: boolean): Result<void> {
      return withActor(actor, (ctx, verified) => setLegalHold(ctx, verified, engagementRef, held));
    },
    applyRetention(actor: VerifiedPrincipal, engagementRef: string) {
      return withActor(actor, (ctx, verified) => applyRetention(ctx, verified, engagementRef));
    },
    eraseParticipant(actor: VerifiedPrincipal, participantId: string) {
      return withActor(actor, (ctx, verified) => eraseParticipant(ctx, verified, participantId));
    },
    retireDeploymentSegment(actor: VerifiedPrincipal, segmentId: string) {
      return withActor(actor, (ctx, verified) => retireDeploymentSegment(ctx, verified, segmentId));
    },
    issueInvitation(actor: VerifiedPrincipal, input: InvitationInput) {
      return withActor(actor, (ctx, verified) => issueInvitation(ctx, verified, input));
    },
    revokeInvitation(actor: VerifiedPrincipal, invitationId: string) {
      return withActor(actor, (ctx, verified) => revokeInvitation(ctx, verified, invitationId));
    },
    redeemInvitation(token: string, assertion: unknown) {
      return withContext(ctx => redeemInvitation(ctx, token, assertion));
    },
    addPublicationToGrant(actor: VerifiedPrincipal, grantId: string, publicationId: string) {
      return withActor(actor, (ctx, verified) => addPublicationToGrant(ctx, verified, grantId, publicationId));
    },
    endGrant(actor: VerifiedPrincipal, grantId: string, reason: EndGrantReason) {
      return withActor(actor, (ctx, verified) => endGrant(ctx, verified, grantId, reason));
    },
    openRequest(actor: VerifiedPrincipal, input: ContributionRequestInput) {
      return withActor(actor, (ctx, verified) => openRequest(ctx, verified, input));
    },
    closeRequest(actor: VerifiedPrincipal, requestId: string) {
      return withActor(actor, (ctx, verified) => closeRequest(ctx, verified, requestId));
    },
    submitContribution(actor: VerifiedPrincipal, requestId: string, text: string) {
      return withActor(actor, (ctx, verified) => submitContribution(ctx, verified, requestId, text));
    },
    listContributions(actor: VerifiedPrincipal, requestId: string) {
      return withActor(actor, (ctx, verified) => listContributions(ctx, verified, requestId));
    },
    withdrawContribution(actor: VerifiedPrincipal, contributionId: string) {
      return withActor(actor, (ctx, verified) => withdrawContribution(ctx, verified, contributionId));
    },
    declineContribution(actor: VerifiedPrincipal, contributionId: string) {
      return withActor(actor, (ctx, verified) => declineContribution(ctx, verified, contributionId));
    },
    markPromoted(actor: VerifiedPrincipal, contributionId: string) {
      return withActor(actor, (ctx, verified) => markPromoted(ctx, verified, contributionId));
    },
    prepareContributionPromotion(actor: VerifiedPrincipal, contributionId: string) {
      return withActor(actor, (ctx, verified) => prepareContributionPromotion(ctx, verified, contributionId));
    },
    recordCollabAcceptance(actor: VerifiedPrincipal, input: DecisionInput & DecisionFence) {
      return withActor(actor, (ctx, verified) => recordCollabAcceptance(ctx, verified, input));
    },
    withdrawCollabAcceptance(actor: VerifiedPrincipal, input: WithdrawInput & DecisionFence) {
      return withActor(actor, (ctx, verified) => withdrawCollabAcceptance(ctx, verified, input));
    },
    dispositionCollabCondition(actor: VerifiedPrincipal, input: DispositionInput & DecisionFence) {
      return withActor(actor, (ctx, verified) => dispositionCollabCondition(ctx, verified, input));
    },
    collabAcceptanceStatus(actor: VerifiedPrincipal, publicationId: string, participantId: string) {
      return withActor(actor, (ctx, verified) => collabAcceptanceStatus(ctx, verified, publicationId, participantId));
    },
    snapshotBridgeEvents(actor: VerifiedPrincipal, publicationId: string, participantId: string) {
      return withActor(actor, (ctx, verified) => snapshotBridgeEvents(ctx, verified, publicationId, participantId));
    },
    publishProjection(actor: VerifiedPrincipal, engagementRef: string, model: unknown): Result<Publication> {
      return withActor(actor, (ctx, verified) => publishProjection(ctx, verified, engagementRef, model));
    },
    withdrawPublication(actor: VerifiedPrincipal, publicationId: string): Result<void> {
      return withActor(actor, (ctx, verified) => withdrawPublication(ctx, verified, publicationId));
    },
    readPublication(actor: VerifiedPrincipal, publicationId: string): Result<PublicationView> {
      return withActor(actor, (ctx, verified) => readPublication(ctx, verified, publicationId));
    },
    listPublications(actor: VerifiedPrincipal, engagementRef: string): Result<readonly PublicationView[]> {
      return withActor(actor, (ctx, verified) => listPublications(ctx, verified, engagementRef));
    },
    readAudit(actor: VerifiedPrincipal, engagementRef: string): Result<AuditView> {
      return withActor(actor, (ctx, verified) => readAudit(ctx, verified, engagementRef));
    },
    exportEngagement(actor: VerifiedPrincipal, engagementRef: string): Result<RehearsalEnvelope<EngagementExport>> {
      return withActor(actor, (ctx, verified) => exportEngagement(ctx, verified, engagementRef));
    },
    exportOwn(actor: VerifiedPrincipal, engagementRef: string) {
      return withActor(actor, (ctx, verified) => exportOwn(ctx, verified, engagementRef));
    },
    exportParticipant(actor: VerifiedPrincipal, engagementRef: string, participantRef: string) {
      return withActor(actor, (ctx, verified) => exportParticipant(ctx, verified, engagementRef, participantRef));
    },
    invokeEffect<K extends RealEffect>(kind: K, request: EffectRequest[K]): Result<void> {
      return withPolicy(() => {
        if (typeof kind !== 'string' || !Object.hasOwn(EFFECT_SWITCHES, kind)) {
          return { ok: false, code: 'not_found_or_forbidden' };
        }
        if (!EFFECT_SWITCHES[kind]) return { ok: false, code: effectRefusals[kind] };
        if (!matchesEffectRequest(kind, request)) return { ok: false, code: 'not_found_or_forbidden' };
        const port = deps.effectPorts?.[kind] ?? refusingPorts[kind];
        return port(request);
      });
    },
  });
}
