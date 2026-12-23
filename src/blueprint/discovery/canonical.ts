import { createHash } from 'node:crypto';
import * as types from 'node:util/types';
import { DISCOVERY_LIMITS } from './limits';

export type CanonicalJsonErrorCode =
  | 'non_json_value' | 'nonfinite_number' | 'sparse_array' | 'cycle' | 'not_plain' | 'too_deep' | 'too_large';

export class CanonicalJsonError extends Error {
  constructor(readonly code: CanonicalJsonErrorCode) {
    super(`not canonical JSON: ${code}`);
    this.name = 'CanonicalJsonError';
  }
}

/**
 * Deterministic JSON: object keys sorted by UTF-16 code unit, array order and
 * exact strings preserved. Only plain data from this realm is accepted: no
 * undefined, functions, symbols, bigints, nonfinite numbers, sparse arrays,
 * cycles, proxies, accessors, hidden or symbol keys, or any prototype other
 * than this realm's Object.prototype / Array.prototype. A structured clone
 * from a worker is foreign here; parse it into a local Zod DTO first.
 * Negative zero follows JSON and serializes as 0.
 *
 * The value is measured before anything is built, so no serialization larger
 * than the 32 MiB packet cap is ever allocated: over the cap is `too_large`.
 */
export function canonicalJson(value: unknown): string {
  canonicalJsonByteLength(value);
  return serialize(value, new Set<object>(), 0);
}

export function contentDigest(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex');
}

/**
 * A fresh plain-data copy built in this realm from the canonical JSON of
 * `value`. Unlike structuredClone (a host API whose objects can belong to
 * another realm, for example under Jest), the copy always passes this
 * module's own plain-data checks, and building it validates `value`.
 */
export function canonicalCopy<T>(value: T): T {
  return JSON.parse(canonicalJson(value)) as T;
}

/** SHA-256 of exact original bytes, including any BOM and line endings. */
export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/**
 * Exact UTF-8 byte length of canonicalJson(value), computed without building
 * it. Applies the same plain-data rules, reads only own data-property
 * descriptors (never a getter), and stops with `too_large` as soon as the
 * running total, or a lower bound on what remains, passes `maxBytes`. Strings
 * are measured by scanning code units, not by encoding a copy.
 */
export function canonicalJsonByteLength(
  value: unknown,
  maxBytes: number = DISCOVERY_LIMITS.packet.maxSerializedBytes,
): number {
  const budget = new ByteBudget(maxBytes);
  measure(value, new Set<object>(), 0, budget);
  return budget.bytes;
}

class ByteBudget {
  bytes = 0;
  constructor(private readonly maxBytes: number) {}
  /** Fail early when even the smallest possible encoding of what follows cannot fit. */
  requireBytes(minimum: number): void {
    if (this.bytes + minimum > this.maxBytes) throw new CanonicalJsonError('too_large');
  }
  add(bytes: number): void {
    this.bytes += bytes;
    if (this.bytes > this.maxBytes) throw new CanonicalJsonError('too_large');
  }
}

const isObject = (value: unknown): value is object => typeof value === 'object' && value !== null;

function primitiveJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new CanonicalJsonError('nonfinite_number');
    return JSON.stringify(value);
  }
  throw new CanonicalJsonError('non_json_value');
}

/**
 * UTF-8 length of JSON.stringify(text), quotes included. JSON escapes `"`, `\`
 * and control characters, and (well-formed JSON.stringify) lone surrogates as
 * `\uXXXX`; a surrogate pair is one four-byte code point.
 */
export function jsonStringByteLength(text: string): number {
  let bytes = 2;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code === 0x22 || code === 0x5c || code === 0x08 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d) bytes += 2;
    else if (code < 0x20) bytes += 6;
    else if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else {
        bytes += 6;
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) bytes += 6;
    else bytes += 3;
  }
  return bytes;
}

type Entry = readonly [key: string | null, child: unknown];

/** Own data values of a plain local array (key null) or object, in canonical order. */
function plainEntries(value: object, active: Set<object>, depth: number, budget?: ByteBudget): Entry[] {
  if (active.has(value)) throw new CanonicalJsonError('cycle');
  if (depth >= DISCOVERY_LIMITS.packet.maxJsonDepth) throw new CanonicalJsonError('too_deep');
  if (types.isProxy(value)) throw new CanonicalJsonError('not_plain');
  const isArray = Array.isArray(value);
  if (Object.getPrototypeOf(value) !== (isArray ? Array.prototype : Object.prototype)) {
    throw new CanonicalJsonError('not_plain');
  }
  if (isArray) {
    const list = value as unknown[];
    // Brackets plus at least one byte and one comma per element.
    budget?.requireBytes(2 * list.length + 1);
    const entries: Entry[] = [];
    for (let index = 0; index < list.length; index += 1) {
      if (!Object.prototype.hasOwnProperty.call(list, index)) throw new CanonicalJsonError('sparse_array');
      entries.push([null, dataValue(list, index)]);
    }
    // Own keys are exactly the indexes plus `length`; anything else is not JSON.
    if (Reflect.ownKeys(list).length !== list.length + 1) throw new CanonicalJsonError('not_plain');
    return entries;
  }
  const keys = Reflect.ownKeys(value);
  if (keys.some(key => typeof key === 'symbol')) throw new CanonicalJsonError('not_plain');
  // Braces plus at least `"":0` and one comma per member.
  budget?.requireBytes(5 * keys.length + 1);
  return (keys as string[]).sort().map((key): Entry => [key, dataValue(value, key)]);
}

function dataValue(target: object, key: PropertyKey): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) throw new CanonicalJsonError('not_plain');
  return descriptor.value;
}

function serialize(value: unknown, active: Set<object>, depth: number): string {
  if (!isObject(value)) return primitiveJson(value);
  const isArray = Array.isArray(value);
  const entries = plainEntries(value, active, depth);
  active.add(value);
  try {
    const members = entries.map(([key, child]) =>
      (key === null ? '' : JSON.stringify(key) + ':') + serialize(child, active, depth + 1));
    return isArray ? '[' + members.join(',') + ']' : '{' + members.join(',') + '}';
  } finally {
    active.delete(value);
  }
}

function measure(value: unknown, active: Set<object>, depth: number, budget: ByteBudget): void {
  if (!isObject(value)) {
    if (typeof value === 'string') {
      budget.requireBytes(value.length + 2);
      budget.add(jsonStringByteLength(value));
    } else {
      budget.add(primitiveJson(value).length);
    }
    return;
  }
  const entries = plainEntries(value, active, depth, budget);
  budget.add(2 + Math.max(0, entries.length - 1));
  active.add(value);
  try {
    for (const [key, child] of entries) {
      if (key !== null) budget.add(jsonStringByteLength(key) + 1);
      measure(child, active, depth + 1, budget);
    }
  } finally {
    active.delete(value);
  }
}
