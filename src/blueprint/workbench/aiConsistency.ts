import type { BaselineRecord, EngagementDocument } from '../engagement/document';
import { projectBaseline, type ProjectedPackageModel } from '../engagement/packages/projection';
import { collectReferences } from '../engagement/references';
import { findRecord, type RecordRef } from '../engagement/records';
import { compareCitation, type CitationRecipe } from './aiCitation';
import { classifyRecords, type ClassificationIndex } from './aiClassification';
import { inspectConsent, type ConsentIssue } from './aiConsentIntegrity';
import {
  aiEvidenceKind, decodeAttribution, decodeInheritance, evidenceIdentity, substantiveDigest, type EvidenceRecord,
} from './aiEvidence';
import { lookupStatementCheck, type StatementChange } from './aiStatementChecks';

export type ConsistencyIssue = {
  attribution: RecordRef | null;
  target: RecordRef | null;
  source: RecordRef | null;
} & (
  | { kind: 'consent'; consent: ConsentIssue }
  | { kind: 'target_changed' | 'target_missing' | 'contradiction_changed' | 'citation_changed' | 'citation_missing' | 'link_changed' | 'visibility' | 'notes' | 'unknown_layout' }
);
export type RepairSelection = {
  mode: 'repair_notes' | 'restore_visibility';
  attributions: readonly RecordRef[];
  revision: number;
};

type AttributionState = {
  row: EvidenceRecord;
  target: RecordRef | null;
  digest: string | null;
  visible: boolean;
  archived: boolean;
  layoutKnown: boolean;
  limitations: string;
  reports: ConsistencyIssue[];
};

const consentLabels: Record<ConsentIssue['kind'], string> = {
  missing: 'Saved AI consent is missing',
  retired: 'Saved AI consent is retired',
  duplicate: 'More than one row records the saved AI consent',
  malformed: 'Saved AI consent or attribution is malformed',
  scope_mismatch: 'Saved AI consent does not match the recorded scope',
  unknown_target: 'The affected record could not be identified',
};
const typeKey = (type: string, id: string) => `${type}:${id}`;
const recordKey = (ref: RecordRef) => typeKey(ref.type, ref.id);
const describeRef = (ref: RecordRef | null) => ref ? `${ref.type} ${ref.id}` : 'unknown record';

export function attributionLabel(issue: ConsistencyIssue | null, surface: 'workbench' | 'limitations'): string {
  if (issue === null) return surface === 'workbench' ? 'AI attribution (as recorded, not protected)' : '';
  switch (issue.kind) {
    case 'target_changed':
      return surface === 'workbench'
        ? 'evidence for an earlier version of this record'
        : 'Supports an earlier version of the target record';
    case 'target_missing': return `Historical AI evidence for missing ${describeRef(issue.target)}`;
    case 'contradiction_changed': return 'explanation may be out of date; review';
    case 'citation_changed': return `Cited ${describeRef(issue.source)} has changed`;
    case 'citation_missing': return `Cited ${describeRef(issue.source)} is missing`;
    case 'link_changed':
      return surface === 'workbench'
        ? `Link to ${describeRef(issue.source)} has changed or been removed`
        : `Supports an earlier link to ${describeRef(issue.source)}`;
    case 'consent': return consentLabels[issue.consent.kind];
    case 'notes': return 'AI evidence notes need a reviewed update';
    case 'visibility': return 'AI attribution needs a reviewed visibility restore';
    case 'unknown_layout': return 'AI evidence layout is unavailable';
  }
}

export function blocksConsistency(issue: ConsistencyIssue): boolean {
  return issue.kind === 'notes' || issue.kind === 'visibility' || issue.kind === 'unknown_layout'
    || (issue.kind === 'consent' && issue.consent.severity === 'blocks_projection');
}

export function consistencyBlockCode(issues: readonly ConsistencyIssue[]): string | undefined {
  if (issues.some(issue => issue.kind === 'visibility')) return 'ai_evidence_visibility_required';
  if (issues.some(issue => issue.kind === 'notes')) return 'ai_evidence_notes_required';
  if (issues.some(blocksConsistency)) return 'ai_evidence_unavailable';
  return undefined;
}

export function isConsistencyBlockCode(code: unknown): boolean {
  return code === 'ai_evidence_visibility_required' || code === 'ai_evidence_notes_required' || code === 'ai_evidence_unavailable';
}

function statementWarnings(doc: EngagementDocument, row: EvidenceRecord, classify: () => ClassificationIndex):
  { acceptedDigest: string; warnings: readonly StatementChange[] } | null {
  try {
    const decoded = decodeAttribution(row);
    const check = lookupStatementCheck(decoded.feature, decoded.statementVersion);
    return check ? { acceptedDigest: decoded.acceptedDigest, warnings: check(doc, row, classify) } : null;
  } catch {
    return null;
  }
}

const warningOrder: Record<StatementChange['kind'], number> = {
  contradiction_changed: 0, citation_changed: 1, citation_missing: 2, link_changed: 3,
};

function sortedChanges(warnings: readonly StatementChange[]): StatementChange[] {
  const unique = new Map(warnings.map(change => [change.kind + ':' + recordKey(change.source), change]));
  return [...unique.values()].sort((a, b) => {
    const order = warningOrder[a.kind] - warningOrder[b.kind];
    if (order) return order;
    const left = recordKey(a.source);
    const right = recordKey(b.source);
    return left < right ? -1 : left > right ? 1 : 0;
  });
}

function targetIsVisible(doc: EngagementDocument, target: RecordRef, connected: ReadonlySet<string>, referenced: ReadonlySet<string>): boolean {
  const record = findRecord(doc, target);
  if (!record) return false;
  if (record.status !== 'retired' || connected.has(recordKey(target))) return true;
  // The internal package prints these histories even after retirement.
  if (['contradiction', 'unknown', 'decision', 'change_request'].includes(target.type)) return true;
  return ['question', 'response', 'assumption', 'deliverable', 'system', 'object'].includes(target.type)
    && referenced.has(recordKey(target));
}

function inspect(
  doc: EngagementDocument,
  options: { allowLegacyLinkChangedNotes?: boolean } = {},
): { attributions: Map<string, AttributionState>; issues: ConsistencyIssue[] } {
  let classification: ClassificationIndex | undefined;
  const classify = () => classification ??= classifyRecords(doc);
  const attributions = new Map<string, AttributionState>();
  const issues: ConsistencyIssue[] = [];
  const connected = new Set(doc.links.flatMap(link => [typeKey(link.from.type, link.from.id), typeKey(link.to.type, link.to.id)]));
  const references = collectReferences(doc);
  const referenced = new Set(references.map(reference => recordKey(reference.to)));
  const systemOwners = new Set(references.filter(reference => reference.to.type === 'system').map(reference => reference.to.id));
  for (const ownership of doc.technical.ownership) {
    for (const override of ownership.fieldOverrides) systemOwners.add(override.owner);
  }
  for (const system of doc.technical.systems) {
    if (systemOwners.has(system.id) || (system.legacy && systemOwners.has(system.legacy.alias))) {
      referenced.add(typeKey('system', system.id));
    }
  }
  const consents = new Map<string, ConsistencyIssue[]>();
  const evidenceById = new Map(doc.evidence.map(row => [row.id, row]));
  for (const consent of inspectConsent(doc)) {
    const id = consent.attribution?.id;
    const row = id ? evidenceById.get(id) : undefined;
    const issue: ConsistencyIssue = {
      kind: 'consent', attribution: consent.attribution, target: row ? evidenceIdentity(row).target : null,
      source: null, consent,
    };
    if (id === undefined) issues.push(issue);
    else {
      const existing = consents.get(id) ?? [];
      existing.push(issue);
      consents.set(id, existing);
    }
  }

  for (const row of doc.evidence) {
    const kind = aiEvidenceKind(row);
    if (kind === 'unknown') {
      issues.push({ kind: 'unknown_layout', attribution: null, target: null, source: null });
      continue;
    }
    if (kind === 'inheritance') {
      try {
        decodeInheritance(row);
      } catch {
        issues.push({ kind: 'unknown_layout', attribution: null, target: evidenceIdentity(row).target, source: null });
      }
      continue;
    }
    if (kind !== 'attribution') continue;

    const attribution = { type: 'evidence', id: row.id } as const;
    const target = evidenceIdentity(row).target;
    const digest = target ? substantiveDigest(doc, target) : null;
    const visible = row.status === 'active' || connected.has(recordKey(attribution));
    const archived = target !== null && digest === null && !visible;
    const statement = statementWarnings(doc, row, classify);
    const reports: ConsistencyIssue[] = [];
    const associatedConsent = consents.get(row.id) ?? [];
    let limitations = '';

    if (!statement) {
      reports.push({ kind: 'unknown_layout', attribution, target, source: null }, ...associatedConsent);
    } else if (archived) {
      reports.push(...associatedConsent);
    } else {
      if (digest === null) reports.push({ kind: 'target_missing', attribution, target, source: null });
      else if (digest !== statement.acceptedDigest) reports.push({ kind: 'target_changed', attribution, target, source: null });
      for (const change of sortedChanges(statement.warnings)) reports.push({ ...change, attribution, target });
      reports.push(...associatedConsent);
      limitations = [...new Set(reports.map(issue => attributionLabel(issue, 'limitations')))].join('\n');
      if (!visible && (limitations !== '' || (target && targetIsVisible(doc, target, connected, referenced)))) {
        reports.push({ kind: 'visibility', attribution, target, source: null });
      }
      const savedLimitations = row.limitations ?? '';
      const legacyBaselineLimitations = options.allowLegacyLinkChangedNotes
        ? [...new Set(reports.filter(issue => issue.kind !== 'link_changed').map(issue => attributionLabel(issue, 'limitations')))].join('\n')
        : null;
      if (savedLimitations !== limitations
        && !(legacyBaselineLimitations !== null && savedLimitations === legacyBaselineLimitations)) {
        reports.push({ kind: 'notes', attribution, target, source: null });
      }
    }
    attributions.set(row.id, { row, target, digest, visible, archived, layoutKnown: statement !== null, limitations, reports });
    issues.push(...reports);
  }
  return { attributions, issues };
}

export function checkConsistency(doc: EngagementDocument): readonly ConsistencyIssue[] {
  return inspect(doc).issues;
}

export function checkCitationRecipes(doc: EngagementDocument, recipes: readonly CitationRecipe[],
  getClassification?: () => ClassificationIndex): readonly StatementChange[] {
  let classification: ClassificationIndex | undefined;
  const classify = getClassification ?? (() => classification ??= classifyRecords(doc));
  return recipes.flatMap(recipe => {
    const state = compareCitation(doc, recipe, classify);
    if (state === 'unchanged') return [];
    return [{ kind: state === 'changed' ? 'citation_changed' : 'citation_missing', source: recipe.ref }];
  });
}

function assignNote(row: EvidenceRecord, text: string): void {
  if (text) row.limitations = text;
  else if (row.limitations !== '') delete row.limitations;
}

/** Update only rows whose target, applicable source, consent finding or visibility changed. */
export function refreshAffectedNotes(before: EngagementDocument, candidate: EngagementDocument): void {
  const prior = inspect(before).attributions;
  for (const [id, state] of inspect(candidate).attributions) {
    const previous = prior.get(id);
    const changed = !previous || state.digest !== previous.digest || state.visible !== previous.visible
      || state.archived !== previous.archived || state.layoutKnown !== previous.layoutKnown
      || state.limitations !== previous.limitations
      || [...state.reports, ...previous.reports].some(report => report.source
        && substantiveDigest(before, report.source) !== substantiveDigest(candidate, report.source));
    if (!changed) continue;
    if (!state.layoutKnown) throw new Error('invalid_ai_delta');
    if (!state.archived) assignNote(state.row, state.limitations);
  }
}

export function repairEvidence(doc: EngagementDocument, preview: RepairSelection): EngagementDocument {
  if (preview.revision !== doc.revision.number) throw new Error('stale_revision');
  const { mode, attributions } = preview;
  if (mode !== 'repair_notes' && mode !== 'restore_visibility') throw new Error('invalid_ai_delta');
  const output = structuredClone(doc);
  const states = inspect(output).attributions;
  const selected = new Set<string>();
  if (!attributions.length) throw new Error('invalid_ai_delta');
  for (const ref of attributions) {
    const state = states.get(ref.id);
    if (ref.type !== 'evidence' || selected.has(ref.id) || !state?.layoutKnown || state.archived) {
      throw new Error('invalid_ai_delta');
    }
    selected.add(ref.id);
    if (mode === 'repair_notes') {
      assignNote(state.row, state.limitations);
    } else {
      if (!state.reports.some(report => report.kind === 'visibility') || state.row.status !== 'retired') throw new Error('invalid_ai_delta');
      state.row.status = 'active';
      delete state.row.retiredReason;
    }
  }
  return output;
}

export function checkInternalBaseline(baseline: BaselineRecord): readonly ConsistencyIssue[] {
  const contents = projectBaseline(baseline, 'internal_full').internal?.content;
  if (!contents) throw new Error('invalid_ai_delta');
  const { attachmentDigests: _digests, ...covered } = contents;
  return inspect({
    ...covered, revision: { number: 1, parentDigest: null, updatedAt: baseline.createdAt },
    history: { baselines: [], acceptances: [] }, attachments: [],
  }, { allowLegacyLinkChangedNotes: true }).issues;
}

export function externalProjection(baseline: BaselineRecord): ProjectedPackageModel {
  return projectBaseline(baseline, 'external_review');
}
