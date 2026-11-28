import { assessTask } from '../../../../src/blueprint/practice/grader';
import { initialState, proposeDocument, serializePracticeState } from '../../../../src/blueprint/practice/sessions';
import { validateScenarioInvariants, loadScenarioRepository } from '../../../../src/blueprint/practice/scenario';
import { createPracticeApi } from '../../../../src/blueprint/practice/api';
import { PracticeStore } from '../../../../src/blueprint/practice/sessions';
import { HoldableRunner } from './holdableRunner';
import { counterDeps, T_LEARNER } from './support';
import { parsePracticeFile } from '../../../../src/blueprint/practice/practiceFile';
import { correct } from './curriculumAuthoring';
import { solveThrough } from './curriculumRegistry';

const mutate = <T>(value: T, edit: (draft: T) => void): T => { const draft = structuredClone(value); edit(draft); return draft; };

describe('D1 authored custody and discriminating grading', () => {
  it('wrong_landscape_endpoint_with_same_id_fails', async () => {
    const { scenario, names, states } = await solveThrough('d-landscape', 'landscape'); const state = states.landscape;
    const grade = (doc: typeof state.document) => assessTask(scenario, doc, 'landscape', correct(scenario, 'landscape'), state.evidence);
    expect((await grade(state.document)).passed).toBe(true);
    const wrong = mutate(state.document, d => { d.technical.transports.find(t => t.id === names.transport)!.toSystemId = names.store; });
    expect((await grade(wrong)).passed).toBe(false);
  });
  it('missing_landscape_path_fails', async () => {
    const { scenario, states } = await solveThrough('d-landscape', 'landscape'); const state = states.landscape;
    const grade = (doc: typeof state.document) => assessTask(scenario, doc, 'landscape', correct(scenario, 'landscape'), state.evidence);
    expect((await grade(state.document)).passed).toBe(true);
    expect((await grade(mutate(state.document, d => { d.technical.transports = []; }))).passed).toBe(false);
  });
  it('wrong_owner_or_missing_consumer_fails', async () => {
    const { scenario, names, states } = await solveThrough('d-landscape'); const state = states['keys-and-owners'];
    const grade = (doc: typeof state.document) => assessTask(scenario, doc, 'keys-and-owners', correct(scenario, 'keys-and-owners'), state.evidence);
    expect((await grade(state.document)).passed).toBe(true);
    for (const wrong of [mutate(state.document, d => { d.technical.ownership[0].ownerSystemId = names.store; }), mutate(state.document, d => { d.technical.ownership[0].consumerSystemIds = []; })]) expect((await grade(wrong)).passed).toBe(false);
  });
  it('other_valid_scenario_cannot_pass_selected_lesson', async () => {
    const { scenario, states } = await solveThrough('d-orientation', 'authority'); const foreign = await solveThrough('d-profile-comparison');
    const grade = (doc: typeof states.authority.document) => assessTask(scenario, doc, 'authority', correct(scenario, 'authority'), states.authority.evidence);
    expect((await grade(states.authority.document)).passed).toBe(true);
    expect((await grade(foreign.final.document)).passed).toBe(false);
  });
  it('wrong expected output is saveable but grades not met, while substituted canonical input is refused', async () => {
    const { scenario, states } = await solveThrough('d-mappings', 'direct'); const state = states.direct;
    const grade = (doc: typeof state.document) => assessTask(scenario, doc, 'direct', correct(scenario, 'direct'), state.evidence);
    expect((await grade(state.document)).passed).toBe(true);
    const wrong = mutate(state.document, d => { d.technical.mappings[0].goldenCases[0].expected = { fields: { externalId: 'wrong' } }; });
    expect(validateScenarioInvariants(scenario, wrong)).toEqual([]);
    const proposed = proposeDocument(scenario, initialState(scenario), wrong);
    expect(proposed.ok).toBe(true);
    if (proposed.ok === false) throw new Error(proposed.code);
    const saved = serializePracticeState(scenario, proposed.state, '2026-09-16T13:00:00.000Z');
    expect(parsePracticeFile(saved, loadScenarioRepository(undefined, { includeD2: true }))).toMatchObject({ ok: true });
    expect((await grade(wrong)).passed).toBe(false);
    const substituted = mutate(state.document, d => { d.technical.mappings[0].goldenCases[0].input.fields.name = 'different'; });
    expect(proposeDocument(scenario, initialState(scenario), substituted)).toMatchObject({ ok: false, code: 'invariant_violation' });
  });
  it('C1 custody still refuses its prohibited edit', () => {
    const scenario = loadScenarioRepository().get('order-to-cash-discovery', 1)!;
    const anchor = scenario.anchors.find(a => a.kind === 'immutable_record');
    if (!anchor || anchor.kind !== 'immutable_record') throw new Error('C1 immutable anchor missing');
    const changed = structuredClone(scenario.startDocument);
    const response = changed.discovery.responses.find(r => r.id === anchor.record.id)!;
    (response as unknown as Record<string, unknown>)[anchor.fields[0]] = 'altered';
    expect(proposeDocument(scenario, initialState(scenario), changed)).toMatchObject({ ok: false, code: 'invariant_violation' });
  });
  it('unchanged_rules_without_proposal_and_escalation_fail', async () => {
    const { scenario, states } = await solveThrough('d-handoff', 'declarations'); const state = states.declarations;
    const grade = (doc: typeof state.document) => assessTask(scenario, doc, 'declarations', correct(scenario, 'declarations'), state.evidence);
    expect((await grade(state.document)).passed).toBe(true);
    for (const disposition of ['propose_create', 'escalate']) {
      const missing = mutate(state.document, d => { d.technical.v1.exceptions = d.technical.v1.exceptions.filter(e => e.disposition !== disposition); });
      expect((await grade(missing)).passed).toBe(false);
    }
  });
  it('missing_required_decision_blocker_or_owner_fails', async () => {
    const disc = await solveThrough('d-discovery', 'supersede'); const state = disc.states.supersede;
    const gradeDecision = (doc: typeof state.document) => assessTask(disc.scenario, doc, 'supersede', correct(disc.scenario, 'supersede'), state.evidence);
    expect((await gradeDecision(state.document)).passed).toBe(true);
    const refundDecisionId = state.document.discovery.contradictions.find(c => c.id === disc.names.refundConflict)!.decisionId;
    expect(refundDecisionId).toBeDefined();
    expect(state.document.decisions.some(d => d.id === refundDecisionId)).toBe(true);
    const noDecision = mutate(state.document, d => { d.decisions = d.decisions.filter(x => x.id !== refundDecisionId); });
    expect((await gradeDecision(noDecision)).passed).toBe(false);
    const scope = await solveThrough('d-scope-delivery', 'coverage'); const coverage = scope.states.coverage;
    const gradeScope = (doc: typeof coverage.document) => assessTask(scope.scenario, doc, 'coverage', correct(scope.scenario, 'coverage'), coverage.evidence);
    expect((await gradeScope(coverage.document)).passed).toBe(true);
    const noBlocker = mutate(coverage.document, d => { d.scope.unknowns[0].blocks = ['business_review']; });
    const noOwner = mutate(coverage.document, d => { d.scope.unknowns[0].ownerRole = ''; });
    expect((await gradeScope(noBlocker)).passed).toBe(false); expect((await gradeScope(noOwner)).passed).toBe(false);
  });
  it('deleted_delivery_sections_fail', async () => {
    const { scenario, states } = await solveThrough('d-scope-delivery', 'delivery'); const state = states.delivery;
    const grade = (doc: typeof state.document) => assessTask(scenario, doc, 'delivery', correct(scenario, 'delivery'), state.evidence);
    expect((await grade(state.document)).passed).toBe(true);
    for (const wrong of [mutate(state.document, d => { d.delivery.deliverables = []; }), mutate(state.document, d => { d.delivery.milestones = []; }), mutate(state.document, d => { d.delivery.supportRole = ''; }), mutate(state.document, d => { d.delivery.handoffRole = ''; })]) expect((await grade(wrong)).passed).toBe(false);
  });
  it('the C1 catalog and session routes do not expose D scenarios', async () => {
    const repository = loadScenarioRepository(undefined, { includeD2: true });
    const store = new PracticeStore(() => 5_000_000);
    const api = createPracticeApi({ store, repository, runner: new HoldableRunner(() => repository), authoring: counterDeps(0xd1000001, T_LEARNER), now: () => T_LEARNER });
    const catalog = await api.handle({ method: 'GET', path: '/api/practice/catalog' });
    expect((catalog.body as { scenarios: { id: string }[] }).scenarios.map(s => s.id)).toEqual(['order-to-cash-discovery']);
    for (const scenario of repository.list().filter(s => s.scenarioSchemaVersion === 2)) {
      expect(await api.handle({ method: 'POST', path: '/api/practice/sessions', body: { scenarioId: scenario.id, path: scenario.path } })).toMatchObject({ status: 422, body: { error: 'unknown_scenario' } });
    }
  });
});
