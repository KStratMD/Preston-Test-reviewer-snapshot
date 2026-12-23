// Guided-practice C/D: versioned scenario contracts, allowlisted bundled repository and the shared invariant validator
// applied at live-edit precommit, restore and checkpoint reset. Scenario files are reviewed data: no executable content.
// c1 (C's schema, unchanged) and d2 (D's additions) are strict, separate branches selected by `scenarioSchemaVersion`.
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { PROFILES, STAGES, type EngagementDocument } from '../engagement/document';
import { findRecord, type RecordType } from '../engagement/records';
import { canonicalize, digestCanonical } from '../engagement/canonical';
import { deepFreeze } from '../engagement/immutable';
import { parseEngagementFile } from '../engagement/persistence';
import { QUESTIONNAIRE } from '../schema/questionnaire';
import { AUTHORING_OPS, CURRICULUM_VERSION, GRADER_VERSION, Key, LIMITS, SCENARIO_SCHEMA_VERSION, SECTION_IDS, type LessonTaskDTO } from './contracts';
import { DRuleCriterionSchemas, GoldenCase, GoldenInputSetAnchor, Id, LinkTuple, OBLIGATION_TYPES, Ref, RecordTypeSchema, relatedSelectorIssue } from './curriculumCriteria';
import { C1_COMMANDS, C1_PATHS, D2_COMMANDS, D2_LIMITS, D_PATHS, OUTCOME_GROUPS, VERSION_POLICIES, policyForScenarioSchema, type PolicyId } from './versionPolicy';

const Short = z.string().min(1).max(2000);
/** Mandatory abstention outcome for practice mistake classification (never allowed as an authored bucket ID). */
export const MISTAKE_UNCLASSIFIED = 'unclassified' as const;
export const MAX_MISTAKE_BUCKETS_PER_TASK = 8;

export const MistakeBucketSchema = z.object({
  id: Key,
  label: z.string().min(1).max(160),
  description: Short,
  criterionIds: z.array(Key).min(1).max(12),
  feedbackReasons: z.array(Key).min(1).max(12).optional(),
  hint: Short,
}).strict();
export type MistakeBucket = z.infer<typeof MistakeBucketSchema>;

export const NEUTRAL_GENERIC_LESSON_HINT = 'Review the task requirements and check your work against each failed criterion.' as const;
export const NEUTRAL_CLASSIFIER_LESSON_SUMMARY = 'Classify the unmet criteria using the supplied grader results and mistake categories.' as const;

function normalizeProtected(text: string): string {
  return text.toLowerCase().replace(/\s+/gu, ' ').trim();
}

/** Returns true if `text` contains any normalized >=12-char substring of the task's solution or correct choices. */
export function containsProtectedSolution(task: ScenarioTask, text: string): boolean {
  const correctChoices = task.questions.flatMap(question =>
    question.choices.filter(choice => choice.id === question.correctChoiceId).map(choice => choice.text));
  const protectedText = [...task.solution, ...correctChoices].map(normalizeProtected).filter(value => value.length >= 12);
  const candidate = normalizeProtected(text);
  return protectedText.some(secret => candidate.includes(secret));
}

const WORD_CHAR_AT_END = /[\p{L}\p{N}]$/u;
const WORD_CHAR_AT_START = /^[\p{L}\p{N}]/u;
/** Quotes and brackets of any script, with any whitespace, at a hint's edges: always wrapping, never content. */
const LEADING_WRAPPERS = /^[\p{Pi}\p{Pf}\p{Ps}\p{Pe}"'`\s]+/u;
const TRAILING_WRAPPERS = /[\p{Pi}\p{Pf}\p{Ps}\p{Pe}"'`\s]+$/u;
/** Other punctuation glued to the first or last letter or digit of a hint (`Check tax.`). */
const LEADING_ATTACHED_PUNCTUATION = /^\p{P}+(?=[\p{L}\p{N}])/u;
const TRAILING_ATTACHED_PUNCTUATION = /(?<=[\p{L}\p{N}])\p{P}+$/u;

/**
 * True if `hint` occurs in `candidate` without being glued to a letter or digit on a side where the hint itself
 * is one. Symbol edges match as plain substrings: `!=` is found in `x!=-1` and also in `!==`, because operator
 * runs cannot be split into tokens reliably, and a false match only withholds the classifier.
 */
function containsBounded(candidate: string, hint: string): boolean {
  const guardStart = WORD_CHAR_AT_START.test(hint);
  const guardEnd = WORD_CHAR_AT_END.test(hint);
  for (let at = candidate.indexOf(hint); at !== -1; at = candidate.indexOf(hint, at + 1)) {
    const before = candidate.slice(0, at);
    const after = candidate.slice(at + hint.length);
    if (guardStart && WORD_CHAR_AT_END.test(before)) continue;
    if (guardEnd && WORD_CHAR_AT_START.test(after)) continue;
    return true;
  }
  return false;
}

/**
 * The comparable core of a hint, trimmed until stable: quotes and brackets of any script at either edge, spaced
 * or not (`" Check tax "`, guillemets), and other punctuation glued to the first or last letter or digit
 * (`Check tax.`). A detached symbol stays (`Use !`), so symbol-only hints keep their operators (`"!="` is `!=`).
 */
function hintCore(raw: string): string {
  let hint = normalizeProtected(raw);
  for (let previous = ''; previous !== hint;) {
    previous = hint;
    hint = hint.replace(LEADING_WRAPPERS, '').replace(TRAILING_WRAPPERS, '')
      .replace(LEADING_ATTACHED_PUNCTUATION, '').replace(TRAILING_ATTACHED_PUNCTUATION, '');
  }
  // A hint made only of wrappers (`[]`, `""`) is itself the content: compare it exactly.
  return hint === '' ? normalizeProtected(raw) : hint;
}

/**
 * Returns true if `text` carries any authored hint of the task (hints never go to a classifier).
 * Text is compared after lowercasing and collapsing whitespace. A prose hint drops punctuation glued to its
 * edges (`Check tax.` is found in `Check tax!`); a symbol-only hint stays exact. A core of 12 or more
 * characters matches as a substring; a shorter one must not be glued to a letter or digit where it starts or
 * ends with one, so `use purpose` is not found inside `reuse purposeful`. Symbol edges are not guarded.
 */
export function containsTaskHint(task: Pick<ScenarioTask, 'hints'>, text: string): boolean {
  const candidate = normalizeProtected(text);
  return task.hints.some(raw => {
    const hint = hintCore(raw);
    if (hint === '') return false;
    return hint.length >= 12 ? candidate.includes(hint) : containsBounded(candidate, hint);
  });
}

/** Every authored bucket string that goes on the classifier wire (criterion IDs are task-defined, not authored per bucket). */
function bucketRepeatsHint(task: Pick<ScenarioTask, 'hints'>, bucket: Pick<MistakeBucket, 'id' | 'label' | 'description' | 'feedbackReasons'>): boolean {
  return [bucket.id, bucket.label, bucket.description, ...(bucket.feedbackReasons ?? [])].some(text => containsTaskHint(task, text));
}

// Anchors: fixture obligations that every task's assessment re-checks (unless a task explicitly relaxes one).
const C1_ANCHORS = [
  z.object({ id: Key, kind: z.literal('active'), record: Ref }).strict(),
  z.object({ id: Key, kind: z.literal('profile'), profile: z.enum(PROFILES) }).strict(),
  z.object({ id: Key, kind: z.literal('unknown_obligation'), unknownId: Id, blocks: z.array(z.enum(STAGES)).min(1).max(STAGES.length) }).strict(),
  z.object({ id: Key, kind: z.literal('mapping_delivery'), mappingId: Id }).strict(),
  z.object({ id: Key, kind: z.literal('tolerance_required'), criterionId: Id }).strict(),
  z.object({ id: Key, kind: z.literal('inclusion_disposition'), inclusionId: Id, disposition: z.enum(['linked', 'unresolved']) }).strict(),
  z.object({ id: Key, kind: z.literal('required_links'), links: z.array(LinkTuple).min(1).max(16) }).strict(),
  z.object({ id: Key, kind: z.literal('golden_canon'), mappingId: Id, case: GoldenCase }).strict(),
  z.object({ id: Key, kind: z.literal('immutable_record'), record: Ref, fields: z.array(z.string().regex(/^[a-zA-Z]{1,40}$/)).min(1).max(16) }).strict(),
] as const;
const AnchorSchemaC1 = z.discriminatedUnion('kind', [...C1_ANCHORS]);
/** d2 keeps every c1 anchor except the name-keyed golden canon, replaced by the content-keyed `golden_input_set`. */
const AnchorSchemaD2 = z.discriminatedUnion('kind', [C1_ANCHORS[0], C1_ANCHORS[1], C1_ANCHORS[2], C1_ANCHORS[3], C1_ANCHORS[4], C1_ANCHORS[5], C1_ANCHORS[6], C1_ANCHORS[8], GoldenInputSetAnchor]);
export type Anchor = z.infer<typeof AnchorSchemaC1> | z.infer<typeof AnchorSchemaD2>;

const FIELD_PATHS = ['context.purpose', 'context.currentProcess', 'context.deliveryProcess', 'delivery.estimateBasis', 'delivery.supportRole', 'delivery.handoffRole'] as const;
const FILTER_FIELDS = ['questionId', 'kind'] as const;
const NON_EMPTY_FIELDS = ['sourceRef', 'statement', 'text'] as const;
const C1_CRITERIA = [
  z.object({ id: Key, kind: z.literal('field_nonempty'), path: z.enum(FIELD_PATHS) }).strict(),
  z.object({ id: Key, kind: z.literal('field_equals'), path: z.literal('delivery.commercialInputs.disposition'), anyOf: z.array(z.enum(['unknown', 'provided', 'deferred'])).min(1).max(3) }).strict(),
  z.object({ id: Key, kind: z.literal('records_min'), type: RecordTypeSchema, min: z.number().int().min(1).max(100), filter: z.array(z.object({ field: z.enum(FILTER_FIELDS), equals: z.string().max(200) }).strict()).max(2), nonEmpty: z.array(z.enum(NON_EMPTY_FIELDS)).max(3).optional(), excludeIds: z.array(Id).max(16).optional() }).strict(),
  z.object({ id: Key, kind: z.literal('contradiction_resolved'), contradictionId: Id }).strict(),
  z.object({ id: Key, kind: z.literal('promoted_requirement'), fromResponseIds: z.array(Id).min(1).max(16), deliverableId: Id }).strict(),
  z.object({ id: Key, kind: z.literal('link_exists'), link: LinkTuple }).strict(),
  z.object({ id: Key, kind: z.literal('readiness_stage'), stage: z.enum(['business_review_ready']) }).strict(),
  z.object({ id: Key, kind: z.literal('baseline_current') }).strict(),
  z.object({ id: Key, kind: z.literal('package_generated'), audience: z.enum(['internal_full', 'external_review']) }).strict(),
  z.object({ id: Key, kind: z.literal('external_package_excludes') }).strict(),
  z.object({ id: Key, kind: z.literal('mapping_canon_passes'), anchorId: Key }).strict(),
] as const;
const CriterionSchemaC1 = z.discriminatedUnion('kind', [...C1_CRITERIA]);
/** d2 retains all eleven c1 kinds and adds the closed typed rules (§5.2); `mapping_canon_passes` keeps its kind with content-keyed semantics. */
const CriterionSchemaD2 = z.discriminatedUnion('kind', [...C1_CRITERIA, ...DRuleCriterionSchemas]);
export type Criterion = z.infer<typeof CriterionSchemaC1> | z.infer<typeof CriterionSchemaD2>;
export type DCriterion = z.infer<typeof CriterionSchemaD2>;

const QuestionSchema = z.object({ id: Key, kind: z.enum(['reason', 'record', 'next_safe_action']), prompt: Short, choices: z.array(z.object({ id: Key, text: Short }).strict()).min(2).max(LIMITS.choicesPerQuestion), correctChoiceId: Key }).strict();
const taskFields = {
  id: Key, title: z.string().min(1).max(200), objective: Short, instructions: z.array(Short).min(1).max(12), prerequisites: z.array(Key).max(LIMITS.tasks),
  section: z.enum(SECTION_IDS), questions: z.array(QuestionSchema).min(1).max(LIMITS.questionsPerTask),
  hints: z.array(Short).max(LIMITS.hints), solution: z.array(Short).min(1).max(12), reflectionPrompt: Short, relaxAnchors: z.array(Key).max(LIMITS.anchors),
  mistakeBuckets: z.array(MistakeBucketSchema).max(MAX_MISTAKE_BUCKETS_PER_TASK).optional(),
};
const TaskSchemaC1 = z.object({ ...taskFields, criteria: z.array(CriterionSchemaC1).min(1).max(12) }).strict();
/** d2 tasks name their kind: artifact tasks carry criteria; reasoning-only tasks carry none and claim no artifact authorship. */
const TaskSchemaD2 = z.discriminatedUnion('kind', [
  z.object({ ...taskFields, kind: z.literal('artifact'), criteria: z.array(CriterionSchemaD2).min(1).max(12) }).strict(),
  z.object({ ...taskFields, kind: z.literal('reasoning_only'), criteria: z.array(CriterionSchemaD2).max(0) }).strict(),
]);
export type ScenarioTask = z.infer<typeof TaskSchemaC1> | z.infer<typeof TaskSchemaD2>;

const commonScenario = {
  id: Key, version: z.number().int().min(1).max(LIMITS.counter), title: z.string().min(1).max(200), synopsis: Short,
  allowedEdits: z.array(z.enum(AUTHORING_OPS)).min(1).max(AUTHORING_OPS.length),
  privateValues: z.array(z.string().min(8).max(200)).max(16),
  startDocument: z.unknown(),
};
export const ScenarioSchema = z.object({
  scenarioSchemaVersion: z.literal(SCENARIO_SCHEMA_VERSION), curriculumVersion: z.literal(CURRICULUM_VERSION), graderVersion: z.literal(GRADER_VERSION), ...commonScenario,
  path: z.enum(C1_PATHS),
  visible: z.object({ sections: z.array(z.enum(SECTION_IDS)).min(1).max(SECTION_IDS.length), commands: z.array(z.enum(C1_COMMANDS)).max(C1_COMMANDS.length), capabilityIntentions: z.boolean() }).strict(),
  anchors: z.array(AnchorSchemaC1).max(LIMITS.anchors),
  tasks: z.array(TaskSchemaC1).min(1).max(LIMITS.tasks),
}).strict();
export const OUTCOME_ID = /^([CDTRK][0-9]|optional-[a-z]+|maintainer-v1)$/;
/** d2's typed original policy: only a scenario-authored bundled raw v1 original, never one supplied by a request. */
const OriginalPolicy = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('none') }).strict(),
  z.object({ kind: z.literal('bundled_v1'), assetId: Key, sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
]);
export const ScenarioSchemaD2 = z.object({
  scenarioSchemaVersion: z.literal(VERSION_POLICIES.d2.scenarioSchemaVersion), curriculumVersion: z.literal(VERSION_POLICIES.d2.curriculumVersion), graderVersion: z.literal(VERSION_POLICIES.d2.graderVersion), ...commonScenario,
  path: z.enum(D_PATHS), outcomeGroup: z.enum(OUTCOME_GROUPS),
  outcomeIds: z.array(z.string().regex(OUTCOME_ID)).min(1).max(18), sourceIds: z.array(Key).min(1).max(16),
  suppliedCheckpoint: z.boolean(), disclosure: Short.optional(),
  originalPolicy: OriginalPolicy,
  visible: z.object({ sections: z.array(z.enum(SECTION_IDS)).min(1).max(SECTION_IDS.length), commands: z.array(z.enum(D2_COMMANDS)).max(D2_COMMANDS.length), capabilityIntentions: z.boolean() }).strict(),
  anchors: z.array(AnchorSchemaD2).max(LIMITS.anchors),
  tasks: z.array(TaskSchemaD2).min(1).max(D2_LIMITS.tasks),
}).strict();
type ScenarioDataC1 = z.infer<typeof ScenarioSchema>;
type ScenarioDataD2 = z.infer<typeof ScenarioSchemaD2>;
type ScenarioData = ScenarioDataC1 | ScenarioDataD2;
export type ScenarioC1 = Omit<ScenarioDataC1, 'startDocument'> & { startDocument: EngagementDocument };
export type ScenarioD2 = Omit<ScenarioDataD2, 'startDocument'> & { startDocument: EngagementDocument };
export type Scenario = ScenarioC1 | ScenarioD2;
export const isD2 = (scenario: Pick<Scenario, 'scenarioSchemaVersion'>): scenario is ScenarioD2 => scenario.scenarioSchemaVersion === VERSION_POLICIES.d2.scenarioSchemaVersion;
/** The version policy a loaded scenario belongs to (fixed by its schema branch). */
export const scenarioPolicy = (scenario: Pick<Scenario, 'scenarioSchemaVersion'>): PolicyId => (isD2(scenario) ? 'd2' : 'c1');
export const isReasoningOnly = (task: ScenarioTask): boolean => 'kind' in task && task.kind === 'reasoning_only';

export class ScenarioError extends Error { constructor(message: string) { super(message); this.name = 'ScenarioError'; } }

export type InvariantCode = 'identity_changed' | 'attachments_present' | 'original_changed' | 'anchor_record_missing' | 'immutable_field_changed' | 'golden_canon_changed' | 'golden_inputs_changed';
export interface InvariantIssue { code: InvariantCode; anchorId?: string }
type Doc = EngagementDocument;
const recordOf = (doc: Doc, type: RecordType, id: string): Record<string, unknown> | undefined => findRecord(doc, { type, id }) as Record<string, unknown> | undefined;
/** Records an anchor names; existence (active or retired) is an invariant, activity is graded. */
export function anchorRecords(anchor: Anchor): { type: RecordType; id: string }[] {
  switch (anchor.kind) {
    case 'active': case 'immutable_record': return [anchor.record];
    case 'unknown_obligation': return [{ type: 'unknown', id: anchor.unknownId }];
    case 'mapping_delivery': case 'golden_canon': case 'golden_input_set': return [{ type: 'mapping', id: anchor.mappingId }];
    case 'tolerance_required': return [{ type: 'acceptance_criterion', id: anchor.criterionId }];
    case 'inclusion_disposition': return [{ type: 'inclusion', id: anchor.inclusionId }];
    case 'required_links': return anchor.links.flatMap(l => [l.from, l.to]);
    case 'profile': return [];
  }
}
/** Sorted canonical forms of a list: equal results mean equal multisets. */
const multiset = (values: unknown[]): string[] => values.map(v => canonicalize(v)).sort();
/** The canonical golden inputs of one mapping in a document (names ignored), or undefined when the mapping is absent. */
export function goldenInputs(doc: Doc, mappingId: string): string[] | undefined {
  const mapping = doc.technical.mappings.find(m => m.id === mappingId);
  return mapping ? multiset(mapping.goldenCases.map(g => g.input)) : undefined;
}
/** Identity, original custody, anchored record existence, and declared immutable/golden fields compared canonically (absence included). */
export function validateScenarioInvariants(scenario: Scenario, doc: Doc): InvariantIssue[] {
  const issues: InvariantIssue[] = [];
  if (doc.engagementId !== scenario.startDocument.engagementId) issues.push({ code: 'identity_changed' });
  if (isD2(scenario) && scenario.originalPolicy.kind === 'bundled_v1') {
    // exactly the scenario's bundled original: kind, ID, hash, findings, import time and v1 content; missing, extra, substituted or mutated all fail
    if (canonicalize(doc.attachments) !== canonicalize(scenario.startDocument.attachments)) issues.push({ code: 'original_changed' });
  } else if (doc.attachments.length) issues.push({ code: 'attachments_present' });
  for (const anchor of scenario.anchors) {
    if (anchorRecords(anchor).some(ref => !recordOf(doc, ref.type, ref.id))) { issues.push({ code: 'anchor_record_missing', anchorId: anchor.id }); continue; }
    if (anchor.kind === 'immutable_record') {
      const current = recordOf(doc, anchor.record.type, anchor.record.id) as Record<string, unknown>; const original = recordOf(scenario.startDocument, anchor.record.type, anchor.record.id) as Record<string, unknown>;
      for (const field of anchor.fields) { const a = current[field]; const b = original[field]; if ((a === undefined) !== (b === undefined) || (a !== undefined && canonicalize(a) !== canonicalize(b))) { issues.push({ code: 'immutable_field_changed', anchorId: anchor.id }); break; } }
    }
    if (anchor.kind === 'golden_canon') {
      const mapping = doc.technical.mappings.find(m => m.id === anchor.mappingId);
      const found = mapping?.goldenCases.find(g => g.name === anchor.case.name);
      if (!found || canonicalize(found) !== canonicalize(anchor.case)) issues.push({ code: 'golden_canon_changed', anchorId: anchor.id });
    }
    if (anchor.kind === 'golden_input_set') {
      // custody fixes only the input multiset; names and declared expectations stay editable and are assessed against the anchor's canon
      if (canonicalize(goldenInputs(doc, anchor.mappingId)) !== canonicalize(multiset(anchor.entries.map(e => e.input)))) issues.push({ code: 'golden_inputs_changed', anchorId: anchor.id });
    }
  }
  return issues;
}

const PRACTICE_SECTION_FORBIDDEN: Record<string, readonly string[]> = { discovery: ['section-technical'] };
const BANK_PATHS = new Set(QUESTIONNAIRE.map(q => q.path));
/** C's own command check, unchanged for c1. */
const C1_RULE_COMMANDS: Partial<Record<string, readonly string[]>> = { package_generated: ['packages'], baseline_current: ['baseline'] };
/** Commands a d2 rule needs visible, so no criterion is unreachable through the shell. */
const RULE_COMMANDS: Partial<Record<string, readonly string[]>> = {
  package_generated: ['packages'], baseline_current: ['baseline'], packages_current: ['packages', 'baseline'], external_package_excludes: ['baseline'],
  technical_contract_current: ['testMappings'], technical_ready: ['testMappings'], review_history: ['acceptance', 'baseline'], projection_state: ['v1Projection'], legacy_exports_current: ['legacyExports'], baseline_change: ['baseline'],
};
/** Strict semantic validation of a parsed scenario; returns every issue (fixed text, scenario-authored identifiers only). */
function semanticIssues(data: ScenarioData, doc: Doc): string[] {
  const issues: string[] = [];
  const d2 = data.scenarioSchemaVersion === VERSION_POLICIES.d2.scenarioSchemaVersion ? data as ScenarioDataD2 : undefined;
  const unique = (label: string, ids: string[]) => { const seen = new Set<string>(); for (const id of ids) { if (seen.has(id)) issues.push(`duplicate ${label} ${id}`); seen.add(id); } };
  const tasks = data.tasks as ScenarioTask[]; const anchors = data.anchors as Anchor[];
  unique('task', tasks.map(t => t.id)); unique('anchor', anchors.map(a => a.id));
  unique('criterion', tasks.flatMap(t => t.criteria.map(c => c.id))); unique('question', tasks.flatMap(t => t.questions.map(q => q.id)));
  const scenario = { ...data, startDocument: doc } as Scenario;
  const exists = (type: RecordType, id: string, where: string) => { if (!recordOf(doc, type, id)) issues.push(`${where} references missing ${type} ${id}`); };
  for (const anchor of anchors) for (const ref of anchorRecords(anchor)) exists(ref.type, ref.id, `anchor ${anchor.id}`);
  const anchorIds = new Set(anchors.map(a => a.id)); const taskIds = new Set(tasks.map(t => t.id));
  for (const task of tasks) {
    for (const q of task.questions) { unique(`choice in ${q.id}`, q.choices.map(c => c.id)); if (!q.choices.some(c => c.id === q.correctChoiceId)) issues.push(`question ${q.id} answer is not one of its choices`); }
    for (const p of task.prerequisites) if (!taskIds.has(p) || p === task.id) issues.push(`task ${task.id} has unknown prerequisite ${p}`);
    for (const r of task.relaxAnchors) if (!anchorIds.has(r)) issues.push(`task ${task.id} relaxes unknown anchor ${r}`);
    if (!data.visible.sections.includes(task.section)) issues.push(`task ${task.id} section is not visible`);
    if (task.mistakeBuckets !== undefined) {
      const taskCriterionIds = new Set(task.criteria.map(c => c.id));
      unique(`mistake bucket in ${task.id}`, task.mistakeBuckets.map(b => b.id));
      for (const bucket of task.mistakeBuckets) {
        if (bucket.id === MISTAKE_UNCLASSIFIED) issues.push(`task ${task.id} mistake bucket uses reserved id ${MISTAKE_UNCLASSIFIED}`);
        unique(`mistake bucket criterion in ${task.id}/${bucket.id}`, bucket.criterionIds);
        if (bucket.feedbackReasons) unique(`mistake bucket feedback reason in ${task.id}/${bucket.id}`, bucket.feedbackReasons);
        for (const criterionId of bucket.criterionIds) {
          if (!taskCriterionIds.has(criterionId)) issues.push(`mistake bucket ${bucket.id} in ${task.id} references unknown criterion ${criterionId}`);
        }
        if (bucketRepeatsHint(task, bucket)) {
          issues.push(`mistake bucket ${bucket.id} in ${task.id} repeats an authored hint in text sent to the classifier`);
        }
      }
      for (const criterion of task.criteria) {
        if (containsTaskHint(task, criterion.id)) {
          issues.push(`criterion ${criterion.id} in ${task.id} repeats an authored hint in text sent to the classifier`);
        }
      }
    }
    for (const c of task.criteria as DCriterion[]) {
      const where = `criterion ${c.id}`;
      const needs = d2 ? RULE_COMMANDS[c.kind] : C1_RULE_COMMANDS[c.kind]; if (needs && needs.some(cmd => !(data.visible.commands as readonly string[]).includes(cmd))) issues.push(`${where} needs a hidden command`);
      switch (c.kind) {
        case 'records_min': { for (const f of c.filter) if (f.field === 'questionId') exists('question', f.equals, where); for (const id of c.excludeIds ?? []) exists(c.type, id, where); break; }
        case 'contradiction_resolved': exists('contradiction', c.contradictionId, where); break;
        case 'promoted_requirement': { for (const id of c.fromResponseIds) exists('response', id, where); exists('deliverable', c.deliverableId, where); break; }
        case 'link_exists': { exists(c.link.from.type, c.link.from.id, where); exists(c.link.to.type, c.link.to.id, where); break; }
        case 'mapping_canon_passes': { const kind = d2 ? 'golden_input_set' : 'golden_canon'; if (!anchors.some(a => a.id === c.anchorId && a.kind === kind)) issues.push(`${where} names no ${kind} anchor`); break; }
        case 'bank_and_response_provenance': {
          for (const id of c.args.fixtureResponses) exists('response', id, where);
          for (const p of c.args.bankPaths) if (!BANK_PATHS.has(p)) issues.push(`${where} names unknown bank path ${p}`);
          unique(`custom question in ${c.id}`, c.args.customQuestionIds);
          for (const q of c.args.customQuestionIds) if (doc.discovery.questions.some(x => x.questionId === q)) issues.push(`${where} custom question ${q} already exists in the start document`);
          break;
        }
        case 'decision_replaced': { exists('contradiction', c.args.contradictionId, where); exists('decision', c.args.originalDecisionId, where); for (const l of c.args.links) exists(l.from.type, l.from.id, where); break; }
        case 'record_obligations': for (const t of c.args.targets) {
          const type = 'ref' in t ? t.ref.type : t.related.type;
          if ('ref' in t) exists(t.ref.type, t.ref.id, where);
          else { exists(t.related.source.type, t.related.source.id, where); const problem = relatedSelectorIssue(t.related); if (problem) issues.push(`${where}: ${problem}`); }
          for (const o of t.obligations) if (!OBLIGATION_TYPES[o].includes(type)) issues.push(`${where} applies ${o} to ${type}`);
          if (t.obligations.includes('inclusion_disposition') !== (t.disposition !== undefined)) issues.push(`${where} inclusion_disposition needs exactly one disposition`);
        } break;
        case 'ownership_expected': { exists('object', c.args.objectId, where); exists('system', c.args.ownerSystemId, where); exists('system', c.args.consumerSystemId, where); break; }
        case 'technical_contract_current': for (const id of c.args.mappingIds) exists('mapping', id, where); break;
        case 'tolerance_resolved': { exists('acceptance_criterion', c.args.criterionId, where); exists('unknown', c.args.unknownId, where); exists('response', c.args.sourceResponseId, where); break; }
        case 'baseline_change': {
          const [type, field] = c.args.field.split('.');
          if (c.args.record.type !== type) issues.push(`${where} field ${c.args.field} does not belong to ${c.args.record.type}`);
          else { const start = recordOf(doc, c.args.record.type, c.args.record.id); if (!start) exists(c.args.record.type, c.args.record.id, where); else if (start[field] !== c.args.before || c.args.before === c.args.after) issues.push(`${where} start value must equal before and differ from after`); }
          break;
        }
        case 'not_applicable_justified': if ((c.args.section === 'integration_design') !== (c.args.profile === 'business_only')) issues.push(`${where} ${c.args.section} not-applicable needs the ${c.args.section === 'integration_design' ? 'business_only' : 'integration_design'} profile`); break;
        case 'import_repaired_and_dispositioned': if (!d2 || d2.originalPolicy.kind !== 'bundled_v1' || !doc.attachments.some(a => a.id === c.args.attachmentId)) issues.push(`${where} names no bundled original`); break;
        case 'projection_state': if (c.args.state === 'roundtrip_changed' && (!d2 || d2.originalPolicy.kind !== 'bundled_v1')) issues.push(`${where} round trip needs a bundled original`); break;
        default: break;
      }
    }
  }
  // Acyclic prerequisites (depth-first with colors).
  const color = new Map<string, number>(); const byId = new Map(tasks.map(t => [t.id, t]));
  const visit = (id: string): boolean => { const c = color.get(id); if (c === 1) return false; if (c === 2) return true; color.set(id, 1); for (const p of byId.get(id)?.prerequisites ?? []) if (byId.has(p) && !visit(p)) return false; color.set(id, 2); return true; };
  for (const t of tasks) if (!visit(t.id)) { issues.push('task prerequisites contain a cycle'); break; }
  for (const forbidden of PRACTICE_SECTION_FORBIDDEN[data.path] ?? []) if (data.visible.sections.includes(forbidden as typeof SECTION_IDS[number])) issues.push(`${data.path} path cannot show ${forbidden}`);
  if (data.path === 'discovery' && data.allowedEdits.some(op => op === 'set_profile' || op === 'set_technical_fields')) issues.push('discovery path cannot allow profile or technical-field edits');
  if (data.visible.commands.includes('edit') !== true) issues.push('scenario must allow edit');
  if (doc.history.baselines.length || doc.history.acceptances.length) issues.push('start document must have no history or attachments');
  if (!d2 && doc.attachments.length) issues.push('start document must have no history or attachments');
  if (d2) {
    unique('outcome', d2.outcomeIds); unique('source', d2.sourceIds);
    if (d2.suppliedCheckpoint !== (d2.disclosure !== undefined)) issues.push('a supplied checkpoint needs exactly one disclosure');
    if (d2.path === 'discovery' && (d2.visible.commands as readonly string[]).some(cmd => cmd === 'testMappings' || cmd === 'v1Projection')) issues.push('discovery path cannot offer technical commands');
    // Profile changes only in a separate business-only comparison: an anchored integration scenario cannot shed its obligations by a weaker profile.
    if (d2.allowedEdits.includes('set_profile') && (d2.path !== 'shared' || anchors.some(a => a.kind === 'profile' || a.kind === 'mapping_delivery' || a.kind === 'golden_input_set'))) issues.push('set_profile is allowed only in a shared scenario without integration anchors');
    const policy = d2.originalPolicy;
    if (policy.kind === 'none' && doc.attachments.length) issues.push('start document must have no history or attachments');
    if (policy.kind === 'bundled_v1' && (doc.attachments.length !== 1 || doc.attachments[0].kind !== 'raw_v1_import' || doc.attachments[0].sha256 !== policy.sha256)) issues.push('bundled original must be exactly one raw v1 attachment with the policy hash');
    for (const anchor of anchors) if (tasks.every(t => t.relaxAnchors.includes(anchor.id))) issues.push(`anchor ${anchor.id} applies to no task`);
    // Codex Task 2 F1: a golden input set only fixes inputs, so its scenario-held expectations must be assessed by some canon criterion.
    for (const anchor of anchors) if (anchor.kind === 'golden_input_set' && !tasks.some(t => (t.criteria as DCriterion[]).some(c => c.kind === 'mapping_canon_passes' && c.anchorId === anchor.id))) issues.push(`anchor ${anchor.id} has no mapping_canon_passes criterion`);
    for (const anchor of anchors) if (anchor.kind === 'golden_input_set') {
      const inputs = anchor.entries.map(e => canonicalize(e.input));
      if (new Set(inputs).size !== inputs.length) issues.push(`anchor ${anchor.id} golden inputs must be distinct`);
    }
  }
  if (!issues.length) {
    for (const issue of validateScenarioInvariants(scenario, doc)) issues.push(`start document violates invariant ${issue.code}${issue.anchorId ? ` (${issue.anchorId})` : ''}`);
  }
  return issues;
}

/** Parses and fully validates one scenario from JSON text; the version selects the strict branch, and the start document passes the canonical engagement parser. */
export function parseScenario(raw: string): Scenario {
  let json: unknown; try { json = JSON.parse(raw); } catch { throw new ScenarioError('scenario is not valid JSON'); }
  const policy = policyForScenarioSchema(json && typeof json === 'object' ? (json as Record<string, unknown>).scenarioSchemaVersion : undefined);
  const parsed = policy === 'd2' ? ScenarioSchemaD2.safeParse(json) : ScenarioSchema.safeParse(json); // unknown versions fail the c1 literal
  if (!parsed.success) throw new ScenarioError(`scenario schema: ${parsed.error.issues.slice(0, 5).map(i => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  const engagement = parseEngagementFile(JSON.stringify(parsed.data.startDocument));
  if (engagement.ok === false) throw new ScenarioError(`scenario start document: ${engagement.errors.slice(0, 5).join('; ')}`);
  const issues = semanticIssues(parsed.data, engagement.document);
  if (issues.length) throw new ScenarioError(`scenario ${parsed.data.id}: ${issues.join('; ')}`);
  return deepFreeze({ ...parsed.data, startDocument: engagement.document }) as Scenario; // reviewed data is immutable for the life of the launch
}

export const SCENARIO_SUFFIX = '.scenario.json';
export const DEFAULT_SCENARIO_DIR = path.join(__dirname, 'scenarios');
export interface ScenarioRepository { get(id: string, version: number): Scenario | undefined; latest(id: string): Scenario | undefined; list(): Scenario[] }
/** Loads only immediate `*.scenario.json` files from a host-owned directory; any invalid file or duplicate ID/version fails startup. */
export function loadScenarioRepository(dir: string = DEFAULT_SCENARIO_DIR, options: { includeD2?: boolean } = {}): ScenarioRepository {
  const byKey = new Map<string, Scenario>();
  const seen = new Set<string>();
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(SCENARIO_SUFFIX)) continue;
    const scenario = parseScenario(fs.readFileSync(path.join(dir, entry.name), 'utf8'));
    const key = `${scenario.id}@${scenario.version}`;
    if (seen.has(key)) throw new ScenarioError(`duplicate scenario ${key}`);
    seen.add(key);
    if (isD2(scenario) && options.includeD2 !== true) continue;
    byKey.set(key, scenario);
  }
  const list = () => [...byKey.values()];
  return Object.freeze({
    get: (id: string, version: number) => (typeof id === 'string' && Number.isInteger(version) ? byKey.get(`${id}@${version}`) : undefined),
    latest: (id: string) => list().filter(s => s.id === id).sort((a, b) => b.version - a.version)[0],
    list,
  });
}

export const findTask = (scenario: Scenario, taskId: string): ScenarioTask | undefined => (scenario.tasks as ScenarioTask[]).find(t => t.id === taskId);
/** Public lesson view of a task: no correct answers, hint text or solution. */
export function publicTask(task: ScenarioTask): LessonTaskDTO {
  return {
    id: task.id, title: task.title, objective: task.objective, instructions: [...task.instructions],
    prerequisites: [...task.prerequisites], section: task.section, reflectionPrompt: task.reflectionPrompt,
    hintCount: task.hints.length,
    questions: task.questions.map(q => ({ id: q.id, kind: q.kind, prompt: q.prompt, choices: q.choices.map(c => ({ id: c.id, text: c.text })) })),
    ...(task.mistakeBuckets?.length ? { classifierSupported: true } : {}),
  };
}
/** Bounded public catalog summary. */
export function catalogEntry(scenario: Scenario) {
  return { id: scenario.id, version: scenario.version, title: scenario.title, synopsis: scenario.synopsis, path: scenario.path, tasks: (scenario.tasks as ScenarioTask[]).map(t => ({ id: t.id, title: t.title })) };
}

const EMPTY_MISTAKE_BUCKETS: readonly MistakeBucket[] = Object.freeze([]);
/**
 * Reviewed authored mistake buckets for the bundled C1 scenario (`order-to-cash-discovery@1`), applied only to a task
 * whose content digest matches `BUNDLED_TASK_DIGESTS`.
 * Scenarios that author `task.mistakeBuckets` inline take precedence over this fallback table.
 */
const BUNDLED_TASK_MISTAKE_BUCKETS: Readonly<Record<string, readonly MistakeBucket[]>> = deepFreeze({
  'order-to-cash-discovery@1:record-purpose': [
    {
      id: 'missing-purpose',
      label: 'Engagement purpose still blank',
      description: 'The purpose check failed because no engagement purpose has been saved.',
      criterionIds: ['purpose-recorded'],
      feedbackReasons: ['empty'],
      hint: 'Check the Engagement context form and save a concise statement of the business goal.',
    },
    {
      id: 'missing-current-process',
      label: 'Current process still blank',
      description: 'The current-process check failed because no current workflow summary has been saved.',
      criterionIds: ['current-process-recorded'],
      feedbackReasons: ['empty'],
      hint: 'Check the Engagement context form and summarize how orders move between systems today.',
    },
  ],
  'order-to-cash-discovery@1:capture-third-response': [
    {
      id: 'missing-third-response',
      label: 'Additional ownership response not added',
      description: 'Fewer than three active responses are linked to the ownership question.',
      criterionIds: ['ownership-responses-three'],
      hint: 'Add a new stakeholder response under the ownership question without altering the first two.',
    },
    {
      id: 'missing-source-attribution',
      label: 'New response missing source attribution',
      description: 'A newly added ownership response is missing a non-empty source reference.',
      criterionIds: ['new-response-sourced'],
      hint: 'Include a non-empty source reference identifying where the additional answer came from.',
    },
  ],
  'order-to-cash-discovery@1:resolve-ownership': [
    {
      id: 'unresolved-contradiction',
      label: 'Ownership contradiction still open or incomplete',
      description: 'The ownership contradiction is not yet resolved with a complete active decision.',
      criterionIds: ['ownership-contradiction-resolved'],
      feedbackReasons: ['not_resolved', 'decision_invalid'],
      hint: 'Resolve the open ownership conflict with a clear statement, reasoning, and accountable role.',
    },
  ],
  'order-to-cash-discovery@1:promote-and-link': [
    {
      id: 'missing-promotion-or-coverage',
      label: 'Requirement promotion or deliverable link incomplete',
      description: 'No active requirement links both to an original ownership response and to the deliverable.',
      criterionIds: ['requirement-promoted-and-linked'],
      feedbackReasons: ['provenance_missing', 'link_missing'],
      hint: 'Promote one original ownership answer into a requirement and connect it to the deliverable.',
    },
  ],
  'order-to-cash-discovery@1:commercial-disposition': [
    {
      id: 'commercial-disposition-unset',
      label: 'Commercial disposition still unknown',
      description: 'Commercial inputs disposition has not been updated from unknown.',
      criterionIds: ['commercial-inputs-dispositioned'],
      feedbackReasons: ['unexpected_value'],
      hint: 'Update the commercial inputs disposition in Delivery rather than leaving it unknown.',
    },
    {
      id: 'readiness-blockers-open',
      label: 'Business-review readiness blockers remain',
      description: 'Business-review readiness still reports unmet prerequisite findings.',
      criterionIds: ['business-review-ready'],
      hint: 'Inspect Readiness and clear any remaining findings from earlier tasks before rechecking.',
    },
  ],
  'order-to-cash-discovery@1:baseline-and-export': [
    {
      id: 'baseline-missing-or-stale',
      label: 'Current baseline missing or outdated',
      description: 'No frozen baseline matches the current engagement revision.',
      criterionIds: ['latest-baseline-current'],
      feedbackReasons: ['no_baseline', 'baseline_stale'],
      hint: 'Freeze a fresh baseline after finishing your edits so it covers the latest draft.',
    },
    {
      id: 'external-package-missing',
      label: 'External review package not generated for current baseline',
      description: 'An external review package has not been generated for the active baseline.',
      criterionIds: ['external-package-generated'],
      feedbackReasons: ['no_baseline', 'baseline_stale', 'package_missing', 'package_wrong_baseline', 'package_wrong_audience', 'package_digest_mismatch', 'package_unavailable', 'package_evidence_stale'],
      hint: 'Generate the external review package from the latest frozen baseline in the Package area.',
    },
    {
      id: 'private-sentinel-exposed',
      label: 'Private values exposed in external package',
      description: 'Internal-only text appeared in the external review package projection.',
      criterionIds: ['external-package-excludes-private'],
      feedbackReasons: ['private_value_exposed'],
      hint: 'Verify sharing settings so internal notes stay excluded from external review artifacts.',
    },
  ],
});

/** Content digest of a task as loaded, excluding inline `mistakeBuckets`, which never apply alongside the fallback table. */
export function bundledTaskDigest(task: ScenarioTask): string {
  const { mistakeBuckets: _inline, ...content } = task;
  return digestCanonical(content);
}

/**
 * Pinned content digests of the reviewed tasks the fallback table covers. A replacement scenario that reuses the
 * scenario ID, version and task ID with different content gets no fallback buckets.
 */
const BUNDLED_TASK_DIGESTS: Readonly<Record<string, string>> = Object.freeze({
  'order-to-cash-discovery@1:record-purpose': 'ddba4f45e6bc3a5e0a9de0f87adf2f12902c6de85782e9b96ec3146e84e9e113',
  'order-to-cash-discovery@1:capture-third-response': 'ffffc88221571f4fad00e2e58f20f4ed1151928ab351ac5090e25206e555df8f',
  'order-to-cash-discovery@1:resolve-ownership': '6afdf7c3b8d447b6dbaa47715e31d27f41828aac5ec1949d913490132536b6aa',
  'order-to-cash-discovery@1:promote-and-link': 'e159eadae1756f4f65c7430f0972a15890d5d23601428abd8abb0235f9e2510a',
  'order-to-cash-discovery@1:commercial-disposition': 'ff684853db81b5e517f0cee63005ba6a872b6d51c4b26aee42bc8bf48ebe6db5',
  'order-to-cash-discovery@1:baseline-and-export': '5c177b159526fc0a8a743938a1911e21ed26b4a662d60fddb2826c58b9edc566',
});

/** Returns the validated authored mistake buckets for a task, or an empty list if none are authored. */
export function taskMistakeBuckets(scenario: Scenario, task: ScenarioTask): readonly MistakeBucket[] {
  const bundledKey = `${scenario.id}@${scenario.version}:${task.id}`;
  const candidates = task.mistakeBuckets
    ?? (BUNDLED_TASK_DIGESTS[bundledKey] === bundledTaskDigest(task) ? BUNDLED_TASK_MISTAKE_BUCKETS[bundledKey] : undefined);
  if (!candidates || !candidates.length) return EMPTY_MISTAKE_BUCKETS;
  // Every grader result carries its criterion ID on the wire, so a hint naming one makes the task unsupported.
  if (task.criteria.some(c => containsTaskHint(task, c.id))) return EMPTY_MISTAKE_BUCKETS;
  const criterionIds = new Set(task.criteria.map(c => c.id));
  const seen = new Set<string>();
  const valid: MistakeBucket[] = [];
  for (const bucket of candidates) {
    const parsed = MistakeBucketSchema.safeParse(bucket);
    if (!parsed.success || parsed.data.id === MISTAKE_UNCLASSIFIED || seen.has(parsed.data.id)) continue;
    if (new Set(parsed.data.criterionIds).size !== parsed.data.criterionIds.length) continue;
    if (parsed.data.feedbackReasons && new Set(parsed.data.feedbackReasons).size !== parsed.data.feedbackReasons.length) continue;
    if (parsed.data.criterionIds.some(id => !criterionIds.has(id))) continue;
    // Id, label, description and feedback reasons go on the wire; the consent text promises hints never do.
    if (bucketRepeatsHint(task, parsed.data)) continue;
    seen.add(parsed.data.id);
    valid.push(parsed.data);
  }
  return valid.length ? deepFreeze(valid) : EMPTY_MISTAKE_BUCKETS;
}

/** Public lesson view of a task scoped to its scenario, including whether mistake classification is supported. */
export function publicTaskFor(scenario: Scenario, task: ScenarioTask): LessonTaskDTO {
  return { ...publicTask(task), classifierSupported: taskMistakeBuckets(scenario, task).length > 0 };
}

/** Classifier-safe lesson objective summary: falls back to neutral text if `task.objective` overlaps solution/correct-choice text. */
export function safeClassifierLesson(task: ScenarioTask): string {
  return containsProtectedSolution(task, task.objective) || containsTaskHint(task, task.objective)
    ? NEUTRAL_CLASSIFIER_LESSON_SUMMARY : task.objective;
}

/** Deterministic safe fallback hint derived strictly from solution-screened task objective (never leaks solutions or unrevealed hints). */
export function genericLessonHint(task: ScenarioTask): string {
  const candidate = `Review the lesson objective and recheck each unmet criterion: ${task.objective}`;
  return containsProtectedSolution(task, candidate) ? NEUTRAL_GENERIC_LESSON_HINT : candidate;
}
