import { parentPort, workerData } from 'node:worker_threads';
import isEqual from 'lodash/isEqual';
import { z } from 'zod';
import { checkMappingExecutionBounds, MappingTestInputSchema } from '../tutorial/limits'; // pure schema and execution preflight; no tutorial state
import { validateMappingSet } from '../../domain/mapping/MappingContract';
import { TransformationKernel } from '../../domain/mapping/TransformationKernel';
import { silentTransformationLogger } from '../../domain/mapping/TransformationLogger';
import { mappingDesignDigest } from '../engagement/readiness';
import { TechnicalContractSchema, semanticFindings } from '../engagement/contract';
import { checkJsonBounds } from '../engagement/bounds';
import type { DataRecord } from '../../domain/mapping/MappingTypes';
import { assertWorkerHeapBudget } from '../runtime/workerHeapPolicy';

const firstDiffField = (expected: Record<string, unknown>, observed: Record<string, unknown>): string | null => {
  for (const key of Object.keys(expected)) {
    if (!Object.hasOwn(observed, key) || !isEqual(observed[key], expected[key])) return key;
  }
  for (const key of Object.keys(observed)) {
    if (!Object.hasOwn(expected, key)) return key;
  }
  return null;
};
const boundIssue = (text: string): string => (text.length > 200 ? `${text.slice(0, 197)}...` : text);

async function testMappings(input: unknown) {
  const { mappings } = MappingTestInputSchema.parse(input); const kernel = new TransformationKernel(silentTransformationLogger); const out: Record<string, unknown> = {};
  if (new Set(mappings.map(m => m.id)).size !== mappings.length) throw new Error('Duplicate mapping id');
  for (const m of mappings) {
    const contract = validateMappingSet(m.fieldMappings); const issues = [...contract.issues]; let goldenPassed = 0;
    const coveredDesignDigest = mappingDesignDigest({ id: m.id, fieldMappings: contract.ok === true ? contract.mappings : (m.fieldMappings as never), goldenCases: m.goldenCases });
    if (contract.ok === true) for (const g of m.goldenCases) {
      const safeName = g.name.replace(/\s+/g, ' ').trim().slice(0, 60);
      try {
        const result = await kernel.transformRecord(structuredClone(g.input) as DataRecord, structuredClone(contract.mappings), []);
        if ('error' in g.expected) issues.push(boundIssue(`golden case ${safeName}: expected error but transformation succeeded`));
        else if (!isEqual(result, g.expected.fields)) {
          const field = firstDiffField(g.expected.fields, (result ?? {}) as Record<string, unknown>);
          issues.push(field
            ? boundIssue(`golden case ${safeName}: output mismatch on ${field.slice(0, 60)}`)
            : boundIssue(`golden case ${safeName}: output mismatch`));
        } else goldenPassed++;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if ('error' in g.expected && message.includes(g.expected.error)) goldenPassed++;
        else issues.push(boundIssue(`golden case ${safeName}: unexpected failure`));
      }
    }
    out[m.id] = { ok: issues.length === 0, issues: issues.slice(0, 100).map(issue => boundIssue(issue)), goldenPassed, goldenTotal: m.goldenCases.length, coveredDesignDigest };
  }
  return out;
}
async function run(): Promise<unknown> {
  const input: unknown = JSON.parse(workerData.raw);
  switch (workerData.operation) {
    case 'test_mappings': checkMappingExecutionBounds(input); return testMappings(input);
    case 'validate_contract': {
      // Codex R24/R25: machine validation of the WHOLE current technical contract as one non-executing, linear pass — the same issue classes validateBlueprint reports (semantic findings: duplicate ids, unresolved references, repeated ownership entities and golden-case names; ownership for every mapping target; the canonical mapping contract). Nothing here runs the kernel, so no execution limit applies; the payload is bounded by the document bounds every commit already enforces, plus the runner's 1 MiB input, 1 MiB output and 5 s deadline. Golden-case EXECUTION evidence stays per mapping, batched at most ten per call (test_mappings), bound to each mapping's design digest; this evidence is bound to the contract digest. Neither substitutes for the other.
      const bounds = checkJsonBounds(input); if (bounds.length) throw new Error(`Compute input rejected: ${bounds.join('; ')}`);
      const { contract } = z.object({ contract: z.unknown() }).strict().parse(input);
      const parsed = TechnicalContractSchema.safeParse(contract);
      if (!parsed.success) return { ok: false, issues: parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`), reasons: ['contract schema invalid'] };
      const issues = semanticFindings(parsed.data); const owned = new Set(parsed.data.ownership.map(o => o.entity));
      for (const m of parsed.data.mappings) { if (!owned.has(m.targetObject)) issues.push(`mapping ${m.id}: no ownership rule for target object ${m.targetObject}`); issues.push(...validateMappingSet(m.fieldMappings).issues.map(i => `mapping ${m.id}: ${i}`)); }
      return { ok: issues.length === 0, issues, reasons: [] }; // `reasons` (attestations, evidence rungs, blockers) belong to the executable-envelope question, which is outside P2 and never gates readiness
    }
    default: throw new Error('Unknown compute operation');
  }
}
const port = parentPort; if (!port) throw new Error('Workbench worker must run in a worker thread');
assertWorkerHeapBudget(); // before readiness and before any submitted data is read
port.postMessage({ ready: true });
void run().then(result => {
  const raw = JSON.stringify(result);
  if (typeof raw !== 'string' || Buffer.byteLength(raw, 'utf8') > Math.min(workerData.outputLimit, 1024 * 1024)) {
    port.postMessage({ ok: false, status: 413 });
    return;
  }
  port.postMessage({ ok: true, raw });
}, () => port.postMessage({ ok: false, status: 422 }));
