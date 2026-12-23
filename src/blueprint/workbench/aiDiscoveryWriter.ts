import type { ConsentRecord } from '../ai/authority';
import type { GeneratorKind, RoleBinding } from '../ai/destination';
import type { MatchStatus } from '../ai/turn';
import { canonicalRecordedDate, CONTRADICTION_RUBRIC_DIGEST, CONTRADICTION_RUBRIC_VERSION } from '../discovery/contradictions';
import type { ProposalKind } from '../discovery/proposals';
import type { AuthoringDeps } from '../engagement/authoring';
import { EngagementDocumentSchema, type EngagementDocument } from '../engagement/document';
import { findRecord, type RecordRef, type RecordType } from '../engagement/records';
import { LINK_RULES } from '../engagement/references';
import { allowsSavedConsentProjection } from './aiConsentIntegrity';
import { discoveryStatement, encodeAttribution, encodeConsent, encodeContradictionStatement, encodeDiscoveryStatement,
  evidenceIdentity, substantiveDigest, type AttributionV1, type DiscoveryStatementV1, type ScreenerSlots } from './aiEvidence';
import type { ApprovedRun } from './aiManifest';
import type { CandidateItem, DiscoveryReview } from './aiSelection';

export const targetType = {
  question: 'question', response: 'response', business_requirement: 'requirement', open_contradiction: 'contradiction',
  unknown_draft: 'unknown', follow_up_draft: 'follow_up',
} as const satisfies Record<ProposalKind, RecordType>;

function reject(): never {
  throw new Error('selection_refused');
}

function required(text: string | undefined): string {
  return text || reject();
}

export function buildDiscoveryCandidate(
  before: EngagementDocument, items: readonly CandidateItem[], run: ApprovedRun,
  match: DiscoveryReview['generatorMatch'], authoring: AuthoringDeps, observedAt: string, screenerSlots?: ScreenerSlots,
): EngagementDocument {
  const candidate = EngagementDocumentSchema.parse(structuredClone(before));
  const selections = new Map(items.map(item => [item.proposalId, item]));
  const explanations = new Map<string, NonNullable<DiscoveryStatementV1['contradiction']>>();
  const picked: RecordRef[] = [];

  function resolve(type: 'question' | 'response', proposal: string | null | undefined, existing?: string): string {
    if (existing) {
      const ref = { type, id: existing };
      if (findRecord(before, ref)?.status !== 'active') return reject();
      picked.push(ref);
      return existing;
    }
    const item = proposal ? selections.get(proposal) : undefined;
    return item && targetType[item.kind] === type ? item.targetId : reject();
  }
  function requireQuestion(id: string): void {
    if (!candidate.discovery.questions.some(question => question.id === id
      && question.status === 'active' && question.applicability === 'applicable')) return reject();
  }
  const byKind = (kind: ProposalKind) => items.filter(item => item.kind === kind);

  for (const item of byKind('question')) {
    candidate.discovery.questions.push({ id: item.targetId, status: 'active',
      questionId: item.targetId, text: item.text, applicability: 'applicable' });
  }
  for (const item of byKind('response')) {
    const questionId = resolve('question', item.questionProposalId, item.edit.questionId);
    requireQuestion(questionId);
    candidate.discovery.responses.push({
      id: item.targetId, status: 'active', questionId, text: item.text, evidenceLabel: item.label,
      respondentRole: required(item.edit.respondentRole), respondentRef: required(item.edit.respondentRef),
      recordedByRole: item.reviewerRole, recordedAt: observedAt,
    });
  }
  for (const item of byKind('business_requirement')) {
    const responseId = resolve('response', item.responseProposalId, item.edit.responseId);
    candidate.scope.requirements.push({ id: item.targetId, status: 'active', shareable: false, kind: 'business',
      sourceResponseIds: [responseId], statement: item.text });
    candidate.links.push({ id: authoring.newId('link'), kind: 'derived_from',
      from: { type: 'requirement', id: item.targetId }, to: { type: 'response', id: responseId } });
  }
  for (const item of byKind('open_contradiction')) {
    const questionId = resolve('question', item.questionProposalId, item.edit.questionId);
    requireQuestion(questionId);
    const a = resolve('response', item.responseProposalIds?.[0], item.edit.responseIds?.[0]);
    const b = resolve('response', item.responseProposalIds?.[1], item.edit.responseIds?.[1]);
    const responseStamp = (id: string) => {
      const ref = { type: 'response' as const, id };
      if (!candidate.discovery.responses.some(response => response.id === id
        && response.status === 'active' && response.questionId === questionId)) return reject();
      return { ...ref, digest: substantiveDigest(candidate, ref) ?? reject() };
    };
    if (a === b) return reject();
    explanations.set(item.targetId, { explanation: item.text, responses: [responseStamp(a), responseStamp(b)] });
    candidate.discovery.contradictions.push({ id: item.targetId, status: 'active', state: 'open', questionId, responseIds: [a, b] });
  }
  for (const item of byKind('unknown_draft')) {
    candidate.scope.unknowns.push({ id: item.targetId, status: 'active', statement: item.text, critical: false, blocks: [],
      ownerRole: required(item.edit.ownerRole), resolutionCondition: required(item.edit.condition) });
  }
  for (const item of byKind('follow_up_draft')) {
    candidate.discovery.followUps.push({ id: item.targetId, status: 'active', state: 'open', text: item.text,
      ownerRole: required(item.edit.ownerRole), condition: required(item.edit.condition) });
  }

  if (!allowsSavedConsentProjection(before, picked)) return reject();
  const role = run.roles.find(entry => entry.role === 'generator');
  if (!role) return reject();
  const { kind, canonicalBaseUrl, requestedModel } = role.destination;
  if (!candidate.evidence.some(row => {
    const identity = evidenceIdentity(row);
    return identity.engagementId !== null && identity.consentId === run.consent.id;
  })) {
    candidate.evidence.push({ ...encodeConsent(run.consent), id: authoring.newId('ev'), status: 'active',
      observedAt, environment: 'operator workbench' });
  }
  let screener: AttributionV1['screener'] = null;
  if (screenerSlots) {
    const [kind, canonicalBaseUrl, requestedModel, match] = screenerSlots;
    if (kind && match) screener = { kind, canonicalBaseUrl, requestedModel, match };
  }
  for (const item of items) {
    const target = { type: targetType[item.kind], id: item.targetId };
    const statement = encodeDiscoveryStatement(discoveryStatement(item, run, explanations.get(item.targetId)));
    const row = encodeAttribution({
      feature: 'discovery', statementVersion: 1, usedD3: true, statement, target, label: item.label,
      acceptedDigest: substantiveDigest(candidate, target) ?? reject(), requestDigest: run.manifestDigest,
      consentId: run.consent.id, generator: { kind: kind as GeneratorKind, canonicalBaseUrl, requestedModel, match }, screener,
    });
    const id = authoring.newId('ev');
    candidate.evidence.push({ ...row, id, status: 'active', observedAt, environment: 'operator workbench' });
    if (LINK_RULES.evidenced_by.from.includes(target.type)) {
      candidate.links.push({ id: authoring.newId('link'), kind: 'evidenced_by', from: target, to: { type: 'evidence', id } });
    }
  }
  return candidate;
}

export interface ContradictionScreenSelectionItem {
  readonly targetId: string;
  readonly pairId: string;
  readonly questionId: string;
  readonly questionDigest: string;
  readonly responseIds: readonly [string, string];
  readonly responseDigests: readonly [string, string];
  readonly recordedDates: readonly [string | null, string | null];
  readonly explanation: string;
  readonly reviewerRole: string;
  readonly usedD3: boolean;
}

export interface ContradictionScreenCommitMeta {
  readonly consent: ConsentRecord;
  readonly requestDigest: string;
  readonly generatorRole: RoleBinding;
  readonly generatorMatch: MatchStatus | 'mixed';
  readonly screenerSlots?: ScreenerSlots;
}

/**
 * Builds an engagement candidate that opens ONLY human-selected `open_contradiction`
 * records from contradiction pair screening. Never resolves contradictions and never
 * mutates any other records in the engagement document.
 */
export function buildContradictionScreenCandidate(
  before: EngagementDocument,
  items: readonly ContradictionScreenSelectionItem[],
  meta: ContradictionScreenCommitMeta,
  authoring: AuthoringDeps,
  observedAt: string,
): EngagementDocument {
  if (items.length === 0) return reject();
  const candidate = EngagementDocumentSchema.parse(structuredClone(before));
  const picked: RecordRef[] = [];
  const addedPairs = new Set<string>();

  for (const item of items) {
    const question = before.discovery.questions.find(row =>
      row.id === item.questionId && row.status === 'active' && row.applicability === 'applicable',
    );
    if (!question) return reject();
    const questionRef = { type: 'question' as const, id: item.questionId };
    const questionDigest = substantiveDigest(before, questionRef);
    if (!questionDigest || questionDigest !== item.questionDigest) return reject();
    const [responseAId, responseBId] = item.responseIds;
    if (responseAId === responseBId) return reject();
    const pairKey = [item.questionId, ...(responseAId < responseBId ? [responseAId, responseBId] : [responseBId, responseAId])].join(':');
    if (addedPairs.has(pairKey)) return reject();
    addedPairs.add(pairKey);

    if (before.discovery.contradictions.some(existing =>
      existing.status === 'active'
      && existing.questionId === item.questionId
      && existing.responseIds.includes(responseAId)
      && existing.responseIds.includes(responseBId),
    )) return reject();

    const responseStamps = item.responseIds.map((responseId, index) => {
      const response = before.discovery.responses.find(row =>
        row.id === responseId && row.status === 'active' && row.questionId === item.questionId,
      );
      if (!response) return reject();
      const ref = { type: 'response' as const, id: responseId };
      const digest = substantiveDigest(before, ref);
      const recordedDate = canonicalRecordedDate(response.recordedAt);
      if (!digest || digest !== item.responseDigests[index] || recordedDate !== item.recordedDates[index]) return reject();
      picked.push(ref);
      return { ...ref, digest, recordedDate };
    });

    picked.push(questionRef);
    candidate.discovery.contradictions.push({
      id: item.targetId,
      status: 'active',
      state: 'open',
      questionId: item.questionId,
      responseIds: [responseAId, responseBId],
    });

    const target = { type: 'contradiction' as const, id: item.targetId };
    const acceptedDigest = substantiveDigest(candidate, target);
    if (!acceptedDigest) return reject();
    const explanation = item.explanation.trim();
    const reviewerRole = item.reviewerRole.trim();
    if (!explanation || !reviewerRole) return reject();

    let screener: AttributionV1['screener'] = null;
    if (meta.screenerSlots) {
      const [kind, canonicalBaseUrl, requestedModel, match] = meta.screenerSlots;
      if (kind && match) screener = { kind, canonicalBaseUrl, requestedModel, match };
    }
    const { kind, canonicalBaseUrl, requestedModel } = meta.generatorRole.destination;
    const statement = encodeContradictionStatement({
      version: 1,
      usedD3: item.usedD3,
      requestDigest: meta.requestDigest,
      pairId: item.pairId,
      rubricVersion: CONTRADICTION_RUBRIC_VERSION,
      rubricDigest: CONTRADICTION_RUBRIC_DIGEST,
      label: 'conflicting',
      reviewerRole,
      explanation,
      question: { type: 'question', id: item.questionId, digest: questionDigest },
      responses: [responseStamps[0], responseStamps[1]],
    });
    const row = encodeAttribution({
      feature: 'contradiction_screening',
      statementVersion: 1,
      usedD3: item.usedD3,
      statement,
      target,
      label: 'inferred',
      acceptedDigest,
      requestDigest: meta.requestDigest,
      consentId: meta.consent.id,
      generator: { kind: kind as GeneratorKind, canonicalBaseUrl, requestedModel, match: meta.generatorMatch },
      screener,
    });
    candidate.evidence.push({ ...row, id: authoring.newId('ev'), status: 'active', observedAt, environment: 'operator workbench' });
  }

  if (!allowsSavedConsentProjection(before, picked)) return reject();
  if (!candidate.evidence.some(row => {
    const identity = evidenceIdentity(row);
    return identity.engagementId !== null && identity.consentId === meta.consent.id;
  })) {
    candidate.evidence.push({
      ...encodeConsent(meta.consent),
      id: authoring.newId('ev'),
      status: 'active',
      observedAt,
      environment: 'operator workbench',
    });
  }
  return candidate;
}
