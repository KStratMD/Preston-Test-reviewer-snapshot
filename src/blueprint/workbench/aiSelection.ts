import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { sameRoleBinding, type ConsentRecord, type FeatureConsent } from '../ai/authority';
import type { DiscoveryCalibrationAssessment } from '../ai/calibrationRegistry';
import type { GeneratorKind, RoleBinding } from '../ai/destination';
import { A7_LIMITS } from '../ai/limits';
import type { MatchStatus } from '../ai/turn';
import { contentDigest } from '../discovery/canonical';
import { resolveSourceRef, SourceRefSchema, type SourceRef } from '../discovery/contracts';
import { DISCOVERY_LIMITS } from '../discovery/limits';
import { validateProposalBatch, type ProposalKind } from '../discovery/proposals';
import type { ReviewBundle } from '../discovery/tools';
import type { AuthoringDeps, EditResult } from '../engagement/authoring';
import { coveredDigest, latestBaseline } from '../engagement/baselines';
import { MAX_DOCUMENT_BYTES } from '../engagement/bounds';
import { canonicalize } from '../engagement/canonical';
import type { EngagementDocument } from '../engagement/document';
import { measureSavedBytes } from '../engagement/documentBounds';
import { snapshotDocument } from '../engagement/packages/generate';
import { RECORD_REGISTRY } from '../engagement/records';
import { commitAiCandidate, prepareCandidate } from './aiCandidate';
import type { CitationRecipe } from './aiCitation';
import { buildDiscoveryCandidate, targetType } from './aiDiscoveryWriter';
import { decodeQuestionStatement, decodeVerificationStatement, encodeAttribution, encodeConsent, encodeQuestionStatement,
  encodeVerificationStatement, evidenceIdentity, substantiveDigest, type QuestionStatementV1 } from './aiEvidence';
import type { ApprovedRun } from './aiManifest';
import type { FindingSnapshot, ProjectionRequest, RecordProjection } from './aiProjection';
import { judgeAnswer, type AnswerReview, type QuestionProjection } from './aiQuestions';
import { allowsVerificationCitations, verificationDraftSchema, type VerificationItem } from './aiVerification';
import { questionAnswers, type Session, type StoredAnswer } from './sessions';

const limits = DISCOVERY_LIMITS.proposals;
const text = z.string().trim().min(1).max(limits.maxTextChars);
const operatorText = z.string().trim().min(1).max(200);
const questionId = z.string().regex(/^q_[a-f0-9]{16}$/);
const responseId = z.string().regex(/^resp_[a-f0-9]{16}$/);
const editSchema = z.strictObject({
  proposalId: z.string().regex(/^p(0[1-9]|1[0-9]|2[0-4])$/),
  text: text.optional(),
  sourceRefs: z.array(SourceRefSchema).max(limits.maxSourceRefsPerProposal).readonly(),
  questionId: questionId.optional(),
  responseId: responseId.optional(),
  responseIds: z.array(responseId).length(2).readonly().optional(),
  respondentRole: operatorText.optional(),
  respondentRef: operatorText.optional(),
  reported: z.boolean().optional(),
  ownerRole: operatorText.optional(),
  condition: text.optional(),
});
const selectionSchema = z.strictObject({
  reviewerRole: operatorText, items: z.array(editSchema).min(1).max(limits.maxProposals).readonly(),
});
export type EditedSelection = z.infer<typeof selectionSchema>;
type ProposalEdit = z.infer<typeof editSchema>;

export type DiscoveryCitation = Readonly<{ quote: string; ref: SourceRef; source: ApprovedRun['occurrences'][number]; xmlDisplayPath?: string }>;
export type SelectedItem = Readonly<{
  proposalId: string;
  kind: ProposalKind;
  originalText: string;
  text: string;
  edited: boolean;
  label: 'inferred' | 'reported';
  reviewerRole: string;
  citations: readonly DiscoveryCitation[];
  reviewedFields?: Readonly<Record<string, string | boolean | readonly string[]>>;
}>;

export type CandidateItem = SelectedItem & Readonly<{
  edit: ProposalEdit;
  targetId: string;
  questionProposalId?: string | null;
  responseProposalId?: string;
  responseProposalIds?: readonly string[];
}>;

export type SelectionPreview =
  | { ok: true; handle: string; digest: string; items: readonly SelectedItem[] }
  | { ok: false; code: string };

export interface DiscoveryReview {
  run: ApprovedRun;
  bundle: ReviewBundle;
  original: EngagementDocument;
  generatorMatch: Extract<MatchStatus, 'matched' | 'version_label'> | 'mixed';
  screenerSlots?: import('./aiEvidence').ScreenerSlots;
  screenBindingModel?: Readonly<{ requestedModel: string; versionLabel: string | null }>;
  calibration?: DiscoveryCalibrationAssessment;
}

interface SelectionContext {
  review(): DiscoveryReview | undefined;
  authoring: AuthoringDeps;
  canInstall(): boolean;
  allowsEdits(edits: EditedSelection): boolean;
  allowsEvidence(candidate: EngagementDocument): boolean;
  deadline: number;
  now(): number;
}

interface SelectionReceipt {
  handle: string;
  digest: string;
  review: DiscoveryReview;
  input: EditedSelection;
  ids: ReadonlyMap<string, string>;
  checkedAt: string;
  epoch: number;
  contract: Session['contractValidation'];
  checks: Session['technicalChecks'];
}

const states = new WeakMap<Session, { context: SelectionContext; receipt?: SelectionReceipt }>();
const refused: SelectionPreview = Object.freeze({ ok: false, code: 'selection_refused' });

export function bindDiscoverySelection(session: Session, context: SelectionContext): void {
  states.set(session, { context });
}

export function clearDiscoverySelection(session: Session): void {
  states.delete(session);
}

function reject(): never {
  throw new Error('selection_refused');
}

export function resolveDiscoveryCitation(run: ApprovedRun, ref: SourceRef): DiscoveryCitation | null {
  const found = resolveSourceRef(run.packet, ref);
  const source = run.occurrences.find(row => row.id === ref.sourceId);
  if (found.status !== 'located' || !found.quote.trim() || !source) return null;
  const anchor = ref.anchor;
  const xmlDisplayPath = anchor.kind === 'xml' ? run.packet.sources.find(row => row.sourceId === ref.sourceId)?.extraction.passages
    .find(row => row.anchor.kind === 'xml' && row.anchor.ordinal === anchor.ordinal)?.xmlDisplayPath : undefined;
  return { ref, quote: found.quote, source, ...(xmlDisplayPath ? { xmlDisplayPath } : {}) };
}

const common = ['proposalId', 'text', 'sourceRefs'];
const editFields: Readonly<Record<ProposalKind, readonly string[]>> = {
  question: common,
  response: [...common, 'questionId', 'respondentRole', 'respondentRef', 'reported'],
  business_requirement: [...common, 'responseId'],
  open_contradiction: [...common, 'questionId', 'responseIds'],
  unknown_draft: [...common, 'ownerRole', 'condition'],
  follow_up_draft: [...common, 'ownerRole', 'condition'],
};

function currentSelection(session: Session, context: SelectionContext): DiscoveryReview {
  const review = context.review();
  if (!review || review.original !== session.document || context.now() >= context.deadline || !context.canInstall()
    || session.contractValidation !== undefined || Object.keys(session.technicalChecks).length > 0) return reject();
  return review;
}

function selectionItems(review: DiscoveryReview, selection: EditedSelection, ids: ReadonlyMap<string, string>): CandidateItem[] {
  const proposals = validateProposalBatch(review.run.packet, review.bundle.proposals);
  if (proposals.ok === false || ids.size !== selection.items.length) return reject();
  return selection.items.map(edit => {
    const proposal = proposals.proposals.find(row => row.proposalId === edit.proposalId);
    const targetId = ids.get(edit.proposalId);
    if (!proposal || !targetId || Object.keys(edit).some(field => !editFields[proposal.kind].includes(field))) return reject();
    if (!Array.isArray(edit.sourceRefs)) return reject();
    const refs = edit.sourceRefs;
    const refDigests = refs.map(contentDigest);
    if (new Set(refDigests).size !== refs.length) return reject();
    const originalRefDigests = new Set(proposal.sourceRefs.map(contentDigest));
    const refsChanged = originalRefDigests.size !== refDigests.length || refDigests.some(digest => !originalRefDigests.has(digest));
    const citations = refs.map(ref => resolveDiscoveryCitation(review.run, ref) ?? reject());
    if ((proposal.kind === 'response' || proposal.kind === 'business_requirement') && citations.length === 0) return reject();
    const { text: originalText, proposalId, kind } = proposal;
    const reviewed = edit.text ?? originalText.trim();
    if (!reviewed) return reject();
    const label = edit.reported ? 'reported' : 'inferred';
    const dependencyChanged = ('questionProposalId' in proposal && !!proposal.questionProposalId && !!edit.questionId)
      || ('responseProposalId' in proposal && !!edit.responseId)
      || ('responseProposalIds' in proposal && !!edit.responseIds);
    return {
      edit, proposalId, kind, targetId, originalText, text: reviewed, label, citations, reviewerRole: selection.reviewerRole,
      edited: reviewed !== originalText.trim() || refsChanged || dependencyChanged,
      ...('questionProposalId' in proposal ? { questionProposalId: proposal.questionProposalId } : {}),
      ...('responseProposalId' in proposal ? { responseProposalId: proposal.responseProposalId } : {}),
      ...('responseProposalIds' in proposal ? { responseProposalIds: proposal.responseProposalIds } : {}),
    };
  });
}

function build(session: Session, context: SelectionContext, review: DiscoveryReview, input: EditedSelection,
  ids: ReadonlyMap<string, string>, checkedAt: string) {
  if (!context.allowsEdits(input)) return reject();
  const items = selectionItems(review, input, ids);
  const digest = contentDigest({
    session: session.id, epoch: session.mutationEpoch, revision: session.document.revision.number,
    generation: review.run.generation, runId: review.run.runId, consent: review.run.consent.id, manifest: review.run.manifestDigest,
    batch: contentDigest(review.bundle.proposals), deadline: context.deadline, items, checkedAt,
  });
  const candidate = buildDiscoveryCandidate(review.original, items, review.run, review.generatorMatch, context.authoring, checkedAt, review.screenerSlots);
  if (!context.allowsEvidence(candidate)) return reject();
  return { candidate, digest, items };
}

export function previewSelection(session: Session, input: EditedSelection): SelectionPreview {
  const state = states.get(session);
  if (!state) return refused;
  delete state.receipt;
  try {
    const selection = selectionSchema.parse(input);
    const { context } = state;
    const review = currentSelection(session, context);
    const ids = new Map<string, string>();
    for (const edit of selection.items) {
      const proposal = review.bundle.proposals.find(row => row.proposalId === edit.proposalId);
      if (!proposal || ids.has(edit.proposalId)) return refused;
      ids.set(edit.proposalId, context.authoring.newId(RECORD_REGISTRY[targetType[proposal.kind]].prefix));
    }
    const checkedAt = context.authoring.now();
    const { candidate, digest, items } = build(session, context, review, selection, ids, checkedAt);
    const prepared = prepareCandidate(review.original, candidate, 'discovery', context.authoring);
    const measured = measureSavedBytes({
      ...prepared,
      revision: { ...prepared.revision, number: prepared.revision.number + 1, updatedAt: checkedAt, parentDigest: '0'.repeat(64) },
    }, checkedAt);
    if (measured.status !== 'ok' || measured.bytes > MAX_DOCUMENT_BYTES) return refused;
    const handle = randomUUID();
    state.receipt = { handle, digest, input: selection, review, ids, checkedAt, epoch: session.mutationEpoch,
      checks: session.technicalChecks, contract: session.contractValidation };
    const display = items.map(({ proposalId, kind, originalText, text: next, edited, label, citations, reviewerRole, edit,
      questionProposalId, responseProposalId, responseProposalIds }) => {
      const { proposalId: _id, text: _text, sourceRefs: _refs, ...fields } = edit;
      const reviewedFields = {
        ...(!edit.questionId && questionProposalId ? { questionProposalId } : {}),
        ...(!edit.responseId && responseProposalId ? { responseProposalId } : {}),
        ...(!edit.responseIds && responseProposalIds ? { responseProposalIds } : {}),
        ...fields,
      };
      return { proposalId, kind, originalText, text: next, edited, label, citations, reviewerRole, reviewedFields };
    });
    return { ok: true, handle, digest, items: display };
  } catch {
    return refused;
  }
}

export function commitSelection(session: Session, handle: string): EditResult {
  const currentRevision = session.document.revision.number;
  const stale: EditResult = { ok: false, code: 'stale_revision', message: 'stale_revision', currentRevision };
  const rejected: EditResult = { ok: false, code: 'rejected', message: 'selection_refused', currentRevision };
  const state = states.get(session);
  const receipt = state?.receipt;
  if (!state || !receipt || receipt.handle !== handle) return rejected;
  delete state.receipt;
  const { context } = state;
  if (session.document !== receipt.review.original || session.mutationEpoch !== receipt.epoch
    || session.technicalChecks !== receipt.checks || session.contractValidation !== receipt.contract) return stale;
  try {
    const review = currentSelection(session, context);
    if (review !== receipt.review) return stale;
    const { candidate, digest } = build(session, context, review, receipt.input, receipt.ids, receipt.checkedAt);
    if (digest !== receipt.digest) return rejected;
    const baseline = latestBaseline(review.original);
    return commitAiCandidate(review.original, candidate, 'discovery', review.run.consent,
      baseline ? snapshotDocument(review.original, baseline) : null, context.authoring);
  } catch {
    return rejected;
  }
}

export type VerificationReview = Readonly<{
  id: string;
  original: EngagementDocument;
  snapshot: FindingSnapshot;
  projection: RecordProjection;
  request: ProjectionRequest;
  item: Extract<VerificationItem, { allowed: true }>;
  consentId: string;
  role: RoleBinding;
  matchStatus: Extract<MatchStatus, 'matched' | 'version_label'>;
  requestDigest: string;
  expiresAt: number;
}>;

type VerificationSelectionContext = Readonly<{
  authoring: AuthoringDeps;
  current(review: VerificationReview): { consent: ConsentRecord; grant: FeatureConsent; projection: RecordProjection };
  allowsText(text: readonly string[]): boolean;
  allowsEvidence(candidate: EngagementDocument): boolean;
}>;

type VerificationSelection = Readonly<{
  handle: string;
  review: VerificationReview;
  candidate: EngagementDocument;
  evidenceId: string;
}>;
const verificationSelections = new WeakMap<Session, VerificationSelection>();
const verificationInput = z.strictObject({
  reviewId: z.string().uuid(), draft: verificationDraftSchema, reviewerRole: operatorText,
});

export function clearVerificationSelection(session: Session): void {
  verificationSelections.delete(session);
}

function verifySelection(selection: VerificationSelection, context: VerificationSelectionContext): EditResult {
  const { review, candidate, evidenceId } = selection;
  const { consent, grant, projection } = context.current(review);
  const row = candidate.evidence.find(evidence => evidence.id === evidenceId);
  if (!row) return reject();
  const saved = decodeVerificationStatement(row.statement);
  const expected = review.item.citations.map(citation => citation.recipe);
  if (canonicalize(saved.citations) !== canonicalize(expected) || !allowsVerificationCitations(projection, review.item, grant)
    || !context.allowsEvidence(candidate)) return reject();
  const baseline = latestBaseline(review.original);
  return commitAiCandidate(review.original, candidate, 'verification', consent,
    baseline ? snapshotDocument(review.original, baseline) : null, context.authoring);
}

export function previewVerificationSelection(
  session: Session, raw: unknown, review: VerificationReview, context: VerificationSelectionContext,
) {
  verificationSelections.delete(session);
  const input = verificationInput.parse(raw);
  const { item, original } = review;
  const { consent } = context.current(review);
  const recipient = consent.recipients.find(entry => entry.binding.role === 'generator');
  const finding = review.snapshot.findings.find(value => value.handle === item.findingId);
  const disclosed = review.projection.wire.findings.find(value => value.handle === item.findingId);
  if (!recipient || !sameRoleBinding(review.role, recipient.binding) || !finding || !disclosed
    || review.id !== input.reviewId || !item.draft || input.draft.type !== item.draft.type) return reject();
  const withheld = item.citations.some(citation => citation.recipe.visibility === 'withheld');
  const draft = input.draft;
  const description = (draft.type === 'unknown' ? draft.statement : draft.text).trim();
  const condition = (draft.type === 'unknown' ? draft.resolutionCondition : draft.condition).trim();
  const ownerRole = draft.ownerRole.trim();
  if (!description || !condition || !ownerRole) return reject();
  const completed = withheld ? disclosed.explanation + ' ' + description : description;
  if (!context.allowsText([completed, condition, ownerRole, input.reviewerRole])) return reject();
  const candidate = structuredClone(original);
  const target = { type: draft.type, id: context.authoring.newId(RECORD_REGISTRY[draft.type].prefix) };
  if (draft.type === 'unknown') {
    candidate.scope.unknowns.push({ id: target.id, status: 'active', statement: completed,
      ownerRole, resolutionCondition: condition, critical: false, blocks: [] });
  } else {
    candidate.discovery.followUps.push({ id: target.id, status: 'active', text: completed, ownerRole, condition, state: 'open' });
  }
  const observedAt = context.authoring.now();
  const consentExists = candidate.evidence.some(row => {
    const identity = evidenceIdentity(row);
    return identity.engagementId !== null && identity.consentId === consent.id;
  });
  if (!consentExists) candidate.evidence.push({
    ...encodeConsent(consent), id: context.authoring.newId('ev'), status: 'active', observedAt, environment: 'operator workbench',
  });
  const acceptedDigest = substantiveDigest(candidate, target);
  if (!acceptedDigest) return reject();
  const evidenceId = context.authoring.newId('ev');
  const requestDigest = review.requestDigest;
  const { destination } = review.role;
  const statement = encodeVerificationStatement({
    version: 1, usedD3: review.projection.usedD3, requestDigest, findingDigest: finding.digest, occurrence: finding.occurrence,
    snapshotDigest: review.snapshot.digest, reviewerRole: input.reviewerRole, citations: item.citations.map(citation => citation.recipe),
  });
  candidate.evidence.push({
    ...encodeAttribution({
      feature: 'verification', statementVersion: 1, label: 'inferred', usedD3: review.projection.usedD3, statement, target,
      acceptedDigest, requestDigest, consentId: consent.id, screener: null,
      generator: { kind: destination.kind as GeneratorKind, canonicalBaseUrl: destination.canonicalBaseUrl,
        requestedModel: destination.requestedModel, match: review.matchStatus },
    }),
    id: evidenceId, status: 'active', observedAt, environment: 'operator workbench',
  });
  const selection = { handle: randomUUID(), review, candidate, evidenceId };
  const ready = verifySelection(selection, context);
  if (!ready.ok) return reject();
  verificationSelections.set(session, selection);
  const baseline = latestBaseline(original);
  return {
    ok: true, handle: selection.handle, baselineWillStale: !!baseline && baseline.digest === coveredDigest(original),
    draft: draft.type === 'unknown'
      ? { type: draft.type, statement: completed, ownerRole, resolutionCondition: condition }
      : { type: draft.type, text: completed, ownerRole, condition },
  };
}

export function commitVerificationSelection(session: Session, handle: string, context: VerificationSelectionContext): EditResult {
  const selection = verificationSelections.get(session);
  if (!selection || selection.handle !== handle) return reject();
  verificationSelections.delete(session);
  if (session.document !== selection.review.original) return reject();
  return verifySelection(selection, context);
}

type QuestionSelectionContext = Readonly<{
  authoring: AuthoringDeps;
  now(): number;
  current(answer: StoredAnswer): { consent: ConsentRecord; projection: QuestionProjection };
  allowsText(text: readonly string[]): boolean;
  allowsEvidence(candidate: EngagementDocument): boolean;
}>;

type QuestionSelection = Readonly<{
  handle: string;
  answer: StoredAnswer;
  candidate: EngagementDocument;
  evidenceId: string;
  expiresAt: number;
}>;
const questionSelections = new WeakMap<Session, QuestionSelection>();

export function clearQuestionSelection(session: Session, answerId?: string): void {
  if (answerId === undefined || questionSelections.get(session)?.answer.answerId === answerId) questionSelections.delete(session);
}

export function hasQuestionSelection(session: Session, handle: string): boolean {
  return questionSelections.get(session)?.handle === handle;
}

export function questionStatementFor(review: AnswerReview, usedD3: boolean, requestDigest: string): QuestionStatementV1 {
  if (!review.canAdd || (review.status !== 'supported' && review.status !== 'partial')) return reject();
  const citations: CitationRecipe[] = [];
  const passages: QuestionStatementV1['passages'][number][] = [];
  for (const citation of review.citations) {
    if (citation.kind === 'record') citations.push(citation.recipe);
    else {
      const { handle: _handle, text, ...identity } = citation.passage;
      passages.push({ ...identity, quote: text });
    }
  }
  const context = review.context.map(({ handle: _handle, ...identity }) => identity);
  return { version: 1, usedD3, requestDigest, questionDigest: review.questionDigest,
    sufficiency: review.status, citations, passages, context };
}

function questionStatement(answer: StoredAnswer, projection: QuestionProjection): QuestionStatementV1 {
  const review = judgeAnswer(projection, answer.raw);
  if (canonicalize(review) !== canonicalize(answer.review)) return reject();
  return questionStatementFor(review, projection.usedD3, answer.requestDigest);
}

function verifyQuestionSelection(selection: QuestionSelection, context: QuestionSelectionContext): EditResult {
  const { answer, candidate, evidenceId } = selection;
  const { consent, projection } = context.current(answer);
  const row = candidate.evidence.find(evidence => evidence.id === evidenceId);
  if (!row || canonicalize(decodeQuestionStatement(row.statement)) !== canonicalize(questionStatement(answer, projection))
    || !context.allowsEvidence(candidate)) return reject();
  const baseline = latestBaseline(answer.original);
  return commitAiCandidate(answer.original, candidate, 'qa', consent,
    baseline ? snapshotDocument(answer.original, baseline) : null, context.authoring);
}

export function prepareQuestionFollowUp(
  session: Session, answerId: string, operatorText: string, context: QuestionSelectionContext,
) {
  clearQuestionSelection(session);
  const answer = questionAnswers.get(session)?.get(answerId);
  if (!answer?.canSave) return reject();
  const { consent, projection } = context.current(answer);
  const statement = questionStatement(answer, projection);
  const recipient = consent.recipients.find(entry => entry.binding.role === 'generator');
  const ownerRole = session.document.context.responsibleStaffRole.trim();
  const text = operatorText.trim();
  const condition = 'Review the cited evidence before acting.';
  const evidenceText = [...statement.passages, ...statement.context].flatMap(({ source, xmlDisplayPath }) =>
    [source.name, source.memberPath ?? '', xmlDisplayPath ?? '']);
  const quotes = statement.passages.map(passage => passage.quote);
  if (!recipient || !sameRoleBinding(answer.role, recipient.binding) || !ownerRole || !text
    || !context.allowsText([text, ownerRole, ...evidenceText, ...quotes])) return reject();
  const candidate = structuredClone(session.document);
  const target = { type: 'follow_up' as const, id: context.authoring.newId(RECORD_REGISTRY.follow_up.prefix) };
  const draft = { text, ownerRole, condition };
  candidate.discovery.followUps.push({ id: target.id, status: 'active', ...draft, state: 'open' });
  const observedAt = context.authoring.now();
  if (!candidate.evidence.some(row => {
    const identity = evidenceIdentity(row);
    return identity.engagementId !== null && identity.consentId === consent.id;
  })) candidate.evidence.push({
    ...encodeConsent(consent), id: context.authoring.newId('ev'), status: 'active', observedAt, environment: 'operator workbench',
  });
  const acceptedDigest = substantiveDigest(candidate, target);
  if (!acceptedDigest) return reject();
  const evidenceId = context.authoring.newId('ev');
  const { destination } = answer.role;
  const generator = { kind: destination.kind as GeneratorKind, canonicalBaseUrl: destination.canonicalBaseUrl,
    requestedModel: destination.requestedModel, match: answer.matchStatus };
  candidate.evidence.push({
    ...encodeAttribution({
      feature: 'qa', statementVersion: 1, label: 'inferred', usedD3: statement.usedD3, statement: encodeQuestionStatement(statement),
      target, acceptedDigest, requestDigest: statement.requestDigest, consentId: consent.id, screener: null,
      generator,
    }),
    id: evidenceId, status: 'active', observedAt, environment: 'operator workbench',
  });
  const selection = { handle: randomUUID(), answer, candidate, evidenceId, expiresAt: context.now() + A7_LIMITS.request.wallTimeMs };
  if (!verifyQuestionSelection(selection, context).ok) return reject();
  questionSelections.set(session, selection);
  const baseline = latestBaseline(answer.original);
  const citations = answer.review.citations.map(citation => {
    if (citation.kind === 'record') {
      const { ref, fields, quote } = citation.recipe;
      return { kind: citation.kind, ref, fields, quoteLocation: quote, text: citation.text };
    }
    const { handle: _handle, text, ...identity } = citation.passage;
    return { kind: citation.kind, ...identity, quote: text };
  });
  const evidence = { target, generator, citations, context: statement.context,
    consent: { id: consent.id, authorizer: consent.authorizer, basis: consent.basis, usedD3: statement.usedD3 } };
  return { ok: true, handle: selection.handle, baselineWillStale: !!baseline && baseline.digest === coveredDigest(answer.original), draft, evidence };
}

export function commitQuestionSelection(session: Session, handle: string, context: QuestionSelectionContext): EditResult {
  const selection = questionSelections.get(session);
  if (!selection || selection.handle !== handle) return reject();
  clearQuestionSelection(session);
  if (selection.expiresAt <= context.now()) return reject();
  return verifyQuestionSelection(selection, context);
}
