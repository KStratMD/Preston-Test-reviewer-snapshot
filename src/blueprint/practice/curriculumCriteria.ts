// Guided-practice D: the closed d2 typed-rule union and the shared typed identifiers scenarios reference. Every rule is
// a named discriminator with strict arguments; there is no path/operator/value evaluator and no keyword grading. C's
// eleven criterion kinds are defined in scenario.ts and retained unchanged by the d2 union there.
import { z } from 'zod';
import { acceptanceState, coveredDigest, latestBaseline } from '../engagement/baselines';
import { canonicalize, digestCanonical } from '../engagement/canonical';
import { projectTechnicalContract, semanticFindings } from '../engagement/contract';
import { LINK_KINDS, PROFILES, type EngagementDocument } from '../engagement/document';
import { projectToV1, roundTripCheck } from '../engagement/interchange/v1Projection';
import { CoveredContentSchema, audienceProjectionDigest, projectBaseline, type Audience } from '../engagement/packages/projection';
import { deriveReadiness, mappingDesignDigest } from '../engagement/readiness';
import { RECORD_TYPES, listRecords, type RecordType } from '../engagement/records';
import { LINK_RULES } from '../engagement/references';
import { BlueprintSpecSchema } from '../schema/blueprintSpec';
import { QUESTIONNAIRE } from '../schema/questionnaire';
import { CONTEXT_FIELDS, Key, type ContextField, type CriterionFeedback, type CriterionTarget, type DAssessmentEvidence, type DReason, type SectionId } from './contracts';
import type { Scenario } from './scenario';
import { LEGACY_ARTIFACT_NAMES } from './legacyExports';

export const Id = z.string().regex(/^[a-z]+_[a-f0-9]{8,32}$/);
export const RecordTypeSchema = z.enum(RECORD_TYPES as [RecordType, ...RecordType[]]);
export const Ref = z.object({ type: RecordTypeSchema, id: Id }).strict();
export const LinkTuple = z.object({ kind: z.enum(LINK_KINDS), from: Ref, to: Ref }).strict();
export const GoldenCase = BlueprintSpecSchema.shape.mappings.element.shape.goldenCases.element;
const GoldenInput = GoldenCase.shape.input;
const GoldenExpected = GoldenCase.shape.expected;

/** d2 golden anchor: the canonical input multiset of one mapping plus the scenario-held canonical expectation per input. */
export const GoldenInputSetAnchor = z.object({
  id: Key, kind: z.literal('golden_input_set'), mappingId: Id,
  entries: z.array(z.object({ input: GoldenInput, expected: GoldenExpected }).strict()).min(1).max(16),
}).strict();

export const TECHNICAL_FIELDS = ['architecture.summary', 'architecture.diagramText', 'operatingNotes', 'implementationNotes', 'v1.exceptions', 'v1.proposal_and_escalation'] as const;
export const OBLIGATIONS = ['active', 'owner', 'structured_value', 'required_tolerance', 'selected_tests_applicable', 'technical_blocker', 'typed_coverage', 'inclusion_disposition'] as const;
/** `conditional_recorded` (a conditional acceptance with at least one condition) lets the first review task grade its own artifact; the other four are plan §5.2's states. */
export const REVIEW_STATES = ['conditional_recorded', 'conditional_dispositioned', 'reconfirmed', 'revoked', 'late_change'] as const;
export const PROJECTION_STATES = ['refused_missing_metadata', 'roundtrip_changed'] as const;
/** Record fields a `baseline_change` may name: a closed list of `type.field` pairs whose values are plain text. */
export const CHANGE_FIELDS = ['transport.product', 'system.vendor', 'object.apiObject'] as const;
export type Obligation = typeof OBLIGATIONS[number];

/** Which obligations are meaningful for which record type; a scenario naming any other combination fails validation. */
export const OBLIGATION_TYPES: Record<Obligation, readonly RecordType[]> = {
  active: RECORD_TYPES.filter(t => t !== 'capability'),
  owner: ['unknown', 'assumption', 'follow_up', 'deliverable', 'inclusion', 'ownership', 'transport'],
  structured_value: ['follow_up', 'outcome', 'exclusion', 'option', 'assumption', 'constraint', 'dependency', 'risk', 'unknown', 'acceptance_criterion', 'milestone', 'change_request', 'system', 'transport', 'object', 'ownership', 'requirement', 'rule', 'security_requirement', 'evidence'],
  required_tolerance: ['acceptance_criterion'],
  selected_tests_applicable: ['mapping'],
  technical_blocker: ['unknown'],
  typed_coverage: ['requirement', 'inclusion', 'acceptance_criterion'],
  inclusion_disposition: ['inclusion'],
};

const BankPath = z.string().min(1).max(80);
/** Scenario-named custom question identifier (never a bank path; validated against the bank and the start document). */
const CustomQuestionId = z.string().regex(/^custom-[a-z0-9-]{1,56}$/);

/**
 * Typed record-field references a learner-created record may be selected through, keyed `holder.field`: the holder record
 * stores the ID of a target record. A closed table taken from engagement `collectReferences`; no arbitrary path.
 */
export const FIELD_RELATIONS = {
  'response.questionId': { holder: 'response', targets: ['question'] },
  'contradiction.questionId': { holder: 'contradiction', targets: ['question'] },
  'contradiction.responseIds': { holder: 'contradiction', targets: ['response'] },
  'contradiction.decisionId': { holder: 'contradiction', targets: ['decision'] },
  'requirement.sourceResponseIds': { holder: 'requirement', targets: ['response'] },
  'option.decisionId': { holder: 'option', targets: ['decision'] },
  'unknown.resolution': { holder: 'unknown', targets: ['decision', 'assumption'] },
  'acceptance_criterion.deliverableId': { holder: 'acceptance_criterion', targets: ['deliverable'] },
  'transport.fromSystemId': { holder: 'transport', targets: ['system'] },
  'transport.toSystemId': { holder: 'transport', targets: ['system'] },
  'object.systemId': { holder: 'object', targets: ['system'] },
  'ownership.objectId': { holder: 'ownership', targets: ['object'] },
  'ownership.ownerSystemId': { holder: 'ownership', targets: ['system'] },
  'mapping.sourceObjectId': { holder: 'mapping', targets: ['object'] },
  'mapping.targetObjectId': { holder: 'mapping', targets: ['object'] },
  'decision.supersededById': { holder: 'decision', targets: ['decision'] },
} as const satisfies Record<string, { holder: RecordType; targets: readonly RecordType[] }>;
export type FieldRelation = keyof typeof FIELD_RELATIONS;
const FIELD_RELATION_KEYS = Object.keys(FIELD_RELATIONS) as [FieldRelation, ...FieldRelation[]];
/**
 * How a learner-created record is found: exactly one record absent from the start document, of `type`, joined to the named
 * scenario `source` record by one typed link (the created record at `createdEnd`) or one typed reference field (the created
 * record as `holder` or `target`). Endpoint/type compatibility is validated with the scenario; no match and more than one
 * match both fail at assessment. There is no count-only or unrelated selection.
 */
export const RelatedSelector = z.object({
  type: RecordTypeSchema, source: Ref,
  relation: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('link'), link: z.enum(LINK_KINDS), createdEnd: z.enum(['from', 'to']) }).strict(),
    z.object({ kind: z.literal('field'), field: z.enum(FIELD_RELATION_KEYS), createdEnd: z.enum(['holder', 'target']) }).strict(),
  ]),
}).strict();
export type RelatedSelectorValue = z.infer<typeof RelatedSelector>;
/** Endpoint/type compatibility of a selector against engagement link rules and the field table; undefined when compatible. */
export function relatedSelectorIssue(selector: RelatedSelectorValue): string | undefined {
  const { type, source, relation } = selector;
  if (relation.kind === 'link') {
    const rule = LINK_RULES[relation.link]; const createdSide = rule[relation.createdEnd]; const sourceSide = rule[relation.createdEnd === 'from' ? 'to' : 'from'];
    return createdSide.includes(type) && sourceSide.includes(source.type) ? undefined : `${relation.link} link cannot join a created ${type} at ${relation.createdEnd} to a ${source.type}`;
  }
  const field = FIELD_RELATIONS[relation.field]; const targets = field.targets as readonly RecordType[];
  const ok = relation.createdEnd === 'holder' ? field.holder === type && targets.includes(source.type) : targets.includes(type) && field.holder === source.type;
  return ok ? undefined : `${relation.field} cannot join a created ${type} as ${relation.createdEnd} to a ${source.type}`;
}
/** A record obligation target: a named scenario record, or exactly one learner-created record selected through a typed relationship to a named scenario record. */
const obligationFields = { obligations: z.array(z.enum(OBLIGATIONS)).min(1).max(OBLIGATIONS.length), disposition: z.enum(['linked', 'unresolved']).optional() };
const ObligationTarget = z.union([
  z.object({ ref: Ref, ...obligationFields }).strict(),
  z.object({ related: RelatedSelector, ...obligationFields }).strict(),
]);

export const D_RULE_IDS = ['ownership_expected', 'tolerance_resolved', 'baseline_change', 'context_complete', 'bank_and_response_provenance', 'decision_replaced', 'record_obligations', 'technical_contract_current', 'technical_ready', 'import_repaired_and_dispositioned', 'review_history', 'packages_current', 'not_applicable_justified', 'technical_fields_complete', 'projection_state', 'legacy_exports_current', 'session_restored', 'simulation_outcome'] as const;
export type DRuleId = typeof D_RULE_IDS[number];

/** The closed d2 rule criteria; `kind` is the rule ID and `args` its strict argument object (§5.2). */
export const DRuleCriterionSchemas = [
  z.object({ id: Key, kind: z.literal('ownership_expected'), args: z.object({ objectId: Id, ownerSystemId: Id, consumerSystemId: Id }).strict() }).strict(),
  z.object({ id: Key, kind: z.literal('context_complete'), args: z.object({ fields: z.array(z.enum(CONTEXT_FIELDS)).min(1).max(CONTEXT_FIELDS.length) }).strict() }).strict(),
  // Questions are selected only by a validated bank path or a scenario-named custom question ID (each must match exactly one question); follow-ups have no typed relationship, so they are graded as named fixture records through record_obligations.
  z.object({ id: Key, kind: z.literal('bank_and_response_provenance'), args: z.object({
    fixtureResponses: z.array(Id).max(16),
    bankPaths: z.array(BankPath).max(8),
    customQuestionIds: z.array(CustomQuestionId).max(4),
  }).strict() }).strict(),
  z.object({ id: Key, kind: z.literal('decision_replaced'), args: z.object({ contradictionId: Id, originalDecisionId: Id, links: z.array(z.object({ kind: z.literal('decided_by'), from: Ref }).strict()).max(16) }).strict() }).strict(),
  z.object({ id: Key, kind: z.literal('record_obligations'), args: z.object({ targets: z.array(ObligationTarget).min(1).max(16) }).strict() }).strict(),
  z.object({ id: Key, kind: z.literal('technical_contract_current'), args: z.object({ mappingIds: z.array(Id).min(1).max(16) }).strict() }).strict(),
  z.object({ id: Key, kind: z.literal('technical_ready'), args: z.object({}).strict() }).strict(),
  z.object({ id: Key, kind: z.literal('import_repaired_and_dispositioned'), args: z.object({ attachmentId: Id }).strict() }).strict(),
  // `any` lets a time-sequenced lesson predicate hold both when its task is checked and at the final snapshot after a later baseline (plan §4 history predicates).
  z.object({ id: Key, kind: z.literal('review_history'), args: z.object({ states: z.array(z.enum(REVIEW_STATES)).min(1).max(REVIEW_STATES.length), baseline: z.enum(['current', 'prior', 'any']), audience: z.enum(['internal_full', 'external_review']) }).strict() }).strict(),
  // Codex Task 2 F2: the stated tolerance is scenario-held data (a few accepted spellings), resolved by a decision derived from the named attributed response.
  z.object({ id: Key, kind: z.literal('tolerance_resolved'), args: z.object({ criterionId: Id, unknownId: Id, sourceResponseId: Id, acceptedValues: z.array(z.string().min(1).max(40)).min(1).max(4) }).strict() }).strict(),
  // Codex Task 2 F3: a reviewed finite late change proved from immutable baseline history: an earlier baseline holds `before`, the latest baseline and the draft hold `after`.
  z.object({ id: Key, kind: z.literal('baseline_change'), args: z.object({ record: Ref, field: z.enum(CHANGE_FIELDS), before: z.string().min(1).max(200), after: z.string().min(1).max(200) }).strict() }).strict(),
  z.object({ id: Key, kind: z.literal('packages_current'), args: z.object({ audiences: z.array(z.enum(['internal_full', 'external_review'])).min(1).max(2) }).strict() }).strict(),
  z.object({ id: Key, kind: z.literal('not_applicable_justified'), args: z.object({ section: z.enum(['integration_design', 'mapping_tests']), profile: z.enum(PROFILES) }).strict() }).strict(),
  z.object({ id: Key, kind: z.literal('technical_fields_complete'), args: z.object({ fields: z.array(z.enum(TECHNICAL_FIELDS)).min(1).max(TECHNICAL_FIELDS.length) }).strict() }).strict(),
  z.object({ id: Key, kind: z.literal('projection_state'), args: z.object({ state: z.enum(PROJECTION_STATES) }).strict() }).strict(),
  z.object({ id: Key, kind: z.literal('session_restored'), args: z.object({}).strict() }).strict(),
  z.object({ id: Key, kind: z.literal('legacy_exports_current'), args: z.object({}).strict() }).strict(),
  z.object({ id: Key, kind: z.literal('simulation_outcome'), args: z.object({ activityId: Key, eventId: Key, outcomeId: Key }).strict() }).strict(),
] as const;

// ---------------------------------------------------------------------------------------------------------------------
// d2 evaluation (plan D Task 2): one switch over the closed rule discriminator. Every rule reads the current document and
// ephemeral server evidence only; learner-created records resolve solely through typed selectors to named scenario
// records, and zero or several matches fail. Feedback is a fixed reason key plus an optional known navigation target.
// ---------------------------------------------------------------------------------------------------------------------
export type DRuleCriterion = z.infer<(typeof DRuleCriterionSchemas)[number]>;
export interface DVerdict { met: boolean; feedback?: CriterionFeedback; target?: CriterionTarget }
type Doc = EngagementDocument;
type Row = Record<string, unknown> & { id: string; status?: string };
const met: DVerdict = { met: true };
const why = (reason: DReason | 'baseline_stale' | 'missing' | 'empty' | 'unexpected_value' | 'not_resolved' | 'decision_invalid' | 'provenance_missing' | 'link_missing' | 'no_baseline' | 'package_missing' | 'package_wrong_baseline' | 'package_digest_mismatch' | 'package_unavailable', target?: CriterionTarget): DVerdict => ({ met: false, feedback: { kind: 'reason', reason }, ...(target ? { target } : {}) });
const findings = (codes: string[], target?: CriterionTarget): DVerdict => ({ met: false, feedback: { kind: 'findings', codes: [...new Set(codes)].sort() }, ...(target ? { target } : {}) });
const blank = (value: unknown): boolean => typeof value !== 'string' || value.trim().length === 0;
const rows = (doc: Doc, type: RecordType): Row[] => listRecords(doc, type) as unknown as Row[];
const row = (doc: Doc, type: RecordType, id: string | undefined): Row | undefined => (id === undefined ? undefined : rows(doc, type).find(r => r.id === id));
const activeRow = (doc: Doc, type: RecordType, id: string | undefined): boolean => row(doc, type, id)?.status === 'active';
const linked = (doc: Doc, kind: string, from: { type: string; id: string }, to: { type: string; id: string }): boolean => doc.links.some(l => l.kind === kind && l.from.type === from.type && l.from.id === from.id && l.to.type === to.type && l.to.id === to.id);
const linksFrom = (doc: Doc, kind: string, type: string, id: string, toType: RecordType): boolean => doc.links.some(l => l.kind === kind && l.from.type === type && l.from.id === id && l.to.type === toType && activeRow(doc, toType, l.to.id));

/** Section that shows a record type (for navigation only). */
export const SECTION_OF: Record<RecordType, SectionId> = {
  question: 'section-discovery', response: 'section-discovery', contradiction: 'section-discovery', follow_up: 'section-discovery', evidence: 'section-discovery', decision: 'section-discovery',
  requirement: 'section-scope', outcome: 'section-scope', inclusion: 'section-scope', exclusion: 'section-scope', option: 'section-scope', assumption: 'section-scope', constraint: 'section-scope', dependency: 'section-scope', risk: 'section-scope', unknown: 'section-scope', capability: 'section-scope',
  deliverable: 'section-delivery', milestone: 'section-delivery', acceptance_criterion: 'section-delivery', change_request: 'section-delivery',
  system: 'section-technical', transport: 'section-technical', object: 'section-technical', ownership: 'section-technical', mapping: 'section-technical', rule: 'section-technical', security_requirement: 'section-technical',
};
const at = (type: RecordType, id?: string): CriterionTarget => ({ section: SECTION_OF[type], recordType: type, ...(id ? { recordId: id } : {}) });

/** The value(s) a typed reference field holds on a record, as referenced record IDs of the named target type. */
function fieldTargets(record: Row, field: FieldRelation, targetType: RecordType): string[] {
  const name = field.split('.')[1];
  if (field === 'unknown.resolution') { const r = record.resolution as { kind?: string; decisionId?: string; assumptionId?: string } | undefined; return r && r.kind === targetType ? [String(targetType === 'decision' ? r.decisionId : r.assumptionId)] : []; }
  const value = record[name]; return Array.isArray(value) ? value.map(String) : typeof value === 'string' ? [value] : [];
}
/** Exactly one active learner-created record (absent from the start document) joined to the named source by the typed relation. */
export function selectRelated(scenario: Scenario, doc: Doc, selector: RelatedSelectorValue): { record: Row } | { reason: 'no_match' | 'ambiguous' } {
  const { type, source, relation } = selector;
  const original = new Set(rows(scenario.startDocument, type).map(r => r.id));
  const matches = rows(doc, type).filter(r => r.status === 'active' && !original.has(r.id)).filter(r => {
    if (relation.kind === 'link') return relation.createdEnd === 'from' ? linked(doc, relation.link, { type, id: r.id }, source) : linked(doc, relation.link, source, { type, id: r.id });
    if (relation.createdEnd === 'holder') return fieldTargets(r, relation.field, source.type).includes(source.id);
    const holder = row(doc, source.type, source.id); return !!holder && fieldTargets(holder, relation.field, type).includes(r.id);
  });
  return matches.length === 1 ? { record: matches[0] } : { reason: matches.length ? 'ambiguous' : 'no_match' };
}

const EVIDENCE_REFERENCE_LABELS = new Set(['reported', 'assumed', 'inferred']);
/** Type-specific structured content (plan §5.2 closed obligation enum). */
function structuredValue(doc: Doc, type: RecordType, r: Row): boolean {
  switch (type) {
    case 'follow_up': return !blank(r.text) && !blank(r.ownerRole) && !blank(r.condition);
    case 'outcome': case 'exclusion': case 'constraint': case 'dependency': case 'security_requirement': case 'option': case 'requirement': return !blank(r.statement);
    case 'assumption': return !blank(r.statement) && !blank(r.condition) && r.reviewable === true;
    case 'risk': return !blank(r.statement) && !blank(r.disposition);
    case 'unknown': return !blank(r.statement) && r.critical === true && Array.isArray(r.blocks) && r.blocks.length > 0 && !blank(r.resolutionCondition);
    case 'acceptance_criterion': return !blank(r.statement) && activeRow(doc, 'deliverable', r.deliverableId as string | undefined);
    case 'milestone': return !blank(r.title) && !blank(r.target);
    case 'change_request': return !blank(r.statement) && r.state === 'dispositioned' && !blank(r.disposition);
    case 'system': return !blank(r.role) && !blank(r.vendor) && !blank(r.authModel);
    case 'transport': return activeRow(doc, 'system', r.fromSystemId as string | undefined) && activeRow(doc, 'system', r.toSystemId as string | undefined) && !blank(r.owner) && !blank(r.squireRole);
    case 'object': return activeRow(doc, 'system', r.systemId as string | undefined) && !blank(r.apiObject) && Array.isArray(r.keyFields) && r.keyFields.length > 0;
    case 'ownership': return activeRow(doc, 'object', r.objectId as string | undefined) && activeRow(doc, 'system', r.ownerSystemId as string | undefined) && !blank(r.conflictPolicy);
    case 'rule': return !blank(r.description);
    case 'evidence': return !blank(r.statement) && !blank(r.sourceRef) && EVIDENCE_REFERENCE_LABELS.has(String(r.label)); // a reference/classification, never a claimed live observation
    default: return false;
  }
}
function obligationMet(doc: Doc, type: RecordType, r: Row, obligation: Obligation, disposition: 'linked' | 'unresolved' | undefined): boolean {
  switch (obligation) {
    case 'active': return r.status === 'active';
    case 'owner': {
      if (type === 'deliverable') return !blank(r.responsibleRole);
      if (type === 'ownership') return activeRow(doc, 'system', r.ownerSystemId as string | undefined);
      if (type === 'transport') return !blank(r.owner);
      if (type === 'inclusion') { const d = r.disposition as { kind: string; ownerRole?: string }; return d.kind === 'linked' || !blank(d.ownerRole); }
      return !blank(r.ownerRole);
    }
    case 'structured_value': return structuredValue(doc, type, r);
    case 'required_tolerance': return (r.tolerance as { required?: boolean } | undefined)?.required === true;
    case 'technical_blocker': return Array.isArray(r.blocks) && r.blocks.includes('technical_handoff');
    case 'selected_tests_applicable': return r.status === 'active' && r.selectedForDelivery === true && r.testsApplicability === 'applicable';
    case 'typed_coverage': // typed links only; a free-text coverageJustification never counts
      if (type === 'requirement') return linksFrom(doc, 'satisfied_by', type, r.id, 'deliverable') || linksFrom(doc, 'tested_by', type, r.id, 'mapping');
      if (type === 'inclusion') return linksFrom(doc, 'delivers', type, r.id, 'deliverable');
      return activeRow(doc, 'deliverable', r.deliverableId as string | undefined) || linksFrom(doc, 'accepts', type, r.id, 'deliverable');
    case 'inclusion_disposition': {
      const d = r.disposition as { kind: string; ownerRole?: string; condition?: string };
      if (d.kind !== disposition) return false;
      return d.kind === 'linked' ? linksFrom(doc, 'delivers', type, r.id, 'deliverable') : !blank(d.ownerRole) && !blank(d.condition);
    }
  }
}

async function recordObligations(scenario: Scenario, doc: Doc, args: Extract<DRuleCriterion, { kind: 'record_obligations' }>['args']): Promise<DVerdict> {
  for (const t of args.targets) {
    let type: RecordType; let r: Row | undefined;
    if ('ref' in t) { type = t.ref.type; r = row(doc, type, t.ref.id); if (!r) return why('missing', at(type, t.ref.id)); }
    else { type = t.related.type; const selected = selectRelated(scenario, doc, t.related); if ('reason' in selected) return why(selected.reason, at(type)); r = selected.record; }
    for (const o of t.obligations) if (!obligationMet(doc, type, r, o, t.disposition)) return why('obligation_unmet', at(type, r.id));
  }
  return met;
}

const RESPONSE_PROVENANCE = ['questionId', 'respondentRole', 'respondentRef', 'recordedByRole', 'recordedAt', 'sourceRef', 'text', 'evidenceLabel'] as const;
const attributed = (r: Row): boolean => r.status === 'active' && !blank(r.respondentRole) && !blank(r.recordedByRole) && !blank(r.recordedAt) && !blank(r.sourceRef) && !blank(r.text) && EVIDENCE_REFERENCE_LABELS.has(String(r.evidenceLabel));
function questionAnswered(doc: Doc, questionKey: string, text: string | undefined): DVerdict {
  const questions = rows(doc, 'question').filter(q => q.status === 'active' && q.questionId === questionKey);
  if (questions.length !== 1) return why(questions.length ? 'ambiguous' : 'no_match', at('question'));
  const question = questions[0];
  if (text !== undefined ? question.text !== text : blank(question.text)) return why('provenance_missing', at('question', question.id)); // bank wording is preserved verbatim
  return rows(doc, 'response').some(r => r.questionId === question.id && attributed(r)) ? met : why('provenance_missing', at('question', question.id));
}
function bankProvenance(scenario: Scenario, doc: Doc, args: Extract<DRuleCriterion, { kind: 'bank_and_response_provenance' }>['args']): DVerdict {
  for (const id of args.fixtureResponses) {
    const current = row(doc, 'response', id); const original = row(scenario.startDocument, 'response', id);
    if (!current || !original || current.status !== 'active') return why('missing', at('response', id));
    if (RESPONSE_PROVENANCE.some(f => canonicalize(current[f] ?? null) !== canonicalize(original[f] ?? null))) return why('overwritten', at('response', id)); // competing answers are preserved, never rewritten
    if (!attributed(current)) return why('provenance_missing', at('response', id));
  }
  for (const path of args.bankPaths) { const v = questionAnswered(doc, path, BANK_TEXT.get(path)); if (!v.met) return v; }
  for (const key of args.customQuestionIds) { const v = questionAnswered(doc, key, undefined); if (!v.met) return v; }
  return met;
}
const BANK_TEXT = new Map(QUESTIONNAIRE.map(q => [q.path, q.question]));

function decisionReplaced(doc: Doc, args: Extract<DRuleCriterion, { kind: 'decision_replaced' }>['args']): DVerdict {
  const original = row(doc, 'decision', args.originalDecisionId);
  if (!original) return why('history_missing', at('decision', args.originalDecisionId)); // the superseded decision stays in history
  const nextId = original.supersededById as string | undefined; const next = row(doc, 'decision', nextId);
  if (!next || next.status !== 'active' || next.supersededById || blank(next.statement) || blank(next.rationale) || blank(next.responsibleRole)) return why('decision_invalid', at('decision', args.originalDecisionId));
  const contradiction = row(doc, 'contradiction', args.contradictionId);
  if (!contradiction || contradiction.status !== 'active' || contradiction.state !== 'resolved' || contradiction.decisionId !== next.id) return why('not_resolved', at('contradiction', args.contradictionId));
  if (!(contradiction.responseIds as string[]).every(id => activeRow(doc, 'response', id))) return why('history_missing', at('contradiction', args.contradictionId));
  for (const l of args.links) {
    if (linked(doc, 'decided_by', l.from, { type: 'decision', id: original.id })) return why('old_link_retained', at(l.from.type, l.from.id));
    if (!activeRow(doc, l.from.type, l.from.id) || !linked(doc, 'decided_by', l.from, { type: 'decision', id: next.id })) return why('link_missing', at(l.from.type, l.from.id));
  }
  return met;
}

/** Named mappings selected with current passing checks, and a current valid contract (validator evidence bound to its digest). */
function contractCurrent(doc: Doc, mappingIds: readonly string[], evidence: DAssessmentEvidence): DVerdict {
  const contract = projectTechnicalContract(doc);
  if (contract.ok === false) return findings(contract.unsupported.map(() => 'contract_not_projectable'), { section: 'section-technical' });
  const semantic = semanticFindings(contract.contract); if (semantic.length) return why('contract_invalid', { section: 'section-technical' });
  for (const id of mappingIds) {
    const m = doc.technical.mappings.find(x => x.id === id);
    if (!m || m.status !== 'active' || !m.selectedForDelivery || m.testsApplicability !== 'applicable') return why('obligation_unmet', at('mapping', id));
    const check = evidence.technicalChecks[id];
    if (!check) return why('check_missing', at('mapping', id));
    if (check.coveredDesignDigest !== mappingDesignDigest(m)) return why('check_stale', at('mapping', id));
    if (!check.ok || check.goldenPassed !== check.goldenTotal) return why('check_failed', at('mapping', id));
  }
  const v = evidence.contractValidation;
  if (!v) return why('validation_missing', { section: 'section-technical' });
  if (v.coveredContractDigest !== contract.digest) return why('validation_stale', { section: 'section-technical' });
  return v.ok ? met : why('contract_invalid', { section: 'section-technical' });
}
const audienceDigestFor = (doc: Doc) => (baselineId: string, audience: Audience): string | undefined => { const b = doc.history.baselines.find(x => x.id === baselineId); return b ? audienceProjectionDigest(projectBaseline(b, audience)) : undefined; };
const readinessOf = (doc: Doc, evidence: DAssessmentEvidence) => deriveReadiness(doc, { technicalChecks: evidence.technicalChecks, contractValidation: evidence.contractValidation, audienceDigestFor: audienceDigestFor(doc) });

function reviewHistory(doc: Doc, args: Extract<DRuleCriterion, { kind: 'review_history' }>['args']): DVerdict {
  const latest = latestBaseline(doc); if (!latest) return why('no_baseline', { section: 'section-readiness' });
  const onTarget = (baselineId: string) => doc.history.baselines.some(b => b.id === baselineId) && (args.baseline === 'any' || (args.baseline === 'current' ? baselineId === latest.id : baselineId !== latest.id));
  const digest = audienceDigestFor(doc);
  const valid = doc.history.acceptances.filter(a => a.audience === args.audience && onTarget(a.baselineId) && digest(a.baselineId, a.audience) === a.audienceDigest); // Codex Task 2 F4: one audience throughout
  for (const state of args.states) {
    let ok = false;
    if (state === 'conditional_recorded') ok = valid.some(a => a.disposition === 'accepted_with_conditions' && a.conditions.length > 0);
    if (state === 'conditional_dispositioned') ok = valid.some(a => a.disposition === 'accepted_with_conditions' && a.conditions.length > 0 && a.conditions.every(c => c.disposition && !blank(c.disposition.statement)));
    if (state === 'reconfirmed') ok = valid.some(a => a.disposition === 'accepted_with_conditions' && a.conditions.every(c => c.disposition) && valid.some(b => b.id === a.supersededById && b.disposition === 'accepted' && b.baselineId === a.baselineId && b.audience === a.audience));
    if (state === 'revoked') ok = valid.some(a => !!a.revokedAt && !blank(a.revokedReason));
    if (state === 'late_change') ok = valid.some(a => a.baselineId !== latest.id) && !acceptanceState(doc, latest.id, digest).current; // closing an old baseline's conditions never accepts the new baseline
    if (!ok) return why('history_missing', { section: 'section-readiness' });
  }
  return met;
}

/**
 * Canonical digest of the server technical evidence a package is generated with. The audience projection digest excludes
 * readiness display, so a d2 package marker also records this digest: a package rendered before checks changed is no
 * longer the current technical package (a draft export stays allowed; it just earns no package credit).
 */
export const technicalEvidenceDigest = (evidence: Pick<DAssessmentEvidence, 'technicalChecks' | 'contractValidation'>): string =>
  digestCanonical({ technicalChecks: evidence.technicalChecks, contractValidation: evidence.contractValidation ?? null });
function packagesCurrent(doc: Doc, audiences: readonly Audience[], evidence: DAssessmentEvidence): DVerdict {
  const latest = latestBaseline(doc); if (!latest) return why('no_baseline', { section: 'section-readiness' });
  if (coveredDigest(doc) !== latest.digest) return why('baseline_stale', { section: 'section-readiness' });
  for (const audience of audiences) {
    const marker = evidence.packages[audience];
    if (!marker || marker.audience !== audience) return why('package_missing', { section: 'section-packages' });
    if (marker.baselineId !== latest.id) return why('package_wrong_baseline', { section: 'section-packages' });
    let expected: string; try { expected = audienceProjectionDigest(projectBaseline(latest, audience)); } catch { return why('package_unavailable', { section: 'section-packages' }); }
    if (expected !== marker.audienceDigest) return why('package_digest_mismatch', { section: 'section-packages' });
    if (marker.technicalEvidenceDigest !== technicalEvidenceDigest(evidence)) return why('package_evidence_stale', { section: 'section-packages' }); // regenerate after the checks changed
  }
  return met;
}

const TECHNICAL_FIELD_GETTERS: Record<typeof TECHNICAL_FIELDS[number], (doc: Doc) => boolean> = {
  'architecture.summary': d => !blank(d.technical.architecture.summary), 'architecture.diagramText': d => !blank(d.technical.architecture.diagramText),
  'v1.proposal_and_escalation': d => d.technical.v1.exceptions.some(e => (e.disposition === 'propose_create' || e.disposition === 'propose_correction') && !blank(e.description)) && d.technical.v1.exceptions.some(e => e.disposition === 'escalate' && !blank(e.description)),
  operatingNotes: d => !blank(d.technical.operatingNotes), implementationNotes: d => !blank(d.technical.implementationNotes), 'v1.exceptions': d => d.technical.v1.exceptions.length > 0,
};
const CONTEXT_GETTERS: Record<ContextField, (doc: Doc) => string> = {
  'context.purpose': d => d.context.purpose, 'context.currentProcess': d => d.context.currentProcess, 'context.deliveryProcess': d => d.context.deliveryProcess, 'context.responsibleStaffRole': d => d.context.responsibleStaffRole,
};

const normalizedValue = (value: unknown): string => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').toLowerCase() : '');
/** The stated tolerance on the named criterion, resolved by an active unsuperseded decision derived from the named source response. */
function toleranceResolved(doc: Doc, args: Extract<DRuleCriterion, { kind: 'tolerance_resolved' }>['args']): DVerdict {
  const criterion = doc.delivery.acceptanceCriteria.find(c => c.id === args.criterionId);
  if (!criterion || criterion.status !== 'active' || criterion.tolerance.required !== true) return why('obligation_unmet', at('acceptance_criterion', args.criterionId));
  if (!args.acceptedValues.map(normalizedValue).includes(normalizedValue(criterion.tolerance.value))) return why('unexpected_value', at('acceptance_criterion', args.criterionId)); // never an invented commitment
  const unknown = doc.scope.unknowns.find(u => u.id === args.unknownId); const resolution = unknown?.resolution;
  if (!unknown || unknown.status !== 'active' || !resolution || resolution.kind !== 'decision') return why('not_resolved', at('unknown', args.unknownId));
  const decision = row(doc, 'decision', resolution.decisionId);
  if (!decision || decision.status !== 'active' || decision.supersededById) return why('decision_invalid', at('unknown', args.unknownId));
  if (!activeRow(doc, 'response', args.sourceResponseId) || !linked(doc, 'derived_from', { type: 'decision', id: decision.id }, { type: 'response', id: args.sourceResponseId })) return why('provenance_missing', at('decision', decision.id)); // the decision must come from the attributed answer
  return met;
}
const changeValue = (content: { technical: Doc['technical'] }, record: { type: string; id: string }, field: typeof CHANGE_FIELDS[number]): unknown => {
  const [type, name] = field.split('.') as [RecordType, string];
  if (record.type !== type) return undefined;
  const list = (type === 'transport' ? content.technical.transports : type === 'system' ? content.technical.systems : content.technical.objects) as unknown as Row[];
  return list.find(r => r.id === record.id)?.[name];
};
/** A finite reviewed change: an earlier baseline holds `before`; the latest (later) baseline and the current draft hold `after`. Baselines are immutable, so history cannot be replayed from the draft. */
function baselineChange(doc: Doc, args: Extract<DRuleCriterion, { kind: 'baseline_change' }>['args']): DVerdict {
  const target = at(args.record.type, args.record.id);
  if (changeValue(doc, args.record, args.field) !== args.after) return why('unexpected_value', target);
  const baselines = doc.history.baselines; const latestIndex = baselines.length - 1;
  if (latestIndex < 0) return why('no_baseline', { section: 'section-readiness' });
  const valueAt = (index: number) => { const parsed = CoveredContentSchema.safeParse(baselines[index].coveredContent); return parsed.success ? changeValue(parsed.data, args.record, args.field) : undefined; };
  if (valueAt(latestIndex) !== args.after) return why('baseline_stale', { section: 'section-readiness' }); // the change is not yet frozen in a baseline
  for (let i = 0; i < latestIndex; i++) if (valueAt(i) === args.before) return met;
  return why('history_missing', { section: 'section-readiness' }); // no reviewed baseline from before the change
}

/** Evaluates one d2 typed rule against the current document and ephemeral evidence. */
export function evaluateDRule(scenario: Scenario, doc: Doc, criterion: DRuleCriterion, evidence: DAssessmentEvidence): Promise<DVerdict> | DVerdict {
  switch (criterion.kind) {
    case 'ownership_expected': {
      const matches = doc.technical.ownership.filter(o => o.status === 'active' && o.objectId === criterion.args.objectId);
      if (matches.length !== 1) return why(matches.length ? 'ambiguous' : 'no_match', at('ownership'));
      const ownership = matches[0];
      return ownership.ownerSystemId === criterion.args.ownerSystemId && ownership.consumerSystemIds.includes(criterion.args.consumerSystemId) && activeRow(doc, 'system', ownership.ownerSystemId) && activeRow(doc, 'system', criterion.args.consumerSystemId) ? met : why('obligation_unmet', at('ownership', ownership.id));
    }
    case 'tolerance_resolved': return toleranceResolved(doc, criterion.args);
    case 'baseline_change': return baselineChange(doc, criterion.args);
    case 'context_complete': {
      const fields = [...new Set(criterion.args.fields)].filter(field => blank(CONTEXT_GETTERS[field](doc)));
      return fields.length ? why('empty', { section: 'section-engagement', fields }) : met;
    }
    case 'bank_and_response_provenance': return bankProvenance(scenario, doc, criterion.args);
    case 'decision_replaced': return decisionReplaced(doc, criterion.args);
    case 'record_obligations': return recordObligations(scenario, doc, criterion.args);
    case 'technical_contract_current': return contractCurrent(doc, criterion.args.mappingIds, evidence);
    case 'technical_ready': {
      const stage = readinessOf(doc, evidence).stages.technical_handoff_ready;
      if (stage.status !== 'met') return findings(stage.findings.map(f => f.code), { section: 'section-readiness' });
      return stage.integrationReady === true ? met : why('not_integration_ready', { section: 'section-readiness' }); // business-only handoff is never integration-ready
    }
    case 'import_repaired_and_dispositioned': {
      const attachment = doc.attachments.find(a => a.id === criterion.args.attachmentId);
      if (!attachment) return why('missing', { section: 'section-technical' });
      const contract = projectTechnicalContract(doc);
      const repaired = contract.ok === true && semanticFindings(contract.contract).length === 0;
      const dispositioned = doc.technical.importDispositions.some(d => d.attachmentId === attachment.id && !blank(d.statement));
      const codes = new Set(readinessOf(doc, evidence).stages.technical_handoff_ready.findings.map(f => f.code));
      if (!repaired || codes.has('contract_semantic_issue')) return why('not_repaired', { section: 'section-technical' }); // acknowledgement never repairs the current contract
      if (!dispositioned || codes.has('imported_findings_undispositioned')) return why('not_dispositioned', { section: 'section-technical' }); // a repair still leaves the historical findings to disposition
      return met;
    }
    case 'review_history': return reviewHistory(doc, criterion.args);
    case 'packages_current': return packagesCurrent(doc, criterion.args.audiences, evidence);
    case 'not_applicable_justified': {
      const { section, profile } = criterion.args;
      if (doc.context.profile !== profile) return why('profile_mismatch', { section: 'section-engagement' });
      if (section === 'integration_design') {
        if (!doc.technical.notApplicable.some(n => n.section === section && !blank(n.reason))) return why('reason_missing', { section: 'section-technical' });
        const codes = readinessOf(doc, evidence).stages.technical_handoff_ready.findings.map(f => f.code);
        const conflicts = codes.filter(c => c === 'not_applicable_reason_missing' || c === 'profile_conflict_selected_mapping' || c === 'not_applicable_conflicts_profile');
        return conflicts.length ? findings(conflicts, { section: 'section-technical' }) : met;
      }
      return doc.technical.mappings.some(m => m.status === 'active' && m.testsApplicability === 'not_applicable' && !blank(m.testsNotApplicableReason) && !m.selectedForDelivery) ? met : why('reason_missing', { section: 'section-technical' });
    }
    case 'technical_fields_complete': return criterion.args.fields.every(f => TECHNICAL_FIELD_GETTERS[f](doc)) ? met : why('empty', { section: 'section-technical' });
    case 'projection_state': {
      if (criterion.args.state === 'refused_missing_metadata') { const p = projectToV1(doc); return p.ok === false && p.unsupported.some(u => u.path.startsWith('metadata.')) ? met : why('projection_unexpected', { section: 'section-technical' }); }
      const attachment = 'originalPolicy' in scenario && scenario.originalPolicy.kind === 'bundled_v1' ? doc.attachments[0] : undefined;
      if (!attachment) return why('missing', { section: 'section-technical' });
      const trip = roundTripCheck(doc, attachment.id); // recomputed here; remembered UI text is never graded
      return trip.hash !== undefined && !trip.faithful && trip.differences.length > 0 ? met : why('projection_unexpected', { section: 'section-technical' });
    }
    case 'legacy_exports_current': {
      const marker = evidence.legacyExport;
      if (!marker) return why('evidence_missing', { section: 'section-technical' });
      if (marker.revision !== doc.revision.number || marker.coveredDigest !== coveredDigest(doc)) return why('evidence_stale', { section: 'section-technical' });
      return LEGACY_ARTIFACT_NAMES.every(name => marker.inspected.includes(name)) ? met : why('evidence_missing', { section: 'section-technical' });
    }
    case 'session_restored': return evidence.restoredSession ? met : why('evidence_missing', { section: 'section-packages' });
    case 'simulation_outcome': {
      const marker = evidence.simulations[`${criterion.args.activityId}:${criterion.args.eventId}`];
      if (!marker || marker.activityId !== criterion.args.activityId || marker.eventId !== criterion.args.eventId) return why('evidence_missing', { section: 'section-engagement' });
      if (marker.revision !== doc.revision.number || marker.coveredDigest !== coveredDigest(doc)) return why('evidence_stale', { section: 'section-engagement' });
      return marker.outcomeId === criterion.args.outcomeId ? met : why('unexpected_value', { section: 'section-engagement' });
    }
  }
}
