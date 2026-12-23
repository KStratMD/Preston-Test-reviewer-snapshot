import { randomUUID } from 'node:crypto';
import { sameRoleBinding, type ConsentRecord } from '../ai/authority';
import { scanPatterns, type SecretRegistry } from '../ai/credentials';
import { buildMappingCandidate } from '../design/suggestions/accept';
import type { SelectionProjection } from '../design/suggestions/types';
import type { AuthoringDeps, EditResult } from '../engagement/authoring';
import { latestBaseline } from '../engagement/baselines';
import { canonicalize } from '../engagement/canonical';
import { snapshotDocument } from '../engagement/packages/generate';
import { checkDocumentBounds } from '../engagement/documentBounds';
import { commitAiCandidate } from './aiCandidate';
import { allowsSavedConsentProjection } from './aiConsentIntegrity';
import { encodeAttribution, encodeConsent, encodeMappingStatement, evidenceIdentity, substantiveDigest } from './aiEvidence';
import { allowsMappingOptions, readLiveMappingProvenance, readLiveMappingSelection, type LiveMappingProvenance } from './designSuggestions';
import type { Session } from './sessions';

export type MappingWriterDeps = Readonly<{
  authoring: AuthoringDeps;
  registry: SecretRegistry;
  readConsent(session: Session): ConsentRecord;
  canInstall(session: Session): boolean;
  allowsEvidence(value: unknown): boolean;
}>;
export type MappingWriter = Readonly<{
  stageMappingSelection(session: Session, selection: SelectionProjection, provenance: LiveMappingProvenance, reviewerRole: string): string;
  acceptLiveMapping(session: Session, selectionHandle: string): EditResult;
}>;

type StagedSelection = {
  handle: string;
  projection: SelectionProjection;
  provenance: LiveMappingProvenance;
  reviewerRole: string;
  document: Session['document'];
  checks: Session['technicalChecks'];
  contract: Session['contractValidation'];
};

function refuse(): never {
  throw new Error('ai_request_refused');
}

export function createMappingWriter(deps: MappingWriterDeps): MappingWriter {
  const staged = new WeakMap<Session, StagedSelection>();

  function build(session: Session, selection: SelectionProjection, provenance: LiveMappingProvenance, reviewerRole: string) {
    if (!deps.canInstall(session) || session.contractValidation !== undefined || Object.keys(session.technicalChecks).length
      || !reviewerRole || reviewerRole.length > 200) return refuse();
    const consent = deps.readConsent(session);
    const recipient = consent.recipients.find(entry => entry.binding.role === 'generator');
    if (consent.id !== provenance.consentId || !recipient || !sameRoleBinding(provenance.role, recipient.binding)
      || !allowsMappingOptions(consent, provenance.options)) return refuse();
    const current = readLiveMappingSelection(session, selection.attemptId, selection.suggestionIds);
    if (current.provenance !== provenance || canonicalize(current.projection) !== canonicalize(selection)) return refuse();
    const target = { type: 'mapping', id: current.mapping.id } as const;
    const original = session.document;
    if (!allowsSavedConsentProjection(original, [target])) return refuse();
    if (scanPatterns(provenance.previewFields, current.exceptions, deps.registry).action !== 'allow'
      || scanPatterns(provenance.replyFields, [], deps.registry).action !== 'allow') return refuse();

    const mapped = buildMappingCandidate(original, target.id, current.projection.fieldMappings);
    if (mapped.ok === false) return refuse();
    const candidate = mapped.document;
    const acceptedDigest = substantiveDigest(candidate, target);
    if (acceptedDigest === null) return refuse();
    const { destination } = provenance.role;
    const observedAt = deps.authoring.now();
    if (!candidate.evidence.some(row => {
      const identity = evidenceIdentity(row);
      return identity.engagementId !== null && identity.consentId === consent.id;
    })) {
      candidate.evidence.push({ ...encodeConsent(consent), id: deps.authoring.newId('ev'), status: 'active',
        observedAt, environment: 'operator workbench' });
    }
    for (const item of current.items) {
      const fields = [reviewerRole, item.sourceField, item.targetField, ...provenance.options.map(option => option.path)];
      if (scanPatterns(fields.map((text, index) => ({ scope: provenance.attemptId, origin: String(index), text })), [], deps.registry).action !== 'allow') return refuse();
      const statement = encodeMappingStatement({
        version: 1, usedD3: false, sourcePath: item.sourceField, targetPath: item.targetField,
        requestDigest: provenance.requestDigest, options: provenance.options, reviewerRole,
      });
      const draft = encodeAttribution({
        feature: 'mapping', statementVersion: 1, usedD3: false, statement, label: 'inferred', target,
        acceptedDigest, requestDigest: provenance.requestDigest, consentId: consent.id, screener: null,
        generator: { kind: destination.kind as 'openai' | 'anthropic' | 'gemini' | 'openai_compatible',
          canonicalBaseUrl: destination.canonicalBaseUrl, requestedModel: destination.requestedModel, match: provenance.matchStatus },
      });
      const id = deps.authoring.newId('ev');
      candidate.evidence.push({ ...draft, id, status: 'active', observedAt, environment: 'operator workbench' });
      candidate.links.push({ id: deps.authoring.newId('link'), kind: 'evidenced_by', from: target, to: { type: 'evidence', id } });
    }
    if (checkDocumentBounds(candidate).length || !deps.allowsEvidence(candidate)) return refuse();
    return { candidate, consent };
  }

  return {
    stageMappingSelection(session, projection, provenance, reviewerRole) {
      const role = reviewerRole.trim();
      build(session, projection, provenance, role);
      const handle = randomUUID();
      staged.set(session, { handle, projection, provenance, reviewerRole: role, document: session.document,
        checks: session.technicalChecks, contract: session.contractValidation });
      return handle;
    },
    acceptLiveMapping(session, selectionHandle) {
      const review = staged.get(session);
      if (!review || review.handle !== selectionHandle) return refuse();
      staged.delete(session);
      if (session.document !== review.document || session.technicalChecks !== review.checks
        || session.contractValidation !== review.contract) return refuse();
      const { candidate, consent } = build(session, review.projection, review.provenance, review.reviewerRole);
      const baseline = latestBaseline(review.document);
      const result = commitAiCandidate(review.document, candidate, 'mapping', consent,
        baseline ? snapshotDocument(review.document, baseline) : null, deps.authoring);
      if (readLiveMappingProvenance(session, review.projection.attemptId) !== review.provenance) return refuse();
      return result;
    },
  };
}
