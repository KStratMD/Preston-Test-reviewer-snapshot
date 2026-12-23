import { buildStoredZip } from '../../../../src/blueprint/engagement/packages/custody';
import { QUESTIONNAIRE } from '../../../../src/blueprint/schema/questionnaire';
import { createPracticeApi, EDIT_REASONS, ERROR_MESSAGES } from '../../../../src/blueprint/practice/api';
import { LIMITS } from '../../../../src/blueprint/practice/contracts';
import { COMPUTE_MESSAGES } from '../../../../src/blueprint/practice/runner';
import { HoldableRunner } from './holdableRunner';
import { PracticeRunner, type RunnerPort } from '../../../../src/blueprint/practice/runner';
import type { PracticeSessionDTO } from '../../../../src/blueprint/practice/contracts';
import { CORE_D_SCENARIOS, VERSION_POLICIES } from '../../../../src/blueprint/practice/versionPolicy';
import { findTask, loadScenarioRepository, type Scenario, type ScenarioRepository } from '../../../../src/blueprint/practice/scenario';
import { PracticeStore, serializePracticeState, initialState } from '../../../../src/blueprint/practice/sessions';
import { correctAnswers, counterDeps, solveThrough, T_LEARNER, wrongAnswers } from './support';
// Independent navigation expectations transcribed from the approved S7 plan, not generated from catalog output.
describe('S7 historical playground destinations and saved draft custody', () => {
  const historicalIds = ['draft', 'goals', 'landscape', 'ownership', 'golden', 'direct', 'lookup', 'calculation', 'concatenation', 'rules', 'readiness', 'approvals', 'delivery', 'export', 'verification', 'freshness', 'capstone'];
  const destinations = [
    ['draft', 'd-orientation', 'shared', ['formats', 'authority']],
    ['goals', 'd-discovery', 'discovery', ['bank-and-custom', 'promote', 'resolve']],
    ['landscape', 'd-landscape', 'technical', ['landscape']],
    ['ownership', 'd-landscape', 'technical', ['keys-and-owners']],
    ['golden', 'd-mappings', 'technical', ['direct', 'lookup', 'calculation', 'concatenation']],
    ['direct', 'd-mappings', 'technical', ['direct']],
    ['lookup', 'd-mappings', 'technical', ['lookup']],
    ['calculation', 'd-mappings', 'technical', ['calculation']],
    ['concatenation', 'd-mappings', 'technical', ['concatenation']],
    ['rules', 'd-handoff', 'technical', ['declarations']],
    ['readiness', 'd-handoff', 'technical', ['technical-handoff']],
    ['approvals', 'd-maintainer-v1', 'maintainer', ['approvals']],
    ['delivery', 'd-scope-delivery', 'discovery', ['delivery', 'change']],
    ['export', 'd-import', 'technical', ['exports']],
    ['verification', 'd-maintainer-v1', 'maintainer', ['membership', 'cli-reference']],
    ['freshness', 'd-maintainer-v1', 'maintainer', ['staleness', 'failures', 'merged']],
    ['capstone', 'd-capstone-combined', 'combined', ['discovery', 'scope-delivery', 'design', 'mapping-verification', 'review-export', 'late-change']],
  ] as const;
  const extraCore = [
    ['d-profile-comparison', 'shared'], ['d-review', 'reviewer'],
    ['d-capstone-discovery', 'discovery'], ['d-capstone-technical', 'technical'],
  ] as const;
  const optional = [
    ['d-optional-ai', 'simulation'], ['d-optional-connectors', 'simulation'], ['d-optional-customer', 'practice'],
    ['d-optional-reconciliation', 'simulation'], ['d-optional-workflow', 'simulation'],
  ] as const;
  const request = (scenarioId: string, path: string, mode = 'practice') => ({ scenarioId, path, mode, scenarioVersion: 1, ...VERSION_POLICIES.d2 });
  function dHarness() {
    const repository = loadScenarioRepository(undefined, { includeD2: true });
    const store = new PracticeStore(() => 5_000_000);
    const realRunner = new PracticeRunner({ includeD2: true });
    const operations: string[] = []; const ids = new Set<string>();
    const runner: RunnerPort = {
      acquire(id) {
        const slot = realRunner.acquire(id);
        return slot && { release: () => slot.release(), run: (operation, payload) => { operations.push(operation); return slot.run(operation, payload); } };
      },
      terminateFor: id => realRunner.terminateFor(id),
    };
    const api = createPracticeApi({ store, runner, repository, authoring: counterDeps(0xd1000001, T_LEARNER), now: () => T_LEARNER });
    const call = async (path: string, body: unknown, sessionId?: string) => {
      const result = await api.handle({ method: 'POST', path, body, sessionId });
      if (result.status === 200 && typeof result.body === 'object' && result.body && 'session' in result.body) ids.add((result.body as PracticeSessionDTO).session.sessionId);
      return result;
    };
    const accepted = async (path: string, body: unknown, sessionId?: string) => {
      const result = await call(path, body, sessionId); expect(result.status).toBe(200);
      return result.body as PracticeSessionDTO & { assessment?: unknown; bytes?: string; fileName?: string };
    };
    const act = (dto: PracticeSessionDTO, action: string, extra = {}) => accepted(`/api/practice/sessions/${dto.session.sessionId}/${action}`, { expectedRevision: dto.session.revision, expectedEpoch: dto.session.epoch, ...extra }, dto.session.sessionId);
    const close = async () => { for (const id of ids) await call(`/api/practice/sessions/${id}/release`, {}, id); };
    return { repository, store, operations, call, accepted, act, close };
  }
  function ungraded(dto: PracticeSessionDTO) {
    expect(dto.lesson.progress.every(p => p.totalAttempts === 0 && p.attempts.length === 0 && p.current === 'none')).toBe(true);
  }

  it('pins the exact 17 historical IDs and independently covers every current core destination', () => {
    expect(destinations.map(row => row[0])).toEqual(historicalIds);
    expect(historicalIds).toHaveLength(17); expect(new Set(historicalIds).size).toBe(17);
    const core = destinations.filter(row => row[2] !== 'maintainer');
    expect(core).toHaveLength(14);
    expect(new Set(core.map(row => row[1])).size).toBe(8);
    expect(Object.fromEntries([...core.map(row => [row[1], row[2]]), ...extraCore])).toEqual(CORE_D_SCENARIOS);
  });

  it.each(destinations)('%s reaches %s through its genuine current route, never a runtime alias', async (legacy, id, path, anchors) => {
    const h = dHarness();
    try {
      const scenario = h.repository.get(id, 1); expect(scenario).toBeDefined();
      for (const task of anchors) expect(scenario?.tasks.some(t => t.id === task)).toBe(true);
      expect(await h.call('/api/practice/playground', request(legacy, path))).toMatchObject({ status: 422, body: { error: 'unknown_scenario' } });
      if (path === 'maintainer') {
        const control = await h.accepted('/api/practice/playground', request('d-profile-comparison', 'shared'));
        const before = structuredClone(h.store.get(control.session.sessionId)?.state); const size = h.store.size;
        expect(await h.call('/api/practice/playground', request(id, path, 'simulation'))).toMatchObject({ status: 422, body: { error: 'unknown_scenario' } });
        expect(h.store.size).toBe(size); expect(h.store.get(control.session.sessionId)?.state).toEqual(before);
        const simulation = await h.accepted('/api/practice/sessions', request(id, path, 'simulation'));
        expect(simulation.lesson.mode).toBe('simulation'); expect(simulation.session.mode).toBeUndefined(); ungraded(simulation);
      } else {
        const dto = await h.accepted('/api/practice/playground', request(id, path));
        expect(dto.session).toMatchObject({ scenarioId: id, scenarioVersion: 1, path, ...VERSION_POLICIES.d2, mode: 'playground' });
        expect(dto.document).toEqual(scenario?.startDocument); expect(dto).not.toHaveProperty('assessment'); ungraded(dto);
      }
      expect(h.operations).toEqual([]);
    } finally { await h.close(); }
  });

  it.each(extraCore)('also starts current core %s in playground', async (id, path) => {
    const h = dHarness();
    try {
      const dto = await h.accepted('/api/practice/playground', request(id, path));
      expect(dto.session).toMatchObject({ scenarioId: id, path, mode: 'playground', ...VERSION_POLICIES.d2 });
      expect(dto.document).toEqual(h.repository.get(id, 1)?.startDocument); ungraded(dto);
    } finally { await h.close(); }
  });

  it.each(optional)('refuses optional playground %s while retaining its declared ordinary %s route', async (id, mode) => {
    const h = dHarness();
    try {
      const control = await h.accepted('/api/practice/playground', request('d-profile-comparison', 'shared'));
      const before = structuredClone(h.store.get(control.session.sessionId)?.state); const size = h.store.size;
      expect(await h.call('/api/practice/playground', request(id, 'optional', mode))).toMatchObject({ status: 422, body: { error: 'unknown_scenario' } });
      expect(h.store.size).toBe(size); expect(h.store.get(control.session.sessionId)?.state).toEqual(before);
      const ordinary = await h.accepted('/api/practice/sessions', request(id, 'optional', mode));
      expect(ordinary.session).toMatchObject({ scenarioId: id, path: 'optional', ...VERSION_POLICIES.d2 });
      expect(ordinary.session.mode).toBeUndefined(); expect(ordinary.lesson.mode).toBe(mode);
      expect(ordinary.document).toEqual(h.repository.get(id, 1)?.startDocument); ungraded(ordinary); expect(h.operations).toEqual([]);
    } finally { await h.close(); }
  });

  it('edits, saves and genuinely restores an ungraded draft without attempts or assessment', async () => {
    const h = dHarness();
    try {
      let dto = await h.accepted('/api/practice/playground', request('d-profile-comparison', 'shared'));
      const refuse = async () => {
        const before = structuredClone(h.store.get(dto.session.sessionId)?.state); const calls = [...h.operations];
        for (const action of ['check', 'check-all', 'report']) {
          expect(await h.call(`/api/practice/sessions/${dto.session.sessionId}/${action}`, { expectedRevision: dto.session.revision, expectedEpoch: dto.session.epoch }, dto.session.sessionId)).toMatchObject({ status: 403, body: { error: 'ungraded_mode' } });
        }
        expect(h.store.get(dto.session.sessionId)?.state).toEqual(before); expect(h.operations).toEqual(calls);
      };
      await refuse();
      dto = await h.act(dto, 'edit', { edit: { op: 'set_context', patch: { purpose: 'S7 independent synthetic playground purpose' } } });
      dto = await h.act(dto, 'answers', { taskId: dto.lesson.currentTaskId, answers: { choices: {}, reflection: 'S7 retained playground reflection' } });
      const saved = await h.act(dto, 'save');
      expect(saved.fileName).toMatch(/^playground-d-profile-comparison-/); expect(typeof saved.bytes).toBe('string');
      const original = Buffer.from(saved.bytes as string, 'utf8'); const snapshot = Buffer.from(original);
      const file = JSON.parse(original.toString('utf8'));
      expect(file.mode).toBe('playground'); expect(file.document).toEqual(dto.document);
      expect(file.progress.tasks[dto.lesson.currentTaskId].answers.reflection).toBe('S7 retained playground reflection');
      await refuse();
      const oldId = dto.session.sessionId;
      dto = await h.accepted('/api/practice/sessions', { restore: original.toString('utf8') });
      expect(h.operations).toEqual(['parse_practice_file']);
      expect(dto.assessment).toBeNull(); expect(dto.session).toMatchObject({ mode: 'playground', restored: true, epoch: 0 });
      expect(dto.session.sessionId).not.toBe(oldId); expect(dto.document).toEqual(file.document);
      expect(h.store.get(dto.session.sessionId)?.state.progress).toEqual(file.progress);
      ungraded(dto); await refuse(); expect(original).toEqual(snapshot);
    } finally { await h.close(); }
  });

  it('rejects renamed internal package ZIP and tampered manifest during d-review acceptance without mutation, and accepts valid ZIP', async () => {
    const h = dHarness();
    try {
      const startDto = await h.accepted('/api/practice/sessions', request('d-review', 'reviewer'));
      const id = startDto.session.sessionId;
      const baselineRes = await h.act(startDto, 'baseline') as PracticeSessionDTO & { baseline: { id: string } };
      const baselineId = baselineRes.baseline.id;
      const beforeAcceptances = baselineRes.document.history.acceptances.length;

      const extPkg = await h.act(baselineRes, 'packages', { baselineId, audience: 'external_review' }) as PracticeSessionDTO & { artifacts: Record<string, string> };
      const intPkg = await h.act(baselineRes, 'packages', { baselineId, audience: 'internal_full' }) as PracticeSessionDTO & { artifacts: Record<string, string> };

      const basePayload = {
        expectedRevision: intPkg.session.revision,
        expectedEpoch: intPkg.session.epoch,
        baselineId,
        audience: 'external_review',
        actorRole: 'sponsor',
        actorRef: 'synthetic-sponsor',
        sourceRef: 'synthetic-review',
        disposition: 'accepted',
        conditions: [],
      };

      const mismatch = await h.call(`/api/practice/sessions/${id}/acceptance`, {
        ...basePayload,
        packageVerification: { kind: 'zip', zipBase64: buildStoredZip(intPkg.artifacts).toString('base64') },
      }, id);
      expect(mismatch).toMatchObject({ status: 422, body: { error: 'package_audience_mismatch' } });
      expect(h.store.get(id)?.state.document.history.acceptances).toHaveLength(beforeAcceptances);

      const tamperedManifest = JSON.stringify({
        ...JSON.parse(intPkg.artifacts['package-manifest.json']),
        audience: 'external_review',
      });
      const tampered = await h.call(`/api/practice/sessions/${id}/acceptance`, {
        ...basePayload,
        packageVerification: { kind: 'manifest', manifestJson: tamperedManifest },
      }, id);
      expect(tampered).toMatchObject({ status: 422, body: { error: 'package_integrity_mismatch' } });
      expect(h.store.get(id)?.state.document.history.acceptances).toHaveLength(beforeAcceptances);

      const okZip = await h.call(`/api/practice/sessions/${id}/acceptance`, {
        ...basePayload,
        packageVerification: { kind: 'zip', zipBase64: buildStoredZip(extPkg.artifacts).toString('base64') },
      }, id);
      expect(okZip.status).toBe(200);
      expect(h.store.get(id)?.state.document.history.acceptances).toHaveLength(beforeAcceptances + 1);
    } finally { await h.close(); }
  });

  it('rejects >512 KiB ZIP and multi-byte UTF-8 manifest payloads with 413 before acquiring a worker slot', async () => {
    const h = dHarness();
    try {
      const startDto = await h.accepted('/api/practice/sessions', request('d-review', 'reviewer'));
      const id = startDto.session.sessionId;
      const baselineRes = await h.act(startDto, 'baseline') as PracticeSessionDTO & { baseline: { id: string } };
      const baselineId = baselineRes.baseline.id;
      const beforeAcceptances = baselineRes.document.history.acceptances.length;
      const opsBefore = [...h.operations];
      const basePayload = {
        expectedRevision: baselineRes.session.revision,
        expectedEpoch: baselineRes.session.epoch,
        baselineId,
        audience: 'external_review',
        actorRole: 'sponsor',
        actorRef: 'synthetic-sponsor',
        sourceRef: 'synthetic-review',
        disposition: 'accepted',
        conditions: [],
      };

      const oversizedZip = Buffer.alloc(512 * 1024 + 1, 0x61).toString('base64');
      expect(oversizedZip.length).toBeLessThan(LIMITS.bodyBytes);
      const zipRes = await h.call(`/api/practice/sessions/${id}/acceptance`, {
        ...basePayload,
        packageVerification: { kind: 'zip', zipBase64: oversizedZip },
      }, id);
      expect(zipRes).toMatchObject({ status: 413, body: { error: 'verification_file_too_large' } });

      const multibyteManifest = 'é'.repeat(300_000);
      expect(multibyteManifest.length).toBeLessThan(512 * 1024);
      expect(Buffer.byteLength(multibyteManifest, 'utf8')).toBe(600_000);
      const manifestRes = await h.call(`/api/practice/sessions/${id}/acceptance`, {
        ...basePayload,
        packageVerification: { kind: 'manifest', manifestJson: multibyteManifest },
      }, id);
      expect(manifestRes).toMatchObject({ status: 413, body: { error: 'verification_file_too_large' } });

      expect(h.operations).toEqual(opsBefore);
      expect(h.store.get(id)?.state.document.history.acceptances).toHaveLength(beforeAcceptances);
      const extPkg = await h.act(baselineRes, 'packages', { baselineId, audience: 'external_review' });
      expect(extPkg.session.revision).toBe(baselineRes.session.revision);
    } finally { await h.close(); }
  });
});

type Body = Record<string, any>;
let baseRepository: ScenarioRepository; let scenario: Scenario;
beforeAll(() => { baseRepository = loadScenarioRepository(); scenario = baseRepository.get('order-to-cash-discovery', 1) as Scenario; });

/** A repository whose single scenario is a modified copy (for command-gate tests); validation is not re-run. */
const withScenario = (change: (s: Scenario) => void): ScenarioRepository => { const copy = structuredClone(scenario) as Scenario; change(copy); return { get: (id, v) => (id === copy.id && v === copy.version ? copy : undefined), latest: id => (id === copy.id ? copy : undefined), list: () => [copy] }; };

function harness(repository: ScenarioRepository = baseRepository, concurrent = false) {
  let now = 5_000_000; const store = new PracticeStore(() => now); const runner = new HoldableRunner(() => repository, concurrent);
  const api = createPracticeApi({ store, runner, repository, authoring: counterDeps(0xd1000001, T_LEARNER), now: () => new Date(now).toISOString() });
  const call = (method: string, path: string, sessionId?: string, body?: unknown) => api.handle({ method, path, sessionId, body });
  const start = async (): Promise<Body> => { const r = await call('POST', '/api/practice/sessions', undefined, { scenarioId: scenario.id, path: 'discovery' }); expect(r.status).toBe(200); return r.body as Body; };
  const route = (id: string, action?: string) => `/api/practice/sessions/${id}${action ? `/${action}` : ''}`;
  const get = async (id: string) => (await call('GET', route(id), id)) as { status: number; body: Body };
  const post = async (id: string, action: string, body: unknown) => (await call('POST', route(id, action), id, body)) as { status: number; body: Body };
  const guards = async (id: string) => { const s = (await get(id)).body.session; return { expectedRevision: s.revision, expectedEpoch: s.epoch }; };
  const act = async (id: string, action: string, extra: Body = {}) => post(id, action, { ...(await guards(id)), ...extra });
  const editOk = async (id: string, edit: Body) => { const r = await act(id, 'edit', { edit }); expect(r.status).toBe(200); return r.body; };
  return { store, runner, api, call, start, get, post, guards, act, editOk, route, advance: (ms: number) => { now += ms; }, now: () => now };
}
const purpose = { op: 'set_context', patch: { purpose: 'Confirm order flow', currentProcess: 'Vendor connector and monthly reconciliation' } };
const noText = (value: unknown, ...forbidden: string[]) => { const text = JSON.stringify(value); for (const f of forbidden) expect(text).not.toContain(f); };

describe('catalog and session creation', () => {
  it('serves a bounded public catalog without answer keys or solutions', async () => {
    const h = harness(); const r = await h.call('GET', '/api/practice/catalog');
    expect(r.status).toBe(200); expect((r.body as Body).scenarios).toEqual([{ id: scenario.id, version: 1, title: scenario.title, synopsis: scenario.synopsis, path: 'discovery', tasks: scenario.tasks.map(t => ({ id: t.id, title: t.title })) }]);
    noText(r.body, 'correctChoiceId', scenario.tasks[0].solution[0]);
  });
  it('starts exactly {scenarioId, path}; wrong path, unknown scenario, extra keys and other routes are refused', async () => {
    const h = harness();
    for (const body of [{ scenarioId: scenario.id, path: 'technical' }, { scenarioId: 'unknown-scenario', path: 'discovery' }]) expect(await h.call('POST', '/api/practice/sessions', undefined, body)).toMatchObject({ status: 422, body: { error: 'unknown_scenario' } });
    for (const body of [{ scenarioId: scenario.id, path: 'discovery', version: 1 }, { scenarioId: scenario.id }, {}, { restore: 1 }, { create: { title: 't' } }, { importRaw: '{}' }, null]) expect(await h.call('POST', '/api/practice/sessions', undefined, body)).toMatchObject({ status: 422, body: { error: 'invalid_body' } });
    for (const [method, path] of [['GET', '/api/practice/sessions'], ['POST', '/api/practice/catalog'], ['GET', '/api/practice/import/analyze'], ['POST', '/api/workbench/sessions'], ['GET', '/api/practice/sessions/abc']]) expect((await h.call(method, path)).status).toBe(404);
    const dto = await h.start();
    expect(dto.session).toMatchObject({ scenarioId: scenario.id, scenarioVersion: 1, path: 'discovery', epoch: 0, evidenceGen: 0, dirty: false, restored: false, revision: scenario.startDocument.revision.number });
    expect(dto.lesson.tasks).toHaveLength(6); noText(dto.lesson, 'correctChoiceId', '"solution"'); expect(dto.readiness.stages.business_review_ready.status).toBe('blocked');
  });
  it('refuses a fifth session at capacity without changing any session', async () => {
    const h = harness(); const ids = []; for (let i = 0; i < 4; i++) ids.push((await h.start()).session.sessionId);
    expect(await h.call('POST', '/api/practice/sessions', undefined, { scenarioId: scenario.id, path: 'discovery' })).toMatchObject({ status: 429, body: { error: 'session_capacity', message: ERROR_MESSAGES.session_capacity } });
    for (const id of ids) expect((await h.get(id)).status).toBe(200);
  });
});

describe('session credentials, passive reads and renewal', () => {
  it('retains capacity and returns a sanitized error if release cannot confirm termination', async () => {
    const h = harness(); const id = (await h.start()).session.sessionId; const session = h.store.get(id)!;
    session.onReclaim = async () => { throw new Error('private termination detail'); };
    const result = await h.post(id, 'release', {});
    expect(result).toMatchObject({ status: 422, body: { error: 'compute_crashed', message: COMPUTE_MESSAGES.compute_crashed } });
    noText(result, 'private termination detail'); expect(h.store.size).toBe(1); expect((await h.get(id)).status).toBe(404);
    session.onReclaim = async () => {}; h.advance(LIMITS.idleMs + 1);
    expect(await h.store.sweep()).toEqual({ reclaimedIds: [id], failedIds: [] }); expect(h.store.size).toBe(0);
  });
  it('path/header mismatch is 403; a matching unknown ID is 404; GET is passive; failed requests never renew', async () => {
    const h = harness(); const a = (await h.start()).session.sessionId; const b = (await h.start()).session.sessionId;
    expect((await h.call('GET', h.route(a), b)).status).toBe(403); expect((await h.call('GET', h.route(a))).status).toBe(403);
    const ghost = 'f'.repeat(64); expect((await h.call('GET', h.route(ghost), ghost)).status).toBe(404);
    expect((await h.call('GET', h.route(a, 'baseline'), a)).status).toBe(404); expect((await h.post(a, 'unknown-action', {})).status).toBe(404);
    h.advance(29 * 60_000); expect((await h.get(a)).status).toBe(200); // passive read: no renewal
    expect((await h.act(b, 'answers', { taskId: 'record-purpose', answers: correctAnswers(scenario, 'record-purpose') })).status).toBe(200); // accepted activity on b at 29 minutes
    expect((await h.post(a, 'edit', { expectedRevision: 1, expectedEpoch: 0, edit: purpose })).status).toBe(409); // stale guard: rejected, no renewal
    expect((await h.post(a, 'report', { expectedRevision: (await h.guards(a)).expectedRevision, expectedEpoch: 0 })).status).toBe(200); // report: no renewal
    h.advance(2 * 60_000); expect(await h.get(a)).toMatchObject({ status: 404, body: { error: 'unknown_session', message: ERROR_MESSAGES.unknown_session } });
    h.advance(20 * 60_000); expect((await h.get(b)).status).toBe(200); // 51 minutes after start, 22 after its accepted activity
  });
  it('keep-working renews with a strict empty body; release frees the session and later requests are 404', async () => {
    const h = harness(); const id = (await h.start()).session.sessionId;
    h.advance(28 * 60_000); expect((await h.post(id, 'keep-working', { extra: 1 })).status).toBe(422);
    expect((await h.post(id, 'keep-working', {})).status).toBe(200); h.advance(28 * 60_000); expect((await h.get(id)).status).toBe(200);
    expect((await h.post(id, 'release', { expectedRevision: 1 })).status).toBe(422);
    expect(await h.post(id, 'release', {})).toMatchObject({ status: 200, body: { ok: true, released: true } });
    expect((await h.get(id)).status).toBe(404); expect((await h.post(id, 'keep-working', {})).status).toBe(404);
  });
});

describe('idle-time renewal and the idle deadline (Codex Task 3 checkpoint P2 findings)', () => {
  const answers = () => correctAnswers(scenario, 'record-purpose');
  it('a check that fails before or during compute with unchanged answers never renews; accepted changed answers and successful checks do', async () => {
    const h = harness(); const id = (await h.start()).session.sessionId; const s = h.store.get(id)!;
    h.advance(29 * 60_000); const created = s.lastActivity;
    const occupied = h.runner.acquire('someone-else')!; // the one slot is busy
    expect(await h.act(id, 'check', { taskId: 'record-purpose', answers: { choices: {} } })).toMatchObject({ status: 409, body: { reason: 'compute_busy' } });
    expect(s.state.epoch).toBe(0); expect(s.lastActivity).toBe(created);
    occupied.release();
    for (const code of ['compute_timeout', 'compute_crashed'] as const) {
      h.runner.failNext('assess', code);
      expect((await h.act(id, 'check', { taskId: 'record-purpose', answers: { choices: {} } })).body).toMatchObject({ error: 'check_failed', reason: code });
      expect(s.lastActivity).toBe(created);
    }
    expect((await h.act(id, 'answers', { taskId: 'record-purpose', answers: { choices: {} } })).status).toBe(200); expect(s.lastActivity).toBe(created); // an unchanged answer update is not activity
    expect((await h.act(id, 'task', { taskId: 'record-purpose' })).status).toBe(200); expect(s.lastActivity).toBe(created); // reselect is a no-op
    const occupiedAgain = h.runner.acquire('someone-else')!;
    expect((await h.act(id, 'check', { taskId: 'record-purpose', answers: answers() })).body.reason).toBe('compute_busy');
    expect(s.lastActivity).toBe(h.now()); expect(s.state.progress.tasks['record-purpose'].answers).toEqual(answers()); // separately accepted answers remain real activity
    occupiedAgain.release(); h.advance(60_000);
    expect((await h.act(id, 'check', { taskId: 'record-purpose', answers: answers() })).status).toBe(200); expect(s.lastActivity).toBe(h.now());
  });
  it.each([
    ['check-all', 'assess_all', {}],
    ['check', 'assess', { taskId: 'record-purpose', answers: { choices: {} } }],
  ] as const)('a held %s result crossing the idle deadline (no sweep or read) returns 404, commits nothing and reclaims the session', async (action, op, extra) => {
    const h = harness(); const id = (await h.start()).session.sessionId; const s = h.store.get(id)!;
    h.advance(LIMITS.idleMs - 1000);
    const hold = h.runner.hold(op);
    const pending = h.act(id, action, extra); await hold.started;
    h.advance(2000); hold.release();
    expect(await pending).toMatchObject({ status: 404, body: { error: 'unknown_session' } });
    expect(s.state.progress.tasks).toEqual({}); expect(s.released).toBe(true);
    for (let i = 0; i < 5 && h.store.size; i++) await new Promise(r => setImmediate(r));
    expect(h.store.size).toBe(0); expect(h.runner.busy).toBe(false);
  });
  it('a held package result crossing the idle deadline installs no evidence', async () => {
    const h = harness(); const id = (await h.start()).session.sessionId;
    const baselineId = (await h.act(id, 'baseline', {})).body.baseline.id; const s = h.store.get(id)!;
    h.advance(LIMITS.idleMs - 1000);
    const hold = h.runner.hold('generate_package');
    const pending = h.act(id, 'packages', { baselineId, audience: 'external_review' }); await hold.started;
    h.advance(2000); hold.release();
    expect((await pending).status).toBe(404); expect(s.lastPackage).toBeUndefined(); expect(s.evidenceGen).toBe(0);
  });
});

describe('strict bodies, guards and the central command gate', () => {
  it.each([
    ['edit', { edit: purpose }], ['baseline', {}], ['task', { taskId: 'resolve-ownership' }], ['answers', { taskId: 'record-purpose', answers: { choices: {} } }],
    ['check', { taskId: 'record-purpose', answers: { choices: {} } }], ['check-all', {}], ['hint', { taskId: 'record-purpose' }], ['reveal', { taskId: 'record-purpose' }],
    ['reset', { mode: 'task', confirm: true }], ['save', {}], ['report', {}],
  ])('%s: unknown keys and missing guards are 422 before any change; stale revision/epoch are 409', async (action, extra) => {
    const h = harness(); const id = (await h.start()).session.sessionId; const g = await h.guards(id);
    const before = JSON.stringify((await h.get(id)).body);
    expect(await h.post(id, action, { ...g, ...extra, unexpected: 'SENTINEL-KEY' })).toMatchObject({ status: 422, body: { error: 'invalid_body' } });
    expect((await h.post(id, action, { ...extra })).status).toBe(422);
    expect(await h.post(id, action, { ...g, ...extra, expectedRevision: g.expectedRevision + 5 })).toMatchObject({ status: 409, body: { error: 'stale_revision' } });
    expect(await h.post(id, action, { ...g, ...extra, expectedEpoch: g.expectedEpoch + 5 })).toMatchObject({ status: 409, body: { error: 'stale_epoch' } });
    expect(JSON.stringify((await h.get(id)).body)).toBe(before);
  });
  it('answers and checks accept only the task own question and choice IDs, and unknown tasks', async () => {
    const h = harness(); const id = (await h.start()).session.sessionId;
    for (const answers of [{ choices: { 'purpose-effect': 'still-unknown' } }, { choices: { 'unanswered-meaning': 'still-unknown' } }, { choices: { 'ghost-question': 'clears-finding' } }]) {
      expect(await h.act(id, 'answers', { taskId: 'record-purpose', answers })).toMatchObject({ status: 422, body: { error: 'invalid_body' } });
      expect((await h.act(id, 'check', { taskId: 'record-purpose', answers })).status).toBe(422);
    }
    expect(await h.act(id, 'answers', { taskId: 'ghost-task', answers: { choices: {} } })).toMatchObject({ status: 422, body: { error: 'unknown_task' } });
    expect((await h.act(id, 'answers', { taskId: 'record-purpose', answers: { choices: {}, reflection: 'r'.repeat(LIMITS.reflectionChars + 1) } })).status).toBe(422);
    expect((await h.get(id)).body.session.epoch).toBe(0);
  });
  it('requires the edit command for every edit even when the op itself is allowed', async () => {
    const h = harness(withScenario(s => { (s.visible as { commands: string[] }).commands = ['questionBank', 'baseline', 'packages']; }));
    const id = (await h.start()).session.sessionId;
    expect(await h.act(id, 'edit', { edit: purpose })).toMatchObject({ status: 403, body: { error: 'command_unavailable' } });
    expect((await h.get(id)).body.document.context.purpose).toBe('');
  });
  it.each([['questionBank', 'question-bank', 'GET'], ['baseline', 'baseline', 'POST'], ['packages', 'packages', 'POST'], ['testMappings', 'test-mappings', 'POST']])('gates %s individually', async (command, action, method) => {
    const allowed = ['edit', 'questionBank', 'baseline', 'packages', 'testMappings'];
    const h = harness(withScenario(s => { (s.visible as { commands: string[] }).commands = allowed.filter(c => c !== command); }));
    const id = (await h.start()).session.sessionId;
    const body = action === 'packages' ? { baselineId: 'bl_00000001', audience: 'external_review' } : action === 'test-mappings' ? { mappingIds: [scenario.startDocument.technical.mappings[0].id] } : {};
    const r = method === 'GET' ? await h.call('GET', h.route(id, action), id) : await h.act(id, action, body);
    expect(r).toMatchObject({ status: 403, body: { error: 'command_unavailable' } });
  });
  it('the bundled discovery scenario rejects technical commands and non-allowlisted operations; the bank is static', async () => {
    const h = harness(); const id = (await h.start()).session.sessionId;
    expect((await h.act(id, 'test-mappings', { mappingIds: [scenario.startDocument.technical.mappings[0].id] })).status).toBe(403);
    for (const edit of [{ op: 'set_profile', profile: 'business_only' }, { op: 'set_technical_fields', patch: { operatingNotes: 'x' } }, { op: 'supersede_decision', decisionId: 'dec_00000001', decision: { statement: 's', rationale: 'r', responsibleRole: 'x' } }, { op: 'teleport' }, { patch: {} }]) expect((await h.act(id, 'edit', { edit })).status).toBe(403);
    for (const action of ['acceptance', 'v1-projection', 'import', 'analyze', 'apply']) expect((await h.act(id, action, {})).status).toBe(404);
    const bank = await h.call('GET', h.route(id, 'question-bank'), id); expect(bank).toEqual({ status: 200, body: { ok: true, questions: QUESTIONNAIRE } });
    expect((await h.get(id)).body.session.epoch).toBe(0);
  });
});

describe('edits', () => {
  it('an accepted edit advances revision and epoch, marks dirty and renews; rejections return fixed reasons only', async () => {
    const h = harness(); const id = (await h.start()).session.sessionId;
    h.advance(20 * 60_000); const edited = await h.editOk(id, purpose);
    expect(edited.session).toMatchObject({ revision: scenario.startDocument.revision.number + 1, epoch: 1, dirty: true, expiresInMs: LIMITS.idleMs });
    const invariant = await h.act(id, 'edit', { edit: { op: 'update_record', type: 'response', id: scenario.startDocument.discovery.responses[0].id, patch: { text: 'REWRITTEN-SENTINEL' } } });
    expect(invariant).toMatchObject({ status: 422, body: { error: 'edit_rejected', reason: 'scenario_invariant', message: EDIT_REASONS.scenario_invariant } }); noText(invariant, 'REWRITTEN-SENTINEL');
    const live = await h.act(id, 'edit', { edit: { op: 'delete_record', type: 'deliverable', id: scenario.startDocument.delivery.deliverables[0].id } });
    expect(live).toMatchObject({ status: 422, body: { reason: 'live_references', message: EDIT_REASONS.live_references } }); noText(live, 'del_', 'live reference(s)');
    const reason = await h.act(id, 'edit', { edit: { op: 'retire_record', type: 'exclusion', id: scenario.startDocument.scope.exclusions[0].id, reason: ' ' } });
    expect(reason).toMatchObject({ status: 422, body: { reason: 'reason_required' } });
    const fields = await h.act(id, 'edit', { edit: { op: 'add_record', type: 'response', record: { text: 'FIELD-SENTINEL', unknownKey: 1 } } });
    expect(fields).toMatchObject({ status: 422, body: { reason: 'invalid_fields' } }); noText(fields, 'FIELD-SENTINEL', 'unknownKey');
    expect((await h.get(id)).body.session).toMatchObject({ revision: scenario.startDocument.revision.number + 1, epoch: 1 });
  });
});

describe('held compute: stale results never commit', () => {
  const setup = async (repository?: ScenarioRepository) => { const h = harness(repository); const id = (await h.start()).session.sessionId; return { h, id }; };
  const attempts = async (h: ReturnType<typeof harness>, id: string, taskId = 'record-purpose') => (await h.get(id)).body.lesson.progress.find((p: Body) => p.taskId === taskId).totalAttempts;
  it('does not publish a held assessment after its transport aborts', async () => {
    const { h, id } = await setup(); await h.editOk(id, purpose);
    const hold = h.runner.hold('assess'); const controller = new AbortController();
    const pending = h.api.handle({ method: 'POST', path: h.route(id, 'check'), sessionId: id, signal: controller.signal, body: { ...(await h.guards(id)), taskId: 'record-purpose', answers: correctAnswers(scenario, 'record-purpose') } });
    await hold.started; controller.abort(); hold.release();
    expect((await pending).status).toBe(499); expect(await attempts(h, id)).toBe(0); expect(h.runner.busy).toBe(false);
  });
  it.each([
    ['an edit', async (h: ReturnType<typeof harness>, id: string) => { await h.editOk(id, { op: 'set_context', patch: { title: 'Changed' } }); }],
    ['a task switch', async (h: ReturnType<typeof harness>, id: string) => {
      expect(await h.act(id, 'task', { taskId: 'resolve-ownership' })).toMatchObject({
        status: 200, body: { lesson: { currentTaskId: 'resolve-ownership' } },
      });
    }],
    ['a hint', async (h: ReturnType<typeof harness>, id: string) => { expect((await h.act(id, 'hint', { taskId: 'record-purpose' })).status).toBe(200); }],
    ['a task reset', async (h: ReturnType<typeof harness>, id: string) => { expect((await h.act(id, 'reset', { mode: 'task', confirm: true })).status).toBe(200); }],
    ['different accepted answers', async (h: ReturnType<typeof harness>, id: string) => { expect((await h.act(id, 'answers', { taskId: 'record-purpose', answers: wrongAnswers(scenario, 'record-purpose') })).status).toBe(200); }],
  ])('a check held across %s returns check_failed/superseded and records no attempt', async (_name, interfere) => {
    const { h, id } = await setup(); await h.editOk(id, purpose);
    const hold = h.runner.hold('assess');
    const pending = h.act(id, 'check', { taskId: 'record-purpose', answers: correctAnswers(scenario, 'record-purpose') });
    await hold.started; await interfere(h, id); hold.release();
    expect(await pending).toMatchObject({ status: 409, body: { error: 'check_failed', reason: 'superseded' } });
    expect(await attempts(h, id)).toBe(0);
  });
  it('a check held across release or expiry returns 404 and publishes nothing', async () => {
    for (const reclaim of ['release', 'expiry'] as const) {
      const { h, id } = await setup(); await h.editOk(id, purpose); const session = h.store.get(id)!;
      const hold = h.runner.hold('assess');
      const pending = h.act(id, 'check', { taskId: 'record-purpose', answers: correctAnswers(scenario, 'record-purpose') });
      await hold.started;
      if (reclaim === 'release') expect((await h.post(id, 'release', {})).status).toBe(200); else { h.advance(LIMITS.idleMs + 1); await h.store.sweep(); }
      hold.release();
      expect((await pending).status).toBe(404); expect(session.state.progress.tasks).toEqual({}); expect(session.latestAssessment).toBeUndefined(); expect(h.runner.busy).toBe(false);
    }
  });
  it('a same-input second check is busy and does not invalidate the accepted first check', async () => {
    const { h, id } = await setup(); await h.editOk(id, purpose); const answers = correctAnswers(scenario, 'record-purpose');
    const hold = h.runner.hold('assess');
    const first = h.act(id, 'check', { taskId: 'record-purpose', answers }); await hold.started;
    const second = await h.act(id, 'check', { taskId: 'record-purpose', answers });
    expect(second).toMatchObject({ status: 409, body: { error: 'check_failed', reason: 'compute_busy', message: COMPUTE_MESSAGES.compute_busy } });
    hold.release(); const done = await first;
    expect(done).toMatchObject({ status: 200, body: { assessment: { passed: true } } }); expect(done.body.lesson.progress[0]).toMatchObject({ current: 'passed', totalAttempts: 1 });
  });
  it('a second check with different answers commits those answers (busy) and stales the first', async () => {
    const { h, id } = await setup(); await h.editOk(id, purpose);
    const hold = h.runner.hold('assess');
    const first = h.act(id, 'check', { taskId: 'record-purpose', answers: correctAnswers(scenario, 'record-purpose') }); await hold.started;
    expect((await h.act(id, 'check', { taskId: 'record-purpose', answers: wrongAnswers(scenario, 'record-purpose') })).body.reason).toBe('compute_busy');
    hold.release(); expect((await first).body.reason).toBe('superseded');
    expect((await h.get(id)).body.lesson.progress[0].answers).toEqual(wrongAnswers(scenario, 'record-purpose'));
  });
  it('freshness beyond the single slot (concurrent runner double): evidence replaced while a check is held supersedes it', async () => {
    const h = harness(baseRepository, true); const id = (await h.start()).session.sessionId;
    for (const t of ['record-purpose', 'resolve-ownership', 'commercial-disposition']) for (const cmd of solutionEdits(t)) await h.editOk(id, cmd);
    const baselineId = (await h.act(id, 'baseline', {})).body.baseline.id;
    const hold = h.runner.hold('assess');
    const held = h.act(id, 'check', { taskId: 'baseline-and-export', answers: correctAnswers(scenario, 'baseline-and-export') }); await hold.started;
    const epoch = h.store.get(id)!.state.epoch;
    expect((await h.act(id, 'packages', { baselineId, audience: 'external_review' })).status).toBe(200); // evidence generation advances, the epoch does not
    expect(h.store.get(id)!.state.epoch).toBe(epoch);
    hold.release(); expect(await held).toMatchObject({ status: 409, body: { reason: 'superseded' } });
    expect((await h.get(id)).body.lesson.progress[5].totalAttempts).toBe(0);
  });
  it('freshness beyond the single slot (concurrent runner double): a newer check of the same class supersedes an older held one by ticket', async () => {
    const h = harness(baseRepository, true); const id = (await h.start()).session.sessionId; await h.editOk(id, purpose);
    const answers = correctAnswers(scenario, 'record-purpose'); await h.act(id, 'answers', { taskId: 'record-purpose', answers });
    const hold = h.runner.hold('assess');
    const older = h.act(id, 'check', { taskId: 'record-purpose', answers }); await hold.started;
    const newer = await h.act(id, 'check', { taskId: 'record-purpose', answers }); // same state: no epoch or evidence change
    expect(newer).toMatchObject({ status: 200, body: { assessment: { passed: true } } });
    hold.release(); expect(await older).toMatchObject({ status: 409, body: { reason: 'superseded' } });
    expect((await h.get(id)).body.lesson.progress[0].totalAttempts).toBe(1);
  });
  it('compute failure is distinct from not_met, records nothing and keeps prior evidence', async () => {
    const { h, id } = await setup();
    const notMet = await h.act(id, 'check', { taskId: 'record-purpose', answers: correctAnswers(scenario, 'record-purpose') });
    expect(notMet).toMatchObject({ status: 200, body: { assessment: { passed: false } } });
    h.runner.failNext('assess', 'compute_timeout');
    expect(await h.act(id, 'check', { taskId: 'record-purpose', answers: correctAnswers(scenario, 'record-purpose') })).toMatchObject({ status: 408, body: { error: 'check_failed', reason: 'compute_timeout', message: COMPUTE_MESSAGES.compute_timeout } });
    expect(await attempts(h, id)).toBe(1);
  });
  it('a package held across an edit, or failing, preserves previous evidence; success publishes artifacts with the envelope in one reply', async () => {
    const { h, id } = await setup();
    for (const t of ['record-purpose', 'resolve-ownership', 'commercial-disposition']) for (const cmd of solutionEdits(t)) await h.editOk(id, cmd);
    const baseline = await h.act(id, 'baseline', {}); expect(baseline.status).toBe(200); const baselineId = baseline.body.baseline.id;
    const ok = await h.act(id, 'packages', { baselineId, audience: 'external_review' });
    expect(Object.keys(ok.body).sort()).toEqual(['artifacts', 'audienceDigest', 'lesson', 'manifest', 'ok', 'session']);
    expect(ok.body.lesson.hasPackage).toBe(true); expect(ok.body.session.evidenceGen).toBe(1); expect(ok.body.session.dirty).toBe(true); // dirty from the preceding edits, not from evidence
    expect(Object.values(ok.body.artifacts as Record<string, string>).filter(t => t.includes('Synthetic practice'))).toHaveLength(4);
    const marker = h.store.get(id)!.lastPackage;
    const hold = h.runner.hold('generate_package');
    const pending = h.act(id, 'packages', { baselineId, audience: 'internal_full' }); await hold.started;
    await h.editOk(id, { op: 'set_interview_notes', text: 'later note' }); hold.release();
    expect(await pending).toMatchObject({ status: 409, body: { error: 'stale_epoch' } });
    expect(h.store.get(id)!.lastPackage).toEqual(marker);
    h.runner.failNext('generate_package', 'compute_crashed');
    expect(await h.act(id, 'packages', { baselineId, audience: 'internal_full' })).toMatchObject({ status: 422, body: { error: 'compute_crashed' } });
    expect(h.store.get(id)!.lastPackage).toEqual(marker);
    expect((await h.act(id, 'packages', { baselineId, audience: 'external_review', training: false })).status).toBe(422); // no client training field
    expect((await h.act(id, 'packages', { baselineId: 'bl_ffffffff', audience: 'external_review' })).status).toBe(422);
  });
  it('mapping evidence is rechecked after each worker stage (scenario that allows testMappings)', async () => {
    const h = harness(withScenario(s => { (s.visible as { commands: string[] }).commands = ['edit', 'testMappings']; }));
    const id = (await h.start()).session.sessionId; const target = scenario.startDocument.technical.objects[1].id;
    await h.editOk(id, { op: 'update_record', type: 'object', id: target, patch: { keyFields: ['tranid'] } }); // makes the contract projectable, so there are two stages
    const hold = h.runner.hold('validate_contract');
    const pending = h.act(id, 'test-mappings', { mappingIds: [scenario.startDocument.technical.mappings[0].id] }); await hold.started;
    expect(h.runner.calls).toEqual(['test_mappings', 'validate_contract']);
    await h.editOk(id, { op: 'set_context', patch: { title: 'x' } }); hold.release();
    expect((await pending).status).toBe(409); expect(h.store.get(id)!.technicalChecks).toEqual({});
    const done = await h.act(id, 'test-mappings', { mappingIds: [scenario.startDocument.technical.mappings[0].id] });
    expect(done.status).toBe(200); expect(Object.keys(h.store.get(id)!.technicalChecks)).toHaveLength(1);
  });
});

function solutionEdits(taskId: string): Body[] {
  const d = scenario.startDocument;
  switch (taskId) {
    case 'record-purpose': return [purpose];
    case 'resolve-ownership': return [{ op: 'resolve_contradiction', contradictionId: d.discovery.contradictions[0].id, decision: { statement: 'ERP owns it', rationale: 'Finance and IT confirm', responsibleRole: 'engagement_lead' }, affectedLinks: [] }];
    case 'commercial-disposition': return [{ op: 'set_delivery_fields', patch: { commercialInputs: { disposition: 'deferred' } } }];
    default: return [];
  }
}

describe('check-all, history, hints, reveal, navigation and reset', () => {
  it('check-all commits no attempts when a later task would overflow its counter', async () => {
    const h = harness(); const id = (await h.start()).session.sessionId; const session = h.store.get(id)!;
    const last = scenario.tasks[scenario.tasks.length - 1].id;
    session.state = { ...session.state, progress: { ...session.state.progress, tasks: { [last]: { answers: { choices: {} }, hintsUsed: 0, assisted: false, attempts: [], totalAttempts: LIMITS.counter } } } };
    const previous = structuredClone(session.state);
    expect(await h.act(id, 'check-all', {})).toMatchObject({ status: 422, body: { error: 'practice_budget_exceeded' } });
    expect(session.state).toEqual(previous); expect(session.latestAssessment).toBeUndefined();
  });
  it('check-all assesses one snapshot of stored answers and appends one atomic batch; a failure appends nothing', async () => {
    const h = harness(); const id = (await h.start()).session.sessionId;
    for (const t of scenario.tasks) await h.act(id, 'answers', { taskId: t.id, answers: correctAnswers(scenario, t.id) });
    h.runner.failNext('assess_all', 'compute_failed');
    expect((await h.act(id, 'check-all', {})).status).toBe(422); expect((await h.get(id)).body.lesson.progress.every((p: Body) => p.totalAttempts === 0)).toBe(true);
    const all = await h.act(id, 'check-all', {});
    expect(all.status).toBe(200); expect(all.body.assessments).toHaveLength(6);
    const revisions = new Set(all.body.lesson.progress.map((p: Body) => `${p.attempts[0].revision}:${p.attempts[0].epoch}:${p.attempts[0].coveredDigest}`)); expect(revisions.size).toBe(1);
    expect(all.body.document.revision.number).toBe(scenario.startDocument.revision.number); // no artifact or answer mutation
  });
  it('keeps five attempts per task with bounded totals through the API', async () => {
    const h = harness(); const id = (await h.start()).session.sessionId;
    for (let i = 0; i < 7; i++) expect((await h.act(id, 'check', { taskId: 'record-purpose', answers: { choices: {} } })).status).toBe(200);
    const p = (await h.get(id)).body.lesson.progress[0]; expect(p.totalAttempts).toBe(7); expect(p.attempts.map((a: Body) => a.attempt)).toEqual([3, 4, 5, 6, 7]);
  });
  it('hints are capped, reveal alone returns the solution and marks assisted, navigation preserves them', async () => {
    const h = harness(); const id = (await h.start()).session.sessionId; const task = findTask(scenario, 'record-purpose')!;
    for (let i = 0; i < 3; i++) expect((await h.act(id, 'hint', { taskId: task.id })).body.hint).toBe(task.hints[i]);
    const capped = await h.act(id, 'hint', { taskId: task.id }); expect(capped.body.hint).toBeNull(); expect(capped.body.session.epoch).toBe(3);
    const before = (await h.get(id)).body; noText(before, task.solution[0]);
    const revealed = await h.act(id, 'reveal', { taskId: task.id });
    expect(revealed.body.solution).toEqual({ taskId: task.id, steps: task.solution, answers: { 'purpose-effect': 'clears-finding' } }); expect(revealed.body.lesson.progress[0]).toMatchObject({ assisted: true, hintsUsed: 3 });
    await h.act(id, 'task', { taskId: 'resolve-ownership' }); await h.act(id, 'task', { taskId: task.id });
    expect((await h.get(id)).body.lesson.progress[0]).toMatchObject({ assisted: true, hintsUsed: 3, hints: task.hints });
    expect((await h.act(id, 'hint', { taskId: 'ghost-task' })).status).toBe(422);
  });
  it('navigation captures a checkpoint for a different task; reselect is a no-op; resets need explicit confirmation and never resurrect a pass', async () => {
    const h = harness(); const id = (await h.start()).session.sessionId;
    await h.editOk(id, purpose);
    const same = await h.act(id, 'task', { taskId: 'record-purpose' }); expect(same.body.session.epoch).toBe(1);
    const passed = await h.act(id, 'check', { taskId: 'record-purpose', answers: correctAnswers(scenario, 'record-purpose') }); expect(passed.body.lesson.progress[0].current).toBe('passed');
    const moved = await h.act(id, 'task', { taskId: 'resolve-ownership' }); expect(moved.body.lesson.currentTaskId).toBe('resolve-ownership');
    await h.editOk(id, solutionEdits('resolve-ownership')[0]);
    expect((await h.act(id, 'reset', { mode: 'task', confirm: false })).body.error).toBe('confirmation_required');
    expect((await h.act(id, 'reset', { mode: 'task' })).body.error).toBe('invalid_body');
    const reset = await h.act(id, 'reset', { mode: 'task', confirm: true });
    expect(reset.body.document.discovery.contradictions[0].state).toBe('open'); expect(reset.body.document.context.purpose).toBe(purpose.patch.purpose); // checkpoint captured on entering the task
    expect(reset.body.lesson.progress[0]).toMatchObject({ current: 'stale', totalAttempts: 1 }); // Reset invalidates the evidence generation.
    const course = await h.act(id, 'reset', { mode: 'course', confirm: true });
    expect(course.body.document).toEqual(scenario.startDocument); expect(course.body.lesson.currentTaskId).toBe('record-purpose'); expect(course.body.lesson.progress.every((p: Body) => p.totalAttempts === 0)).toBe(true);
    expect(course.body.session.evidenceGen).toBe(2);
  });
  it('keeps a pass on navigation, then stales it on a same-document task reset', async () => {
    const h = harness();
    const id = (await h.start()).session.sessionId;
    await h.editOk(id, purpose);
    const checked = await h.act(id, 'check', { taskId: 'record-purpose', answers: correctAnswers(scenario, 'record-purpose') });
    expect(checked.status).toBe(200);
    expect(checked.body.lesson.progress[0]).toMatchObject({ taskId: 'record-purpose', current: 'passed' });

    const moved = await h.act(id, 'task', { taskId: 'resolve-ownership' });
    expect(moved.status).toBe(200);
    expect(moved.body.lesson.currentTaskId).toBe('resolve-ownership');
    expect(moved.body.lesson.progress[0]).toMatchObject({ taskId: 'record-purpose', current: 'passed' });

    const reset = await h.act(id, 'reset', { mode: 'task', confirm: true });
    expect(reset.status).toBe(200);
    expect(reset.body.document).toEqual(checked.body.document);
    expect(reset.body.session.evidenceGen).toBe(checked.body.session.evidenceGen + 1);
    expect(reset.body.lesson.progress[0]).toMatchObject({ taskId: 'record-purpose', current: 'stale' });
  });
  it('rejects a mutation carrying the epoch from before a task switch', async () => {
    const h = harness();
    const id = (await h.start()).session.sessionId;
    const before = await h.guards(id);
    const moved = await h.act(id, 'task', { taskId: 'resolve-ownership' });
    expect(moved.status).toBe(200);
    expect(moved.body.session).toMatchObject({ revision: before.expectedRevision, epoch: before.expectedEpoch + 1 });
    expect(await h.post(id, 'edit', { ...before, edit: purpose })).toMatchObject({
      status: 409, body: { error: 'stale_epoch' },
    });
  });
  it('keeps the pass count on reveal and records assistance separately from attempt history', async () => {
    const h = harness();
    const id = (await h.start()).session.sessionId;
    const taskId = 'record-purpose';
    await h.editOk(id, purpose);
    const checked = await h.act(id, 'check', { taskId, answers: correctAnswers(scenario, taskId) });
    expect(checked.status).toBe(200);
    const passedCount = (body: Body) => body.lesson.progress.filter((task: Body) => task.current === 'passed').length;
    expect(passedCount(checked.body)).toBe(1);

    const revealed = await h.act(id, 'reveal', { taskId });
    expect(revealed.status).toBe(200);
    expect(revealed.body.lesson.progress[0]).toMatchObject({ taskId, current: 'passed', assisted: true });
    expect(passedCount(revealed.body)).toBe(passedCount(checked.body));

    const report = await h.act(id, 'report');
    expect(report.status).toBe(200);
    expect(JSON.parse(report.body.bytes).tasks[0]).toMatchObject({
      taskId, status: 'passed', assisted: true, history: [{ assisted: false }],
    });
  });
});

describe('save, report, dirty state and restore', () => {
  it('failed restore releases its reservation and preserves the old session', async () => {
    const h = harness(); const id = (await h.start()).session.sessionId;
    await h.editOk(id, purpose); const old = structuredClone((await h.get(id)).body);
    h.runner.failNext('parse_practice_file', 'compute_failed');
    expect(await h.call('POST', '/api/practice/sessions', undefined, { restore: '{}' })).toMatchObject({ status: 422, body: { error: 'compute_failed' } });
    expect(h.store.size).toBe(1); expect((await h.get(id)).body).toEqual(old);
    expect((await h.start()).session.sessionId).not.toBe(id);
  });
  it('save clears dirty and returns the practice file; report is guarded, mutates nothing and does not renew', async () => {
    const h = harness(); const id = (await h.start()).session.sessionId;
    await h.editOk(id, purpose); await h.act(id, 'answers', { taskId: 'record-purpose', answers: { ...correctAnswers(scenario, 'record-purpose'), reflection: 'REFLECTION-SENTINEL' } });
    const saved = await h.act(id, 'save', {});
    expect(saved.status).toBe(200); expect(saved.body.session.dirty).toBe(false); expect(saved.body.fileName).toMatch(/^order-to-cash-discovery-[a-f0-9]{12}\.squire-practice\.json$/); expect(saved.body.bytes).toContain('REFLECTION-SENTINEL');
    h.advance(10 * 60_000); const before = h.store.get(id)!.lastActivity;
    const report = await h.act(id, 'report', {});
    expect(report.status).toBe(200); expect(report.body.bytes).not.toContain('REFLECTION-SENTINEL'); expect(h.store.get(id)!.lastActivity).toBe(before); expect(report.body.session.dirty).toBe(false);
    const pkgFree = await h.act(id, 'check', { taskId: 'record-purpose', answers: correctAnswers(scenario, 'record-purpose') }); expect(pkgFree.body.session.dirty).toBe(true); // attempt history is persisted state
  });
  it('restores into a new session only after validation; failures release the reservation; the replacement counts toward capacity while pending', async () => {
    const h = harness(); for (let i = 0; i < 3; i++) await h.start();
    const solved = solveThrough(scenario, 'record-purpose');
    const raw = serializePracticeState(scenario, { ...initialState(scenario), document: solved.document, progress: { currentTaskId: 'record-purpose', tasks: { 'record-purpose': { answers: correctAnswers(scenario, 'record-purpose'), hintsUsed: 0, assisted: false, totalAttempts: 0, attempts: [] } } } }, T_LEARNER);
    expect(await h.call('POST', '/api/practice/sessions', undefined, { restore: '{"format":"squire-engagement","SENTINEL":1}' })).toMatchObject({ status: 422, body: { error: 'restore_rejected', code: 'wrong_format' } });
    const hold = h.runner.hold('parse_practice_file');
    const restoring = h.call('POST', '/api/practice/sessions', undefined, { restore: raw }); await hold.started;
    expect((await h.call('POST', '/api/practice/sessions', undefined, { scenarioId: scenario.id, path: 'discovery' })).status).toBe(429); // candidate reservation counts
    hold.release(); const restored = (await restoring) as { status: number; body: Body };
    expect(restored.status).toBe(200); expect(restored.body.session).toMatchObject({ restored: true, epoch: 0, evidenceGen: 0, dirty: false });
    expect(restored.body.assessment).toMatchObject({ taskId: 'record-purpose', passed: true }); // recomputed, not trusted
    expect(restored.body.lesson.progress[0].current).toBe('none'); // a fresh assessment is not an attempt
    expect((await h.call('POST', '/api/practice/sessions', undefined, { restore: raw })).status).toBe(429);
  });
});
