import { createCollaborationCore } from '../../../../src/blueprint/collaboration';
import { createAuditLog, verifyAuditChain, type AuditEvent } from '../../../../src/blueprint/collaboration/audit';
import { bridgeSelectionBatch, type LocalPair } from '../../../../src/blueprint/collaboration/bridgeCandidate';
import type { RehearsalEnvelope, Refusal, Result } from '../../../../src/blueprint/collaboration/contracts';
import { contributionToResponseEdit } from '../../../../src/blueprint/collaboration/contributions';
import type { EngagementExport, ParticipantExport } from '../../../../src/blueprint/collaboration/exports';
import { assembleCollaborationCore } from '../../../../src/blueprint/collaboration/facade';
import { hmacHasher, SyntheticIdentityProvider } from '../../../../src/blueprint/collaboration/ports';
import { InMemoryCollaborationStore, type RetentionCheckpoint } from '../../../../src/blueprint/collaboration/store';
import { applyEdit, commitMutation, type AuthoringDeps, type EngagementEdit } from '../../../../src/blueprint/engagement/authoring';
import { ACCEPTANCE_LABEL, coveredContent, PACKAGE_GENERATION_VERSION } from '../../../../src/blueprint/engagement/baselines';
import { CANONICALIZATION_VERSION, digestCanonical } from '../../../../src/blueprint/engagement/canonical';
import type { BaselineRecord, EngagementDocument } from '../../../../src/blueprint/engagement/document';
import { projectBaseline } from '../../../../src/blueprint/engagement/packages/projection';
import { hex, syntheticEngagement, T0 } from '../engagement/fixtures';
import { copyPolicy, counterRandom, fixedClock, TEST_KEY } from './fixtures';

export type PhaseName = 'registration' | 'contribution' | 'acceptance' | 'close_and_hold' | 'retention' | 'retirement';

export interface ScenarioEvent {
  action: AuditEvent['action'];
  actorAlias: string;
  targetAlias: string;
  outcome: AuditEvent['outcome'];
  count: number | null;
}

export interface ScenarioPhase {
  phase: PhaseName;
  count: number;
  events: readonly ScenarioEvent[];
}

export type ScenarioOutput =
  | { phase: 'contribution'; kind: 'promotion_edit'; envelope: RehearsalEnvelope<EngagementEdit> }
  | { phase: 'acceptance'; kind: 'candidate_pair'; envelope: RehearsalEnvelope<LocalPair> }
  | { phase: 'close_and_hold'; kind: 'engagement_export'; envelope: RehearsalEnvelope<EngagementExport> }
  | { phase: 'retention'; kind: 'participant_export'; envelope: RehearsalEnvelope<ParticipantExport> };

export interface ScenarioReport {
  phases: readonly ScenarioPhase[];
  publicationDigests: readonly string[];
  checkpoints: readonly RetentionCheckpoint[];
  heads: readonly { segmentId: string; count: number; headDigest: string }[];
  refusals: readonly { action: string; code: Refusal }[];
  reserves: { global: number; destination: number; markers: number };
  p2Outputs: readonly ScenarioOutput[];
}

const engagementRef = 'eng_aaaaaaaaaaaa';
const dayMs = 86_400_000;
const closeAt = Date.parse('2026-09-16T12:00:00.000Z');
const expiry = Date.parse('2032-09-16T12:00:00.000Z');
const adminId = 'prn_0000000000000001';
const adminAssertion = { synthetic: true, kind: 'internal', identifier: 'admin@example.test' } as const;

function success<T>(result: Result<T>): T {
  if (result.ok === false) throw new Error('rehearsal operation refused: ' + result.code);
  return result.value;
}

function pinBaseline(doc: EngagementDocument, externalRef: string, deps: AuthoringDeps): { document: EngagementDocument; baseline: BaselineRecord } {
  const content = structuredClone(coveredContent(doc));
  const baseline: BaselineRecord = { id: deps.newId('bl'), externalRef, createdAt: deps.now(), profile: doc.context.profile,
    packageGenerationVersion: PACKAGE_GENERATION_VERSION, canonicalizationVersion: CANONICALIZATION_VERSION,
    digest: digestCanonical(content), coveredContent: content };
  const candidate = structuredClone(doc);
  candidate.history.baselines.push(baseline);
  const edit = commitMutation(doc, candidate, deps);
  if (edit.ok === false) throw new Error('cannot construct pinned synthetic baseline: ' + edit.code);
  return { document: edit.document, baseline };
}

export function runRehearsal(): RehearsalEnvelope<ScenarioReport> {
  const policy = copyPolicy();
  const random = counterRandom();
  const clock = fixedClock(Date.parse(T0));
  const hasher = hmacHasher(TEST_KEY);
  const store = new InMemoryCollaborationStore(createAuditLog(policy, random));
  const identity = new SyntheticIdentityProvider(hasher, random, () => store.readIdentitySnapshot());
  const core = assembleCollaborationCore({ clock, random, hasher, identity, deploymentAdmins: [adminId] }, policy, store);
  const record = success(core.registerEngagement(adminAssertion, {
    engagementRef, plannedClose: '2026-09-20', retentionClass: 'ordinary', requiredResidency: 'synthetic-region',
  }));
  const admin = success(identity.verify(adminAssertion)).principal;
  const phases: ScenarioPhase[] = [];
  const p2Outputs: ScenarioOutput[] = [];
  const refusals: ScenarioReport['refusals'][number][] = [];
  const positions = new Map<string, number>();
  let nextId = 700;
  const deps: AuthoringDeps = { newId: prefix => `${prefix}_${hex(nextId++)}`, now: () => new Date(clock.now()).toISOString() };
  const at = (time: number) => clock.advance(time - clock.now());
  function capture(phase: PhaseName) {
    const { audit } = store.readSnapshot();
    const events: ScenarioEvent[] = [];
    for (const id of [...audit.deploymentSegments().map(segment => segment.id), record.registrationId]) {
      const chain = audit.readSegment(id);
      if (!verifyAuditChain(chain, audit.checkpoint(id).headDigest).matchesExpectedHead) throw new Error('rehearsal audit mismatch');
      for (const row of chain.slice(positions.get(id) ?? 0)) {
        events.push({ action: row.action, actorAlias: row.actorRef, targetAlias: row.targetRef, outcome: row.outcome, count: row.count ?? null });
      }
      positions.set(id, chain.length);
    }
    phases.push({ phase, count: events.length, events });
  }
  function refused(action: string, result: Result<unknown>, expected: Refusal) {
    if (result.ok === true || result.code !== expected) throw new Error('unexpected rehearsal result for ' + action);
    refusals.push({ action, code: result.code });
  }
  function enroll(name: string, role: 'customer_reviewer' | 'customer_contributor') {
    const assertion = { synthetic: true, kind: 'customer', identifier: name + '@example.test' } as const;
    const invitation = success(core.issueInvitation(admin, { engagementRef, role, identifier: assertion.identifier }));
    const grant = success(core.redeemInvitation(invitation.token, assertion));
    return { grant, actor: success(identity.verify(assertion)).principal };
  }
  const reviewer = enroll('rehearsal-reviewer', 'customer_reviewer');
  const contributor = enroll('rehearsal-contributor', 'customer_contributor');
  capture('registration');

  const sample = syntheticEngagement();
  sample.delivery.commercialInputs = { disposition: 'deferred' };
  const first = pinBaseline(sample, 'x-aaaaaaaaaaaa', deps);
  const originalPublication = success(core.publishProjection(admin, engagementRef, projectBaseline(first.baseline, 'external_review')));
  success(core.addPublicationToGrant(admin, reviewer.grant.grantId, originalPublication.publicationId));
  success(core.addPublicationToGrant(admin, contributor.grant.grantId, originalPublication.publicationId));
  const request = success(core.openRequest(admin, { engagementRef, publicationId: originalPublication.publicationId,
    prompt: 'Provide a synthetic description of the source record', recipientGrantIds: [contributor.grant.grantId], closesAt: clock.now() + dayMs }));
  const submitted = success(core.submitContribution(contributor.actor, request.requestId, 'The synthetic order key is assigned in the storefront.'));
  const stored = success(core.prepareContributionPromotion(admin, submitted.contributionId));
  const question = first.document.discovery.questions[0];
  if (!question) throw new Error('rehearsal question missing');
  const promotion = success(contributionToResponseEdit(stored, { questionId: question.id, recordedByRole: 'engagement_lead' }));
  const promoted = applyEdit(structuredClone(first.document), first.document.revision.number, promotion.payload, deps);
  if (promoted.ok === false) throw new Error('synthetic promotion did not apply: ' + promoted.code);
  success(core.markPromoted(admin, submitted.contributionId));
  p2Outputs.push({ phase: 'contribution', kind: 'promotion_edit', envelope: promotion });
  capture('contribution');

  const second = pinBaseline(promoted.document, 'x-bbbbbbbbbbbb', deps);
  const reviewed = success(core.publishProjection(admin, engagementRef, projectBaseline(second.baseline, 'external_review')));
  success(core.addPublicationToGrant(admin, reviewer.grant.grantId, reviewed.publicationId));
  clock.advance(1);
  success(core.recordCollabAcceptance(reviewer.actor, { publicationId: reviewed.publicationId, audienceDigest: reviewed.audienceDigest,
    disposition: 'accepted', conditions: [], statementVersion: 1, commandId: 'cmd_0000000000000001',
    expectedDecisionVersion: 0, expectedLatestDecisionId: null }));
  const events = success(core.snapshotBridgeEvents(admin, reviewed.publicationId, reviewer.actor.principalId));
  const head = events.at(-1);
  if (!head) throw new Error('rehearsal decision head missing');
  const pair: LocalPair = { document: second.document, mapping: { version: 0, acceptanceLabel: ACCEPTANCE_LABEL, baselines: {} } };
  const bridged = success(bridgeSelectionBatch(pair, { baselineId: second.baseline.id, participantAlias: head.participantAlias,
    publicationId: reviewed.publicationId, expectedLatestDecisionId: head.latestDecisionId, expectedDecisionVersion: head.decisionVersion,
    expectedSelectionVersion: 0, expectedSelectedDecisionId: null, expectedDocumentRevision: pair.document.revision.number,
    expectedMappingVersion: pair.mapping.version, events, selectionAction: 'select' }, deps));
  p2Outputs.push({ phase: 'acceptance', kind: 'candidate_pair', envelope: bridged });
  capture('acceptance');

  const engagement = success(core.exportEngagement(admin, engagementRef));
  p2Outputs.push({ phase: 'close_and_hold', kind: 'engagement_export', envelope: engagement });
  at(closeAt);
  success(core.closeEngagement(admin, engagementRef));
  success(core.setLegalHold(admin, engagementRef, true));
  capture('close_and_hold');

  at(closeAt + 90 * dayMs);
  refused('retention_during_hold', core.applyRetention(admin, engagementRef), 'legal_hold');
  success(core.setLegalHold(admin, engagementRef, false));
  success(core.applyRetention(admin, engagementRef));
  const participantAlias = store.readSnapshot().audit.lookupAlias(record.registrationId, reviewer.actor.principalId);
  if (!participantAlias) throw new Error('rehearsal participant alias missing');
  const participant = success(core.exportParticipant(admin, engagementRef, participantAlias));
  p2Outputs.push({ phase: 'retention', kind: 'participant_export', envelope: participant });
  capture('retention');

  at(expiry);
  success(core.applyRetention(admin, engagementRef));
  refused('read_after_retirement', core.readAudit(admin, engagementRef), 'not_found_or_forbidden');
  capture('retirement');

  refused('real_identity_binding', core.invokeEffect('real_identity_binding', { kind: 'real_identity_binding', principalRef: adminId }), 'effect_unavailable_identity');
  refused('hosted_publication_channel', core.invokeEffect('hosted_publication_channel', { kind: 'hosted_publication_channel', engagementRef,
    publicationRef: reviewed.publicationId }), 'effect_unavailable_channel');
  refused('real_invitation_delivery', core.invokeEffect('real_invitation_delivery', { kind: 'real_invitation_delivery',
    invitationRef: 'inv_0000000000000006' }), 'effect_unavailable_invitation');
  refused('real_customer_signoff', core.invokeEffect('real_customer_signoff', { kind: 'real_customer_signoff',
    publicationRef: reviewed.publicationId, participantRef: reviewer.actor.principalId }), 'effect_unavailable_signoff');
  refused('real_deletion_and_key_destruction', core.invokeEffect('real_deletion_and_key_destruction', {
    kind: 'real_deletion_and_key_destruction', registrationRef: record.registrationId }), 'effect_unavailable_deletion');
  refused('maintenance_recovery_issuance', core.invokeEffect('maintenance_recovery_issuance', {
    kind: 'maintenance_recovery_issuance', registrationRef: record.registrationId, principalRef: adminId }), 'effect_unavailable_recovery');
  refused('residency_claims', core.invokeEffect('residency_claims', { kind: 'residency_claims', engagementRef, residencyCode: 'synthetic-region' }),
    'effect_unavailable_residency');
  refused('customer_audit_exposure', core.invokeEffect('customer_audit_exposure', { kind: 'customer_audit_exposure', engagementRef,
    participantRef: reviewer.actor.principalId }), 'effect_unavailable_audit_view');
  refused('policy_omitted', createCollaborationCore({}).applyRetention(admin, engagementRef), 'policy_unavailable');

  const final = store.readSnapshot();
  return { policy: 'synthetic_rehearsal_unapproved', rehearsalOnly: true, payload: {
    phases, publicationDigests: [originalPublication.audienceDigest, reviewed.audienceDigest],
    checkpoints: Array.from(final.retentionCheckpoints.values()),
    heads: final.audit.deploymentSegments().map(segment => ({ segmentId: segment.id, ...final.audit.checkpoint(segment.id) })),
    refusals, reserves: { ...final.audit.reserveUse(final.deploymentSegment), markers: final.retirementMarkerUses }, p2Outputs,
  } };
}
