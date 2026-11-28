/** Private bounded, detached JSON. Counts the exact compact UTF-8 encoding,
 * refuses non-data properties and never invokes getters or toJSON. */
export class SuggestionJsonLimitError extends Error {}
export function boundedJson<T>(input: T, maxBytes: number): T {
  let bytes = 0, nodes = 0;
  const ancestors = new Set<object>();
  const invalid = () => { throw new TypeError('Invalid suggestion JSON'); };
  const charge = (n: number) => { bytes += n; if (bytes > maxBytes) throw new SuggestionJsonLimitError(); };
  const string = (s: string) => { if (s.length > maxBytes - bytes) throw new SuggestionJsonLimitError(); charge(Buffer.byteLength(JSON.stringify(s), 'utf8')); return s; };
  const visit = (v: unknown, depth: number): unknown => {
    if (++nodes > maxBytes || depth > 32) return invalid();
    if (v === null) { charge(4); return null; }
    if (typeof v === 'string') return string(v);
    if (typeof v === 'boolean') { charge(v ? 4 : 5); return v; }
    if (typeof v === 'number' && Number.isFinite(v)) { charge(JSON.stringify(v).length); return v; }
    if (!v || typeof v !== 'object' || ancestors.has(v)) return invalid();
    const array = Array.isArray(v), proto = Object.getPrototypeOf(v);
    if (!array && proto !== null && Object.getPrototypeOf(proto) !== null) return invalid();
    if (array && v.length > Math.floor((maxBytes - bytes) / 2)) throw new SuggestionJsonLimitError();
    const keys = Object.getOwnPropertyNames(v);
    if (Object.getOwnPropertySymbols(v).length) return invalid();
    if (keys.length > maxBytes - nodes) throw new SuggestionJsonLimitError();
    ancestors.add(v); charge(2);
    if (array) {
      if (keys.length !== v.length + 1) return invalid();
      const result: unknown[] = [];
      for (let i = 0; i < v.length; i++) {
        const descriptor = Object.getOwnPropertyDescriptor(v, String(i));
        if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) return invalid();
        if (i) charge(1); result.push(visit(descriptor.value, depth + 1));
      }
      ancestors.delete(v); return result;
    }
    const result: Record<string, unknown> = Object.create(null);
    for (const [i, key] of keys.entries()) {
      const descriptor = Object.getOwnPropertyDescriptor(v, key);
      if (!descriptor || !descriptor.enumerable || !('value' in descriptor) || ['__proto__', 'constructor', 'prototype'].includes(key)) return invalid();
      if (i) charge(1); string(key); charge(1); result[key] = visit(descriptor.value, depth + 1);
    }
    ancestors.delete(v); return result;
  };
  // Own-data cloning preserves every admitted JSON value and its known shape.
  return visit(input, 0) as T;
}
