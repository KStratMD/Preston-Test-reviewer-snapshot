import { isProxy } from 'node:util/types';
import { MAX_DOCUMENT_BYTES, MAX_JSON_DEPTH, MAX_RECORDS, MAX_STRING_CHARS } from '../engagement/bounds';

interface Measured {
  value: unknown;
  bytes: number;
  entries: number;
  height: number;
}

function requireBound(condition: unknown): asserts condition {
  if (!condition) throw new Error('Invalid projection');
}

function ownData(container: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(container, key);
  requireBound(descriptor?.enumerable && Object.hasOwn(descriptor, 'value'));
  return descriptor.value;
}

function stringBytes(value: string): number {
  requireBound(value.length <= MAX_STRING_CHARS);
  // Compact JSON escapes control characters and unpaired surrogates before UTF-8 encoding.
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

/**
 * Read own data properties once. Preserve sharing in this intermediate snapshot and
 * charge each occurrence at its expanded cost before the strict schema copies it.
 * The caller must already have bounded the allocation of own keys during decoding.
 */
export function snapshotProjection(input: unknown, maxFields: number): unknown {
  const ancestors = new WeakSet<object>();
  const measured = new WeakMap<object, Measured>();
  let bytes = 0;
  let entries = 0;

  function charge(byteCount: number, entryCount = 0): void {
    bytes += byteCount;
    entries += entryCount;
    requireBound(bytes <= MAX_DOCUMENT_BYTES && entries <= MAX_RECORDS);
  }

  function visit(source: unknown, depth: number): Measured {
    requireBound(depth <= MAX_JSON_DEPTH);
    if (typeof source === 'string' || typeof source === 'boolean') {
      const size = typeof source === 'string' ? stringBytes(source) : String(source).length;
      charge(size);
      return { value: source, bytes: size, entries: 0, height: 0 };
    }
    // The projection has no numeric or null fields, even in optional positions.
    requireBound(source !== null && typeof source === 'object' && !isProxy(source));
    requireBound(!ancestors.has(source));
    const previous = measured.get(source);
    if (previous) {
      requireBound(depth + previous.height <= MAX_JSON_DEPTH);
      charge(previous.bytes, previous.entries);
      return previous;
    }

    const bytesBefore = bytes;
    const entriesBefore = entries;
    const prototype: unknown = Object.getPrototypeOf(source);
    let value: unknown;
    let height = 0;
    ancestors.add(source);
    charge(2); // Opening and closing delimiters.

    const container = source;
    function child(key: string): unknown {
      const node = visit(ownData(container, key), depth + 1);
      height = Math.max(height, node.height + 1);
      return node.value;
    }

    if (Array.isArray(source)) {
      requireBound(prototype === Array.prototype);
      const count = source.length;
      requireBound(count <= MAX_RECORDS);
      charge(Math.max(0, count - 1), count);
      requireBound(Reflect.ownKeys(source).length === count + 1);
      const copy: unknown[] = [];
      for (let index = 0; index < count; index++) copy.push(child(String(index)));
      value = copy;
    } else {
      requireBound(prototype === Object.prototype || prototype === null);
      const keys = Reflect.ownKeys(source);
      requireBound(keys.length <= maxFields);
      charge(Math.max(0, keys.length - 1));
      const copy: Record<string, unknown> = Object.create(null);
      for (const key of keys) {
        requireBound(typeof key === 'string');
        requireBound(key !== '__proto__' && key !== 'prototype' && key !== 'constructor');
        charge(stringBytes(key) + 1); // Encoded key and colon.
        copy[key] = child(key);
      }
      value = copy;
    }
    ancestors.delete(source);
    const result = { value, bytes: bytes - bytesBefore, entries: entries - entriesBefore, height };
    measured.set(source, result);
    return result;
  }

  return visit(input, 0).value;
}
