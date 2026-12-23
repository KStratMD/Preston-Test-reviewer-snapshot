// Guided-practice D: pure practice compute operations shared by the worker and deterministic fixtures. Mapping checks and
// contract validation moved here unchanged from worker.ts (C parity with the ordinary workbench worker is still pinned by
// runner.test.ts through the real worker). No I/O, network, storage or session state.
import isEqual from 'lodash/isEqual';
import { z } from 'zod';
import { checkLimits } from '../tutorial/limits';
import { validateMappingSet } from '../../domain/mapping/MappingContract';
import { TransformationKernel } from '../../domain/mapping/TransformationKernel';
import { silentTransformationLogger } from '../../domain/mapping/TransformationLogger';
import { mappingDesignDigest } from '../engagement/readiness';
import { TechnicalContractSchema, semanticFindings } from '../engagement/contract';
import { checkJsonBounds } from '../engagement/bounds';
import type { DataRecord } from '../../domain/mapping/MappingTypes';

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

// Parity with the ordinary workbench worker's mapping operations (tests compare both).
const Golden = z.object({ name: z.string(), input: z.object({ id: z.string().optional(), externalId: z.string().optional(), fields: z.record(z.string(), z.unknown()), metadata: z.record(z.string(), z.unknown()) }).strict(), expected: z.union([z.object({ fields: z.record(z.string(), z.unknown()) }).strict(), z.object({ error: z.string().min(1).max(200) }).strict()]) }).strict();
const Subset = z.object({ mappings: z.array(z.object({ id: z.string(), fieldMappings: z.array(z.unknown()), goldenCases: z.array(Golden) }).strict()).min(1) }).strict();
export async function testMappings(input: unknown) {
  checkLimits(input);
  const { mappings } = Subset.parse(input); const kernel = new TransformationKernel(silentTransformationLogger); const out: Record<string, unknown> = {};
  for (const m of mappings) {
    const contract = validateMappingSet(m.fieldMappings); const issues = [...contract.issues]; let goldenPassed = 0;
    if (contract.ok === true) for (const g of m.goldenCases) {
      const safeName = g.name.replace(/\s+/g, ' ').trim().slice(0, 60);
      try {
        const result = await kernel.transformRecord(g.input as DataRecord, contract.mappings, []);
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
    out[m.id] = { ok: issues.length === 0, issues: issues.slice(0, 100).map(issue => boundIssue(issue)), goldenPassed, goldenTotal: m.goldenCases.length, coveredDesignDigest: mappingDesignDigest({ id: m.id, fieldMappings: contract.ok === true ? contract.mappings : (m.fieldMappings as never), goldenCases: m.goldenCases }) };
  }
  return out;
}
export function validateContract(input: unknown) {
  if (checkJsonBounds(input).length) throw new Error('bounds');
  const { contract } = z.object({ contract: z.unknown() }).strict().parse(input);
  const parsed = TechnicalContractSchema.safeParse(contract);
  if (!parsed.success) return { ok: false, issues: parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`), reasons: ['contract schema invalid'] };
  const issues = semanticFindings(parsed.data); const owned = new Set(parsed.data.ownership.map(o => o.entity));
  for (const m of parsed.data.mappings) { if (!owned.has(m.targetObject)) issues.push(`mapping ${m.id}: no ownership rule for target object ${m.targetObject}`); issues.push(...validateMappingSet(m.fieldMappings).issues.map(i => `mapping ${m.id}: ${i}`)); }
  return { ok: issues.length === 0, issues, reasons: [] };
}
