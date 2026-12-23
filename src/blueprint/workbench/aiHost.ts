import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { z } from 'zod';
import { createActivityLog, downloadActivity, dropSessionLog, type LogScope } from '../ai/activity';
import {
  createAuthorityStore, sameRoleBinding, type ConsentRecord, type FeatureConsent, type WorkbenchBinding, type WorkbenchFeature,
} from '../ai/authority';
import {
  createDefaultCalibrationRegistry, createShippedCalibrationRegistry, isDiscoveryTriageTrialEnabled,
  resolveDiscoveryTriageGate, type CalibrationRegistry, type DiscoveryTriageMode, type ScreenerReplyIdentity,
} from '../ai/calibrationRegistry';
import { createSecretRegistry, scanPatterns, scanSink, submitKey, type OriginField, type PatternException,
  type SinkMessage } from '../ai/credentials';
import {
  contradictionDecisionContract, createContradictionDecisionAdapter, serializeContradictionDecision, type ContradictionDecisionSend,
} from '../ai/contradictionDecisionClient';
import { createDecisionAdapter, decisionContract, serializeChoiceDecision, type DecisionSend } from '../ai/decisionClients';
import { canonicalDestination, requestTarget, type DecisionKind, type Destination, type GeneratorKind, type RoleBinding } from '../ai/destination';
import { createDecisionDispatchState, createDispatchState, createDispatchStateForTest, createLabeledDecisionDispatchState,
  dispatch as send, type Capability, type DecisionDispatchResult, type LabeledDecisionDispatchResult, type SettledAttempt } from '../ai/dispatch';
import { serializeTurn, summarizeModel } from '../ai/generator';
import { A7_LIMITS } from '../ai/limits';
import { DESIGN_LIMITS } from '../design/limits';
import { createPreferences, type Preferences, type RolePreference } from '../ai/preferences';
import { createProbeController, getProbeRequest, type ProbeScope } from '../ai/probes';
import { createReceiptStore, type PreviewHandle, type ProviderBudget, type RunTurnReceipt, type SingleCallReceipt } from '../ai/receipts';
import { createLedger, estimateAttempt, remainingSpend, setSpendCaps, type SpendCaps } from '../ai/spend';
import type { TestTransportHooks } from '../ai/transport';
import type { GatewayReply, MatchStatus, Turn } from '../ai/turn';
import { applyEdit, EngagementEditSchema, type AuthoringDeps, type EditResult } from '../engagement/authoring';
import { coveredDigest, latestBaseline } from '../engagement/baselines';
import { MAX_DOCUMENT_BYTES, MAX_STRING_CHARS } from '../engagement/bounds';
import { digestCanonical } from '../engagement/canonical';
import type { BaselineRecord, EngagementDocument } from '../engagement/document';
import { measureSavedBytes } from '../engagement/documentBounds';
import { snapshotDocument } from '../engagement/packages/generate';
import type { ReadinessInputs } from '../engagement/readiness';
import { LINK_RULES } from '../engagement/references';
import { RECORD_REGISTRY, type RecordRef } from '../engagement/records';
import { canonicalJson } from '../discovery/canonical';
import { resolveSourceRef, type Anchor, type SourceRef } from '../discovery/contracts';
import {
  buildContradictionGeneratorTurn, buildContradictionProposals, CONTRADICTION_LABELS, CONTRADICTION_RUBRIC_DATE_ENV_NOTE,
  CONTRADICTION_RUBRIC_DIGEST, CONTRADICTION_RUBRIC_VERSION, createShippedContradictionCalibrationRegistry,
  expectedContradictionServingModel, generateContradictionCandidatePairs, isContradictionScreenEnabled,
  matchesCalibratedServingModel, MAX_CONTRADICTION_EXPLANATION_CHARS, MAX_CONTRADICTION_OFFSET,
  MAX_CONTRADICTION_PAIRS_PER_RUN, neutralScreenerExplanation, parseContradictionGeneratorOutput,
  type ContradictionCalibrationRegistry, type ContradictionCandidatePair, type ContradictionLabel,
  type ContradictionProposal, type ScreenedContradictionPair,
} from '../discovery/contradictions';
import { ParserWorkerHost } from '../discovery/extraction/workerHost';
import { createGeneratorScreen, startLiveRun } from '../discovery/liveRun';
import { anchorsIntersect, cellMatcher } from '../discovery/retrieval';
import type { AttemptContext } from '../discovery/runState';
import { buildScreenInput, screenPolicy, SCREEN_RUBRIC, SCREEN_RUBRIC_DIGEST } from '../discovery/screening';
import type { ScreenAdapter } from '../discovery/tools';
import { commitAiCandidate, prepareCandidate } from './aiCandidate';
import { compareCitation } from './aiCitation';
import { classifyRecords, guardIdentifiers } from './aiClassification';
import { allowsSavedConsentProjection } from './aiConsentIntegrity';
import {
  attributionLabel, checkConsistency, checkInternalBaseline, consistencyBlockCode, repairEvidence, type RepairSelection,
} from './aiConsistency';
import { createDiscoveryScan } from './aiDiscoveryScan';
import { buildContradictionScreenCandidate, type ContradictionScreenSelectionItem } from './aiDiscoveryWriter';
import { aiEvidenceKind, decodeAttribution, decodeContradictionStatement, decodeDiscoveryStatement, decodeLinkRankingStatement,
  decodeMappingStatement, decodeQuestionStatement, encodeAttribution, encodeConsent, encodeLinkRankingStatement, evidenceIdentity,
  screenAttribution, substantiveDigest, tryEncodeQuestionStatement, type ScreenerSlots } from './aiEvidence';
import { createMappingWriter, type MappingWriter } from './aiMappingWriter';
import { discardApprovedRun, handleIntakeAction, intakeActions, takeApprovedRun, type ApprovedRun, type ManifestContext } from './aiManifest';
import { freezeFindings, projectRecords, type FindingSnapshot, type ProjectionRequest, type RecordProjection } from './aiProjection';
import { dismissAnswer, judgeAnswer, keepAnswer, MAX_QUESTION_CHARS, MAX_QUESTION_PASSAGES, QUESTION_PASSAGE_ID, QUESTION_PASSAGE_PAGE,
  questionTurn, resolveQuestionPassages, retrieveQuestion, stagedQuestionSources, type QuestionProjection, type QuestionRequest } from './aiQuestions';
import { bindDiscoverySelection, clearDiscoverySelection, clearQuestionSelection, clearVerificationSelection,
  commitQuestionSelection, commitSelection, commitVerificationSelection, hasQuestionSelection, prepareQuestionFollowUp,
  previewSelection, previewVerificationSelection, questionStatementFor,
  type DiscoveryCitation, type DiscoveryReview, type EditedSelection, type VerificationReview } from './aiSelection';
import { discardStage, orderedStagedUploads, readStageState, stageGuardedUpload, UploadRefusal } from './aiUpload';
import { reviewVerification, verificationTurn } from './aiVerification';
import { confirmLiveMapping, dispatchLiveMapping, prepareLiveMapping, readLiveMappingSelection, type MappingContext } from './designSuggestions';
import {
  buildLegalLinkEdit, createShippedLinkRankerEvalRegistry, isAiLinkRankerEnabled, isLexicalLinkRankerEnabled,
  judgeDecisionLinkRanking, judgeGeneratorLinkRanking, LINK_RELATIONS, linkRankingDecisionInput, linkRankingGeneratorTurn,
  projectLinkRankingForAi, type AiLinkRankingResult, type AiLinkRankProjection, type LinkRankerEvalRegistry,
} from './linkRanker';
import {
  blockedExternalBaselinesForDocument, externalSensitivityTurn, isLocalReleaseTriageEnabled, LOCAL_ATTESTATION_NOTICE,
  projectExternalSensitivity, resolveKeepPrivateTarget, reviewExternalSensitivity,
  type BoundSensitivityFinding, type ExternalSensitivityProjection, type ExternalSensitivityTarget,
  type KeepPrivateResolution,
} from './externalSensitivity';
import { ownsGuardedAiTransport } from './server';
import { IDLE_MS, questionAnswers, type Session, type SessionStore, type StoredAnswer } from './sessions';

declare const authenticatedRequest: unique symbol;
export type AuthenticatedRequest = Readonly<{ [authenticatedRequest]: true }>;

export type ValidatedCapability = Readonly<{
  capability: Capability;
  attemptIds: readonly number[];
  validation: 'valid_probe' | 'valid_feature' | 'valid_decision' | 'invalid';
}>;

export type SessionGate = Readonly<{
  signal: AbortSignal;
  isLive(): boolean;
  transition<T>(apply: (live: Session) => T): Promise<T>;
  previewSingleCall(
    feature: Exclude<WorkbenchFeature, 'discovery' | 'contradiction_screening'>, rebuild: (live: Session) => Turn,
    targets: readonly RecordRef[], stillEligible?: () => boolean, exceptionCount?: number,
  ): PreviewHandle;
  sendSingleCall(feature: Exclude<WorkbenchFeature, 'discovery' | 'contradiction_screening'>, handle: string, sha256: string): Promise<GatewayReply>;
  reportValidation(capability: Capability, validation: ValidatedCapability['validation']): void;
}>;

export type SessionAction = (
  request: AuthenticatedRequest,
  session: Session,
  command: unknown,
  gate: SessionGate,
) => Promise<unknown>;

export type LaunchContext = Readonly<{
  store: SessionStore;
  launchToken: string;
  diagnosticsSafe: boolean;
  preferencesDirectory: string;
  environment: Readonly<NodeJS.ProcessEnv>;
  deprecatedKeyDiscarded?: boolean;
  providerBudget?: ProviderBudget;
  linkRankerEvalRegistry?: LinkRankerEvalRegistry;
  linkRankCaps?: SpendCaps;
  beforePhysicalSend?: (attemptId: number, launchId: string, caps: SpendCaps) => void;
  observeSettlement?: (attempt: SettledAttempt) => void;
  observeValidation?: (result: ValidatedCapability) => void;
  contradictionCalibration?: ContradictionCalibrationRegistry;
}>;

export type TestLaunchContext = LaunchContext & Readonly<{
  calibrationRegistry?: CalibrationRegistry;
}>;

type AiResponse = Readonly<{ status: number; body: unknown }>;
type SingleFeature = Exclude<WorkbenchFeature, 'discovery' | 'contradiction_screening'>;
type SessionQueue = <T>(id: string, apply: () => T) => Promise<T>;
type RepairAccess = Readonly<{
  authoring: AuthoringDeps;
  readinessInputs(session: Session): ReadinessInputs;
  canInstall(session: Session): boolean;
  install(session: Session, before: EngagementDocument, candidate: EngagementDocument, signal: AbortSignal): boolean;
}>;
type Route = { action: string; sessionId?: string };
type SinglePreview = {
  preview: PreviewHandle;
  binding: Extract<SingleCallReceipt, { scope: WorkbenchBinding }>;
  rebuild: (live: Session) => Turn;
  targets: readonly RecordRef[];
  stillEligible?: () => boolean;
};
type VerificationPreview = Readonly<{
  handle: string;
  snapshot: FindingSnapshot;
  projection: RecordProjection;
  request: ProjectionRequest;
  consentId: string;
  role: RoleBinding;
  expiresAt: number;
}>;
type QuestionCommand = z.infer<typeof questionCommand>;
type QuestionPreview = Readonly<{
  handle: string;
  command: QuestionCommand;
  fingerprint: string;
  projection: QuestionProjection;
  consentId: string;
  role: RoleBinding;
  expiresAt: number;
}>;
type PreparedContradictionPair = Readonly<{
  pair: ContradictionCandidatePair;
  bytes: Buffer;
  sha256: string;
  maxOutputTokens: number;
  turn: Turn | null;
}>;
type ContradictionPreview = Readonly<{
  handle: string;
  digest: string;
  patternScope: string;
  exceptions: readonly PatternException[];
  exceptionCount: number;
  original: EngagementDocument;
  scope: WorkbenchBinding;
  consentId: string;
  generatorRole: RoleBinding;
  dispatchRole: RoleBinding;
  usesScreener: boolean;
  contract: NonNullable<ReturnType<typeof decisionContract>> | null;
  usedD3: boolean;
  caps: SpendCaps;
  targets: readonly RecordRef[];
  pairs: readonly PreparedContradictionPair[];
  expiresAt: number;
}>;
type ContradictionReview = Readonly<{
  id: string;
  original: EngagementDocument;
  scope: WorkbenchBinding;
  consentId: string;
  generatorRole: RoleBinding;
  generatorMatch: MatchStatus | 'mixed';
  screenerSlots?: ScreenerSlots;
  requestDigest: string;
  proposals: readonly ContradictionProposal[];
  pairRequiresD3: ReadonlyMap<string, boolean>;
  expiresAt: number;
}>;
type ContradictionSelection = Readonly<{
  handle: string;
  digest: string;
  review: ContradictionReview;
  candidate: EngagementDocument;
  targetIds: readonly string[];
  epoch: number;
  expiresAt: number;
}>;
type LinkRankPreview = Readonly<{
  handle: string;
  mode: 'decision' | 'generator';
  command: z.infer<typeof linkRankPreviewCommand>;
  fingerprint: string;
  projection: AiLinkRankProjection;
  consentId: string;
  role: RoleBinding;
  expiresAt: number;
  preview: PreviewHandle;
  targets: readonly RecordRef[];
  decision?: Readonly<{
    pairId: string;
    contract: NonNullable<ReturnType<typeof decisionContract>>;
    binding: Extract<SingleCallReceipt, { scope: WorkbenchBinding }>;
    exceptions: readonly PatternException[];
    scope: string;
  }>;
}>;
type LinkRankReview = Readonly<{
  reviewId: string;
  original: EngagementDocument;
  projection: AiLinkRankProjection;
  ranked: AiLinkRankingResult;
  consent: ConsentRecord;
  role: RoleBinding;
  matchStatus: 'matched' | 'version_label';
  requestDigest: string;
  expiresAt: number;
}>;
type ExternalSensitivityPreview = Readonly<{
  handle: string;
  sessionId: string;
  baselineId: string;
  projection: ExternalSensitivityProjection;
  consentId: string;
  role: RoleBinding;
  expiresAt: number;
}>;
type ExternalSensitivityStoredReview = Readonly<{
  id: string;
  sessionId: string;
  epoch: number;
  replacementGeneration: number;
  baselineId: string;
  audienceProjectionDigest: string;
  findings: readonly BoundSensitivityFinding[];
  targets: readonly ExternalSensitivityTarget[];
}>;
type SessionAiState = {
  logScope: Extract<LogScope, { kind: 'session' }>;
  engagementHandle: string;
  fence: AbortController;
  grant?: { record: ConsentRecord; controller: AbortController };
  previews: Map<string, SinglePreview>;
  repairs: Map<string, { document: EngagementDocument; selection: RepairSelection; expiresAt: number }>;
  verificationPreview?: VerificationPreview;
  verificationReview?: VerificationReview;
  verificationChallenge?: { handle: string; scope: string; expiresAt: number; matches: readonly PatternException[] };
  questionPreview?: QuestionPreview;
  questionChallenge?: SessionAiState['verificationChallenge'];
  contradictionPreview?: ContradictionPreview;
  contradictionChallenge?: SessionAiState['verificationChallenge'];
  contradictionReview?: ContradictionReview;
  contradictionSelection?: ContradictionSelection;
  activeContradictionRunId?: string;
  linkRankPreview?: LinkRankPreview;
  linkRankChallenge?: {
    handle: string;
    scope: string;
    requestToken: string;
    expiresAt: number;
    matches: readonly PatternException[];
  };
  linkRankReview?: LinkRankReview;
  activeLinkRankSeq?: number;
  externalSensitivityPreview?: ExternalSensitivityPreview;
  externalSensitivityReview?: ExternalSensitivityStoredReview;
  externalSensitivityChallenge?: SessionAiState['verificationChallenge'];
  discovery?: ActiveDiscoveryRun;
  cancelledDiscoveryId?: string;
};
type ActiveDiscoveryRun = {
  run: ApprovedRun;
  startHandle: string;
  stop(): void;
  current(): boolean;
  status: 'pending' | 'failed' | 'cancelled' | 'ready';
  review?: DiscoveryReview;
};
type GuardedRoute = Route & {
  session?: Session; epoch?: number; document?: Session['document']; fence?: AbortSignal;
  uploadRequest?: IncomingMessage; replacementGeneration?: number;
};

// Keep the boolean gates. Only a fixed reason crosses async boundaries.
export type CheckFailure = 'scanner_exception' | 'internal_check' | 'response_check' | 'request_check' | 'host_unavailable';
const checkFailures = new AsyncLocalStorage<{ reason?: CheckFailure }>();
function refuseCheck(reason: CheckFailure): false {
  const scope = checkFailures.getStore();
  if (scope) scope.reason ??= reason;
  return false;
}

export type WorkbenchAiHost = Readonly<{
  aiAvailable: boolean;
  discoveryTriageTrialEnabled: boolean;
  contradictionScreenAvailable: boolean;
  lexicalLinkRankerEnabled: boolean;
  aiLinkRankerEnabled: boolean;
  localReleaseTriageEnabled: boolean;
  selectScreenAdapter(run: ApprovedRun): ScreenAdapter;
  hasRoute(path: string): boolean;
  guardAiRequest(request: IncomingMessage): AuthenticatedRequest;
  handleAiRequest(request: AuthenticatedRequest, command: unknown, signal?: AbortSignal): Promise<AiResponse>;
  bindSessionQueue(store: SessionStore, queue: SessionQueue, generation: (id: string) => number, repairs: RepairAccess): void;
  registerSessionCredentials(session: Session, cleanupToken: string): void;
  releaseSession(session: Session): void;
  withCheckScope<T>(scope: { reason?: CheckFailure }, run: () => T): T;
  refuseCheck(reason: CheckFailure): false;
  allowsWorkbenchSink(message: Omit<SinkMessage, 'app' | 'role'>): boolean;
  describeDraft(document: EngagementDocument): Record<string, unknown>;
  editDraft(document: EngagementDocument, revision: number, command: unknown, authoring: AuthoringDeps): ReturnType<typeof applyEdit>;
  commitOrdinaryCandidate(before: EngagementDocument, candidate: EngagementDocument, authoring: AuthoringDeps): EditResult;
  draftBlock(document: EngagementDocument): string | undefined;
  baselineBlock(baseline: BaselineRecord): string | undefined;
  allowsExternalSnapshot(document: EngagementDocument): boolean;
  blockedExternalBaselines(document: EngagementDocument): readonly string[];
  /** Flag-independent: a saved "Keep private" still requires a refreeze after the pilot is switched off. */
  externalRefreezeRequired(document: EngagementDocument, baselineId: string): boolean;
  resolveExternalSensitivityKeepPrivate(
    session: Session,
    binding: { sessionId: string; baselineId: string; audienceProjectionDigest: string; externalAlias: string },
  ): KeepPrivateResolution | Readonly<{ ok: false; code: 'triage_finding_stale' }>;
  fenceSession(session: Session): void;
  replaceDocument(session: Session): void;
  registerSessionAction(name: string, handler: SessionAction): void;
  dispose(): void;
}>;

const prefix = '/api/workbench/ai/';
const launchActions = new Set(['settings', 'key', 'probes/preview', 'probes/dispatch', 'activity/download']);
const sessionActions = new Set(['consent', 'activity/download', 'repairs/preview', 'repairs/commit', 'uploads', ...intakeActions]);
const sessionPath = /^\/api\/workbench\/sessions\/([a-f0-9]{64})\/ai\/(.+)$/;
const actionName = /^[a-z][a-z0-9-]*(?:\/[a-z][a-z0-9-]*)*$/;
const reservedActions = sessionActions;
const roleNames = ['generator', 'screener'] as const;
const text = z.string().min(1).max(2048);
const rolePreferences = z.object({
  kind: text, canonicalBaseUrl: text, requestedModel: text, versionLabel: text.optional(),
}).strict();
const caps = z.object({
  requests: z.number().int().min(1).max(A7_LIMITS.launch.requests),
  bodyBytes: z.number().int().min(1).max(A7_LIMITS.launch.bodyBytes),
  estimatedTokens: z.number().int().min(1).max(A7_LIMITS.launch.estimatedTokens),
}).strict();
const settingsCommand = z.discriminatedUnion('action', [
  z.object({ action: z.literal('read') }).strict(),
  z.object({ action: z.literal('save') }).strict(),
  z.object({
    action: z.literal('apply'), enabled: z.boolean(),
    preferences: z.object({ generator: rolePreferences, screener: rolePreferences.optional(), caps }).strict(),
  }).strict(),
]);
const keyBinding = z.object({
  role: z.enum(roleNames), kind: text, canonicalBaseUrl: text, generation: z.number().int().nonnegative().safe(),
}).strict();
const keyCommand = z.discriminatedUnion('action', [
  z.object({ action: z.literal('set'), binding: keyBinding, key: z.string().min(12).max(4096) }).strict(),
  z.object({ action: z.literal('clear'), binding: keyBinding }).strict(),
]);
const determination = z.enum(['no restriction', 'restricted', 'not yet determined']);
const requiredConsentText = z.string().trim().min(1).max(2048);
const consentCommand = z.discriminatedUnion('action', [
  z.object({ action: z.literal('revoke') }).strict(),
  z.object({
    action: z.literal('grant'), authorizer: requiredConsentText, basis: requiredConsentText,
    features: z.array(z.object({
      feature: z.enum(['mapping', 'discovery', 'verification', 'qa', 'link_ranking', 'contradiction_screening',
        'external_sensitivity_triage']),
      roles: z.array(z.enum(roleNames)).min(1).max(2),
      dataClasses: z.array(z.enum(['D1', 'D2', 'D3'])).min(1).max(3),
      optIns: z.array(z.enum(['mappingEnums', 'fieldDescriptions', 'commercialFields', 'acceptedQuotes', 'sourcePassages'])).max(5),
    // One entry per feature scope above, so a grant can cover every scope the UI offers.
    }).strict()).min(1).max(7),
    recipients: z.array(z.object({
      binding: keyBinding,
      restrictions: z.object({ processing: determination, provider: determination, onwardTransfer: determination }).strict(),
      terms: z.object({ operator: requiredConsentText, retention: requiredConsentText, training: requiredConsentText }).strict().optional(),
      nonForwardingConfirmed: z.boolean().optional(),
    }).strict()).min(1).max(2),
  }).strict(),
]);
const emptyCommand = z.object({}).strict();
const repairPreview = z.object({
  mode: z.enum(['repair_notes', 'restore_visibility']),
  attributions: z.array(z.object({ type: z.literal('evidence'), id: z.string().min(1).max(64) }).strict()).min(1).max(2000),
  revision: z.number().int().nonnegative().safe(),
}).strict();
const repairApproval = z.object({ handle: z.string().uuid() }).strict();
const runApproval = z.strictObject({ handle: z.string().uuid(), digest: z.string().regex(/^[a-f0-9]{64}$/) });
const runCommand = z.strictObject({ runId: z.string().uuid() });
const cancelRunCommand = z.union([runCommand, z.strictObject({ startHandle: z.string().uuid() })]);
const selectionCommand = z.strictObject({ runId: z.string().uuid(), edits: z.unknown() });
const sha256Text = (value: string) => createHash('sha256').update(Buffer.from(value, 'utf16le')).digest('hex');
const MAX_REVIEW_PASSAGES_PER_SOURCE = 64;
const MAX_REVIEW_PASSAGES_TOTAL = 256;
const MAX_DISPLAY_QUOTE_CHARS = 8_192;
const MAX_REVIEW_QUOTE_CHARS = 1024 * 1024;
// Calibrated triage never changes the citable passages (exactly the source-order selection within the
// caps above). It attaches read-only conflict evidence instead, within its own static bound: at most
// this many contradicting passages that source order left out, and at most this many screened excerpts
// (each the whole screened text, clipped to the display limit), each list within its own quote budget.
const MAX_TRIAGE_CONFLICT_ITEMS = 24;
const MAX_TRIAGE_CONFLICT_QUOTE_CHARS = MAX_TRIAGE_CONFLICT_ITEMS * 2 * MAX_DISPLAY_QUOTE_CHARS;
const MAX_EXISTING_ROLES = 100;
const MAX_EXISTING_ROLE_CHARS = 200;

function extractDocumentRoles(document: EngagementDocument): string[] {
  const roles = new Set<string>();
  const add = (value: string | undefined) => {
    const trimmed = value?.trim();
    if (trimmed && trimmed.length <= MAX_EXISTING_ROLE_CHARS) roles.add(trimmed);
  };
  add(document.context.responsibleStaffRole);
  for (const response of document.discovery.responses) {
    add(response.respondentRole);
    add(response.recordedByRole);
  }
  for (const followUp of document.discovery.followUps) add(followUp.ownerRole);
  for (const inclusion of document.scope.inclusions) {
    if (inclusion.disposition.kind === 'unresolved') add(inclusion.disposition.ownerRole);
  }
  for (const assumption of document.scope.assumptions) add(assumption.ownerRole);
  for (const unknown of document.scope.unknowns) add(unknown.ownerRole);
  for (const deliverable of document.delivery.deliverables) add(deliverable.responsibleRole);
  add(document.delivery.supportRole);
  add(document.delivery.handoffRole);
  for (const decision of document.decisions) add(decision.responsibleRole);
  for (const acceptance of document.history.acceptances) add(acceptance.actorRole);
  return [...roles].sort((left, right) => left.localeCompare(right)).slice(0, MAX_EXISTING_ROLES);
}

const findingIdentity = z.strictObject({
  snapshotDigest: z.string().regex(/^[a-f0-9]{64}$/),
  stage: z.enum(['draft_preservable', 'business_review_ready', 'scope_acceptance_recorded', 'technical_handoff_ready', 'platform_preparation']),
  findingCode: z.string().min(1).max(128),
  message: z.string().max(MAX_STRING_CHARS).optional(),
  nextAction: z.string().max(MAX_STRING_CHARS).optional(),
  messageSha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  nextActionSha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  recordRefs: z.array(z.strictObject({ type: z.string().min(1).max(64), id: z.string().min(1).max(128) })).max(10_000),
  occurrenceIndex: z.number().int().nonnegative().max(10_000),
}).refine(value =>
  (value.message !== undefined || value.messageSha256 !== undefined)
  && (value.nextAction !== undefined || value.nextActionSha256 !== undefined),
{ message: 'Finding message/nextAction text or SHA-256 digest is required' });
const verificationCommand = z.strictObject({
  findingIds: z.array(z.string().regex(/^f[0-9]{2,5}$/)).min(1).max(24).optional(),
  findingIdentities: z.array(findingIdentity).min(1).max(24).optional(),
  optIns: z.array(z.enum(['commercialFields', 'acceptedQuotes'])).max(2),
  confirmationHandle: z.string().uuid().optional(),
}).refine(value => Boolean(value.findingIds) !== Boolean(value.findingIdentities), {
  message: 'Exactly one of findingIds or findingIdentities is required',
});
const questionCommand = z.strictObject({
  question: z.string().min(1).max(MAX_QUESTION_CHARS),
  passageIds: z.array(z.string().regex(QUESTION_PASSAGE_ID)).max(MAX_QUESTION_PASSAGES),
  optIns: z.array(z.enum(['commercialFields', 'acceptedQuotes', 'sourcePassages'])).max(3),
  confirmationHandle: z.string().uuid().optional(),
});
const questionPassagesCommand = z.union([emptyCommand, z.strictObject({
  occurrenceId: z.string().uuid(), offset: z.number().int().nonnegative().max(50_000),
})]);
const answerAction = z.strictObject({ answerId: z.string().uuid() });
const questionFollowUpCommand = answerAction.extend({ text: z.string().trim().min(1).max(2000) });
const linkRankPreviewCommand = z.strictObject({
  relation: z.enum(LINK_RELATIONS),
  sourceId: z.string().regex(/^[a-z]+_[a-f0-9]{8,32}$/),
  confirmationHandle: z.string().uuid().optional(),
});
const linkRankCommitCommand = z.strictObject({
  reviewId: z.string().uuid(),
  handle: z.string().regex(/^cand_\d{2}$/),
  reviewerRole: z.string().trim().min(1).max(200).optional(),
});
const LINK_RANK_PHASE3_CAPS: SpendCaps = Object.freeze({
  requests: 20,
  bodyBytes: 512 * 1024,
  estimatedTokens: 64_000,
});
const probeApproval = z.object({
  handle: z.string().uuid(), sha256: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
const contradictionPairsCommand = z.strictObject({
  offset: z.number().int().nonnegative().max(MAX_CONTRADICTION_OFFSET).optional(),
  limit: z.number().int().min(1).max(MAX_CONTRADICTION_PAIRS_PER_RUN).optional(),
  metadataOnly: z.boolean().optional(),
});
const contradictionPreviewCommand = z.strictObject({
  pairIds: z.array(z.string().regex(/^cp-\d+-\d+-\d+-[a-f0-9]{12}$/)).min(1).max(MAX_CONTRADICTION_PAIRS_PER_RUN).optional(),
  offset: z.number().int().nonnegative().max(MAX_CONTRADICTION_OFFSET).optional(),
  limit: z.number().int().min(1).max(MAX_CONTRADICTION_PAIRS_PER_RUN).optional(),
  confirmationHandle: z.string().uuid().optional(),
});
const contradictionSelectionCommand = z.strictObject({
  reviewId: z.string().uuid(),
  reviewerRole: z.string().trim().min(1).max(200),
  items: z.array(z.strictObject({
    proposalId: z.string().regex(/^cp_prop_[0-9]{2}$/),
    explanation: z.string().trim().min(1).max(MAX_CONTRADICTION_EXPLANATION_CHARS).optional(),
  })).min(1).max(MAX_CONTRADICTION_PAIRS_PER_RUN),
});
const externalSensitivityCommand = z.strictObject({
  baselineId: z.string().min(1).max(64),
  confirmationHandle: z.string().uuid().optional(),
});

const refused = { status: 403, body: { ok: false, error: 'ai_request_refused' } } as const;
const invalid = { status: 422, body: { ok: false, error: 'invalid_ai_command' } } as const;
const acknowledged = { status: 200, body: { ok: true } } as const;

type SettlementGroup = {
  active: boolean;
  attempts: SettledAttempt[];
  reported: Set<number>;
};
function newSettlementGroup(): SettlementGroup {
  return { active: true, attempts: [], reported: new Set() };
}

function preference(destination: Destination): RolePreference {
  const { kind, requestedModel, canonicalBaseUrl, versionLabel } = destination;
  return { kind, requestedModel, canonicalBaseUrl, ...(versionLabel === null ? {} : { versionLabel }) };
}

function editDraft(
  before: EngagementDocument, revision: number, command: unknown, authoring: AuthoringDeps,
): ReturnType<typeof applyEdit> {
  const parsed = EngagementEditSchema.safeParse(command);
  if (!parsed.success || revision !== before.revision.number) return applyEdit(before, revision, command, authoring, { mode: 'normal' });
  const edit = parsed.data;
  if (edit.op === 'disposition_condition' || edit.op === 'revoke_acceptance') {
    return applyEdit(before, revision, edit, authoring, { mode: 'normal' });
  }
  const reject = (): EditResult => ({
    ok: false, code: 'rejected', message: 'invalid_ai_delta', currentRevision: before.revision.number,
  });
  if ((edit.op === 'delete_record' || edit.op === 'update_record' || edit.op === 'retire_record') && edit.type === 'evidence') {
    const row = before.evidence.find(value => value.id === edit.id);
    const kind = row && aiEvidenceKind(row);
    if (kind) {
      if (kind !== 'attribution' || edit.op !== 'retire_record' || !edit.reason.trim() || row.status !== 'active') return reject();
      const proposed = structuredClone(before);
      const selected = proposed.evidence.find(value => value.id === edit.id);
      if (!selected) return reject();
      selected.status = 'retired';
      selected.retiredReason = edit.reason;
      return commitAiCandidate(before, proposed, 'ordinary', null, null, authoring);
    }
  }
  // The pinned editor validates the detached ordinary edit. The Workbench
  // candidate starts at the original revision and adds any affected AI notes
  // or classification markers before a single transition is installed.
  const staged = applyEdit(before, revision, edit, authoring, { mode: 'normal' });
  if (!staged.ok) return staged;
  const proposed = { ...staged.document, revision: before.revision };
  return commitAiCandidate(before, proposed, 'ordinary', null, null, { ...authoring, now: () => staged.document.revision.updatedAt });
}

export function createWorkbenchAiHost(launch: LaunchContext): WorkbenchAiHost {
  return buildWorkbenchAiHost(launch, createDispatchState, undefined);
}

export function createWorkbenchAiHostForTest(launch: TestLaunchContext, hooks?: TestTransportHooks): WorkbenchAiHost {
  const createDispatch = hooks ? (deps: Parameters<typeof createDispatchState>[0]) => createDispatchStateForTest(deps, hooks) : createDispatchState;
  return buildWorkbenchAiHost(launch, createDispatch, launch.calibrationRegistry);
}

function buildWorkbenchAiHost(
  launch: LaunchContext,
  createDispatch: typeof createDispatchState,
  calibrationRegistryOverride?: CalibrationRegistry,
): WorkbenchAiHost {
  const aiAvailable = launch.diagnosticsSafe && launch.environment.BLUEPRINT_AI?.trim().toLowerCase() !== 'off';
  const discoveryTriageTrialEnabled = aiAvailable && isDiscoveryTriageTrialEnabled(launch.environment);
  const contradictionScreenEnabled = aiAvailable && isContradictionScreenEnabled(launch.environment);
  const contradictionCalibration = launch.contradictionCalibration ?? createShippedContradictionCalibrationRegistry();
  const lexicalLinkRankerEnabled = launch.diagnosticsSafe && isLexicalLinkRankerEnabled(launch.environment);
  const aiLinkRankerEnabled = aiAvailable && isAiLinkRankerEnabled(launch.environment);
  const linkRankEvalRegistry = launch.linkRankerEvalRegistry ?? createShippedLinkRankerEvalRegistry();
  const localReleaseTriageEnabled = aiAvailable && isLocalReleaseTriageEnabled(launch.environment);
  const now = () => launch.store.nowMillis();
  const owner = randomUUID();
  const launchScope: LogScope = { kind: 'launch', app: 'workbench', launchId: owner };
  const probeScope: ProbeScope = { app: 'workbench', launchId: owner };
  const authority = createAuthorityStore();
  const ledger = createLedger(A7_LIMITS.launch);
  const linkRankLedger = createLedger(launch.linkRankCaps ?? LINK_RANK_PHASE3_CAPS);
  const receipts = createReceiptStore(now, ledger, authority, launch.providerBudget, { link_ranking: linkRankLedger });
  const calibrationRegistry = aiAvailable
    ? (calibrationRegistryOverride ?? createShippedCalibrationRegistry())
    : createDefaultCalibrationRegistry();
  const registry = createSecretRegistry(old => {
    receipts.invalidateRole(old);
    authority.invalidateRole(old);
    if (old.role === 'screener') authority.invalidateDiscovery();
  });
  if (launch.diagnosticsSafe) registry.registerLocal('launch', launch.launchToken, 'workbench');
  const preferences = createPreferences(launch.preferencesDirectory, launch.environment, registry);
  const activity = createActivityLog(registry);
  const guarded = new WeakMap<AuthenticatedRequest, GuardedRoute>();
  const settlements = new AsyncLocalStorage<SettlementGroup>();
  const mappingPreviewCommand = z.strictObject({
    mappingId: z.string().min(1).max(64),
    expectedCatalogGeneration: z.number().int().nonnegative().safe().optional(),
    expectedBindingsGeneration: z.number().int().nonnegative().safe().optional(),
    options: z.array(z.strictObject({
      side: z.enum(['source', 'target']),
      path: z.string().min(1).max(DESIGN_LIMITS.catalog.maxPathChars),
      option: z.enum(['enum', 'description']),
    })).max(2 * DESIGN_LIMITS.suggestions.maxKeys),
  });
  const mappingConfirmCommand = z.strictObject({ id: z.string().regex(/^[a-f0-9]{64}$/) });
  const mappingDispatchCommand = z.strictObject({
    handle: z.string().uuid(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
  });
  const mappingSelectionCommand = z.strictObject({
    attemptId: z.string().regex(/^[a-f0-9]{64}$/),
    suggestionIds: z.array(z.string().regex(/^g(0[1-9]|1[0-9]|20)$/)).min(1).max(DESIGN_LIMITS.suggestions.maxSuggestions),
    reviewerRole: z.string().trim().min(1).max(200),
  });
  const mappingAcceptCommand = z.strictObject({ selectionHandle: z.string().uuid() });
  const actions = new Map<string, SessionAction>([
    ['question/passages', async (_request, session, command) => listQuestionPassages(session, questionPassagesCommand.parse(command))],
    ['question/preview', async (_request, _session, command, gate) => {
      const input = questionCommand.parse(command);
      return gate.transition(session => prepareQuestion(session, input, gate));
    }],
    ['question/dispatch', async (_request, session, command, gate) => {
      const { handle, digest } = runApproval.parse(command);
      return dispatchQuestion(session, handle, digest, gate);
    }],
    ['question/keep', async (_request, _session, command, gate) => gate.transition(session => {
      const { answerId } = answerAction.parse(command);
      keepAnswer(session, readQuestionAnswer(session, answerId));
      return { ok: true };
    })],
    ['question/dismiss', async (_request, _session, command, gate) => gate.transition(session => {
      const { answerId } = answerAction.parse(command);
      dismissAnswer(session, answerId);
      clearQuestionSelection(session, answerId);
      return { ok: true };
    })],
    ['question/follow-up/preview', async (_request, _session, command, gate) => gate.transition(session => {
      const { answerId, text } = questionFollowUpCommand.parse(command);
      return prepareQuestionFollowUp(session, answerId, text, questionSelectionContext(session));
    })],
    ['verification/findings', async (_request, session, command) => {
      emptyCommand.parse(command);
      if (!repairAccess || !guardIdentifiers(session.document)) throw new Error('ai_request_refused');
      const inputs = repairAccess.readinessInputs(session);
      const findings = freezeFindings(session.document, inputs);
      const projection = projectRecords(session.document, { feature: 'verification', dataClasses: ['D1'], optIns: [], findings });
      const disclosedByHandle = new Map(projection.wire.findings.map(item => [item.handle, item]));
      const sessionSnapshotDigest = digestCanonical({ sessionId: session.id, document: session.document });
      const technicalEvidenceDigest = digestCanonical({
        technicalChecks: inputs.technicalChecks,
        contractValidation: inputs.contractValidation ?? null,
      });
      let verificationConsented = false;
      let verificationGrant: { roles: string[]; dataClasses: string[]; optIns: string[] } | null = null;
      try {
        const { grant } = verificationAuthority(session);
        verificationConsented = true;
        verificationGrant = {
          roles: [...grant.roles],
          dataClasses: [...grant.dataClasses],
          optIns: [...grant.optIns],
        };
      } catch { /* no valid verification consent */ }
      return {
        ok: true,
        snapshotDigest: findings.digest,
        sessionSnapshotDigest,
        technicalEvidenceDigest,
        documentRevision: session.document.revision.number,
        verificationConsented,
        ...(verificationGrant ? { verificationGrant } : {}),
        findings: findings.findings.map(frozen => ({
          handle: frozen.handle,
          stage: frozen.stage,
          explanation: disclosedByHandle.get(frozen.handle)?.explanation ?? 'Review this readiness finding in the Workbench.',
          snapshotDigest: findings.digest,
          findingCode: frozen.code,
          message: frozen.message,
          nextAction: frozen.nextAction,
          messageSha256: sha256Text(frozen.message),
          nextActionSha256: sha256Text(frozen.nextAction),
          recordRefs: frozen.refs,
          occurrenceIndex: frozen.occurrence,
        })),
      };
    }],
    ['verification/preview', async (_request, _session, command, gate) => {
      const input = verificationCommand.parse(command);
      return gate.transition(session => prepareVerification(session, input, gate));
    }],
    ['verification/dispatch', async (_request, session, command, gate) => {
      const { handle, digest } = runApproval.parse(command);
      return dispatchVerification(session, handle, digest, gate);
    }],
    ['verification/selection/preview', async (_request, _session, command, gate) => gate.transition(session => {
      const review = sessionStates.get(session)?.verificationReview;
      if (!review) throw new Error('ai_request_refused');
      return previewVerificationSelection(session, command, review, verificationSelectionContext(session));
    })],
    ['verification/selection/commit', async (_request, _session, command, gate) => {
      const { handle } = repairApproval.parse(command);
      return gate.transition(session => {
        if (!repairAccess) throw new Error('ai_request_refused');
        const before = session.document;
        const result = commitVerificationSelection(session, handle, verificationSelectionContext(session));
        if (!result.ok) throw new Error('ai_request_refused');
        const body = { ok: true, revision: result.document.revision.number };
        if (!scan(body, 'browser_response') || !repairAccess.install(session, before, result.document, gate.signal)) {
          throw new Error('ai_request_refused');
        }
        resetVerification(session, sessionStates.get(session));
        return body;
      });
    }],
    ['mapping/preview', async (_request, _session, command, gate) => {
      const { mappingId, expectedCatalogGeneration, expectedBindingsGeneration, options } = mappingPreviewCommand.parse(command);
      return gate.transition(live => {
        if ((expectedCatalogGeneration !== undefined && expectedCatalogGeneration !== live.catalogGeneration)
          || (expectedBindingsGeneration !== undefined && expectedBindingsGeneration !== live.bindingsGeneration)) {
          throw new Error('ai_request_refused');
        }
        return prepareLiveMapping(live, mappingId, options, mappingContext(live, gate));
      });
    }],
    ['mapping/confirm', async (_request, _session, command, gate) => {
      const { id } = mappingConfirmCommand.parse(command);
      return gate.transition(live => confirmLiveMapping(live, id));
    }],
    ['mapping/dispatch', async (_request, session, command, gate) => {
      const { handle, sha256 } = mappingDispatchCommand.parse(command);
      return dispatchLiveMapping(session, handle, sha256, mappingContext(session, gate));
    }],
    ['mapping/selection/preview', async (_request, _session, command, gate) => {
      const { attemptId, suggestionIds, reviewerRole } = mappingSelectionCommand.parse(command);
      return gate.transition(live => {
        if (!mappingWriter) throw new Error('ai_request_refused');
        const { projection, provenance, items } = readLiveMappingSelection(live, attemptId, suggestionIds);
        const baseline = latestBaseline(live.document);
        const changes = items.map(({ sourceField, targetField, transformationType, transformationConfig }) =>
          ({ sourceField, targetField, transformationType, ...(transformationConfig ? { transformationConfig } : {}) }));
        const preview = { ok: true, reviewerRole, changes, baselineWillStale: !!baseline && baseline.digest === coveredDigest(live.document) };
        if (!scan(preview, 'browser_response')) throw new Error('ai_request_refused');
        return { ...preview, selectionHandle: mappingWriter.stageMappingSelection(live, projection, provenance, reviewerRole) };
      });
    }],
    ['mapping/accept', async (_request, _session, command, gate) => {
      const { selectionHandle } = mappingAcceptCommand.parse(command);
      return gate.transition(live => {
        if (!mappingWriter || !repairAccess) throw new Error('ai_request_refused');
        const before = live.document;
        const result = mappingWriter.acceptLiveMapping(live, selectionHandle);
        if (!result.ok) throw new Error('ai_request_refused');
        const response = { ok: true, revision: result.document.revision.number };
        if (!scan(response, 'browser_response') || !repairAccess.install(live, before, result.document, gate.signal)) {
          throw new Error('ai_request_refused');
        }
        return response;
      });
    }],
    ['run/start', async (_request, _session, command, gate) => {
      const { handle, digest } = runApproval.parse(command);
      return gate.transition(session => launchDiscovery(session, handle, digest));
    }],
    ['run/review', async (_request, session, command) => {
      const { runId } = runCommand.parse(command);
      return viewDiscovery(session, runId);
    }],
    ['run/cancel', async (_request, _session, command, gate) => {
      const target = cancelRunCommand.parse(command);
      return gate.transition(session => {
        const owned = sessionStates.get(session);
        if (!owned) throw new Error('ai_request_refused');
        const active = owned.discovery;
        if ('startHandle' in target) {
          // Reconcile a lost start response in the same queue as run/start.
          if (active?.startHandle === target.startHandle) dropDiscovery(session, owned, true);
          else discardApprovedRun(session, target.startHandle);
        } else if (owned.cancelledDiscoveryId !== target.runId) {
          if (active?.run.runId !== target.runId) throw new Error('ai_request_refused');
          dropDiscovery(session, owned, true);
        }
        return { ok: true, status: 'cancelled' };
      });
    }],
    ['selection/preview', async (_request, _session, command, gate) => {
      const { runId, edits } = selectionCommand.parse(command);
      return gate.transition(session => {
        if (sessionStates.get(session)?.discovery?.run.runId !== runId) throw new Error('ai_request_refused');
        return previewSelection(session, edits as EditedSelection);
      });
    }],
    ['selection/commit', async (_request, _session, command, gate) => {
      const { handle } = repairApproval.parse(command);
      return gate.transition(session => {
        if (hasQuestionSelection(session, handle)) {
          if (!repairAccess) throw new Error('ai_request_refused');
          const before = session.document;
          const result = commitQuestionSelection(session, handle, questionSelectionContext(session));
          if (!result.ok) throw new Error('ai_request_refused');
          const body = { ok: true, revision: result.document.revision.number };
          if (!scan(body, 'browser_response') || !repairAccess.install(session, before, result.document, gate.signal)) {
            throw new Error('ai_request_refused');
          }
          resetQuestions(session, sessionStates.get(session));
          return body;
        }
        const active = sessionStates.get(session)?.discovery;
        if (!active?.current() || !repairAccess) throw new Error('ai_request_refused');
        const before = session.document;
        const result = commitSelection(session, handle);
        if (!result.ok || !active.current()) throw new Error('ai_request_refused');
        const body = { ok: true, revision: result.document.revision.number };
        if (!scan(body, 'browser_response') || !repairAccess.install(session, before, result.document, gate.signal)) {
          throw new Error('ai_request_refused');
        }
        clearDiscoverySelection(session);
        return body;
      });
    }],
    ...(aiLinkRankerEnabled ? [
      ['link-rank/preview', async (_request, _session, command, gate) => {
        const input = linkRankPreviewCommand.parse(command);
        return gate.transition(session => prepareLinkRanking(session, input, gate));
      }] as [string, SessionAction],
      ['link-rank/dispatch', async (_request, session, command, gate) => {
        const { handle, digest } = runApproval.parse(command);
        return dispatchLinkRanking(session, handle, digest, gate);
      }] as [string, SessionAction],
      ['link-rank/commit', async (_request, _session, command, gate) => {
        const input = linkRankCommitCommand.parse(command);
        return gate.transition(session => commitLinkRanking(session, input, gate));
      }] as [string, SessionAction],
    ] : []),
    ...(localReleaseTriageEnabled ? [
      ['external-sensitivity/preview', async (_request, _session, command, gate) => {
        if (!localReleaseTriageEnabled) throw new Error('ai_request_refused');
        const input = externalSensitivityCommand.parse(command);
        return gate.transition(session => prepareExternalSensitivity(session, input, gate));
      }] as [string, SessionAction],
      ['external-sensitivity/dispatch', async (_request, session, command, gate) => {
        if (!localReleaseTriageEnabled) throw new Error('ai_request_refused');
        const { handle, digest } = runApproval.parse(command);
        return dispatchExternalSensitivity(session, handle, digest, gate);
      }] as [string, SessionAction],
    ] : []),
  ]);
  if (contradictionScreenEnabled) {
    actions.set('contradictions/pairs', async (_request, session, command) => {
      const input = contradictionPairsCommand.parse(command);
      return listContradictionPairs(session, input);
    });
    actions.set('contradictions/preview', async (_request, _session, command, gate) => {
      const input = contradictionPreviewCommand.parse(command);
      return gate.transition(session => prepareContradictionScreen(session, input));
    });
    actions.set('contradictions/dispatch', async (_request, session, command, gate) => {
      const { handle, digest } = runApproval.parse(command);
      return dispatchContradictionScreen(session, handle, digest, gate);
    });
    actions.set('contradictions/selection/preview', async (_request, _session, command, gate) => {
      const input = contradictionSelectionCommand.parse(command);
      return gate.transition(session => previewContradictionSelection(session, input));
    });
    actions.set('contradictions/selection/commit', async (_request, _session, command, gate) => {
      const { handle } = repairApproval.parse(command);
      return gate.transition(session => commitContradictionSelection(session, handle, gate.signal));
    });
  }
  const sessionStates = new WeakMap<Session, SessionAiState>();
  const registeredSessions = new WeakSet<Session>();
  const pendingDiscovery = new Set<() => void>();
  const shutdown = new AbortController();
  const uploadParser = new ParserWorkerHost();
  let enqueue: SessionQueue | undefined;
  let generation: ((id: string) => number) | undefined;
  let repairAccess: RepairAccess | undefined;
  let mappingWriter: MappingWriter | undefined;

  let enabled = false;
  let disposed = false;
  let activeCaps = A7_LIMITS.launch;
  const bindings: Partial<Record<RoleBinding['role'], RoleBinding>> = {};
  const generations = { generator: 0, screener: 0 };
  const screenAdapters = new WeakMap<ApprovedRun, ScreenAdapter>();

  function contractFor(binding: RoleBinding | undefined) {
    return binding?.role === 'screener' ? decisionContract(binding.destination.kind as DecisionKind) : null;
  }

  function hasRequiredAuth(binding: RoleBinding): boolean {
    return binding.destination.destinationClass === 'local' || registry.authKey(binding) !== null;
  }

  function screenReady(binding: RoleBinding | undefined): binding is RoleBinding {
    return !!binding && contractFor(binding) !== null && hasRequiredAuth(binding);
  }

  function current(role: RoleBinding, scope: ProbeScope): boolean {
    const live = bindings[role.role];
    return enabled && !disposed && scope.app === 'workbench' && scope.launchId === owner
      && live !== undefined && sameRoleBinding(role, live);
  }

  const dispatchDeps = {
    receipts, authority, registry, activity, now,
    beforePhysicalSend(attemptId: number) {
      launch.beforePhysicalSend?.(attemptId, owner, activeCaps);
    },
    observeSettlement(attempt: SettledAttempt) {
      const group = settlements.getStore();
      if (group?.active) group.attempts.push(attempt);
      launch.observeSettlement?.(attempt);
    },
  };
  const state = createDispatch({
    ...dispatchDeps,
    live: {
      current: binding => binding.kind === 'probe' && current(binding.role, binding.scope),
      rebuild: binding => binding.kind === 'probe' ? getProbeRequest(binding)?.bytes ?? null : null,
      turn: binding => binding.kind === 'probe' ? getProbeRequest(binding)?.turn ?? null : null,
      deadline: () => Number.MAX_SAFE_INTEGER,
      disabled: () => !enabled || disposed,
    },
    logContext: () => ({ scope: launchScope, engagementHandle: null }),
  });
  const probes = createProbeController(state, receipts, { current, currentAck: authority.currentAck });

  const unsubscribe = authority.subscribe(scope => {
    const session = launch.store.getLive(scope.sessionId);
    if (!session) return;
    const owned = sessionStates.get(session);
    if (!owned?.grant) return;
    const invalidated = owned.grant;
    delete owned.grant;
    owned.previews.clear();
    resetVerification(session, owned);
    resetQuestions(session, owned);
    resetContradictions(owned);
    resetLinkRanking(owned);
    resetExternalSensitivity(owned);
    dropDiscovery(session, owned);
    delete session.intakeManifest;
    invalidated.controller.abort();
  });

  function report(group: SettlementGroup, capability: Capability, validation: ValidatedCapability['validation']): void {
    if (!group.active || settlements.getStore() !== group) throw new Error('ai_validation_refused');
    const ids = group.attempts.filter(attempt => attempt.capability === capability && !group.reported.has(attempt.attemptId))
      .map(attempt => attempt.attemptId).sort((a, b) => a - b);
    if (!ids.length) throw new Error('ai_validation_refused');
    for (const id of ids) group.reported.add(id);
    try {
      launch.observeValidation?.(Object.freeze({ capability, attemptIds: Object.freeze(ids), validation }));
    } catch { /* Observe completed work without changing its outcome. */ }
  }

  function setRole(role: RoleBinding['role'], destination: Destination | undefined, revoke = false): void {
    const old = bindings[role];
    if (old && destination && !revoke && sameRoleBinding(old, { ...old, destination })) return;
    if (old) {
      registry.revokeRole(old);
      generations[role] = old.generation + 1;
    }
    if (role === 'screener' && !old && destination) authority.invalidateDiscovery();
    if (destination) bindings[role] = Object.freeze({ role, destination, generation: generations[role] });
    else delete bindings[role];
  }

  function installPreferences(input: Preferences, nextEnabled: boolean): void {
    const generator = canonicalDestination({ ...input.generator, role: 'generator' });
    const screener = input.screener && canonicalDestination({ ...input.screener, role: 'screener' });
    const disabling = enabled && !nextEnabled;
    const capsChanged = activeCaps.requests !== input.caps.requests || activeCaps.bodyBytes !== input.caps.bodyBytes
      || activeCaps.estimatedTokens !== input.caps.estimatedTokens;
    if (disabling || capsChanged) for (const cancel of pendingDiscovery) cancel();
    setSpendCaps(ledger, input.caps);
    if (capsChanged) activeCaps = input.caps;
    setRole('generator', generator, disabling);
    setRole('screener', screener, disabling);
    enabled = nextEnabled;
  }

  const initial = aiAvailable ? preferences.loadPreferences('workbench').then(saved => {
    if (saved && !disposed) installPreferences(saved, false);
  }) : Promise.resolve();

  function scan(content: unknown, sink: 'settings' | 'browser_response'): boolean {
    return scanSink({
      sink, direction: sink === 'settings' ? 'internal' : 'outbound', app: 'workbench', content,
    }, registry).action === 'allow';
  }

  function settingsView(): unknown {
    const view = (binding: RoleBinding | undefined) => binding ? {
      ...preference(binding.destination),
      destinationClass: binding.destination.destinationClass,
      consentAvailable: binding.role === 'generator' || screenReady(binding),
      generation: binding.generation,
      keyPresent: registry.authKey(binding) !== null,
    } : null;
    return {
      enabled, generator: view(bindings.generator), screener: view(bindings.screener), caps: activeCaps,
      remaining: remainingSpend(ledger),
      ...(localReleaseTriageEnabled ? { localReleaseTriageAvailable: true } : {}),
      ...(launch.deprecatedKeyDiscarded ? { notice: 'AI keys must be entered in the settings panel.' } : {}),
    };
  }

  async function handleSettings(command: unknown): Promise<AiResponse> {
    const parsed = settingsCommand.safeParse(command);
    if (!parsed.success || !scan(command, 'settings')) return invalid;
    const input = parsed.data;
    if (input.action === 'read') return { status: 200, body: { ok: true, settings: settingsView() } };
    if (input.action === 'save') {
      const { generator, screener } = bindings;
      if (!generator) return invalid;
      await preferences.savePreferences('workbench', {
        generator: preference(generator.destination),
        ...(screener ? { screener: preference(screener.destination) } : {}),
        caps: activeCaps,
      });
    } else {
      const checked = {
        generator: preference(canonicalDestination({ ...input.preferences.generator, role: 'generator' })),
        ...(input.preferences.screener
          ? { screener: preference(canonicalDestination({ ...input.preferences.screener, role: 'screener' })) }
          : {}),
        caps: input.preferences.caps,
      };
      if (!scan(checked, 'settings')) return invalid;
      installPreferences(checked, input.enabled);
    }
    return acknowledged;
  }

  function handleKey(command: unknown): AiResponse {
    const parsed = keyCommand.safeParse(command);
    if (!parsed.success) return invalid;
    const { binding } = parsed.data;
    const active = displayedBinding(binding);
    if (!active) {
      return { status: 409, body: { ok: false, error: 'stale_ai_binding' } };
    }
    if (parsed.data.action === 'clear') {
      setRole(active.role, active.destination, true);
    } else {
      const next = submitKey({ binding: active, key: parsed.data.key }, active, registry);
      if (!next) return invalid;
      bindings[active.role] = next;
      generations[active.role] = next.generation;
    }
    return acknowledged;
  }

  function displayedBinding(binding: z.infer<typeof keyBinding>): RoleBinding | undefined {
    const active = bindings[binding.role];
    return active?.generation === binding.generation && active.destination.kind === binding.kind
      && active.destination.canonicalBaseUrl === binding.canonicalBaseUrl ? active : undefined;
  }

  async function approveProbe(command: unknown): Promise<AiResponse> {
    const parsed = probeApproval.safeParse(command);
    if (!parsed.success) return invalid;
    const group = newSettlementGroup();
    return settlements.run(group, async () => {
      try {
        const result = await probes.runApprovedProbe(parsed.data.handle, parsed.data.sha256, probeScope);
        if (result.status === 'ok') {
          report(group, result.probeKind, result.probeKind === 'decision_choice' ? 'valid_decision' : 'valid_probe');
        } else if (group.attempts.length) {
          report(group, result.probeKind, 'invalid');
        }
        if (result.status === 'refused') return refused;
        const alternate = result.status === 'unsupported_schema'
          ? probes.prepareAlternateSchemaProbe(result.role, result, probeScope) : null;
        return {
          status: 200, body: { ok: true, probeKind: result.probeKind, status: result.status, ...(alternate ? { alternate } : {}) },
        };
      } finally { group.active = false; }
    });
  }

  async function dispatch(action: string, command: unknown): Promise<AiResponse> {
    if (action === 'settings') return handleSettings(command);
    if (action === 'key') return handleKey(command);
    if (action === 'probes/dispatch') return approveProbe(command);
    if (!emptyCommand.safeParse(command).success) return invalid;
    if (action === 'activity/download') {
      return { status: 200, body: { ok: true, data: downloadActivity(activity, launchScope).toString('base64') } };
    }
    const generator = bindings.generator;
    if (!generator || !current(generator, probeScope)) return refused;
    const screener = bindings.screener;
    return { status: 200, body: { ok: true, previews: [
      ...probes.prepareProbes(generator, probeScope),
      ...(screenReady(screener) ? probes.prepareProbes(screener, probeScope) : []),
    ] } };
  }

  function matchRoute(path: string): Route | undefined {
    if (!aiAvailable || disposed) return undefined;
    if (path.startsWith(prefix)) {
      const action = path.slice(prefix.length);
      return launchActions.has(action) ? { action } : undefined;
    }
    const match = sessionPath.exec(path);
    if (!enqueue || !match || match[0] !== path || !(sessionActions.has(match[2]) || actions.has(match[2]))) return undefined;
    return { action: match[2], sessionId: match[1] };
  }

  function sessionScope(session: Session): WorkbenchBinding {
    return {
      app: 'workbench', sessionId: session.id, engagementId: session.document.engagementId,
      epoch: session.mutationEpoch, replacementGeneration: generation?.(session.id) ?? 0,
      revision: session.document.revision.number,
    };
  }

  function mappingAuthority(session: Session) {
    const owned = sessionStates.get(session);
    const role = bindings.generator;
    const record = owned?.grant?.record;
    if (!role || !record || !current(role, probeScope)) throw new Error('ai_request_refused');
    const scope = sessionScope(session);
    const consent = authority.requireConsent(record.id, role, scope);
    return { owned, role, scope, consent };
  }

  function mappingContext(session: Session, gate: SessionGate): MappingContext {
    const { owned, role, scope, consent } = mappingAuthority(session);
    return {
      gate, role, consent, now,
      scan: (fields, exceptions) => scanPatterns(fields, exceptions, registry),
      isCurrent: () => current(role, probeScope) && launch.store.getLive(session.id) === session
        && owned.grant?.record.id === consent.id && !owned.grant.controller.signal.aborted
        && generation?.(session.id) === scope.replacementGeneration,
    };
  }

  function intakeContext(session: Session): ManifestContext {
    return {
      current() {
        if (launch.store.getLive(session.id) !== session) return undefined;
        try {
          const { owned, role, scope, consent } = mappingAuthority(session);
          if (owned.grant?.controller.signal.aborted || !guardIdentifiers(session.document)) return undefined;
          const screening = bindings.screener;
          const roles = [role];
          const grant = consent.features.find(item => item.feature === 'discovery');
          if (screenReady(screening) && grant?.roles.includes('screener')) {
            authority.requireConsent(consent.id, screening, scope);
            roles.push(screening);
          }
          const caps = remainingSpend(ledger);
          if (!caps.requests || !caps.bodyBytes || !caps.estimatedTokens) return undefined;
          return { consent, roles, caps, generation: scope.replacementGeneration, separateScreening: screening !== undefined };
        } catch {
          return undefined;
        }
      },
      scan: (fields, exceptions) => scanPatterns(fields, exceptions, registry),
      allowsBrowser: value => scan(value, 'browser_response'),
    };
  }

  function dropDiscovery(session: Session, owned: SessionAiState, cancelled = false): void {
    const runId = cancelled ? owned.discovery?.run.runId : undefined;
    owned.discovery?.stop();
    delete owned.discovery;
    if (runId) owned.cancelledDiscoveryId = runId;
    else delete owned.cancelledDiscoveryId;
    clearDiscoverySelection(session);
  }

  function launchDiscovery(session: Session, handle: string, digest: string) {
    const { owned, role, scope } = mappingAuthority(session);
    const repairs = repairAccess;
    if (!owned?.grant || !repairs || (owned.discovery?.status === 'pending' && owned.discovery.current())) {
      throw new Error('ai_request_refused');
    }
    const approved = takeApprovedRun(session, handle, digest);
    const approvedRole = approved?.roles.find(binding => binding.role === 'generator');
    if (!approved || !approvedRole || !sameRoleBinding(approvedRole, role)
      || !approved.roles.every(binding => current(binding, probeScope) && hasRequiredAuth(binding))
      || !receipts.admitRun(approved.runId, approved.caps)) throw new Error('ai_request_refused');
    const run = approved;
    dropDiscovery(session, owned);

    const original = session.document;
    const capConfiguration = activeCaps;
    const deadline = now() + A7_LIMITS.discovery.wallTimeMs;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, owned.fence.signal, owned.grant.controller.signal, shutdown.signal]);
    const scanner = createDiscoveryScan(run, registry);
    let ordinal = 0;
    let closed = false;
    const matches = new Set<'matched' | 'version_label'>();
    const screeningRole = run.roles.find(binding => binding.role === 'screener');
    let screenerSent = 0;
    const screenerReplies: MatchStatus[] = [];
    let screenerCalibrationSent = 0;
    const screenerCalibrationReplies: ScreenerReplyIdentity[] = [];
    let generatorFallbackScreenCalled = false;
    const closeLedger = () => {
      if (closed) return;
      closed = true;
      pendingDiscovery.delete(cancel);
      receipts.releaseRun(run.runId);
    };
    const cancel = () => {
      if (owned.discovery === active) dropDiscovery(session, owned, true);
    };
    const expiry = setTimeout(cancel, A7_LIMITS.discovery.wallTimeMs);
    expiry.unref();
    const active: ActiveDiscoveryRun = {
      run, startHandle: handle, status: 'pending',
      current: () => !signal.aborted && owned.discovery === active && now() < deadline
        && launch.store.getLive(session.id) === session && session.mutationEpoch === scope.epoch
        && session.document.engagementId === scope.engagementId && (generation?.(session.id) ?? 0) === scope.replacementGeneration
        && owned.grant?.record === run.consent && activeCaps === capConfiguration
        && run.roles.every(binding => current(binding, probeScope) && hasRequiredAuth(binding)),
      stop() {
        active.status = 'cancelled';
        delete active.review;
        clearTimeout(expiry);
        controller.abort();
        closeLedger();
      },
    };
    owned.discovery = active;
    pendingDiscovery.add(cancel);
    signal.addEventListener('abort', closeLedger, { once: true });

    function runReceipt(feature: RunTurnReceipt['feature'], recipient: RoleBinding, bytes: Buffer, maxOutputTokens: number): RunTurnReceipt {
      return {
        kind: 'run', feature, scope, consentId: run.consent.id, runId: run.runId, manifestDigest: run.manifestDigest,
        ordinal: ++ordinal, role: recipient, sha256: createHash('sha256').update(bytes).digest('hex'),
        expiresAt: Math.min(deadline, now() + A7_LIMITS.request.wallTimeMs), maxOutputTokens,
      };
    }

    function dispatchFor(
      binding: RunTurnReceipt,
      bytes: Buffer,
      turn: Turn | null,
      onPhysicalSend?: () => void,
    ) {
      return createDispatch({
        ...dispatchDeps,
        beforePhysicalSend: attemptId => {
          dispatchDeps.beforePhysicalSend?.(attemptId);
          onPhysicalSend?.();
        },
        live: {
          current: candidate => candidate.kind === 'run' && candidate.runId === binding.runId && candidate.feature === binding.feature
            && sameRoleBinding(candidate.role, binding.role) && candidate.manifestDigest === run.manifestDigest
            && candidate.ordinal === binding.ordinal && candidate.sha256 === binding.sha256
            && active.status === 'pending' && active.current(),
          rebuild: () => bytes,
          turn: () => turn,
          deadline: () => Math.min(deadline, session.lastActivity + IDLE_MS),
          disabled: () => !enabled || disposed,
        },
        logContext: () => ({ scope: owned.logScope, engagementHandle: owned.engagementHandle }),
      });
    }

    function attempt(feature: RunTurnReceipt['feature']) {
      return async (turn: Turn, context: AttemptContext): Promise<GatewayReply> => {
        if (!active.current() || active.status !== 'pending' || context.signal.aborted || !hasRequiredAuth(role)) return deniedRunAttempt();
        try {
          const bytes = serializeTurn(role.destination, turn, 'json_schema');
          if (scanSink({ sink: 'provider_request', direction: 'outbound', role, content: bytes }, registry).action !== 'allow') {
            return deniedRunAttempt();
          }
          const binding = runReceipt(feature, role, bytes, turn.maxOutputTokens);
          const dispatchState = dispatchFor(binding, bytes, turn);
          const handle = receipts.mint(binding, bytes).handle;
          const reply = await send(handle, dispatchState, AbortSignal.any([signal, context.signal]));
          if (reply.matchStatus === 'matched' || reply.matchStatus === 'version_label') matches.add(reply.matchStatus);
          return reply;
        } catch {
          return deniedRunAttempt();
        }
      };
    }
    const contract = contractFor(screeningRole);
    function decisionSendFor(recipient: RoleBinding, wire: NonNullable<typeof contract>): DecisionSend {
      return async (bytes, expected, context) => {
        const refusedAttempt: DecisionDispatchResult = {
          ok: false, reason: 'receipt_refused', matchStatus: null, servingIdentityMatch: null, usage: null,
        };
        if (!active.current() || active.status !== 'pending' || context.signal.aborted || !hasRequiredAuth(recipient)) return refusedAttempt;
        try {
          if (scanSink({ sink: 'provider_request', direction: 'outbound', role: recipient, content: bytes }, registry).action !== 'allow') {
            return refusedAttempt;
          }
          const binding = runReceipt('screening', recipient, bytes, 0);
          let physicallySent = false;
          let recordedIdentity = false;
          const state = createDecisionDispatchState(
            dispatchFor(binding, bytes, null, () => {
              physicallySent = true;
              screenerCalibrationSent++;
            }),
            wire,
            expected,
            bytes,
          );
          const preview = receipts.mint(binding, bytes);
          try {
            const reply = await send(preview.handle, state, AbortSignal.any([signal, context.signal]));
            if (physicallySent) {
              recordedIdentity = true;
              const receivedReply = reply.ok === true
                || reply.reason === 'invalid_answer'
                || reply.reason === 'wrong_model'
                || reply.reason === 'http_error';
              screenerCalibrationReplies.push({
                receivedReply,
                ok: reply.ok === true,
                matchStatus: reply.matchStatus,
                servingIdentityMatch: reply.servingIdentityMatch,
              });
            }
            return reply;
          } finally {
            if (physicallySent && !recordedIdentity) {
              screenerCalibrationReplies.push({
                receivedReply: false,
                ok: false,
                matchStatus: null,
                servingIdentityMatch: null,
              });
            }
          }
        } catch {
          return refusedAttempt;
        }
      };
    }

    let adapter: ScreenAdapter;
    if (screeningRole && contract) {
      const expectedServingModel = calibrationRegistry.expectedServingModelFor(screeningRole.destination);
      adapter = createDecisionAdapter(
        screeningRole.destination,
        contract,
        decisionSendFor(screeningRole, contract),
        { expectedServingModel },
      );
    } else if (run.separateScreening) {
      adapter = { modelId: bindings.screener?.destination.requestedModel ?? 'unavailable', projectionPolicy: 'l1',
        async screen() { return { kind: 'failure', code: 'unavailable' }; } };
    } else {
      adapter = createGeneratorScreen(attempt('screening'), role.destination.requestedModel);
    }
    screenAdapters.set(run, adapter);
    const screenDestination = screeningRole?.destination ?? (run.separateScreening ? bindings.screener?.destination : role.destination);
    const screenBindingModel = {
      requestedModel: screenDestination?.requestedModel ?? adapter.modelId,
      versionLabel: screenDestination?.versionLabel ?? null,
    };
    const screeningValidation = screeningRole ? 'valid_decision' : 'valid_feature';

    bindDiscoverySelection(session, {
      review: () => active.current() && active.status === 'ready' ? active.review : undefined,
      authoring: repairs.authoring, canInstall: () => repairs.canInstall(session), now, deadline,
      allowsEdits: edits => {
        const { reviewerRole, items } = edits;
        const values = [reviewerRole, ...items.flatMap(item =>
          [item.text, item.respondentRole, item.respondentRef, item.ownerRole, item.condition])];
        return scanPatterns(values.flatMap((text, index) => typeof text === 'string'
          ? [{ scope: run.manifestDigest + ':review', origin: String(index), text }] : []), [], registry).action === 'allow';
      },
      allowsEvidence: candidate => scanSink({ sink: 'evidence', direction: 'outbound', app: 'workbench', content: candidate }, registry).action === 'allow',
    });
    const discoveryGroup = newSettlementGroup();
    const selectedScreen = host.selectScreenAdapter(run);
    setImmediate(() => {
      void settlements.run(discoveryGroup, async () => {
        try {
          const bundle = await startLiveRun(run, {
            attempt: attempt('discovery'), scan: scanner, isCurrent: active.current, now,
            screen: {
              ...selectedScreen,
              screen(projection, context) {
                const group = newSettlementGroup();
                return settlements.run(group, async () => {
                  try {
                    if (!screeningRole && !run.separateScreening) {
                      generatorFallbackScreenCalled = true;
                    }
                    const result = await selectedScreen.screen(projection, context);
                    for (const sent of group.attempts) {
                      if (sent.role !== 'screener') continue;
                      screenerSent++;
                      if (sent.receivedReply && sent.matchStatus !== null) screenerReplies.push(sent.matchStatus);
                    }
                    if (active.current() && !context.signal.aborted && group.attempts.length) {
                      report(group, 'screening', result.kind === 'ok' ? screeningValidation : 'invalid');
                    }
                    return result;
                  } finally { group.active = false; }
                });
              },
            },
          }, signal);
          if (!active.current() || !matches.size) throw new Error('ai_request_refused');
          const calibration = calibrationRegistry.evaluateDiscovery({
            usedGeneratorFallback: generatorFallbackScreenCalled,
            screenerDestination: screeningRole?.destination ?? null,
            screenerSent: screenerCalibrationSent,
            screenerReplies: screenerCalibrationReplies,
            rubricVersion: SCREEN_RUBRIC.rubricVersion,
            rubricDigest: SCREEN_RUBRIC_DIGEST,
          });
          active.review = {
            run, original, bundle, generatorMatch: matches.size === 2 ? 'mixed' : matches.has('matched') ? 'matched' : 'version_label',
            screenerSlots: screenAttribution(screenerSent, screenerReplies, screeningRole?.destination ?? null),
            screenBindingModel,
            calibration,
          };
          active.status = 'ready';
          if (discoveryGroup.attempts.length) report(discoveryGroup, 'discovery', 'valid_feature');
        } catch {
          if (active.status === 'pending') active.status = 'failed';
          if (active.current() && discoveryGroup.attempts.length) report(discoveryGroup, 'discovery', 'invalid');
        } finally {
          discoveryGroup.active = false;
          closeLedger();
        }
      });
    });
    return { ok: true, runId: run.runId };
  }

  function deniedRunAttempt(): GatewayReply {
    return { kind: 'refused', code: 'receipt_refused', matchStatus: null, usage: null };
  }

  function viewDiscovery(session: Session, runId: string) {
    const owned = sessionStates.get(session);
    if (owned?.cancelledDiscoveryId === runId) return { ok: true, status: 'cancelled' };
    const active = owned?.discovery;
    if (!active || active.run.runId !== runId) throw new Error('ai_request_refused');
    if (!active.current()) throw new Error('ai_request_refused');
    const review = active.review;
    if (!review) return { ok: true, status: active.status };
    const { bundle, run } = review;
    const sortedSources = [...run.packet.sources].sort((left, right) => left.sourceId.localeCompare(right.sourceId));
    const sourceById = new Map(sortedSources.map(source => [source.sourceId, source]));
    const occurrenceById = new Map(run.occurrences.map(row => [row.id, row]));
    const xmlDisplayPathBySourceOrdinal = new Map<string, Map<number, string>>();
    const passageByKey = new Map<string, (typeof sortedSources)[number]['extraction']['passages'][number]>();
    const passageBySourceAndId = new Map<string, Map<string, (typeof sortedSources)[number]['extraction']['passages'][number]>>();
    for (const source of sortedSources) {
      let xmlMap: Map<number, string> | undefined;
      const byId = new Map<string, (typeof sortedSources)[number]['extraction']['passages'][number]>();
      passageBySourceAndId.set(source.sourceId, byId);
      for (const passage of source.extraction.passages) {
        passageByKey.set(`${source.sourceId}/${passage.passageId}`, passage);
        byId.set(passage.passageId, passage);
        if (passage.anchor.kind === 'xml' && passage.xmlDisplayPath) {
          if (!xmlMap) {
            xmlMap = new Map();
            xmlDisplayPathBySourceOrdinal.set(source.sourceId, xmlMap);
          }
          if (!xmlMap.has(passage.anchor.ordinal)) xmlMap.set(passage.anchor.ordinal, passage.xmlDisplayPath);
        }
      }
    }
    const resolveReviewCitation = (ref: SourceRef): DiscoveryCitation | null => {
      const found = resolveSourceRef(run.packet, ref);
      const source = occurrenceById.get(ref.sourceId);
      if (found.status !== 'located' || !found.quote.trim() || !source) return null;
      const xmlDisplayPath = ref.anchor.kind === 'xml'
        ? xmlDisplayPathBySourceOrdinal.get(ref.sourceId)?.get(ref.anchor.ordinal)
        : undefined;
      return { ref, quote: found.quote, source, ...(xmlDisplayPath ? { xmlDisplayPath } : {}) };
    };
    const clipDisplayCitation = (citation: DiscoveryCitation): DiscoveryCitation => {
      if (citation.quote.length <= MAX_DISPLAY_QUOTE_CHARS) return citation;
      let end = MAX_DISPLAY_QUOTE_CHARS - 1;
      const code = citation.quote.charCodeAt(end - 1);
      if (code >= 0xd800 && code <= 0xdbff) end--;
      return { ...citation, quote: citation.quote.slice(0, end) + '…' };
    };
    const analyzeAnchorEvidence = (
      source: (typeof sortedSources)[number] | undefined,
      anchor: Anchor,
      contextAnchors: readonly Anchor[] = [],
    ) => {
      if (!source) return { formulaCacheDependent: false, gaps: [] as { code: string; anchor: Anchor | null; detail: string }[] };
      const screenedAnchors = [anchor, ...contextAnchors];
      const matchingGaps = source.extraction.gaps
        .filter(gap => gap.anchor === null || screenedAnchors.some(item => anchorsIntersect(gap.anchor!, item)))
        .map(gap => ({ code: gap.code, anchor: gap.anchor, detail: gap.detail }));
      const within = screenedAnchors.map(cellMatcher);
      const formulaCacheDependent = matchingGaps.some(gap => gap.code === 'formula_not_evaluated')
        || source.extraction.cells.some(cell => cell.formulaKind !== 'none' && within.some(covers => covers(cell)));
      return { formulaCacheDependent, gaps: matchingGaps };
    };
    const passages = bundle.proposals.map(proposal => ({
      proposalId: proposal.proposalId,
      citations: proposal.sourceRefs.flatMap(ref => {
        const citation = resolveReviewCitation(ref);
        if (!citation) return [];
        const source = sourceById.get(ref.sourceId);
        const contextAnchors: Anchor[] = [];
        if (source) {
          const byId = passageBySourceAndId.get(source.sourceId);
          const seenContextIds = new Set<string>();
          for (const passage of source.extraction.passages) {
            if (!anchorsIntersect(passage.anchor, ref.anchor)) continue;
            for (const ctxId of passage.contextPassageIds) {
              if (seenContextIds.has(ctxId)) continue;
              seenContextIds.add(ctxId);
              const ctx = byId?.get(ctxId);
              if (ctx) contextAnchors.push(ctx.anchor);
            }
          }
        }
        const evidence = analyzeAnchorEvidence(source, ref.anchor, contextAnchors);
        return [{ ...clipDisplayCitation(citation), ...evidence }];
      }),
    }));

    // Deduplicate eligible passages by canonical anchor per source BEFORE quota allocation
    // (so split DOCX chunks sharing one paragraph anchor never consume duplicate slots or
    // multiply full-paragraph quotes), then fairly allocate MAX_REVIEW_PASSAGES_TOTAL across sources.
    const eligibleBySource = sortedSources.map(source => {
      const grouped: { passageId: string; anchor: Anchor; contextPassageIds: string[]; minTextLength: number }[] = [];
      const groupByAnchorKey = new Map<string, { passageId: string; anchor: Anchor; contextPassageIds: string[]; minTextLength: number }>();
      for (const passage of source.extraction.passages) {
        if (!passage.eligibleForScreening || passage.text.trim().length === 0) continue;
        const anchorKey = canonicalJson(passage.anchor);
        const existing = groupByAnchorKey.get(anchorKey);
        if (existing) {
          existing.minTextLength = Math.max(existing.minTextLength, passage.text.length);
          for (const ctxId of passage.contextPassageIds) {
            if (!existing.contextPassageIds.includes(ctxId)) existing.contextPassageIds.push(ctxId);
          }
        } else {
          const entry = {
            passageId: passage.passageId,
            anchor: passage.anchor,
            contextPassageIds: [...passage.contextPassageIds],
            minTextLength: passage.text.length,
          };
          groupByAnchorKey.set(anchorKey, entry);
          grouped.push(entry);
        }
      }
      return grouped;
    });
    const quotas = eligibleBySource.map(() => 0);
    let remainingTotal = MAX_REVIEW_PASSAGES_TOTAL;
    let activeSources = eligibleBySource
      .map((items, index) => ({ index, cap: Math.min(items.length, MAX_REVIEW_PASSAGES_PER_SOURCE) }))
      .filter(entry => entry.cap > 0);
    while (remainingTotal > 0 && activeSources.length > 0) {
      const share = Math.max(1, Math.floor(remainingTotal / activeSources.length));
      const nextActive: typeof activeSources = [];
      for (const entry of activeSources) {
        if (remainingTotal <= 0) break;
        const grant = Math.min(share, entry.cap - quotas[entry.index], remainingTotal);
        quotas[entry.index] += grant;
        remainingTotal -= grant;
        if (quotas[entry.index] < entry.cap) nextActive.push(entry);
      }
      activeSources = nextActive;
    }

    const stale = review.original !== session.document;
    const calibration = review.calibration ?? calibrationRegistry.evaluateDiscovery({
      usedGeneratorFallback: false,
      screenerDestination: run.roles.find(binding => binding.role === 'screener')?.destination ?? null,
      screenerSent: 0,
      screenerReplies: [],
      rubricVersion: SCREEN_RUBRIC.rubricVersion,
      rubricDigest: SCREEN_RUBRIC_DIGEST,
    });
    const rawTriageGate = resolveDiscoveryTriageGate(calibration, discoveryTriageTrialEnabled);
    const calibratedTriageActive = !stale && rawTriageGate.calibratedTriageActive;
    const triageMode: DiscoveryTriageMode = stale ? 'inactive' : rawTriageGate.triageMode;
    const proposalClaimDigests = Object.fromEntries(bundle.proposals.map(proposal => [
      proposal.proposalId,
      sha256Text(proposal.text.trim()),
    ]));
    const activeProposalDigests = new Set(Object.values(proposalClaimDigests));
    const candidateById = new Map(bundle.candidates.map(item => [item.candidateId, item]));
    const pairById = new Map(bundle.pairs.map(item => [item.pairId, item]));
    const sourceIndexById = new Map(sortedSources.map((source, index) => [source.sourceId, index]));
    const primaryContradictionByClaim = new Map<string, { fullKey: string; sourceIndex: number; score: number }>();
    const contradictingPassageScores = new Map<string, number>();
    if (calibratedTriageActive && calibration.calibrationStatus === 'verified') {
      for (const screen of bundle.screens) {
        if (screen.availability !== 'available' || screen.label !== 'contradicts_text' || screen.distribution === null) continue;
        const pair = pairById.get(screen.pairId);
        const candidate = pair ? candidateById.get(pair.candidateId) : undefined;
        const source = pair ? sourceById.get(pair.sourceId) : undefined;
        const sourceIndex = pair ? sourceIndexById.get(pair.sourceId) : undefined;
        const passage = pair ? passageByKey.get(`${pair.sourceId}/${pair.passageId}`) : undefined;
        if (!pair || !candidate || !source || sourceIndex === undefined || !passage) continue;
        const claimDigest = sha256Text(candidate.text);
        if (!activeProposalDigests.has(claimDigest)) continue;
        const resolvedCitation = resolveReviewCitation({
          sourceId: source.sourceId,
          originalSha256: source.originalSha256,
          extractionSha256: source.extractionSha256,
          anchor: passage.anchor,
        });
        // A contradiction screened on an excerpt of a longer passage (split DOCX paragraph) still counts here,
        // so the passage is attached as read-only conflict evidence when source order left it out.
        if (resolvedCitation === null) continue;
        const fullKey = `${pair.sourceId}|${canonicalJson(passage.anchor)}`;
        const score = screen.distribution.contradicts_text;
        const prev = contradictingPassageScores.get(fullKey);
        if (prev === undefined || score > prev) contradictingPassageScores.set(fullKey, score);
        const prevPrimary = primaryContradictionByClaim.get(claimDigest);
        if (!prevPrimary || score > prevPrimary.score || (score === prevPrimary.score && fullKey < prevPrimary.fullKey)) {
          primaryContradictionByClaim.set(claimDigest, { fullKey, sourceIndex, score });
        }
      }
    }

    type ReviewPassageItem = {
      passageId: string;
      anchor: Anchor;
      eligibleForScreening: boolean;
      formulaCacheDependent: boolean;
      gaps: { code: string; anchor: Anchor | null; detail: string }[];
      citation: DiscoveryCitation;
    };
    const itemsBySource: (ReviewPassageItem & { eligibleIndex: number })[][] = sortedSources.map(
      (): (ReviewPassageItem & { eligibleIndex: number })[] => [],
    );
    const includedAnchorKeysBySource: Set<string>[] = sortedSources.map(() => new Set<string>());
    const cursors = sortedSources.map(() => 0);
    let projectedQuoteChars = 0;
    const appendEligibleItem = (sourceIndex: number, eligibleIndex: number): boolean => {
      const source = sortedSources[sourceIndex];
      const passage = eligibleBySource[sourceIndex][eligibleIndex];
      const anchorKey = canonicalJson(passage.anchor);
      if (includedAnchorKeysBySource[sourceIndex].has(anchorKey)) return false;
      const minEmittedChars = 2 * Math.min(passage.minTextLength, MAX_DISPLAY_QUOTE_CHARS - 1);
      if (projectedQuoteChars + minEmittedChars > MAX_REVIEW_QUOTE_CHARS) return false;
      const citation = resolveReviewCitation({
        sourceId: source.sourceId,
        originalSha256: source.originalSha256,
        extractionSha256: source.extractionSha256,
        anchor: passage.anchor,
      });
      if (!citation) return false;
      const displayCitation = clipDisplayCitation(citation);
      const emittedChars = 2 * displayCitation.quote.length;
      if (projectedQuoteChars + emittedChars > MAX_REVIEW_QUOTE_CHARS) return false;
      projectedQuoteChars += emittedChars;
      const passageById = passageBySourceAndId.get(source.sourceId);
      const contextAnchors = passage.contextPassageIds.flatMap(id => {
        const ctx = passageById?.get(id);
        return ctx ? [ctx.anchor] : [];
      });
      const evidence = analyzeAnchorEvidence(source, passage.anchor, contextAnchors);
      includedAnchorKeysBySource[sourceIndex].add(anchorKey);
      itemsBySource[sourceIndex].push({
        eligibleIndex,
        passageId: passage.passageId,
        anchor: passage.anchor,
        eligibleForScreening: true,
        formulaCacheDependent: evidence.formulaCacheDependent,
        gaps: evidence.gaps,
        citation: displayCitation,
      });
      return true;
    };
    let madeProgress = true;
    while (madeProgress && projectedQuoteChars < MAX_REVIEW_QUOTE_CHARS) {
      madeProgress = false;
      for (let sourceIndex = 0; sourceIndex < sortedSources.length; sourceIndex++) {
        if (projectedQuoteChars >= MAX_REVIEW_QUOTE_CHARS) break;
        const eligible = eligibleBySource[sourceIndex];
        const items = itemsBySource[sourceIndex];
        const quota = quotas[sourceIndex];
        if (items.length >= quota || cursors[sourceIndex] >= eligible.length) continue;
        while (cursors[sourceIndex] < eligible.length) {
          const eligibleIndex = cursors[sourceIndex]++;
          if (!appendEligibleItem(sourceIndex, eligibleIndex)) continue;
          madeProgress = true;
          break;
        }
      }
    }

    // Read-only conflict evidence: contradicting passages that the source-order selection left out are
    // attached (never made citable, never displacing a source-order passage) so a Tier 0 conflict stays
    // inspectable. Phase 1 takes each active proposal's strongest contradiction first (so one claim's many
    // contradictions cannot crowd out another claim's sole driving contradiction); Phase 2 the rest by score.
    const triageConflictPassages: { sourceId: string; anchor: Anchor; citation: DiscoveryCitation }[] = [];
    if (contradictingPassageScores.size > 0) {
      const deliveredKeys = new Set<string>();
      itemsBySource.forEach((items, sourceIndex) => {
        for (const item of items) deliveredKeys.add(`${sortedSources[sourceIndex].sourceId}|${canonicalJson(item.anchor)}`);
      });
      const locatedEntries: { fullKey: string; sourceIndex: number; eligibleIndex: number; score: number }[] = [];
      const locatedByFullKey = new Map<string, { fullKey: string; sourceIndex: number; eligibleIndex: number }>();
      for (let sourceIndex = 0; sourceIndex < sortedSources.length; sourceIndex++) {
        const source = sortedSources[sourceIndex];
        const eligible = eligibleBySource[sourceIndex];
        for (let eligibleIndex = 0; eligibleIndex < eligible.length; eligibleIndex++) {
          const fullKey = `${source.sourceId}|${canonicalJson(eligible[eligibleIndex].anchor)}`;
          const score = contradictingPassageScores.get(fullKey);
          if (score === undefined || deliveredKeys.has(fullKey) || locatedByFullKey.has(fullKey)) continue;
          locatedByFullKey.set(fullKey, { fullKey, sourceIndex, eligibleIndex });
          locatedEntries.push({ fullKey, sourceIndex, eligibleIndex, score });
        }
      }
      const byScore = (left: { score: number; sourceIndex: number; eligibleIndex: number }, right: { score: number; sourceIndex: number; eligibleIndex: number }) =>
        right.score - left.score || left.sourceIndex - right.sourceIndex || left.eligibleIndex - right.eligibleIndex;
      const primaryEntries = [...primaryContradictionByClaim.values()]
        .map(entry => {
          const located = locatedByFullKey.get(entry.fullKey);
          return located ? { ...located, score: entry.score } : null;
        })
        .filter((entry): entry is { fullKey: string; sourceIndex: number; eligibleIndex: number; score: number } => entry !== null)
        .sort(byScore);
      const attached = new Set<string>();
      let conflictQuoteChars = 0;
      for (const entry of [...primaryEntries, ...locatedEntries.sort(byScore)]) {
        if (triageConflictPassages.length >= MAX_TRIAGE_CONFLICT_ITEMS) break;
        if (attached.has(entry.fullKey)) continue;
        const source = sortedSources[entry.sourceIndex];
        const passage = eligibleBySource[entry.sourceIndex][entry.eligibleIndex];
        const citation = resolveReviewCitation({
          sourceId: source.sourceId,
          originalSha256: source.originalSha256,
          extractionSha256: source.extractionSha256,
          anchor: passage.anchor,
        });
        if (!citation) continue;
        const displayCitation = clipDisplayCitation(citation);
        const emittedChars = 2 * displayCitation.quote.length;
        if (conflictQuoteChars + emittedChars > MAX_TRIAGE_CONFLICT_QUOTE_CHARS) continue;
        conflictQuoteChars += emittedChars;
        attached.add(entry.fullKey);
        triageConflictPassages.push({ sourceId: source.sourceId, anchor: passage.anchor, citation: displayCitation });
      }
    }

    const citationOptions: DiscoveryCitation[] = [];
    let citationOptionsOmitted = 0;
    const sourcePassages = sortedSources.map((source, sourceIndex) => {
      const eligible = eligibleBySource[sourceIndex];
      const items: ReviewPassageItem[] = itemsBySource[sourceIndex]
        .sort((left, right) => left.eligibleIndex - right.eligibleIndex)
        .map(({ eligibleIndex: _ignored, ...rest }) => rest);
      for (const item of items) citationOptions.push(item.citation);
      const sourceOmitted = Math.max(0, eligible.length - items.length);
      citationOptionsOmitted += sourceOmitted;
      const occurrence = occurrenceById.get(source.sourceId);
      return {
        sourceId: source.sourceId,
        occurrenceId: occurrence?.occurrenceId ?? source.sourceId,
        name: occurrence?.name ?? source.sourceId,
        ...(occurrence?.memberPath ? { memberPath: occurrence.memberPath } : {}),
        passages: items,
        passagesOmitted: sourceOmitted,
      };
    });
    // Screened excerpts (a contradiction found in part of a longer passage) are attached within their own
    // bound: each active proposal's strongest excerpt contradiction first, then the rest by score.
    const excerptPairIds = new Set<string>();
    if (calibratedTriageActive && calibration.calibrationStatus === 'verified') {
      const excerptCandidates: { pairId: string; claimDigest: string; score: number; chars: number }[] = [];
      for (const screen of bundle.screens) {
        if (screen.availability !== 'available' || screen.label !== 'contradicts_text' || screen.distribution === null) continue;
        const pair = pairById.get(screen.pairId);
        const candidate = pair ? candidateById.get(pair.candidateId) : undefined;
        const source = pair ? sourceById.get(pair.sourceId) : undefined;
        const passage = pair ? passageByKey.get(`${pair.sourceId}/${pair.passageId}`) : undefined;
        if (!pair || !candidate || !source || !passage) continue;
        const claimDigest = sha256Text(candidate.text);
        if (!activeProposalDigests.has(claimDigest)) continue;
        const resolved = resolveReviewCitation({
          sourceId: source.sourceId,
          originalSha256: source.originalSha256,
          extractionSha256: source.extractionSha256,
          anchor: passage.anchor,
        });
        if (resolved === null || passage.text === resolved.quote) continue;
        excerptCandidates.push({
          pairId: screen.pairId,
          claimDigest,
          score: screen.distribution.contradicts_text,
          chars: 2 * Math.min(passage.text.length, MAX_DISPLAY_QUOTE_CHARS),
        });
      }
      excerptCandidates.sort((left, right) => right.score - left.score || (left.pairId < right.pairId ? -1 : left.pairId > right.pairId ? 1 : 0));
      const firstPerClaim = new Map<string, (typeof excerptCandidates)[number]>();
      for (const entry of excerptCandidates) if (!firstPerClaim.has(entry.claimDigest)) firstPerClaim.set(entry.claimDigest, entry);
      let excerptChars = 0;
      for (const entry of [...firstPerClaim.values(), ...excerptCandidates]) {
        if (excerptPairIds.size >= MAX_TRIAGE_CONFLICT_ITEMS) break;
        if (excerptPairIds.has(entry.pairId) || excerptChars + entry.chars > MAX_TRIAGE_CONFLICT_QUOTE_CHARS) continue;
        excerptChars += entry.chars;
        excerptPairIds.add(entry.pairId);
      }
    }
    const screenBindings = bundle.screens.flatMap(screen => {
      const pair = pairById.get(screen.pairId);
      const candidate = pair ? candidateById.get(pair.candidateId) : undefined;
      const source = pair ? sourceById.get(pair.sourceId) : undefined;
      const passage = pair ? passageByKey.get(`${pair.sourceId}/${pair.passageId}`) : undefined;
      if (!pair || !candidate || !source || !passage) return [];
      const screenInput = buildScreenInput(run.packet, pair, candidate.text);
      const policy = screenPolicy(run.packet, pair);
      const resolvedCitation = resolveReviewCitation({
        sourceId: source.sourceId,
        originalSha256: source.originalSha256,
        extractionSha256: source.extractionSha256,
        anchor: passage.anchor,
      });
      const fullQuoteScreened = resolvedCitation !== null && passage.text === resolvedCitation.quote;
      const calibratedFields = calibratedTriageActive
        && calibration.calibrationStatus === 'verified'
        && fullQuoteScreened
        && screen.availability === 'available'
        && screen.label !== null
        && screen.distribution !== null
        ? { label: screen.label, distribution: { ...screen.distribution } }
        : {};
      // A screened excerpt of a longer passage never carries the citation-level label (citing commits the
      // whole quote), but a contradiction found in it is reported as an excerpt-scoped conflict signal with
      // the exact screened excerpt, so triage can surface it for the reviewer to inspect.
      const excerptFields = calibratedTriageActive
        && calibration.calibrationStatus === 'verified'
        && excerptPairIds.has(screen.pairId)
        && resolvedCitation !== null
        && !fullQuoteScreened
        && screen.availability === 'available'
        && screen.label === 'contradicts_text'
        && screen.distribution !== null
        ? {
          excerptScreen: {
            label: screen.label,
            distribution: { ...screen.distribution },
            excerpt: passage.text.slice(0, MAX_DISPLAY_QUOTE_CHARS),
            excerptTruncated: passage.text.length > MAX_DISPLAY_QUOTE_CHARS,
          },
        }
        : {};
      return [{
        runId: run.runId,
        candidateId: pair.candidateId,
        pairId: pair.pairId,
        sourceId: pair.sourceId,
        passageId: pair.passageId,
        anchor: passage.anchor,
        claimSha256: sha256Text(candidate.text),
        contextSha256: sha256Text(canonicalJson(screenInput.context)),
        requestedModel: review.screenBindingModel?.requestedModel ?? screen.modelId,
        versionLabel: review.screenBindingModel?.versionLabel ?? null,
        rubricVersion: screenInput.rubric.rubricVersion ?? SCREEN_RUBRIC.rubricVersion,
        availability: screen.availability,
        reason: screen.reason,
        formulaCacheDependent: policy.formulaCacheDependent,
        fullQuoteScreened,
        gaps: screenInput.gaps,
        gapsOmitted: screenInput.gapsOmitted,
        ...calibratedFields,
        ...excerptFields,
      }];
    });
    // Calibration guard: always strip raw screener verdicts/distributions from
    // bundle.screens; calibrated screenBindings expose label/distribution ONLY
    // when calibratedTriageActive === true && calibrationStatus === 'verified'.
    const projectedBundle = {
      ...bundle,
      screens: bundle.screens.map(({ pairId, availability, modelId, reason }) => ({
        pairId, availability, modelId, reason,
      })),
    };
    const existingRoles = extractDocumentRoles(review.original);
    const gaps = run.packet.sources.flatMap(source => source.extraction.gaps.map(gap => ({ sourceId: source.sourceId, ...gap })));
    const questions = [...review.original.discovery.questions].filter(row => row.status === 'active' && row.applicability === 'applicable')
      .map(({ id, text }) => ({ id, text }));
    const responses = [...review.original.discovery.responses].filter(row => row.status === 'active')
      .map(({ id, questionId, text }) => ({ id, questionId, text }));
    return {
      ok: true, status: 'ready', bundle: projectedBundle, passages, citationOptions, citationOptionsOmitted,
      sourcePassages, screenBindings, triageConflictPassages, proposalClaimDigests, existingRoles,
      gaps, questions, responses,
      stale,
      calibrationStatus: calibration.calibrationStatus,
      calibrationReason: calibration.reason,
      calibration,
      calibratedTriageActive,
      triageMode,
    };
  }

  function handleConsent(session: Session, owned: SessionAiState, command: unknown): AiResponse {
    const parsed = consentCommand.safeParse(command);
    if (!parsed.success) return invalid;
    const input = parsed.data;
    if (input.action === 'revoke') {
      if (owned.grant) authority.revokeConsent(owned.grant.record.scope);
      return acknowledged;
    }
    if (!enabled || !guardIdentifiers(session.document)) return refused;
    if (!contradictionScreenEnabled && input.features.some(feature => feature.feature === 'contradiction_screening')) return refused;
    if (input.features.some(feature => feature.feature === 'link_ranking') && !aiLinkRankerEnabled) return refused;
    const includesLocalTriage = input.features.some(feature => feature.feature === 'external_sensitivity_triage');
    if (includesLocalTriage && !localReleaseTriageEnabled) return refused;
    const used = new Set(input.features.flatMap(feature => feature.roles));
    if (used.has('screener') && !screenReady(bindings.screener)) return refused;
    const recipients = input.recipients.filter(recipient => used.has(recipient.binding.role)).map(recipient => {
      const binding = displayedBinding(recipient.binding);
      if (!binding) throw new Error('ai_request_refused');
      return { ...recipient, binding };
    });
    if (includesLocalTriage) {
      const generator = recipients.find(recipient => recipient.binding.role === 'generator');
      if (!generator || generator.binding.destination.destinationClass !== 'local' || generator.nonForwardingConfirmed !== true) {
        return refused;
      }
    }
    const record = authority.authorize({ ...input, recipients }, sessionScope(session));
    owned.grant = { record, controller: new AbortController() };
    return { status: 200, body: { ok: true, consentId: record.id } };
  }

  function prepareRepair(session: Session, owned: SessionAiState, command: unknown): AiResponse {
    const parsed = repairPreview.safeParse(command);
    if (!parsed.success) return invalid;
    const time = now();
    for (const [handle, repair] of owned.repairs) {
      if (repair.expiresAt <= time || repair.document !== session.document) owned.repairs.delete(handle);
    }
    if (owned.repairs.size >= A7_LIMITS.launch.requests) return refused;
    const selection: RepairSelection = parsed.data;
    const proposed = repairEvidence(session.document, selection);
    const selected = new Set(selection.attributions.map(ref => ref.id));
    const shown = (doc: EngagementDocument) => new Map(doc.evidence.filter(row => selected.has(row.id)).map(row =>
      [row.id, { status: row.status, limitations: row.limitations ?? '', retiredReason: row.retiredReason ?? '' }]));
    const before = shown(session.document);
    const after = shown(proposed);
    const changes = selection.attributions.map(({ id }) => ({ id, before: before.get(id), after: after.get(id) }));
    const handle = randomUUID();
    const body = { ok: true, handle, revision: selection.revision, mode: selection.mode, changes };
    if (!scan(body, 'browser_response')) return refused;
    owned.repairs.set(handle, { document: session.document, selection, expiresAt: time + A7_LIMITS.request.wallTimeMs });
    return { status: 200, body };
  }

  function commitRepair(session: Session, owned: SessionAiState, command: unknown, signal: AbortSignal): AiResponse {
    const parsed = repairApproval.safeParse(command);
    if (!parsed.success) return invalid;
    const repair = owned.repairs.get(parsed.data.handle);
    if (!repair || !repairAccess || repair.document !== session.document || repair.expiresAt <= now()) return refused;
    owned.repairs.delete(parsed.data.handle);
    const candidate = repairEvidence(repair.document, repair.selection);
    const result = commitAiCandidate(
      repair.document, candidate, repair.selection.mode, null, null, repairAccess.authoring, repair.selection,
    );
    if (!result.ok) return refused;
    const response = { ok: true, revision: result.document.revision.number };
    if (!scan(response, 'browser_response')) return refused;
    if (result.document !== repair.document && !repairAccess.install(session, repair.document, result.document, signal)) {
      return refused;
    }
    return { status: 200, body: response };
  }

  function clearQuestionPreview(owned: SessionAiState): void {
    if (owned.questionPreview) owned.previews.delete(owned.questionPreview.handle);
    delete owned.questionPreview;
    delete owned.questionChallenge;
  }

  function resetQuestions(session: Session, owned?: SessionAiState): void {
    if (owned) clearQuestionPreview(owned);
    clearQuestionSelection(session);
    questionAnswers.delete(session);
  }

  function questionAuthority(session: Session) {
    const { owned, role, scope, consent } = mappingAuthority(session);
    const grant = consent.features.find(feature => feature.feature === 'qa' && feature.roles.includes('generator'));
    if (!owned || !grant || !guardIdentifiers(session.document)) throw new Error('ai_request_refused');
    return { owned, role, scope, consent, grant };
  }

  function resetLinkRanking(owned: SessionAiState | undefined): void {
    if (!owned) return;
    owned.activeLinkRankSeq = (owned.activeLinkRankSeq ?? 0) + 1;
    delete owned.linkRankPreview;
    delete owned.linkRankChallenge;
    delete owned.linkRankReview;
  }

  function isLinkRankModelAuthorized(role: RoleBinding, matchStatus?: MatchStatus | null): boolean {
    let targetUrl: string;
    try {
      targetUrl = requestTarget(role.destination).href;
    } catch {
      return false;
    }
    const { kind, requestedModel, versionLabel } = role.destination;
    const pinnedDistinct = versionLabel !== null && versionLabel !== requestedModel;
    if (matchStatus !== undefined) {
      if (pinnedDistinct) {
        return matchStatus === 'version_label' && linkRankEvalRegistry.isAuthorizedFor(kind, targetUrl, versionLabel);
      }
      const matched = matchStatus === 'matched' || (matchStatus === 'version_label' && versionLabel === requestedModel);
      return matched && linkRankEvalRegistry.isAuthorizedFor(kind, targetUrl, requestedModel);
    }
    const expectedModel = pinnedDistinct ? versionLabel : requestedModel;
    return linkRankEvalRegistry.isAuthorizedFor(kind, targetUrl, expectedModel);
  }

  function linkRankAuthority(session: Session) {
    if (!aiLinkRankerEnabled || !enabled || disposed || !guardIdentifiers(session.document)) {
      throw new Error('ai_request_refused');
    }
    const owned = sessionStates.get(session);
    const record = owned?.grant?.record;
    if (!owned || !record) throw new Error('ai_request_refused');
    const scope = sessionScope(session);
    const grant = record.features.find(value => value.feature === 'link_ranking' && value.dataClasses.includes('D2'));
    if (!grant) throw new Error('ai_request_refused');

    const screener = bindings.screener;
    if (grant.roles.includes('screener') && screenReady(screener) && current(screener, probeScope)
      && isLinkRankModelAuthorized(screener)) {
      const consent = authority.requireConsent(record.id, screener, scope);
      return { owned, role: screener, scope, consent, grant, mode: 'decision' as const };
    }
    const generator = bindings.generator;
    if (grant.roles.includes('generator') && generator && current(generator, probeScope) && hasRequiredAuth(generator)
      && isLinkRankModelAuthorized(generator)) {
      const consent = authority.requireConsent(record.id, generator, scope);
      return { owned, role: generator, scope, consent, grant, mode: 'generator' as const };
    }
    throw new Error('ai_request_refused');
  }

  function linkRankFields(projection: AiLinkRankProjection, scope: string, bytes: Buffer): OriginField[] {
    return [
      ...Object.entries(projection.wire.source).map(([key, text]) => ({
        scope, origin: `link_rank/source/${key}`, text,
      })),
      ...projection.wire.candidates.flatMap(candidate =>
        Object.entries(candidate.fields).map(([key, text]) => ({
          scope, origin: `link_rank/${candidate.handle}/${key}`, text,
        })),
      ),
      { scope, origin: 'link_rank/body', text: bytes.toString('utf8') },
    ];
  }

  function prepareLinkRanking(session: Session, command: z.infer<typeof linkRankPreviewCommand>, gate: SessionGate) {
    const { owned, role, scope: binding, consent, mode } = linkRankAuthority(session);
    const oldChallenge = owned.linkRankChallenge;
    owned.activeLinkRankSeq = (owned.activeLinkRankSeq ?? 0) + 1;
    delete owned.linkRankPreview;
    delete owned.linkRankChallenge;
    delete owned.linkRankReview;
    let projection: AiLinkRankProjection;
    try {
      projection = projectLinkRankingForAi(session.document, command.relation, command.sourceId, { classifyRecords, guardIdentifiers });
    } catch {
      throw new Error('ai_request_refused');
    }
    const targets: RecordRef[] = [projection.source.ref, ...projection.candidates.map(c => c.target.ref)];
    if (!allowsSavedConsentProjection(session.document, targets)) throw new Error('ai_request_refused');

    // Fresh cryptographically random request-local token reused ONLY across a matching
    // false-positive confirmation retry: zero internal-ID fingerprinting and distinct across
    // distinct sources with identical D2 text in both decision and generator modes.
    const expiresAt = now() + A7_LIMITS.request.wallTimeMs;
    if (command.confirmationHandle && (!oldChallenge || oldChallenge.handle !== command.confirmationHandle
      || oldChallenge.expiresAt <= now())) {
      throw new Error('ai_request_refused');
    }
    const requestToken = command.confirmationHandle
      ? oldChallenge!.requestToken
      : `link-rank-${randomBytes(8).toString('hex')}`;
    const contract = mode === 'decision' ? contractFor(role) : null;
    if (mode === 'decision' && !contract) throw new Error('ai_request_refused');
    const bytes = mode === 'decision'
      ? serializeChoiceDecision(role.destination, linkRankingDecisionInput(projection, requestToken), contract!)
      : serializeTurn(role.destination, linkRankingGeneratorTurn(projection, requestToken), 'json_schema');

    if (bytes.length > A7_LIMITS.request.bodyBytes || scanSink({
      sink: 'provider_request', direction: 'outbound', role, content: bytes,
    }, registry).action !== 'allow') throw new Error('ai_request_refused');

    const fingerprint = digestCanonical(projection);
    const wireDigest = createHash('sha256').update(bytes).digest('hex');
    const scope = digestCanonical({
      binding, consent: consent.id, generation: role.generation, fingerprint, wire: wireDigest,
    });
    if (command.confirmationHandle && oldChallenge?.scope !== scope) throw new Error('ai_request_refused');
    const exceptions = command.confirmationHandle ? oldChallenge?.matches ?? [] : [];
    const decision = scanPatterns(linkRankFields(projection, scope, bytes), exceptions, registry);
    if (decision.action === 'refuse') throw new Error('ai_request_refused');
    if (decision.action === 'confirm') {
      const handle = randomUUID();
      owned.linkRankChallenge = { handle, scope, requestToken, expiresAt, matches: decision.matches };
      return {
        ok: false, code: 'confirm_false_positive', confirmationHandle: handle,
        matches: decision.matches.map(({ origin, category }) => ({ origin, category })),
      };
    }

    let preview: PreviewHandle;
    let stagedDecision: LinkRankPreview['decision'];
    if (mode === 'generator') {
      const rebuild = (live: Session) => {
        linkRankAuthority(live);
        const currentProjection = projectLinkRankingForAi(live.document, command.relation, command.sourceId, { classifyRecords, guardIdentifiers });
        const currentTurn = linkRankingGeneratorTurn(currentProjection, requestToken);
        const currentBytes = serializeTurn(role.destination, currentTurn, 'json_schema');
        if (digestCanonical(currentProjection) !== fingerprint
          || scanPatterns(linkRankFields(currentProjection, scope, currentBytes), exceptions, registry).action !== 'allow') {
          throw new Error('ai_request_refused');
        }
        return currentTurn;
      };
      preview = gate.previewSingleCall('link_ranking', rebuild, targets, undefined, exceptions.length);
    } else {
      preview = Object.freeze({ handle: randomUUID(), body: bytes.toString('utf8'), sha256: wireDigest });
      stagedDecision = {
        pairId: requestToken,
        contract: contract!,
        exceptions,
        scope,
        binding: {
          kind: 'single',
          feature: 'link_ranking',
          scope: binding,
          consentId: consent.id,
          role,
          sha256: wireDigest,
          expiresAt,
          maxOutputTokens: 0,
          ...(exceptions.length ? { exceptionCount: exceptions.length } : {}),
        },
      };
    }

    owned.linkRankPreview = {
      handle: preview.handle, mode, command, fingerprint, projection, consentId: consent.id,
      role, expiresAt, preview, targets, ...(stagedDecision ? { decision: stagedDecision } : {}),
    };
    const response = {
      ok: true,
      preview,
      recipient: role.destination,
      role: role.role,
      dataClasses: ['D2'],
      relation: projection.relation,
      writePath: projection.writePath,
      source: projection.source,
      candidates: projection.candidates.map(({ handle, target, alreadyLinked }) => ({ handle, target, alreadyLinked })),
      handles: projection.allowedChoices,
    };
    if (!scan(response, 'browser_response')) throw new Error('ai_request_refused');
    return response;
  }

  async function dispatchLinkRanking(session: Session, handle: string, digest: string, gate: SessionGate) {
    const { owned } = linkRankAuthority(session);
    const staged = owned.linkRankPreview;
    if (!staged || staged.handle !== handle || staged.preview.sha256 !== digest || staged.expiresAt <= now()) {
      throw new Error('ai_request_refused');
    }
    delete owned.linkRankPreview;
    const dispatchSeq = (owned.activeLinkRankSeq ?? 0) + 1;
    owned.activeLinkRankSeq = dispatchSeq;

    if (staged.mode === 'generator') {
      const result = await gate.sendSingleCall('link_ranking', handle, digest);
      if (!gate.isLive() || staged.expiresAt <= now() || owned.activeLinkRankSeq !== dispatchSeq) throw new Error('ai_request_refused');
      const { role, consent } = linkRankAuthority(session);
      if (consent.id !== staged.consentId || !sameRoleBinding(role, staged.role)
        || digestCanonical(projectLinkRankingForAi(session.document, staged.command.relation, staged.command.sourceId, { classifyRecords, guardIdentifiers })) !== staged.fingerprint) {
        throw new Error('ai_request_refused');
      }
      if (result.kind !== 'ok' || (result.matchStatus !== 'matched' && result.matchStatus !== 'version_label')
        || !isLinkRankModelAuthorized(role, result.matchStatus)) {
        if (result.kind === 'ok') gate.reportValidation('link_ranking', 'invalid');
        throw new Error('ai_request_refused');
      }
      let parsedRaw: unknown;
      try { parsedRaw = JSON.parse(result.text); } catch {
        gate.reportValidation('link_ranking', 'invalid');
        throw new Error('ai_request_refused');
      }
      const ranked = judgeGeneratorLinkRanking(staged.projection, parsedRaw);
      gate.reportValidation('link_ranking', ranked ? 'valid_feature' : 'invalid');
      if (!ranked || owned.activeLinkRankSeq !== dispatchSeq) throw new Error('ai_request_refused');
      const reviewId = randomUUID();
      owned.linkRankReview = {
        reviewId, original: session.document, projection: staged.projection, ranked, consent, role,
        matchStatus: result.matchStatus, requestDigest: digest, expiresAt: now() + A7_LIMITS.request.wallTimeMs,
      };
      const body = { ok: true, ...ranked, role: role.role, reviewId };
      if (!scan(body, 'browser_response')) {
        if (owned.linkRankReview?.reviewId === reviewId) delete owned.linkRankReview;
        throw new Error('ai_request_refused');
      }
      return body;
    }

    const decisionInfo = staged.decision;
    if (!decisionInfo) throw new Error('ai_request_refused');
    const { role, consent } = linkRankAuthority(session);
    if (consent.id !== staged.consentId || !sameRoleBinding(role, staged.role)
      || !allowsSavedConsentProjection(session.document, staged.targets)) {
      throw new Error('ai_request_refused');
    }
    const rebuiltProjection = projectLinkRankingForAi(session.document, staged.command.relation, staged.command.sourceId, { classifyRecords, guardIdentifiers });
    if (digestCanonical(rebuiltProjection) !== staged.fingerprint) throw new Error('ai_request_refused');
    const bytes = serializeChoiceDecision(role.destination, linkRankingDecisionInput(rebuiltProjection, decisionInfo.pairId), decisionInfo.contract);
    if (createHash('sha256').update(bytes).digest('hex') !== decisionInfo.binding.sha256
      || scanSink({ sink: 'provider_request', direction: 'outbound', role, content: bytes }, registry).action !== 'allow'
      || scanPatterns(linkRankFields(rebuiltProjection, decisionInfo.scope, bytes), decisionInfo.exceptions, registry).action !== 'allow') {
      throw new Error('ai_request_refused');
    }
    const isCurrent = () => gate.isLive() && current(role, probeScope) && owned.grant?.record.id === consent.id
      && session.document.revision.number === decisionInfo.binding.scope.revision
      && session.document.engagementId === decisionInfo.binding.scope.engagementId
      && session.mutationEpoch === decisionInfo.binding.scope.epoch
      && generation?.(session.id) === decisionInfo.binding.scope.replacementGeneration
      && guardIdentifiers(session.document);
    if (!isCurrent()) throw new Error('ai_request_refused');

    const baseDispatch = createDispatch({
      ...dispatchDeps,
      live: {
        current: candidate => candidate.kind === 'single' && candidate.scope.app === 'workbench'
          && candidate.sha256 === decisionInfo.binding.sha256 && isCurrent(),
        rebuild: () => bytes,
        turn: () => null,
        deadline: () => session.lastActivity + IDLE_MS,
        disabled: () => disposed || !enabled || !aiLinkRankerEnabled,
      },
      logContext: () => ({ scope: owned.logScope, engagementHandle: owned.engagementHandle }),
    });
    const choiceState = createLabeledDecisionDispatchState(
      baseDispatch,
      decisionInfo.contract,
      { pairId: decisionInfo.pairId, requestedModel: role.destination.requestedModel, versionLabel: role.destination.versionLabel },
      bytes,
      staged.projection.allowedChoices,
    );
    const receipt = receipts.mint(decisionInfo.binding, bytes);
    let reply: LabeledDecisionDispatchResult<string>;
    try {
      reply = await send(receipt.handle, choiceState, gate.signal);
    } finally {
      receipts.discardPreview(receipt.handle);
    }
    const group = settlements.getStore();
    if (!gate.isLive() || staged.expiresAt <= now() || owned.activeLinkRankSeq !== dispatchSeq) throw new Error('ai_request_refused');
    const afterAuth = linkRankAuthority(session);
    if (afterAuth.consent.id !== staged.consentId || !sameRoleBinding(afterAuth.role, staged.role)
      || digestCanonical(projectLinkRankingForAi(session.document, staged.command.relation, staged.command.sourceId, { classifyRecords, guardIdentifiers })) !== staged.fingerprint) {
      if (group?.active && group.attempts.length) report(group, 'link_ranking', 'invalid');
      throw new Error('ai_request_refused');
    }
    if (reply.ok === false || (reply.matchStatus !== 'matched' && reply.matchStatus !== 'version_label')
      || !isLinkRankModelAuthorized(role, reply.matchStatus)) {
      if (group?.active && group.attempts.length) report(group, 'link_ranking', 'invalid');
      throw new Error('ai_request_refused');
    }
    const ranked = judgeDecisionLinkRanking(staged.projection, reply.answer);
    if (group?.active && group.attempts.length) report(group, 'link_ranking', ranked ? 'valid_decision' : 'invalid');
    if (!ranked || owned.activeLinkRankSeq !== dispatchSeq) throw new Error('ai_request_refused');
    const reviewId = randomUUID();
    owned.linkRankReview = {
      reviewId, original: session.document, projection: staged.projection, ranked, consent, role,
      matchStatus: reply.matchStatus, requestDigest: digest, expiresAt: now() + A7_LIMITS.request.wallTimeMs,
    };
    const body = { ok: true, ...ranked, role: role.role, reviewId };
    if (!scan(body, 'browser_response')) {
      if (owned.linkRankReview?.reviewId === reviewId) delete owned.linkRankReview;
      throw new Error('ai_request_refused');
    }
    return body;
  }

  function commitLinkRanking(session: Session, command: z.infer<typeof linkRankCommitCommand>, gate: SessionGate) {
    if (!repairAccess || !repairAccess.canInstall(session)
      || session.contractValidation || Object.keys(session.technicalChecks).length > 0) {
      throw new Error('ai_request_refused');
    }
    const { owned, role, consent } = linkRankAuthority(session);
    const review = owned.linkRankReview;
    if (!review || review.reviewId !== command.reviewId || review.expiresAt <= now()
      || review.original !== session.document || review.consent.id !== consent.id
      || !sameRoleBinding(review.role, role) || !isLinkRankModelAuthorized(role, review.matchStatus)) {
      throw new Error('ai_request_refused');
    }
    const binding = review.projection.candidates.find(candidate => candidate.handle === command.handle);
    if (!binding) throw new Error('ai_request_refused');

    const before = session.document;
    const gated = buildLegalLinkEdit(before, {
      relation: review.projection.relation,
      sourceId: review.projection.source.ref.id,
      targetId: binding.target.ref.id,
      expectedSourceDigest: review.projection.source.digest,
      expectedTargetDigest: binding.target.digest,
    });
    if (gated.ok === false) throw new Error('ai_request_refused');

    const edited = applyEdit(before, before.revision.number, gated.edit, repairAccess.authoring, { mode: 'normal' });
    if (edited.ok === false) throw new Error('ai_request_refused');

    const observedAt = new Date(now()).toISOString();
    const proposed = { ...structuredClone(edited.document), revision: before.revision };
    if (!proposed.evidence.some(row => aiEvidenceKind(row) === 'consent' && evidenceIdentity(row).consentId === review.consent.id)) {
      const consentDraft = encodeConsent(review.consent);
      if (scanSink({ sink: 'evidence', direction: 'outbound', app: 'workbench', content: consentDraft }, registry).action !== 'allow') {
        throw new Error('ai_request_refused');
      }
      proposed.evidence.push({
        ...consentDraft, id: repairAccess.authoring.newId('ev'), status: 'active', observedAt, environment: 'operator workbench',
      });
    }

    const acceptedDigest = substantiveDigest(proposed, review.projection.source.ref);
    if (!acceptedDigest) throw new Error('ai_request_refused');
    const reviewerRole = command.reviewerRole ?? (before.context.responsibleStaffRole?.trim() || 'Workbench reviewer');
    const statement = encodeLinkRankingStatement({
      version: 1,
      usedD3: false,
      requestDigest: review.requestDigest,
      relation: review.projection.relation,
      sourceRef: review.projection.source.ref,
      targetRef: binding.target.ref,
      reviewerRole,
    });
    const attributionDraft = encodeAttribution({
      feature: 'link_ranking',
      statementVersion: 1,
      usedD3: false,
      statement,
      label: 'inferred',
      target: review.projection.source.ref,
      acceptedDigest,
      generator: review.role.role === 'generator'
        ? {
          kind: review.role.destination.kind as GeneratorKind,
          canonicalBaseUrl: review.role.destination.canonicalBaseUrl,
          requestedModel: review.role.destination.requestedModel,
          match: review.matchStatus,
        }
        : null,
      screener: review.role.role === 'screener'
        ? {
          kind: review.role.destination.kind as DecisionKind,
          canonicalBaseUrl: review.role.destination.canonicalBaseUrl,
          requestedModel: review.role.destination.requestedModel,
          match: review.matchStatus,
        }
        : null,
      requestDigest: review.requestDigest,
      consentId: review.consent.id,
    });
    if (scanSink({ sink: 'evidence', direction: 'outbound', app: 'workbench', content: attributionDraft }, registry).action !== 'allow') {
      throw new Error('ai_request_refused');
    }
    const evidenceId = repairAccess.authoring.newId('ev');
    proposed.evidence.push({
      ...attributionDraft, id: evidenceId, status: 'active', observedAt, environment: 'operator workbench',
    });
    if (LINK_RULES.evidenced_by.from.includes(review.projection.source.ref.type)) {
      proposed.links.push({
        id: repairAccess.authoring.newId('link'),
        kind: 'evidenced_by',
        from: review.projection.source.ref,
        to: { type: 'evidence', id: evidenceId },
      });
    }

    const baseline = latestBaseline(before);
    const committed = commitAiCandidate(before, proposed, 'link_ranking', review.consent,
      baseline ? snapshotDocument(before, baseline) : null, {
        ...repairAccess.authoring,
        now: () => observedAt,
      });
    if (committed.ok === false) throw new Error('ai_request_refused');
    const body = {
      ok: true,
      revision: committed.document.revision.number,
      appliedLink: { relation: gated.relation, writePath: gated.writePath },
    };
    if (!scan(body, 'browser_response') || !repairAccess.install(session, before, committed.document, gate.signal)) {
      throw new Error('ai_request_refused');
    }
    delete owned.linkRankReview;
    return body;
  }

  function questionUploads(session: Session) {
    const state = readStageState(session);
    return state?.generation === sessionScope(session).replacementGeneration ? orderedStagedUploads(state) : [];
  }

  function discardQuestionsWithRemovedSources(session: Session, owned: SessionAiState): string[] {
    const available = new Set(stagedQuestionSources(questionUploads(session)).map(({ source }) => source.occurrenceId));
    const missing = ({ passages }: QuestionProjection) => passages.some(({ source }) => !available.has(source.occurrenceId));
    if (owned.questionPreview && missing(owned.questionPreview.projection)) clearQuestionPreview(owned);
    const discarded: string[] = [];
    const answers = questionAnswers.get(session);
    if (answers) {
      for (const [id, answer] of answers) {
        if (!missing(answer.projection)) continue;
        answers.delete(id);
        clearQuestionSelection(session, id);
        discarded.push(id);
      }
    }
    return discarded;
  }

  function listQuestionPassages(session: Session, input: z.infer<typeof questionPassagesCommand>) {
    const { grant } = questionAuthority(session);
    if (!grant.dataClasses.includes('D3') || !grant.optIns.includes('sourcePassages')) throw new Error('ai_request_refused');
    const sources = stagedQuestionSources(questionUploads(session));
    if (!('occurrenceId' in input)) return {
      ok: true,
      sources: sources.map(({ source, passages }) => ({
        occurrenceId: source.occurrenceId, name: source.memberPath ?? source.name, passageCount: passages.length,
      })).filter(row => scan(row, 'browser_response')),
    };
    const row = sources.find(({ source }) => source.occurrenceId === input.occurrenceId);
    if (!row || input.offset >= row.passages.length) throw new Error('ai_request_refused');
    const end = input.offset + QUESTION_PASSAGE_PAGE;
    return { ok: true, nextOffset: end < row.passages.length ? end : null,
      previousOffset: input.offset > 0 ? Math.max(0, input.offset - QUESTION_PASSAGE_PAGE) : null,
      passages: row.passages.slice(input.offset, end).map(({ passageId, text }) => ({
        id: row.source.occurrenceId + ':' + passageId, text,
      })).filter(passage => passage.text.trim() && scan(passage, 'browser_response')) };
  }

  function buildQuestion(session: Session, command: QuestionRequest, grant: FeatureConsent): QuestionProjection {
    if (new Set(command.optIns).size !== command.optIns.length || command.optIns.some(optIn =>
      !grant.optIns.includes(optIn) || !grant.dataClasses.includes('D3'))) throw new Error('ai_request_refused');
    const allowSourcePassages = command.optIns.includes('sourcePassages');
    if (command.passageIds.length && !allowSourcePassages) throw new Error('ai_request_refused');
    const projection = retrieveQuestion(projectRecords(session.document, {
      feature: 'qa', dataClasses: grant.dataClasses, optIns: command.optIns,
    }), {
      question: command.question,
      allowPrivateQuestion: command.optIns.includes('commercialFields'),
      allowSourcePassages,
      passages: resolveQuestionPassages(questionUploads(session), command.passageIds),
    });
    if (!projection.privateQuestion && !grant.dataClasses.includes('D2')) throw new Error('ai_request_refused');
    return projection;
  }

  function questionFields(projection: QuestionProjection, scope: string, turn: Turn): OriginField[] {
    return [...projectionFields(projection.records, scope, turn),
      { scope, origin: 'question', text: projection.wire.question },
      ...projection.passages.map(passage => ({
        scope, origin: 'passage/' + passage.source.occurrenceId + '/' + passage.passageId + '/' + passage.start,
        text: passage.text,
      }))];
  }

  function prepareQuestion(session: Session, command: QuestionCommand, gate: SessionGate) {
    const { owned, role, scope: binding, consent, grant } = questionAuthority(session);
    const oldChallenge = owned.questionChallenge;
    clearQuestionPreview(owned);
    const projection = buildQuestion(session, command, grant);
    const turn = questionTurn(projection);
    const bytes = serializeTurn(role.destination, turn, 'json_schema');
    if (bytes.length > A7_LIMITS.request.bodyBytes || scanSink({
      sink: 'provider_request', direction: 'outbound', role, content: bytes,
    }, registry).action !== 'allow') throw new Error('ai_request_refused');
    const fingerprint = digestCanonical(projection);
    const scope = digestCanonical({ binding, consent: consent.id, generation: role.generation, fingerprint,
      wire: createHash('sha256').update(bytes).digest('hex') });
    const expiresAt = now() + A7_LIMITS.request.wallTimeMs;
    if (command.confirmationHandle && (oldChallenge?.handle !== command.confirmationHandle || oldChallenge.scope !== scope
      || oldChallenge.expiresAt <= now())) throw new Error('ai_request_refused');
    const exceptions = command.confirmationHandle ? oldChallenge?.matches ?? [] : [];
    const decision = scanPatterns(questionFields(projection, scope, turn), exceptions, registry);
    if (decision.action === 'refuse') throw new Error('ai_request_refused');
    if (decision.action === 'confirm') {
      const handle = randomUUID();
      owned.questionChallenge = { handle, scope, expiresAt, matches: decision.matches };
      return { ok: false, code: 'confirm_false_positive', confirmationHandle: handle,
        matches: decision.matches.map(({ origin, category }) => ({ origin, category })) };
    }
    const rebuild = (live: Session) => {
      const liveGrant = questionAuthority(live).grant;
      const currentProjection = buildQuestion(live, command, liveGrant);
      const currentTurn = questionTurn(currentProjection);
      if (digestCanonical(currentProjection) !== fingerprint
        || scanPatterns(questionFields(currentProjection, scope, currentTurn), exceptions, registry).action !== 'allow') {
        throw new Error('ai_request_refused');
      }
      return currentTurn;
    };
    const targets = projection.records.entries.map(({ ref }) => ref);
    const preview = gate.previewSingleCall('qa', rebuild, targets, undefined, exceptions.length);
    clearQuestionSelection(session);
    const answers = questionAnswers.get(session);
    if (answers) {
      for (const [id, answer] of answers) if (!answer.kept || answer.original !== session.document) answers.delete(id);
    }
    owned.questionPreview = { handle: preview.handle, command, fingerprint, projection, consentId: consent.id, role, expiresAt };
    return { ok: true, preview, recipient: role.destination, usedD3: projection.usedD3 };
  }

  async function dispatchQuestion(session: Session, handle: string, digest: string, gate: SessionGate) {
    const { owned, scope: binding } = questionAuthority(session);
    const staged = owned.questionPreview;
    if (!staged || staged.handle !== handle || staged.expiresAt <= now()) throw new Error('ai_request_refused');
    const result = await gate.sendSingleCall('qa', handle, digest);
    if (!gate.isLive() || owned.questionPreview !== staged || staged.expiresAt <= now()) throw new Error('ai_request_refused');
    delete owned.questionPreview;
    const { role, consent, grant } = questionAuthority(session);
    if (consent.id !== staged.consentId || !sameRoleBinding(role, staged.role)
      || digestCanonical(buildQuestion(session, staged.command, grant)) !== staged.fingerprint) throw new Error('ai_request_refused');
    if (result.kind !== 'ok' || (result.matchStatus !== 'matched' && result.matchStatus !== 'version_label')
      || scanPatterns([{ scope: digest, origin: 'model/question', text: result.text }], [], registry).action !== 'allow') {
      gate.reportValidation('qa', 'invalid');
      return { ok: true, review: judgeAnswer(staged.projection, null) };
    }
    const raw: unknown = JSON.parse(result.text);
    const review = judgeAnswer(staged.projection, raw);
    const { command, fingerprint, projection, consentId } = staged;
    let followUpUnavailable: 'evidence_too_large' | 'evidence_unavailable' | undefined;
    if (review.canAdd) {
      const statement = questionStatementFor(review, projection.usedD3, digest);
      try {
        if (tryEncodeQuestionStatement(statement) === undefined) followUpUnavailable = 'evidence_too_large';
      } catch (error) {
        if (!(error instanceof Error) || error.message !== 'invalid_evidence') throw error;
        followUpUnavailable = 'evidence_unavailable';
      }
    }
    const canSave = review.canAdd && followUpUnavailable === undefined;
    gate.reportValidation('qa', review.status === 'unsupported' ? 'invalid' : 'valid_feature');
    const answerId = randomUUID();
    const answers = questionAnswers.get(session) ?? new Map<string, StoredAnswer>();
    questionAnswers.set(session, answers);
    answers.set(answerId, { answerId, binding, original: session.document, command, fingerprint, projection, consentId,
      role: staged.role, review, canSave, raw, requestDigest: digest, matchStatus: result.matchStatus, kept: false });
    const citations = review.citations.map(citation => citation.kind === 'record'
      ? { handle: citation.handle, type: citation.type, text: citation.text }
      : { handle: citation.handle, type: 'passage', text: citation.passage.text, name: citation.passage.source.name });
    return { ok: true, answerId, review: { status: review.status, answer: review.answer, questionDigest: review.questionDigest,
      canAdd: canSave, citations, ...(followUpUnavailable ? { followUpUnavailable } : {}) } };
  }

  function currentQuestionAnswer(session: Session, answer: StoredAnswer) {
    const { role, consent, scope, grant } = questionAuthority(session);
    if (questionAnswers.get(session)?.get(answer.answerId) !== answer || answer.original !== session.document
      || digestCanonical(answer.binding) !== digestCanonical(scope) || answer.consentId !== consent.id
      || !sameRoleBinding(answer.role, role)) throw new Error('ai_request_refused');
    const projection = buildQuestion(session, answer.command, grant);
    if (digestCanonical(projection) !== answer.fingerprint
      || !allowsSavedConsentProjection(session.document, projection.records.entries.map(({ ref }) => ref))) throw new Error('ai_request_refused');
    return { consent, projection };
  }

  function readQuestionAnswer(session: Session, answerId: string): StoredAnswer {
    const answer = questionAnswers.get(session)?.get(answerId);
    if (!answer) throw new Error('ai_request_refused');
    currentQuestionAnswer(session, answer);
    return answer;
  }

  function questionSelectionContext(session: Session): Parameters<typeof prepareQuestionFollowUp>[3] {
    if (!repairAccess) throw new Error('ai_request_refused');
    return {
      authoring: repairAccess.authoring,
      now,
      current(answer) {
        if (!repairAccess?.canInstall(session)) throw new Error('ai_request_refused');
        return currentQuestionAnswer(session, answer);
      },
      allowsText(fields) {
        return scanPatterns(fields.map((text, index) => ({ scope: session.id, origin: 'operator/' + index, text })), [], registry).action === 'allow';
      },
      allowsEvidence(value) {
        return scanSink({ sink: 'evidence', direction: 'outbound', app: 'workbench',
          content: JSON.parse(JSON.stringify(value)) as unknown }, registry).action === 'allow';
      },
    };
  }

  function resetContradictions(owned: SessionAiState | undefined): void {
    if (!owned) return;
    delete owned.contradictionPreview;
    delete owned.contradictionChallenge;
    delete owned.contradictionReview;
    delete owned.contradictionSelection;
    delete owned.activeContradictionRunId;
  }

  function contradictionAuthority(session: Session) {
    if (!contradictionScreenEnabled) throw new Error('ai_request_refused');
    const owned = sessionStates.get(session);
    const role = bindings.generator;
    const consentId = owned?.grant?.record.id;
    if (!owned || !role || !consentId || !repairAccess || !current(role, probeScope) || !guardIdentifiers(session.document)) {
      throw new Error('ai_request_refused');
    }
    const scope = sessionScope(session);
    const consent = authority.requireConsent(consentId, role, scope);
    const grant = consent.features.find(value => value.feature === 'contradiction_screening' && value.roles.includes('generator'));
    if (!grant || !grant.dataClasses.includes('D2')) throw new Error('ai_request_refused');
    const wantsScreener = grant.roles.includes('screener');
    let screener: RoleBinding | undefined;
    let contract: NonNullable<ReturnType<typeof decisionContract>> | null = null;
    if (wantsScreener) {
      const candidateScreener = bindings.screener;
      const taskContract = contradictionDecisionContract();
      if (!screenReady(candidateScreener) || !current(candidateScreener, probeScope)
        || !taskContract?.supportedProviders.includes(candidateScreener.destination.kind as DecisionKind)) {
        throw new Error('ai_request_refused');
      }
      authority.requireConsent(consentId, candidateScreener, scope);
      screener = candidateScreener;
      contract = contractFor(candidateScreener);
      if (!contract) throw new Error('ai_request_refused');
    }
    const dispatchRole = screener ?? role;
    if (!hasRequiredAuth(dispatchRole)) throw new Error('ai_request_refused');
    const calibration = contradictionCalibration.verifyTarget({
      provider: dispatchRole.destination.kind,
      endpoint: requestTarget(dispatchRole.destination).toString(),
      servingModel: expectedContradictionServingModel(dispatchRole.destination),
    });
    return {
      owned, role, screener, dispatchRole, usesScreener: Boolean(screener), contract, calibration,
      scope, consent, grant, access: repairAccess,
    };
  }

  function listContradictionPairs(session: Session, input: z.infer<typeof contradictionPairsCommand>) {
    if (!contradictionScreenEnabled || !guardIdentifiers(session.document)) throw new Error('ai_request_refused');
    let consented = false;
    let allowD3 = false;
    let usesScreener = false;
    let calibrated = false;
    let calibrationReason: string | undefined;
    try {
      const auth = contradictionAuthority(session);
      consented = true;
      allowD3 = auth.grant.dataClasses.includes('D3');
      usesScreener = auth.usesScreener;
      calibrated = auth.calibration.ok;
      if (auth.calibration.ok === false) calibrationReason = auth.calibration.reason;
    } catch { /* list eligible D2 pairs even before consent is granted */ }
    const generated = generateContradictionCandidatePairs(session.document, {
      allowD3, offset: input.offset, limit: input.limit,
    });
    const metadata = {
      ok: true,
      consented,
      usesScreener,
      calibrated,
      ...(calibrationReason ? { calibrationReason } : {}),
      rubricVersion: CONTRADICTION_RUBRIC_VERSION,
      rubricDigest: CONTRADICTION_RUBRIC_DIGEST,
      rubricNote: CONTRADICTION_RUBRIC_DATE_ENV_NOTE,
      offset: generated.offset,
      limit: generated.limit,
      pageCount: generated.pairs.length,
      nextOffset: generated.nextOffset,
      hasMore: generated.hasMore,
      alreadyTrackedCount: generated.alreadyTrackedCount,
      withheldD3Count: generated.withheldD3Count,
      oversizedCount: generated.oversizedCount,
      totalEligibleCount: generated.totalEligibleCount,
    };
    if (input.metadataOnly) {
      return metadata;
    }
    return {
      ...metadata,
      pairs: generated.pairs.map(pair => ({
        pairId: pair.pairId,
        questionId: pair.questionId,
        questionRef: pair.questionRef,
        questionText: pair.questionText,
        responseIds: pair.responseIds,
        requiresD3: pair.requiresD3,
      })),
    };
  }

  function contradictionPatternFields(pairs: readonly PreparedContradictionPair[], scopeKey: string): OriginField[] {
    const fields: OriginField[] = [];
    for (const { pair } of pairs) {
      fields.push(
        { scope: scopeKey, origin: `pair/${pair.pairId}/question`, text: pair.input.questionText },
        { scope: scopeKey, origin: `pair/${pair.pairId}/responseA/text`, text: pair.input.responseA.text },
        { scope: scopeKey, origin: `pair/${pair.pairId}/responseA/role`, text: pair.input.responseA.respondentRole },
        ...(pair.input.responseA.recordedDate
          ? [{ scope: scopeKey, origin: `pair/${pair.pairId}/responseA/recordedDate`, text: pair.input.responseA.recordedDate }]
          : []),
        { scope: scopeKey, origin: `pair/${pair.pairId}/responseB/text`, text: pair.input.responseB.text },
        { scope: scopeKey, origin: `pair/${pair.pairId}/responseB/role`, text: pair.input.responseB.respondentRole },
        ...(pair.input.responseB.recordedDate
          ? [{ scope: scopeKey, origin: `pair/${pair.pairId}/responseB/recordedDate`, text: pair.input.responseB.recordedDate }]
          : []),
      );
    }
    return fields;
  }

  function prepareContradictionScreen(session: Session, input: z.infer<typeof contradictionPreviewCommand>) {
    const { owned, role, dispatchRole, usesScreener, contract, calibration, scope, consent, grant } = contradictionAuthority(session);
    const oldChallenge = owned.contradictionChallenge;
    delete owned.contradictionPreview;
    delete owned.contradictionChallenge;

    if (calibration.ok === false) {
      return {
        ok: false,
        code: 'contradiction_uncalibrated',
        reason: calibration.reason,
      };
    }

    const allowD3 = grant.dataClasses.includes('D3');
    if (input.pairIds && new Set(input.pairIds).size !== input.pairIds.length) {
      throw new Error('ai_request_refused');
    }
    const generated = generateContradictionCandidatePairs(session.document, {
      allowD3,
      ...(input.pairIds ? { pairIds: input.pairIds } : { offset: input.offset, limit: input.limit }),
    });
    let selectedPairs: readonly ContradictionCandidatePair[];
    if (input.pairIds) {
      const byId = new Map(generated.pairs.map(pair => [pair.pairId, pair]));
      selectedPairs = input.pairIds.map(id => {
        const found = byId.get(id);
        if (!found) throw new Error('ai_request_refused');
        return found;
      });
    } else {
      selectedPairs = generated.pairs;
    }

    if (selectedPairs.length === 0) {
      return {
        ok: false,
        code: 'no_eligible_pairs',
        alreadyTrackedCount: generated.alreadyTrackedCount,
        withheldD3Count: generated.withheldD3Count,
        oversizedCount: generated.oversizedCount,
      };
    }

    const targets: RecordRef[] = [];
    for (const pair of selectedPairs) {
      targets.push({ type: 'question', id: pair.questionId });
      targets.push({ type: 'response', id: pair.responseIds[0] });
      targets.push({ type: 'response', id: pair.responseIds[1] });
    }
    if (!allowsSavedConsentProjection(session.document, targets)) throw new Error('ai_request_refused');

    const preparedPairs: PreparedContradictionPair[] = selectedPairs.map(pair => {
      if (pair.requiresD3 && !allowD3) throw new Error('ai_request_refused');
      let turn: Turn | null = null;
      let bytes: Buffer;
      let maxOutputTokens = 0;
      if (usesScreener && contract) {
        bytes = serializeContradictionDecision(dispatchRole.destination, pair.input, contract);
      } else {
        turn = buildContradictionGeneratorTurn(pair.input);
        maxOutputTokens = turn.maxOutputTokens;
        bytes = serializeTurn(dispatchRole.destination, turn, 'json_schema');
      }
      if (bytes.length > A7_LIMITS.request.bodyBytes
        || scanSink({ sink: 'provider_request', direction: 'outbound', role: dispatchRole, content: bytes }, registry).action !== 'allow') {
        throw new Error('ai_request_refused');
      }
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      return Object.freeze({ pair, bytes, sha256, maxOutputTokens, turn });
    });

    const caps: SpendCaps = Object.freeze({
      requests: preparedPairs.length,
      bodyBytes: preparedPairs.reduce((sum, item) => sum + item.bytes.length, 0),
      estimatedTokens: preparedPairs.reduce((sum, item) => sum + estimateAttempt(item.bytes.length, item.maxOutputTokens, dispatchRole), 0),
    });
    const remaining = remainingSpend(ledger);
    if (caps.requests > remaining.requests || caps.bodyBytes > remaining.bodyBytes || caps.estimatedTokens > remaining.estimatedTokens) {
      throw new Error('ai_request_refused');
    }

    const patternScope = digestCanonical({
      scope,
      consentId: consent.id,
      role: dispatchRole.role,
      generation: dispatchRole.generation,
      rubricVersion: CONTRADICTION_RUBRIC_VERSION,
      rubricDigest: CONTRADICTION_RUBRIC_DIGEST,
      calibrationManifestSha256: calibration.manifestSha256,
      pairs: preparedPairs.map(item => ({ pairId: item.pair.pairId, sha256: item.sha256 })),
    });
    const expiresAt = now() + A7_LIMITS.request.wallTimeMs;
    if (input.confirmationHandle && (oldChallenge?.handle !== input.confirmationHandle || oldChallenge.scope !== patternScope
      || oldChallenge.expiresAt <= now())) {
      throw new Error('ai_request_refused');
    }
    const exceptions: readonly PatternException[] = input.confirmationHandle
      ? Object.freeze([...(oldChallenge?.matches ?? [])])
      : Object.freeze([]);
    const patternDecision = scanPatterns(contradictionPatternFields(preparedPairs, patternScope), exceptions, registry);
    if (patternDecision.action === 'refuse') throw new Error('ai_request_refused');
    if (patternDecision.action === 'confirm') {
      const confirmationHandle = randomUUID();
      owned.contradictionChallenge = { handle: confirmationHandle, scope: patternScope, expiresAt, matches: patternDecision.matches };
      const pairIndexById = new Map(preparedPairs.map((item, idx) => [item.pair.pairId, { pair: item.pair, pairIndex: idx + 1 }]));
      const fieldLabels: Readonly<Record<string, string>> = {
        question: 'Question text',
        'responseA/text': 'Response A text',
        'responseA/role': 'Response A role',
        'responseA/recordedDate': 'Response A recordedDate',
        'responseB/text': 'Response B text',
        'responseB/role': 'Response B role',
        'responseB/recordedDate': 'Response B recordedDate',
      };
      // Return ONLY non-secret structural coordinates — never echo raw scanned field text (including respondentRole).
      const describeOrigin = (origin: string): {
        questionRef?: string;
        pairIndex?: number;
        field?: string;
      } => {
        const stripped = origin.replace(/#\d+$/, '');
        const parts = stripped.split('/');
        if (parts[0] !== 'pair' || parts.length < 3) return {};
        const entry = pairIndexById.get(parts[1]);
        if (!entry) return {};
        const rest = parts.slice(2).join('/');
        return {
          questionRef: entry.pair.questionRef,
          pairIndex: entry.pairIndex,
          field: fieldLabels[rest] ?? 'Candidate pair field',
        };
      };
      return {
        ok: false,
        code: 'confirm_false_positive',
        confirmationHandle,
        matches: patternDecision.matches.map(({ origin, category }) => ({
          origin,
          category,
          ...describeOrigin(origin),
        })),
      };
    }

    const digest = digestCanonical({
      patternScope,
      exceptionCount: exceptions.length,
      exceptions: exceptions.map(({ scope: matchScope, origin, category, digest: matchDigest }) =>
        ({ scope: matchScope, origin, category, digest: matchDigest })),
    });
    const handle = randomUUID();
    const usedD3 = preparedPairs.some(item => item.pair.requiresD3);
    owned.contradictionPreview = Object.freeze({
      handle,
      digest,
      patternScope,
      exceptions,
      exceptionCount: exceptions.length,
      original: session.document,
      scope,
      consentId: consent.id,
      generatorRole: role,
      dispatchRole,
      usesScreener,
      contract,
      usedD3,
      caps,
      targets: Object.freeze(targets),
      pairs: Object.freeze(preparedPairs),
      expiresAt,
    });
    return {
      ok: true,
      handle,
      digest,
      recipient: dispatchRole.destination,
      role: dispatchRole.role,
      rubricVersion: CONTRADICTION_RUBRIC_VERSION,
      rubricDigest: CONTRADICTION_RUBRIC_DIGEST,
      rubricNote: CONTRADICTION_RUBRIC_DATE_ENV_NOTE,
      usedD3,
      exceptionCount: exceptions.length,
      pairCount: preparedPairs.length,
      offset: generated.offset,
      nextOffset: generated.nextOffset,
      hasMore: generated.hasMore,
      totalEligibleCount: generated.totalEligibleCount,
      caps,
      pairs: preparedPairs.map(item => ({
        pairId: item.pair.pairId,
        questionId: item.pair.questionId,
        questionRef: item.pair.questionRef,
        questionText: item.pair.questionText,
        responseIds: item.pair.responseIds,
        requiresD3: item.pair.requiresD3,
        sha256: item.sha256,
        body: item.bytes.toString('utf8'),
      })),
    };
  }

  async function dispatchContradictionScreen(session: Session, handle: string, digest: string, gate: SessionGate) {
    const { owned, role, dispatchRole, calibration, scope, consent } = contradictionAuthority(session);
    const staged = owned.contradictionPreview;
    if (!calibration.ok || !staged || staged.handle !== handle || staged.digest !== digest || staged.original !== session.document
      || staged.expiresAt <= now() || staged.consentId !== consent.id
      || !sameRoleBinding(staged.generatorRole, role) || !sameRoleBinding(staged.dispatchRole, dispatchRole)
      || !allowsSavedConsentProjection(session.document, staged.targets)
      || scanPatterns(contradictionPatternFields(staged.pairs, staged.patternScope), staged.exceptions, registry).action !== 'allow') {
      throw new Error('ai_request_refused');
    }
    delete owned.contradictionPreview;
    delete owned.contradictionReview;
    delete owned.contradictionSelection;

    const runId = randomUUID();
    if (!receipts.admitRun(runId, staged.caps)) throw new Error('ai_request_refused');
    owned.activeContradictionRunId = runId;

    const deadline = Math.min(now() + A7_LIMITS.discovery.wallTimeMs, session.lastActivity + IDLE_MS);
    const runGroup = newSettlementGroup();
    const isStillCurrent = (): boolean => gate.isLive() && !gate.signal.aborted && !disposed && enabled
      && owned.activeContradictionRunId === runId
      && session.document === staged.original && session.mutationEpoch === staged.scope.epoch
      && (generation?.(session.id) ?? 0) === staged.scope.replacementGeneration
      && owned.grant?.record.id === staged.consentId && current(dispatchRole, probeScope) && hasRequiredAuth(dispatchRole);

    const screenedPairs: ScreenedContradictionPair[] = [];
    const generatorMatches = new Set<'matched' | 'version_label'>();
    const screenerReplies: MatchStatus[] = [];
    let screenerSent = 0;

    return settlements.run(runGroup, async () => {
      try {
        let ordinal = 0;
        for (const item of staged.pairs) {
          if (!isStillCurrent()) throw new Error('ai_request_refused');
          ordinal++;
          const pairOriginPrefix = `pair/${item.pair.pairId}/`;
          const pairExceptionCount = staged.exceptions.filter(match => match.origin.startsWith(pairOriginPrefix)).length;
          const receiptBinding: RunTurnReceipt = {
            kind: 'run',
            feature: 'contradiction_screening',
            scope,
            consentId: consent.id,
            runId,
            manifestDigest: digest,
            ordinal,
            role: dispatchRole,
            sha256: item.sha256,
            expiresAt: Math.min(deadline, now() + A7_LIMITS.request.wallTimeMs),
            maxOutputTokens: item.maxOutputTokens,
            ...(pairExceptionCount > 0 ? { exceptionCount: pairExceptionCount } : {}),
          };
          const pairDispatch = createDispatch({
            ...dispatchDeps,
            live: {
              current: candidate => candidate.kind === 'run' && candidate.runId === runId
                && candidate.feature === 'contradiction_screening' && sameRoleBinding(candidate.role, dispatchRole)
                && candidate.manifestDigest === digest && candidate.ordinal === ordinal && candidate.sha256 === item.sha256
                && isStillCurrent(),
              rebuild: () => item.bytes,
              turn: () => item.turn,
              deadline: () => deadline,
              disabled: () => !enabled || disposed,
            },
            logContext: () => ({ scope: owned.logScope, engagementHandle: owned.engagementHandle }),
          });

          if (staged.usesScreener && staged.contract) {
            const wireContract = staged.contract;
            const decisionSend: ContradictionDecisionSend = async (bytes, expected, context) => {
              const refusedAttempt: LabeledDecisionDispatchResult<ContradictionLabel> = {
                ok: false, reason: 'receipt_refused', matchStatus: null, servingIdentityMatch: null, usage: null,
              };
              if (!isStillCurrent() || context.signal.aborted
                || !bytes.equals(item.bytes)
                || scanSink({ sink: 'provider_request', direction: 'outbound', role: dispatchRole, content: bytes }, registry).action !== 'allow') {
                return refusedAttempt;
              }
              try {
                const state = createLabeledDecisionDispatchState(pairDispatch, wireContract, expected, bytes, CONTRADICTION_LABELS);
                const preview = receipts.mint(receiptBinding, bytes);
                return await send(preview.handle, state, AbortSignal.any([gate.signal, context.signal]));
              } catch {
                return refusedAttempt;
              }
            };
            const adapter = createContradictionDecisionAdapter(dispatchRole.destination, wireContract, decisionSend, {
              expectedServingModel: calibration.entry.expectedServingModel,
            });
            const beforeAttempts = runGroup.attempts.length;
            const outcome = await adapter.screenPair(item.pair.input, { signal: gate.signal, attempt: ordinal });
            for (const sent of runGroup.attempts.slice(beforeAttempts)) {
              if (sent.role !== 'screener') continue;
              screenerSent++;
              if (sent.receivedReply && sent.matchStatus !== null) screenerReplies.push(sent.matchStatus);
            }
            if (outcome.kind === 'ok' && outcome.value.servingIdentityMatch === 'exact_manifest_match'
              && matchesCalibratedServingModel(dispatchRole.destination, outcome.value.matchStatus)) {
              screenedPairs.push(Object.freeze({
                pairId: item.pair.pairId,
                questionId: item.pair.questionId,
                questionRef: item.pair.questionRef,
                questionDigest: item.pair.questionDigest,
                responseIds: item.pair.responseIds,
                responseDigests: item.pair.responseDigests,
                recordedDates: item.pair.recordedDates,
                status: 'screened' as const,
                label: outcome.value.label,
                confidence: outcome.value.distribution[outcome.value.label],
                distribution: outcome.value.distribution,
                ...(outcome.value.label === 'conflicting'
                  ? { explanation: neutralScreenerExplanation(outcome.value.distribution) }
                  : {}),
              }));
            } else {
              screenedPairs.push(Object.freeze({
                pairId: item.pair.pairId,
                questionId: item.pair.questionId,
                questionRef: item.pair.questionRef,
                questionDigest: item.pair.questionDigest,
                responseIds: item.pair.responseIds,
                responseDigests: item.pair.responseDigests,
                recordedDates: item.pair.recordedDates,
                status: 'unavailable' as const,
              }));
            }
          } else {
            if (scanSink({ sink: 'provider_request', direction: 'outbound', role: dispatchRole, content: item.bytes }, registry).action !== 'allow') {
              throw new Error('ai_request_refused');
            }
            const preview = receipts.mint(receiptBinding, item.bytes);
            const reply = await send(preview.handle, pairDispatch, gate.signal);
            const servingMatch = reply.kind === 'ok' && matchesCalibratedServingModel(dispatchRole.destination, reply.matchStatus);
            const parsed = servingMatch
              && scanPatterns([{ scope: digest, origin: 'model/contradiction/' + item.pair.pairId, text: reply.text }], [], registry).action === 'allow'
              ? parseContradictionGeneratorOutput(reply.text, item.pair.pairId)
              : null;
            if (parsed && servingMatch && (reply.matchStatus === 'matched' || reply.matchStatus === 'version_label')) {
              generatorMatches.add(reply.matchStatus);
              screenedPairs.push(Object.freeze({
                pairId: item.pair.pairId,
                questionId: item.pair.questionId,
                questionRef: item.pair.questionRef,
                questionDigest: item.pair.questionDigest,
                responseIds: item.pair.responseIds,
                responseDigests: item.pair.responseDigests,
                recordedDates: item.pair.recordedDates,
                status: 'screened' as const,
                label: parsed.label,
                confidence: parsed.confidence,
                explanation: parsed.explanation,
              }));
            } else {
              screenedPairs.push(Object.freeze({
                pairId: item.pair.pairId,
                questionId: item.pair.questionId,
                questionRef: item.pair.questionRef,
                questionDigest: item.pair.questionDigest,
                responseIds: item.pair.responseIds,
                responseDigests: item.pair.responseDigests,
                recordedDates: item.pair.recordedDates,
                status: 'unavailable' as const,
              }));
            }
          }
        }

        if (!isStillCurrent()) throw new Error('ai_request_refused');
        const anyScreened = screenedPairs.some(pair => pair.status === 'screened');
        if (runGroup.attempts.length) {
          report(runGroup, 'contradiction_screening', anyScreened
            ? (staged.usesScreener ? 'valid_decision' : 'valid_feature')
            : 'invalid');
        }
        const proposals = buildContradictionProposals(screenedPairs);
        const generatorMatch: MatchStatus | 'mixed' = staged.usesScreener
          ? 'unavailable'
          : (summarizeModel(generatorMatches.size, [...generatorMatches]) ?? 'unavailable');
        const screenerSlots = staged.usesScreener
          ? screenAttribution(screenerSent, screenerReplies, dispatchRole.destination)
          : undefined;
        const review: ContradictionReview = Object.freeze({
          id: randomUUID(),
          original: session.document,
          scope,
          consentId: consent.id,
          generatorRole: role,
          generatorMatch,
          ...(screenerSlots ? { screenerSlots } : {}),
          requestDigest: digest,
          proposals,
          pairRequiresD3: new Map(staged.pairs.map(item => [item.pair.pairId, item.pair.requiresD3])),
          expiresAt: now() + A7_LIMITS.discovery.wallTimeMs,
        });
        if (!isStillCurrent()) throw new Error('ai_request_refused');
        owned.contradictionReview = review;
        return {
          ok: true,
          reviewId: review.id,
          rubricVersion: CONTRADICTION_RUBRIC_VERSION,
          rubricDigest: CONTRADICTION_RUBRIC_DIGEST,
          rubricNote: CONTRADICTION_RUBRIC_DATE_ENV_NOTE,
          screenedPairs,
          proposals,
        };
      } finally {
        runGroup.active = false;
        if (owned.activeContradictionRunId === runId) delete owned.activeContradictionRunId;
        receipts.releaseRun(runId);
      }
    });
  }

  function previewContradictionSelection(session: Session, input: z.infer<typeof contradictionSelectionCommand>) {
    const { owned, role, consent, grant, access } = contradictionAuthority(session);
    const review = owned.contradictionReview;
    if (!review || review.id !== input.reviewId || review.original !== session.document
      || review.expiresAt <= now() || review.consentId !== consent.id
      || !sameRoleBinding(review.generatorRole, role) || !access.canInstall(session)) {
      throw new Error('ai_request_refused');
    }
    delete owned.contradictionSelection;

    const proposalById = new Map(review.proposals.map(proposal => [proposal.proposalId, proposal]));
    const seenProposalIds = new Set<string>();
    const selectedItems: ContradictionScreenSelectionItem[] = [];
    const textValues: string[] = [input.reviewerRole];
    for (const item of input.items) {
      if (seenProposalIds.has(item.proposalId)) throw new Error('ai_request_refused');
      seenProposalIds.add(item.proposalId);
      const proposal = proposalById.get(item.proposalId);
      if (!proposal || proposal.kind !== 'open_contradiction') throw new Error('ai_request_refused');
      const usedD3 = review.pairRequiresD3.get(proposal.pairId) === true;
      if (usedD3 && !grant.dataClasses.includes('D3')) throw new Error('ai_request_refused');
      const explanation = (item.explanation ?? proposal.explanation).trim();
      if (!explanation) throw new Error('ai_request_refused');
      textValues.push(explanation);
      selectedItems.push(Object.freeze({
        targetId: access.authoring.newId(RECORD_REGISTRY.contradiction.prefix),
        pairId: proposal.pairId,
        questionId: proposal.questionId,
        questionDigest: proposal.questionDigest,
        responseIds: proposal.responseIds,
        responseDigests: proposal.responseDigests,
        recordedDates: proposal.recordedDates,
        explanation,
        reviewerRole: input.reviewerRole.trim(),
        usedD3,
      }));
    }

    if (scanPatterns(textValues.map((value, index) => ({ scope: session.id, origin: 'operator/contradiction/' + index, text: value })), [], registry).action !== 'allow') {
      throw new Error('ai_request_refused');
    }

    const observedAt = access.authoring.now();
    const candidate = buildContradictionScreenCandidate(
      session.document,
      selectedItems,
      {
        consent,
        requestDigest: review.requestDigest,
        generatorRole: review.generatorRole,
        generatorMatch: review.generatorMatch,
        ...(review.screenerSlots ? { screenerSlots: review.screenerSlots } : {}),
      },
      access.authoring,
      observedAt,
    );
    const prepared = prepareCandidate(session.document, candidate, 'contradiction_screening', access.authoring);
    const measured = measureSavedBytes({
      ...prepared,
      revision: { ...prepared.revision, number: prepared.revision.number + 1, updatedAt: observedAt, parentDigest: '0'.repeat(64) },
    }, observedAt);
    if (measured.status !== 'ok' || measured.bytes > MAX_DOCUMENT_BYTES
      || scanSink({ sink: 'evidence', direction: 'outbound', app: 'workbench', content: JSON.parse(JSON.stringify(candidate)) as unknown }, registry).action !== 'allow') {
      throw new Error('ai_request_refused');
    }

    const handle = randomUUID();
    const digest = digestCanonical({
      sessionId: session.id,
      epoch: session.mutationEpoch,
      revision: session.document.revision.number,
      reviewId: review.id,
      items: selectedItems,
    });
    owned.contradictionSelection = Object.freeze({
      handle,
      digest,
      review,
      candidate,
      targetIds: Object.freeze(selectedItems.map(item => item.targetId)),
      epoch: session.mutationEpoch,
      expiresAt: now() + A7_LIMITS.request.wallTimeMs,
    });
    const baseline = latestBaseline(session.document);
    return {
      ok: true,
      handle,
      digest,
      baselineWillStale: !!baseline && baseline.digest === coveredDigest(session.document),
      items: selectedItems.map(item => ({
        kind: 'open_contradiction' as const,
        state: 'open' as const,
        pairId: item.pairId,
        questionId: item.questionId,
        responseIds: item.responseIds,
        explanation: item.explanation,
        reviewerRole: item.reviewerRole,
      })),
    };
  }

  function commitContradictionSelection(session: Session, handle: string, signal: AbortSignal) {
    const { owned, role, consent, access } = contradictionAuthority(session);
    const selection = owned.contradictionSelection;
    if (!selection || selection.handle !== handle) {
      throw new Error('ai_request_refused');
    }
    delete owned.contradictionSelection;
    if (selection.expiresAt <= now()
      || selection.review !== owned.contradictionReview
      || selection.review.original !== session.document
      || selection.epoch !== session.mutationEpoch
      || selection.review.consentId !== consent.id
      || !sameRoleBinding(selection.review.generatorRole, role)
      || !access.canInstall(session)) {
      throw new Error('ai_request_refused');
    }
    const before = session.document;
    const baseline = latestBaseline(before);
    const result = commitAiCandidate(
      before,
      selection.candidate,
      'contradiction_screening',
      consent,
      baseline ? snapshotDocument(before, baseline) : null,
      access.authoring,
    );
    if (!result.ok) throw new Error('ai_request_refused');
    const body = { ok: true, revision: result.document.revision.number, addedContradictionIds: selection.targetIds };
    if (!scan(body, 'browser_response') || !access.install(session, before, result.document, signal)) {
      throw new Error('ai_request_refused');
    }
    resetContradictions(owned);
    return body;
  }

  function resetVerification(session: Session, owned: SessionAiState | undefined): void {
    clearVerificationSelection(session);
    if (!owned) return;
    if (owned.verificationPreview) owned.previews.delete(owned.verificationPreview.handle);
    delete owned.verificationPreview;
    delete owned.verificationReview;
    delete owned.verificationChallenge;
  }

  function verificationAuthority(session: Session) {
    const owned = sessionStates.get(session);
    const role = bindings.generator;
    const consentId = owned?.grant?.record.id;
    if (!owned || !role || !consentId || !repairAccess || !current(role, probeScope) || !guardIdentifiers(session.document)) {
      throw new Error('ai_request_refused');
    }
    const consent = authority.requireConsent(consentId, role, sessionScope(session));
    const grant = consent.features.find(value => value.feature === 'verification' && value.roles.includes('generator'));
    if (!grant || !grant.dataClasses.includes('D1')) throw new Error('ai_request_refused');
    return { owned, role, consent, grant, access: repairAccess };
  }

  function projectionFields(projection: RecordProjection, scope: string, turn: Turn): OriginField[] {
    const fields: OriginField[] = [{ scope, origin: 'instruction', text: turn.system }];
    for (const finding of projection.wire.findings) {
      if (finding.message !== undefined) fields.push({ scope, origin: 'finding/' + finding.handle + '/message', text: finding.message });
      if (finding.nextAction !== undefined) fields.push({ scope, origin: 'finding/' + finding.handle + '/nextAction', text: finding.nextAction });
    }
    for (const entry of projection.entries) {
      for (const [field, text] of Object.entries(entry.record.fields)) {
        fields.push({ scope, origin: 'record/' + entry.ref.type + '/' + entry.ref.id + '/' + field, text });
      }
      for (const { location, text } of entry.quotes) {
        fields.push({ scope, origin: 'quote/' + location.attributionId + '/' + location.quoteIndex, text });
      }
    }
    return fields;
  }

  function prepareVerification(session: Session, input: z.infer<typeof verificationCommand>, gate: SessionGate) {
    const { owned, role, consent, grant, access } = verificationAuthority(session);
    const oldChallenge = owned.verificationChallenge;
    resetVerification(session, owned);
    if (new Set(input.optIns).size !== input.optIns.length || input.optIns.some(optIn =>
      !grant.optIns.includes(optIn) || !grant.dataClasses.includes('D3'))) throw new Error('ai_request_refused');
    const snapshot = freezeFindings(session.document, access.readinessInputs(session));
    let selectedFindings: string[];
    if (input.findingIdentities) {
      const resolved: string[] = [];
      const seen = new Set<string>();
      for (const id of input.findingIdentities) {
        if (id.snapshotDigest !== snapshot.digest) throw new Error('ai_request_refused');
        const idRefsDigest = digestCanonical(id.recordRefs);
        const match = snapshot.findings.find(f =>
          f.stage === id.stage
          && f.code === id.findingCode
          && (id.message === undefined || f.message === id.message)
          && (id.messageSha256 === undefined || sha256Text(f.message) === id.messageSha256)
          && (id.nextAction === undefined || f.nextAction === id.nextAction)
          && (id.nextActionSha256 === undefined || sha256Text(f.nextAction) === id.nextActionSha256)
          && f.occurrence === id.occurrenceIndex
          && digestCanonical(f.refs) === idRefsDigest,
        );
        if (!match || seen.has(match.handle)) throw new Error('ai_request_refused');
        seen.add(match.handle);
        resolved.push(match.handle);
      }
      selectedFindings = resolved;
    } else {
      selectedFindings = input.findingIds ?? [];
    }
    const request: ProjectionRequest = {
      feature: 'verification', dataClasses: grant.dataClasses, optIns: input.optIns, findings: snapshot, selectedFindings,
    };
    const projection = projectRecords(session.document, request);
    const turn = verificationTurn(projection);
    const bytes = serializeTurn(role.destination, turn, 'json_schema');
    if (bytes.length > A7_LIMITS.request.bodyBytes || scanSink({
      sink: 'provider_request', direction: 'outbound', role, content: bytes,
    }, registry).action !== 'allow') throw new Error('ai_request_refused');
    const scope = digestCanonical({ snapshot: snapshot.digest, consent: consent.id, generation: role.generation,
      wire: createHash('sha256').update(bytes).digest('hex') });
    const expiresAt = now() + A7_LIMITS.request.wallTimeMs;
    if (input.confirmationHandle && (oldChallenge?.handle !== input.confirmationHandle || oldChallenge.scope !== scope
      || oldChallenge.expiresAt <= now())) throw new Error('ai_request_refused');
    const exceptions = input.confirmationHandle ? oldChallenge?.matches ?? [] : [];
    const decision = scanPatterns(projectionFields(projection, scope, turn), exceptions, registry);
    if (decision.action === 'refuse') throw new Error('ai_request_refused');
    if (decision.action === 'confirm') {
      const handle = randomUUID();
      owned.verificationChallenge = { handle, scope, expiresAt, matches: decision.matches };
      return { ok: false, code: 'confirm_false_positive', confirmationHandle: handle,
        matches: decision.matches.map(({ origin, category }) => ({ origin, category })) };
    }
    const targets = projection.entries.filter(entry => entry.record.visibility === 'visible').map(entry => entry.ref);
    const rebuild = (live: Session) => {
      const latest = freezeFindings(live.document, access.readinessInputs(live));
      if (latest.digest !== snapshot.digest) throw new Error('ai_request_refused');
      const projected = projectRecords(live.document, { ...request, findings: latest });
      const next = verificationTurn(projected);
      if (scanPatterns(projectionFields(projected, scope, next), exceptions, registry).action !== 'allow') {
        throw new Error('ai_request_refused');
      }
      return next;
    };
    const preview = gate.previewSingleCall('verification', rebuild, targets, undefined, exceptions.length);
    owned.verificationPreview = { handle: preview.handle, snapshot, projection, request, consentId: consent.id, role, expiresAt };
    return { ok: true, preview, projection: projection.wire, recipient: role.destination, usedD3: projection.usedD3 };
  }

  async function dispatchVerification(session: Session, handle: string, digest: string, gate: SessionGate) {
    const { owned } = verificationAuthority(session);
    const staged = owned.verificationPreview;
    if (!staged || staged.handle !== handle || staged.expiresAt <= now()) throw new Error('ai_request_refused');
    const result = await gate.sendSingleCall('verification', handle, digest);
    if (!gate.isLive() || owned.verificationPreview !== staged) throw new Error('ai_request_refused');
    delete owned.verificationPreview;
    const failure = { ok: true, item: { allowed: false, code: 'invalid_verification_item' } } as const;
    if (result.kind !== 'ok' || (result.matchStatus !== 'matched' && result.matchStatus !== 'version_label')) return failure;
    const { text } = result;
    const pattern = scanPatterns([{ scope: digest, origin: 'model/verification', text }], [], registry);
    const item = pattern.action === 'allow' ? reviewVerification(staged.snapshot, staged.projection, JSON.parse(text)) : failure.item;
    gate.reportValidation('verification', item.allowed ? 'valid_feature' : 'invalid');
    if (!item.allowed) return failure;
    const review: VerificationReview = {
      id: randomUUID(), original: session.document, snapshot: staged.snapshot, projection: staged.projection, request: staged.request,
      item, consentId: staged.consentId, role: staged.role, matchStatus: result.matchStatus, requestDigest: digest, expiresAt: staged.expiresAt,
    };
    const citations = item.citations.map(({ handle: citationHandle, type, recipe }) => {
      const entry = staged.projection.entries.find(({ record }) => record.handle === citationHandle);
      const quote = entry?.quotes.find(({ location }) => recipe.quote?.attributionId === location.attributionId
        && recipe.quote.quoteIndex === location.quoteIndex);
      return {
        handle: citationHandle, type, role: recipe.role, visibility: recipe.visibility,
        text: quote?.text ?? recipe.fields.map(field => entry?.record.fields[field] ?? '').join('\n'),
      };
    });
    owned.verificationReview = review;
    return { ok: true, reviewId: review.id, item: { ...item, citations } };
  }

  function verificationSelectionContext(session: Session): Parameters<typeof previewVerificationSelection>[3] {
    const { access } = verificationAuthority(session);
    return {
      authoring: access.authoring,
      current(review) {
        const { consent, grant, owned, role } = verificationAuthority(session);
        if (!access.canInstall(session) || review !== owned.verificationReview || review.original !== session.document
          || review.expiresAt <= now() || review.consentId !== consent.id || !sameRoleBinding(review.role, role)) {
          throw new Error('ai_request_refused');
        }
        const snapshot = freezeFindings(session.document, access.readinessInputs(session));
        if (snapshot.digest !== review.snapshot.digest) throw new Error('ai_request_refused');
        const projection = projectRecords(session.document, { ...review.request, dataClasses: grant.dataClasses, findings: snapshot });
        const targets = projection.entries.filter(entry => entry.record.visibility === 'visible').map(entry => entry.ref);
        if (!allowsSavedConsentProjection(session.document, targets) || digestCanonical(projection) !== digestCanonical(review.projection)) {
          throw new Error('ai_request_refused');
        }
        return { consent, grant, projection };
      },
      allowsText(fields) {
        return scanPatterns(fields.map((text, index) => ({ scope: session.id, origin: 'operator/' + index, text })), [], registry).action === 'allow';
      },
      allowsEvidence(value) {
        return scanSink({ sink: 'evidence', direction: 'outbound', app: 'workbench',
          content: JSON.parse(JSON.stringify(value)) as unknown }, registry).action === 'allow';
      },
    };
  }

  function clearExternalSensitivityPreview(owned: SessionAiState): void {
    if (owned.externalSensitivityPreview) owned.previews.delete(owned.externalSensitivityPreview.handle);
    delete owned.externalSensitivityPreview;
    delete owned.externalSensitivityChallenge;
  }

  function resetExternalSensitivity(owned: SessionAiState | undefined): void {
    if (!owned) return;
    clearExternalSensitivityPreview(owned);
    delete owned.externalSensitivityReview;
  }

  function externalSensitivityAuthority(session: Session) {
    if (!localReleaseTriageEnabled) throw new Error('ai_request_refused');
    const { owned, role, scope, consent } = mappingAuthority(session);
    if (!owned || !guardIdentifiers(session.document)) throw new Error('ai_request_refused');
    // Unconditionally refuse remote endpoints pre-dispatch; nonForwardingConfirmed is an operator attestation, not proof of zero forwarding.
    if (role.destination.destinationClass !== 'local') throw new Error('ai_request_refused');
    const recipient = consent.recipients.find(candidate => sameRoleBinding(candidate.binding, role));
    if (recipient?.nonForwardingConfirmed !== true) throw new Error('ai_request_refused');
    const grant = consent.features.find(feature =>
      feature.feature === 'external_sensitivity_triage' && feature.roles.includes('generator'));
    if (!grant || !grant.dataClasses.includes('D2')) throw new Error('ai_request_refused');
    return { owned, role, scope, consent, grant };
  }

  function externalSensitivityFields(projection: ExternalSensitivityProjection, scope: string, turn: Turn): OriginField[] {
    const fields: OriginField[] = [{ scope, origin: 'instruction', text: turn.system }];
    for (const item of projection.wire.items) {
      for (const [field, text] of Object.entries(item.fields)) {
        fields.push({ scope, origin: `external/${item.externalAlias}/${field}`, text });
      }
    }
    return fields;
  }

  function prepareExternalSensitivity(
    session: Session,
    input: z.infer<typeof externalSensitivityCommand>,
    gate: SessionGate,
  ) {
    const { owned, role, scope: binding, consent, grant } = externalSensitivityAuthority(session);
    const oldChallenge = owned.externalSensitivityChallenge;
    clearExternalSensitivityPreview(owned);
    const baseline = session.document.history.baselines.find(entry => entry.id === input.baselineId);
    if (!baseline) throw new Error('ai_request_refused');
    const snapshot = snapshotDocument(session.document, baseline);
    if (!allowsSavedConsentProjection(snapshot, [])) throw new Error('ai_request_refused');
    const projection = projectExternalSensitivity(session.document, session.id, baseline.id, grant.dataClasses);
    if (projection.wire.items.length === 0) {
      return { ok: false, code: 'no_external_items' };
    }
    const turn = externalSensitivityTurn(projection);
    const bytes = serializeTurn(role.destination, turn, 'json_schema');
    if (bytes.length > A7_LIMITS.request.bodyBytes || scanSink({
      sink: 'provider_request', direction: 'outbound', role, content: bytes,
    }, registry).action !== 'allow') throw new Error('ai_request_refused');
    const scope = digestCanonical({
      binding,
      consent: consent.id,
      generation: role.generation,
      baselineId: projection.baselineId,
      audienceProjectionDigest: projection.audienceProjectionDigest,
      wire: createHash('sha256').update(bytes).digest('hex'),
    });
    const expiresAt = now() + A7_LIMITS.request.wallTimeMs;
    if (input.confirmationHandle && (oldChallenge?.handle !== input.confirmationHandle || oldChallenge.scope !== scope
      || oldChallenge.expiresAt <= now())) throw new Error('ai_request_refused');
    const exceptions = input.confirmationHandle ? oldChallenge?.matches ?? [] : [];
    const decision = scanPatterns(externalSensitivityFields(projection, scope, turn), exceptions, registry);
    if (decision.action === 'refuse') throw new Error('ai_request_refused');
    if (decision.action === 'confirm') {
      const handle = randomUUID();
      owned.externalSensitivityChallenge = { handle, scope, expiresAt, matches: decision.matches };
      return {
        ok: false,
        code: 'confirm_false_positive',
        confirmationHandle: handle,
        matches: decision.matches.map(({ origin, category }) => ({ origin, category })),
      };
    }
    const stillEligible = () => {
      try {
        const liveAuth = externalSensitivityAuthority(session);
        const liveBaseline = session.document.history.baselines.find(entry => entry.id === baseline.id);
        if (!liveBaseline) return false;
        const liveSnapshot = snapshotDocument(session.document, liveBaseline);
        return sameRoleBinding(liveAuth.role, role)
          && liveAuth.consent.id === consent.id
          && allowsSavedConsentProjection(liveSnapshot, []);
      } catch {
        return false;
      }
    };
    const rebuild = (live: Session) => {
      const liveAuth = externalSensitivityAuthority(live);
      const liveBaseline = live.document.history.baselines.find(entry => entry.id === baseline.id);
      if (!liveBaseline || !allowsSavedConsentProjection(snapshotDocument(live.document, liveBaseline), [])) {
        throw new Error('ai_request_refused');
      }
      const rebuilt = projectExternalSensitivity(live.document, live.id, baseline.id, liveAuth.grant.dataClasses);
      if (rebuilt.audienceProjectionDigest !== projection.audienceProjectionDigest) {
        throw new Error('ai_request_refused');
      }
      const rebuiltTurn = externalSensitivityTurn(rebuilt);
      if (scanPatterns(externalSensitivityFields(rebuilt, scope, rebuiltTurn), exceptions, registry).action !== 'allow') {
        throw new Error('ai_request_refused');
      }
      return rebuiltTurn;
    };
    const targets: RecordRef[] = projection.targets.map(({ recordType, recordId }) => ({ type: recordType, id: recordId }));
    const preview = gate.previewSingleCall('external_sensitivity_triage', rebuild, targets, stillEligible, exceptions.length);
    owned.externalSensitivityPreview = {
      handle: preview.handle,
      sessionId: session.id,
      baselineId: projection.baselineId,
      projection,
      consentId: consent.id,
      role,
      expiresAt,
    };
    return {
      ok: true,
      preview,
      baselineId: projection.baselineId,
      baselineRef: projection.baselineRef,
      audienceProjectionDigest: projection.audienceProjectionDigest,
      itemCount: projection.wire.items.length,
      usedD3: projection.usedD3,
      recipient: role.destination,
      localAttestationNotice: LOCAL_ATTESTATION_NOTICE,
    };
  }

  async function dispatchExternalSensitivity(session: Session, handle: string, digest: string, gate: SessionGate) {
    const { owned } = externalSensitivityAuthority(session);
    const staged = owned.externalSensitivityPreview;
    if (!staged || staged.handle !== handle || staged.sessionId !== session.id || staged.expiresAt <= now()) {
      throw new Error('ai_request_refused');
    }
    const result = await gate.sendSingleCall('external_sensitivity_triage', handle, digest);
    if (!gate.isLive() || owned.externalSensitivityPreview !== staged || staged.expiresAt <= now()) {
      throw new Error('ai_request_refused');
    }
    delete owned.externalSensitivityPreview;
    const { role, consent, grant } = externalSensitivityAuthority(session);
    if (consent.id !== staged.consentId || !sameRoleBinding(role, staged.role)) {
      throw new Error('ai_request_refused');
    }
    const rechecked = projectExternalSensitivity(session.document, session.id, staged.baselineId, grant.dataClasses);
    if (rechecked.audienceProjectionDigest !== staged.projection.audienceProjectionDigest) {
      throw new Error('ai_request_refused');
    }
    const invalidResult = { ok: true, review: { allowed: false, code: 'invalid_external_sensitivity_result' } } as const;
    if (result.kind !== 'ok' || (result.matchStatus !== 'matched' && result.matchStatus !== 'version_label')
      || scanPatterns([{ scope: digest, origin: 'model/external_sensitivity_triage', text: result.text }], [], registry).action !== 'allow') {
      gate.reportValidation('external_sensitivity_triage', 'invalid');
      return invalidResult;
    }
    let parsedRaw: unknown;
    try {
      parsedRaw = JSON.parse(result.text);
    } catch {
      gate.reportValidation('external_sensitivity_triage', 'invalid');
      return invalidResult;
    }
    const review = reviewExternalSensitivity(staged.projection, parsedRaw);
    gate.reportValidation('external_sensitivity_triage', review.allowed ? 'valid_feature' : 'invalid');
    if (!review.allowed) return invalidResult;
    const stored: ExternalSensitivityStoredReview = Object.freeze({
      id: randomUUID(),
      sessionId: session.id,
      epoch: session.mutationEpoch,
      replacementGeneration: generation?.(session.id) ?? 0,
      baselineId: staged.projection.baselineId,
      audienceProjectionDigest: staged.projection.audienceProjectionDigest,
      findings: review.findings,
      targets: staged.projection.targets,
    });
    owned.externalSensitivityReview = stored;
    // Never echo raw sessionId in JSON bodies (SecretRegistry allows sessionId only in headers, path, or body.session.sessionId).
    const findings = review.findings.map(({ sessionId: _sessionId, ...finding }) => ({
      ...finding,
      sessionHandle: owned.engagementHandle,
    }));
    return {
      ok: true,
      reviewId: stored.id,
      review: {
        allowed: true,
        status: review.status,
        message: review.message,
        sessionHandle: owned.engagementHandle,
        baselineId: review.baselineId,
        baselineRef: review.baselineRef,
        audienceProjectionDigest: review.audienceProjectionDigest,
        findings,
      },
    };
  }

  function makeSinglePreview(
    session: Session, owned: SessionAiState, feature: SingleFeature, rebuild: SinglePreview['rebuild'],
    targets: readonly RecordRef[], stillEligible?: () => boolean, exceptionCount?: number,
  ): PreviewHandle {
    const role = bindings.generator;
    const record = owned.grant?.record;
    if (!record || !role || !current(role, probeScope) || !guardIdentifiers(session.document)
      || !allowsSavedConsentProjection(session.document, targets)) throw new Error('ai_request_refused');
    const scope = sessionScope(session);
    const active = authority.requireConsent(record.id, role, scope);
    if (!active.features.some(grant => grant.feature === feature)) throw new Error('ai_request_refused');
    if (feature === 'external_sensitivity_triage') {
      const recipient = active.recipients.find(candidate => sameRoleBinding(candidate.binding, role));
      if (!localReleaseTriageEnabled || role.destination.destinationClass !== 'local' || recipient?.nonForwardingConfirmed !== true) {
        throw new Error('ai_request_refused');
      }
    }
    const time = now();
    let previousMappingPreview: string | undefined;
    for (const [handle, staged] of owned.previews) {
      if (staged.binding.expiresAt <= time) owned.previews.delete(handle);
      else if (feature === 'mapping' && staged.binding.feature === 'mapping') previousMappingPreview = handle;
    }
    if (previousMappingPreview === undefined && owned.previews.size >= A7_LIMITS.launch.requests) throw new Error('ai_request_refused');
    const turn = rebuild(session);
    const bytes = serializeTurn(role.destination, turn, 'json_schema');
    if (scanSink({
      sink: 'provider_request', direction: 'outbound', role, content: bytes,
    }, registry).action !== 'allow') throw new Error('ai_request_refused');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const preview = Object.freeze({ handle: randomUUID(), body: bytes.toString('utf8'), sha256 });
    if (previousMappingPreview !== undefined) owned.previews.delete(previousMappingPreview);
    owned.previews.set(preview.handle, {
      preview, rebuild, stillEligible, targets: targets.map(({ type, id }) => ({ type, id })), binding: {
        kind: 'single', feature, scope, consentId: record.id, role, sha256,
        expiresAt: time + A7_LIMITS.request.wallTimeMs, maxOutputTokens: turn.maxOutputTokens,
        ...(exceptionCount ? { exceptionCount } : {}),
      },
    });
    return preview;
  }

  function sendSinglePreview(
    session: Session, owned: SessionAiState, staged: SinglePreview, live: () => boolean, signal: AbortSignal,
  ): Promise<GatewayReply> {
    const { binding, preview } = staged;
    const { role, scope, consentId } = binding;
    const isCurrent = () => live() && current(role, probeScope) && owned.grant?.record.id === consentId
      && session.document.revision.number === scope.revision && session.document.engagementId === scope.engagementId
      && session.mutationEpoch === scope.epoch && generation?.(session.id) === scope.replacementGeneration
      && guardIdentifiers(session.document) && (staged.stillEligible?.() ?? true)
      && (binding.feature !== 'external_sensitivity_triage'
        || (localReleaseTriageEnabled && role.destination.destinationClass === 'local'));
    if (!isCurrent() || now() >= binding.expiresAt || !allowsSavedConsentProjection(session.document, staged.targets)) {
      throw new Error('ai_request_refused');
    }
    const turn = staged.rebuild(session);
    const bytes = serializeTurn(role.destination, turn, 'json_schema');
    const dispatchState = createDispatch({
      ...dispatchDeps,
      live: {
        current: candidate => candidate.kind === 'single' && candidate.scope.app === 'workbench'
          && candidate.sha256 === binding.sha256 && isCurrent(),
        rebuild: () => bytes,
        turn: () => turn,
        deadline: () => session.lastActivity + IDLE_MS,
        disabled: () => disposed || !enabled,
      },
      logContext: () => ({ scope: owned.logScope, engagementHandle: owned.engagementHandle }),
    });
    const receipt = receipts.mint(binding, Buffer.from(preview.body, 'utf8'));
    return send(receipt.handle, dispatchState, signal).finally(() => receipts.discardPreview(receipt.handle));
  }

  async function dispatchSession(
    request: AuthenticatedRequest, route: GuardedRoute, command: unknown, requestSignal: AbortSignal,
  ): Promise<AiResponse> {
    const { session, epoch, fence, uploadRequest, replacementGeneration } = route;
    const handler = actions.get(route.action);
    const owned = session && sessionStates.get(session);
    if (!session || !fence || !owned || !enqueue || (uploadRequest ? command !== uploadRequest || replacementGeneration === undefined : scanSink({
      sink: 'local_request', direction: 'inbound', app: 'workbench', content: command,
    }, registry).action !== 'allow')) return refused;
    const queue = enqueue;
    const grantSignal = (handler || intakeActions.has(route.action)) && owned.grant?.controller.signal;
    const signal = AbortSignal.any([shutdown.signal, fence, requestSignal, ...(grantSignal ? [grantSignal] : [])]);
    let document = route.document;
    const matches = (live: Session) => !signal.aborted && live.mutationEpoch === epoch && live.document === document
      && (replacementGeneration === undefined || replacementGeneration === (generation?.(live.id) ?? 0));
    const isLive = () => {
      const current = launch.store.withLive(session, matches);
      return current.ok && current.value;
    };
    const group = newSettlementGroup();
    const steps = new Map<Capability, SettlementGroup>();
    const inAction = () => group.active && settlements.getStore() === group && isLive();
    const gate: SessionGate = Object.freeze({
      signal,
      isLive,
      transition<T>(apply: (live: Session) => T): Promise<T> {
        return queue(session.id, () => {
          const installed = launch.store.withLive(session, live => {
            if (!group.active || !matches(live)) throw new Error('ai_request_refused');
            const value = apply(live);
            if (value instanceof Promise) throw new Error('async_ai_transition');
            document = live.document;
            return value;
          }, true);
          if (!installed.ok) throw new Error('ai_request_refused');
          return installed.value;
        });
      },
      previewSingleCall(feature, rebuild, targets, stillEligible, exceptionCount) {
        if (!inAction()) throw new Error('ai_request_refused');
        return makeSinglePreview(session, owned, feature, rebuild, targets, stillEligible, exceptionCount);
      },
      async sendSingleCall(feature, handle, sha256) {
        if (!inAction() || steps.has(feature)) throw new Error('ai_request_refused');
        const staged = owned.previews.get(handle);
        if (!staged || staged.binding.feature !== feature || staged.preview.sha256 !== sha256) throw new Error('ai_request_refused');
        owned.previews.delete(handle);
        const step = newSettlementGroup();
        steps.set(feature, step);
        try {
          const reply = await settlements.run(step, () => sendSinglePreview(session, owned, staged, isLive, signal));
          if (!step.attempts.length) steps.delete(feature);
          return reply;
        } catch (cause) {
          step.active = false;
          steps.delete(feature);
          throw cause;
        }
      },
      reportValidation(capability, validation) {
        const step = steps.get(capability);
        if (!inAction() || !step || (validation !== 'valid_feature' && validation !== 'invalid')
          || (validation === 'valid_feature' && !step.attempts.some(attempt => attempt.outcome === 'ok'))) {
          throw new Error('ai_validation_refused');
        }
        settlements.run(step, () => report(step, capability, validation));
        step.active = false;
        steps.delete(capability);
      },
    });
    if (!isLive()) return refused;
    return settlements.run(group, async () => {
      try {
        if (uploadRequest && replacementGeneration !== undefined) {
          // Local staging is separate from the consent-bound manifest and provider dispatch.
          try {
            const staged = await stageGuardedUpload(uploadRequest, session, {
              generation: replacementGeneration, signal, isLive, transition: gate.transition, parser: uploadParser,
            });
            const accepted = staged.members.filter(member => member.ok).length;
            return { status: 200, body: { ok: true, uploadId: staged.uploadId, accepted, refused: staged.members.length - accepted } };
          } catch (error) {
            return error instanceof UploadRefusal ? { status: error.status, body: { ok: false, error: error.message } } : refused;
          }
        }
        if (route.action === 'consent') return await gate.transition(live => handleConsent(live, owned, command));
        if (route.action === 'activity/download') {
          if (!emptyCommand.safeParse(command).success) return invalid;
          return { status: 200, body: { ok: true, data: downloadActivity(activity, owned.logScope).toString('base64') } };
        }
        if (route.action === 'repairs/preview') return await gate.transition(live => prepareRepair(live, owned, command));
        if (route.action === 'repairs/commit') return await gate.transition(live => commitRepair(live, owned, command, signal));
        if (intakeActions.has(route.action)) {
          return await gate.transition(live => {
            const body = handleIntakeAction(route.action, live, command, intakeContext(live));
            if (route.action === 'uploads/remove' && body.ok) {
              return { status: 200, body: { ...body, discardedQuestionAnswers: discardQuestionsWithRemovedSources(live, owned) } };
            }
            if (body.ok) return { status: 200, body };
            return route.action.startsWith('manifest/') ? { status: 403, body } : refused;
          });
        }
        if (!handler) return refused;
        const body = await handler(request, session, command, gate);
        // A later revocation cannot undo a mapping install that already passed
        // the final store check. Its acknowledgement contains only the revision.
        const installed = (route.action === 'mapping/accept' || route.action === 'selection/commit'
          || route.action === 'verification/selection/commit'
          || route.action === 'contradictions/selection/commit' || route.action === 'link-rank/commit') && document !== route.document;
        return installed || isLive() ? { status: 200, body } : refused;
      } finally {
        group.active = false;
        for (const step of steps.values()) step.active = false;
      }
    });
  }

  const host: WorkbenchAiHost = {
    aiAvailable,
    discoveryTriageTrialEnabled,
    contradictionScreenAvailable: contradictionScreenEnabled,
    lexicalLinkRankerEnabled,
    aiLinkRankerEnabled,
    localReleaseTriageEnabled,
    selectScreenAdapter(run) {
      const adapter = screenAdapters.get(run);
      if (!adapter) throw new Error('ai_request_refused');
      return adapter;
    },
    hasRoute: path => matchRoute(path) !== undefined,
    guardAiRequest(request) {
      const route = matchRoute(request.url ?? '');
      if (!ownsGuardedAiTransport(request, host) || request.method !== 'POST' || !route
        || request.headers['x-workbench-token'] !== launch.launchToken) throw new Error('ai_request_refused');
      const guardedRoute: GuardedRoute = { ...route };
      if (route.sessionId) {
        const header = request.headers['x-workbench-epoch'];
        const session = launch.store.getLive(route.sessionId);
        if (!session || request.headers['x-workbench-session'] !== route.sessionId
          || typeof header !== 'string' || header !== String(session.mutationEpoch)) throw new Error('ai_request_refused');
        let owned = sessionStates.get(session);
        if (!owned) {
          owned = {
            logScope: { kind: 'session', app: 'workbench', launchId: owner, sessionId: session.id, lifetimeId: randomUUID() },
            engagementHandle: randomUUID(), fence: new AbortController(), previews: new Map(), repairs: new Map(),
          };
          sessionStates.set(session, owned);
        }
        Object.assign(guardedRoute, { session, epoch: session.mutationEpoch, document: session.document, fence: owned.fence.signal });
        if (route.action === 'uploads') {
          guardedRoute.uploadRequest = request;
          guardedRoute.replacementGeneration = generation?.(session.id) ?? 0;
        }
      }
      const guard = Object.freeze({}) as AuthenticatedRequest;
      guarded.set(guard, guardedRoute);
      return guard;
    },
    async handleAiRequest(request, command, requestSignal = shutdown.signal) {
      const route = guarded.get(request);
      guarded.delete(request);
      if (!route) return refused;
      try {
        await initial;
        if (disposed || requestSignal.aborted) return refused;
        const result = route.sessionId
          ? await dispatchSession(request, route, command, requestSignal)
          : await dispatch(route.action, command);
        if (disposed || requestSignal.aborted) return refused;
        return scan(result.body, 'browser_response') ? result : { status: 403, body: { ok: false } };
      } catch {
        return scan(refused.body, 'browser_response') ? refused : { status: 403, body: { ok: false } };
      }
    },
    bindSessionQueue(store, queue, readGeneration, repairs) {
      if (disposed || enqueue || store !== launch.store) throw new Error('ai_session_queue_refused');
      enqueue = queue;
      generation = readGeneration;
      repairAccess = repairs;
      mappingWriter = createMappingWriter({
        authoring: repairs.authoring, registry, readConsent: session => mappingAuthority(session).consent,
        canInstall: repairs.canInstall,
        allowsEvidence: value => scanSink({ sink: 'evidence', direction: 'outbound', app: 'workbench', content: value }, registry).action === 'allow',
      });
    },
    registerSessionCredentials(session, cleanupToken) {
      if (disposed || !launch.diagnosticsSafe || launch.store.getLive(session.id) !== session) {
        throw new Error('ai_session_registration_refused');
      }
      registry.registerLocal('session', session.id, session.id);
      registry.registerLocal('cleanup', cleanupToken, session.id);
      registeredSessions.add(session);
    },
    releaseSession(session) {
      if (!registeredSessions.delete(session)) return;
      host.replaceDocument(session);
      registry.revokeLocal(session.id);
    },
    withCheckScope: (scope, run) => checkFailures.run(scope, run),
    refuseCheck,
    allowsWorkbenchSink(message) {
      try {
        if (!launch.diagnosticsSafe || disposed) return refuseCheck('host_unavailable');
        return scanSink({ ...message, app: 'workbench' }, registry).action === 'allow';
      } catch { return refuseCheck('scanner_exception'); }
    },
    describeDraft(document) {
      const issues = checkConsistency(document);
      let classification: ReturnType<typeof classifyRecords> | undefined;
      const classify = () => classification ??= classifyRecords(document);
      const aiMappingAttributions = document.evidence.flatMap(row => {
        if (aiEvidenceKind(row) !== 'attribution' || row.status !== 'active') return [];
        try {
          const attribution = decodeAttribution(row);
          if (attribution.feature !== 'mapping') return [];
          const { sourcePath, targetPath, reviewerRole, requestDigest } = decodeMappingStatement(row.statement);
          return attribution.requestDigest === requestDigest ? [{ sourcePath, targetPath, reviewerRole }] : [];
        } catch {
          return [];
        }
      });
      const aiDiscoveryAttributions = document.evidence.flatMap(row => {
        if (aiEvidenceKind(row) !== 'attribution' || row.status !== 'active') return [];
        try {
          const provenance = decodeAttribution(row);
          if (provenance.feature !== 'discovery') return [];
          const { kind, citations, sources, reviewerRole, contradiction, edited } = decodeDiscoveryStatement(row.statement);
          return [{
            kind, citations, sources, reviewerRole, edited, generator: provenance.generator, screener: provenance.screener,
            ...(contradiction ? { explanation: contradiction.explanation } : {}),
          }];
        } catch {
          return [];
        }
      });
      const aiQuestionAttributions = document.evidence.flatMap(row => {
        if (aiEvidenceKind(row) !== 'attribution' || row.status !== 'active') return [];
        try {
          const provenance = decodeAttribution(row);
          if (provenance.feature !== 'qa' || provenance.target.type !== 'follow_up') return [];
          const { citations, passages, context, requestDigest, usedD3 } = decodeQuestionStatement(row.statement);
          if (requestDigest !== provenance.requestDigest || usedD3 !== provenance.usedD3) return [];
          const displayedCitations = citations.map(citation => {
            const state = compareCitation(document, citation, classify);
            if (state === 'unchanged') return citation;
            const warning = attributionLabel({ kind: state === 'changed' ? 'citation_changed' : 'citation_missing',
              source: citation.ref, target: provenance.target, attribution: { type: 'evidence', id: row.id } }, 'workbench');
            return { ...citation, warning };
          });
          return [{ target: provenance.target, citations: displayedCitations, passages, context, generator: provenance.generator }];
        } catch {
          return [];
        }
      });
      let aiQuestionClassification: { allPrivate: true } | { privateIds: string[] } | { publicIds: string[] } | undefined;
      if (aiAvailable) {
        const activeQuestions = document.discovery.questions.filter(
          question => question.status === 'active' && question.text.trim() !== '',
        );
        if (activeQuestions.length === 0) {
          aiQuestionClassification = { privateIds: [] };
        } else {
          const privateIds: string[] = [];
          const publicIds: string[] = [];
          for (const question of activeQuestions) {
            const { tier } = classify().lookup({ type: 'question', id: question.id }, 'text');
            if (tier === 'D1' || tier === 'D2') publicIds.push(question.id);
            else privateIds.push(question.id);
          }
          if (publicIds.length === 0) {
            aiQuestionClassification = { allPrivate: true };
          } else if (privateIds.length <= publicIds.length) {
            aiQuestionClassification = { privateIds };
          } else {
            aiQuestionClassification = { publicIds };
          }
        }
      }
      const aiContradictionAttributions = document.evidence.flatMap(row => {
        if (aiEvidenceKind(row) !== 'attribution' || row.status !== 'active') return [];
        try {
          const provenance = decodeAttribution(row);
          if (provenance.feature !== 'contradiction_screening' || provenance.target.type !== 'contradiction') return [];
          const {
            question, questionId: legacyQuestionId, responses, reviewerRole, explanation, rubricVersion, requestDigest, usedD3,
          } = decodeContradictionStatement(row.statement);
          if (requestDigest !== provenance.requestDigest || usedD3 !== provenance.usedD3) return [];
          const questionId = question?.id
            ?? legacyQuestionId
            ?? document.discovery.contradictions.find(item => item.id === provenance.target.id)?.questionId
            ?? null;
          return [{
            target: provenance.target,
            questionId,
            responseIds: [responses[0].id, responses[1].id],
            reviewerRole,
            explanation,
            rubricVersion,
            generator: provenance.generator,
            screener: provenance.screener,
          }];
        } catch {
          return [];
        }
      });
      const aiLinkRankingAttributions = document.evidence.flatMap(row => {
        if (aiEvidenceKind(row) !== 'attribution' || row.status !== 'active') return [];
        try {
          const provenance = decodeAttribution(row);
          if (provenance.feature !== 'link_ranking') return [];
          const { relation, sourceRef, targetRef, reviewerRole, requestDigest } = decodeLinkRankingStatement(row.statement);
          if (requestDigest !== provenance.requestDigest
            || sourceRef.type !== provenance.target.type || sourceRef.id !== provenance.target.id) return [];
          return [{
            relation, sourceRef, targetRef, reviewerRole,
            generator: provenance.generator, screener: provenance.screener,
          }];
        } catch {
          return [];
        }
      });
      return {
        aiIdentifiersEligible: guardIdentifiers(document),
        ...(aiQuestionClassification ? { aiQuestionClassification } : {}),
        aiMappingAttributions,
        aiDiscoveryAttributions,
        aiQuestionAttributions,
        aiContradictionAttributions,
        aiLinkRankingAttributions,
        aiEvidenceWarnings: issues.map(issue => ({
          kind: issue.kind, attribution: issue.attribution, target: issue.target, label: attributionLabel(issue, 'workbench'),
        })),
      };
    },
    editDraft,
    commitOrdinaryCandidate: (before, candidate, authoring) =>
      commitAiCandidate(before, candidate, 'ordinary', null, null, authoring),
    draftBlock: document => consistencyBlockCode(checkConsistency(document)),
    baselineBlock: baseline => consistencyBlockCode(checkInternalBaseline(baseline)),
    allowsExternalSnapshot: document => allowsSavedConsentProjection(document, []),
    blockedExternalBaselines: document =>
      localReleaseTriageEnabled ? blockedExternalBaselinesForDocument(document) : [],
    externalRefreezeRequired: (document, baselineId) =>
      blockedExternalBaselinesForDocument(document).includes(baselineId),
    resolveExternalSensitivityKeepPrivate(session, binding) {
      if (!localReleaseTriageEnabled) return { ok: false, code: 'triage_finding_stale' };
      const review = sessionStates.get(session)?.externalSensitivityReview;
      if (!review || review.sessionId !== session.id || binding.sessionId !== session.id
        || review.epoch !== session.mutationEpoch
        || review.replacementGeneration !== (generation?.(session.id) ?? 0)
        || review.baselineId !== binding.baselineId
        || review.audienceProjectionDigest !== binding.audienceProjectionDigest) {
        return { ok: false, code: 'triage_finding_stale' };
      }
      const matchedFindings = review.findings.filter(finding =>
        finding.sessionId === binding.sessionId
        && finding.baselineId === binding.baselineId
        && finding.audienceProjectionDigest === binding.audienceProjectionDigest
        && finding.externalAlias === binding.externalAlias);
      if (matchedFindings.length === 0) return { ok: false, code: 'triage_finding_stale' };
      const verifiedTarget = review.targets.find(target => target.externalAlias === binding.externalAlias);
      if (!verifiedTarget) return { ok: false, code: 'triage_finding_stale' };
      const flaggedFields = [...new Set(matchedFindings.map(finding => finding.field))];
      const resolved = resolveKeepPrivateTarget(
        session.document,
        binding.baselineId,
        binding.audienceProjectionDigest,
        binding.externalAlias,
        flaggedFields,
      );
      if (resolved.ok === false) return resolved;
      if (resolved.recordType !== verifiedTarget.recordType || resolved.recordId !== verifiedTarget.recordId) {
        return { ok: false, code: 'triage_finding_stale' };
      }
      return resolved;
    },
    fenceSession(session) {
      delete session.intakeManifest;
      const owned = sessionStates.get(session);
      if (!owned) return;
      owned.fence.abort();
      owned.fence = new AbortController();
      dropDiscovery(session, owned);
      if (owned.grant) authority.revokeConsent(owned.grant.record.scope);
      owned.previews.clear();
      owned.repairs.clear();
      resetVerification(session, owned);
      resetQuestions(session, owned);
      resetContradictions(owned);
      resetLinkRanking(owned);
      resetExternalSensitivity(owned);
    },
    replaceDocument(session) {
      delete session.intakeManifest;
      discardStage(session);
      const owned = sessionStates.get(session);
      if (!owned) return;
      sessionStates.delete(session);
      owned.fence.abort();
      dropDiscovery(session, owned);
      if (owned.grant) authority.revokeConsent(owned.grant.record.scope);
      owned.previews.clear();
      owned.repairs.clear();
      resetVerification(session, owned);
      resetQuestions(session, owned);
      resetContradictions(owned);
      resetLinkRanking(owned);
      resetExternalSensitivity(owned);
      dropSessionLog(activity, owned.logScope);
    },
    registerSessionAction(name, handler) {
      if (disposed || actionName.exec(name)?.[0] !== name || reservedActions.has(name) || actions.has(name)) {
        throw new Error('ai_action_registration_refused');
      }
      actions.set(name, handler);
    },
    dispose() {
      disposed = true;
      enabled = false;
      shutdown.abort();
      for (const role of roleNames) setRole(role, undefined);
      unsubscribe();
      registry.revokeLocal('workbench');
      receipts.dispose();
    },
  };
  return Object.freeze(host);
}
