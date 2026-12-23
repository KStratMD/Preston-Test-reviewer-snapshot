import path from 'node:path';
import { EventEmitter } from 'node:events';
import { Worker } from 'node:worker_threads';
import { ComputeRunner } from '../../../../src/blueprint/workbench/compute';
import { generatePackage } from '../../../../src/blueprint/engagement/packages/generate';
import { LIMITS, type PracticeOperation } from '../../../../src/blueprint/practice/contracts';
import { assessTask } from '../../../../src/blueprint/practice/grader';
import { COMPUTE_MESSAGES, PracticeComputeError, PracticeRunner, type WorkerLike } from '../../../../src/blueprint/practice/runner';
import { loadScenarioRepository, type Scenario } from '../../../../src/blueprint/practice/scenario';
import { serializePracticeState } from '../../../../src/blueprint/practice/sessions';
import { buildMaximalState, correctAnswers, solveThrough, T_LEARNER } from './support';

const BUSY = path.resolve('tests/fixtures/blueprint-practice/busy-worker.cjs');
let scenario: Scenario;
beforeAll(() => { scenario = loadScenarioRepository().get('order-to-cash-discovery', 1) as Scenario; });
beforeEach(() => { jest.useRealTimers(); });
const ref = () => ({ scenarioId: scenario.id, scenarioVersion: scenario.version });
const run = async (runner: PracticeRunner, sessionId: string, operation: PracticeOperation, payload: unknown) => {
  const slot = runner.acquire(sessionId); if (!slot) throw new Error('busy');
  try { return await slot.run(operation, payload); } finally { slot.release(); }
};
const codeOf = async (promise: Promise<unknown>) => { try { await promise; return 'resolved'; } catch (error) { return error instanceof PracticeComputeError ? { code: error.code, status: error.status, message: error.message } : String(error); } };

describe('real practice worker', () => {
  it('assesses exactly as the pure grader does (parity), loading the reviewed scenario itself', async () => {
    const solved = solveThrough(scenario, 'resolve-ownership'); const runner = new PracticeRunner();
    for (const taskId of ['record-purpose', 'resolve-ownership', 'baseline-and-export']) {
      const answers = correctAnswers(scenario, taskId);
      expect(await run(runner, 's1', 'assess', { ...ref(), document: solved.document, taskId, answers, evidence: {} })).toEqual(JSON.parse(JSON.stringify(await assessTask(scenario, solved.document, taskId, answers, {}))));
    }
    expect(runner.busy).toBe(false);
  }, 60000);
  it('runs mapping operations with parity to the ordinary workbench worker', async () => {
    const doc = scenario.startDocument; const subset = { mappings: doc.technical.mappings.map(m => ({ id: m.id, fieldMappings: m.fieldMappings, goldenCases: [...m.goldenCases, { name: 'expected error', input: { fields: {}, metadata: {} }, expected: { error: 'Required' } }] })) };
    const practice = new PracticeRunner(); const ordinary = new ComputeRunner();
    expect(await run(practice, 's1', 'test_mappings', subset)).toEqual(await ordinary.run('s1', 'test_mappings', subset));
  }, 60000);
  it('validates a technical contract with parity to the ordinary worker', async () => {
    const contract = { systems: [{ id: 's', role: 'erp', vendor: 'v', authModel: 'a' }], integrationPaths: [], objects: [{ id: 'o', system: 's', apiObject: 'x', keyFields: ['k'] }], ownership: [], mappings: [{ id: 'm', sourceObject: 'o', targetObject: 'o', fieldMappings: [{ sourceField: 'a', targetField: 'b', transformationType: 'direct', isRequired: true }], goldenCases: [{ name: 'g', input: { fields: { a: 1 }, metadata: {} }, expected: { fields: { b: 1 } } }] }], risks: [], goals: [], backlog: [], blockers: [], outcomes: [], exceptions: [], adapterRequirements: [] };
    const practice = await run(new PracticeRunner(), 's1', 'validate_contract', { contract });
    expect(practice).toEqual(await new ComputeRunner().run('s1', 'validate_contract', { contract })); expect(practice).toMatchObject({ ok: false, issues: [expect.stringContaining('no ownership rule')] });
  }, 60000);
  it('parses, recomputes and generates packages for the maximum accepted shape within the 5-second deadline', async () => {
    const { state, evidence, baselineId, answers } = await buildMaximalState(scenario); const runner = new PracticeRunner();
    const raw = serializePracticeState(scenario, state, T_LEARNER);
    const parsed = await run(runner, 's1', 'parse_practice_file', { raw }) as { parsed: { ok: boolean }; assessment: { passed: boolean } };
    expect(parsed.parsed.ok).toBe(true); expect(parsed.assessment.passed).toBe(false); // restored: package evidence is never saved, so the final task needs regeneration
    // The saved history records success on every task. A read-only replay must still withhold the missing package proof.
    expect(parsed).toMatchObject({ verification: { checked: scenario.tasks.length - 1, passed: scenario.tasks.length - 1, recheck: 1 } });
    const all = await run(runner, 's1', 'assess_all', { ...ref(), document: state.document, answers, evidence }) as { passed: boolean }[];
    expect(all.map(a => a.passed)).toEqual(scenario.tasks.map(() => true));
    const pkg = await run(runner, 's1', 'generate_package', { ...ref(), document: state.document, baselineId, audience: 'internal_full', generatedAt: T_LEARNER, packageId: 'pkg_0123456789abcdef' }) as { artifacts: Record<string, string>; audienceDigest: string };
    const direct = generatePackage(state.document, baselineId, 'internal_full', { generatedAt: T_LEARNER, packageId: 'pkg_0123456789abcdef', training: true });
    expect(pkg.artifacts).toEqual(direct.artifacts); expect(pkg.audienceDigest).toBe(direct.audienceDigest);
    expect(Object.values(pkg.artifacts).filter(text => text.includes('Synthetic practice — not customer acceptance or runtime authority'))).toHaveLength(4); // training is host-owned
  }, 60000);
  it('fails closed with a fixed code for invalid input: no partial result, no submitted text', async () => {
    const runner = new PracticeRunner();
    const outcome = await codeOf(run(runner, 's1', 'assess', { ...ref(), document: scenario.startDocument, taskId: 'no-such-task-SENTINEL', answers: { choices: {} }, evidence: {} }));
    expect(outcome).toEqual({ code: 'compute_failed', status: 422, message: COMPUTE_MESSAGES.compute_failed });
    expect(await codeOf(run(runner, 's1', 'assess', { scenarioId: 'unknown-scenario', scenarioVersion: 1, document: scenario.startDocument, taskId: 'record-purpose', answers: { choices: {} }, evidence: {} }))).toMatchObject({ code: 'compute_failed' }); // no caller-selected scenario
    expect(await codeOf(run(runner, 's1', 'generate_package', { ...ref(), document: scenario.startDocument, baselineId: 'bl_ffffffff', audience: 'external_review', generatedAt: T_LEARNER, packageId: 'pkg_0123456789abcdef', training: false }))).toMatchObject({ code: 'compute_failed' }); // no client training switch
    expect(await codeOf(run(runner, 's1', 'nope' as PracticeOperation, {}))).toMatchObject({ code: 'compute_failed' });
    expect(runner.busy).toBe(false);
  }, 60000);
});

describe('slot, bounds, deadline and termination', () => {
  it('B16-Worker: default five-second deadline terminates before settlement and recovers', async () => {
    expect(LIMITS.workerDeadlineMs).toBe(5_000); // Independent frozen-contract value, not the elapsed threshold's source.
    const originalEmit = Worker.prototype.emit;
    const originalDescriptor = Object.getOwnPropertyDescriptor(Worker.prototype, 'emit');
    expect(jest.isMockFunction(originalEmit)).toBe(false);
    expect(typeof originalEmit).toBe('function');
    let emitOwner: object | null = Worker.prototype; let resolvedDescriptor = originalDescriptor;
    while (!resolvedDescriptor && emitOwner) {
      emitOwner = Object.getPrototypeOf(emitOwner);
      if (emitOwner) resolvedDescriptor = Object.getOwnPropertyDescriptor(emitOwner, 'emit');
    }
    expect(resolvedDescriptor && 'value' in resolvedDescriptor && resolvedDescriptor.value === originalEmit && resolvedDescriptor.writable).toBe(true);
    expect(originalDescriptor ? 'value' in originalDescriptor && originalDescriptor.value === originalEmit && originalDescriptor.configurable && originalDescriptor.writable : Object.isExtensible(Worker.prototype)).toBe(true);
    type Wake = { kind: 'ready' | 'settled' | 'diagnostic' | 'violation'; detail?: unknown };
    let readySignal!: (value: Wake) => void; let violationSignal!: (value: Wake) => void;
    const ready = new Promise<Wake>(resolve => { readySignal = resolve; });
    const invalid = new Promise<Wake>(resolve => { violationSignal = resolve; });
    const order: string[] = []; const violations: string[] = []; const observed = new Set<Worker>();
    const recoveryWorkers = new Set<Worker>();
    let recoveryExitCode: unknown;
    let exitedBeforeRecoveryShutdown: boolean | undefined;
    let phase: 'before' | 'first-launch' | 'first-running' | 'first-complete' | 'recovery' = 'before';
    let launchAt = 0; let readyAt: number | undefined; let exitAt: number | undefined; let settledAt: number | undefined;
    let firstWorker: Worker | undefined; let firstThreadId: number | undefined; let spawned = 0; let settled = false;
    let diagnosticTimer: ReturnType<typeof setTimeout> | undefined; let watchdogTimer: ReturnType<typeof setTimeout> | undefined;
    let restore: (() => void) | undefined; let readyDispatch = false; const armedDuringReady: unknown[] = [];
    let slot: ReturnType<PracticeRunner['acquire']>; let work: ReturnType<typeof codeOf> | undefined;
    const note = (detail: string) => { violations.push(detail); violationSignal({ kind: 'violation', detail }); };
    const runner = new PracticeRunner({ entry: BUSY, onEvent: event => {
      order.push(event); if (event === 'spawned' && phase !== 'recovery') spawned++;
    } }); // No deadline, launch, startup/shutdown, environment or createWorker override.
    try {
      const spy = jest.spyOn(Worker.prototype, 'emit'); const realSetTimeout = global.setTimeout;
      // Pass-through: records only the delays the runner arms while the first ready message is being dispatched.
      const timerSpy = jest.spyOn(global, 'setTimeout').mockImplementation(((...args: Parameters<typeof setTimeout>) => {
        if (readyDispatch) armedDuringReady.push(args[1]);
        return realSetTimeout(...args);
      }) as unknown as typeof setTimeout);
      restore = () => { try { spy.mockRestore(); } finally { timerSpy.mockRestore(); } };
      spy.mockImplementation(function (this: Worker, event: string | symbol, ...args: unknown[]): boolean {
        if (phase !== 'before' && phase !== 'recovery') {
          observed.add(this); if (observed.size !== 1) note('additional worker object before recovery');
          const message = args[0];
          if (event === 'message' && message && typeof message === 'object' && 'ready' in message && message.ready === true) {
            if (phase !== 'first-launch' || readyAt !== undefined || spawned !== 1 || settled || performance.now() < launchAt || this.threadId <= 0) note('invalid or duplicate first ready');
            else {
              // eslint-disable-next-line @typescript-eslint/no-this-alias -- the captured real Worker identity IS the observation
              firstWorker = this; firstThreadId = this.threadId; readyAt = performance.now(); phase = 'first-running'; readyDispatch = true;
              order.push('ready'); readySignal({ kind: 'ready' });
            }
          }
          if (firstWorker && this !== firstWorker) note('worker identity changed before recovery');
          if (this === firstWorker && this.threadId > 0 && this.threadId !== firstThreadId) note('first native worker ID changed');
          if (event === 'exit' && this === firstWorker) {
            if (exitAt !== undefined) note('duplicate first exit');
            exitAt = performance.now(); order.push('worker-exit');
          }
        }
        if (phase === 'recovery') {
          recoveryWorkers.add(this);
          if (observed.has(this)) note('first worker emitted during recovery');
          if (event === 'error') note('recovery worker error');
          const message = args[0];
          if (event === 'message' && message && typeof message === 'object' && 'ok' in message && message.ok === true) {
            order.push('recovery-result');
            // Sample before the runner resumes its await. Node can deliver the pending result while draining a natural exit.
            queueMicrotask(() => { exitedBeforeRecoveryShutdown = recoveryExitCode !== undefined; });
          }
          if (event === 'exit') { recoveryExitCode = args[0]; order.push('recovery-exit'); }
        }
        // Forward ALL events, receiver, arguments and result unchanged, including violations and recovery.
        try { return originalEmit.call(this, event, ...args); } finally { readyDispatch = false; }
      });
      try {
        slot = runner.acquire('default-owner'); if (!slot) throw new Error('owner slot unavailable');
        phase = 'first-launch'; launchAt = performance.now();
        work = codeOf(slot.run('assess', {})).then(outcome => { settled = true; settledAt = performance.now(); order.push('settled'); phase = 'first-complete'; return outcome; });
        const diagnostic = new Promise<Wake>(resolve => { diagnosticTimer = setTimeout(() => resolve({ kind: 'diagnostic', detail: 'no ready within 20000ms' }), 20_000); });
        const wake = await Promise.race([ready, invalid, work.then(outcome => ({ kind: 'settled' as const, detail: outcome })), diagnostic]);
        if (wake.kind !== 'ready') throw new Error(`First worker readiness refused: ${JSON.stringify(wake)}; events=${order.join(',')}`);
        expect(violations).toEqual([]); expect(observed.size).toBe(1);
        expect(settled).toBe(false); expect(runner.busy).toBe(true); expect(runner.acquire('contender-before-termination')).toBeUndefined();
        // The runner arms exactly one timer as the first ready message is handled: the default deadline, unscaled.
        expect(armedDuringReady).toEqual([5_000]);
        // Post-ready watchdog: a deadline that never fires reaches the reclamation in the finally blocks, not Jest's timeout.
        const watchdog = new Promise<'watchdog'>(resolve => { watchdogTimer = setTimeout(() => resolve('watchdog'), 20_000); });
        const outcome = await Promise.race([work, watchdog]);
        if (outcome === 'watchdog') throw new Error(`no settlement within 20000ms after ready; events=${order.join(',')}`);
        expect(outcome).toEqual({ code: 'compute_timeout', status: 408, message: COMPUTE_MESSAGES.compute_timeout });
        if (readyAt === undefined || settledAt === undefined || exitAt === undefined || firstThreadId === undefined) throw new Error('missing first-worker lifecycle timestamps');
        expect(firstThreadId).toBeGreaterThan(0); expect(violations).toEqual([]); expect(observed.size).toBe(1);
        expect(settledAt - readyAt).toBeGreaterThanOrEqual(5_000);
        expect(exitAt).toBeGreaterThanOrEqual(readyAt); expect(settledAt).toBeGreaterThanOrEqual(exitAt);
        expect(order).toEqual(['spawned', 'ready', 'worker-exit', 'terminated', 'settled']);
        expect(runner.busy).toBe(true); expect(runner.acquire('contender-before-release')).toBeUndefined();
        slot.release(); slot.release(); expect(order).toEqual(['spawned', 'ready', 'worker-exit', 'terminated', 'settled', 'released']); expect(runner.busy).toBe(false);
        const recoveryStart = order.length;
        phase = 'recovery';
        expect(await run(runner, 'default-recovery', 'assess', { recover: true })).toEqual({ recovered: true });
        expect(runner.busy).toBe(false);
        expect(violations).toEqual([]); expect(recoveryWorkers.size).toBe(1);
        expect(typeof exitedBeforeRecoveryShutdown).toBe('boolean');
        if (exitedBeforeRecoveryShutdown) expect(recoveryExitCode).toBe(0);
        expect(order.slice(recoveryStart)).toEqual(exitedBeforeRecoveryShutdown
          ? ['spawned', 'recovery-result', 'recovery-exit', 'released']
          : ['spawned', 'recovery-result', 'recovery-exit', 'terminated', 'released']);
        console.info(JSON.stringify({ control: 'B16-Worker default', defaultMs: LIMITS.workerDeadlineMs, readyToSettledMs: settledAt - readyAt, firstThreadId, order }));
      } finally {
        try { await runner.terminateFor('default-owner'); }
        finally {
          try { if (work) await work; }
          finally { try { slot?.release(); } finally { await runner.terminateFor('default-recovery'); } }
        }
      }
    } finally {
      try { if (diagnosticTimer) clearTimeout(diagnosticTimer); if (watchdogTimer) clearTimeout(watchdogTimer); }
      finally {
        try { restore?.(); }
        finally {
          expect(Worker.prototype.emit).toBe(originalEmit);
          expect(Object.getOwnPropertyDescriptor(Worker.prototype, 'emit')).toEqual(originalDescriptor);
        }
      }
    }
  }, 60000);
  it('one slot per launch: a second acquire is busy until release; release is idempotent', () => {
    const runner = new PracticeRunner(); const slot = runner.acquire('a');
    expect(slot).toBeDefined(); expect(runner.acquire('b')).toBeUndefined(); expect(runner.busy).toBe(true);
    slot!.release(); slot!.release(); expect(runner.busy).toBe(false); expect(runner.acquire('b')).toBeDefined();
  });
  it('rejects over-limit input before spawning and over-limit output without truncating it into success', async () => {
    const events: string[] = []; const runner = new PracticeRunner({ onEvent: e => events.push(e) });
    expect(await codeOf(run(runner, 's1', 'assess', { big: 'x'.repeat(1024 * 1024) }))).toMatchObject({ code: 'compute_too_large', status: 413 });
    expect(events).toEqual(['released']); // nothing spawned
    const tiny = new PracticeRunner({ outputLimit: 64 });
    expect(await codeOf(run(tiny, 's1', 'assess', { ...ref(), document: scenario.startDocument, taskId: 'record-purpose', answers: { choices: {} }, evidence: {} }))).toMatchObject({ code: 'compute_too_large' });
  }, 60000);
  it('times out a blocked worker at the deadline, terminates it before the run settles, and recovers', async () => {
    const events: string[] = []; const runner = new PracticeRunner({ entry: BUSY, deadlineMs: 500, onEvent: e => events.push(e) });
    const slot = runner.acquire('s1')!;
    expect(await codeOf(slot.run('assess', {}))).toEqual({ code: 'compute_timeout', status: 408, message: COMPUTE_MESSAGES.compute_timeout });
    expect(events).toEqual(['spawned', 'terminated']); expect(runner.busy).toBe(true); // still held by the caller until release
    slot.release(); expect(events).toEqual(['spawned', 'terminated', 'released']);
    expect(await run(runner, 's1', 'assess', { recover: true })).toEqual({ recovered: true });
  }, 30000);
  it('reports an uncaught worker exception as crashed', async () => {
    const runner = new PracticeRunner({ createWorker: (entry, data) => new (require('node:worker_threads').Worker)(BUSY, { workerData: { ...data, practiceTestMode: 'crash' }, stdout: true, stderr: true }) });
    expect(await codeOf(run(runner, 's1', 'assess', {}))).toMatchObject({ code: 'compute_crashed', status: 422 });
    expect(runner.busy).toBe(false);
  }, 30000);
  it('terminateFor the owning session stops the worker; a wrong session ID is a no-op', async () => {
    const runner = new PracticeRunner({ entry: BUSY, deadlineMs: 20000 });
    const slot = runner.acquire('owner')!; const work = codeOf(slot.run('assess', {}));
    await new Promise(r => setTimeout(r, 300));
    let settled = false; void work.then(() => { settled = true; });
    await runner.terminateFor('someone-else'); await new Promise(r => setTimeout(r, 500)); expect(settled).toBe(false); // the owning run is still blocked
    await runner.terminateFor('owner');
    expect(await work).toMatchObject({ code: 'compute_crashed' }); slot.release(); expect(runner.busy).toBe(false);
    const cancelled = runner.acquire('owner2')!; await runner.terminateFor('owner2');
    expect(await codeOf(cancelled.run('assess', {}))).toMatchObject({ code: 'compute_crashed' }); cancelled.release(); // a reclaimed slot never starts work
  }, 30000);
  it('lifecycle instrumentation (injected double, not an OS thread count): termination completes before the run settles', async () => {
    const order: string[] = []; let finishTerminate!: () => void;
    const double = Object.assign(new EventEmitter(), { stdout: null, stderr: null, terminate: () => { order.push('terminate-called'); return new Promise<void>(r => { finishTerminate = () => { order.push('terminate-finished'); double.emit('exit', 0); r(); }; }); } });
    const runner = new PracticeRunner({ createWorker: () => double as unknown as WorkerLike });
    const slot = runner.acquire('s1')!;
    const settled = slot.run('assess', {}).then(v => { order.push('settled'); return v; });
    double.emit('message', { ready: true }); double.emit('message', { ok: true, raw: JSON.stringify({ fine: true }) }); await new Promise(r => setImmediate(r));
    expect(order).toEqual(['terminate-called']); expect(runner.busy).toBe(true);
    finishTerminate(); expect(await settled).toEqual({ fine: true }); expect(order).toEqual(['terminate-called', 'terminate-finished', 'settled']);
    slot.release(); expect(runner.busy).toBe(false);
  });
  it('a failure message from the worker never forwards worker text', async () => {
    const double = Object.assign(new EventEmitter(), { stdout: null, stderr: null, terminate: () => { double.emit('exit', 0); return Promise.resolve(0); } });
    const runner = new PracticeRunner({ createWorker: () => double as unknown as WorkerLike }); const slot = runner.acquire('s1')!;
    const work = codeOf(slot.run('assess', {})); double.emit('message', { ready: true }); double.emit('message', { ok: false, error: 'SECRET-SENTINEL leaked', code: 'failed' });
    expect(JSON.stringify(await work)).not.toContain('SECRET'); slot.release();
  });
  it('startup timeout and failed termination retain the slot until exit', async () => {
    const double = Object.assign(new EventEmitter(), { stdout: null, stderr: null, terminate: () => Promise.reject(new Error('private detail')) });
    const runner = new PracticeRunner({ createWorker: () => double as unknown as WorkerLike, startupMs: 50, shutdownMs: 1000 });
    const slot = runner.acquire('s1')!;
    const work = codeOf(slot.run('assess', {}));
    expect(await work).toMatchObject({ code: 'compute_crashed', message: COMPUTE_MESSAGES.compute_crashed });
    slot.release(); expect(runner.busy).toBe(true); expect(runner.acquire('s2')).toBeUndefined();
    double.emit('exit', 1); expect(runner.busy).toBe(false); expect(runner.acquire('s2')).toBeDefined();
  }, 30000);
  it('reports a startup timeout after confirmed exit and does not release a running slot early', async () => {
    const double = Object.assign(new EventEmitter(), { stdout: null, stderr: null, terminate: () => { double.emit('exit', 1); return Promise.resolve(1); } });
    const runner = new PracticeRunner({ createWorker: () => double as unknown as WorkerLike, startupMs: 50 });
    const slot = runner.acquire('s1')!; const work = codeOf(slot.run('assess', {}));
    slot.release(); expect(runner.busy).toBe(true); expect(runner.acquire('s2')).toBeUndefined();
    expect(await work).toMatchObject({ code: 'compute_timeout' }); expect(runner.busy).toBe(false);
  }, 30000);
});
