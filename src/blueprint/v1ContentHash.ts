import { createHash } from 'node:crypto';
import type { BlueprintSpec } from './schema/blueprintSpec';

const stable = (v: unknown): unknown => Array.isArray(v) ? v.map(stable)
  : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, stable((v as Record<string, unknown>)[k])])) : v;

/** Legacy v1 stable-key SHA-256, independent of executable validation. */
export function contentHash(spec: BlueprintSpec): string {
  return createHash('sha256').update(JSON.stringify(stable(spec))).digest('hex');
}
