import type { AuditView } from './audit';
import type { AuthorizedDecisionEvent, DecisionFence, DecisionInput, DispositionInput, ParticipantStatus, WithdrawInput } from './acceptance';
import type {
  CollabAcceptance, Contribution, ContributionRequest, EffectPorts, EffectRequest, EngagementRegistration, Grant, Publication,
  RehearsalEnvelope, Result, VerifiedPrincipal,
} from './contracts';
import type { ContributionRequestInput, ContributionView, PromotionContribution } from './contributions';
import type { RegistrationInput } from './engagements';
import type { EngagementExport, ParticipantExport } from './exports';
import { assembleCollaborationCore } from './facade';
import type { EndGrantReason, InvitationInput, IssuedInvitation } from './invitations';
import type { CollaborationPolicy } from './policy';
import type { Clock, ContentScanner, IdentityPort, RandomSource, SecretHasher } from './ports';
import type { PublicationView } from './publications';
import type { ErasurePlan, RetiredRange } from './retention';
import type { RealEffect } from '../effectSwitches';

export type { BridgeMapping, BridgeSelectionInput, LocalPair } from './bridgeCandidate';

export interface CollaborationDeps {
  effectPorts?: Partial<EffectPorts>;
  clock?: Clock;
  random?: RandomSource;
  hasher?: SecretHasher;
  identity?: IdentityPort;
  scanner?: ContentScanner;
  deploymentAdmins?: readonly string[];
}
export interface CollaborationCore {
  invokeEffect<K extends RealEffect>(kind: K, request: EffectRequest[K]): Result<void>;
  registerEngagement(assertion: unknown, input: RegistrationInput): Result<EngagementRegistration>;
  closeEngagement(actor: VerifiedPrincipal, engagementRef: string): Result<void>;
  setLegalHold(actor: VerifiedPrincipal, engagementRef: string, held: boolean): Result<void>;
  applyRetention(actor: VerifiedPrincipal, engagementRef: string): Result<{ deleted: number }>;
  eraseParticipant(actor: VerifiedPrincipal, participantId: string): Result<ErasurePlan>;
  retireDeploymentSegment(actor: VerifiedPrincipal, segmentId: string): Result<RetiredRange>;
  issueInvitation(actor: VerifiedPrincipal, input: InvitationInput): Result<IssuedInvitation>;
  revokeInvitation(actor: VerifiedPrincipal, invitationId: string): Result<void>;
  redeemInvitation(token: string, assertion: unknown): Result<Grant>;
  addPublicationToGrant(actor: VerifiedPrincipal, grantId: string, publicationId: string): Result<void>;
  endGrant(actor: VerifiedPrincipal, grantId: string, reason: EndGrantReason): Result<void>;
  openRequest(actor: VerifiedPrincipal, input: ContributionRequestInput): Result<ContributionRequest>;
  closeRequest(actor: VerifiedPrincipal, requestId: string): Result<void>;
  submitContribution(actor: VerifiedPrincipal, requestId: string, text: string): Result<Contribution>;
  listContributions(actor: VerifiedPrincipal, requestId: string): Result<ContributionView[]>;
  withdrawContribution(actor: VerifiedPrincipal, contributionId: string): Result<void>;
  declineContribution(actor: VerifiedPrincipal, contributionId: string): Result<void>;
  markPromoted(actor: VerifiedPrincipal, contributionId: string): Result<void>;
  prepareContributionPromotion(actor: VerifiedPrincipal, contributionId: string): Result<PromotionContribution>;
  recordCollabAcceptance(actor: VerifiedPrincipal, input: DecisionInput & DecisionFence): Result<CollabAcceptance>;
  withdrawCollabAcceptance(actor: VerifiedPrincipal, input: WithdrawInput & DecisionFence): Result<void>;
  dispositionCollabCondition(actor: VerifiedPrincipal, input: DispositionInput & DecisionFence): Result<void>;
  collabAcceptanceStatus(actor: VerifiedPrincipal, publicationId: string, participantId: string): Result<ParticipantStatus>;
  snapshotBridgeEvents(actor: VerifiedPrincipal, publicationId: string, participantId: string): Result<readonly AuthorizedDecisionEvent[]>;
  publishProjection(actor: VerifiedPrincipal, engagementRef: string, model: unknown): Result<Publication>;
  withdrawPublication(actor: VerifiedPrincipal, publicationId: string): Result<void>;
  readPublication(actor: VerifiedPrincipal, publicationId: string): Result<PublicationView>;
  listPublications(actor: VerifiedPrincipal, engagementRef: string): Result<readonly PublicationView[]>;
  readAudit(actor: VerifiedPrincipal, engagementRef: string): Result<AuditView>;
  exportEngagement(actor: VerifiedPrincipal, engagementRef: string): Result<RehearsalEnvelope<EngagementExport>>;
  exportOwn(actor: VerifiedPrincipal, engagementRef: string): Result<RehearsalEnvelope<ParticipantExport>>;
  exportParticipant(actor: VerifiedPrincipal, engagementRef: string, participantRef: string): Result<RehearsalEnvelope<ParticipantExport>>;
}

export function createCollaborationCore(deps: CollaborationDeps, policy?: CollaborationPolicy): CollaborationCore {
  return assembleCollaborationCore(deps, policy);
}
