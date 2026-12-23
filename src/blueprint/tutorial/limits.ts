import has from 'lodash/has';
import get from 'lodash/get';
import toPath from 'lodash/toPath';
import { z } from 'zod';
import { validateMappingSet } from '../../domain/mapping/MappingContract';

const Golden = z.object({ name: z.string(), input: z.object({ id: z.string().optional(), externalId: z.string().optional(), fields: z.record(z.string(), z.unknown()), metadata: z.record(z.string(), z.unknown()) }).strict(), expected: z.union([z.object({ fields: z.record(z.string(), z.unknown()) }).strict(), z.object({ error: z.string().min(1).max(200) }).strict()]) }).strict();
export const MappingTestInputSchema = z.object({ mappings: z.array(z.object({ id: z.string(), fieldMappings: z.array(z.unknown()), goldenCases: z.array(Golden) }).strict()).min(1) }).strict();

export const BODY_LIMIT = 1024 * 1024;
function record(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value); }
export function checkLimits(input: unknown): void {
  const pending: { value: unknown; depth: number }[] = [{ value: input, depth: 0 }];
  while (pending.length) {
    const item = pending.pop();
    if (!item) break;
    if (item.depth > 30) throw new Error('Tutorial nesting limit is 30');
    if (item.value && typeof item.value === 'object') for (const child of Object.values(item.value)) pending.push({ value: child, depth: item.depth + 1 });
    if (!record(item.value)) continue;
    const value = item.value;
    for (const [key, limit] of [['mappings', 10], ['fieldMappings', 20], ['goldenCases', 10]] as const) {
      if (Array.isArray(value[key]) && value[key].length > limit) throw new Error(`Tutorial ${key} limit is ${limit}`);
    }
    if (record(value.transformationConfig)) {
      const config = value.transformationConfig;
      if (record(config.mappings) && Object.keys(config.mappings).length > 10000) throw new Error('Tutorial lookup entry limit is 10000');
      if (typeof config.lookupTable === 'string') {
        let table: unknown;
        try { table = JSON.parse(config.lookupTable); } catch { /* Named tables are validated by the canonical contract. */ }
        if (record(table)) {
          if (Object.keys(table).length > 10000) throw new Error('Tutorial lookup entry limit is 10000');
          pending.push({ value: table, depth: item.depth + 1 });
        }
      }
    }
  }
}

/** The tutorial EXECUTION bounds (ten mappings, twenty field mappings, ten golden cases, lookup sizes) apply to operations that run the kernel; they never bound the size of a contract that is merely validated (Codex R25). */
export function checkMappingExecutionBounds(input: unknown): void {
  const parsed = MappingTestInputSchema.parse(input);
  const pending: { value: unknown; depth: number }[] = [{ value: input, depth: 0 }];
  while (pending.length) {
    const item = pending.pop(); if (!item) break;
    if (item.depth > 30) throw new Error('Compute nesting limit is 30');
    if (item.value && typeof item.value === 'object') for (const value of Object.values(item.value)) pending.push({ value, depth: item.depth + 1 });
  }
  try { checkLimits({ mappings: parsed.mappings.map(m => ({ ...m, goldenCases: m.goldenCases.map((): null => null) })) }); } catch (error) { throw new Error((error instanceof Error ? error.message : String(error)).replace(/^Tutorial /, 'Compute '), { cause: error }); }
  // Bound concatenation before the kernel allocates its output. Estimate the
  // string coercion of JSON values without constructing the concatenated value.
  const stringSize = (value: unknown): number => {
    if (value == null) return 0;
    if (Array.isArray(value)) return value.reduce<number>((sum, part) => sum + stringSize(part), Math.max(0, value.length - 1));
    if (typeof value === 'object') return 15; // '[object Object]' for plain JSON objects
    return String(value).length;
  };
  for (const mapping of parsed.mappings) {
    const checked = validateMappingSet(mapping.fieldMappings);
    if (!checked.ok) continue;
    for (const field of checked.mappings) {
      const segments = toPath(field.targetField);
      // _.set can create sparse arrays even with no aliased input. A nested
      // `length` assignment can also grow an array without an index segment.
      if (segments.length > 30 || segments.some(segment => /^(?:0|[1-9]\d*)$/.test(segment) && Number(segment) > 10000) ||
          (segments.length > 1 && segments[segments.length - 1] === 'length')) throw new Error('Compute target array limit exceeded');
    }
    for (const golden of mapping.goldenCases) {
      // _.set may treat a dotted path as a literal key when it already exists.
      // Consider both interpretations, so a later nested write cannot mutate an
      // aliased input after any transformation's preflight estimate was made.
      const pathVariants = (path: string): string[][] => [toPath(path), [path]];
      for (let i = 0; i < checked.mappings.length; i++) {
        const field = checked.mappings[i];
        if (field.transformationType !== 'direct') continue;
        const value = has(golden.input.fields, field.sourceField) ? get(golden.input.fields, field.sourceField) : undefined;
        if (value === null || typeof value !== 'object') continue;
        const aliases = pathVariants(field.targetField);
        for (const later of checked.mappings.slice(i + 1)) {
          if (aliases.some(prefix => pathVariants(later.targetField).some(path => path.length > prefix.length && prefix.every((part, index) => path[index] === part)))) throw new Error('Compute input alias limit exceeded');
        }
      }
      let projected = 0;
      let lookupProjected = 0;
      let calculationProjected = 0;
      for (const field of checked.mappings) {
        if (field.transformationType === 'calculation') {
          // The only evaluator reached by this worker is a field calculation:
          // transformRecord receives no rules. The evaluator converts every
          // top-level field (and VALUE) before evaluating, even unused fields.
          // Bound those coercions and the largest possible string expression:
          // each binary '+' can add at most one operand, and literals are no
          // longer than the expression itself. This deliberately overestimates
          // numeric additions and '+' inside literals, and includes parseInt's
          // separate direct String coercion. Count results across the case.
          const value = has(golden.input.fields, field.sourceField) ? get(golden.input.fields, field.sourceField) : undefined;
          const expression = field.transformationConfig?.expression ?? '';
          const values = [...Object.values(golden.input.fields), value];
          let coercion = 0;
          let largest = Math.max(24, expression.length);
          for (const v of values) {
            if (v !== null && typeof v === 'object') coercion += stringSize(v);
          }
          // Identifiers must appear literally in the expression. A substring
          // check deliberately also counts names appearing inside literals.
          for (const [name, v] of Object.entries(golden.input.fields)) if (typeof v === 'string' && expression.includes(name)) largest = Math.max(largest, v.length);
          if (typeof value === 'string' && expression.includes('VALUE')) largest = Math.max(largest, value.length);
          calculationProjected += coercion + largest * ((expression.match(/\+/g)?.length ?? 0) + 1);
          if (calculationProjected > 1024 * 1024) throw new Error('Compute calculation expansion limit exceeded');
        }
        if (field.transformationType === 'lookup') {
          const source = has(golden.input.fields, field.sourceField) ? get(golden.input.fields, field.sourceField) : undefined;
          const value = source === undefined || source === null ? field.defaultValue : source;
          if (value !== undefined && value !== null) {
            lookupProjected += stringSize(value) + (field.transformationConfig?.lookupTable?.length ?? 0);
            if (lookupProjected > 1024 * 1024) throw new Error('Compute lookup expansion limit exceeded');
          }
        }
        if (field.transformationType !== 'concatenation') continue;
        const config = field.transformationConfig;
        const fields = config?.fields ?? [];
        const separator = config?.separator ?? '';
        if (fields.length > 20 || separator.length > 20000) throw new Error('Compute concatenation limit exceeded');
        for (const fieldPath of fields) {
          const value = has(golden.input.fields, fieldPath) ? get(golden.input.fields, fieldPath) : undefined;
          if (value !== undefined && value !== null && value !== '') projected += stringSize(value) + separator.length;
          if (projected > 1024 * 1024) throw new Error('Compute concatenation output limit exceeded');
        }
      }
    }
  }
}
