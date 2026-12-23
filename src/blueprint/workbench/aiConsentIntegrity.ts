import type { ConsentRecord } from '../ai/authority';
import type { EngagementDocument } from '../engagement/document';
import type { RecordRef } from '../engagement/records';
import {
  aiEvidenceKind, decodeAttribution, decodeConsent, encodeConsent, evidenceIdentity,
  type AttributionV1, type EvidenceRecord, type SavedConsentV1,
} from './aiEvidence';

export type ConsentIssue = {
  attribution: RecordRef | null;
  consentId: string | null;
  kind: 'missing' | 'retired' | 'duplicate' | 'malformed' | 'scope_mismatch' | 'unknown_target';
  severity: 'warning' | 'blocks_projection';
};

type AttributionView = {
  row: EvidenceRecord;
  target: RecordRef | null;
  consentId: string | null;
  parsed: AttributionV1 | null;
};
type ConsentView = { row: EvidenceRecord; parsed: SavedConsentV1 | null };
type LocatedIssue = { issue: ConsentIssue; row: EvidenceRecord; target: RecordRef | null };

function invalidDelta(): never {
  throw new Error('invalid_consent_delta');
}

function tryDecode<T>(row: EvidenceRecord, read: (row: EvidenceRecord) => T): T | null {
  try {
    return read(row);
  } catch {
    return null;
  }
}

function classifyConsent(records: readonly ConsentView[]): ConsentIssue['kind'] | null {
  if (records.length === 0) return 'missing';
  if (records.length > 1) return 'duplicate';
  if (!records[0].parsed) return 'malformed';
  if (records[0].row.status !== 'active') return 'retired';
  return null;
}

function covers(consent: SavedConsentV1, attribution: AttributionV1, engagementId: string): boolean {
  const feature = consent.features.find(scope => scope.feature === attribution.feature);
  const baselineClass = attribution.feature === 'mapping' ? 'D1' : 'D2';
  if (consent.engagementId !== engagementId || !feature || !feature.dataClasses.includes(baselineClass)
    || (attribution.usedD3 && !feature.dataClasses.includes('D3'))) return false;
  const generator = consent.recipients.find(recipient => recipient.binding.role === 'generator')?.binding.destination;
  const screener = consent.recipients.find(recipient => recipient.binding.role === 'screener')?.binding.destination;
  function matches(
    destination: typeof generator,
    recorded: NonNullable<AttributionV1['generator']> | NonNullable<AttributionV1['screener']>,
  ): boolean {
    return !!destination && destination.kind === recorded.kind
      && destination.canonicalBaseUrl === recorded.canonicalBaseUrl && destination.requestedModel === recorded.requestedModel;
  }
  const generatorOk = attribution.generator
    ? (feature.roles.includes('generator') && matches(generator, attribution.generator))
    : (attribution.feature === 'link_ranking' && attribution.screener !== null);
  const screenerOk = !attribution.screener
    || (feature.roles.includes('screener') && matches(screener, attribution.screener));
  return generatorOk && screenerOk;
}

function describe(doc: EngagementDocument) {
  const consentById = new Map<string, ConsentView[]>();
  const attributions = new Map<string, AttributionView>();
  const anonymousRows: EvidenceRecord[] = [];
  for (const row of doc.evidence) {
    switch (aiEvidenceKind(row)) {
      case 'consent': {
        const { consentId } = evidenceIdentity(row);
        if (consentId === null) {
          anonymousRows.push(row);
          break;
        }
        const view = { row, parsed: tryDecode(row, decodeConsent) };
        const previous = consentById.get(consentId);
        if (previous) previous.push(view);
        else consentById.set(consentId, [view]);
        break;
      }
      case 'attribution': {
        const { target, consentId } = evidenceIdentity(row);
        attributions.set(row.id, { row, target, consentId, parsed: tryDecode(row, decodeAttribution) });
        break;
      }
      case 'inheritance':
        if (evidenceIdentity(row).target === null) anonymousRows.push(row);
        break;
      case 'unknown':
        anonymousRows.push(row);
        break;
    }
  }

  const issues: LocatedIssue[] = [];
  const referenced = new Set<string>();
  for (const view of attributions.values()) {
    const { target, consentId, parsed, row } = view;
    if (consentId !== null) referenced.add(consentId);
    const attribution = { type: 'evidence', id: row.id } as const;
    if (!parsed) {
      issues.push({ row, target, issue: {
        attribution, consentId, kind: target ? 'malformed' : 'unknown_target', severity: target ? 'warning' : 'blocks_projection',
      } });
      continue;
    }
    const records = consentById.get(parsed.consentId) ?? [];
    let kind = classifyConsent(records);
    const saved = records[0]?.parsed;
    if (!kind && saved && !covers(saved, parsed, doc.engagementId)) kind = 'scope_mismatch';
    if (kind) issues.push({ row, target, issue: { attribution, consentId, kind, severity: 'warning' } });
  }
  for (const row of anonymousRows) {
    issues.push({ row, target: null, issue: {
      attribution: null, consentId: null,
      kind: aiEvidenceKind(row) === 'consent' ? 'malformed' : 'unknown_target', severity: 'blocks_projection',
    } });
  }
  for (const [consentId, records] of consentById) {
    if (referenced.has(consentId)) continue;
    const kind = classifyConsent(records);
    const row = records[0].row;
    if (kind) issues.push({ row, target: null, issue: { attribution: null, consentId, kind, severity: 'warning' } });
  }
  return { consentById, attributions, issues };
}

export function inspectConsent(doc: EngagementDocument): readonly ConsentIssue[] {
  return describe(doc).issues.map(({ issue }) => issue);
}

export function allowsSavedConsentProjection(doc: EngagementDocument, targets: readonly RecordRef[]): boolean {
  const selected = new Set(targets.map(({ type, id }) => JSON.stringify([type, id])));
  return describe(doc).issues.every(({ target, issue }) => issue.severity !== 'blocks_projection'
    && (!target || !selected.has(JSON.stringify([target.type, target.id]))));
}

function sameEvidence(left: EvidenceRecord, right: EvidenceRecord): boolean {
  return left.id === right.id && left.label === right.label
    && left.sourceRef === right.sourceRef && left.statement === right.statement;
}

function sameReference(left: RecordRef | null, right: RecordRef | null): boolean {
  return left?.type === right?.type && left?.id === right?.id;
}

function issueKey({ row, target, issue }: LocatedIssue): string {
  return JSON.stringify([row.id, target?.type, target?.id, issue.consentId, issue.kind, issue.severity]);
}

function matchesActive(records: readonly ConsentView[], active: ConsentRecord): boolean {
  if (records.length !== 1 || !records[0].parsed || records[0].row.status !== 'active') return false;
  const expected = encodeConsent(active);
  const actual = records[0].row;
  return actual.sourceRef === expected.sourceRef && actual.statement === expected.statement && actual.label === expected.label;
}

function validate(
  before: EngagementDocument,
  after: EngagementDocument,
  active: ConsentRecord | null,
  baseline: EngagementDocument | null,
): void {
  if (before.engagementId !== after.engagementId || (baseline && baseline.engagementId !== before.engagementId)) return invalidDelta();
  const prior = describe(before);
  const candidate = describe(after);
  const snapshot = baseline ? describe(baseline) : null;
  const previousIssues = new Map(prior.issues.map(issue => [issueKey(issue), issue]));
  for (const problem of candidate.issues) {
    const previous = previousIssues.get(issueKey(problem));
    if (!previous || !sameEvidence(previous.row, problem.row)) return invalidDelta();
  }

  const writes = [...candidate.attributions.values()].filter(({ row }) => {
    const old = prior.attributions.get(row.id)?.row;
    return !old || !sameEvidence(old, row);
  });
  const beforeConsentRows = new Set(before.evidence.filter(row => aiEvidenceKind(row) === 'consent').map(row => row.id));
  const newConsentRows = after.evidence.filter(row => aiEvidenceKind(row) === 'consent' && !beforeConsentRows.has(row.id));
  if (!active) {
    if (writes.length || newConsentRows.length) return invalidDelta();
    return;
  }

  if (active.scope.engagementId !== before.engagementId) return invalidDelta();
  const activeId = active.id;
  const previousConsent = prior.consentById.get(activeId) ?? [];
  const previousReferences = [...prior.attributions.values()].some(value => value.consentId === activeId);
  if ((previousConsent.length || previousReferences) && !matchesActive(previousConsent, active)) return invalidDelta();

  if (!writes.length) {
    if (newConsentRows.length) return invalidDelta();
    return;
  }

  if (candidate.issues.some(problem => problem.issue.severity === 'blocks_projection')) return invalidDelta();
  const oldSnapshotRows = snapshot?.consentById.get(activeId) ?? [];
  const oldSnapshotRefs = snapshot && [...snapshot.attributions.values()].some(value => value.consentId === activeId);
  if ((oldSnapshotRows.length || oldSnapshotRefs) && !matchesActive(oldSnapshotRows, active)) return invalidDelta();
  const finalConsent = candidate.consentById.get(activeId) ?? [];
  if (!matchesActive(finalConsent, active) || newConsentRows.some(row => row.id !== finalConsent[0].row.id)) return invalidDelta();
  for (const write of writes) {
    if (!write.parsed || write.consentId !== activeId) return invalidDelta();
    const baselineRow = snapshot?.attributions.get(write.row.id)?.row;
    if (baselineRow && !sameEvidence(baselineRow, write.row)) return invalidDelta();
    if (prior.issues.some(problem => problem.target !== null && sameReference(problem.target, write.target))) return invalidDelta();
  }
}

export function validateConsentDelta(
  before: EngagementDocument,
  after: EngagementDocument,
  active: ConsentRecord | null,
  baseline: EngagementDocument | null,
): void {
  try {
    validate(before, after, active, baseline);
  } catch {
    return invalidDelta();
  }
}
