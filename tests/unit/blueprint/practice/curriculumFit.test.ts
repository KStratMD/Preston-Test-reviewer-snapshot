import { generatePackage } from '../../../../src/blueprint/engagement/packages/generate';
import { LIMITS, SAVED_AT_PROBE, type PracticeState } from '../../../../src/blueprint/practice/contracts';
import type { Scenario } from '../../../../src/blueprint/practice/scenario';
import { checkBudgets, serializePracticeState } from '../../../../src/blueprint/practice/sessions';
import { prettyBytes, skeletonCombined, skeletonMappings, skeletonReview, worstCaseProgress, type PlannedTask } from './curriculumSkeleton';

// Plan D §6 skeleton fit probe (Task 2, step 1): measured before full scenario authoring, with three baselines and
// worst-case retained progress. A failure here stops fixture expansion; limits are never raised to make it pass.
const withProbe = (doc: PracticeState['document']) => ({ ...doc, revision: { ...doc.revision, savedAt: SAVED_AT_PROBE } });
const stub = (id: string, path: string) => ({ scenarioSchemaVersion: 2, id, version: 1, path }) as unknown as Scenario;
const q = (id: string) => ({ id, choices: ['keep-both', 'overwrite', 'ask-again'] });
/** The planned grouped K3 structure: six tasks, compact typed criteria, one to two questions, at most two applicable anchors each. */
export const K3_PLAN: PlannedTask[] = [
  { id: 'discovery', criteria: ['k3-context', 'k3-provenance'], questions: [q('k3-q-answers'), q('k3-q-login')], anchors: ['a-resp-fin', 'a-resp-bil'] },
  { id: 'scope-delivery', criteria: ['k3-scope', 'k3-delivery'], questions: [q('k3-q-unknown')], anchors: ['a-unknown', 'a-inclusion'] },
  { id: 'design', criteria: ['k3-landscape', 'k3-tolerance'], questions: [q('k3-q-transport'), q('k3-q-declared')], anchors: ['a-map-status', 'a-criterion'] },
  { id: 'mapping-verification', criteria: ['k3-canon', 'k3-contract'], questions: [q('k3-q-canon')], anchors: ['g-map-status', 'g-map-key'] },
  { id: 'review-export', criteria: ['k3-ready', 'k3-packages'], questions: [q('k3-q-authority'), q('k3-q-import')], anchors: ['a-links'] },
  { id: 'late-change', criteria: ['k3-rebaseline', 'k3-fresh'], questions: [q('k3-q-stale')], anchors: ['a-change'] },
];

function measure(name: string, document: PracticeState['document'], plan: PlannedTask[]) {
  const progress = worstCaseProgress(plan, 2);
  const state: PracticeState = { document, checkpoint: document, progress, epoch: LIMITS.counter };
  const scenario = stub(name, 'combined');
  const internal = generatePackage(document, document.history.baselines[document.history.baselines.length - 1].id, 'internal_full', { generatedAt: SAVED_AT_PROBE, packageId: 'pkg_f1700001', training: true });
  const packageBytes = Buffer.byteLength(JSON.stringify({ artifacts: internal.artifacts, manifest: internal.manifest, audienceDigest: internal.audienceDigest }), 'utf8');
  return {
    name, baselines: document.history.baselines.length, acceptances: document.history.acceptances.length,
    documentBytes: prettyBytes(withProbe(document)), progressBytes: prettyBytes(progress),
    fileBytes: Buffer.byteLength(serializePracticeState(scenario, { ...state, document: withProbe(document), checkpoint: withProbe(document) }, SAVED_AT_PROBE), 'utf8'),
    assessAllRequestBytes: Buffer.byteLength(JSON.stringify({ scenarioId: name, scenarioVersion: 1, document, answers: Object.fromEntries(Object.entries(progress.tasks).map(([id, t]) => [id, t.answers])), evidence: {} }), 'utf8'),
    packageResultBytes: packageBytes, budgets: checkBudgets(scenario, state),
  };
}

describe('plan D §6 skeleton fit probe (three baselines, worst-case progress, document used as its own checkpoint)', () => {
  const caps = { documentBytes: LIMITS.documentBytes, progressBytes: LIMITS.progressBytes, fileBytes: LIMITS.practiceFileBytes - LIMITS.headerReserveBytes, worker: LIMITS.workerInputBytes };
  it.each([
    ['K3 combined capstone', skeletonCombined, K3_PLAN],
    ['T2 four-transform mapping lesson (planned four tasks)', skeletonMappings, K3_PLAN.slice(0, 4)],
    ['R1 review history (planned four tasks)', skeletonReview, K3_PLAN.slice(0, 4)],
  ])('%s fits every budget', (name, build, plan) => {
    const m = measure(name, build(), plan);
    console.log(`fit-probe ${JSON.stringify({ ...m, caps })}`); // measured sizes for the checkpoint record
    expect(m.baselines).toBe(3);
    expect(m.documentBytes).toBeLessThanOrEqual(caps.documentBytes);
    expect(m.progressBytes).toBeLessThanOrEqual(caps.progressBytes);
    expect(m.fileBytes).toBeLessThanOrEqual(caps.fileBytes);
    expect(m.assessAllRequestBytes).toBeLessThanOrEqual(caps.worker); expect(m.packageResultBytes).toBeLessThanOrEqual(caps.worker);
    expect(m.budgets).toEqual([]);
  });
});

describe('plan D §6 full empirical gate for every D scenario, core, optional and maintainer (worst case from the actual scenario structure)', () => {
  const { ALL_SCENARIOS, solveThrough } = require('./curriculumRegistry') as typeof import('./curriculumRegistry');
  const { assessAll } = require('../../../../src/blueprint/practice/grader') as typeof import('../../../../src/blueprint/practice/grader');
  const { createBaseline } = require('../../../../src/blueprint/engagement/baselines') as typeof import('../../../../src/blueprint/engagement/baselines');
  const { correct, deps, T_L } = require('./curriculumAuthoring') as typeof import('./curriculumAuthoring');
  const caps = { documentBytes: LIMITS.documentBytes, progressBytes: LIMITS.progressBytes, fileBytes: LIMITS.practiceFileBytes - LIMITS.headerReserveBytes, worker: LIMITS.workerInputBytes };
  it.each(Object.keys(ALL_SCENARIOS))('%s fits: solved document plus a spare learner baseline, checkpoint, worst progress, both markers and technical evidence', async id => {
    const { scenario, final } = await solveThrough(id);
    const spare = createBaseline(final.document, deps(0xdffe0001, T_L)); if (spare.ok === false) throw new Error(spare.message);
    const document = spare.document;
    const plan: PlannedTask[] = scenario.tasks.map(t => ({ id: t.id, criteria: t.criteria.map(c => c.id), questions: t.questions.map(q => ({ id: q.id, choices: q.choices.map(c => c.id) })), anchors: scenario.anchors.map(a => a.id).filter(a => !t.relaxAnchors.includes(a)) }));
    const progress = worstCaseProgress(plan, 2);
    const state: PracticeState = { document, checkpoint: document, progress, epoch: LIMITS.counter };
    const answers = Object.fromEntries(Object.entries(progress.tasks).map(([k, t]) => [k, t.answers]));
    const request = { scenarioId: scenario.id, scenarioVersion: scenario.version, document, answers, evidence: final.evidence };
    const started = Date.now(); const results = await assessAll(scenario, document, t => answers[t] ?? correct(scenario, t), final.evidence); const elapsed = Date.now() - started;
    const internal = generatePackage(document, spare.baseline.id, 'internal_full', { generatedAt: SAVED_AT_PROBE, packageId: 'pkg_f1700002', training: true, technicalChecks: final.evidence.technicalChecks, contractValidation: final.evidence.contractValidation });
    const m = {
      id, tasks: scenario.tasks.length, anchors: scenario.anchors.length, baselines: document.history.baselines.length, acceptances: document.history.acceptances.length,
      documentBytes: prettyBytes(withProbe(document)), progressBytes: prettyBytes(progress),
      fileBytes: Buffer.byteLength(serializePracticeState(scenario, { ...state, document: withProbe(document), checkpoint: withProbe(document) }, SAVED_AT_PROBE), 'utf8'),
      assessAllRequestBytes: Buffer.byteLength(JSON.stringify(request), 'utf8'), assessAllResultBytes: Buffer.byteLength(JSON.stringify(results), 'utf8'),
      packageResultBytes: Buffer.byteLength(JSON.stringify({ artifacts: internal.artifacts, manifest: internal.manifest, audienceDigest: internal.audienceDigest }), 'utf8'), inProcessAssessAllMs: elapsed,
      budgets: checkBudgets(scenario, state),
    };
    console.log(`fit-gate ${JSON.stringify({ ...m, caps })}`);
    expect(m.documentBytes).toBeLessThanOrEqual(caps.documentBytes); expect(m.progressBytes).toBeLessThanOrEqual(caps.progressBytes); expect(m.fileBytes).toBeLessThanOrEqual(caps.fileBytes);
    for (const bytes of [m.assessAllRequestBytes, m.assessAllResultBytes, m.packageResultBytes]) expect(bytes).toBeLessThanOrEqual(caps.worker);
    expect(m.inProcessAssessAllMs).toBeLessThan(LIMITS.workerDeadlineMs); expect(m.budgets).toEqual([]);
  });
});

