import { MAX_JSON_DEPTH, MAX_STRING_CHARS } from './bounds';

/** Inspect raw keys and depth before whole-document parsing; JSON.parse still validates syntax. */
export function checkRawJsonKeys(raw: string, allowLongKeys = false): void {
  const stack: { object: boolean; key: boolean; keys: Set<string> }[] = [];
  let longStringError: Error | undefined;
  for (let i = 0; i < raw.length; i++) {
    const char = raw[i]; const frame = stack[stack.length - 1];
    if (char === '"') {
      const start = i++;
      while (i < raw.length && raw[i] !== '"') { if (raw[i] === '\\') i++; i++; }
      const value: string = JSON.parse(raw.slice(start, i + 1));
      const isKey = !!frame?.object && frame.key;
      if (value.length > MAX_STRING_CHARS && !(allowLongKeys && isKey)) longStringError ??= new Error(`raw JSON string exceeds ${MAX_STRING_CHARS} characters`);
      if (frame?.object && frame.key) {
        if (['__proto__', 'constructor', 'prototype'].includes(value)) throw new Error('forbidden JSON prototype key');
        if (frame.keys.has(value)) throw new Error('duplicate JSON key');
        frame.keys.add(value); frame.key = false;
      }
    } else if (char === '{' || char === '[') {
      if (stack.length > MAX_JSON_DEPTH) throw new Error(`JSON depth exceeds ${MAX_JSON_DEPTH}`);
      stack.push({ object: char === '{', key: char === '{', keys: new Set() });
    } else if (char === '}' || char === ']') stack.pop();
    else if (char === ',' && frame?.object) frame.key = true;
  }
  if (longStringError) throw longStringError;
}
