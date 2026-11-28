import { AttachmentDigestsSchema, type EngagementDocument } from './document';
import { MAX_DOCUMENT_BYTES, MAX_EMBEDDED, MAX_RECORDS, MAX_JSON_DEPTH, MAX_STRING_CHARS, checkJsonBounds, checkJsonBoundsBounded } from './bounds';
import { countIdentified } from './records';
import { serializeEngagement } from './serialize';
import { createHash } from 'node:crypto';
import { isProxy } from 'node:util/types';
import { verifyV1Attachment } from './contract';
const SAVED_AT_PROBE = '2000-01-01T00:00:00.000Z'; // fixed-width stamp so the measurement equals the eventual save size

export type AttachmentVerification = { ok: true; baselineErrors: string[][]; attachmentErrors: string[][] } | { ok: false; error: string; baselineErrors: string[][]; attachmentErrors: string[][] };
/** Verify frozen associations from an owned snapshot; unstable or malformed input returns a typed refusal. The cache is scoped to this synchronous call. */
export function verifyDocumentAttachments(doc: EngagementDocument): AttachmentVerification {
  let baselineCount = 0; let attachmentCount = 0;
  const fail = (): AttachmentVerification => ({ ok: false, error: 'attachment integrity requires stable JSON data', baselineErrors: Array.from({ length: baselineCount }, () => ['attachment integrity requires stable JSON data']), attachmentErrors: Array.from({ length: attachmentCount }, () => ['attachment integrity requires stable JSON data']) });
  let owned: Pick<EngagementDocument, 'history' | 'attachments'>;
  try {
    if (isProxy(doc)) return fail();
    const history = Object.getOwnPropertyDescriptor(doc, 'history'); const attachments = Object.getOwnPropertyDescriptor(doc, 'attachments');
    if (!history || !attachments || !('value' in history) || !('value' in attachments)) return fail();
    if (history.value && typeof history.value === 'object' && !isProxy(history.value)) {
      const baselines = Object.getOwnPropertyDescriptor(history.value, 'baselines');
      if (baselines && 'value' in baselines && Array.isArray(baselines.value) && !isProxy(baselines.value)) {
        if (baselines.value.length > MAX_EMBEDDED) return fail();
        baselineCount = baselines.value.length;
      }
    }
    if (Array.isArray(attachments.value) && !isProxy(attachments.value)) {
      if (attachments.value.length > MAX_EMBEDDED || baselineCount + attachments.value.length > MAX_EMBEDDED) return fail();
      attachmentCount = attachments.value.length;
    }
    let visited = 0;
    const check = (item: unknown, depth: number): boolean => {
      if (++visited > MAX_DOCUMENT_BYTES || depth > MAX_JSON_DEPTH) return false;
      if (item === null || typeof item === 'string' || typeof item === 'boolean') return true;
      if (typeof item === 'number') return Number.isFinite(item);
      if (!item || typeof item !== 'object' || isProxy(item) || Object.getOwnPropertySymbols(item).length) return false;
      if (Array.isArray(item)) {
        if (item.length > 1000000 || Object.getOwnPropertyNames(item).length !== item.length + 1) return false;
        for (let i = 0; i < item.length; i++) { const descriptor = Object.getOwnPropertyDescriptor(item, String(i)); if (!descriptor || !descriptor.enumerable || !('value' in descriptor) || !check(descriptor.value, depth + 1)) return false; }
        return true;
      }
      const proto = Object.getPrototypeOf(item); if (proto !== null && Object.getPrototypeOf(proto) !== null) return false;
      const keys = Object.keys(item); if (keys.length !== Object.getOwnPropertyNames(item).length) return false;
      for (const key of keys) { const descriptor = Object.getOwnPropertyDescriptor(item, key); if (!descriptor || !('value' in descriptor) || !check(descriptor.value, depth + 1)) return false; }
      return true;
    };
    if (!check({ history: history.value, attachments: attachments.value }, 0)) return fail();
    owned = structuredClone({ history: history.value, attachments: attachments.value });
    if (!owned.history || !Array.isArray(owned.history.baselines) || !Array.isArray(owned.attachments)) return fail();
    if (owned.history.baselines.length + owned.attachments.length > MAX_EMBEDDED) return fail();
    baselineCount = owned.history.baselines.length; attachmentCount = owned.attachments.length;
    if (owned.attachments.some(attachment => !attachment || typeof attachment !== 'object' || Array.isArray(attachment))) return fail();
  } catch { return fail(); }
  type Attachment = EngagementDocument['attachments'][number];
  const cache = new WeakMap<Attachment, string[]>();
  const verify = (attachment: Attachment): string[] => {
    const existing = cache.get(attachment); if (existing) return existing;
    const errors = verifyV1Attachment(attachment).errors; cache.set(attachment, errors); return errors;
  };
  const baselineErrors = owned.history.baselines.map(baseline => {
    const errors: string[] = [];
    try {
      const covered = baseline.coveredContent;
      const schema = AttachmentDigestsSchema.safeParse(covered && typeof covered === 'object' ? (covered as Record<string, unknown>).attachmentDigests : undefined);
      if (!schema.success) return [`baseline ${baseline.id} attachment references are invalid`];
      const ids = new Set<string>(); const current = new Set<string>();
      for (const attachment of owned.attachments) { if (current.has(attachment.id)) errors.push(`duplicate current attachment id ${attachment.id}`); current.add(attachment.id); }
      for (const recorded of schema.data) {
        if (ids.has(recorded.id)) errors.push(`baseline ${baseline.id} has duplicate attachment id ${recorded.id}`);
        ids.add(recorded.id);
        const matches = owned.attachments.filter(attachment => attachment.id === recorded.id);
        if (matches.length !== 1 || matches[0].kind !== recorded.kind || matches[0].sha256 !== recorded.sha256) { errors.push(`baseline ${baseline.id} attachment ${recorded.id} has no unique matching original`); continue; }
        errors.push(...verify(matches[0]));
      }
    } catch { errors.push('baseline attachment association cannot be verified'); }
    return errors;
  });
  return { ok: true, baselineErrors, attachmentErrors: owned.attachments.map(attachment => [...verify(attachment)]) };
}

export type SavedMeasurement = { status: 'ok' | 'byte_limit_exceeded' | 'invalid_or_traversal_limit'; bytes: number; visited: number; maxChunkBytes: number };

/** Escape an object key in bounded chunks without splitting a surrogate pair. */
function writeJsonKey(key: string, emit: (text: string) => void): void {
  emit('"');
  for (let start = 0; start < key.length;) {
    let end = Math.min(start + 8192, key.length);
    if (end < key.length && key.charCodeAt(end - 1) >= 0xd800 && key.charCodeAt(end - 1) <= 0xdbff && key.charCodeAt(end) >= 0xdc00 && key.charCodeAt(end) <= 0xdfff) end--;
    emit(JSON.stringify(key.slice(start, end)).slice(1, -1)); start = end;
  }
  emit('"');
}

/** Hash and count canonical-v1 content, excluding only revision bookkeeping. */
export function measureCanonicalContent(doc: EngagementDocument): SavedMeasurement & { digest?: string } {
  const hash = createHash('sha256'); let bytes = 0; let visited = 0; let maxChunkBytes = 0;
  const limit = Symbol('limit'); const invalid = Symbol('invalid');
  const emit = (text: string) => { const n = Buffer.byteLength(text, 'utf8'); bytes += n; maxChunkBytes = Math.max(maxChunkBytes, n); if (bytes > 2 * MAX_DOCUMENT_BYTES) throw limit; hash.update(text, 'utf8'); };
  const write = (value: unknown, depth: number): void => {
    if (++visited > MAX_DOCUMENT_BYTES || depth > MAX_JSON_DEPTH) throw invalid;
    if (value === null) { emit('null'); return; }
    if (typeof value === 'string') { if (value.length > MAX_STRING_CHARS) throw invalid; emit(JSON.stringify(value)); return; }
    if (typeof value === 'boolean') { emit(value ? 'true' : 'false'); return; }
    if (typeof value === 'number') { if (!Number.isFinite(value)) throw invalid; emit(JSON.stringify(value)); return; }
    if (!value || typeof value !== 'object') throw invalid;
    if (Array.isArray(value)) {
      if (value.length > MAX_DOCUMENT_BYTES - visited) throw invalid;
      emit('['); for (let i = 0; i < value.length; i++) { if (!(i in value)) throw invalid; if (i) emit(','); write(value[i], depth + 1); } emit(']'); return;
    }
    const proto = Object.getPrototypeOf(value); if (proto !== null && Object.getPrototypeOf(proto) !== null) throw invalid;
    const keys = Object.keys(value).sort(); if (keys.length > MAX_DOCUMENT_BYTES - visited) throw invalid;
    emit('{'); keys.forEach((key, index) => { if (['__proto__', 'constructor', 'prototype'].includes(key)) throw invalid; if (index) emit(','); writeJsonKey(key, emit); emit(':'); write((value as Record<string, unknown>)[key], depth + 1); }); emit('}');
  };
  try {
    const { revision: _revision, ...content } = doc; write(content, 0);
    return { status: 'ok', bytes, visited, maxChunkBytes, digest: hash.digest('hex') };
  } catch (error) { return { status: error === limit ? 'byte_limit_exceeded' : 'invalid_or_traversal_limit', bytes, visited, maxChunkBytes }; }
}

/** Count the exact pretty-save bytes without constructing the full formatted document. */
export function measureSavedBytes(doc: EngagementDocument, savedAt: string, maxBytes = 2 * MAX_DOCUMENT_BYTES): SavedMeasurement {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0 || maxBytes > 2 * MAX_DOCUMENT_BYTES) return { status: 'invalid_or_traversal_limit', bytes: 0, visited: 0, maxChunkBytes: 0 };
  return measureSavedBytesWithLimit(doc, savedAt, maxBytes);
}

/** Internal legacy admission diagnostic: count, but do not materialize, up to 512 MiB of formatted output. */
export function measureLegacySavedBytes(doc: EngagementDocument, savedAt: string): SavedMeasurement {
  return measureSavedBytesWithLimit(doc, savedAt, 512 * 1024 * 1024);
}

function measureSavedBytesWithLimit(doc: EngagementDocument, savedAt: string, maxBytes: number): SavedMeasurement {
  let bytes = 0; let visited = 0; let maxChunkBytes = 0;
  const exceeded = Symbol('byte limit'); const invalid = Symbol('invalid JSON');
  const emit = (chunk: string) => {
    const size = Buffer.byteLength(chunk, 'utf8'); maxChunkBytes = Math.max(maxChunkBytes, size); bytes += size;
    if (bytes > maxBytes) throw exceeded;
  };
  const write = (value: unknown, depth: number): void => {
    if (++visited > MAX_DOCUMENT_BYTES || depth > MAX_JSON_DEPTH) throw invalid;
    if (value === null) { emit('null'); return; }
    if (typeof value === 'string') { if (value.length > MAX_STRING_CHARS) throw invalid; emit(JSON.stringify(value)); return; }
    if (typeof value === 'boolean') { emit(value ? 'true' : 'false'); return; }
    if (typeof value === 'number') { if (!Number.isFinite(value)) throw invalid; emit(JSON.stringify(value)); return; }
    if (!value || typeof value !== 'object') throw invalid;
    const indent = '  '.repeat(depth); const inner = '  '.repeat(depth + 1);
    if (Array.isArray(value)) {
      if (value.length > MAX_DOCUMENT_BYTES - visited) throw invalid;
      if (!value.length) { emit('[]'); return; }
      emit('[\n');
      for (let i = 0; i < value.length; i++) { if (!(i in value)) throw invalid; if (i) emit(',\n'); emit(inner); write(value[i], depth + 1); }
      emit('\n' + indent + ']'); return;
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== null && Object.getPrototypeOf(proto) !== null) throw invalid;
    const keys = Object.keys(value).sort(); if (keys.length > MAX_DOCUMENT_BYTES - visited) throw invalid;
    // sortKeys reconstructs an object: JavaScript enumerates integer-index keys first.
    const ordered = Object.keys(Object.fromEntries(keys.map(key => [key, 0])));
    if (!ordered.length) { emit('{}'); return; }
    emit('{\n');
    ordered.forEach((key, index) => {
      if (['__proto__', 'constructor', 'prototype'].includes(key)) throw invalid;
      if (index) emit(',\n'); emit(inner); writeJsonKey(key, emit); emit(': ');
      write((value as Record<string, unknown>)[key], depth + 1);
    });
    emit('\n' + indent + '}');
  };
  try {
    write({ ...doc, revision: { ...doc.revision, savedAt } }, 0); emit('\n');
    return { status: 'ok', bytes, visited, maxChunkBytes };
  } catch (error) {
    return { status: error === exceeded ? 'byte_limit_exceeded' : 'invalid_or_traversal_limit', bytes, visited, maxChunkBytes };
  }
}
export function checkDocumentBounds(doc: EngagementDocument, maxSavedBytes = MAX_DOCUMENT_BYTES): string[] {
  const issues = maxSavedBytes === MAX_DOCUMENT_BYTES ? checkJsonBounds(doc) : checkJsonBoundsBounded(doc);
  if (issues.length) return issues;
  const records = countIdentified(doc); if (records > MAX_RECORDS) issues.push(`document has ${records} identified records/links; the limit is ${MAX_RECORDS} — save an archive and start an explicitly linked successor engagement`);
  const embedded = doc.history.baselines.length + doc.attachments.length; if (embedded > MAX_EMBEDDED) issues.push(`document embeds ${embedded} baselines/import originals; the limit is ${MAX_EMBEDDED} — save an archive and start a linked successor`);
  if (maxSavedBytes === MAX_DOCUMENT_BYTES) {
    const bytes = Buffer.byteLength(serializeEngagement(doc, SAVED_AT_PROBE), 'utf8'); if (bytes > maxSavedBytes) issues.push(`saved document would be ${bytes} bytes; the limit is 5 MiB — save an archive and start a linked successor`);
  } else {
    const measured = measureSavedBytes(doc, SAVED_AT_PROBE, maxSavedBytes);
    if (measured.status === 'byte_limit_exceeded') issues.push(`saved document exceeds the ${maxSavedBytes / 1024 / 1024} MiB limit — save an archive and start a linked successor`);
    if (measured.status === 'invalid_or_traversal_limit') issues.push('saved document size could not be measured within traversal bounds');
  }
  return issues;
}
