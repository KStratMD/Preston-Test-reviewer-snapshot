import type { ConsentClass, ConsentOptIn } from '../ai/authority';
import { coveredDigest, latestBaseline } from '../engagement/baselines';
import { digestCanonical } from '../engagement/canonical';
import type { EngagementDocument } from '../engagement/document';
import { deepFreeze } from '../engagement/immutable';
import { deriveReadiness, type Readiness, type ReadinessInputs } from '../engagement/readiness';
import { listRecords, RECORD_TYPES, type AnyRecord, type RecordRef, type RecordType } from '../engagement/records';
import { classifyRecords, guardIdentifiers } from './aiClassification';
import { targetType } from './aiDiscoveryWriter';
import { aiEvidenceKind, decodeAttribution, decodeDiscoveryStatement, evidenceIdentity, substantiveDigest,
  type EvidenceRecord } from './aiEvidence';

export type ProjectionFeature = 'verification' | 'qa';
export type FindingStage = keyof Readiness['stages'];
export type FrozenFinding = Readonly<{
  handle: string;
  stage: FindingStage;
  code: string;
  message: string;
  nextAction: string;
  refs: readonly RecordRef[];
  digest: string;
  occurrence: number;
}>;
export type FindingSnapshot = Readonly<{
  coveredDigest: string;
  digest: string;
  readiness: Readiness;
  findings: readonly FrozenFinding[];
}>;

export type ProjectionRequest = Readonly<{
  feature: ProjectionFeature;
  dataClasses: readonly ConsentClass[];
  optIns: readonly ConsentOptIn[];
  findings?: FindingSnapshot;
  selectedFindings?: readonly string[];
}>;
export type QuoteLocation = Readonly<{ attributionId: string; quoteIndex: number }>;
export type ProjectedQuote = Readonly<{ location: QuoteLocation; text: string; sourceDigest: string }>;
export type ProjectionRecord = Readonly<{
  handle: string;
  type: RecordType;
  visibility: 'visible' | 'withheld';
  fields: Readonly<Record<string, string>>;
  quotes: readonly string[];
}>;
export type ProjectionEntry = Readonly<{
  ref: RecordRef;
  record: ProjectionRecord;
  d3Fields: readonly string[];
  quotes: readonly ProjectedQuote[];
}>;
export type DisclosedFinding = Readonly<{
  handle: string;
  stage: FindingStage;
  code: string;
  explanation: string;
  message?: string;
  nextAction?: string;
  subjects: readonly { handle: string; type: RecordType }[];
}>;
export type RecordProjection = Readonly<{
  feature: ProjectionFeature;
  usedD3: boolean;
  wire: Readonly<{ records: readonly ProjectionRecord[]; findings: readonly DisclosedFinding[] }>;
  entries: readonly ProjectionEntry[];
}>;

const findingExplanations = new Map(Object.entries({
  purpose_missing: 'Engagement purpose is empty.',
  outcomes_missing: 'Add a substantive outcome.',
  requirement_or_deliverable_missing: 'Add a substantive requirement or deliverable.',
  inclusions_exclusions_missing: 'Record both inclusions and exclusions.',
  responsibility_missing: 'Assign the missing responsible role.',
  acceptance_criteria_missing: 'Add a substantive acceptance criterion.',
  commercial_inputs_undispositioned: 'Commercial inputs have no disposition.',
  inclusion_unlinked: 'The inclusion lacks a linked deliverable.',
  inclusion_unresolved_incomplete: 'Record an owner and condition for the unresolved inclusion.',
  contradiction_open: 'The contradiction lacks a decision with a selected value.',
  critical_unknown_unresolved: 'A critical unknown needs resolution.',
  change_request_open: 'The change request awaits disposition.',
  imported_findings_undispositioned: 'Imported findings need a recorded disposition.',
  profile_conflict_selected_mapping: 'Selected mappings conflict with the business-only profile.',
  not_applicable_reason_missing: 'Record the reason integration design is inapplicable.',
  not_applicable_conflicts_profile: 'The integration profile conflicts with the not-applicable marker.',
  requirement_uncovered: 'The requirement lacks coverage or a justification.',
  tolerance_unspecified: 'The acceptance criterion lacks a required tolerance.',
  risk_without_disposition: 'The risk has no disposition.',
  systems_missing: 'The design lacks an active system.',
  objects_missing: 'The design lacks an active object.',
  no_mapping_selected: 'No mapping is selected for delivery.',
  system_incomplete: 'Complete the system role, vendor and authentication model.',
  object_system_unresolved: 'Select the active system for the object.',
  object_api_missing: 'Name the API object.',
  object_key_missing: 'Record a usable key field for the object.',
  ownership_unresolved: 'Complete the ownership rule.',
  transport_unresolved: 'Complete the transport endpoints and owner.',
  mapping_tests_not_applicable_while_selected: 'Restore test applicability or deselect the mapping.',
  design_reference_unresolved: 'Select both active objects for the mapping.',
  ownership_missing: 'Record an ownership rule for the target object.',
  mapping_contract_invalid: 'Repair the mapping contract.',
  golden_cases_missing: 'The mapping needs a synthetic golden case.',
  synthetic_tests_not_run: 'Run the mapping’s synthetic tests.',
  synthetic_tests_stale: 'Re-run the synthetic tests for the current mapping.',
  synthetic_tests_failed: 'Review the mapping or expected synthetic result.',
  contract_not_projectable: 'The technical design cannot produce a complete contract.',
  contract_semantic_issue: 'The current technical contract has a semantic issue.',
  contract_validation_not_run: 'Run validation for the technical contract.',
  contract_validation_stale: 'Re-run validation for the current technical contract.',
  contract_validation_failed: 'Repair and re-validate the technical design.',
  no_baseline: 'Freeze an engagement baseline for review.',
  revoked_or_superseded: 'The baseline acceptance was revoked or superseded.',
  none_recorded: 'No external acceptance is recorded for the baseline.',
  rejected: 'The baseline was rejected.',
  conditional: 'The baseline has conditional acceptance.',
  awaiting_reconfirmation: 'The baseline awaits reconfirmation.',
  audience_digest_unavailable: 'The digest for the reviewed audience is unavailable.',
  audience_digest_mismatch: 'The reviewed audience digest has changed.',
  draft_changed_since_baseline: 'The draft has changed since the baseline.',
}));

type FieldAllowlist = Readonly<Partial<Record<RecordType, readonly string[]>>>;
const contentFieldsV1: FieldAllowlist = {
  question: ['text', 'notApplicableReason'],
  response: ['text', 'respondentRole', 'recordedByRole', 'respondentRef'],
  follow_up: ['text', 'ownerRole', 'condition'],
  requirement: ['statement', 'coverageJustification'],
  outcome: ['statement'],
  inclusion: ['statement'],
  exclusion: ['statement'],
  option: ['statement'],
  assumption: ['statement', 'ownerRole', 'condition'],
  constraint: ['statement'],
  dependency: ['statement'],
  risk: ['statement', 'mitigation', 'disposition'],
  unknown: ['statement', 'ownerRole', 'resolutionCondition'],
  deliverable: ['title', 'description', 'responsibleRole'],
  milestone: ['title', 'target'],
  acceptance_criterion: ['statement'],
  change_request: ['statement', 'disposition'],
  system: ['vendor', 'edition'],
  transport: ['product'],
  mapping: ['testsNotApplicableReason'],
  rule: ['description'],
  security_requirement: ['statement'],
  decision: ['statement', 'rationale', 'responsibleRole', 'selectedValue'],
  capability: ['rationale'],
};
const fieldAllowlistV1: Readonly<Record<ProjectionFeature, FieldAllowlist>> = {
  verification: contentFieldsV1,
  qa: contentFieldsV1,
};
const refKey = (ref: RecordRef): string => ref.type + ':' + ref.id;
const handle = (prefix: 'f' | 'r', index: number): string => prefix + (index + 1).toString().padStart(2, '0');

/** Only versioned content fields can be used as evidence, including on reopen. */
export function recordContent(feature: ProjectionFeature, type: RecordType, record: AnyRecord): [string, string][] {
  const values: Record<string, unknown> = record;
  return (fieldAllowlistV1[feature][type] ?? []).flatMap(field => {
    const value = values[field];
    return typeof value === 'string' && value.trim() ? [[field, value]] : [];
  });
}

export function freezeFindings(doc: EngagementDocument, inputs: ReadinessInputs): FindingSnapshot {
  const covered = coveredDigest(doc);
  const readiness = deriveReadiness(doc, inputs);
  const occurrences = new Map<string, number>();
  const findings: FrozenFinding[] = [];
  for (const stage of Object.keys(readiness.stages) as FindingStage[]) {
    for (const { code, message, nextAction, records } of readiness.stages[stage].findings) {
      const data = { stage, code, message, nextAction, refs: records.map(ref => ({ ...ref })) };
      const digest = digestCanonical(data);
      const occurrence = occurrences.get(digest) ?? 0;
      occurrences.set(digest, occurrence + 1);
      findings.push({ ...data, digest, occurrence, handle: handle('f', findings.length) });
    }
  }
  const digest = digestCanonical({
    covered, readiness, baselineId: inputs.baselineId ?? latestBaseline(doc)?.id ?? null,
    technicalChecks: inputs.technicalChecks ?? null, contractValidation: inputs.contractValidation ?? null,
  });
  return deepFreeze({ coveredDigest: covered, digest, readiness: structuredClone(readiness), findings });
}

/** Resolve a specific saved discovery attribution without exposing its metadata. */
export function savedQuotes(row: EvidenceRecord, ref: RecordRef):
  { acceptedDigest: string; quotes: ProjectedQuote[] } | null {
  if (row.status !== 'active' || aiEvidenceKind(row) !== 'attribution') return null;
  try {
    const attribution = decodeAttribution(row);
    if (attribution.feature !== 'discovery' || refKey(attribution.target) !== refKey(ref)) return null;
    const statement = decodeDiscoveryStatement(attribution.statement);
    if (statement.manifestDigest !== attribution.requestDigest || targetType[statement.kind] !== ref.type) return null;
    const quotes = statement.citations.map((citation, quoteIndex) => ({
      location: { attributionId: row.id, quoteIndex }, text: citation.quote,
      sourceDigest: digestCanonical({ ref: citation.ref, source: statement.sources[citation.sourceIndex] }),
    }));
    return { acceptedDigest: attribution.acceptedDigest, quotes };
  } catch {
    return null;
  }
}

function activeQuotesByTarget(doc: EngagementDocument): Map<string, EvidenceRecord[]> {
  const rows = new Map<string, EvidenceRecord[]>();
  for (const row of doc.evidence) {
    if (row.status !== 'active' || aiEvidenceKind(row) !== 'attribution') continue;
    const { target } = evidenceIdentity(row);
    if (!target) continue;
    const key = refKey(target);
    const matching = rows.get(key) ?? [];
    matching.push(row);
    rows.set(key, matching);
  }
  return rows;
}

function selectedFindings(doc: EngagementDocument, request: ProjectionRequest): readonly FrozenFinding[] {
  if (request.feature !== 'verification' || !request.dataClasses.includes('D1')) return [];
  const snapshot = request.findings;
  if (!snapshot) return [];
  if (snapshot.coveredDigest !== coveredDigest(doc)) throw new Error('stale_findings');
  if (!request.selectedFindings) return snapshot.findings;
  const selected = new Set(request.selectedFindings);
  const result = snapshot.findings.filter(finding => selected.has(finding.handle));
  if (result.length !== request.selectedFindings.length) throw new Error('invalid_finding');
  return result;
}

export function projectRecords(doc: EngagementDocument, request: ProjectionRequest): RecordProjection {
  if (!guardIdentifiers(doc)) throw new Error('ai_identifiers_unavailable');
  const findings = selectedFindings(doc, request);
  const subjects = new Set(findings.flatMap(finding => finding.refs.map(refKey)));
  const classification = classifyRecords(doc);
  const commercial = request.dataClasses.includes('D3') && request.optIns.includes('commercialFields');
  const quotesByTarget = request.dataClasses.includes('D3') && request.optIns.includes('acceptedQuotes')
    ? activeQuotesByTarget(doc) : new Map<string, EvidenceRecord[]>();
  const entries = new Map<string, ProjectionEntry>();

  for (const type of RECORD_TYPES) {
    if (type === 'evidence') continue;
    for (const row of listRecords(doc, type)) {
      const active = row.status === 'active';
      const ref = { type, id: row.id };
      const key = refKey(ref);
      const isSubject = subjects.has(key);
      if (!isSubject && (!active || request.feature === 'verification')) continue;
      const fields: Record<string, string> = {};
      const d3Fields: string[] = [];
      for (const [field, value] of active ? recordContent(request.feature, type, row) : []) {
        const { tier } = classification.lookup(ref, field);
        if (tier === 'D3' && commercial) {
          fields[field] = value;
          d3Fields.push(field);
        } else if ((tier === 'D1' || tier === 'D2') && request.dataClasses.includes(tier)) {
          fields[field] = value;
        }
      }
      const attributionRows = (active ? quotesByTarget.get(key) : undefined) ?? [];
      const current = attributionRows.length ? substantiveDigest(doc, ref) : null;
      const quotes = attributionRows.flatMap(attribution => {
        const saved = savedQuotes(attribution, ref);
        return saved && saved.acceptedDigest === current ? saved.quotes : [];
      });
      const visible = Object.keys(fields).length > 0 || quotes.length > 0;
      if (!visible && !isSubject) continue;
      const record: ProjectionRecord = {
        handle: handle('r', entries.size), type, visibility: visible ? 'visible' : 'withheld', fields,
        quotes: quotes.map(quote => quote.text),
      };
      entries.set(key, { ref, record, d3Fields, quotes });
    }
  }

  const disclosed = findings.map(finding => {
    const explanation = findingExplanations.get(finding.code);
    return {
      handle: finding.handle, stage: finding.stage, code: explanation ? finding.code : 'readiness_finding',
      explanation: explanation ?? 'Review this readiness finding in the Workbench.',
      ...(commercial ? { message: finding.message, nextAction: finding.nextAction } : {}),
      subjects: finding.refs.map(ref => {
        const entry = entries.get(refKey(ref));
        if (!entry) throw new Error('stale_findings');
        return { handle: entry.record.handle, type: ref.type };
      }),
    };
  });
  const localEntries = [...entries.values()];
  return deepFreeze({
    feature: request.feature,
    usedD3: (commercial && disclosed.length > 0) || localEntries.some(entry => entry.d3Fields.length > 0 || entry.quotes.length > 0),
    wire: { records: localEntries.map(entry => entry.record), findings: disclosed },
    entries: localEntries,
  });
}
