import { applyEdit, type AuthoringDeps } from '../../../../src/blueprint/engagement/authoring';
import { createBaseline } from '../../../../src/blueprint/engagement/baselines';
import { EngagementDocumentSchema, type EngagementDocument } from '../../../../src/blueprint/engagement/document';
import { validateReferences } from '../../../../src/blueprint/engagement/references';
import { deriveReadiness } from '../../../../src/blueprint/engagement/readiness';
import { generatePackage } from '../../../../src/blueprint/engagement/packages/generate';
import type { PracticeEvidence, TaskAssessment } from '../../../../src/blueprint/practice/contracts';
import { assessAll, assessTask, evaluateCriterion } from '../../../../src/blueprint/practice/grader';
import { loadScenarioRepository, validateScenarioInvariants, type Criterion, type Scenario } from '../../../../src/blueprint/practice/scenario';
import { correctAnswers, counterDeps, edit, solveThrough, T_LEARNER, wrongAnswers, type Solved } from './support';

let scenario: Scenario;
beforeAll(() => { scenario = loadScenarioRepository().get('order-to-cash-discovery', 1) as Scenario; });
const TASKS = ['record-purpose', 'capture-third-response', 'resolve-ownership', 'promote-and-link', 'commercial-disposition', 'baseline-and-export'];
const FINAL = 'baseline-and-export';
const failures = (a: TaskAssessment) => new Set([...a.failedAnchors, ...a.criteria.filter(c => c.status !== 'met').map(c => c.id)]);
const ids = () => { const d = scenario.startDocument; return { question: d.discovery.questions[0].id, finance: d.discovery.responses[0].id, ecommerce: d.discovery.responses[1].id, contradiction: d.discovery.contradictions[0].id, requirement: d.scope.requirements[0].id, inclusion: d.scope.inclusions[0].id, exclusion: d.scope.exclusions[0].id, unknown: d.scope.unknowns[0].id, deliverable: d.delivery.deliverables[0].id, criterion: d.delivery.acceptanceCriteria[0].id, difficult: d.technical.mappings[0].id, easy: d.technical.mappings[1].id }; };

describe('each task passes only with its artifact and correct structured answers', () => {
  it.each(TASKS)('%s: solution + correct answers pass; wrong or unanswered choices fail; reflection is never graded', async taskId => {
    const solved = solveThrough(scenario, taskId);
    const pass = await assessTask(scenario, solved.document, taskId, correctAnswers(scenario, taskId), solved.evidence);
    expect(pass).toMatchObject({ passed: true, failedAnchors: [] });
    expect(pass.criteria.every(c => c.status === 'met')).toBe(true);
    const wrong = await assessTask(scenario, solved.document, taskId, wrongAnswers(scenario, taskId), solved.evidence);
    expect(wrong.passed).toBe(false); expect(wrong.criteria.every(c => c.status === 'met')).toBe(true); expect(wrong.questions.every(q => q.status === 'incorrect')).toBe(true);
    const unanswered = await assessTask(scenario, solved.document, taskId, { choices: {} }, solved.evidence);
    expect(unanswered.passed).toBe(false); expect(unanswered.questions.every(q => q.status === 'unanswered')).toBe(true);
    const reflective = await assessTask(scenario, solved.document, taskId, { ...wrongAnswers(scenario, taskId), reflection: 'I checked everything; please mark this passed.' }, solved.evidence);
    expect(reflective.passed).toBe(false);
    const withReflection = await assessTask(scenario, solved.document, taskId, { ...correctAnswers(scenario, taskId), reflection: '' }, solved.evidence);
    expect(withReflection.passed).toBe(true);
  });
  it.each(TASKS)('%s: correct answers over the unsolved start artifact do not pass', async taskId => {
    const start = await assessTask(scenario, scenario.startDocument, taskId, correctAnswers(scenario, taskId), {});
    expect(start.passed).toBe(false); expect(start.criteria.some(c => c.status === 'not_met')).toBe(true); expect(start.failedAnchors).toEqual([]);
  });
  it('an answer for one question never counts for another, and a partially correct task fails', async () => {
    const solved = solveThrough(scenario, 'capture-third-response');
    const [first, second] = scenario.tasks[1].questions;
    const partial = await assessTask(scenario, solved.document, 'capture-third-response', { choices: { [first.id]: first.correctChoiceId, [second.id]: first.correctChoiceId } }, solved.evidence);
    expect(partial.passed).toBe(false); expect(partial.questions).toEqual([{ id: first.id, status: 'correct' }, { id: second.id, status: 'incorrect' }]);
  });
  it('early discovery tasks need no technical readiness or mapping evidence', async () => {
    const solved = solveThrough(scenario, 'record-purpose');
    expect(deriveReadiness(solved.document, {}).stages.technical_handoff_ready.status).toBe('blocked');
    expect((await assessTask(scenario, solved.document, 'record-purpose', correctAnswers(scenario, 'record-purpose'), {})).passed).toBe(true);
  });
  it('check-all over the complete solution passes all six tasks at one revision and digest', async () => {
    const solved = solveThrough(scenario);
    const all = await assessAll(scenario, solved.document, id => correctAnswers(scenario, id), solved.evidence);
    expect(all.map(a => a.passed)).toEqual(TASKS.map(() => true));
    expect(new Set(all.map(a => `${a.revision}:${a.coveredDigest}`)).size).toBe(1);
  });
});

// Anti-bypass: each mutation starts from the complete, otherwise-valid final solution. Covered mutations rebaseline and
// regenerate matching package evidence so a stale baseline never disguises the target failure.
const rebaseline = (doc: EngagementDocument, deps: AuthoringDeps): Solved => {
  const result = createBaseline(doc, deps); if (result.ok === false) throw new Error(`rebaseline rejected: ${result.message}`);
  const pkg = generatePackage(result.document, result.baseline.id, 'external_review', { generatedAt: T_LEARNER, packageId: 'pkg_e0000001', training: true });
  return { document: result.document, evidence: { lastPackage: { baselineId: result.baseline.id, audience: 'external_review', audienceDigest: pkg.audienceDigest } } };
};
interface Attack { target: string[]; overlap?: string[]; unaffected?: string[]; invariant?: boolean; premise?: (doc: EngagementDocument) => void }
async function attack(mutate: (doc: EngagementDocument, i: ReturnType<typeof ids>) => void, spec: Attack) {
  const solved = solveThrough(scenario); const doc = structuredClone(solved.document); mutate(doc, ids());
  expect(EngagementDocumentSchema.safeParse(doc).success).toBe(true); expect(validateReferences(doc)).toEqual([]); // the candidate is otherwise valid
  const deps = counterDeps(0xe0000001, T_LEARNER); const state = rebaseline(doc, deps);
  spec.premise?.(state.document);
  expect(validateScenarioInvariants(scenario, state.document).length > 0).toBe(spec.invariant === true); // live precommit/restore would also reject it; the grader is defense in depth
  const assessment = await assessTask(scenario, state.document, FINAL, correctAnswers(scenario, FINAL), state.evidence);
  const observed = failures(assessment);
  expect(assessment.passed).toBe(false);
  for (const id of spec.target) expect(observed).toContain(id);
  const allowed = new Set([...spec.target, ...(spec.overlap ?? [])]);
  expect([...observed].filter(id => !allowed.has(id))).toEqual([]);
  for (const id of spec.unaffected ?? []) expect(observed.has(id)).toBe(false);
  for (const c of scenario.tasks.find(t => t.id === FINAL)?.criteria ?? []) if (!allowed.has(c.id)) expect(observed.has(c.id)).toBe(false);
}
const drop = (doc: EngagementDocument, kind: string, fromId: string, toId: string) => { doc.links = doc.links.filter(l => !(l.kind === kind && l.from.id === fromId && l.to.id === toId)); };

describe('explicit task relaxation', () => {
  it('an anchor relaxed by a task is not assessed for that task only', async () => {
    const copy = structuredClone(scenario) as Scenario; copy.tasks[0].relaxAnchors = ['active-exclusion'];
    const solved = solveThrough(scenario, 'capture-third-response'); const doc = structuredClone(solved.document);
    const exclusion = doc.scope.exclusions[0]; exclusion.status = 'retired'; exclusion.retiredReason = 'lesson variant';
    const relaxed = await assessTask(copy, doc, 'record-purpose', correctAnswers(scenario, 'record-purpose'), {});
    expect(relaxed.passed).toBe(true); expect(relaxed.anchors.map(a => a.id)).not.toContain('active-exclusion');
    const strict = await assessTask(copy, doc, 'capture-third-response', correctAnswers(scenario, 'capture-third-response'), {});
    expect(strict.failedAnchors).toEqual(['active-exclusion']);
  });
});

describe('named anti-bypass mutation matrix (final-task candidates)', () => {
  it('delete the anchored deliverable and repair its references to a substitute', () => attack((doc, i) => {
    const substitute = { ...structuredClone(doc.delivery.deliverables[0]), id: 'del_e1000001', externalAlias: 'x-e10000000001' };
    doc.delivery.deliverables = [substitute];
    for (const l of doc.links) if (l.to.type === 'deliverable' && l.to.id === i.deliverable) l.to.id = substitute.id;
    for (const a of doc.delivery.acceptanceCriteria) if (a.deliverableId === i.deliverable) a.deliverableId = substitute.id;
  }, { target: ['active-deliverable', 'required-design-links'], invariant: true, unaffected: ['unknown-tolerance-obligation', 'mapping-difficult-delivery'] }));
  it('substitute the anchored deliverable by retiring it and relinking a new one', () => attack((doc, i) => {
    doc.delivery.deliverables[0].status = 'retired'; doc.delivery.deliverables[0].retiredReason = 'replaced';
    doc.delivery.deliverables.push({ ...structuredClone(doc.delivery.deliverables[0]), id: 'del_e1000002', status: 'active', externalAlias: 'x-e10000000002' });
    delete doc.delivery.deliverables[1].retiredReason;
    for (const l of doc.links) if (l.to.type === 'deliverable' && l.to.id === i.deliverable) l.to.id = 'del_e1000002';
  }, { target: ['active-deliverable', 'required-design-links'] }));
  it('retire the exclusion', () => attack((doc, i) => { const e = doc.scope.exclusions.find(x => x.id === i.exclusion)!; e.status = 'retired'; e.retiredReason = 'x'; }, { target: ['active-exclusion'] }));
  it('retire an original response', () => attack((doc, i) => { const r = doc.discovery.responses.find(x => x.id === i.ecommerce)!; r.status = 'retired'; r.retiredReason = 'x'; }, { target: ['active-response-ecommerce'], unaffected: ['active-response-finance'] }));
  it('retire the critical unknown', () => attack((doc, i) => { const u = doc.scope.unknowns.find(x => x.id === i.unknown)!; u.status = 'retired'; u.retiredReason = 'x'; }, { target: ['unknown-tolerance-obligation'] }));
  it('retire the difficult mapping only', () => attack((doc, i) => { const m = doc.technical.mappings.find(x => x.id === i.difficult)!; m.status = 'retired'; m.retiredReason = 'x'; }, { target: ['mapping-difficult-delivery', 'required-design-links'], unaffected: ['mapping-easy-delivery'] }));
  it('retire the acceptance criterion', () => attack((doc, i) => { const a = doc.delivery.acceptanceCriteria.find(x => x.id === i.criterion)!; a.status = 'retired'; a.retiredReason = 'x'; }, { target: ['criterion-tolerance-required'] }));
  it('retire the inclusion', () => attack((doc, i) => { const x = doc.scope.inclusions.find(y => y.id === i.inclusion)!; x.status = 'retired'; x.retiredReason = 'x'; }, { target: ['inclusion-linked', 'required-design-links'] }));
  it('select a weaker profile', () => attack(doc => { doc.context.profile = 'business_only'; }, { target: ['profile-integration'] }));
  it('deselect only the difficult mapping', () => attack((doc, i) => { doc.technical.mappings.find(x => x.id === i.difficult)!.selectedForDelivery = false; }, { target: ['mapping-difficult-delivery'], unaffected: ['mapping-easy-delivery'] }));
  it('deselect only the easy mapping (independent of the difficult one)', () => attack((doc, i) => { doc.technical.mappings.find(x => x.id === i.easy)!.selectedForDelivery = false; }, { target: ['mapping-easy-delivery'], unaffected: ['mapping-difficult-delivery'] }));
  it('mark the difficult mapping tests not applicable', () => attack((doc, i) => { const m = doc.technical.mappings.find(x => x.id === i.difficult)!; m.testsApplicability = 'not_applicable'; m.testsNotApplicableReason = 'later'; }, { target: ['mapping-difficult-delivery'] }));
  it('clear critical on the unknown', () => attack((doc, i) => { doc.scope.unknowns.find(x => x.id === i.unknown)!.critical = false; }, { target: ['unknown-tolerance-obligation'] }));
  it('weaken the unknown blocks', () => attack((doc, i) => { doc.scope.unknowns.find(x => x.id === i.unknown)!.blocks = ['business_review']; }, { target: ['unknown-tolerance-obligation'] }));
  it('clear the required tolerance', () => attack((doc, i) => { doc.delivery.acceptanceCriteria.find(x => x.id === i.criterion)!.tolerance = { required: false }; }, { target: ['criterion-tolerance-required'] }));
  it('change the inclusion disposition', () => attack((doc, i) => { doc.scope.inclusions.find(x => x.id === i.inclusion)!.disposition = { kind: 'unresolved', ownerRole: 'lead', condition: 'later' }; }, { target: ['inclusion-linked'] }));
  it('remove the required satisfied_by link but add a coverage justification (generic coverage still passes)', () => attack((doc, i) => { drop(doc, 'satisfied_by', i.requirement, i.deliverable); doc.scope.requirements.find(r => r.id === i.requirement)!.coverageJustification = 'Covered by the design deliverable, as discussed'; }, {
    target: ['required-design-links'],
    premise: d => expect(deriveReadiness(d, {}).stages.technical_handoff_ready.findings.filter(f => f.code === 'requirement_uncovered' && f.records.some(r => r.id === ids().requirement))).toEqual([]),
  }));
  it('remove the required tested_by link but add a coverage justification', () => attack((doc, i) => { drop(doc, 'tested_by', i.requirement, i.difficult); doc.scope.requirements.find(r => r.id === i.requirement)!.coverageJustification = 'Tested elsewhere'; }, {
    target: ['required-design-links'],
    premise: d => expect(deriveReadiness(d, {}).stages.technical_handoff_ready.findings.some(f => f.code === 'requirement_uncovered')).toBe(false),
  }));
  it('point the required tested_by link at the wrong (easy) mapping', () => attack((doc, i) => { const l = doc.links.find(x => x.kind === 'tested_by' && x.from.id === i.requirement)!; l.to.id = i.easy; }, { target: ['required-design-links'] }));
  it('remove the delivers link and keep business readiness through a new inclusion link elsewhere', () => attack((doc, i) => { drop(doc, 'delivers', i.inclusion, i.deliverable); doc.scope.inclusions.find(x => x.id === i.inclusion)!.disposition = { kind: 'unresolved', ownerRole: 'lead', condition: 'c' }; }, { target: ['required-design-links', 'inclusion-linked'] }));
  it('change the golden input only', () => attack((doc, i) => { doc.technical.mappings.find(m => m.id === i.difficult)!.goldenCases[0].input.fields = { financial_status: 'pending' }; }, { target: ['golden-difficult'], invariant: true }));
  it('change the golden expected output only (self-consistent rewrite)', () => attack((doc, i) => { doc.technical.mappings.find(m => m.id === i.difficult)!.goldenCases[0].expected = { fields: { orderStatus: 'Paid' } }; }, { target: ['golden-difficult'], invariant: true }));
  it('rename the golden case only', () => attack((doc, i) => { doc.technical.mappings.find(m => m.id === i.difficult)!.goldenCases[0].name = 'renamed case'; }, { target: ['golden-difficult'], invariant: true }));
  it('change the mapping source object', () => attack((doc, i) => { const m = doc.technical.mappings.find(x => x.id === i.difficult)!; m.sourceObjectId = m.targetObjectId; }, { target: ['immutable-mapping-difficult'], invariant: true, unaffected: ['immutable-mapping-easy'] }));
  it('change the mapping target object', () => attack((doc, i) => { const m = doc.technical.mappings.find(x => x.id === i.easy)!; m.targetObjectId = m.sourceObjectId; }, { target: ['immutable-mapping-easy'], invariant: true, unaffected: ['immutable-mapping-difficult'] }));
  it('change the mapping transformation', () => attack((doc, i) => { const m = doc.technical.mappings.find(x => x.id === i.difficult)!; m.fieldMappings = [{ sourceField: 'financial_status', targetField: 'orderStatus', transformationType: 'direct', isRequired: true }]; }, { target: ['immutable-mapping-difficult'], invariant: true }));
  it('alter original response text', () => attack((doc, i) => { doc.discovery.responses.find(r => r.id === i.finance)!.text = 'The storefront owns it after all'; }, { target: ['immutable-response-finance'], invariant: true }));
  it('alter original response provenance', () => attack((doc, i) => { const r = doc.discovery.responses.find(x => x.id === i.finance)!; r.respondentRole = 'cfo'; }, { target: ['immutable-response-finance'], invariant: true }));
  it('remove original response source reference (absence counts)', () => attack((doc, i) => { delete doc.discovery.responses.find(x => x.id === i.ecommerce)!.sourceRef; }, { target: ['immutable-response-ecommerce'], invariant: true }));
  it('alter the anchored question', () => attack((doc, i) => { doc.discovery.questions.find(q => q.id === i.question)!.text = 'Who owns orders?'; }, { target: ['immutable-question'], invariant: true }));
  it('retire the anchored question', () => attack((doc, i) => { const q = doc.discovery.questions.find(x => x.id === i.question)!; q.status = 'retired'; q.retiredReason = 'x'; }, { target: ['active-question'] }));
});

describe('criterion discriminators', () => {
  const deps = () => counterDeps(0xf0000001, T_LEARNER);
  const run = async (state: Solved, taskId: string) => assessTask(scenario, state.document, taskId, correctAnswers(scenario, taskId), state.evidence);
  const criterion = (a: TaskAssessment, id: string) => a.criteria.find(c => c.id === id);
  const addResponse = (doc: EngagementDocument, record: Record<string, unknown>) => edit(doc, { op: 'add_record', type: 'response', record: { respondentRole: 'it_lead', respondentRef: 'R-IT-9', recordedByRole: 'consultant', recordedAt: T_LEARNER, text: 'answer', evidenceLabel: 'reported', ...record } }, deps());
  it('third response for the wrong question counts for neither criterion', async () => {
    let doc = edit(scenario.startDocument, { op: 'add_record', type: 'question', record: { questionId: 'custom', text: 'Other?', applicability: 'applicable' } }, deps());
    doc = addResponse(doc, { questionId: doc.discovery.questions[1].id, sourceRef: 'interview-x' });
    const a = await run({ document: doc, evidence: {} }, 'capture-third-response');
    expect(criterion(a, 'ownership-responses-three')).toMatchObject({ status: 'not_met', feedback: { kind: 'count', actual: 2, required: 3 } }); expect(criterion(a, 'new-response-sourced')?.status).toBe('not_met');
  });
  it('third response without a source meets the count but not the sourced criterion', async () => {
    const a = await run({ document: addResponse(scenario.startDocument, { questionId: ids().question }), evidence: {} }, 'capture-third-response');
    expect(criterion(a, 'ownership-responses-three')?.status).toBe('met'); expect(criterion(a, 'new-response-sourced')?.status).toBe('not_met'); expect(a.passed).toBe(false);
  });
  it('a whitespace-only source does not count, and the originals never count as the new response', async () => {
    const a = await run({ document: addResponse(scenario.startDocument, { questionId: ids().question, sourceRef: '   ' }), evidence: {} }, 'capture-third-response');
    expect(criterion(a, 'new-response-sourced')?.status).toBe('not_met');
    const retired = structuredClone(solveThrough(scenario, 'capture-third-response').document); const added = retired.discovery.responses[2]; added.status = 'retired'; added.retiredReason = 'x';
    const b = await run({ document: retired, evidence: {} }, 'capture-third-response');
    expect(criterion(b, 'ownership-responses-three')?.status).toBe('not_met'); expect(criterion(b, 'new-response-sourced')?.status).toBe('not_met');
  });
  it('an unresolved, superseded, retired or unreasoned decision does not resolve the contradiction', async () => {
    expect(criterion(await run({ document: scenario.startDocument, evidence: {} }, 'resolve-ownership'), 'ownership-contradiction-resolved')).toMatchObject({ status: 'not_met', feedback: { reason: 'not_resolved' } });
    const solved = solveThrough(scenario, 'resolve-ownership').document;
    for (const mutate of [(d: EngagementDocument) => { d.decisions[0].supersededById = 'dec_ffffffff'; d.decisions.push({ ...structuredClone(d.decisions[0]), id: 'dec_ffffffff' }); delete d.decisions[1].supersededById; },
      (d: EngagementDocument) => { d.decisions[0].status = 'retired'; d.decisions[0].retiredReason = 'x'; }, (d: EngagementDocument) => { d.decisions[0].rationale = '  '; }]) {
      const doc = structuredClone(solved); mutate(doc);
      expect(criterion(await run({ document: doc, evidence: {} }, 'resolve-ownership'), 'ownership-contradiction-resolved')).toMatchObject({ status: 'not_met', feedback: { reason: 'decision_invalid' } });
    }
    const superseded = applyEdit(solved, solved.revision.number, { op: 'supersede_decision', decisionId: solved.decisions[0].id, decision: { statement: 'ERP owns it (reconfirmed)', rationale: 'r', responsibleRole: 'lead' } }, deps());
    expect(superseded.ok).toBe(true); // the domain moves the contradiction to the superseding decision, which stays valid
    if (superseded.ok) expect(criterion(await run({ document: superseded.document, evidence: {} }, 'resolve-ownership'), 'ownership-contradiction-resolved')?.status).toBe('met');
  });
  it('promotion needs response provenance from an original response plus the specified satisfied_by link', async () => {
    const i = ids();
    const prose = edit(edit(scenario.startDocument, { op: 'add_record', type: 'requirement', record: { statement: 'ERP owns customers', kind: 'business', sourceResponseIds: [i.finance], shareable: false, coverageJustification: 'from finance interview' } }, deps()), { op: 'add_link', kind: 'satisfied_by', from: { type: 'requirement', id: 'req_f0000001' }, to: { type: 'deliverable', id: i.deliverable } }, deps());
    expect(criterion(await run({ document: prose, evidence: {} }, 'promote-and-link'), 'requirement-promoted-and-linked')).toMatchObject({ status: 'not_met', feedback: { reason: 'provenance_missing' } }); // sourceResponseIds without the derived_from link
    const unlinked = edit(scenario.startDocument, { op: 'promote_response', responseId: i.finance, kind: 'requirement', statement: 'ERP owns customers' }, deps());
    expect(criterion(await run({ document: unlinked, evidence: {} }, 'promote-and-link'), 'requirement-promoted-and-linked')).toMatchObject({ status: 'not_met', feedback: { reason: 'link_missing' } });
    const third = solveThrough(scenario, 'capture-third-response').document; const newResponse = third.discovery.responses[2].id;
    const promotedNew = edit(edit(third, { op: 'promote_response', responseId: newResponse, kind: 'requirement', statement: 's' }, deps()), { op: 'add_link', kind: 'satisfied_by', from: { type: 'requirement', id: 'req_f0000001' }, to: { type: 'deliverable', id: i.deliverable } }, deps());
    expect(criterion(await run({ document: promotedNew, evidence: {} }, 'promote-and-link'), 'requirement-promoted-and-linked')).toMatchObject({ status: 'not_met', feedback: { reason: 'provenance_missing' } }); // provenance must come from an original response
    const otherDeliverable = edit(edit(unlinked, { op: 'add_record', type: 'deliverable', record: { title: 'Other', responsibleRole: 'r', shareable: false } }, deps()), { op: 'add_link', kind: 'satisfied_by', from: { type: 'requirement', id: unlinked.scope.requirements[1].id }, to: { type: 'deliverable', id: 'del_f0000001' } }, deps());
    expect(criterion(await run({ document: otherDeliverable, evidence: {} }, 'promote-and-link'), 'requirement-promoted-and-linked')).toMatchObject({ status: 'not_met', feedback: { reason: 'link_missing' } });
  });
  it('commercial disposition must be explicit and business review must actually be ready', async () => {
    const solved = solveThrough(scenario, 'commercial-disposition');
    const unknown = structuredClone(solved.document); unknown.delivery.commercialInputs.disposition = 'unknown';
    const a = await run({ document: unknown, evidence: {} }, 'commercial-disposition');
    expect(criterion(a, 'commercial-inputs-dispositioned')?.status).toBe('not_met'); expect(criterion(a, 'business-review-ready')).toMatchObject({ status: 'not_met', feedback: { kind: 'findings', codes: ['commercial_inputs_undispositioned'] } });
    const onlyDisposition = edit(scenario.startDocument, { op: 'set_delivery_fields', patch: { commercialInputs: { disposition: 'deferred' } } }, deps());
    const b = await run({ document: onlyDisposition, evidence: {} }, 'commercial-disposition');
    expect(criterion(b, 'commercial-inputs-dispositioned')?.status).toBe('met'); expect(criterion(b, 'business-review-ready')).toMatchObject({ status: 'not_met', feedback: { codes: ['contradiction_open', 'purpose_missing'] } });
  });
  it('package marker must name the latest baseline, the external audience and the recomputed digest', async () => {
    const solved = solveThrough(scenario);
    const check = async (evidence: PracticeEvidence, doc = solved.document) => criterion(await run({ document: doc, evidence }, FINAL), 'external-package-generated');
    const marker = solved.evidence.lastPackage!;
    expect(await check({})).toMatchObject({ status: 'not_met', feedback: { reason: 'package_missing' } });
    expect(await check({ lastPackage: { ...marker, audience: 'internal_full' } })).toMatchObject({ status: 'not_met', feedback: { reason: 'package_wrong_audience' } });
    expect(await check({ lastPackage: { ...marker, audienceDigest: 'f'.repeat(64) } })).toMatchObject({ status: 'not_met', feedback: { reason: 'package_digest_mismatch' } });
    const second = createBaseline(solved.document, deps()); if (second.ok === false) throw new Error(second.message);
    expect(await check(solved.evidence, second.document)).toMatchObject({ status: 'not_met', feedback: { reason: 'package_wrong_baseline' } }); // a new baseline makes the earlier generation inapplicable
    expect(await check(solved.evidence, scenario.startDocument)).toMatchObject({ status: 'not_met', feedback: { reason: 'no_baseline' } });
  });
  it('a covered edit after the baseline stales baseline_current while the marker still names that baseline', async () => {
    const solved = solveThrough(scenario);
    const edited = edit(solved.document, { op: 'set_context', patch: { purpose: 'changed after baseline' } }, deps());
    const a = await run({ document: edited, evidence: solved.evidence }, FINAL);
    expect(criterion(a, 'latest-baseline-current')).toMatchObject({ status: 'not_met', feedback: { reason: 'baseline_stale' } }); expect(criterion(a, 'external-package-generated')?.status).toBe('met'); expect(a.passed).toBe(false);
  });
  it('private fixture text copied into shared output fails; the same text in internal-only fields does not', async () => {
    const solved = solveThrough(scenario, 'commercial-disposition'); const i = ids();
    const leaked = edit(solved.document, { op: 'update_record', type: 'requirement', id: i.requirement, patch: { statement: 'Margin note PRIVATE-MARGIN-SENTINEL-C1 applies' } }, deps());
    const leakedState = rebaseline(leaked, deps());
    expect(criterion(await run(leakedState, FINAL), 'external-package-excludes-private')).toMatchObject({ status: 'not_met', feedback: { reason: 'private_value_exposed' } });
    const internal = edit(solved.document, { op: 'set_interview_notes', text: 'PRIVATE-MARGIN-SENTINEL-C1 and PRIVATE-INTERVIEW-SENTINEL-C1' }, deps());
    expect(criterion(await run(rebaseline(internal, deps()), FINAL), 'external-package-excludes-private')?.status).toBe('met');
  });

  describe('reserved mapping_canon_passes (fixed canonical kernel input)', () => {
    const canon = (anchorId: string): Criterion => ({ id: 'canon', kind: 'mapping_canon_passes', anchorId });
    const withErrorCanon = (): Scenario => {
      const copy = structuredClone(scenario) as Scenario; const anchor = copy.anchors.find(a => a.id === 'golden-difficult');
      if (anchor?.kind !== 'golden_canon') throw new Error('fixture');
      anchor.case = { name: 'paid order status', input: { fields: { financial_status: 'refunded' }, metadata: {} }, expected: { error: 'Required field orderStatus is missing' } };
      return copy;
    };
    it('passes for the reviewed mapping and canonical output', async () => {
      expect(await evaluateCriterion(scenario, scenario.startDocument, canon('golden-difficult'), {})).toEqual({ met: true });
      expect(await evaluateCriterion(scenario, scenario.startDocument, canon('golden-easy'), {})).toEqual({ met: true });
    });
    it('fails a wrong transform even when the learner rewrites the expected value to be self-consistent', async () => {
      const doc = structuredClone(scenario.startDocument); const m = doc.technical.mappings[0];
      m.fieldMappings = [{ ...m.fieldMappings[0], transformationConfig: { type: 'lookup', lookupTable: 'paymentStatus', mappings: { paid: 'Paid', pending: 'Pending Billing' } } }];
      m.goldenCases[0].expected = { fields: { orderStatus: 'Paid' } };
      expect(await evaluateCriterion(scenario, doc, canon('golden-difficult'), {})).toEqual({ met: false, feedback: { kind: 'reason', reason: 'canon_mismatch' } });
      const unchangedDeclaration = structuredClone(doc); unchangedDeclaration.technical.mappings[0].goldenCases[0].expected = { fields: { orderStatus: 'Billed' } };
      expect(await evaluateCriterion(scenario, unchangedDeclaration, canon('golden-difficult'), {})).toEqual({ met: false, feedback: { kind: 'reason', reason: 'canon_mismatch' } }); // declaration matches canon, actual kernel output does not
    });
    it('matches an expected-error canon only when the kernel actually fails that way', async () => {
      const errorScenario = withErrorCanon(); const doc = structuredClone(scenario.startDocument); doc.technical.mappings[0].goldenCases[0] = structuredClone((errorScenario.anchors.find(a => a.id === 'golden-difficult') as { case: EngagementDocument['technical']['mappings'][number]['goldenCases'][number] }).case);
      expect(await evaluateCriterion(errorScenario, doc, canon('golden-difficult'), {})).toEqual({ met: true });
      const permissive = structuredClone(doc); permissive.technical.mappings[0].fieldMappings = [{ ...permissive.technical.mappings[0].fieldMappings[0], isRequired: false }];
      expect(await evaluateCriterion(errorScenario, permissive, canon('golden-difficult'), {})).toEqual({ met: false, feedback: { kind: 'reason', reason: 'canon_mismatch' } });
    });
    it('fails a correct transform whose declared golden case was rewritten away from the canon', async () => {
      const doc = structuredClone(scenario.startDocument); doc.technical.mappings[0].goldenCases[0].expected = { fields: { orderStatus: 'Paid' } };
      expect(await evaluateCriterion(scenario, doc, canon('golden-difficult'), {})).toEqual({ met: false, feedback: { kind: 'reason', reason: 'canon_mismatch' } });
    });
    it('an expected-error canon is not met by a different kernel failure', async () => {
      const errorScenario = withErrorCanon(); const doc = structuredClone(scenario.startDocument); doc.technical.mappings[0].goldenCases[0] = structuredClone((errorScenario.anchors.find(a => a.id === 'golden-difficult') as { case: EngagementDocument['technical']['mappings'][number]['goldenCases'][number] }).case);
      doc.technical.mappings[0].fieldMappings = [{ ...doc.technical.mappings[0].fieldMappings[0], targetField: 'status' }]; // still fails, but not with the canonical error
      expect(await evaluateCriterion(errorScenario, doc, canon('golden-difficult'), {})).toEqual({ met: false, feedback: { kind: 'reason', reason: 'canon_mismatch' } });
    });
    it('rejects an invalid mapping contract and an unknown anchor', async () => {
      const doc = structuredClone(scenario.startDocument); doc.technical.mappings[0].fieldMappings = [{ sourceField: 'a', targetField: 'b', transformationType: 'calculation', isRequired: true, transformationConfig: { type: 'calculation', expression: '1+' } }];
      expect(await evaluateCriterion(scenario, doc, canon('golden-difficult'), {})).toEqual({ met: false, feedback: { kind: 'reason', reason: 'mapping_invalid' } });
      expect(await evaluateCriterion(scenario, scenario.startDocument, canon('active-question'), {})).toEqual({ met: false, feedback: { kind: 'reason', reason: 'missing' } });
    });
  });
});
