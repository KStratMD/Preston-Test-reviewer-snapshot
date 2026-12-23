// Test double shared by the practice API and adapter suites: in-process compute with the practice worker's operation
// semantics, holdable per operation, with failure injection and an optional multi-slot mode. Never shipped.
import { generatePackage } from '../../../../src/blueprint/engagement/packages/generate';
import { verifyPackageForAcceptance } from '../../../../src/blueprint/engagement/packages/custody';
import { mappingDesignDigest } from '../../../../src/blueprint/engagement/readiness';
import type { PracticeOperation } from '../../../../src/blueprint/practice/contracts';
import { assessAll, assessTask } from '../../../../src/blueprint/practice/grader';
import { parsePracticeFile } from '../../../../src/blueprint/practice/practiceFile';
import { PracticeComputeError, type ComputeCode, type RunnerPort, type Slot } from '../../../../src/blueprint/practice/runner';
import { runSimulation } from '../../../../src/blueprint/practice/simulations';
import { generateLegacyExports } from '../../../../src/blueprint/practice/legacyExports';
import type { Scenario, ScenarioRepository } from '../../../../src/blueprint/practice/scenario';

type Body = Record<string, any>;
/** In-process compute with the worker's operation semantics, holdable per operation, with failure injection. Test double only. */
export class HoldableRunner implements RunnerPort {
  private held?: { sessionId: string; cancelled: boolean; wake?: () => void };
  private readonly holds = new Map<PracticeOperation, { started: () => void; gate: Promise<void> }>();
  private readonly failures = new Map<PracticeOperation, ComputeCode>();
  readonly calls: PracticeOperation[] = [];
  constructor(private readonly repository: () => ScenarioRepository, private readonly concurrent = false) {} // concurrent: a double with more than one slot, to exercise freshness checks the single real slot makes unreachable
  get busy() { return !!this.held; }
  hold(op: PracticeOperation) { let started!: () => void; let release!: () => void; const startedP = new Promise<void>(r => { started = r; }); const gate = new Promise<void>(r => { release = r; }); this.holds.set(op, { started, gate }); return { started: startedP, release: () => { this.holds.delete(op); release(); } }; }
  failNext(op: PracticeOperation, code: ComputeCode) { this.failures.set(op, code); }
  acquire(sessionId: string): Slot | undefined {
    if (this.held && !this.concurrent) return undefined;
    const held = { sessionId, cancelled: false as boolean, wake: undefined as undefined | (() => void) }; this.held = held; let released = false;
    const run = async (op: PracticeOperation, payload: unknown) => {
      this.calls.push(op); const input = JSON.parse(JSON.stringify(payload));
      const hold = this.holds.get(op); if (hold) { this.holds.delete(op); hold.started(); await Promise.race([hold.gate, new Promise<void>(r => { held.wake = r; })]); }
      if (held.cancelled) throw new PracticeComputeError('compute_crashed');
      const failure = this.failures.get(op); if (failure) { this.failures.delete(op); throw new PracticeComputeError(failure); }
      return this.compute(op, input);
    };
    return { sessionId, run, release: () => { if (!released) { released = true; if (this.held === held) this.held = undefined; } } };
  }
  async terminateFor(sessionId: string) { const held = this.held; if (held && held.sessionId === sessionId) { held.cancelled = true; held.wake?.(); } }
  private async compute(op: PracticeOperation, input: Body): Promise<unknown> {
    const repo = this.repository(); const sc = () => repo.get(input.scenarioId, input.scenarioVersion) as Scenario;
    switch (op) {
      case 'legacy_exports': return generateLegacyExports(input.document, input.generatedAt);
      case 'simulation': return runSimulation(input as never);
      case 'assess': return assessTask(sc(), input.document, input.taskId, input.answers, input.evidence);
      case 'assess_all': return assessAll(sc(), input.document, id => input.answers[id] ?? { choices: {} }, input.evidence);
      case 'parse_practice_file': { const parsed = parsePracticeFile(input.raw, repo); if (parsed.ok === false) return { parsed }; const s = repo.get(parsed.scenarioId, parsed.scenarioVersion) as Scenario; const current = parsed.state.progress.currentTaskId; return { parsed, assessment: await assessTask(s, parsed.state.document, current, parsed.state.progress.tasks[current]?.answers ?? { choices: {} }, {}) }; }
      case 'generate_package': { const p = generatePackage(input.document, input.baselineId, input.audience, { generatedAt: input.generatedAt, packageId: input.packageId, training: true }); return { artifacts: p.artifacts, manifest: p.manifest, audienceDigest: p.audienceDigest }; }
      case 'verify_package_acceptance': {
        const verified = await verifyPackageForAcceptance(input.document, input.baselineId, input.audience, input.packageVerification, { training: true });
        if (verified.ok === false) {
          return { ok: false, code: verified.code, ...(verified.actualAudience ? { actualAudience: verified.actualAudience } : {}), message: verified.message };
        }
        return {
          ok: true,
          audience: verified.manifest.audience,
          baselineRef: verified.manifest.baselineRef,
          audienceDigest: verified.audienceDigest,
          unverifiedManifestFields: verified.unverifiedManifestFields,
        };
      }
      case 'test_mappings': return Object.fromEntries(input.mappings.map((m: Body) => [m.id, { ok: true, issues: [], goldenPassed: m.goldenCases.length, goldenTotal: m.goldenCases.length, coveredDesignDigest: mappingDesignDigest(m as never) }]));
      case 'validate_contract': return { ok: true, issues: [], reasons: [] };
    }
  }
}
