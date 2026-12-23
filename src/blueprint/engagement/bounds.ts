// Spec §8 proposed format bounds for the focused implementation. These are local
// resource bounds, not schema semantics; reaching any limit is a failed check.
export const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024;
export const MAX_JSON_DEPTH = 32;
export const MAX_RECORDS = 2000;
export const MAX_STRING_CHARS = 20000;
export const MAX_EMBEDDED = 20;

/** Legacy depth and string-length bounds; preserved for existing callers. */
export function checkJsonBounds(input: unknown, maxValues = MAX_DOCUMENT_BYTES): string[] {
  const issues: string[] = [];
  const pending: { value: unknown; depth: number; path: string }[] = [{ value: input, depth: 0, path: '' }];
  let visited = 0;
  while (pending.length) {
    const item = pending.pop();
    if (!item) break;
    if (++visited > maxValues) return [...issues, `JSON value count exceeds ${maxValues}`];
    if (item.depth > MAX_JSON_DEPTH) return [...issues, `JSON depth exceeds ${MAX_JSON_DEPTH}`];
    if (typeof item.value === 'string') { if (item.value.length > MAX_STRING_CHARS) issues.push(`string at ${item.path || '$'} exceeds ${MAX_STRING_CHARS} characters`); continue; }
    if (item.value && typeof item.value === 'object') {
      for (const [key, child] of Object.entries(item.value)) pending.push({ value: child, depth: item.depth + 1, path: item.path ? `${item.path}.${key}` : key });
    }
  }
  return issues;
}

/** Bounded-width opt-in for JSON intake and repair; wide accessor arrays fail closed. */
export function checkJsonBoundsBounded(input: unknown, maxValues = MAX_DOCUMENT_BYTES): string[] {
  const issues: string[] = [];
  type Frame = { keys: string[]; values: unknown[]; index: number; depth: number; path: string };
  const stack: Frame[] = []; let visited = 0;
  const visit = (value: unknown, depth: number, path: string): string | undefined => {
    if (++visited > maxValues) return `JSON value count exceeds ${maxValues}`;
    if (depth > MAX_JSON_DEPTH) return `JSON depth exceeds ${MAX_JSON_DEPTH}`;
    if (typeof value === 'string') { if (value.length > MAX_STRING_CHARS) issues.push(`string at ${path || '$'} exceeds ${MAX_STRING_CHARS} characters`); return; }
    if (value && typeof value === 'object') {
      let keys: string[]; let values: unknown[];
      if (Array.isArray(value) && value.length > 100000) {
        keys = Object.keys(value); values = new Array(keys.length); let count = 0;
        for (const key of keys) {
          const descriptor = Object.getOwnPropertyDescriptor(value, key);
          if (descriptor?.enumerable) {
            if (!('value' in descriptor)) return 'JSON array accessors exceed traversal budget';
            keys[count] = key; values[count++] = descriptor.value;
          }
        }
        keys.length = count;
        values.length = count;
      }
      else { const entries = Object.entries(value); keys = entries.map(entry => entry[0]); values = entries.map(entry => entry[1]); }
      stack.push({ keys, values, index: keys.length - 1, depth, path });
    }
  };
  const initial = visit(input, 0, ''); if (initial) return [...issues, initial];
  while (stack.length) {
    const frame = stack[stack.length - 1];
    if (frame.index < 0) { stack.pop(); continue; }
    const index = frame.index--; const key = frame.keys[index];
    const issue = visit(frame.values[index], frame.depth + 1, frame.path ? `${frame.path}.${key}` : key);
    if (issue) return [...issues, issue];
  }
  return issues;
}
