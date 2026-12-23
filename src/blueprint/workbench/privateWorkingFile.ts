import { createHash } from 'node:crypto';
import { z } from 'zod';
import { MAX_DOCUMENT_BYTES } from '../engagement/bounds';
import { buildDecisionQueue } from '../engagement/decisionQueue';
import type { EngagementDocument } from '../engagement/document';
import { snapshotDocument } from '../engagement/packages/generate';
import { audienceProjectionDigest, projectBaseline, type Audience } from '../engagement/packages/projection';
import { parseEngagementFile } from '../engagement/persistence';
import { checkRawJsonKeys } from '../engagement/rawJson';
import { deriveReadiness, type ReadinessInputs } from '../engagement/readiness';
import { agendaFile, parseAgendaFile, type AgendaDate } from './agenda';

// This wrapper belongs to Workbench only. Neither the engagement nor any package
// renderer receives tracking fields. Keep the original engagement bytes intact.
const FORMAT = 'squire-workbench-private';
const WorkingFile = z.object({
  format: z.literal(FORMAT),
  version: z.literal(1),
  engagementJson: z.string(),
  agendaJson: z.string(),
  checksum: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();

// Detect accidental changes, without suggesting authorship or authenticity.
const checksum = (engagementJson: string, agendaJson: string) =>
  createHash('sha256').update(JSON.stringify([engagementJson, agendaJson])).digest('hex');

export const INELIGIBLE_DATE_ERROR = 'ineligible_date' as const;
export const INELIGIBLE_DATE_MESSAGE =
  'Tracking dates can only be saved for open decisions that remain when the file is reopened.';

export function audienceDigestFor(document: EngagementDocument): (baselineId: string, audience: Audience) => string | undefined {
  return (baselineId: string, audience: Audience): string | undefined => {
    try {
      const baseline = document.history.baselines.find(b => b.id === baselineId);
      if (!baseline) return undefined;
      snapshotDocument(document, baseline);
      return audienceProjectionDigest(projectBaseline(baseline, audience));
    } catch {
      return undefined;
    }
  };
}

/** Document-derived readiness inputs shared with the reopen path; leaves out temporary per-session evidence. */
export function documentReadinessInputs(doc: EngagementDocument): Pick<ReadinessInputs, 'audienceDigestFor'> {
  return { audienceDigestFor: audienceDigestFor(doc) };
}

/** Decision keys a private working file can carry: the decision queue a freshly reopened session builds. */
export function freshOpenDecisionKeys(doc: EngagementDocument): Set<string> {
  return new Set(buildDecisionQueue(doc, deriveReadiness(doc, documentReadinessInputs(doc))).map(item => item.key));
}

function checkDates(doc: EngagementDocument, dates: readonly AgendaDate[]): void {
  // Session-only test results do not travel with a private save. The references
  // must still resolve on a fresh open, independently of those results.
  const open = freshOpenDecisionKeys(doc);
  if (!dates.length || dates.some(row => !open.has(row.key) || !(row.due || row.lastContact))) {
    throw new Error('Invalid dates for this working file');
  }
}

export function serializeWorkingFile(doc: EngagementDocument, engagementJson: string, dates: readonly AgendaDate[]): string {
  checkDates(doc, dates);
  const agendaJson = agendaFile(doc, dates);
  parseAgendaFile(agendaJson, doc);
  return JSON.stringify({ format: FORMAT, version: 1, engagementJson, agendaJson, checksum: checksum(engagementJson, agendaJson) }) + '\n';
}

export function readWorkingFile(raw: string) {
  try {
    if (Buffer.byteLength(raw, 'utf8') > MAX_DOCUMENT_BYTES) return null;
    // Only this shallow wrapper allows long strings. Both payloads go through
    // the existing bounded parsers with their own duplicate-key checks.
    checkRawJsonKeys(raw, false, { maxDepth: 2, maxStringChars: MAX_DOCUMENT_BYTES });
    const file = WorkingFile.parse(JSON.parse(raw));
    if (file.checksum !== checksum(file.engagementJson, file.agendaJson)) return null;
    const native = parseEngagementFile(file.engagementJson, { mode: 'p2c' });
    if (!native.ok) return null;
    const held = parseAgendaFile(file.agendaJson, native.document);
    if (held.stale) return null;
    checkDates(native.document, held.dates);
    return { native, privateDates: held.dates, nativeSourceBytes: Buffer.byteLength(file.engagementJson, 'utf8') };
  } catch {
    return null;
  }
}
