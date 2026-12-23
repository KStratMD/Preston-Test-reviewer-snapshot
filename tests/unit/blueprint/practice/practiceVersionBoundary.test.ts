import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { parseEngagementFile } from '../../../../src/blueprint/engagement/persistence';
import { createPracticeApi } from '../../../../src/blueprint/practice/api';
import { PRACTICE_COMMANDS, PRACTICE_PATHS } from '../../../../src/blueprint/practice/contracts';
import { parsePracticeFile } from '../../../../src/blueprint/practice/practiceFile';
import { loadScenarioRepository, parseScenario, type Scenario } from '../../../../src/blueprint/practice/scenario';
import { PracticeStore, serializePracticeState } from '../../../../src/blueprint/practice/sessions';
import { HoldableRunner } from './holdableRunner';
import { counterDeps, T_LEARNER } from './support';

// Synthetic C library capture at 8727e4c05, added in lineage commit 0d82d2efef.
// The pinned bytes contain the synthetic C scenario and a synthetic reflection.
const fixturePath = path.resolve(__dirname, '../../../fixtures/blueprint-practice/c-v1-save.json');
const fixture = fs.readFileSync(fixturePath, 'utf8');
const repository = loadScenarioRepository();
const scenario = repository.get('order-to-cash-discovery', 1) as Scenario;
type FileData = ReturnType<typeof JSON.parse>;
const file = (): FileData => JSON.parse(fixture);

function harness() {
  const store = new PracticeStore(() => 5_000_000);
  const api = createPracticeApi({ store, runner: new HoldableRunner(() => repository), repository, authoring: counterDeps(0xd1000001, T_LEARNER), now: () => T_LEARNER });
  return { store, api };
}

describe('full version tuple boundary', () => {
  it('c1_save_round_trips_without_upgrade', () => {
    expect(createHash('sha256').update(fixture, 'utf8').digest('hex')).toBe('82a60174323911aaeba6df09645c03f16cfe1d3cbe8eb3d075b20af869d1dbf0');
    expect(file().document.context).toMatchObject({ customerRef: 'synthetic-customer-ref-c1', title: 'Synthetic order-to-cash discovery (practice)' });
    const restored = parsePracticeFile(fixture, repository);
    if (restored.ok === false) throw new Error(restored.code);
    expect(restored.state.progress.tasks['record-purpose'].attempts.map(a => [a.outcome, a.restored])).toEqual([['not_met', true], ['passed', true]]);
    const saved = JSON.parse(serializePracticeState(scenario, restored.state, T_LEARNER));
    expect(saved).toMatchObject({ practiceSchemaVersion: 1, curriculumVersion: 1, graderVersion: 1, scenario: { id: scenario.id, version: 1 }, path: 'discovery' });
    const again = parsePracticeFile(JSON.stringify(saved), repository);
    expect(again).toMatchObject({ ok: true, state: restored.state });
  });

  it.each(['curriculumVersion', 'graderVersion'] as const)('rejects a restored attempt with foreign %s', name => {
    const tampered = file();
    tampered.progress.tasks['record-purpose'].attempts[0][name] = 2;
    expect(parsePracticeFile(JSON.stringify(tampered), repository)).toMatchObject({ ok: false, code: 'invalid_progress' });
    expect(parsePracticeFile(fixture, repository)).toMatchObject({ ok: true });
  });

  it('rejects a scenario whose version tuple disagrees with the file header', () => {
    const foreign = { ...scenario, scenarioSchemaVersion: 2 } as unknown as Scenario;
    const foreignRepo = { ...repository, get: () => foreign };
    expect(parsePracticeFile(fixture, foreignRepo)).toMatchObject({ ok: false, code: 'unsupported_version' });
  });

  it('c1_rejects_d2_commands_and_routes', async () => {
    expect(PRACTICE_COMMANDS).toEqual(['edit', 'questionBank', 'baseline', 'packages', 'testMappings']);
    expect(PRACTICE_PATHS).toEqual(['discovery']);
    for (const command of ['acceptance', 'v1Projection', 'legacyExports']) {
      expect(() => parseScenario(JSON.stringify({ ...scenario, visible: { ...scenario.visible, commands: [...scenario.visible.commands, command] } }))).toThrow();
    }
    expect(() => parseScenario(JSON.stringify({ ...scenario, path: 'technical' }))).toThrow();
    const { api } = harness();
    const started = await api.handle({ method: 'POST', path: '/api/practice/sessions', body: { scenarioId: scenario.id, path: 'discovery' } });
    const id = (started.body as { session: { sessionId: string } }).session.sessionId;
    for (const action of ['acceptance', 'v1-projection', 'legacy-exports', 'simulation']) {
      expect(await api.handle({ method: 'POST', path: `/api/practice/sessions/${id}/${action}`, sessionId: id, body: {} })).toMatchObject({ status: 404 });
    }
    expect(await api.handle({ method: 'POST', path: '/api/practice/sessions', body: { scenarioId: scenario.id, path: 'technical' } })).toMatchObject({ status: 422, body: { error: 'unknown_scenario' } });
  });

  it('mixed_version_or_unknown_scenario_preserves_current_work', async () => {
    const { api, store } = harness();
    const started = await api.handle({ method: 'POST', path: '/api/practice/sessions', body: { scenarioId: scenario.id, path: 'discovery' } });
    const session = (started.body as { session: { sessionId: string; revision: number; epoch: number } }).session;
    const basePath = `/api/practice/sessions/${session.sessionId}`;
    const edited = await api.handle({ method: 'POST', path: `${basePath}/edit`, sessionId: session.sessionId, body: { expectedRevision: session.revision, expectedEpoch: session.epoch, edit: { op: 'set_context', patch: { purpose: 'KEEP-THIS-WORK' } } } });
    expect(edited.status).toBe(200);
    const before = await api.handle({ method: 'GET', path: basePath, sessionId: session.sessionId });
    for (const change of [(f: FileData) => { f.graderVersion = 2; }, (f: FileData) => { f.practiceSchemaVersion = '1'; }, (f: FileData) => { f.scenario.id = 'unknown-scenario'; }, (f: FileData) => { f.scenario.version = 2; }]) {
      const candidate = file(); change(candidate);
      expect(await api.handle({ method: 'POST', path: '/api/practice/sessions', body: { restore: JSON.stringify(candidate) } })).toMatchObject({ status: 422, body: { error: 'restore_rejected', code: 'unsupported_version' } });
      expect(await api.handle({ method: 'GET', path: basePath, sessionId: session.sessionId })).toEqual(before);
      expect(store.size).toBe(1);
    }
  });

  it('d2_report_is_not_an_engagement_import', () => {
    const report = JSON.stringify({ format: 'squire-learning-report', reportSchemaVersion: 2, curriculumVersion: 2, graderVersion: 2, scenario: { id: 'd-contract-probe', version: 1 }, tasks: [] });
    expect(parseEngagementFile(report)).toMatchObject({ ok: false, format: 'unknown' });
    expect(parsePracticeFile(report, repository)).toMatchObject({ ok: false, code: 'wrong_format' });
  });
});
