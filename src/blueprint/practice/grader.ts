// Guided-practice C: deterministic assessment of the CURRENT artifact plus structured answers. Anchors and criteria are
// closed kinds evaluated over typed record IDs and relationships; no prose matching, AI or trust in client pass flags.
import isEqual from 'lodash/isEqual';
import type { EngagementDocument } from '../engagement/document';
import { findRecord, type RecordType } from '../engagement/records';
import { coveredDigest, latestBaseline } from '../engagement/baselines';
import { canonicalize } from '../engagement/canonical';
import { deriveReadiness } from '../engagement/readiness';
import { projectBaseline, audienceProjectionDigest } from '../engagement/packages/projection';
import { generatePackage } from '../engagement/packages/generate';
import { validateMappingSet } from '../../domain/mapping/MappingContract';
import { TransformationKernel } from '../../domain/mapping/TransformationKernel';
import { silentTransformationLogger } from '../../domain/mapping/TransformationLogger';
import { checkLimits } from '../tutorial/limits';
import type { DataRecord } from '../../domain/mapping/MappingTypes';
import { deepFreeze } from '../engagement/immutable';
import { SAVED_AT_PROBE, dEvidence, type AnchorResult, type CriterionFeedback, type CriterionResult, type CriterionTarget, type PracticeEvidence, type QuestionResult, type TaskAnswers, type TaskAssessment } from './contracts';
import { evaluateDRule, technicalEvidenceDigest } from './curriculumCriteria';
import { findTask, goldenInputs, isD2, type Anchor, type Criterion, type Scenario, type ScenarioTask } from './scenario';

// Reopen can validate the document and saved answers, but not prior runtime evidence.
export const sessionChecks: ReadonlySet<Criterion['kind']> = new Set<Criterion['kind']>([
  'package_generated', 'packages_current', 'technical_contract_current', 'technical_ready',
  'import_repaired_and_dispositioned', 'not_applicable_justified', 'legacy_exports_current', 'simulation_outcome',
]);

type Doc = EngagementDocument;
type Rec = Record<string, unknown> & { status?: string };
const rec = (doc: Doc, type: RecordType, id: string): Rec | undefined => findRecord(doc, { type, id }) as Rec | undefined;
const isActive = (doc: Doc, type: RecordType, id: string): boolean => rec(doc, type, id)?.status === 'active';
const nonEmpty = (value: unknown): boolean => typeof value === 'string' && value.trim().length > 0;
const hasLink = (doc: Doc, kind: string, from: { type: string; id: string }, to: { type: string; id: string }): boolean =>
  doc.links.some(l => l.kind === kind && l.from.type === from.type && l.from.id === from.id && l.to.type === to.type && l.to.id === to.id);

export function evaluateAnchor(scenario: Scenario, doc: Doc, anchor: Anchor): boolean {
  switch (anchor.kind) {
    case 'active': return isActive(doc, anchor.record.type, anchor.record.id);
    case 'profile': return doc.context.profile === anchor.profile;
    case 'unknown_obligation': { const u = doc.scope.unknowns.find(x => x.id === anchor.unknownId); return !!u && u.status === 'active' && u.critical === true && anchor.blocks.every(b => u.blocks.includes(b)); }
    case 'mapping_delivery': { const m = doc.technical.mappings.find(x => x.id === anchor.mappingId); return !!m && m.status === 'active' && m.selectedForDelivery === true && m.testsApplicability === 'applicable'; }
    case 'tolerance_required': { const a = doc.delivery.acceptanceCriteria.find(x => x.id === anchor.criterionId); return !!a && a.status === 'active' && a.tolerance.required === true; }
    case 'inclusion_disposition': { const i = doc.scope.inclusions.find(x => x.id === anchor.inclusionId); return !!i && i.status === 'active' && i.disposition.kind === anchor.disposition; }
    case 'required_links': return anchor.links.every(l => isActive(doc, l.from.type, l.from.id) && isActive(doc, l.to.type, l.to.id) && hasLink(doc, l.kind, l.from, l.to));
    case 'golden_canon': { const m = doc.technical.mappings.find(x => x.id === anchor.mappingId); const g = m?.goldenCases.find(x => x.name === anchor.case.name); return !!g && isEqual(g, anchor.case); }
    case 'golden_input_set': return canonicalize(goldenInputs(doc, anchor.mappingId)) === canonicalize(anchor.entries.map(e => canonicalize(e.input)).sort()); // also an invariant; expectations are assessed by mapping_canon_passes
    case 'immutable_record': { // also an invariant enforced before commit/restore; re-checked here as defense in depth
      const current = rec(doc, anchor.record.type, anchor.record.id); const original = rec(scenario.startDocument, anchor.record.type, anchor.record.id);
      return !!current && !!original && anchor.fields.every(f => (current[f] === undefined) === (original[f] === undefined) && (current[f] === undefined || canonicalize(current[f]) === canonicalize(original[f])));
    }
  }
}
export function evaluateAnchors(scenario: Scenario, doc: Doc, relax: readonly string[] = []): AnchorResult[] {
  return scenario.anchors.filter(a => !relax.includes(a.id)).map(a => ({ id: a.id, kind: a.kind, status: evaluateAnchor(scenario, doc, a) ? 'met' : 'not_met' }));
}

const reason = (r: Extract<CriterionFeedback, { kind: 'reason' }>['reason']): CriterionFeedback => ({ kind: 'reason', reason: r });
type Verdict = { met: boolean; feedback?: CriterionFeedback };
const FIELD_GETTERS: Record<string, (doc: Doc) => unknown> = {
  'context.purpose': d => d.context.purpose, 'context.currentProcess': d => d.context.currentProcess, 'context.deliveryProcess': d => d.context.deliveryProcess,
  'delivery.estimateBasis': d => d.delivery.estimateBasis, 'delivery.supportRole': d => d.delivery.supportRole, 'delivery.handoffRole': d => d.delivery.handoffRole,
};
const RECORD_COLLECTIONS: Partial<Record<RecordType, (doc: Doc) => Rec[]>> = {
  response: d => d.discovery.responses as unknown as Rec[], question: d => d.discovery.questions as unknown as Rec[], requirement: d => d.scope.requirements as unknown as Rec[],
  decision: d => d.decisions as unknown as Rec[], deliverable: d => d.delivery.deliverables as unknown as Rec[], evidence: d => d.evidence as unknown as Rec[],
};

/** d2 canon: for every scenario-held input, the learner's declared expectation and the actual kernel result must both equal the fixture canon (keyed by input content, names ignored). */
async function mappingCanonByInput(doc: Doc, anchor: Extract<Anchor, { kind: 'golden_input_set' }>): Promise<Verdict> {
  const mapping = doc.technical.mappings.find(m => m.id === anchor.mappingId);
  if (!mapping || mapping.status !== 'active') return { met: false, feedback: reason('missing') };
  const contract = validateMappingSet(mapping.fieldMappings);
  if (contract.ok === false) return { met: false, feedback: reason('mapping_invalid') };
  try { checkLimits({ mappings: [{ fieldMappings: mapping.fieldMappings, goldenCases: anchor.entries.map((e, i) => ({ name: `canon-${i}`, ...e })) }] }); } catch { return { met: false, feedback: reason('mapping_invalid') }; }
  const kernel = new TransformationKernel(silentTransformationLogger);
  for (const entry of anchor.entries) {
    const declared = mapping.goldenCases.filter(g => canonicalize(g.input) === canonicalize(entry.input));
    if (declared.length !== 1 || canonicalize(declared[0].expected) !== canonicalize(entry.expected)) return { met: false, feedback: reason('canon_mismatch') }; // a self-consistent rewrite of the expectation never passes
    try {
      const output = await kernel.transformRecord(entry.input as DataRecord, contract.mappings, []);
      if (!('fields' in entry.expected) || !isEqual(output, entry.expected.fields)) return { met: false, feedback: reason('canon_mismatch') };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!('error' in entry.expected) || !message.includes(entry.expected.error)) return { met: false, feedback: reason('canon_mismatch') };
    }
  }
  return { met: true };
}
async function mappingCanon(scenario: Scenario, doc: Doc, anchorId: string): Promise<Verdict> {
  const anchor = scenario.anchors.find(a => a.id === anchorId);
  if (anchor && anchor.kind === 'golden_input_set') return mappingCanonByInput(doc, anchor);
  if (!anchor || anchor.kind !== 'golden_canon') return { met: false, feedback: reason('missing') };
  const mapping = doc.technical.mappings.find(m => m.id === anchor.mappingId);
  if (!mapping || mapping.status !== 'active') return { met: false, feedback: reason('missing') };
  const declared = mapping.goldenCases.find(g => g.name === anchor.case.name);
  if (!declared || !isEqual(declared, anchor.case)) return { met: false, feedback: reason('canon_mismatch') }; // learner-declared expectations must equal the fixture canon, never a self-consistent rewrite
  const contract = validateMappingSet(mapping.fieldMappings);
  if (contract.ok === false) return { met: false, feedback: reason('mapping_invalid') };
  try { checkLimits({ mappings: [{ fieldMappings: mapping.fieldMappings, goldenCases: [anchor.case] }] }); } catch { return { met: false, feedback: reason('mapping_invalid') }; }
  const expected = anchor.case.expected;
  try {
    const output = await new TransformationKernel(silentTransformationLogger).transformRecord(anchor.case.input as DataRecord, contract.mappings, []);
    return 'fields' in expected && isEqual(output, expected.fields) ? { met: true } : { met: false, feedback: reason('canon_mismatch') };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return 'error' in expected && message.includes(expected.error) ? { met: true } : { met: false, feedback: reason('canon_mismatch') };
  }
}

export async function evaluateCriterion(scenario: Scenario, doc: Doc, criterion: Criterion, evidence: PracticeEvidence): Promise<Verdict & { target?: CriterionTarget }> {
  switch (criterion.kind) {
    case 'field_nonempty': {
      const { path } = criterion;
      if (nonEmpty(FIELD_GETTERS[path](doc))) return { met: true };
      const target: CriterionTarget = path === 'context.purpose' || path === 'context.currentProcess' || path === 'context.deliveryProcess'
        ? { section: 'section-engagement', fields: [path] } : { section: 'section-delivery' };
      return { met: false, feedback: reason('empty'), target };
    }
    case 'field_equals': return (criterion.anyOf as string[]).includes(doc.delivery.commercialInputs.disposition) ? { met: true } : { met: false, feedback: reason('unexpected_value') };
    case 'records_min': {
      const collection = RECORD_COLLECTIONS[criterion.type]; if (!collection) return { met: false, feedback: reason('missing') };
      const count = collection(doc).filter(r => r.status === 'active' && !(criterion.excludeIds ?? []).includes(r.id as string)
        && criterion.filter.every(f => r[f.field] === f.equals) && (criterion.nonEmpty ?? []).every(field => nonEmpty(r[field]))).length;
      return count >= criterion.min ? { met: true } : { met: false, feedback: { kind: 'count', actual: count, required: criterion.min } };
    }
    case 'contradiction_resolved': {
      const c = doc.discovery.contradictions.find(x => x.id === criterion.contradictionId);
      const target: CriterionTarget = { section: 'section-discovery', recordType: 'contradiction', recordId: criterion.contradictionId };
      if (!c || c.status !== 'active' || c.state !== 'resolved' || !c.decisionId) return { met: false, feedback: reason('not_resolved'), target };
      const d = doc.decisions.find(x => x.id === c.decisionId);
      return d && d.status === 'active' && !d.supersededById && nonEmpty(d.statement) && nonEmpty(d.rationale) && nonEmpty(d.responsibleRole)
        ? { met: true } : { met: false, feedback: reason('decision_invalid'), target: { section: 'section-discovery', recordType: 'decision', recordId: c.decisionId } };
    }
    case 'promoted_requirement': {
      if (!isActive(doc, 'deliverable', criterion.deliverableId)) return { met: false, feedback: reason('link_missing') };
      let provenance = false;
      for (const r of doc.scope.requirements) {
        if (r.status !== 'active') continue;
        const sources = r.sourceResponseIds.filter(id => criterion.fromResponseIds.includes(id) && isActive(doc, 'response', id) && hasLink(doc, 'derived_from', { type: 'requirement', id: r.id }, { type: 'response', id }));
        if (!sources.length) continue;
        provenance = true;
        if (hasLink(doc, 'satisfied_by', { type: 'requirement', id: r.id }, { type: 'deliverable', id: criterion.deliverableId })) return { met: true };
      }
      return { met: false, feedback: reason(provenance ? 'link_missing' : 'provenance_missing') };
    }
    case 'link_exists': { const l = criterion.link; return isActive(doc, l.from.type, l.from.id) && isActive(doc, l.to.type, l.to.id) && hasLink(doc, l.kind, l.from, l.to) ? { met: true } : { met: false, feedback: reason('link_missing') }; }
    case 'readiness_stage': { const stage = deriveReadiness(doc, {}).stages[criterion.stage]; return stage.status === 'met' ? { met: true } : { met: false, feedback: { kind: 'findings', codes: [...new Set(stage.findings.map(f => f.code))].sort() } }; }
    case 'baseline_current': { const latest = latestBaseline(doc); if (!latest) return { met: false, feedback: reason('no_baseline') }; return coveredDigest(doc) === latest.digest ? { met: true } : { met: false, feedback: reason('baseline_stale') }; }
    case 'package_generated': {
      const latest = latestBaseline(doc); const marker = isD2(scenario) ? dEvidence(evidence).packages[criterion.audience] : evidence.lastPackage; // d2 keeps one marker per audience
      if (!latest) return { met: false, feedback: reason('no_baseline') };
      if (isD2(scenario) && coveredDigest(doc) !== latest.digest) return { met: false, feedback: reason('baseline_stale') };
      if (!marker) return { met: false, feedback: reason('package_missing') };
      if (marker.baselineId !== latest.id) return { met: false, feedback: reason('package_wrong_baseline') };
      if (marker.audience !== criterion.audience) return { met: false, feedback: reason('package_wrong_audience') };
      let digest: string; try { digest = audienceProjectionDigest(projectBaseline(latest, criterion.audience)); } catch { return { met: false, feedback: reason('package_unavailable') }; }
      if (digest !== marker.audienceDigest) return { met: false, feedback: reason('package_digest_mismatch') };
      if (isD2(scenario) && marker.technicalEvidenceDigest !== technicalEvidenceDigest(dEvidence(evidence))) return { met: false, feedback: reason('package_evidence_stale') }; // c1 markers are unchanged
      return { met: true };
    }
    case 'external_package_excludes': {
      const latest = latestBaseline(doc); if (!latest) return { met: false, feedback: reason('no_baseline') };
      let artifacts: Record<string, string>;
      try { artifacts = generatePackage(doc, latest.id, 'external_review', { generatedAt: SAVED_AT_PROBE, packageId: 'pkg_00000000', training: true }).artifacts; } catch { return { met: false, feedback: reason('package_unavailable') }; }
      const exposed = Object.values(artifacts).some(bytes => scenario.privateValues.some(value => bytes.includes(value)));
      return exposed ? { met: false, feedback: reason('private_value_exposed') } : { met: true };
    }
    case 'mapping_canon_passes': return mappingCanon(scenario, doc, criterion.anchorId);
    default: return evaluateDRule(scenario, doc, criterion, dEvidence(evidence)); // the closed d2 typed rules (curriculumCriteria.ts)
  }
}

export function gradeQuestions(task: ScenarioTask, answers: TaskAnswers): QuestionResult[] {
  return task.questions.map(q => { const chosen = Object.prototype.hasOwnProperty.call(answers.choices, q.id) ? answers.choices[q.id] : undefined; return { id: q.id, status: chosen === undefined ? 'unanswered' : chosen === q.correctChoiceId ? 'correct' : 'incorrect' }; });
}

/** Pass requires every applicable anchor, every criterion and every question. Reflection is never read. */
export async function assessTask(scenario: Scenario, doc: Doc, taskId: string, answers: TaskAnswers, evidence: PracticeEvidence): Promise<TaskAssessment> {
  const task = findTask(scenario, taskId); if (!task) throw new Error('unknown task');
  const anchors = evaluateAnchors(scenario, doc, task.relaxAnchors);
  if (isD2(scenario) && doc.engagementId !== scenario.startDocument.engagementId) anchors.push({ id: 'scenario-custody', kind: 'scenario_custody', status: 'not_met' });
  const criteria: CriterionResult[] = [];
  for (const c of task.criteria) { const v = await evaluateCriterion(scenario, doc, c, evidence); criteria.push({ id: c.id, kind: c.kind, status: v.met ? 'met' : 'not_met', ...(v.feedback ? { feedback: v.feedback } : {}), ...(v.target ? { target: v.target } : {}) }); }
  const questions = gradeQuestions(task, answers);
  const failedAnchors = anchors.filter(a => a.status === 'not_met').map(a => a.id);
  const passed = !failedAnchors.length && criteria.every(c => c.status === 'met') && questions.every(q => q.status === 'correct');
  return { taskId, passed, revision: doc.revision.number, coveredDigest: coveredDigest(doc), criteria, anchors, failedAnchors, questions };
}
export async function assessAll(scenario: Scenario, doc: Doc, answersFor: (taskId: string) => TaskAnswers, evidence: PracticeEvidence): Promise<TaskAssessment[]> {
  const out: TaskAssessment[] = []; for (const task of scenario.tasks) out.push(await assessTask(scenario, doc, task.id, answersFor(task.id), evidence)); return out;
}

/**
 * Approved per-criterion deterministic grader result exposed to mistake classification.
 * Contains only closed criterion IDs, criterion kinds, deterministic met/not_met statuses,
 * and structured typed feedback from `grader.ts` (never UI targets or free-text learner prose).
 */
export interface ApprovedCriterionResult {
  readonly id: string;
  readonly kind: string;
  readonly status: 'met' | 'not_met';
  readonly feedback?: CriterionFeedback;
}

/**
 * Extracts strictly validated per-criterion grader results for `taskId` from a live `TaskAssessment`.
 * Returns `null` if the assessment is missing, targets another task, or does not match the task's
 * declared criteria 1-for-1 (fail-closed). Deterministic `grader.ts` remains sole credit authority.
 */
export function approvedGraderCriteria(
  scenario: Scenario,
  taskId: string,
  assessment: TaskAssessment | undefined,
): readonly ApprovedCriterionResult[] | null {
  const task = findTask(scenario, taskId);
  if (!task || !assessment || assessment.taskId !== task.id) return null;
  if (assessment.criteria.length !== task.criteria.length) return null;
  const byId = new Map<string, CriterionResult>();
  for (const row of assessment.criteria) {
    if (byId.has(row.id) || (row.status !== 'met' && row.status !== 'not_met')) return null;
    byId.set(row.id, row);
  }
  const approved: ApprovedCriterionResult[] = [];
  for (const declared of task.criteria) {
    const result = byId.get(declared.id);
    if (!result || result.kind !== declared.kind) return null;
    const feedback = result.feedback === undefined ? undefined : closedFeedback(result.feedback);
    if (feedback === null) return null;
    approved.push({
      id: declared.id,
      kind: declared.kind,
      status: result.status,
      ...(feedback !== undefined ? { feedback } : {}),
    });
  }
  return deepFreeze(approved);
}

const FEEDBACK_CODE = /^[a-z][a-z0-9_]{0,63}$/;
const MAX_FEEDBACK_CODES = 64;
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

/**
 * Rebuilds grader feedback from its closed fields only: counts are non-negative integers, and reasons and finding codes
 * are snake_case identifiers. Any other shape or extra field returns `null`, so classification fails closed.
 */
function closedFeedback(feedback: CriterionFeedback): CriterionFeedback | null {
  const raw = feedback as unknown as Record<string, unknown>;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const keys = Object.keys(raw).sort().join(',');
  if (raw.kind === 'count') {
    return keys === 'actual,kind,required' && isCount(raw.actual) && isCount(raw.required)
      ? { kind: 'count', actual: raw.actual, required: raw.required } : null;
  }
  if (raw.kind === 'findings') {
    const codes = raw.codes;
    return keys === 'codes,kind' && Array.isArray(codes) && codes.length <= MAX_FEEDBACK_CODES
      && codes.every(code => typeof code === 'string' && FEEDBACK_CODE.test(code))
      ? { kind: 'findings', codes: [...codes] as string[] } : null;
  }
  if (raw.kind === 'reason') {
    return keys === 'kind,reason' && typeof raw.reason === 'string' && FEEDBACK_CODE.test(raw.reason)
      ? { kind: 'reason', reason: raw.reason as Extract<CriterionFeedback, { kind: 'reason' }>['reason'] } : null;
  }
  return null;
}
