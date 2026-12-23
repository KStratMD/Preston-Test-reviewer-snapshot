import { z } from 'zod';
import { coveredDigest } from '../engagement/baselines';
import { orderDecisions, type DecisionItem } from '../engagement/decisionQueue';
import type { EngagementDocument } from '../engagement/document';
import { checkRawJsonKeys } from '../engagement/rawJson';

/** Unsent follow-ups and private administrative dates. Neither is stored in the engagement, and nothing here sends. */
export const MAX_AGENDA_BYTES = 512 * 1024;
export type AgendaErrorCode = 'stale_selection' | 'invalid_selection' | 'private_text' | 'not_shared' | 'agenda_too_large' | 'invalid_agenda' | 'engagement_mismatch' | 'ineligible_date';
export class AgendaError extends Error {
  constructor(readonly code: AgendaErrorCode) { super(code); this.name = 'AgendaError'; }
}

/** `wording` is typed by staff or taken from a shared record. The internal subject is never used in its place. */
export interface AgendaSelection { key: string; recipient: string; wording: string; reviewed: true }
export interface AgendaDate { key: string; due?: string; lastContact?: string }
export interface AgendaDraft { internal: string; recipients: { recipient: string; text: string }[] }

const STAGES = { business_review: 'Blocks business review', technical_handoff: 'Blocks technical handoff', scope_acceptance: 'Needed for recorded acceptance' } as const;
const normal = (text: string): string => text.trim().replace(/\s+/g, ' ').toLowerCase();
const oneLine = (text: string): string => text.trim().replace(/\s+/g, ' ');

export function renderAgenda(items: readonly DecisionItem[], selections: readonly AgendaSelection[], dates: readonly AgendaDate[] = []): AgendaDraft {
  const known = new Set(items.map(item => item.key));
  const bundles = new Map<string, { recipient: string; keys: Set<string>; lines: string[] }>();
  for (const row of selections) {
    if (row.reviewed !== true || !row.wording.trim() || !row.recipient.trim()) throw new AgendaError('invalid_selection');
    if (!known.has(row.key)) throw new AgendaError('stale_selection');
    const id = normal(row.recipient);
    const bundle = bundles.get(id) ?? { recipient: oneLine(row.recipient), keys: new Set<string>(), lines: [] };
    if (bundle.keys.has(row.key)) throw new AgendaError('invalid_selection');
    bundle.keys.add(row.key); bundle.lines.push(oneLine(row.wording)); bundles.set(id, bundle);
  }
  const dated = new Map(dates.map(row => [row.key, row]));
  const due = new Map(dates.flatMap(row => row.due ? [[row.key, row.due] as const] : []));
  const asked = (key: string) => [...bundles.values()].filter(bundle => bundle.keys.has(key)).map(bundle => bundle.recipient);
  const internal = ['INTERNAL: open decisions. Do not send to the client.', '', ...orderDecisions(items, due).flatMap((item, index) => [
    `${index + 1}. ${oneLine(item.subject)}`,
    `   ${item.stage ? STAGES[item.stage] : 'Blocks no stage'}. ${item.reasons.map(oneLine).join(' ')}`,
    `   Owner: ${item.owner ?? 'not assigned'}`,
    `   Next: ${oneLine(item.nextAction)}`,
    ...item.checks.map(row => `   Proposed check (${row.area}): ${row.check}`),
    ...(item.evidenceRefs.length ? [`   Evidence: ${item.evidenceRefs.map(ref => `${ref.type} ${ref.id}`).join(', ')}`] : []),
    `   Due: ${dated.get(item.key)?.due ?? 'no date'}. Last contact: ${dated.get(item.key)?.lastContact ?? 'none recorded'}.`,
    ...(asked(item.key).length ? [`   In the draft for: ${asked(item.key).join(', ')}`] : []),
    `   Reference: ${item.key}`,
    '',
  ])].join('\n');
  return {
    internal,
    recipients: [...bundles.values()].map(({ recipient, lines }) => ({
      recipient, text: ['Draft, not sent.', '', 'Please help us with these points:', '', ...lines.map((line, index) => `${index + 1}. ${line}`), ''].join('\n'),
    })),
  };
}

const SHARED_PROSE = ['statement', 'title', 'selectedValue'] as const;
const PART = /(?<=[.!?;])\s+|\n+/;
const bare = (text: string): string => normal(text).replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
const asWord = (value: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}])${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'u');

/** A shared record that still counts. A replaced or revoked decision does not, although it keeps its shared mark. */
export function isCurrentlyShared(record: object): boolean {
  const row = record as { status?: string; shareable?: boolean; supersededById?: string; revokedReason?: string };
  return row.status === 'active' && row.shareable === true && row.supersededById === undefined && row.revokedReason === undefined;
}

/** References have their own check, and labels come from a fixed list. */
const NOT_PHRASES = new Set(['sourceRef', 'respondentRef', 'label', 'evidenceLabel']);

/** Splits the engagement into text a recipient may see and everything else. A field nobody thought of counts as private. */
function sortedProse(doc: EngagementDocument): { open: string[]; held: string[]; phrases: string[] } {
  const open: string[] = []; const held: string[] = []; const phrases: string[] = [];
  // A short unknown names the topic that a follow-up asks about, such as "Order cutoff".
  const topics = new Set(doc.scope.unknowns.map(row => row.statement));
  const walk = (value: unknown, key = ''): void => {
    if (typeof value === 'string') { if (!/role$/i.test(key)) { held.push(value); if (!NOT_PHRASES.has(key) && !topics.has(value)) phrases.push(value); } return; }
    if (Array.isArray(value)) { for (const item of value) walk(item, key); return; }
    if (value === null || typeof value !== 'object') return;
    const shared = isCurrentlyShared(value);
    for (const [name, child] of Object.entries(value)) {
      if (typeof child === 'string' && shared && SHARED_PROSE.some(field => field === name)) open.push(child); else walk(child, name);
    }
  };
  const { questions, ...discovery } = doc.discovery; const { objects: _objects, mappings: _mappings, systems: _systems, transports: _transports, ownership: _ownership, ...technical } = doc.technical;
  // Questions are written to be asked. Field names and mappings are data, not prose.
  open.push(doc.context.title, ...questions.map(row => row.text));
  walk([doc.context.currentProcess, doc.context.purpose, doc.context.deliveryProcess, discovery, doc.scope, doc.delivery, technical, doc.evidence, doc.decisions]);
  return { open: open.map(normal), held, phrases };
}

/** A record ID, or words copied from anything that is not shared. It cannot find text that was put into other words. */
export function privateTextIn(doc: EngagementDocument, wording: string, kind: 'wording' | 'recipient' = 'wording'): 'record_id' | 'copied_text' | null {
  if (/\b[a-z]+_[a-f0-9]{8,32}\b/.test(wording)) return 'record_id';
  const text = normal(wording); const { open, held, phrases } = sortedProse(doc);
  if (held.flatMap(value => value.split(PART)).map(bare).some(part => part.length >= 20 && text.includes(part) && !open.some(value => value.includes(part)))) return 'copied_text';
  if (kind === 'recipient') return null; // a follow-up may be addressed to the person who answered
  // A short phrase counts as whole words. One word alone, such as a product name, would block ordinary questions.
  if (phrases.flatMap(value => value.split(PART)).map(bare).some(part => part.length < 20 && /\s/.test(part) && asWord(part).test(text) && !open.some(value => value.includes(part)))) return 'copied_text';
  const commercial = doc.delivery.commercialInputs;
  // Short values count only when they look like a reference or an amount, so a source called "meeting" does not block that word.
  const exact = [...doc.discovery.responses.flatMap(row => [row.respondentRef, row.sourceRef ?? '']), ...doc.evidence.map(row => row.sourceRef ?? ''), commercial.price ?? ''].map(normal).filter(value => value.length >= 3 && /[\d@/\\]|\.\w/.test(value));
  const amounts = [commercial.price ?? '', commercial.basis ?? ''].flatMap((value): string[] => value.match(/\d[\d.,]*\d/g) ?? []);
  const roles = new Set(doc.discovery.responses.map(row => bare(row.respondentRole)));
  const names = doc.discovery.responses.map(row => row.respondentRef.trim()).filter(name => /^\p{Lu}\p{L}{2,}/u.test(name) && !roles.has(bare(name)));
  return [...exact, ...amounts].some(value => asWord(value).test(text)) || names.some(name => asWord(name).test(wording)) ? 'copied_text' : null;
}

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => { const at = new Date(`${value}T00:00:00Z`); return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(value); });
export const AgendaDatesSchema = z.array(z.object({ key: z.string().min(1).max(200), due: Day.optional(), lastContact: Day.optional() }).strict()).max(5000)
  .refine(rows => new Set(rows.map(row => row.key)).size === rows.length);
const AgendaFileSchema = z.object({ kind: z.literal('squire-agenda'), version: z.literal(1), engagementId: z.string().max(64), coveredDigest: z.string().regex(/^[a-f0-9]{64}$/), dates: AgendaDatesSchema }).strict();

export function agendaFile(doc: EngagementDocument, dates: readonly AgendaDate[]): string {
  return `${JSON.stringify({ kind: 'squire-agenda', version: 1, engagementId: doc.engagementId, coveredDigest: coveredDigest(doc), dates }, null, 2)}\n`;
}
/** `stale` means the engagement changed since the dates were saved, so someone must look at them again. */
export function parseAgendaFile(raw: string, doc: EngagementDocument): { dates: AgendaDate[]; stale: boolean } {
  if (Buffer.byteLength(raw, 'utf8') > MAX_AGENDA_BYTES) throw new AgendaError('agenda_too_large');
  let value: unknown;
  try { checkRawJsonKeys(raw); value = JSON.parse(raw); } catch { throw new AgendaError('invalid_agenda'); }
  const parsed = AgendaFileSchema.safeParse(value);
  if (!parsed.success) throw new AgendaError('invalid_agenda');
  if (parsed.data.engagementId !== doc.engagementId) throw new AgendaError('engagement_mismatch');
  return { dates: parsed.data.dates, stale: parsed.data.coveredDigest !== coveredDigest(doc) };
}
