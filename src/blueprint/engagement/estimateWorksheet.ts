import { z } from 'zod';
import { digestCanonical } from './canonical';
import type { BaselineRecord } from './document';
import type { Block } from './packages/blocks';
import { printablePage } from './packages/printablePage';
import { CATEGORIES, CATEGORY_LABELS, NEWER_BASELINE, readContent as frozenContent, workUnits } from './workUnits';

/** A private worksheet for effort. It holds no rate, price or fee, and the engagement file never stores it. */
export const ESTIMATE_VERSION = 1;
type EstimateErrorCode = 'baseline_invalid' | 'other_engagement' | 'count_invalid' | 'minutes_not_whole' | 'range_reversed' | 'total_unsafe' | 'row_unknown' | 'row_repeated';
export class EstimateError extends Error {
  constructor(readonly code: EstimateErrorCode, readonly key?: string) { super(code); this.name = 'EstimateError'; }
}

export interface EstimateInput { key: string; quantity?: number; lowMinutes?: number; highMinutes?: number; rationale?: string; reviewerRef?: string }
export type EstimateInputs = readonly EstimateInput[];

const checkCount = (count: number, key?: string): void => { if (!Number.isSafeInteger(count) || count < 0) throw new EstimateError('count_invalid', key); };
const checkMinutes = (minutes: number, key?: string): void => { if (!Number.isSafeInteger(minutes) || minutes < 0) throw new EstimateError('minutes_not_whole', key); };
const safe = (total: number, key?: string): number => { if (!Number.isSafeInteger(total)) throw new EstimateError('total_unsafe', key); return total; };
/** Whole minutes for `count` units, as [low, high]. */
export function unitRange(count: number, low: number, high: number, key?: string): [number, number] {
  checkCount(count, key); checkMinutes(low, key); checkMinutes(high, key);
  if (low > high) throw new EstimateError('range_reversed', key);
  return [safe(count * low, key), safe(count * high, key)];
}

const readContent = (baseline: BaselineRecord) => { const content = frozenContent(baseline); if (!content) throw new EstimateError('baseline_invalid'); return content; };
const active = <T extends { status: string }>(list: T[]): T[] => list.filter(row => row.status === 'active');

const RowSchema = z.object({
  key: z.string(), category: z.enum(CATEGORIES), ref: z.object({ type: z.string(), id: z.string() }).strict(), label: z.string(),
  references: z.array(z.object({ type: z.string(), id: z.string() }).strict()),
  quantity: z.number().optional(), lowMinutes: z.number().optional(), highMinutes: z.number().optional(), rationale: z.string(), reviewerRef: z.string(),
  status: z.enum(['estimated', 'needs_review', 'needs_estimate']), total: z.tuple([z.number(), z.number()]).optional(),
}).strict();
const WorksheetSchema = z.object({
  kind: z.literal('squire-estimate-worksheet'), version: z.literal(ESTIMATE_VERSION),
  engagementId: z.string(), baselineId: z.string(), baselineRef: z.string(), baselineDigest: z.string(),
  rows: z.array(RowSchema),
  subtotal: z.object({ low: z.number(), high: z.number(), complete: z.boolean(), needsEstimate: z.number(), needsReview: z.number() }).strict(),
  unestimated: z.array(z.object({ ref: z.object({ type: z.string(), id: z.string() }).strict(), label: z.string(), reason: z.string() }).strict()),
  notDerived: z.array(z.string()), estimateBasis: z.string(), assumptions: z.array(z.string()), constraints: z.array(z.string()), dependencies: z.array(z.string()), risks: z.array(z.string()),
}).strict();
export type EstimateWorksheet = z.infer<typeof WorksheetSchema>;
type Row = EstimateWorksheet['rows'][number];
/** Works out the rows from a frozen baseline and applies the manager's numbers. A row without numbers stays "needs estimate"; nothing is guessed. */
export function buildEstimate(baseline: BaselineRecord, assumptions: EstimateInputs): EstimateWorksheet {
  const c = readContent(baseline);
  const { units, notDerived, unestimated } = workUnits(c);
  const inputs = new Map<string, EstimateInput>(); const known = new Set(units.map(unit => unit.key));
  for (const input of assumptions) {
    if (!known.has(input.key)) throw new EstimateError('row_unknown', input.key);
    if (inputs.has(input.key)) throw new EstimateError('row_repeated', input.key);
    inputs.set(input.key, input);
  }
  let low = 0; let high = 0;
  const rows = units.map((unit): Row => {
    const { quantity, lowMinutes, highMinutes, rationale = '', reviewerRef = '' } = inputs.get(unit.key) ?? {};
    if (quantity !== undefined) checkCount(quantity, unit.key);
    for (const minutes of [lowMinutes, highMinutes]) if (minutes !== undefined) checkMinutes(minutes, unit.key);
    if (lowMinutes !== undefined && highMinutes !== undefined && lowMinutes > highMinutes) throw new EstimateError('range_reversed', unit.key);
    const given = { ...(quantity === undefined ? {} : { quantity }), ...(lowMinutes === undefined ? {} : { lowMinutes }), ...(highMinutes === undefined ? {} : { highMinutes }), rationale: rationale.trim(), reviewerRef: reviewerRef.trim() };
    if (quantity === undefined || lowMinutes === undefined || highMinutes === undefined) return { ...unit, ...given, status: 'needs_estimate' };
    const total = unitRange(quantity, lowMinutes, highMinutes, unit.key);
    low = safe(low + total[0], unit.key); high = safe(high + total[1], unit.key);
    return { ...unit, ...given, total, status: given.rationale && given.reviewerRef ? 'estimated' : 'needs_review' };
  });
  const count = (status: Row['status']) => rows.filter(row => row.status === status).length;
  const needsEstimate = count('needs_estimate'); const needsReview = count('needs_review');
  const statements = (list: { status: string; statement: string }[]) => active(list).map(row => row.statement);
  return {
    kind: 'squire-estimate-worksheet', version: ESTIMATE_VERSION, engagementId: c.engagementId, baselineId: baseline.id, baselineRef: baseline.externalRef, baselineDigest: baseline.digest,
    rows, subtotal: { low, high, complete: rows.length > 0 && !needsEstimate && !needsReview && !unestimated.length, needsEstimate, needsReview }, unestimated, notDerived,
    estimateBasis: c.delivery.estimateBasis?.trim() ?? '', assumptions: statements(c.scope.assumptions), constraints: statements(c.scope.constraints), dependencies: statements(c.scope.dependencies),
    risks: active(c.scope.risks).map(row => `${row.severity}: ${row.statement}`),
  };
}

/** The private companion file. Its digest shows accidental edits; it does not prove who wrote the file. */
export function serializeEstimate(worksheet: EstimateWorksheet): string { return `${JSON.stringify({ ...worksheet, digest: digestCanonical(worksheet) }, null, 2)}\n`; }
export function parseEstimate(text: string): EstimateWorksheet | null {
  try {
    const { digest, ...rest } = JSON.parse(text) as Record<string, unknown>;
    const parsed = WorksheetSchema.safeParse(rest);
    return parsed.success && digestCanonical(parsed.data) === digest ? parsed.data : null;
  } catch { return null; }
}
/** Numbers from an earlier worksheet, for the rows that still exist. On another baseline the reviewer is left blank, so each row needs a new review. */
export function carryEstimate(previous: EstimateWorksheet, baseline: BaselineRecord): EstimateInput[] {
  const content = readContent(baseline);
  if (content.engagementId !== previous.engagementId) throw new EstimateError('other_engagement');
  const keys = new Set(workUnits(content).units.map(unit => unit.key)); const same = previous.baselineDigest === baseline.digest;
  return previous.rows.filter(row => keys.has(row.key) && (row.quantity !== undefined || row.lowMinutes !== undefined || row.highMinutes !== undefined || row.rationale))
    .map(({ key, quantity, lowMinutes, highMinutes, rationale, reviewerRef }) => ({ key, ...(quantity === undefined ? {} : { quantity }), ...(lowMinutes === undefined ? {} : { lowMinutes }), ...(highMinutes === undefined ? {} : { highMinutes }), rationale, reviewerRef: same ? reviewerRef : '' }));
}
export interface EstimateChanges { added: string[]; removed: string[]; changed: string[] }
export function compareEstimates(before: EstimateWorksheet, after: EstimateWorksheet): EstimateChanges {
  const numbers = (row: Row) => JSON.stringify([row.label, row.quantity, row.lowMinutes, row.highMinutes]);
  const old = new Map(before.rows.map(row => [row.key, numbers(row)])); const now = new Map(after.rows.map(row => [row.key, numbers(row)]));
  return { added: [...now.keys()].filter(key => !old.has(key)), removed: [...old.keys()].filter(key => !now.has(key)), changed: [...now.keys()].filter(key => old.has(key) && old.get(key) !== now.get(key)) };
}

const duration = (minutes: number): string => { const hours = Math.floor(minutes / 60); const rest = minutes % 60; return [hours ? `${hours} h` : '', rest || !hours ? `${rest} min` : ''].filter(Boolean).join(' '); };
const effort = ([low, high]: readonly [number, number]): string => low === high ? duration(low) : `${duration(low)} to ${duration(high)}`;
const STATUS_LABELS: Record<Row['status'], string> = { estimated: 'Estimated and reviewed', needs_review: 'Needs a reason and reviewer', needs_estimate: 'Needs estimate' };
/** A private page for the delivery manager and partner. Money is decided somewhere else. */
export function renderEstimate(sheet: EstimateWorksheet, changes?: EstimateChanges, newerBaseline = false): { html: string; text: string } {
  const heading = (text: string): Block => ({ kind: 'heading', level: 1, text });
  const list = (items: string[], empty: string): Block => items.length ? { kind: 'list', items } : { kind: 'paragraph', text: empty };
  const { low, high, complete, needsEstimate, needsReview } = sheet.subtotal;
  const missing = [needsEstimate ? `${needsEstimate} without an estimate` : '', needsReview ? `${needsReview} without a reason or reviewer` : '', sheet.unestimated.length ? `${sheet.unestimated.length} scope items without a row` : ''].filter(Boolean).join(', ');
  const blocks: Block[] = [
    heading('Effort by row'),
    { kind: 'table', headers: ['Work', 'Scope record', 'Quantity', 'Effort', 'Reason', 'Reviewer', 'Status'], rows: sheet.rows.map(row => [CATEGORY_LABELS[row.category], `${row.label} (${row.ref.id})`, row.quantity === undefined ? '' : String(row.quantity), row.total ? effort(row.total as [number, number]) : '', row.rationale, row.reviewerRef, STATUS_LABELS[row.status]]) },
    heading('Not estimated'), list([...sheet.unestimated.map(row => `${row.label} (${row.ref.id}): ${row.reason}`), ...sheet.notDerived], 'Every scope item has a row.'),
    ...(changes ? [heading('Changes since the earlier worksheet'), list([...changes.added.map(key => `Added: ${key}`), ...changes.removed.map(key => `Removed: ${key}`), ...changes.changed.map(key => `Changed: ${key}`)], 'No row was added, removed or changed.')] : []),
    heading('Basis and assumptions'), { kind: 'paragraph', text: sheet.estimateBasis || 'No estimate basis is recorded.' }, list([...sheet.assumptions, ...sheet.constraints], 'No assumption or constraint is recorded.'),
    heading('Dependencies'), list(sheet.dependencies, 'No dependency is recorded.'),
    heading('Risks'), list(sheet.risks, 'No risk is recorded.'),
    heading('Partner decisions'), { kind: 'paragraph', text: 'Write decisions here by hand. Commercial terms belong in their own approved document.' },
    { kind: 'table', headers: ['Decision', 'Name', 'Date'], rows: [['', '', ''], ['', '', ''], ['', '', '']] },
  ];
  return printablePage({
    title: 'Internal estimate worksheet', banner: 'Private · internal use only · do not send to a client',
    notice: `${newerBaseline ? `${NEWER_BASELINE} ` : ''}${complete ? 'Total' : 'Incomplete subtotal'}: ${effort([low, high])}.${missing ? ` Still open: ${missing}.` : ''}`,
    reference: `Baseline ${sheet.baselineRef}, digest ${sheet.baselineDigest}. Worksheet version ${sheet.version}.`, blocks,
  });
}
