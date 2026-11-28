import { EngagementDocumentSchema, ENGAGEMENT_FORMAT, ENGAGEMENT_SCHEMA_VERSION, type EngagementDocument } from './document';
import { MAX_DOCUMENT_BYTES, MAX_STRING_CHARS, checkJsonBoundsBounded } from './bounds';
import { canonicalize, digestCanonical, CanonicalizationError } from './canonical';
import { validateReferences } from './references';
import { verifyBaseline } from './baselines';
import { freezeHistory } from './immutable';
import { checkDocumentBounds, measureLegacySavedBytes, verifyDocumentAttachments } from './documentBounds';
import { checkRawJsonKeys } from './rawJson';
export { serializeEngagement, saveFileName, SAVE_SUFFIX } from './serialize';

export type FileFormat = 'engagement' | 'raw_v1' | 'export_envelope' | 'tutorial_progress' | 'unknown';
export type ParseResult = { ok: true; format: 'engagement'; document: EngagementDocument; wholeFileDigest: string; warnings: string[] } | { ok: false; format: FileFormat; errors: string[] };

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/** Independently computed over ALL stored fields (history, attachments, revision included); never stored inside the file. */
export function wholeFileDigest(raw: string): string { return digestCanonical(JSON.parse(raw)); }

/** Dispatch on explicit discriminators. Flags inside a file (e.g. an envelope's `executable`) are never consulted. */
export function detectFileFormat(parsed: unknown): FileFormat {
  if (!isRecord(parsed)) return 'unknown';
  if (parsed.format === ENGAGEMENT_FORMAT && parsed.engagementSchemaVersion === ENGAGEMENT_SCHEMA_VERSION) return 'engagement';
  if ('exportSchemaVersion' in parsed) return 'export_envelope';
  if (parsed.version === 1 && Array.isArray(parsed.drafts) && Array.isArray(parsed.completed)) return 'tutorial_progress';
  if (parsed.schemaVersion === 1 && isRecord(parsed.metadata) && Array.isArray(parsed.systems) && Array.isArray(parsed.mappings)) return 'raw_v1';
  return 'unknown';
}
/** P2C opts into admitting compact source files with up to 10 MiB of formatted state. */
export function parseEngagementFile(raw: string, policy?: { mode: 'p2c' }): ParseResult {
  const fail = (format: FileFormat, ...errors: string[]): ParseResult => ({ ok: false, format, errors });
  if (policy && (policy.mode !== 'p2c' || Object.keys(policy).length !== 1)) return fail('unknown', 'invalid parser policy');
  if (Buffer.byteLength(raw, 'utf8') > MAX_DOCUMENT_BYTES) return fail('unknown', 'file exceeds the 5 MiB engagement document limit; save an archive and start a linked successor engagement');
  try { checkRawJsonKeys(raw, true); } catch (error) {
    if (error instanceof SyntaxError || (error instanceof Error && error.message === `raw JSON string exceeds ${MAX_STRING_CHARS} characters`)) {
      try {
        const value: unknown = JSON.parse(raw);
        const issues = checkJsonBoundsBounded(value);
        if (issues.length) return fail('unknown', ...issues);
      } catch (syntax) { return fail('unknown', `not valid JSON: ${syntax instanceof Error ? syntax.message : String(syntax)}`); }
    }
    return fail('unknown', error instanceof Error ? error.message : 'invalid JSON keys');
  }
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch (error) { return fail('unknown', `not valid JSON: ${error instanceof Error ? error.message : String(error)}`); }
  return normalizeEngagementValue(parsed, policy?.mode === 'p2c');
}

function normalizeEngagementValue(parsed: unknown, p2c: boolean): ParseResult {
  const fail = (format: FileFormat, ...errors: string[]): ParseResult => ({ ok: false, format, errors });
  const bounds = checkJsonBoundsBounded(parsed); if (bounds.length) return fail('unknown', ...bounds);
  const format = detectFileFormat(parsed);
  if (format === 'raw_v1') return fail(format, 'raw v1 Blueprint documents use the separate raw v1 importer');
  if (format === 'export_envelope') return fail(format, 'blueprint.export.json verification envelopes are not importable; use the raw v1 Blueprint file');
  if (format === 'tutorial_progress') return fail(format, 'tutorial progress files are not engagements');
  if (format !== 'engagement') return fail(format, 'unrecognized JSON format; expected format "squire-engagement" with engagementSchemaVersion 1');
  try { canonicalize(parsed); } catch (error) { return fail(format, error instanceof CanonicalizationError ? error.message : 'non-canonical content'); }
  const schema = EngagementDocumentSchema.safeParse(parsed);
  if (!schema.success) return fail(format, ...schema.error.issues.map(i => `${i.path.join('.')}: ${i.message}`));
  const document = schema.data;
  // Admission is bounded by the actual source bytes, not the larger pretty
  // save. Retain a separate ceiling on normalized representation expansion;
  // authoring and raw-v1 imports keep their stricter default save budget.
  const sizeAndBounds = checkDocumentBounds(document, 2 * MAX_DOCUMENT_BYTES);
  if (!p2c) {
    const measured = measureLegacySavedBytes(document, '2000-01-01T00:00:00.000Z');
    if (sizeAndBounds[sizeAndBounds.length - 1] === 'saved document exceeds the 10 MiB limit — save an archive and start a linked successor') sizeAndBounds.pop();
    if (measured.status === 'byte_limit_exceeded') sizeAndBounds.push('saved document exceeds the 5 MiB limit — save an archive and start a linked successor');
    else if (measured.status === 'invalid_or_traversal_limit') sizeAndBounds.push('saved document size could not be measured within traversal bounds');
    else if (measured.status === 'ok' && measured.bytes > MAX_DOCUMENT_BYTES) {
      sizeAndBounds.push(`saved document would be ${measured.bytes} bytes; the limit is 5 MiB — save an archive and start a linked successor`);
    }
  }
  if (sizeAndBounds.length) return fail(format, ...sizeAndBounds);
  const errors: string[] = [...validateReferences(document)];
  const attachmentChecks = verifyDocumentAttachments(document);
  if (attachmentChecks.ok === false) errors.push(attachmentChecks.error);
  for (const [index, b] of document.history.baselines.entries()) { const v = verifyBaseline(b); if (v.ok === false) errors.push(`baseline ${b.id} digest mismatch: stored ${v.expected}, recomputed ${v.actual ?? 'unavailable'} (integrity error, not restamped)`); errors.push(...(attachmentChecks.baselineErrors[index] ?? ['attachment integrity requires stable JSON data'])); }
  // Original schema, normalized key order, hash and frozen findings are checked
  // even for attachments added after every retained baseline.
  for (const attachmentErrors of attachmentChecks.attachmentErrors) errors.push(...attachmentErrors);
  if (errors.length) return fail(format, ...errors);
  const warnings: string[] = [];
  for (const a of document.history.acceptances) if (!a.imported) { a.imported = true; warnings.push(`acceptance ${a.id} labeled imported`); }
  freezeHistory(document);
  return { ok: true, format, document, wholeFileDigest: digestCanonical(parsed), warnings: warnings.length ? ['Foreign history is labeled imported, not a trusted audit log'] : [] };
}
export interface Comparison { verdict: 'identical' | 'different_engagement' | 'newer' | 'older' | 'conflict'; differences: string[] }
export function compareEngagements(current: EngagementDocument, incoming: EngagementDocument, currentDigest: string, incomingDigest: string): Comparison {
  if (current.engagementId !== incoming.engagementId) return { verdict: 'different_engagement', differences: ['engagementId'] };
  const differences = (Object.keys(current) as (keyof EngagementDocument)[]).filter(k => k !== 'revision' && canonicalize(current[k]) !== canonicalize(incoming[k])).map(String);
  for (const sub of ['baselines', 'acceptances'] as const) if (canonicalize(current.history[sub]) !== canonicalize(incoming.history[sub])) differences.push(`history.${sub}`);
  const pruned = differences.filter(d => d !== 'history');
  if (current.revision.number !== incoming.revision.number) pruned.push('revision');
  if (currentDigest === incomingDigest) return { verdict: 'identical', differences: [] };
  if (current.revision.number === incoming.revision.number) return { verdict: 'conflict', differences: pruned.sort() };
  return { verdict: incoming.revision.number > current.revision.number ? 'newer' : 'older', differences: pruned.sort() };
}
