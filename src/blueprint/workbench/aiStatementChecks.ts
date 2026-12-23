import { canonicalRecordedDate } from '../discovery/contradictions';
import type { EngagementDocument } from '../engagement/document';
import { findRecord, type RecordRef } from '../engagement/records';
import type { ClassificationIndex } from './aiClassification';
import { checkCitationRecipes } from './aiConsistency';
import { targetType } from './aiDiscoveryWriter';
import { decodeAttribution, decodeContradictionStatement, decodeDiscoveryStatement, decodeLinkRankingStatement,
  decodeMappingStatement, decodeQuestionStatement, decodeVerificationStatement, substantiveDigest,
  type AttributionV1, type EvidenceRecord } from './aiEvidence';

export type StatementChange = {
  kind: 'contradiction_changed' | 'citation_changed' | 'citation_missing' | 'link_changed';
  source: RecordRef;
};
export type StatementCheck = (doc: EngagementDocument, row: EvidenceRecord, classify?: () => ClassificationIndex) => readonly StatementChange[];

const mappingCheck: StatementCheck = (_doc, row) => {
  const attribution = decodeAttribution(row);
  const statement = decodeMappingStatement(row.statement);
  if (attribution.feature !== 'mapping' || attribution.target.type !== 'mapping'
    || attribution.requestDigest !== statement.requestDigest) throw new Error('invalid_evidence');
  return [];
};

const discoveryCheck: StatementCheck = (doc, row) => {
  const attribution = decodeAttribution(row);
  const statement = decodeDiscoveryStatement(row.statement);
  if (attribution.feature !== 'discovery' || attribution.target.type !== targetType[statement.kind]
    || attribution.requestDigest !== statement.manifestDigest || !attribution.usedD3) throw new Error('invalid_evidence');
  return (statement.contradiction?.responses ?? []).flatMap(({ type, id, digest }) => {
    const source = { type, id };
    return findRecord(doc, source)?.status === 'active' && substantiveDigest(doc, source) === digest
      ? [] : [{ kind: 'contradiction_changed' as const, source }];
  });
};

const verificationCheck: StatementCheck = (doc, row, classify) => {
  const attribution = decodeAttribution(row);
  const statement = decodeVerificationStatement(row.statement);
  if (attribution.feature !== 'verification' || (attribution.target.type !== 'follow_up' && attribution.target.type !== 'unknown')
    || attribution.requestDigest !== statement.requestDigest || attribution.usedD3 !== statement.usedD3) throw new Error('invalid_evidence');
  // The finding and snapshot identify the review before the action was added.
  return checkCitationRecipes(doc, statement.citations, classify);
};

const questionCheck: StatementCheck = (doc, row, classify) => {
  const attribution = decodeAttribution(row);
  const statement = decodeQuestionStatement(row.statement);
  if (attribution.feature !== 'qa' || attribution.target.type !== 'follow_up'
    || attribution.requestDigest !== statement.requestDigest || attribution.usedD3 !== statement.usedD3) throw new Error('invalid_evidence');
  // Passage evidence describes the historical extraction, which need not be staged to reopen the file.
  return checkCitationRecipes(doc, statement.citations, classify);
};

const contradictionScreeningCheck: StatementCheck = (doc, row) => {
  const attribution = decodeAttribution(row);
  const statement = decodeContradictionStatement(row.statement);
  if (attribution.feature !== 'contradiction_screening' || attribution.target.type !== 'contradiction'
    || attribution.requestDigest !== statement.requestDigest || attribution.usedD3 !== statement.usedD3) {
    throw new Error('invalid_evidence');
  }
  const changes: StatementChange[] = [];
  const savedQuestion = statement.question;
  if (savedQuestion) {
    const questionSource: RecordRef = { type: 'question', id: savedQuestion.id };
    const questionRow = doc.discovery.questions.find(q => q.id === savedQuestion.id);
    if (!questionRow || questionRow.status !== 'active' || questionRow.applicability !== 'applicable'
      || substantiveDigest(doc, questionSource) !== savedQuestion.digest) {
      changes.push({ kind: 'contradiction_changed', source: questionSource });
    }
  } else {
    // Legacy Round 1 v1 statements (with top-level questionId or without question digest) remain readable
    // (never unknown_layout), while still checking that the question exists and remains active/applicable.
    const targetContradiction = doc.discovery.contradictions.find(c => c.id === attribution.target.id);
    const legacyQuestionId = statement.questionId ?? targetContradiction?.questionId;
    if (legacyQuestionId) {
      const questionSource: RecordRef = { type: 'question', id: legacyQuestionId };
      const questionRow = doc.discovery.questions.find(q => q.id === legacyQuestionId);
      if (!questionRow || questionRow.status !== 'active' || questionRow.applicability !== 'applicable') {
        changes.push({ kind: 'contradiction_changed', source: questionSource });
      }
    }
  }
  for (const { type, id, digest, recordedDate } of statement.responses) {
    const source: RecordRef = { type, id };
    const responseRow = doc.discovery.responses.find(r => r.id === id);
    if (!responseRow || responseRow.status !== 'active'
      || substantiveDigest(doc, source) !== digest
      || (recordedDate !== undefined && canonicalRecordedDate(responseRow.recordedAt) !== recordedDate)) {
      changes.push({ kind: 'contradiction_changed', source });
    }
  }
  return changes;
};

const linkRankingCheck: StatementCheck = (doc, row) => {
  const attribution = decodeAttribution(row);
  const statement = decodeLinkRankingStatement(row.statement);
  if (attribution.feature !== 'link_ranking' || attribution.usedD3
    || attribution.requestDigest !== statement.requestDigest
    || attribution.target.type !== statement.sourceRef.type
    || attribution.target.id !== statement.sourceRef.id) {
    throw new Error('invalid_evidence');
  }
  const activeTarget = findRecord(doc, statement.targetRef)?.status === 'active';
  if (statement.relation === 'response_question') {
    const response = doc.discovery.responses.find(r => r.id === statement.sourceRef.id);
    const intact = response?.status === 'active' && response.questionId === statement.targetRef.id && activeTarget;
    return intact ? [] : [{ kind: 'link_changed', source: statement.targetRef }];
  }
  const intact = activeTarget && doc.links.some(link =>
    link.kind === statement.relation
    && link.from.type === statement.sourceRef.type && link.from.id === statement.sourceRef.id
    && link.to.type === statement.targetRef.type && link.to.id === statement.targetRef.id,
  );
  return intact ? [] : [{ kind: 'link_changed', source: statement.targetRef }];
};

const checks: Readonly<Partial<Record<AttributionV1['feature'], Readonly<Partial<Record<number, StatementCheck>>>>>> =
  Object.freeze({
    mapping: Object.freeze({ 1: mappingCheck }),
    discovery: Object.freeze({ 1: discoveryCheck }),
    verification: Object.freeze({ 1: verificationCheck }),
    qa: Object.freeze({ 1: questionCheck }),
    link_ranking: Object.freeze({ 1: linkRankingCheck }),
    contradiction_screening: Object.freeze({ 1: contradictionScreeningCheck }),
  });

export function lookupStatementCheck(feature: AttributionV1['feature'], version: number): StatementCheck | null {
  return checks[feature]?.[version] ?? null;
}
