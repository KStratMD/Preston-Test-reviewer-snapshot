import { z } from 'zod';
import type { EngagementDocument } from '../engagement/document';
import { checkRawJsonKeys } from '../engagement/rawJson';
import { QUESTIONNAIRE } from '../schema/questionnaire';

/**
 * Turns a short intake file into a proposed list of meeting questions. It only proposes: a person picks what to add, and
 * the ordinary edit commands add it. Facts from the intake are shown as unrecorded until someone enters a response, and
 * nothing here names an owner, a respondent or an answer.
 */
export const MAX_INTAKE_BYTES = 64 * 1024;

export type IntakeErrorCode = 'intake_too_large' | 'invalid_intake' | 'customer_mismatch';
export class IntakeError extends Error {
  constructor(readonly code: IntakeErrorCode) { super(code); this.name = 'IntakeError'; }
}

const Line = z.string().max(500).refine(value => value.trim().length > 0);
const Lines = z.array(Line).max(50).refine(values => new Set(values.map(normal)).size === values.length);
const Count = z.number().int().nonnegative().max(1_000_000_000);
const TimeZone = z.string().max(64).refine(value => {
  try { new Intl.DateTimeFormat('en', { timeZone: value }); return /^[A-Za-z][A-Za-z0-9_+/-]*$/.test(value); } catch { return false; }
});
const IntakeBaseFields = {
  customerRef: Line,
  source: Line.nullable().default(null),
  target: Line.nullable().default(null),
  erp: z.enum(['netsuite', 'business_central', 'other']).nullable().default(null),
  entityCount: Count.nullable().default(null),
  monthlyVolume: Count.nullable().default(null),
  cutoff: z.object({ time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/), timeZone: TimeZone }).strict().nullable().default(null),
  currencies: z.array(z.string().regex(/^[A-Z]{3}$/)).max(50).refine(values => new Set(values).size === values.length).default([]),
  outcomes: Lines.default([]),
  exclusions: Lines.default([]),
  missingSamples: Lines.default([]),
};
const IntakeV1Schema = z.object({
  intakeVersion: z.literal(1),
  process: z.literal('order_to_cash'),
  ...IntakeBaseFields,
}).strict();
const IntakeV2Schema = z.object({
  intakeVersion: z.literal(2),
  process: z.enum(['order_to_cash', 'purchase_to_pay']),
  ...IntakeBaseFields,
}).strict();
const IntakeSchema = z.discriminatedUnion('intakeVersion', [IntakeV1Schema, IntakeV2Schema]);
type Intake = z.infer<typeof IntakeSchema>;
export type IntakeProcess = Intake['process'];
export type IntakeField = Exclude<keyof Intake, 'intakeVersion' | 'customerRef' | 'process'>;

export interface QuestionRow { path: string; question: string }
export interface IntakePreview {
  customerRef: string;
  process?: IntakeProcess;
  /** Never selected in advance. `replaces` marks text that a person already wrote. */
  contextChanges: { field: 'currentProcess'; current: string; proposed: string; replaces: boolean }[];
  newQuestions: QuestionRow[];
  existingMatches: (QuestionRow & { status: 'active' | 'retired' })[];
  /** Intake answers that are blank. */
  unresolved: { field: IntakeField; label: string }[];
  /** Intake facts that no response to the related question contains yet. */
  uncaptured: { field: IntakeField; label: string; value: string; path: string }[];
  missingSamples: string[];
  warnings: { code: 'same_wording' | 'erp_unknown'; path?: string; message: string }[];
}

/** Shared questions for a discovery meeting, in the order a meeting covers them. */
const SHARED = ['goals', 'systems', 'integrationPaths', 'objects', 'ownership', 'mappings', 'exceptions', 'approvals', 'dlp', 'testPlan', 'exclusions', 'risks'];
/** Squire's own questions. A changed meaning needs a new version in the path, so earlier answers keep their question. */
const O2C = 'squire.o2c.v1.';
const P2P = 'squire.p2p.v1.';
const COMMON_BY_PROCESS: Record<IntakeProcess, QuestionRow[]> = {
  order_to_cash: [
    { path: `${O2C}posting-date`, question: 'Which event sets the accounting date of an order: payment, settlement, shipment or posting? What happens to an order that arrives after the daily close?' },
    { path: `${O2C}settlement`, question: 'What shows that a payment has settled, and may an order post before that?' },
    { path: `${O2C}external-keys`, question: 'Which source identifier links each order, payment, refund and credit to the record in the target system? What prevents a second copy?' },
    { path: `${O2C}currency-amounts`, question: 'Which currency is each amount field in, who converts it, and which rate source and rate date apply?' },
    { path: `${O2C}refunds`, question: 'How does a partial refund find its first order and lines, and how is its tax worked out?' },
    { path: `${O2C}message-order`, question: 'What should happen when a message arrives twice, late, or before the message it depends on?' },
  ],
  purchase_to_pay: [
    { path: `${P2P}three-way-match`, question: 'Which documents must match before a vendor bill posts: purchase order, goods receipt, and invoice? What variance tolerance applies?' },
    { path: `${P2P}bill-approvals`, question: 'Who approves non-PO vendor bills or variance exceptions, and what threshold routes a bill for secondary review?' },
    { path: `${P2P}vendor-keys`, question: 'Which vendor identifier and invoice number link each purchase order, receipt, vendor bill and credit memo in the target system? What prevents a duplicate bill?' },
    { path: `${P2P}currency-amounts`, question: 'Which currency is each purchase order and vendor bill amount in, who converts it, and which exchange rate date applies?' },
    { path: `${P2P}credit-memos`, question: 'How do vendor credit memos and partial returns link back to the original purchase order and receipt lines, including tax and freight?' },
    { path: `${P2P}payment-cutoff`, question: 'Which event sets the AP posting date (goods receipt, approval or bill date), and what happens to a vendor bill arriving after the AP payment cutoff?' },
  ],
};
const BY_ERP_AND_PROCESS: Record<IntakeProcess, Record<'netsuite' | 'business_central' | 'other', QuestionRow[]>> = {
  order_to_cash: {
    netsuite: [
      { path: `${O2C}netsuite-subsidiaries`, question: 'Which NetSuite subsidiary receives each order, and what on the order decides it?' },
      { path: `${O2C}netsuite-transaction`, question: 'Which NetSuite transaction type should each step create, and who may edit or reverse it afterwards?' },
      { path: `${O2C}netsuite-periods`, question: 'Who opens and closes NetSuite accounting periods, and what happens to a transaction dated in a closed period?' },
    ],
    business_central: [
      { path: `${O2C}bc-companies`, question: 'Which Business Central company and environment receive each order, and what on the order decides it?' },
      { path: `${O2C}bc-posting-groups`, question: 'Which general, customer, inventory and tax posting groups apply to each order line, and who maintains them?' },
      { path: `${O2C}bc-documents`, question: 'Which Business Central document should each step create, and at which step is it posted?' },
      { path: `${O2C}bc-dimensions`, question: 'Which dimensions are required on each posting, and where does each value come from?' },
    ],
    other: [
      { path: `${O2C}entity-routing`, question: 'Which legal entity receives each order, and what on the order decides it?' },
      { path: `${O2C}accounting-codes`, question: 'Which accounting codes does each order line need, and who maintains them?' },
      { path: `${O2C}target-record`, question: 'Which record should each step create in the target system, and who may change or reverse it afterwards?' },
    ],
  },
  purchase_to_pay: {
    netsuite: [
      { path: `${P2P}netsuite-subsidiaries`, question: 'Which NetSuite subsidiary and location receive each purchase order and vendor bill, and what on the document decides it?' },
      { path: `${P2P}netsuite-transaction`, question: 'Which NetSuite transaction (purchase order, item receipt, vendor bill or vendor credit) should each step create, and who may edit or void it afterwards?' },
      { path: `${P2P}netsuite-periods`, question: 'Who opens and closes NetSuite accounting periods, and what happens to a vendor bill dated in a closed AP period?' },
    ],
    business_central: [
      { path: `${P2P}bc-companies`, question: 'Which Business Central company and environment receive each purchase order and vendor invoice, and what decides it?' },
      { path: `${P2P}bc-posting-groups`, question: 'Which general, vendor, inventory and tax posting groups apply to each purchase line, and who maintains them?' },
      { path: `${P2P}bc-documents`, question: 'Which Business Central purchase document should each step create, and at which step is the vendor invoice posted?' },
      { path: `${P2P}bc-dimensions`, question: 'Which dimensions are required on each AP posting, and where does each value come from?' },
    ],
    other: [
      { path: `${P2P}entity-routing`, question: 'Which legal entity receives each purchase order and vendor bill, and what decides it?' },
      { path: `${P2P}accounting-codes`, question: 'Which GL expense accounts and cost centers does each vendor bill line need, and who maintains them?' },
      { path: `${P2P}target-record`, question: 'Which AP record should each step create in the target system, and who may edit, hold or reverse it afterwards?' },
    ],
  },
};
const LABELS_BY_PROCESS: Record<IntakeProcess, Record<IntakeField, string>> = {
  order_to_cash: {
    source: 'Source system', target: 'Target system', erp: 'ERP', entityCount: 'Number of legal entities', monthlyVolume: 'Orders each month',
    cutoff: 'Daily close cutoff', currencies: 'Currencies', outcomes: 'Outcomes', exclusions: 'Exclusions', missingSamples: 'Missing samples',
  },
  purchase_to_pay: {
    source: 'Source system', target: 'Target system', erp: 'ERP', entityCount: 'Number of legal entities', monthlyVolume: 'Vendor invoices each month',
    cutoff: 'AP payment cutoff', currencies: 'Currencies', outcomes: 'Outcomes', exclusions: 'Exclusions', missingSamples: 'Missing samples',
  },
};
/** Where a fact belongs once someone confirms it. */
const ANSWERS_BY_PROCESS: Record<IntakeProcess, Record<IntakeField, string>> = {
  order_to_cash: {
    source: 'systems', target: 'systems', erp: 'systems', entityCount: 'systems', monthlyVolume: 'exceptions', cutoff: `${O2C}posting-date`,
    currencies: `${O2C}currency-amounts`, outcomes: 'goals', exclusions: 'exclusions', missingSamples: 'testPlan',
  },
  purchase_to_pay: {
    source: 'systems', target: 'systems', erp: 'systems', entityCount: 'systems', monthlyVolume: 'exceptions', cutoff: `${P2P}payment-cutoff`,
    currencies: `${P2P}currency-amounts`, outcomes: 'goals', exclusions: 'exclusions', missingSamples: 'testPlan',
  },
};
const ERP_NAMES = { netsuite: 'NetSuite', business_central: 'Business Central', other: 'Other ERP' } as const;

function normal(value: string): string { return value.trim().replace(/\s+/g, ' ').toLowerCase(); }

/** Reads the uploaded text. Duplicate keys and prototype keys are refused before the whole file is parsed. */
export function parseIntake(raw: string): unknown {
  if (Buffer.byteLength(raw, 'utf8') > MAX_INTAKE_BYTES) throw new IntakeError('intake_too_large');
  try {
    checkRawJsonKeys(raw);
    return JSON.parse(raw) as unknown;
  } catch { throw new IntakeError('invalid_intake'); }
}

/** Every stated fact as display text, in a fixed order. */
function facts(intake: Intake): { field: IntakeField; value: string }[] {
  const rows: { field: IntakeField; value: string }[] = [];
  const add = (field: IntakeField, value: string | null) => { if (value !== null) rows.push({ field, value }); };
  add('source', intake.source);
  add('target', intake.target);
  add('erp', intake.erp && ERP_NAMES[intake.erp]);
  add('entityCount', intake.entityCount === null ? null : String(intake.entityCount));
  add('monthlyVolume', intake.monthlyVolume === null ? null : String(intake.monthlyVolume));
  add('cutoff', intake.cutoff && `${intake.cutoff.time} ${intake.cutoff.timeZone}`);
  for (const field of ['currencies', 'outcomes', 'exclusions', 'missingSamples'] as const) for (const value of intake[field]) add(field, value);
  return rows;
}

/** One plain paragraph of stated facts. Blank answers are left out, not guessed. */
function processText(intake: Intake): string {
  const processLabel = intake.process === 'purchase_to_pay' ? 'Purchase to pay' : 'Order to cash';
  const volumeLabel = intake.process === 'purchase_to_pay' ? 'Vendor invoices each month' : 'Orders each month';
  const cutoffLabel = intake.process === 'purchase_to_pay' ? 'AP payment cutoff' : 'Daily close cutoff';
  const sentences = [
    intake.source && intake.target ? `${processLabel} from ${intake.source} to ${intake.target}.` : `${processLabel}.`,
    intake.entityCount !== null ? `Legal entities: ${intake.entityCount}.` : '',
    intake.monthlyVolume !== null ? `${volumeLabel}: ${intake.monthlyVolume}.` : '',
    intake.cutoff ? `${cutoffLabel}: ${intake.cutoff.time} ${intake.cutoff.timeZone}.` : '',
    intake.currencies.length ? `Currencies: ${intake.currencies.join(', ')}.` : '',
  ].filter(Boolean);
  return sentences.length > 1 || intake.source ? `${sentences.join(' ')} Stated on the intake form, not yet confirmed.` : '';
}

/**
 * Whether a response to `path` records this value. A phrase may stand inside a longer answer, unless the sentence denies it.
 * A bare number or a single name counts only when it is the whole answer, because "3 warehouses" does not record 3 entities.
 */
function isCaptured(existing: EngagementDocument, path: string, value: string): boolean {
  const ids = new Set(existing.discovery.questions.filter(row => row.status === 'active' && row.questionId === path).map(row => row.id));
  const needle = normal(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const whole = new RegExp(`(?<![\\p{L}\\p{N}:.,])${needle}(?![\\p{L}\\p{N}]|[:.,]\\p{N})`, 'u');
  const phrase = normal(value).split(' ').length > 1;
  return existing.discovery.responses.some(row => row.status === 'active' && ids.has(row.questionId) && (normal(row.text).replace(/[.!]+$/, '') === normal(value)
    || (phrase && row.text.split(/(?<=[.!?;])\s+|\n+/).some(part => whole.test(normal(part)) && !/\b(not|no|never|left|stopped|without)\b|n['\u2019]t\b/i.test(part.toLowerCase().replace(normal(value), ''))))));
}

export function previewIntake(input: unknown, existing: EngagementDocument): IntakePreview {
  const parsed = IntakeSchema.safeParse(input);
  if (!parsed.success) throw new IntakeError('invalid_intake');
  const intake = parsed.data;
  if (intake.customerRef !== existing.context.customerRef) throw new IntakeError('customer_mismatch');

  const labels = LABELS_BY_PROCESS[intake.process];
  const answers = ANSWERS_BY_PROCESS[intake.process];
  const shared = new Map(QUESTIONNAIRE.map(row => [row.path, row.question]));
  const rows: QuestionRow[] = [
    ...SHARED.flatMap(path => { const question = shared.get(path); return question === undefined ? [] : [{ path, question }]; }),
    ...COMMON_BY_PROCESS[intake.process], ...BY_ERP_AND_PROCESS[intake.process][intake.erp ?? 'other'],
  ];
  const warnings: IntakePreview['warnings'] = [];
  if (intake.erp === null) warnings.push({ code: 'erp_unknown', message: 'No ERP is named, so the questions use neutral wording. Name the ERP and preview again for its own questions.' });

  const newQuestions: QuestionRow[] = [];
  const existingMatches: IntakePreview['existingMatches'] = [];
  for (const row of rows) {
    const matches = existing.discovery.questions.filter(item => item.questionId === row.path);
    const match = matches.find(item => item.status === 'active') ?? matches[0];
    if (match) { existingMatches.push({ path: row.path, question: match.text, status: match.status === 'active' ? 'active' : 'retired' }); continue; }
    newQuestions.push(row);
    const twin = existing.discovery.questions.find(item => item.status === 'active' && normal(item.text) === normal(row.question));
    if (twin) warnings.push({ code: 'same_wording', path: row.path, message: `Question ${twin.questionId} already uses this wording under another reference.` });
  }

  const stated = facts(intake);
  const proposed = processText(intake);
  const current = existing.context.currentProcess;
  return {
    customerRef: intake.customerRef,
    process: intake.process,
    contextChanges: !proposed || normal(current) === normal(proposed) ? [] : [{ field: 'currentProcess', current, proposed, replaces: current.trim().length > 0 }],
    newQuestions,
    existingMatches,
    unresolved: (Object.keys(labels) as IntakeField[]).filter(field => field !== 'missingSamples' && !stated.some(row => row.field === field)).map(field => ({ field, label: labels[field] })),
    uncaptured: stated.filter(row => !isCaptured(existing, answers[row.field], row.value)).map(row => ({ ...row, label: labels[row.field], path: answers[row.field] })),
    missingSamples: [...intake.missingSamples],
    warnings,
  };
}
