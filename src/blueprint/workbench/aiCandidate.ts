import type { ConsentRecord } from '../ai/authority';
import { commitMutation, type AuthoringDeps, type EditResult } from '../engagement/authoring';
import { MAX_DOCUMENT_BYTES } from '../engagement/bounds';
import { canonicalize } from '../engagement/canonical';
import { EngagementDocumentSchema, type EngagementDocument, type LinkRecord } from '../engagement/document';
import { checkDocumentBounds, measureSavedBytes } from '../engagement/documentBounds';
import { LINK_RULES, validateReferences } from '../engagement/references';
import { findRecord, isRecordType, type RecordRef } from '../engagement/records';
import { guardDraftIdentifierDelta, guardIdentifiers, preserveClassification } from './aiClassification';
import { validateConsentDelta } from './aiConsentIntegrity';
import { repairEvidence, refreshAffectedNotes, type RepairSelection } from './aiConsistency';
import { aiEvidenceKind, decodeAttribution, decodeConsent, decodeInheritance, evidenceIdentity, substantiveDigest, type EvidenceRecord } from './aiEvidence';

export type WriteMode = 'ordinary' | 'mapping' | 'discovery' | 'verification' | 'qa' | 'link_ranking' | 'contradiction_screening'
  | 'repair_notes' | 'restore_visibility';

export function validateCheckedDelta(before: EngagementDocument, after: EngagementDocument, mode: WriteMode): void {
  if (mode === 'contradiction_screening') {
    function protectedContradictionContent(doc: EngagementDocument) {
      const { discovery, evidence: _evidence, ...fixed } = doc;
      const { contradictions: _contradictions, ...fixedDiscovery } = discovery;
      return { ...fixed, discovery: fixedDiscovery };
    }
    if (!sameValue(protectedContradictionContent(before), protectedContradictionContent(after))) return invalidDelta();
    const addedCount = after.discovery.contradictions.length - before.discovery.contradictions.length;
    if (addedCount < 1
      || !sameValue(before.discovery.contradictions, after.discovery.contradictions.slice(0, before.discovery.contradictions.length))
      || !sameValue(before.evidence, after.evidence.slice(0, before.evidence.length))) return invalidDelta();
    const addedContradictions = after.discovery.contradictions.slice(before.discovery.contradictions.length);
    const addedIds = new Set<string>();
    for (const contradiction of addedContradictions) {
      if (contradiction.status !== 'active' || contradiction.state !== 'open' || contradiction.decisionId !== undefined
        || contradiction.responseIds.length !== 2 || contradiction.responseIds[0] === contradiction.responseIds[1]) {
        return invalidDelta();
      }
      const question = before.discovery.questions.find(item => item.id === contradiction.questionId);
      if (!question || question.status !== 'active' || question.applicability !== 'applicable') return invalidDelta();
      for (const responseId of contradiction.responseIds) {
        const response = before.discovery.responses.find(item => item.id === responseId);
        if (!response || response.status !== 'active' || response.questionId !== contradiction.questionId) return invalidDelta();
      }
      addedIds.add(contradiction.id);
    }
    const newEvidence = after.evidence.slice(before.evidence.length);
    const attributedTargets = new Set<string>();
    let consentRows = 0;
    for (const row of newEvidence) {
      const kind = aiEvidenceKind(row);
      if (kind === 'consent') {
        consentRows++;
        if (consentRows > 1) return invalidDelta();
      } else if (kind === 'attribution') {
        const target = evidenceIdentity(row).target;
        if (!target || target.type !== 'contradiction' || !addedIds.has(target.id) || attributedTargets.has(target.id)) {
          return invalidDelta();
        }
        attributedTargets.add(target.id);
      } else {
        return invalidDelta();
      }
    }
    if (attributedTargets.size !== addedIds.size) return invalidDelta();
    return;
  }
  if (mode !== 'verification' && mode !== 'qa') return invalidDelta();
  function protectedContent(doc: EngagementDocument) {
    const { discovery, scope, evidence: _evidence, ...fixed } = doc;
    const { followUps: _followUps, ...fixedDiscovery } = discovery;
    const { unknowns: _unknowns, ...fixedScope } = scope;
    return { ...fixed, discovery: fixedDiscovery, scope: fixedScope };
  }
  if (!sameValue(protectedContent(before), protectedContent(after))) return invalidDelta();
  const followUps = after.discovery.followUps.length - before.discovery.followUps.length;
  const unknowns = after.scope.unknowns.length - before.scope.unknowns.length;
  if (followUps < 0 || unknowns < 0 || followUps + unknowns !== 1 || (mode === 'qa' && unknowns !== 0)
    || !sameValue(before.discovery.followUps, after.discovery.followUps.slice(0, before.discovery.followUps.length))
    || !sameValue(before.scope.unknowns, after.scope.unknowns.slice(0, before.scope.unknowns.length))
    || !sameValue(before.evidence, after.evidence.slice(0, before.evidence.length))) return invalidDelta();
  const newEvidence = after.evidence.slice(before.evidence.length);
  const kinds = newEvidence.map(aiEvidenceKind);
  if (newEvidence.length > 2 || new Set(kinds).size !== newEvidence.length || newEvidence.some((row, index) => {
    const kind = kinds[index];
    if (kind === 'consent') return false;
    if (kind !== 'attribution') return true;
    const target = evidenceIdentity(row).target;
    return unknowns === 1 ? target?.type !== 'unknown' || target.id !== after.scope.unknowns.at(-1)?.id
      : target?.type !== 'follow_up' || target.id !== after.discovery.followUps.at(-1)?.id;
  })) return invalidDelta();
}

type FeatureMode = Exclude<WriteMode, 'ordinary' | RepairSelection['mode']>;
const sizeTime = '2000-01-01T00:00:00.000Z';

function invalidDelta(): never {
  throw new Error('invalid_ai_delta');
}

function isFeatureMode(mode: WriteMode): mode is FeatureMode {
  return mode === 'mapping' || mode === 'discovery' || mode === 'verification' || mode === 'qa' || mode === 'link_ranking'
    || mode === 'contradiction_screening';
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return canonicalize(a) === canonicalize(b);
}

function targetExists(doc: EngagementDocument, ref: { type: string; id: string }): boolean {
  return isRecordType(ref.type) && !!findRecord(doc, { type: ref.type, id: ref.id });
}

function retirementOnly(before: EvidenceRecord, after: EvidenceRecord): boolean {
  if (before.status !== 'active' || after.status !== 'retired' || !after.retiredReason?.trim()) return false;
  const { status: _beforeStatus, retiredReason: _beforeReason, ...beforeBody } = before;
  const { status: _afterStatus, retiredReason: _afterReason, ...afterBody } = after;
  return sameValue(beforeBody, afterBody);
}

function isLinkTo(link: LinkRecord, target: RecordRef, evidenceId: string): boolean {
  return link.kind === 'evidenced_by' && link.from.type === target.type && link.from.id === target.id
    && link.to.type === 'evidence' && link.to.id === evidenceId;
}

function validateProvenanceDelta(before: EngagementDocument, after: EngagementDocument, mode: WriteMode): void {
  const priorRows = new Map(before.evidence.map(row => [row.id, row]));
  const afterRows = new Map(after.evidence.map(row => [row.id, row]));
  const newTargets = new Map<string, RecordRef>();
  for (const old of before.evidence) {
    const kind = aiEvidenceKind(old);
    if (!kind) continue;
    const next = afterRows.get(old.id);
    const { target } = evidenceIdentity(old);
    if (sameValue(old, next)) {
      if (kind === 'inheritance' && target && !sameValue(findRecord(before, target), findRecord(after, target))) {
        decodeInheritance(old);
      }
      continue;
    }
    if (!target || targetExists(after, target)) return invalidDelta();
    if (kind === 'attribution' && next && retirementOnly(old, next)) continue;
    if (kind === 'inheritance' && !next) continue;
    return invalidDelta();
  }

  for (const next of after.evidence) {
    const kind = aiEvidenceKind(next);
    if (!kind || aiEvidenceKind(priorRows.get(next.id) ?? {})) continue;
    if (priorRows.has(next.id) || !isFeatureMode(mode) || next.status !== 'active' || next.retiredReason !== undefined
      || (next.limitations ?? '') !== '') return invalidDelta();
    if (kind === 'consent') {
      decodeConsent(next);
    } else if (kind === 'attribution') {
      const decoded = decodeAttribution(next);
      if (decoded.feature !== mode || decoded.acceptedDigest !== substantiveDigest(after, decoded.target)) return invalidDelta();
      const target = findRecord(after, decoded.target);
      if (target && 'shareable' in target && target.shareable && !findRecord(before, decoded.target)) return invalidDelta();
      newTargets.set(next.id, decoded.target);
    } else return invalidDelta();
  }
  if (isFeatureMode(mode) && newTargets.size === 0) return invalidDelta();

  const priorLinks = new Map(before.links.map(link => [link.id, link]));
  const afterLinks = new Map(after.links.map(link => [link.id, link]));
  function systemEndpoint(
    link: LinkRecord,
    records: ReadonlyMap<string, EvidenceRecord>,
  ): boolean {
    return [link.from, link.to].some(ref => ref.type === 'evidence' && aiEvidenceKind(records.get(ref.id) ?? {}) !== null);
  }
  for (const link of before.links) {
    if (!systemEndpoint(link, priorRows)) continue;
    const next = afterLinks.get(link.id);
    if (sameValue(link, next)) continue;
    // Ordinary deletion may remove a link whose other endpoint disappears.
    if (!next && (!targetExists(after, link.from) || !targetExists(after, link.to))) continue;
    return invalidDelta();
  }
  for (const link of after.links) {
    if (!systemEndpoint(link, afterRows) || sameValue(link, priorLinks.get(link.id))) continue;
    const target = newTargets.get(link.to.id);
    if (priorLinks.has(link.id) || !target || !isLinkTo(link, target, link.to.id)
      || !LINK_RULES.evidenced_by.from.includes(target.type)) return invalidDelta();
  }

  for (const [id, target] of newTargets) {
    if (LINK_RULES.evidenced_by.from.includes(target.type)
      && after.links.filter(link => isLinkTo(link, target, id)).length !== 1) return invalidDelta();
  }
}

function prepare(
  before: EngagementDocument, proposed: EngagementDocument, mode: WriteMode, deps: AuthoringDeps, selection?: RepairSelection,
): EngagementDocument {
  if (!sameValue(before.revision, proposed.revision) || before.engagementId !== proposed.engagementId) return invalidDelta();
  // Freeze and acceptance history use the kernel's dedicated operations after their host checks.
  if (!sameValue(before.history, proposed.history) || !sameValue(before.attachments, proposed.attachments)) return invalidDelta();
  const original = measureSavedBytes(before, sizeTime);
  if (original.status !== 'ok' || original.bytes > MAX_DOCUMENT_BYTES) return invalidDelta();
  const repair = mode === 'repair_notes' || mode === 'restore_visibility';
  if (!repair && mode !== 'ordinary' && !isFeatureMode(mode)) return invalidDelta();
  let candidate: EngagementDocument;
  if (repair) {
    if (!selection || selection.mode !== mode) return invalidDelta();
    if (selection.revision !== before.revision.number) throw new Error('stale_revision');
    candidate = repairEvidence(before, selection);
    if (!sameValue(candidate, proposed)) return invalidDelta();
  } else {
    if (selection !== undefined) return invalidDelta();
    if (mode === 'verification' || mode === 'qa' || mode === 'contradiction_screening') validateCheckedDelta(before, proposed, mode);
    validateProvenanceDelta(before, proposed, mode);
    candidate = preserveClassification(before, structuredClone(proposed), deps);
    refreshAffectedNotes(before, candidate);
    if (mode === 'verification' || mode === 'qa' || mode === 'contradiction_screening') validateCheckedDelta(before, candidate, mode);
  }
  const parsed = EngagementDocumentSchema.safeParse(candidate);
  if (!parsed.success || validateReferences(parsed.data).length || checkDocumentBounds(parsed.data).length) return invalidDelta();
  const allowedIds = isFeatureMode(mode)
    ? guardIdentifiers(before) && guardIdentifiers(parsed.data)
    : guardDraftIdentifierDelta(before, parsed.data);
  if (!allowedIds) return invalidDelta();
  return parsed.data;
}

export function prepareCandidate(
  before: EngagementDocument, proposed: EngagementDocument, mode: WriteMode, deps: AuthoringDeps, selection?: RepairSelection,
): EngagementDocument {
  try {
    return prepare(before, proposed, mode, deps, selection);
  } catch (error) {
    if (error instanceof Error && error.message === 'stale_revision') throw error;
    if (error instanceof Error && error.message === 'classification_downgrade') throw error;
    return invalidDelta();
  }
}

export function commitAiCandidate(
  before: EngagementDocument, proposed: EngagementDocument, mode: WriteMode, active: ConsentRecord | null,
  baseline: EngagementDocument | null, deps: AuthoringDeps, selection?: RepairSelection,
): EditResult {
  const currentRevision = before.revision.number;
  try {
    const candidate = prepareCandidate(before, proposed, mode, deps, selection);
    if (isFeatureMode(mode) !== (active !== null)) return invalidDelta();
    validateConsentDelta(before, candidate, active, baseline);
    if (mode === 'repair_notes' && sameValue(before, candidate)) return { ok: true, document: before };
    const result = commitMutation(before, candidate, deps);
    if (!result.ok) return invalidDelta();
    const measured = measureSavedBytes(result.document, sizeTime);
    if (measured.status !== 'ok' || measured.bytes > MAX_DOCUMENT_BYTES) return invalidDelta();
    return result;
  } catch (error) {
    if (error instanceof Error && error.message === 'stale_revision') {
      return { ok: false, code: 'stale_revision', message: 'stale_revision', currentRevision };
    }
    return { ok: false, code: 'rejected', message: 'invalid_ai_delta', currentRevision };
  }
}
