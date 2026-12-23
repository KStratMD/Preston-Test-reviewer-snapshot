import { assessAll, assessTask } from '../../../../src/blueprint/practice/grader';
import type { DAssessmentEvidence, TaskAssessment } from '../../../../src/blueprint/practice/contracts';
import type { EngagementDocument } from '../../../../src/blueprint/engagement/document';
import { Author, T_L, correct, deps, packageEvidence, technicalEvidence, type Solved } from './curriculumAuthoring';
import { ALL_SCENARIOS, CORE_SCENARIOS, built, solveThrough } from './curriculumRegistry';
import { LEGACY_ARTIFACT_NAMES } from '../../../../src/blueprint/practice/legacyExports';

jest.setTimeout(60000);
const C_SCENARIO_SHA256 = '94ad041b113fbf429df0f98375d934303a64faef48285b596434294712c5d488'; // Reviewed Foundation scenario bytes
type Doc = EngagementDocument;
const wrongFor = (scenario: Awaited<ReturnType<typeof built>>['parsed'], taskId: string) => { const t = scenario.tasks.find(x => x.id === taskId)!; return { choices: Object.fromEntries(t.questions.map(q => [q.id, q.choices.find(c => c.id !== q.correctChoiceId)!.id])) }; };
const status = (a: TaskAssessment) => Object.fromEntries(a.criteria.map(c => [c.id, c.status]));
/** Assesses one task with correct answers; returns met/not_met per criterion plus the overall pass and failed anchors. */
async function grade(id: string, taskId: string, document: Doc, evidence: DAssessmentEvidence) {
  const { parsed } = await built(id);
  const a = await assessTask(parsed, document, taskId, correct(parsed, taskId), evidence);
  return { passed: a.passed, criteria: status(a), failedAnchors: a.failedAnchors, assessment: a };
}
/** Applies a change to a solved state through real authoring operations (unless `raw`), keeping evidence unless replaced. */
let varyIds = 0xd0f00001; // each variation draws fresh IDs, so nested variations never collide
function vary(state: Solved, change: (a: Author) => void): Solved { const a = new Author(state.document, deps((varyIds += 0x100), T_L)); change(a); return { ...state, document: a.doc }; }

it('targets only missing K1 context fields in the live assessment', async () => {
  const { parsed } = await built('d-capstone-discovery');
  const document = structuredClone(parsed.startDocument);
  const context = async () => (await assessTask(parsed, document, 'discover', correct(parsed, 'discover'), {})).criteria.find(result => result.id === 'k1-context');
  expect(await context()).toMatchObject({
    status: 'not_met', feedback: { kind: 'reason', reason: 'empty' },
    target: { section: 'section-engagement', fields: ['context.purpose', 'context.currentProcess'] },
  });
  document.context.purpose = 'Compare synthetic shipment records';
  document.context.currentProcess = '   ';
  expect(await context()).toMatchObject({ status: 'not_met', target: { fields: ['context.currentProcess'] } });
  document.context.currentProcess = 'Reconcile test orders';
  const filled = await context();
  expect(filled?.status).toBe('met');
  expect(filled?.target).toBeUndefined();
});

it('L-exports: authored criteria require five current inspections and the no-execution answer', async () => {
  const { scenario, final } = await solveThrough('d-import');
  const check = (evidence: DAssessmentEvidence, document = final.document, answers = correct(scenario, 'exports')) => assessTask(scenario, document, 'exports', answers, evidence);
  expect((await check(final.evidence)).passed).toBe(true);
  expect((await check({ ...final.evidence, legacyExport: undefined })).passed).toBe(false);
  const marker = final.evidence.legacyExport!;
  for (const name of LEGACY_ARTIFACT_NAMES) expect((await check({ ...final.evidence, legacyExport: { ...marker, inspected: marker.inspected.filter(n => n !== name) } })).passed).toBe(false);
  for (const patch of [{ revision: marker.revision + 1 }, { coveredDigest: 'f'.repeat(64) }]) expect((await check({ ...final.evidence, legacyExport: { ...marker, ...patch } })).passed).toBe(false);
  const changed = vary(final, a => a.edit({ op: 'update_record', type: 'system', id: a.doc.technical.systems[0].id, patch: { vendor: 'Changed after inspection' } }));
  expect((await check(final.evidence, changed.document)).passed).toBe(false);
  expect((await check(final.evidence, final.document, { choices: { 't4-export-boundary': 'execute' } })).passed).toBe(false);
});

describe('every D scenario (core, optional and maintainer): real-domain solutions pass each task at its own time and all tasks at one final snapshot', () => {
  it.each(Object.keys(ALL_SCENARIOS))('%s', async id => {
    const { scenario, states, final } = await solveThrough(id);
    for (const task of scenario.tasks) {
      const at = await assessTask(scenario, states[task.id].document, task.id, correct(scenario, task.id), states[task.id].evidence);
      expect({ task: task.id, passed: at.passed, criteria: status(at), failedAnchors: at.failedAnchors }).toEqual({ task: task.id, passed: true, criteria: Object.fromEntries(task.criteria.map(c => [c.id, 'met'])), failedAnchors: [] });
      const wrong = await assessTask(scenario, states[task.id].document, task.id, wrongFor(scenario, task.id), states[task.id].evidence);
      expect(wrong.passed).toBe(false); expect(status(wrong)).toEqual(status(at)); // a wrong structured answer fails an otherwise passing artifact
      const reflected = await assessTask(scenario, states[task.id].document, task.id, { ...correct(scenario, task.id), reflection: 'Anything at all <b>ungraded</b>' }, states[task.id].evidence);
      expect(reflected).toEqual(at); // reflection never changes the result
    }
    const all = await assessAll(scenario, final.document, t => correct(scenario, t), final.evidence);
    expect(all.map(a => [a.taskId, a.passed])).toEqual(scenario.tasks.map(t => [t.id, true]));
    const allowed = new Set<string>([...scenario.allowedEdits, 'baseline', 'acceptance']);
    expect(final.ops.filter(op => !allowed.has(op))).toEqual([]); // solutions use only operations the scenario permits
    for (const task of scenario.tasks) if (task.criteria.length === 0) expect('kind' in task && task.kind).toBe('reasoning_only');
  });
  it('the start document passes no artifact task (nothing is completed by opening a page)', async () => {
    for (const id of Object.keys(ALL_SCENARIOS)) {
      const { parsed } = await built(id);
      for (const task of parsed.tasks) if (task.criteria.length) expect({ id, task: task.id, passed: (await assessTask(parsed, parsed.startDocument, task.id, correct(parsed, task.id), { packages: {}, technicalChecks: {}, restoredSession: false, simulations: {} })).passed }).toEqual({ id, task: task.id, passed: false });
    }
  });
});

describe('D-C1-formats', () => {
  it('reasoning-only tasks pass on correct structured answers alone and claim no artifact', async () => {
    const { parsed } = await built('d-orientation');
    for (const taskId of ['formats', 'authority']) {
      const a = await assessTask(parsed, parsed.startDocument, taskId, correct(parsed, taskId), {});
      expect(a).toMatchObject({ passed: true, criteria: [] });
      expect((await assessTask(parsed, parsed.startDocument, taskId, { choices: {} }, {})).passed).toBe(false);
    }
    expect(parsed.tasks.find(t => t.id === 'authority')!.questions[0].correctChoiceId).toBe('scope-only'); // accepted never means may execute
  });
});

describe('D-C2-provenance', () => {
  it('tells learners to preserve both original responses before checking the contradiction', async () => {
    const { parsed } = await built('d-orientation');
    const task = parsed.tasks.find(item => item.id === 'two-roles');
    expect(task?.instructions).toContain('Leave both original responses unchanged. Check that both accounts are still visible afterward.');
  });

  it('fails when either answer is overwritten, retired or loses provenance, or the contradiction does not name both', async () => {
    const { names, states } = await solveThrough('d-orientation', 'two-roles'); const solved = states['two-roles'];
    expect((await grade('d-orientation', 'two-roles', solved.document, solved.evidence)).passed).toBe(true);
    // Raw document changes model a forged file; custody invariants refuse them at commit/restore, and assessment independently fails them.
    const raw = (change: (d: any) => void) => { const d = structuredClone(solved.document) as any; change(d); return d as Doc; };
    const overwritten = await grade('d-orientation', 'two-roles', raw(d => { d.discovery.responses[1].text = 'The ERP owns the order.'; }), solved.evidence);
    expect(overwritten.criteria).toEqual({ 'c2-provenance': 'not_met', 'c2-contradiction': 'met' }); expect(overwritten.failedAnchors).toEqual(['keep-ecommerce']);
    const unsourced = await grade('d-orientation', 'two-roles', raw(d => { delete d.discovery.responses[0].sourceRef; }), solved.evidence);
    expect(unsourced.criteria['c2-provenance']).toBe('not_met');
    const retired = vary(solved, a => a.edit({ op: 'retire_record', type: 'response', id: names.responseEcommerce, reason: 'Superseded by finance answer' }));
    expect((await grade('d-orientation', 'two-roles', retired.document, retired.evidence)).criteria).toEqual({ 'c2-provenance': 'not_met', 'c2-contradiction': 'met' });
    const onlyOne = vary({ ...solved, document: states.authority.document }, a => a.add('contradiction', { questionId: names.question, responseIds: [names.responseFinance, names.responseFinance] }, 'self'));
    expect((await grade('d-orientation', 'two-roles', onlyOne.document, onlyOne.evidence)).criteria).toEqual({ 'c2-provenance': 'met', 'c2-contradiction': 'not_met' });
    const two = vary(solved, a => a.add('contradiction', { questionId: names.question, responseIds: [names.responseEcommerce, names.responseFinance] }, 'duplicate'));
    const ambiguous = await grade('d-orientation', 'two-roles', two.document, two.evidence);
    expect(ambiguous.criteria['c2-contradiction']).toBe('not_met'); expect(ambiguous.assessment.criteria[1].feedback).toEqual({ kind: 'reason', reason: 'ambiguous' });
  });
});

describe('D-C3-custody', () => {
  it('requires the server restored flag and all three current comparison outcomes; stale, wrong or missing markers fail', async () => {
    const { states } = await solveThrough('d-orientation'); const solved = states.custody;
    expect((await grade('d-orientation', 'custody', solved.document, solved.evidence)).passed).toBe(true);
    const notRestored = await grade('d-orientation', 'custody', solved.document, { ...solved.evidence, restoredSession: false });
    expect(notRestored.criteria).toEqual({ 'c3-restored': 'not_met', 'c3-older': 'met', 'c3-newer': 'met', 'c3-conflict': 'met' });
    const wrongChoice = { ...solved.evidence, simulations: { ...solved.evidence.simulations, 'custody-comparison:conflicting': { ...solved.evidence.simulations['custody-comparison:conflicting']!, outcomeId: 'replace-after-review' } } };
    expect((await grade('d-orientation', 'custody', solved.document, wrongChoice)).criteria['c3-conflict']).toBe('not_met');
    const missing = { ...solved.evidence, simulations: { ...solved.evidence.simulations } }; delete missing.simulations['custody-comparison:older'];
    expect((await grade('d-orientation', 'custody', solved.document, missing)).criteria['c3-older']).toBe('not_met');
    const edited = vary(solved, a => a.add('response', { questionId: solved.document.discovery.questions[0].id, respondentRole: 'it_lead', respondentRef: 'R-IT', recordedByRole: 'consultant', recordedAt: T_L, sourceRef: 'interview-it', text: 'Later answer', evidenceLabel: 'reported' }, 'later'));
    const stale = await grade('d-orientation', 'custody', edited.document, edited.evidence); // markers bind to revision and covered digest, not to navigation
    expect(stale.criteria).toEqual({ 'c3-restored': 'met', 'c3-older': 'not_met', 'c3-newer': 'not_met', 'c3-conflict': 'not_met' });
    expect(stale.assessment.criteria[1].feedback).toEqual({ kind: 'reason', reason: 'evidence_stale' });
  });
});

describe('D-D0-profile', () => {
  it('blank context, a missing or blank not-applicable reason and profile bypasses fail; business-only is never integration-ready', async () => {
    const { states } = await solveThrough('d-profile-comparison'); const ctx = states['business-context']; const done = states.applicability;
    const blankRole = vary(ctx, a => a.edit({ op: 'set_context', patch: { responsibleStaffRole: '   ' } }));
    expect((await grade('d-profile-comparison', 'business-context', blankRole.document, blankRole.evidence)).criteria).toEqual({ 'd0-context': 'not_met' });
    const profileOnly = vary(ctx, a => a.edit({ op: 'set_profile', profile: 'business_only' }));
    expect((await grade('d-profile-comparison', 'applicability', profileOnly.document, profileOnly.evidence)).assessment.criteria[0].feedback).toEqual({ kind: 'reason', reason: 'reason_missing' });
    const blankReason = vary(profileOnly, a => a.edit({ op: 'set_technical_fields', patch: { notApplicable: [{ section: 'integration_design', reason: ' ' }] } }));
    expect((await grade('d-profile-comparison', 'applicability', blankReason.document, blankReason.evidence)).criteria).toEqual({ 'd0-not-applicable': 'not_met' });
    const integrationWithMarker = vary(ctx, a => a.edit({ op: 'set_technical_fields', patch: { notApplicable: [{ section: 'integration_design', reason: 'Checklist only' }] } }));
    expect((await grade('d-profile-comparison', 'applicability', integrationWithMarker.document, integrationWithMarker.evidence)).assessment.criteria[0].feedback).toEqual({ kind: 'reason', reason: 'profile_mismatch' });
    const { parsed } = await built('d-profile-comparison');
    const probe = { ...parsed, tasks: [{ ...parsed.tasks[1], id: 'ready-probe', criteria: [{ id: 'ready', kind: 'technical_ready', args: {} }] }] } as never;
    const ready = await assessTask(probe, done.document, 'ready-probe', correct(parsed, 'applicability'), done.evidence);
    expect(ready.criteria[0]).toMatchObject({ status: 'not_met', feedback: { kind: 'reason', reason: 'not_integration_ready' } });
  });
});

describe('D-D1-discovery', () => {
  it('bank wording, uniqueness, attribution, owned follow-up and reference-only linked evidence are each required', async () => {
    const { names, states } = await solveThrough('d-discovery'); const bank = states['bank-and-custom']; const ev = states['response-evidence'];
    const raw = (s: Solved, change: (d: any) => void) => { const d = structuredClone(s.document) as any; change(d); return d as Doc; };
    const g = async (task: string, doc: Doc) => (await grade('d-discovery', task, doc, bank.evidence)).assessment.criteria[0];
    const bankQ = (d: any) => d.discovery.questions.find((q: any) => q.questionId === 'ownership');
    expect(await g('bank-and-custom', raw(bank, d => { bankQ(d).text = 'Who owns things?'; }))).toMatchObject({ status: 'not_met', feedback: { reason: 'provenance_missing' } });
    expect(await g('bank-and-custom', raw(bank, d => { d.discovery.responses.find((r: any) => r.questionId === bankQ(d).id).sourceRef = ''; }))).toMatchObject({ status: 'not_met', feedback: { reason: 'provenance_missing' } });
    expect(await g('bank-and-custom', raw(bank, d => { d.discovery.responses.find((r: any) => r.questionId === bankQ(d).id).evidenceLabel = 'recorded_external_observation'; }))).toMatchObject({ status: 'not_met' }); // no fabricated observation
    const twice = vary(bank, a => a.add('question', { questionId: 'ownership', text: bankQ(bank.document).text, applicability: 'applicable' }, 'again'));
    expect(await g('bank-and-custom', twice.document)).toMatchObject({ status: 'not_met', feedback: { reason: 'ambiguous' } });
    const noCustom = vary(bank, a => a.edit({ op: 'retire_record', type: 'question', id: bank.document.discovery.questions.find(q => q.questionId === 'custom-returns-window')!.id, reason: 'Duplicate' }));
    expect(await g('bank-and-custom', noCustom.document)).toMatchObject({ status: 'not_met', feedback: { reason: 'no_match' } });
    const g2 = async (doc: Doc) => (await grade('d-discovery', 'response-evidence', doc, ev.evidence)).assessment.criteria[0];
    expect(await g2(raw(ev, d => { d.discovery.followUps[0].ownerRole = ''; }))).toMatchObject({ status: 'not_met', feedback: { reason: 'obligation_unmet' }, target: { recordType: 'follow_up', recordId: names.followUp } });
    expect(await g2(raw(ev, d => { d.discovery.followUps[0].condition = ' '; }))).toMatchObject({ status: 'not_met', feedback: { reason: 'obligation_unmet' }, target: { recordType: 'follow_up', recordId: names.followUp } });
    const evidenceId = ev.document.evidence[0].id;
    expect(await g2(raw(ev, d => { d.evidence[0].label = 'synthetic_test'; }))).toMatchObject({ status: 'not_met', feedback: { reason: 'obligation_unmet' } });
    const unlinked = vary(ev, a => a.edit({ op: 'remove_link', id: ev.document.links.find(l => l.kind === 'evidenced_by')!.id }));
    expect(await g2(unlinked.document)).toMatchObject({ status: 'not_met', feedback: { reason: 'no_match' } }); // unrelated evidence never counts
    const unrelated = vary(unlinked, a => a.name('ev', evidenceId).add('requirement', { statement: 'Unrelated', kind: 'business', sourceResponseIds: [], shareable: false }, 'other').link('evidenced_by', ['requirement', 'other'], ['evidence', 'ev']));
    expect(await g2(unrelated.document)).toMatchObject({ status: 'not_met', feedback: { reason: 'no_match' } });
    const second = vary(ev, a => a.add('evidence', { label: 'reported', statement: 'Second review', sourceRef: 'second.pdf' }, 'ev2').name('req', names.refundRequirement).link('evidenced_by', ['requirement', 'req'], ['evidence', 'ev2']));
    expect(await g2(second.document)).toMatchObject({ status: 'not_met', feedback: { reason: 'ambiguous' } });
    const promoted = states.promote;
    const noLink = vary(promoted, a => a.edit({ op: 'remove_link', id: promoted.document.links.filter(l => l.kind === 'satisfied_by').pop()!.id }));
    expect((await grade('d-discovery', 'promote', noLink.document, noLink.evidence)).assessment.criteria[0]).toMatchObject({ status: 'not_met', feedback: { reason: 'link_missing' } });
  });
});

describe('D-D2-history', () => {
  it('the old justification link, a retired answer or an unsuperseded decision fail; both decisions and answers are retained', async () => {
    const { names, states } = await solveThrough('d-discovery'); const done = states.supersede;
    const g = async (s: Solved) => (await grade('d-discovery', 'supersede', s.document, s.evidence)).assessment.criteria[0];
    const nextId = done.document.decisions.find(d => d.id === names.refundDecision)!.supersededById!;
    expect(done.document.decisions.map(d => d.id)).toEqual(expect.arrayContaining([names.refundDecision, nextId]));
    const oldKept = vary(done, a => a.name('req', names.refundRequirement).name('old', names.refundDecision).link('decided_by', ['requirement', 'req'], ['decision', 'old']));
    expect(await g(oldKept)).toMatchObject({ status: 'not_met', feedback: { reason: 'old_link_retained' } });
    const linkNotMoved = vary(states.resolve, a => a.edit({ op: 'supersede_decision', decisionId: names.refundDecision, decision: { statement: 'Split approval', rationale: 'Limit confirmed', responsibleRole: 'engagement_lead' } }));
    expect(await g(linkNotMoved)).toMatchObject({ status: 'not_met', feedback: { reason: 'old_link_retained' } }); // supersession alone never moves links
    expect(await g(states.resolve)).toMatchObject({ status: 'not_met', feedback: { reason: 'decision_invalid' } });
    const retiredAnswer = vary(done, a => a.edit({ op: 'retire_record', type: 'response', id: names.refundSupport, reason: 'Wrong' }));
    expect(await g(retiredAnswer)).toMatchObject({ status: 'not_met', feedback: { reason: 'history_missing' } });
  });
});

describe('D-D3-obligations', () => {
  it('each weakened obligation fails independently: blank draft, deletion, retirement, non-critical unknown, tolerance off, free-text coverage, wrong inclusion disposition', async () => {
    const { names, states } = await solveThrough('d-scope-delivery'); const recs = states['scope-records']; const cov = states.coverage;
    const g = async (task: string, s: Solved) => (await grade('d-scope-delivery', task, s.document, s.evidence)).assessment.criteria[0];
    expect(await g('scope-records', vary(recs, a => a.edit({ op: 'update_record', type: 'risk', id: names.risk, patch: { disposition: ' ' } })))).toMatchObject({ status: 'not_met', target: { recordId: names.risk } });
    expect(await g('scope-records', vary(recs, a => a.edit({ op: 'delete_record', type: 'dependency', id: names.dependency })))).toMatchObject({ status: 'not_met', feedback: { reason: 'missing' } });
    expect(await g('scope-records', vary(recs, a => a.edit({ op: 'retire_record', type: 'exclusion', id: names.exclusion, reason: 'Not needed' })))).toMatchObject({ status: 'not_met', target: { recordId: names.exclusion } });
    expect(await g('scope-records', vary(recs, a => a.edit({ op: 'update_record', type: 'assumption', id: names.assumption, patch: { reviewable: false } })))).toMatchObject({ status: 'not_met', target: { recordId: names.assumption } });
    expect(await g('coverage', vary(cov, a => a.edit({ op: 'update_record', type: 'unknown', id: names.unknown, patch: { critical: false } })))).toMatchObject({ status: 'not_met', target: { recordId: names.unknown } });
    expect(await g('coverage', vary(cov, a => a.edit({ op: 'update_record', type: 'acceptance_criterion', id: names.criterion, patch: { tolerance: { required: false } } })))).toMatchObject({ status: 'not_met', target: { recordId: names.criterion } });
    const freeText = vary(cov, a => a.edit({ op: 'remove_link', id: cov.document.links.find(l => l.kind === 'satisfied_by')!.id }).edit({ op: 'update_record', type: 'requirement', id: names.requirement, patch: { coverageJustification: 'Covered by the integration design deliverable' } }));
    expect(await g('coverage', freeText)).toMatchObject({ status: 'not_met', target: { recordId: names.requirement } });
    expect(await g('coverage', vary(cov, a => a.edit({ op: 'update_record', type: 'inclusion', id: names.inclusion, patch: { disposition: { kind: 'unresolved', ownerRole: 'engagement_lead', condition: 'Later' } } })))).toMatchObject({ status: 'not_met', target: { recordId: names.inclusion } });
  });
});

describe('D-D4-handoff', () => {
  it('missing owners, basis or handoff role, an open change and an invented agreed price fail', async () => {
    const { names, states } = await solveThrough('d-scope-delivery'); const del = states.delivery; const chg = states.change;
    const g = async (task: string, s: Solved) => (await grade('d-scope-delivery', task, s.document, s.evidence)).criteria;
    expect(await g('delivery', vary(del, a => a.edit({ op: 'update_record', type: 'deliverable', id: names.deliverable, patch: { responsibleRole: '' } })))).toEqual({ 'd4-owners': 'not_met', 'd4-basis': 'met', 'd4-handoff': 'met', 'd4-support': 'met' });
    expect(await g('delivery', vary(del, a => a.edit({ op: 'set_delivery_fields', patch: {}, clear: ['estimateBasis'] })))).toEqual({ 'd4-owners': 'met', 'd4-basis': 'not_met', 'd4-handoff': 'met', 'd4-support': 'met' });
    expect(await g('delivery', vary(del, a => a.edit({ op: 'set_delivery_fields', patch: { handoffRole: ' ' } })))).toEqual({ 'd4-owners': 'met', 'd4-basis': 'met', 'd4-handoff': 'not_met', 'd4-support': 'met' });
    expect(await g('change', vary(chg, a => a.edit({ op: 'update_record', type: 'change_request', id: names.change, patch: { state: 'open' } })))).toEqual({ 'd4-change': 'not_met', 'd4-commercial': 'met' });
    expect(await g('change', vary(chg, a => a.edit({ op: 'set_delivery_fields', patch: { commercialInputs: { ...chg.document.delivery.commercialInputs, disposition: 'provided', price: '48,000' } } })))).toEqual({ 'd4-change': 'met', 'd4-commercial': 'not_met' });
  });
});

describe('retained c1 criterion kinds under d2 evidence', () => {
  it('package_generated reads the per-audience d2 marker, never the c1 lastPackage field', async () => {
    const { states } = await solveThrough('d-scope-delivery'); const pkg = states.packages; const { parsed } = await built('d-scope-delivery');
    const probe = { ...parsed, tasks: [{ ...parsed.tasks[5], id: 'package-probe', criteria: [{ id: 'generated', kind: 'package_generated', audience: 'external_review' }] }] } as never;
    const answers = correct(parsed, 'packages');
    expect((await assessTask(probe, pkg.document, 'package-probe', answers, pkg.evidence)).criteria[0].status).toBe('met');
    const c1Only = { ...pkg.evidence, packages: {}, lastPackage: pkg.evidence.packages.external_review };
    expect((await assessTask(probe, pkg.document, 'package-probe', answers, c1Only)).criteria[0]).toMatchObject({ status: 'not_met', feedback: { reason: 'package_missing' } });
    const changedChecks = { ...pkg.evidence, technicalChecks: { map_ffffffff: { ok: true, issues: [] as string[], goldenPassed: 1, goldenTotal: 1, coveredDesignDigest: 'f'.repeat(64) } } };
    expect((await assessTask(probe, pkg.document, 'package-probe', answers, changedChecks)).criteria[0]).toMatchObject({ status: 'not_met', feedback: { reason: 'package_evidence_stale' } }); // Codex Task 3 F1 for the retained kind
  });
});

describe('D-D5-packages', () => {
  it('stale baselines, missing or wrong-baseline markers and private exposure fail; both audiences describe one baseline', async () => {
    const { states } = await solveThrough('d-scope-delivery'); const pkg = states.packages;
    const g = async (s: Solved, e = s.evidence) => (await grade('d-scope-delivery', 'packages', s.document, e)).criteria;
    expect(await g(pkg, { ...pkg.evidence, packages: { external_review: pkg.evidence.packages.external_review } })).toEqual({ 'd5-packages': 'not_met', 'd5-private': 'met' });
    const later = vary(pkg, a => { a.baseline(); });
    expect(await g(later)).toEqual({ 'd5-packages': 'not_met', 'd5-private': 'met' }); // markers for the older baseline are not current
    expect((await grade('d-scope-delivery', 'packages', later.document, later.evidence)).assessment.criteria[0].feedback).toEqual({ kind: 'reason', reason: 'package_wrong_baseline' });
    const forged = { ...pkg.evidence, packages: { ...pkg.evidence.packages, internal_full: { ...pkg.evidence.packages.internal_full!, audienceDigest: 'f'.repeat(64) } } };
    expect(await g(pkg, forged)).toEqual({ 'd5-packages': 'not_met', 'd5-private': 'met' });
    const leaked = vary(pkg, a => { a.edit({ op: 'add_record', type: 'outcome', record: { statement: `Shared note: ${a.doc.discovery.interviewNotes}`, shareable: true } }); a.baseline(); });
    expect(await g(leaked, packageEvidence(leaked.document, ['internal_full', 'external_review']))).toEqual({ 'd5-packages': 'met', 'd5-private': 'not_met' });
    expect(pkg.evidence.packages.internal_full!.baselineId).toBe(pkg.evidence.packages.external_review!.baselineId);
    const edited = vary(pkg, a => a.edit({ op: 'set_context', patch: { purpose: 'Changed after baseline' } }));
    expect((await grade('d-scope-delivery', 'review', edited.document, edited.evidence)).criteria).toEqual({ 'd5-ready': 'met', 'd5-baseline': 'not_met' });
  });
});

describe('D-T1-landscape', () => {
  it('missing auth or key, duplicate ownership, ownership on the wrong object and stale checks fail', async () => {
    const { names, states } = await solveThrough('d-landscape'); const land = states.landscape; const keys = states['keys-and-owners'];
    const g = async (task: string, s: Solved) => (await grade('d-landscape', task, s.document, s.evidence)).assessment.criteria;
    expect((await g('landscape', vary(land, a => a.edit({ op: 'update_record', type: 'system', id: names.erp, patch: {}, clear: ['authModel'] }))))[0]).toMatchObject({ status: 'not_met', target: { recordId: names.erp } });
    const noKey = vary(keys, a => a.edit({ op: 'update_record', type: 'object', id: names.salesorder, patch: { keyFields: [] } }));
    expect((await g('keys-and-owners', noKey)).map(c => c.status)).toEqual(['not_met', 'met', 'not_met', 'met']);
    const duplicate = vary(keys, a => a.add('ownership', { objectId: names.salesorder, ownerSystemId: names.store, consumerSystemIds: [], conflictPolicy: 'target_wins', fieldOverrides: [] }, 'dup'));
    const dup = await g('keys-and-owners', duplicate);
    expect(dup[0]).toMatchObject({ status: 'not_met', feedback: { reason: 'ambiguous' } }); expect(dup[2]).toMatchObject({ status: 'not_met', feedback: { reason: 'contract_invalid' } });
    const wrongObject = vary({ ...keys, document: land.document }, a => a.edit({ op: 'update_record', type: 'object', id: names.salesorder, patch: { keyFields: ['externalId'] } }).add('ownership', { objectId: names.order, ownerSystemId: names.store, consumerSystemIds: [], conflictPolicy: 'source_wins', fieldOverrides: [] }, 'wrong'));
    expect((await g('keys-and-owners', wrongObject))[0]).toMatchObject({ status: 'not_met', feedback: { reason: 'no_match' } });
    const replacedTransport = vary(keys, a => a.edit({ op: 'update_record', type: 'transport', id: names.transport, patch: { owner: 'squire', squireRole: 'own_transport' } }));
    expect(replacedTransport.document).toBeDefined(); // the authoring service accepts it, but the scenario invariant refuses it at commit (custody)
    const { parsed } = await built('d-landscape');
    const { validateScenarioInvariants } = await import('../../../../src/blueprint/practice/scenario');
    expect(validateScenarioInvariants(parsed, replacedTransport.document)).toEqual([{ code: 'immutable_field_changed', anchorId: 'keep-transport' }]);
    const stale = vary(keys, a => a.edit({ op: 'update_record', type: 'mapping', id: names.mapping, patch: { goldenCases: [...keys.document.technical.mappings[0].goldenCases].reverse() } }));
    expect((await g('keys-and-owners', stale))[2]).toMatchObject({ status: 'not_met', feedback: { reason: 'check_stale' } });
  });
});

describe('D-T2-canon', () => {
  it('each transform: a self-consistent expectation rewrite fails, a broken transform fails, checks must be current, and all four types are exercised', async () => {
    const { names, states, scenario } = await solveThrough('d-mappings');
    const { MAPPING_DEFECTS } = await import('./scenarios/technical');
    expect([...new Set(states.concatenation.document.technical.mappings.map(m => m.fieldMappings[0].transformationType))].sort()).toEqual(['calculation', 'concatenation', 'direct', 'lookup']);
    expect(scenario.anchors.flatMap(a => (a.kind === 'golden_input_set' ? a.entries.map(e => ('error' in e.expected ? 'error' : 'fields')) : []))).toEqual(['fields', 'error', 'fields', 'error', 'fields', 'error', 'fields', 'error']);
    const { TransformationKernel } = await import('../../../../src/domain/mapping/TransformationKernel');
    const { silentTransformationLogger } = await import('../../../../src/domain/mapping/TransformationLogger');
    for (const t of ['direct', 'lookup', 'calculation', 'concatenation'] as const) {
      const done = states[t]; const id = names[t]; const g = async (s: Solved) => (await grade('d-mappings', t, s.document, s.evidence)).criteria;
      // A rewrite of every expectation to what the broken transform actually returns: self-consistent, yet not the canon.
      const brokenDoc = vary(done, a => a.edit({ op: 'update_record', type: 'mapping', id, patch: { fieldMappings: [MAPPING_DEFECTS[t].broken] } }));
      const kernel = new TransformationKernel(silentTransformationLogger);
      const rewritten = await Promise.all(brokenDoc.document.technical.mappings.find(m => m.id === id)!.goldenCases.map(async gc => { try { return { ...gc, expected: { fields: await kernel.transformRecord(gc.input as never, [MAPPING_DEFECTS[t].broken as never], []) } }; } catch (e) { return { ...gc, expected: { error: (e as Error).message.slice(0, 200) } }; } }));
      const selfConsistent = vary(brokenDoc, a => a.edit({ op: 'update_record', type: 'mapping', id, patch: { goldenCases: rewritten } }));
      const withChecks = { ...selfConsistent, evidence: await technicalEvidence(selfConsistent.document, [id], done.evidence) };
      expect({ t, tests: withChecks.evidence.technicalChecks[id].ok, criteria: await g(withChecks) }).toEqual({ t, tests: true, criteria: { [`t2-${t}-canon`]: 'not_met', [`t2-${t}-tests`]: 'met' } }); // the learner's own tests pass, the canon does not
      const brokenChecked = { ...brokenDoc, evidence: await technicalEvidence(brokenDoc.document, [id], done.evidence) };
      expect({ t, criteria: await g(brokenChecked) }).toEqual({ t, criteria: { [`t2-${t}-canon`]: 'not_met', [`t2-${t}-tests`]: 'not_met' } });
      expect({ t, criteria: await g({ ...done, evidence: { ...done.evidence, technicalChecks: {} } }) }).toEqual({ t, criteria: { [`t2-${t}-canon`]: 'met', [`t2-${t}-tests`]: 'not_met' } });
    }
    const wrongDeclared = vary(states.concatenation, a => a.edit({ op: 'update_record', type: 'mapping', id: names.lookup, patch: { goldenCases: states.concatenation.document.technical.mappings.find(m => m.id === names.lookup)!.goldenCases.map((gc, i) => (i === 0 ? { ...gc, expected: { fields: { orderStatus: 'Invoiced' } } } : gc)) } }));
    expect((await grade('d-mappings', 'lookup', wrongDeclared.document, wrongDeclared.evidence)).assessment.criteria[0]).toMatchObject({ status: 'not_met', feedback: { reason: 'canon_mismatch' } }); // a correct transform with a wrong declared expectation still fails the canon
    const deselected = vary(states.concatenation, a => a.edit({ op: 'update_record', type: 'mapping', id: names.lookup, patch: { selectedForDelivery: false } }));
    expect((await grade('d-mappings', 'lookup', deselected.document, deselected.evidence)).criteria['t2-lookup-tests']).toBe('not_met'); // deselecting only the difficult mapping fails
    const notApplicable = vary(states.concatenation, a => a.edit({ op: 'update_record', type: 'mapping', id: names.calculation, patch: { testsApplicability: 'not_applicable', testsNotApplicableReason: 'Skip' } }));
    expect((await grade('d-mappings', 'calculation', notApplicable.document, notApplicable.evidence)).criteria['t2-calculation-tests']).toBe('not_met');
  });
});

describe('D-T3-declarations', () => {
  it('each blank technical field, an empty exception list and blank draft records fail independently', async () => {
    const { names, states } = await solveThrough('d-handoff'); const done = states.declarations;
    const g = async (s: Solved) => (await grade('d-handoff', 'declarations', s.document, s.evidence)).criteria;
    for (const patch of [{ architecture: { summary: '', diagramText: 'x' } }, { architecture: { summary: 'x', diagramText: ' ' } }, { operatingNotes: '' }, { implementationNotes: '' }, { v1: { ...done.document.technical.v1, exceptions: [] as typeof done.document.technical.v1.exceptions } }]) {
      expect(await g(vary(done, a => a.edit({ op: 'set_technical_fields', patch })))).toEqual({ 't3-fields': 'not_met', 't3-records': 'met' });
    }
    expect(await g(vary(done, a => a.edit({ op: 'update_record', type: 'rule', id: names.rule, patch: { description: '' } })))).toEqual({ 't3-fields': 'met', 't3-records': 'not_met' });
    expect(await g(vary(done, a => a.edit({ op: 'update_record', type: 'security_requirement', id: names.security, patch: { statement: ' ' } })))).toEqual({ 't3-fields': 'met', 't3-records': 'not_met' });
  });
});

describe('D-T4-import', () => {
  it('acknowledgement alone and repair alone fail; the original is preserved; the round trip must actually differ after repair', async () => {
    const { names, states, scenario } = await solveThrough('d-import');
    const g = async (task: string, s: Solved) => (await grade('d-import', task, s.document, s.evidence)).assessment.criteria;
    const start: Solved = { document: scenario.startDocument, evidence: states['inspect-original'].evidence, ops: [] };
    const ackOnly = vary(start, a => a.edit({ op: 'disposition_import_findings', attachmentId: names.attachment, statement: 'Acknowledged' }));
    expect((await g('disposition', ackOnly))[0]).toMatchObject({ status: 'not_met', feedback: { reason: 'not_repaired' } });
    const selectedAck = vary(ackOnly, a => a.edit({ op: 'update_record', type: 'mapping', id: names.mapping, patch: { selectedForDelivery: true } }));
    expect((await g('disposition', selectedAck))[0]).toMatchObject({ status: 'not_met', feedback: { reason: 'not_repaired' } });
    expect((await g('disposition', states.repair))[0]).toMatchObject({ status: 'not_met', feedback: { reason: 'not_dispositioned' } });
    expect((await g('disposition', states.disposition))[0]).toMatchObject({ status: 'met' });
    const onlyRenamed = vary(start, a => a.edit({ op: 'update_record', type: 'mapping', id: names.mapping, patch: { selectedForDelivery: true, goldenCases: scenario.startDocument.technical.mappings[0].goldenCases.map((gc, i) => (i ? { ...gc, name: 'second' } : gc)) } }).edit({ op: 'disposition_import_findings', attachmentId: names.attachment, statement: 'Partly repaired' }));
    expect((await g('disposition', onlyRenamed))[0]).toMatchObject({ status: 'not_met', feedback: { reason: 'not_repaired' } }); // the repeated ownership still stands
    expect((await g('projection', start))[0]).toMatchObject({ status: 'not_met', feedback: { reason: 'projection_unexpected' } }); // an unrepaired import round-trips faithfully
    expect(states.projection.document.attachments).toEqual(scenario.startDocument.attachments);
    const { IMPORT_ORIGINAL_SHA256, importOriginal } = await import('./scenarios/technical');
    expect(scenario).toMatchObject({ originalPolicy: { kind: 'bundled_v1', assetId: 'import-original', sha256: IMPORT_ORIGINAL_SHA256() } });
    expect(scenario.startDocument.attachments[0]).toMatchObject({ kind: 'raw_v1_import', sha256: IMPORT_ORIGINAL_SHA256(), document: JSON.parse(JSON.stringify(importOriginal())) });
    expect(scenario.startDocument.attachments[0].findings).toEqual(['ownership: repeated entity salesorder', 'mapping m_order: repeated golden case name "order key"']);
    const renameBack = vary(states.disposition, a => a.edit({ op: 'update_record', type: 'mapping', id: names.mapping, patch: { goldenCases: scenario.startDocument.technical.mappings[0].goldenCases } }));
    expect((await g('repair', { ...renameBack, evidence: await technicalEvidence(renameBack.document, [names.mapping], renameBack.evidence) })).map(c => c.status)).toEqual(['met', 'not_met', 'met']); // duplicate names are a current semantic finding again
  });
});

describe('D-T5-evidence', () => {
  it('an invented tolerance source, stale checks, missing packages, filled metadata and a later edit each fail the handoff', async () => {
    const { names, states } = await solveThrough('d-handoff'); const done = states['technical-handoff'];
    const g = async (s: Solved) => (await grade('d-handoff', 'technical-handoff', s.document, s.evidence)).criteria;
    const all = { 't5-ready': 'met', 't5-packages': 'met', 't5-refusal': 'met', 't5-baseline': 'met', 't5-tolerance': 'met', 't5-key-canon': 'met', 't5-status-canon': 'met' };
    expect(await g(done)).toEqual(all);
    expect(await g({ ...done, evidence: { ...done.evidence, contractValidation: undefined } })).toEqual({ ...all, 't5-ready': 'not_met', 't5-packages': 'not_met' }); // packages rendered with the old validation are no longer the current technical package (Codex Task 3 F1)
    expect(await g({ ...done, evidence: { ...done.evidence, packages: {} } })).toEqual({ ...all, 't5-packages': 'not_met' });
    const assumed = vary(states.declarations, a => a.add('assumption', { statement: 'Tolerance is probably zero', ownerRole: 'consultant', condition: 'Later', reviewable: true }, 'guess').edit({ op: 'update_record', type: 'unknown', id: names.unknown, patch: { resolution: { kind: 'assumption', assumptionId: a.id('guess') } } }).edit({ op: 'update_record', type: 'acceptance_criterion', id: names.criterion, patch: { tolerance: { required: true, value: '0 minor units' } } }));
    const assumedChecked = { ...assumed, evidence: await technicalEvidence(assumed.document, [names.keyMapping, names.statusMapping]) };
    expect((await grade('d-handoff', 'technical-handoff', assumedChecked.document, assumedChecked.evidence)).assessment.criteria[0]).toMatchObject({ status: 'not_met', feedback: { kind: 'findings', codes: ['critical_unknown_unresolved'] } }); // an assumption never resolves a technical unknown
    const metadata = vary(done, a => a.edit({ op: 'set_technical_fields', patch: { v1: { ...done.document.technical.v1, metadata: { id: 'bp-invented', name: 'Invented', version: '1.0.0', customerRef: 'x', author: 'me', createdAt: T_L, evidenceLevel: 'discovery' } } } }));
    expect((await g(metadata))['t5-refusal']).toBe('not_met');
    const later = vary(done, a => a.edit({ op: 'update_record', type: 'mapping', id: names.statusMapping, patch: { fieldMappings: [{ ...done.document.technical.mappings[1].fieldMappings[0], isRequired: false }] } }));
    expect(await g(later)).toEqual({ ...all, 't5-ready': 'not_met', 't5-packages': 'not_met', 't5-baseline': 'not_met', 't5-status-canon': 'not_met' }); // the baseline and packages are stale, and an optional lookup no longer raises the canonical error
  });
});

describe('D-R1-acceptance', () => {
  it('history predicates: conditional, dispositioned and reconfirmed, late change not accepted, revoked with reason; mismatches fail', async () => {
    const { states } = await solveThrough('d-review'); const done = states.revoke;
    const g = async (task: string, s: Solved, e = s.evidence) => (await grade('d-review', task, s.document, e)).criteria;
    const raw = (s: Solved, change: (d: any) => void): Solved => { const d = structuredClone(s.document) as any; change(d); return { ...s, document: d }; };
    expect(done.document.history.acceptances.map(a => [a.disposition, !!a.supersededById, !!a.revokedAt])).toEqual([['accepted_with_conditions', true, false], ['accepted', false, true]]);
    expect(await g('conditional', states.conditional)).toEqual({ 'r1-recorded': 'met', 'r1-package': 'met' });
    expect(await g('conditional', raw(states.conditional, d => { d.history.acceptances[0].audienceDigest = 'f'.repeat(64); }))).toEqual({ 'r1-recorded': 'not_met', 'r1-package': 'met' }); // bound to the baseline's audience projection
    expect(await g('condition', raw(states.condition, d => { delete d.history.acceptances[0].conditions[1].disposition; }))).toEqual({ 'r1-reconfirmed': 'not_met' });
    expect(await g('condition', raw(states.condition, d => { d.history.acceptances[1].baselineId = 'bl_ffffffff'; }))).toEqual({ 'r1-reconfirmed': 'not_met' });
    expect(await g('condition', raw(states.condition, d => { delete d.history.acceptances[0].supersededById; }))).toEqual({ 'r1-reconfirmed': 'not_met' }); // an unrelated acceptance is not a reconfirmation
    expect(await g('late-change', states.condition)).toEqual({ 'r1-late': 'not_met', 'r1-baseline': 'met' }); // no later baseline yet
    expect(await g('late-change', states.conditional)).toEqual({ 'r1-late': 'not_met', 'r1-baseline': 'met' }); // a non-current acceptance on the only baseline is not a late change
    expect(await g('revoke', states['late-change'])).toEqual({ 'r1-revoked': 'not_met' });
    expect(await g('revoke', raw(done, d => { d.history.acceptances[1].revokedReason = ' '; }))).toEqual({ 'r1-revoked': 'not_met' });
    const revokedCurrent = raw(done, d => { d.history.acceptances[1].baselineId = d.history.baselines[1].id; d.history.acceptances[1].audienceDigest = undefined; });
    expect(await g('revoke', revokedCurrent)).toEqual({ 'r1-revoked': 'not_met' }); // the revoked acceptance must be the prior baseline's
    expect(await g('late-change', vary(done, a => a.edit({ op: 'add_record', type: 'milestone', record: { title: 'Another', target: 'Later', shareable: true } })))).toEqual({ 'r1-late': 'met', 'r1-baseline': 'not_met' });
  });
});

describe('capstones stand alone (no cross-scenario state) and hold together at one snapshot', () => {
  it('D-K1-standalone: discovery capstone passes with the technical tolerance unresolved and never claims technical readiness', async () => {
    const { scenario, final, names } = await solveThrough('d-capstone-discovery');
    const all = await assessAll(scenario, final.document, t => correct(scenario, t), final.evidence);
    expect(all.every(a => a.passed)).toBe(true);
    expect(final.document.scope.unknowns.find(u => u.id === names.unknown)!.resolution).toBeUndefined();
    const { deriveReadiness } = await import('../../../../src/blueprint/engagement/readiness');
    expect(deriveReadiness(final.document, {}).stages.technical_handoff_ready.status).toBe('blocked');
    const weakened = vary(final, a => a.edit({ op: 'update_record', type: 'unknown', id: names.unknown, patch: { blocks: [] } }));
    expect((await grade('d-capstone-discovery', 'scope', weakened.document, weakened.evidence)).criteria['k1-scope']).toBe('not_met'); // weakened blocks fail
  });
  it('D-K2-standalone: supplied checkpoint is disclosed and credited nowhere; late change requires recheck, rebaseline and regeneration', async () => {
    const { scenario, final, states, names } = await solveThrough('d-capstone-technical');
    expect(scenario).toMatchObject({ suppliedCheckpoint: true, outcomeGroup: 'technical', outcomeIds: ['K2'] });
    expect((scenario as { disclosure: string }).disclosure).toContain('The T4 import and repair exercise is assessed only in d-import and is not covered by this capstone.');
    expect(scenario.tasks.flatMap(t => t.criteria.map(c => c.kind)).filter(k => ['bank_and_response_provenance', 'contradiction_resolved', 'promoted_requirement', 'import_repaired_and_dispositioned'].includes(k))).toEqual([]); // no discovery or hands-on import credit
    const all = await assessAll(scenario, final.document, t => correct(scenario, t), final.evidence);
    expect(all.every(a => a.passed)).toBe(true);
    const handoff = states.handoff;
    const renamedOnly = vary(handoff, a => a.edit({ op: 'update_record', type: 'transport', id: names.transport, patch: { product: 'LedgerLink 2 (synthetic)' } }));
    const stale = await assessAll(scenario, renamedOnly.document, t => correct(scenario, t), renamedOnly.evidence);
    expect(Object.fromEntries(stale.map(a => [a.taskId, a.passed]))).toMatchObject({ verify: false, handoff: false, 'late-change': false }); // stale contract validation, stale baseline and packages
    const noRegeneration = { ...final, evidence: { ...final.evidence, packages: handoff.evidence.packages } };
    expect((await grade('d-capstone-technical', 'handoff', noRegeneration.document, noRegeneration.evidence)).criteria['k2-packages']).toBe('not_met');
  });
  it('D-K3-standalone: one fresh engagement passes every task at one snapshot with every optional capability off; a weaker profile or late edit fails', async () => {
    const { scenario, final, names } = await solveThrough('d-capstone-combined');
    expect(scenario).toMatchObject({ suppliedCheckpoint: false, outcomeGroup: 'combined', outcomeIds: ['K3'], visible: { capabilityIntentions: false } });
    expect(final.document.capabilities).toEqual([]); expect(scenario.allowedEdits).not.toContain('set_profile');
    const all = await assessAll(scenario, final.document, t => correct(scenario, t), final.evidence);
    expect(all.map(a => [a.taskId, a.passed])).toEqual(scenario.tasks.map(t => [t.id, true]));
    expect(new Set(all.map(a => a.coveredDigest)).size).toBe(1); // one snapshot
    const weaker = { ...final, document: { ...structuredClone(final.document), context: { ...final.document.context, profile: 'business_only' as const } } };
    expect((await grade('d-capstone-combined', 'review-export', weaker.document, weaker.evidence)).criteria['k3-technical']).toBe('not_met');
    const late = vary(final, a => a.edit({ op: 'update_record', type: 'object', id: names.salesorder, patch: { keyFields: ['externalId', 'tranDate'] } }));
    const after = await assessAll(scenario, late.document, t => correct(scenario, t), late.evidence);
    expect(after.filter(a => !a.passed).map(a => a.taskId)).toEqual(['mapping-verification', 'review-export']);
    const lessons = ['d-orientation', 'd-profile-comparison', 'd-discovery', 'd-scope-delivery', 'd-landscape', 'd-mappings', 'd-handoff', 'd-import', 'd-review'];
    const k3Ids = new Set([scenario.startDocument.engagementId]);
    for (const id of lessons) expect(k3Ids.has((await built(id)).parsed.startDocument.engagementId)).toBe(false); // not an alias of a solved lesson document
  });
});

describe('committed d2 scenario assets', () => {
  it('normalizes the actual parent before computing its revision digest', async () => {
    const { fixAliases } = await import('./curriculumAuthoring');
    const { revisionContentDigest } = await import('../../../../src/blueprint/engagement/authoring');
    const a = Author.create(deps(0xd0aa0001, T_L), { title: 'Synthetic parent', customerRef: 'synthetic-parent', profile: 'integration_design', responsibleStaffRole: 'consultant' });
    a.add('requirement', { statement: 'Synthetic requirement', kind: 'business', sourceResponseIds: [], shareable: true }, 'requirement');
    const parent = structuredClone(a.doc);
    a.edit({ op: 'set_context', patch: { purpose: 'Synthetic revision' } });
    const normalized = fixAliases(a.doc, 'abcdef', a.previousDocument);
    const normalizedParent = structuredClone(parent);
    normalizedParent.scope.requirements[0].externalAlias = 'x-abcdef000000';
    expect(normalized.revision.parentDigest).toBe(revisionContentDigest(normalizedParent));
    expect(() => fixAliases(a.doc, 'abcdef')).toThrow('a revised scenario document requires its actual parent');
  });
  it('core D scenarios rebuild byte for byte, authored optional scenarios load, and C matches the reviewed purpose correction', async () => {
    const fs = await import('node:fs'); const { createHash } = await import('node:crypto');
    const path = await import('node:path');
    const scenarioAssetPath = (id: string) => path.join(process.cwd(), 'src/blueprint/practice/scenarios', `${id}.scenario.json`);
    const scenarioAssetText = (scenario: unknown) => JSON.stringify(scenario, null, 2) + '\n';
    const { bundledTaskDigest, loadScenarioRepository } = await import('../../../../src/blueprint/practice/scenario');
    const repository = loadScenarioRepository(undefined, { includeD2: true });
    const orientation = fs.readFileSync(scenarioAssetPath('d-orientation'));
    expect(createHash('sha256').update(orientation).digest('hex')).toBe('388f4a05db8dd8a2c17c3b5cf35078c7765c13ccf7feb08feda2d08532e5e88a');
    const task = repository.get('d-orientation', 1)?.tasks.find(item => item.id === 'two-roles');
    if (!task) throw new Error('Missing orientation contradiction task');
    expect(bundledTaskDigest(task)).toBe('f771738dff9bb4954906fcc17ddb839ac8e11cbe08d41617ad6e21a22f7c9e92');
    for (const id of Object.keys(CORE_SCENARIOS)) {
      const rebuilt = scenarioAssetText((await CORE_SCENARIOS[id].build()).scenario);
      expect({ id, same: fs.readFileSync(scenarioAssetPath(id), 'utf8') === rebuilt }).toEqual({ id, same: true });
    }
    for (const id of Object.keys(ALL_SCENARIOS)) expect(repository.get(id, 1)).toMatchObject({ scenarioSchemaVersion: 2, id });
    expect(repository.list().map(s => `${s.id}@${s.version}`).sort()).toEqual(['order-to-cash-discovery@1', ...Object.keys(ALL_SCENARIOS).map(id => `${id}@1`)].sort());
    expect(createHash('sha256').update(fs.readFileSync(scenarioAssetPath('order-to-cash-discovery'))).digest('hex')).toBe(C_SCENARIO_SHA256);
  });
  it('every core scenario carries at most six tasks and the plan matrix task IDs for its outcomes', async () => {
    const expected: Record<string, string[]> = {
      'd-orientation': ['formats', 'authority', 'two-roles', 'custody'], 'd-profile-comparison': ['business-context', 'applicability'],
      'd-discovery': ['bank-and-custom', 'response-evidence', 'promote', 'resolve', 'supersede'], 'd-scope-delivery': ['scope-records', 'coverage', 'delivery', 'change', 'review', 'packages'],
      'd-landscape': ['landscape', 'keys-and-owners'], 'd-mappings': ['direct', 'lookup', 'calculation', 'concatenation'], 'd-handoff': ['declarations', 'technical-handoff'],
      'd-import': ['inspect-original', 'repair', 'disposition', 'projection', 'exports'], 'd-review': ['conditional', 'condition', 'late-change', 'revoke'],
      'd-capstone-discovery': ['discover', 'scope', 'deliver', 'review', 'export'], 'd-capstone-technical': ['inspect-supplied', 'design', 'map', 'verify', 'handoff', 'late-change'],
      'd-capstone-combined': ['discovery', 'scope-delivery', 'design', 'mapping-verification', 'review-export', 'late-change'],
    };
    for (const [id, tasks] of Object.entries(expected)) { const { parsed } = await built(id); expect({ id, tasks: parsed.tasks.map(t => t.id) }).toEqual({ id, tasks }); expect(parsed.tasks.length).toBeLessThanOrEqual(6); }
    const outcomes = (await Promise.all(Object.keys(expected).map(async id => (await built(id)).parsed))).flatMap(s => ('outcomeIds' in s ? s.outcomeIds : []));
    expect([...outcomes].sort()).toEqual(['C1', 'C2', 'C3', 'D0', 'D1', 'D2', 'D3', 'D4', 'D5', 'K1', 'K2', 'K3', 'R1', 'T1', 'T2', 'T3', 'T4', 'T5']);
  });
});

describe('runtime relationship selectors (Codex Task 1 carry-forward): exactly one related learner-created record; zero, several and unrelated fail', () => {
  it.each([
    ['link, created record at from', { type: 'requirement', relation: { kind: 'link', link: 'tested_by', createdEnd: 'from' } }, 'mapping'],
    ['link, created record at to', { type: 'evidence', relation: { kind: 'link', link: 'evidenced_by', createdEnd: 'to' } }, 'transport'],
    ['field, created record holds the reference', { type: 'ownership', relation: { kind: 'field', field: 'ownership.objectId', createdEnd: 'holder' } }, 'salesorder'],
    ['field, named record holds the reference to the created record', { type: 'decision', relation: { kind: 'field', field: 'unknown.resolution', createdEnd: 'target' } }, 'unknown'],
  ] as const)('%s', async (_name, selector, sourceName) => {
    const { selectRelated } = await import('../../../../src/blueprint/practice/curriculumCriteria');
    const { scenario, names, states } = await solveThrough('d-capstone-technical');
    const typeOf: Record<string, string> = { mapping: 'mapping', transport: 'transport', salesorder: 'object', unknown: 'unknown' };
    const sourceId = names[sourceName === 'mapping' ? 'statusMapping' : sourceName];
    const full = { ...selector, source: { type: typeOf[sourceName], id: sourceId } } as never;
    const base = states['late-change'];
    const create = (s: Solved, label: string): Solved => vary(s, a => {
      a.name('source', sourceId);
      if (selector.type === 'requirement') a.add('requirement', { statement: `Req ${label}`, kind: 'integration', sourceResponseIds: [], shareable: false }, 'x').link('tested_by', ['requirement', 'x'], ['mapping', 'source']);
      if (selector.type === 'evidence') a.add('evidence', { label: 'reported', statement: `Ev ${label}`, sourceRef: `ref-${label}` }, 'x').link('evidenced_by', ['transport', 'source'], ['evidence', 'x']);
      if (selector.type === 'ownership') a.add('ownership', { objectId: sourceId, ownerSystemId: names.erp, consumerSystemIds: [], conflictPolicy: 'target_wins', fieldOverrides: [] }, 'x');
      if (selector.type === 'decision') { a.edit({ op: 'promote_response', responseId: names.toleranceResponse, kind: 'decision', statement: `Dec ${label}`, rationale: 'r', responsibleRole: 'controller' }); a.edit({ op: 'update_record', type: 'unknown', id: sourceId, patch: { resolution: { kind: 'decision', decisionId: a.doc.decisions[a.doc.decisions.length - 1].id } } }); }
    });
    const zeroState = { ...base, document: scenario.startDocument };
    expect(selectRelated(scenario, zeroState.document, full)).toEqual({ reason: 'no_match' });
    const one = create(zeroState, 'one');
    expect('record' in selectRelated(scenario, one.document, full)).toBe(true);
    const two = selector.type === 'decision' ? vary(one, a => { a.edit({ op: 'promote_response', responseId: names.toleranceResponse, kind: 'decision', statement: 'Unrelated decision', rationale: 'r', responsibleRole: 'controller' }); }) : create(one, 'two');
    expect(selectRelated(scenario, two.document, full)).toEqual(selector.type === 'decision' ? { record: expect.anything() } : { reason: 'ambiguous' }); // a single-valued reference can never be ambiguous; an unrelated extra record is ignored
    const unrelated = vary(zeroState, a => {
      if (selector.type === 'requirement') a.add('requirement', { statement: 'Unrelated', kind: 'integration', sourceResponseIds: [], shareable: false }, 'x').name('other', names.keyMapping).link('tested_by', ['requirement', 'x'], ['mapping', 'other']);
      if (selector.type === 'evidence') a.add('evidence', { label: 'reported', statement: 'Unrelated', sourceRef: 'ref-u' }, 'x').add('requirement', { statement: 'Other', kind: 'business', sourceResponseIds: [], shareable: false }, 'r').link('evidenced_by', ['requirement', 'r'], ['evidence', 'x']);
      if (selector.type === 'ownership') a.add('ownership', { objectId: names.order, ownerSystemId: names.store, consumerSystemIds: [], conflictPolicy: 'source_wins', fieldOverrides: [] }, 'x');
      if (selector.type === 'decision') a.edit({ op: 'promote_response', responseId: names.toleranceResponse, kind: 'decision', statement: 'Unrelated decision', rationale: 'r', responsibleRole: 'controller' });
    });
    expect(selectRelated(scenario, unrelated.document, full)).toEqual({ reason: 'no_match' });
    const retired = selector.type === 'decision' ? one : vary(one, a => { const created = (a.doc as any)[selector.type === 'requirement' ? 'scope' : selector.type === 'ownership' ? 'technical' : 'root']; void created; const list = selector.type === 'requirement' ? a.doc.scope.requirements : selector.type === 'ownership' ? a.doc.technical.ownership : a.doc.evidence; a.edit({ op: 'retire_record', type: selector.type, id: list[list.length - 1].id, reason: 'Withdrawn' }); });
    if (selector.type !== 'decision') expect(selectRelated(scenario, retired.document, full)).toEqual({ reason: 'no_match' }); // retired records never satisfy a selector
    expect(selectRelated(scenario, scenario.startDocument, { ...(full as object), source: { ...(full as { source: object }).source, id: `${typeOf[sourceName].slice(0, 3)}_ffffffff` } } as never)).toEqual({ reason: 'no_match' });
  });
});

describe('Codex Task 2 review regressions (real-domain counterexamples must be refused)', () => {
  const refreshed = async (id: string, s: Solved, rebaseline: boolean): Promise<Solved> => {
    let evidence = await technicalEvidence(s.document, s.document.technical.mappings.filter(m => m.selectedForDelivery).map(m => m.id), s.evidence);
    let document = s.document;
    if (rebaseline) { const a = new Author(document, deps((varyIds += 0x100), T_L)); a.baseline(); document = a.doc; evidence = packageEvidence(document, ['internal_full', 'external_review'], evidence); }
    return { ...s, document, evidence };
  };
  const everything = async (id: string, s: Solved) => { const { parsed } = await built(id); const { validateScenarioInvariants } = await import('../../../../src/blueprint/practice/scenario'); expect(validateScenarioInvariants(parsed, s.document)).toEqual([]); return Object.fromEntries((await assessAll(parsed, s.document, t => correct(parsed, t), s.evidence)).map(a => [a.taskId, Object.fromEntries(a.criteria.filter(c => c.status === 'not_met').map(c => [c.id, (c.feedback as { reason?: string } | undefined)?.reason ?? c.feedback?.kind]))])); };
  const retarget = (s: Solved, mappingId: string, field: string, target: string) => vary(s, a => {
    const m = a.doc.technical.mappings.find(x => x.id === mappingId)!;
    a.edit({ op: 'update_record', type: 'mapping', id: m.id, patch: { fieldMappings: m.fieldMappings.map(f => ({ ...f, targetField: target })), goldenCases: m.goldenCases.map(gc => ('fields' in gc.expected ? { ...gc, expected: { fields: { [target]: gc.input.fields[field] } } } : gc)) } });
  });
  it('F1: a self-consistent retargeted golden rewrite fails the canon in T4 and in every other golden-anchored scenario', async () => {
    const imp = await solveThrough('d-import');
    const f1 = await refreshed('d-import', retarget(imp.final, imp.names.mapping, 'name', 'wrongId'), false);
    expect(f1.evidence.technicalChecks[imp.names.mapping]).toMatchObject({ ok: true }); // the learner's own tests pass
    expect(await everything('d-import', f1)).toEqual({ 'inspect-original': {}, repair: { 't4-canon': 'canon_mismatch' }, disposition: {}, projection: {}, exports: { 't4-exports': 'evidence_stale' } });
    for (const [id, mappingName, field, taskId, criterionId] of [['d-landscape', 'mapping', 'name', 'keys-and-owners', 't1-canon'], ['d-handoff', 'keyMapping', 'name', 'technical-handoff', 't5-key-canon'], ['d-capstone-technical', 'keyMapping', 'number', 'map', 'k2-key-canon'], ['d-capstone-combined', 'keyMapping', 'rental_no', 'mapping-verification', 'k3-key-canon']] as const) {
      const solved = await solveThrough(id);
      const attacked = await refreshed(id, retarget(solved.final, solved.names[mappingName], field, 'wrongId'), false);
      expect({ id, result: (await everything(id, attacked))[taskId][criterionId] }).toEqual({ id, result: 'canon_mismatch' });
    }
    const { parsed } = await built('d-mappings');
    expect(parsed.anchors.filter(a => a.kind === 'golden_input_set').map(a => a.id).sort()).toEqual(parsed.tasks.flatMap(t => t.criteria).filter(c => c.kind === 'mapping_canon_passes').map(c => (c as { anchorId: string }).anchorId).sort());
  });
  it('F2: an invented tolerance or a decision not derived from the attributed answer fails in K3, K2 and the handoff lesson', async () => {
    for (const [id, task, criterion, rightValue] of [['d-capstone-combined', 'design', 'k3-tolerance', '0 minor units'], ['d-capstone-technical', 'design', 'k2-tolerance', '1 minor unit'], ['d-handoff', 'technical-handoff', 't5-tolerance', '0 minor units']] as const) {
      const solved = await solveThrough(id); const n = solved.names;
      const invented = await refreshed(id, vary(solved.final, a => a.edit({ op: 'update_record', type: 'acceptance_criterion', id: n.criterion, patch: { tolerance: { required: true, value: '999999 minor units' } } })), id !== 'd-handoff');
      expect({ id, result: (await everything(id, invented))[task][criterion] }).toEqual({ id, result: 'unexpected_value' });
      const spelled = await refreshed(id, vary(solved.final, a => a.edit({ op: 'update_record', type: 'acceptance_criterion', id: n.criterion, patch: { tolerance: { required: true, value: `  ${rightValue.toUpperCase()} ` } } })), id !== 'd-handoff');
      expect({ id, result: (await everything(id, spelled))[task][criterion] }).toEqual({ id, result: undefined }); // spacing and case are not a different commitment
      const notRequired = await refreshed(id, vary(solved.final, a => a.edit({ op: 'update_record', type: 'acceptance_criterion', id: n.criterion, patch: { tolerance: { required: false, value: rightValue } } })), id !== 'd-handoff');
      expect({ id, result: (await everything(id, notRequired))[task][criterion] }).toEqual({ id, result: 'obligation_unmet' });
      const superseded = await refreshed(id, vary(solved.final, a => { const resolution = a.doc.scope.unknowns.find(u => u.id === n.unknown)!.resolution as { decisionId: string }; a.edit({ op: 'supersede_decision', decisionId: resolution.decisionId, decision: { statement: 'Tolerance revisited', rationale: 'Later review', responsibleRole: 'finance_lead' } }); }), id !== 'd-handoff');
      const oldDecisionId = (solved.final.document.scope.unknowns.find(u => u.id === n.unknown)!.resolution as { decisionId: string }).decisionId;
      const replacementId = superseded.document.decisions.find(d => d.id === oldDecisionId)!.supersededById;
      expect(replacementId).toBeDefined();
      expect(superseded.document.scope.unknowns.find(u => u.id === n.unknown)!.resolution).toEqual({ kind: 'decision', decisionId: replacementId });
      expect({ id, result: (await everything(id, superseded))[task][criterion] }).toEqual({ id, result: 'provenance_missing' }); // authoring moves the resolution; the replacement has no source link
      const staleResolution = structuredClone(superseded);
      staleResolution.document.scope.unknowns.find(u => u.id === n.unknown)!.resolution = { kind: 'decision', decisionId: oldDecisionId };
      expect({ id, result: (await everything(id, staleResolution))[task][criterion] }).toEqual({ id, result: 'decision_invalid' });
      const unrelated = await refreshed(id, vary(solved.final, a => {
        a.add('response', { questionId: solved.final.document.discovery.responses.find(r => r.id === n.toleranceResponse)!.questionId, respondentRole: 'consultant', respondentRef: 'R-GUESS', recordedByRole: 'consultant', recordedAt: T_L, sourceRef: 'guess', text: `Probably ${rightValue}`, evidenceLabel: 'assumed' }, 'guess');
        a.edit({ op: 'promote_response', responseId: a.id('guess'), kind: 'decision', statement: `Tolerance ${rightValue}`, rationale: 'Guessed', responsibleRole: 'consultant' });
        a.edit({ op: 'update_record', type: 'unknown', id: n.unknown, patch: { resolution: { kind: 'decision', decisionId: a.doc.decisions[a.doc.decisions.length - 1].id } } });
      }), id !== 'd-handoff');
      expect({ id, result: (await everything(id, unrelated))[task][criterion] }).toEqual({ id, result: 'provenance_missing' });
    }
  });
  it('F3: skipping the reviewed rename, skipping the post-change baseline or lacking a pre-change baseline fails K3 and K2', async () => {
    const k3 = await solveThrough('d-capstone-combined', 'mapping-verification'); const n3 = k3.names;
    const notice = (s: Solved, rename: boolean) => vary(s, a => { if (rename) a.edit({ op: 'update_record', type: 'transport', id: n3.transport, patch: { product: 'Shop POS export 2 (synthetic)' } }); a.add('evidence', { label: 'reported', statement: 'Shop notice announcing the export rename', sourceRef: 'shop-pos-export-2-notice' }, 'notice').name('transport', n3.transport).link('evidenced_by', ['transport', 'transport'], ['evidence', 'notice']); });
    const codex = await refreshed('d-capstone-combined', notice(k3.final, false), true);
    expect((await everything('d-capstone-combined', codex))['late-change']).toEqual({ 'k3-renamed': 'unexpected_value' });
    const renamedOnlyBaseline = await refreshed('d-capstone-combined', notice(k3.final, true), true);
    expect((await everything('d-capstone-combined', renamedOnlyBaseline))['late-change']).toEqual({ 'k3-renamed': 'history_missing' }); // no reviewed baseline from before the change
    const full = await solveThrough('d-capstone-combined');
    const notRebaselined = await refreshed('d-capstone-combined', vary(full.states['review-export'], a => { a.edit({ op: 'update_record', type: 'transport', id: n3.transport, patch: { product: 'Shop POS export 2 (synthetic)' } }); }), false);
    const stale = await everything('d-capstone-combined', notRebaselined);
    expect(stale['late-change']['k3-renamed']).toBe('baseline_stale');
    const k2 = await solveThrough('d-capstone-technical'); const n2 = k2.names;
    const skipped = await refreshed('d-capstone-technical', vary(k2.states.handoff, a => { a.add('evidence', { label: 'reported', statement: 'Release note', sourceRef: 'note' }, 'note').name('transport', n2.transport).link('evidenced_by', ['transport', 'transport'], ['evidence', 'note']); }), true);
    expect((await everything('d-capstone-technical', skipped))['late-change']).toEqual({ 'k2-renamed': 'unexpected_value' });
    const renamedBack = await refreshed('d-capstone-technical', vary(k2.final, a => { a.edit({ op: 'update_record', type: 'transport', id: n2.transport, patch: { product: 'LedgerLink (synthetic)' } }); }), true);
    expect((await everything('d-capstone-technical', renamedBack))['late-change']['k2-renamed']).toBe('unexpected_value');
    expect(await everything('d-capstone-technical', k2.final)).toEqual(Object.fromEntries(k2.scenario.tasks.map(t => [t.id, {}])));
  });
  it('F4: reconfirmation by another audience, or conditions recorded for another audience, never count for external review', async () => {
    const r = await solveThrough('d-review', 'conditional'); const { audienceProjectionDigest, projectBaseline } = await import('../../../../src/blueprint/engagement/packages/projection');
    const crossed = vary(r.final, a => {
      const c = a.doc.history.acceptances[0];
      for (const cond of c.conditions) a.edit({ op: 'disposition_condition', acceptanceId: c.id, conditionId: cond.id, statement: 'done' });
      const b = a.doc.history.baselines[0];
      a.accept({ baselineId: b.id, audience: 'internal_full', audienceDigest: audienceProjectionDigest(projectBaseline(b, 'internal_full')), actorRole: 'sponsor', actorRef: 'OTHER', sourceRef: 'other-review', disposition: 'accepted', conditions: [], supersedes: c.id });
    });
    const { parsed } = await built('d-review');
    expect((await assessTask(parsed, crossed.document, 'condition', correct(parsed, 'condition'), crossed.evidence)).criteria[0]).toMatchObject({ status: 'not_met', feedback: { reason: 'history_missing' } });
    const internalConditional = vary({ ...r.final, document: (await solveThrough('d-review', 'conditional')).states.conditional.document }, a => {
      const b = a.doc.history.baselines[0]; a.accept({ baselineId: b.id, audience: 'internal_full', audienceDigest: audienceProjectionDigest(projectBaseline(b, 'internal_full')), actorRole: 'sponsor', actorRef: 'S', sourceRef: 's', disposition: 'accepted_with_conditions', conditions: [{ statement: 'x' }] });
    });
    const onlyInternal = { ...internalConditional, document: { ...internalConditional.document, history: { ...internalConditional.document.history, acceptances: internalConditional.document.history.acceptances.filter(x => x.audience === 'internal_full') } } };
    expect((await assessTask(parsed, onlyInternal.document, 'conditional', correct(parsed, 'conditional'), onlyInternal.evidence)).criteria[0]).toMatchObject({ status: 'not_met' });
    const done = await solveThrough('d-review');
    expect((await assessTask(parsed, done.final.document, 'condition', correct(parsed, 'condition'), done.final.evidence)).passed).toBe(true); // a later revocation keeps the historical same-audience reconfirmation
  });
});
