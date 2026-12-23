import { createHash } from 'node:crypto';

/** Bump only with a reviewed digest-compatibility change; baselines store the version they were computed with. */
export const CANONICALIZATION_VERSION = 1;
export class CanonicalizationError extends Error {
  constructor(message: string) { super(message); this.name = 'CanonicalizationError'; }
}
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function write(value: unknown, path: string, out: string[]): void {
  if (value === null) { out.push('null'); return; }
  switch (typeof value) {
    case 'string': out.push(JSON.stringify(value)); return;
    case 'boolean': out.push(value ? 'true' : 'false'); return;
    case 'number':
      if (!Number.isFinite(value)) throw new CanonicalizationError(`non-finite number at ${path || '$'}`);
      out.push(JSON.stringify(value)); return; // -0 serializes as 0, matching JSON.stringify
    case 'object': break;
    default: throw new CanonicalizationError(`unsupported ${typeof value} at ${path || '$'}`);
  }
  if (Array.isArray(value)) {
    out.push('[');
    for (let index = 0; index < value.length; index++) {
      if (!(index in value)) throw new CanonicalizationError(`undefined array item at ${path}[${index}]`);
      if (index) out.push(',');
      write(value[index], `${path}[${index}]`, out);
    }
    out.push(']'); return;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== null && Object.getPrototypeOf(proto) !== null) throw new CanonicalizationError(`non-plain object at ${path || '$'}`); // plain = a root Object.prototype of ANY realm or null: values cloned by structuredClone inside a Jest vm context carry the outer realm's Object.prototype (found by executing the plan tests); class instances, Map, Date and arrays-as-objects still have longer chains and are rejected
  const keys = Object.keys(value as object).sort(); // default sort: UTF-16 code unit order
  out.push('{');
  keys.forEach((key, index) => {
    if (FORBIDDEN_KEYS.has(key)) throw new CanonicalizationError(`forbidden key ${key} at ${path || '$'}`);
    const member = (value as Record<string, unknown>)[key];
    if (member === undefined) throw new CanonicalizationError(`undefined member ${key} at ${path || '$'}`);
    if (index) out.push(',');
    out.push(JSON.stringify(key), ':');
    write(member, path ? `${path}.${key}` : key, out);
  });
  out.push('}');
}
/** Deterministic canonical JSON text: sorted keys, preserved array order, JSON scalar spelling, strings untouched. */
export function canonicalize(value: unknown): string {
  const out: string[] = []; write(value, '', out); return out.join('');
}
export function digestCanonical(value: unknown): string {
  return createHash('sha256').update(canonicalize(value), 'utf8').digest('hex');
}
