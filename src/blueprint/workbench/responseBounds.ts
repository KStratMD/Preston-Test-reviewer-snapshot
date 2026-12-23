import * as types from 'node:util/types';
import { jsonStringByteLength } from '../discovery/canonical';
import { DESIGN_LIMITS } from '../design/limits';

type Refusal = 'design_response_limit' | 'design_result_unavailable';
export type DesignResponseMeasurement = { ok: true; bytes: number } | { ok: false; code: Refusal };

/** Exact compact JSON bytes, without invoking getters/toJSON or materializing JSON.
 * Array holes/undefined emit null; undefined object members emit nothing. */
export function measureDesignResponse(value: unknown): DesignResponseMeasurement {
  const limits = DESIGN_LIMITS.deterministic;
  let bytes = 0; let values = 0;
  const ancestors = new Set<object>();
  // Private sentinels cannot be confused with an input's Error/name/code.
  const limit = {}; const invalid = {};
  const requireBytes = (minimum: number): void => { if (bytes + minimum > limits.maxResponseBytes) throw limit; };
  const add = (count: number): void => { requireBytes(count); bytes += count; };
  const string = (text: string): void => { requireBytes(text.length + 2); add(jsonStringByteLength(text)); };
  function visit(item: unknown, parentDepth: number): void {
    if (++values > limits.maxValues) throw limit;
    if (item === null || item === undefined) { add(4); return; }
    if (typeof item === 'string') { string(item); return; }
    if (typeof item === 'boolean') { add(item ? 4 : 5); return; }
    if (typeof item === 'number') { if (!Number.isFinite(item)) throw invalid; add(JSON.stringify(item).length); return; }
    if (typeof item !== 'object' || types.isProxy(item)) throw invalid;
    const array = Array.isArray(item);
    const prototype = Object.getPrototypeOf(item);
    if (array ? prototype !== Array.prototype : prototype !== null && prototype !== Object.prototype) throw invalid;
    const depth = parentDepth + 1;
    if (depth > limits.maxDepth) throw limit;
    if (ancestors.has(item)) throw invalid;
    if (array) {
      // O(1) rejection before keys/descriptors or iteration, even length 2^32-1.
      const length = item.length;
      if (values + length > limits.maxValues) throw limit;
      requireBytes(length ? 2 * length + 1 : 2);
    }
    const descriptors = Object.getOwnPropertyDescriptors(item);
    for (const key of Reflect.ownKeys(descriptors)) {
      if (typeof key === 'symbol' || !('value' in descriptors[key])) throw invalid;
    }
    const toJSON = descriptors.toJSON ?? (prototype && Object.getOwnPropertyDescriptor(prototype, 'toJSON'));
    if (toJSON && (!('value' in toJSON) || typeof toJSON.value === 'function')) throw invalid;
    ancestors.add(item); add(2);
    if (array) {
      for (let index = 0; index < item.length; index++) {
        if (index) add(1);
        visit(descriptors[String(index)]?.value, depth);
      }
    } else {
      let first = true;
      for (const key of Object.keys(descriptors)) {
        const descriptor = descriptors[key];
        if (!descriptor.enumerable || descriptor.value === undefined) continue;
        if (!first) add(1); first = false;
        string(key); add(1); visit(descriptor.value, depth);
      }
    }
    ancestors.delete(item);
  }
  try { if (value === undefined) throw invalid; visit(value, 0); return { ok: true, bytes }; }
  catch (failure) { return { ok: false, code: failure === limit ? 'design_response_limit' : 'design_result_unavailable' }; }
}
