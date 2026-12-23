// Guided-practice C: the practice worker. It loads the reviewed scenario itself from the host-owned directory by
// allowlisted ID/version, then runs one closed operation. Failures post a fixed code only: no exception text, submitted
// value or key path leaves the worker. Nothing is logged.
import { parentPort, workerData } from 'node:worker_threads';
import { z } from 'zod';
import { EngagementDocumentSchema } from '../engagement/document';
import { generatePackage } from '../engagement/packages/generate';
import { verifyPackageForAcceptance } from '../engagement/packages/custody';
import { projectToV1, roundTripCheck } from '../engagement/interchange/v1Projection';
import { Key, LIMITS, TaskAnswersSchema, type ParsePracticeResponse } from './contracts';
import { assessAll, assessTask, sessionChecks } from './grader';
import { parsePracticeFile } from './practiceFile';
import { loadScenarioRepository, validateScenarioInvariants, type Scenario } from './scenario';
import { testMappings, validateContract } from './practiceOperations';
import { SimulationRequestSchema, runSimulation } from './simulations';
import { generateLegacyExports, LEGACY_ARTIFACT_NAMES } from './legacyExports';
import { assertWorkerHeapBudget } from '../runtime/workerHeapPolicy';

const Marker = z.object({ baselineId: z.string(), audience: z.enum(['internal_full', 'external_review']), audienceDigest: z.string(), technicalEvidenceDigest: z.string().optional() }).strict();
const C1Evidence = z.object({ lastPackage: z.object({ baselineId: z.string(), audience: z.enum(['internal_full', 'external_review']), audienceDigest: z.string() }).strict().optional() }).strict();
const Check = z.object({ ok: z.boolean(), issues: z.array(z.string()), goldenPassed: z.number(), goldenTotal: z.number(), coveredDesignDigest: z.string() }).strict();
const Validation = z.object({ ok: z.boolean(), issues: z.array(z.string()), reasons: z.array(z.string()), coveredContractDigest: z.string() }).strict();
const Evidence = z.object({ legacyExport: z.object({ revision: z.number().int().min(1), coveredDigest: z.string().regex(/^[a-f0-9]{64}$/), inspected: z.array(z.enum(LEGACY_ARTIFACT_NAMES)).max(5) }).strict().optional(), lastPackage: Marker.optional(), packages: z.object({ internal_full: Marker.optional(), external_review: Marker.optional() }).strict().optional(), technicalChecks: z.record(z.string(), Check).optional(), contractValidation: Validation.optional(), restoredSession: z.boolean().optional(), simulations: z.record(z.string(), z.object({ activityId: z.string(), eventId: z.string(), outcomeId: z.string(), revision: z.number(), coveredDigest: z.string() }).strict()).optional() }).strict();
const Ref = { scenarioId: Key, scenarioVersion: z.number().int().min(1) };
const Assess = z.object({ ...Ref, document: z.unknown(), taskId: Key, answers: TaskAnswersSchema, evidence: Evidence }).strict();
const AssessAll = z.object({ ...Ref, document: z.unknown(), answers: z.record(Key, TaskAnswersSchema), evidence: Evidence }).strict();
const Package = z.object({ ...Ref, document: z.unknown(), baselineId: z.string().max(64), audience: z.enum(['internal_full', 'external_review']), generatedAt: z.string().max(40), packageId: z.string().regex(/^pkg_[a-f0-9]{16}$/), technicalChecks: z.record(z.string(), Check).optional(), contractValidation: Validation.optional() }).strict();
const PackageVerification = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('zip'), zipBase64: z.string() }).strict(),
  z.object({ kind: z.literal('manifest'), manifestJson: z.string() }).strict(),
]);
const VerifyPackageAcceptance = z.object({ ...Ref, document: z.unknown(), baselineId: z.string().max(64), audience: z.enum(['internal_full', 'external_review']), packageVerification: PackageVerification }).strict();
const Projection = z.object({ ...Ref, document: z.unknown() }).strict();
const LegacyExport = z.object({ ...Ref, document: z.unknown(), generatedAt: z.string().datetime() }).strict();
const Parse = z.object({ raw: z.string() }).strict();

function scenarioFor(ref: { scenarioId: string; scenarioVersion: number }): Scenario {
  const scenario = loadScenarioRepository(workerData.scenarioDir, { includeD2: workerData.includeD2 === true }).get(ref.scenarioId, ref.scenarioVersion);
  if (!scenario) throw new Error('unknown scenario'); return scenario;
}
async function run(): Promise<unknown> {
  const input: unknown = JSON.parse(workerData.raw);
  switch (workerData.operation) {
    case 'assess': { const r = Assess.parse(input); const scenario = scenarioFor(r); if (scenario.scenarioSchemaVersion === 1) C1Evidence.parse(r.evidence); return assessTask(scenario, EngagementDocumentSchema.parse(r.document), r.taskId, r.answers, r.evidence); }
    case 'assess_all': { const r = AssessAll.parse(input); const scenario = scenarioFor(r); if (scenario.scenarioSchemaVersion === 1) C1Evidence.parse(r.evidence); return assessAll(scenario, EngagementDocumentSchema.parse(r.document), id => r.answers[id] ?? { choices: {} }, r.evidence); }
    case 'parse_practice_file': {
      const { raw } = Parse.parse(input); const repository = loadScenarioRepository(workerData.scenarioDir, { includeD2: workerData.includeD2 === true });
      const parsed: ParsePracticeResponse = parsePracticeFile(raw, repository);
      if (parsed.ok === false) return { parsed };
      if (parsed.state.mode === 'playground') return { parsed }; // ungraded drafts never produce assessment evidence
      const scenario = repository.get(parsed.scenarioId, parsed.scenarioVersion) as Scenario; const current = parsed.state.progress.currentTaskId;
      const answers = parsed.state.progress.tasks[current]?.answers ?? { choices: {} };
      // Recompute from the validated draft. No past result, package or runtime proof is adopted.
      const evidence = scenario.scenarioSchemaVersion === 2 ? { restoredSession: true } : {};
      const assessment = await assessTask(scenario, parsed.state.document, current, answers, evidence);
      const verification = { checked: 0, passed: 0, recheck: 0 };
      for (const task of scenario.tasks) {
        const progress = parsed.state.progress.tasks[task.id];
        if (!progress || (!progress.totalAttempts && !progress.answers.reflection && !Object.keys(progress.answers.choices).length)) continue;
        if (task.criteria.some(rule => sessionChecks.has(rule.kind))) {
          verification.recheck++;
          continue;
        }
        const result = task.id === current ? assessment : await assessTask(scenario, parsed.state.document, task.id, progress.answers, evidence);
        verification.checked++;
        if (result.passed) verification.passed++;
      }
      return { parsed, assessment, verification };
    }
    case 'generate_package': {
      const r = Package.parse(input); const scenario = scenarioFor(r);
      if (scenario.scenarioSchemaVersion === 1 && (r.technicalChecks || r.contractValidation)) throw new Error('invalid evidence');
      const pkg = generatePackage(EngagementDocumentSchema.parse(r.document), r.baselineId, r.audience, { generatedAt: r.generatedAt, packageId: r.packageId, training: true, ...(r.technicalChecks ? { technicalChecks: r.technicalChecks } : {}), ...(r.contractValidation ? { contractValidation: r.contractValidation } : {}) }); // the training note is host-owned
      return { artifacts: pkg.artifacts, manifest: pkg.manifest, audienceDigest: pkg.audienceDigest };
    }
    case 'verify_package_acceptance': {
      const r = VerifyPackageAcceptance.parse(input);
      scenarioFor(r);
      const verified = await verifyPackageForAcceptance(EngagementDocumentSchema.parse(r.document), r.baselineId, r.audience, r.packageVerification, { training: true });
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
    case 'v1_projection': {
      const r = Projection.parse(input); const scenario = scenarioFor(r);
      const doc = EngagementDocumentSchema.parse(r.document);
      if (scenario.scenarioSchemaVersion !== 2 || !scenario.visible.commands.includes('v1Projection') || validateScenarioInvariants(scenario, doc).length) throw new Error('invalid scenario document');
      return { projection: projectToV1(doc), roundTrips: scenario.originalPolicy.kind === 'bundled_v1' ? doc.attachments.map(a => ({ attachmentId: a.id, ...roundTripCheck(doc, a.id) })) : [] };
    }
    case 'legacy_exports': {
      const r = LegacyExport.parse(input); const scenario = scenarioFor(r); const doc = EngagementDocumentSchema.parse(r.document);
      if (scenario.scenarioSchemaVersion !== 2 || !scenario.visible.commands.includes('legacyExports') || validateScenarioInvariants(scenario, doc).length) throw new Error('invalid scenario document');
      return generateLegacyExports(doc, r.generatedAt);
    }
    case 'test_mappings': return testMappings(input);
    case 'validate_contract': return validateContract(input);
    case 'simulation': { if (workerData.includeD2 !== true) throw new Error('operation unavailable'); return runSimulation(SimulationRequestSchema.parse(input)); }
    default: throw new Error('unknown operation');
  }
}
const port = parentPort; if (!port) throw new Error('Practice worker must run in a worker thread');
assertWorkerHeapBudget(); // before readiness and before any submitted data is read
port.postMessage({ ready: true });
void run().then(result => {
  try {
    const raw = JSON.stringify(result);
    if (typeof raw !== 'string' || Buffer.byteLength(raw, 'utf8') > workerData.outputLimit || Buffer.byteLength(raw, 'utf8') > LIMITS.workerOutputBytes) {
      port.postMessage({ ok: false, code: 'too_large' }); return;
    }
    port.postMessage({ ok: true, raw });
  } catch { port.postMessage({ ok: false, code: 'failed' }); }
}, () => port.postMessage({ ok: false, code: 'failed' }));
