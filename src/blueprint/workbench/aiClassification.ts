import type { AuthoringDeps } from '../engagement/authoring';
import type { EngagementDocument } from '../engagement/document';
import { CoveredContentSchema } from '../engagement/packages/projection';
import { collectReferences, LINK_RULES } from '../engagement/references';
import { listRecords, RECORD_REGISTRY, RECORD_TYPES, type AnyRecord, type RecordRef, type RecordType } from '../engagement/records';
import { aiEvidenceKind, decodeAttribution, encodeInheritance, evidenceIdentity } from './aiEvidence';

export type Classification = Readonly<{ tier: 'D1' | 'D2' | 'D3' | 'D4' | 'unclassified'; withheld: boolean }>;
export type ClassificationIndex = { lookup(ref: RecordRef, field: string): Classification };

export const HOST_ID_PREFIXES: readonly string[] = Object.freeze([...new Set([
  ...Object.values(RECORD_REGISTRY).map(entry => entry.prefix),
  'eng', 'link', 'bl', 'acc', 'cond', 'att',
])]);

const hostPrefixes = new Set(HOST_ID_PREFIXES);
const generatedId = /^([a-z]+)_[a-f0-9]{16}$/;
const idShapedProse = /[a-z]+_[a-f0-9]{8,32}/;

export function containsEngagementId(text: string): boolean {
  return idShapedProse.test(text);
}

function hostId(id: string): boolean {
  const match = generatedId.exec(id);
  return !!match && id === match[0] && hostPrefixes.has(match[1]);
}

type IdOccurrence = readonly [id: string, ...location: string[]];

function* contentIdentifiers(doc: EngagementDocument): IterableIterator<IdOccurrence> {
  yield [doc.engagementId, 'engagement'];
  for (const type of RECORD_TYPES) {
    for (const row of listRecords(doc, type)) {
      yield [row.id, 'record', type];
      if ('legacy' in row) {
        for (const id of row.legacy?.originalConsumerIds ?? []) {
          if (id !== null) yield [id, 'legacy_consumer', type, row.id];
        }
      }
    }
  }
  for (const link of doc.links) {
    yield [link.id, 'link'];
    yield [link.from.id, 'link_from', link.id, link.from.type];
    yield [link.to.id, 'link_to', link.id, link.to.type];
  }
  for (const { from, to, via } of collectReferences(doc)) {
    yield [to.id, 'reference', from.type, from.id, via, to.type];
  }
  for (const record of doc.technical.importDispositions) yield [record.attachmentId, 'import_disposition'];
  for (const row of doc.evidence) {
    const { target, source, engagementId } = evidenceIdentity(row);
    if (target) yield [target.id, 'evidence_target', row.id, target.type];
    if (source) yield [source.id, 'evidence_source', row.id, source.type];
    if (engagementId !== null) yield [engagementId, 'evidence_engagement', row.id];
  }
}

function guardContent(doc: EngagementDocument): boolean {
  for (const [id] of contentIdentifiers(doc)) if (!hostId(id)) return false;
  return true;
}

/** Offline draft edits may preserve foreign IDs at their original locations. */
export function guardDraftIdentifierDelta(before: EngagementDocument, after: EngagementDocument): boolean {
  const preserved = new Map<string, number>();
  for (const occurrence of contentIdentifiers(before)) {
    if (hostId(occurrence[0])) continue;
    const key = JSON.stringify(occurrence);
    preserved.set(key, (preserved.get(key) ?? 0) + 1);
  }
  for (const occurrence of contentIdentifiers(after)) {
    if (hostId(occurrence[0])) continue;
    const key = JSON.stringify(occurrence);
    const remaining = preserved.get(key) ?? 0;
    if (!remaining) return false;
    preserved.set(key, remaining - 1);
  }
  return true;
}

export function guardIdentifiers(doc: EngagementDocument): boolean {
  if (!guardContent(doc) || !doc.attachments.every(attachment => hostId(attachment.id))) return false;
  for (const review of doc.history.acceptances) {
    if (!hostId(review.id) || !hostId(review.baselineId) || (review.supersededById && !hostId(review.supersededById))) return false;
    if (!review.conditions.every(condition => hostId(condition.id))) return false;
  }
  for (const baseline of doc.history.baselines) {
    if (!hostId(baseline.id)) return false;
    const covered = CoveredContentSchema.safeParse(baseline.coveredContent);
    if (!covered.success || !covered.data.attachmentDigests.every(entry => hostId(entry.id))) return false;
    if (!guardContent({ ...doc, ...covered.data })) return false;
  }
  return true;
}

type KnownTier = 'D1' | 'D2' | 'D3';
const fieldTiers: Partial<Record<RecordType, Readonly<Record<string, KnownTier>>>> = {
  question: { text: 'D2', applicability: 'D1', notApplicableReason: 'D2' },
  response: { text: 'D2', respondentRole: 'D2', recordedByRole: 'D2', evidenceLabel: 'D1', respondentRef: 'D3', sourceRef: 'D3' },
  contradiction: { state: 'D1' },
  follow_up: { text: 'D2', ownerRole: 'D2', condition: 'D2', state: 'D1' },
  requirement: { statement: 'D2', kind: 'D1', coverageJustification: 'D2' },
  outcome: { statement: 'D2' },
  inclusion: { statement: 'D2' },
  exclusion: { statement: 'D2' },
  option: { statement: 'D2' },
  assumption: { statement: 'D2', ownerRole: 'D2', condition: 'D2', reviewable: 'D1' },
  constraint: { statement: 'D2' },
  dependency: { statement: 'D2' },
  risk: { statement: 'D2', severity: 'D1', mitigation: 'D2', disposition: 'D2' },
  unknown: { statement: 'D2', ownerRole: 'D2', resolutionCondition: 'D2', critical: 'D1' },
  deliverable: { title: 'D2', description: 'D2', responsibleRole: 'D2' },
  milestone: { title: 'D2', target: 'D3' },
  acceptance_criterion: { statement: 'D2' },
  change_request: { statement: 'D2', state: 'D1', disposition: 'D2' },
  system: { role: 'D1', vendor: 'D2', edition: 'D2', apiVersion: 'D1', authModel: 'D1', evidenceRung: 'D1' },
  transport: { owner: 'D1', product: 'D2', squireRole: 'D1' },
  object: { apiObject: 'D1' },
  ownership: { conflictPolicy: 'D1' },
  mapping: { testsApplicability: 'D1', testsNotApplicableReason: 'D2' },
  rule: { description: 'D2' },
  security_requirement: { statement: 'D2' },
  decision: { statement: 'D2', rationale: 'D2', responsibleRole: 'D2', selectedValue: 'D3' },
  capability: { capability: 'D1', rationale: 'D2' },
};

const unknown: Classification = Object.freeze({ tier: 'unclassified', withheld: true });
const keyOf = (ref: { type: string; id: string }): string => `${ref.type}:${ref.id}`;
type RecordNode = { ref: RecordRef; record: AnyRecord; proseFields: readonly string[] };

function analyze(doc: EngagementDocument) {
  const records = new Map<string, RecordNode>();
  const direct = new Set<string>();
  const proseSources: string[] = [];
  for (const type of RECORD_TYPES) {
    const knownFields = Object.keys(fieldTiers[type] ?? {});
    for (const record of listRecords(doc, type)) {
      const ref = { type, id: record.id };
      const key = keyOf(ref);
      const fields: Record<string, unknown> = record;
      const proseFields = knownFields.filter(field => {
        const value = fields[field];
        return typeof value === 'string' && containsEngagementId(value);
      });
      records.set(key, { ref, record, proseFields });
      if (proseFields.length) proseSources.push(key);
      if ('legacy' in record && record.legacy !== undefined) direct.add(key);
    }
  }

  let projectionBlocked = false;
  for (const row of doc.evidence) {
    const kind = aiEvidenceKind(row);
    if (kind === null) continue;
    const identity = evidenceIdentity(row);
    if (kind === 'consent') {
      if (identity.consentId === null) projectionBlocked = true;
      continue;
    }
    if (!identity.target) {
      projectionBlocked = true;
      continue;
    }
    const target = keyOf(identity.target);
    if (kind === 'inheritance') {
      // An identifiable damaged marker remains withheld across ordinary saves.
      direct.add(target);
      continue;
    }
    try {
      if (decodeAttribution(row).usedD3) direct.add(target);
    } catch {
      direct.add(target);
    }
  }

  const sourcesByTarget = new Map<string, Set<string>>();
  const targetsBySource = new Map<string, Set<string>>();
  function addEdge(targetKey: string, sourceKey: string): void {
    if (!records.has(targetKey)) return;
    if (!records.has(sourceKey)) {
      direct.add(targetKey);
      return;
    }
    const sources = sourcesByTarget.get(targetKey) ?? new Set<string>();
    const targets = targetsBySource.get(sourceKey) ?? new Set<string>();
    sources.add(sourceKey);
    targets.add(targetKey);
    sourcesByTarget.set(targetKey, sources);
    targetsBySource.set(sourceKey, targets);
  }
  for (const link of doc.links) {
    if (link.kind === 'derived_from') addEdge(keyOf(link.from), keyOf(link.to));
  }
  for (const requirement of doc.scope.requirements) {
    const target = keyOf({ type: 'requirement', id: requirement.id });
    for (const id of requirement.sourceResponseIds) addEdge(target, keyOf({ type: 'response', id }));
  }

  const d3 = new Set(direct);
  // Intrinsically private fields stay withheld at projection. Whole-record D3
  // and ID-bearing prose also classify derived records as D3.
  const pending = [...new Set([...direct, ...proseSources])];
  for (let index = 0; index < pending.length; index++) {
    for (const target of targetsBySource.get(pending[index]) ?? []) {
      if (!d3.has(target)) {
        d3.add(target);
        pending.push(target);
      }
    }
  }
  return { records, direct, d3, sourcesByTarget, projectionBlocked };
}

export function classifyRecords(doc: EngagementDocument): ClassificationIndex {
  const { records, d3, projectionBlocked } = analyze(doc);
  return {
    lookup(ref, field) {
      if (projectionBlocked) return unknown;
      const node = records.get(keyOf(ref));
      const rules = fieldTiers[ref.type];
      if (!node || !rules || !Object.hasOwn(rules, field)) return unknown;
      const fields: Record<string, unknown> = node.record;
      const value = fields[field];
      if (typeof value === 'string' ? value.trim() === '' : typeof value !== 'boolean' && typeof value !== 'number') return unknown;
      const tier = d3.has(keyOf(ref)) || node.proseFields.includes(field) ? 'D3' : rules[field];
      return { tier, withheld: tier === 'D3' || node.record.status === 'retired' };
    },
  };
}

/**
 * Exposes record-level D3 inheritance and projection-block state so callers
 * classifying auxiliary projected fields (such as `decision.decidedAt` or
 * `acceptance_criterion.tolerance.value`) still enforce record-level D3
 * inheritance even when `statement` / `selectedValue` are blank.
 */
export function recordClassificationState(doc: EngagementDocument): Readonly<{
  projectionBlocked: boolean;
  hasRecord(ref: RecordRef): boolean;
  isD3(ref: RecordRef): boolean;
}> {
  const { records, d3, projectionBlocked } = analyze(doc);
  return {
    projectionBlocked,
    hasRecord(ref) {
      return records.has(keyOf(ref));
    },
    isD3(ref) {
      return projectionBlocked || !records.has(keyOf(ref)) || d3.has(keyOf(ref));
    },
  };
}

export function preserveClassification(before: EngagementDocument, candidate: EngagementDocument, deps: AuthoringDeps): EngagementDocument {
  const prior = analyze(before);
  const next = analyze(candidate);
  for (const [key, node] of prior.records) {
    const current = next.records.get(key);
    if (!current || next.d3.has(key)) continue;
    if (prior.d3.has(key) || node.proseFields.some(field =>
      fieldTiers[node.ref.type]?.[field] !== 'D3' && !current.proseFields.includes(field),
    )) throw new Error('classification_downgrade');
  }

  const markers: { target: RecordRef; source: RecordRef }[] = [];
  for (const [key, { ref }] of next.records) {
    if (prior.d3.has(key) || next.direct.has(key)) continue;
    for (const source of next.sourcesByTarget.get(key) ?? []) {
      const node = next.records.get(source);
      if (node && (next.d3.has(source) || node.proseFields.length)) markers.push({ target: ref, source: node.ref });
    }
  }
  if (!markers.length) return candidate;

  const output = structuredClone(candidate);
  for (const { target, source } of markers) {
    const id = deps.newId(RECORD_REGISTRY.evidence.prefix);
    output.evidence.push({ ...encodeInheritance({ target, source }), id, status: 'active', observedAt: deps.now() });
    if (LINK_RULES.evidenced_by.from.includes(target.type)) {
      output.links.push({ id: deps.newId('link'), from: target, to: { type: 'evidence', id }, kind: 'evidenced_by' });
    }
  }
  return output;
}
