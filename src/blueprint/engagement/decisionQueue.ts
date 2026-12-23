import type { EngagementDocument } from './document';
import { digestCanonical } from './canonical';
import type { Finding, Readiness } from './readiness';
import { findRecord, type RecordRef } from './records';

/** The same rule as in readiness.ts. That file is pinned by the bridge proof, so the rule is repeated here and a test keeps the two equal. */
export const resolvedByDecision = (doc: Pick<EngagementDocument, 'decisions'>, id: string | undefined): boolean => !!id && doc.decisions.some(d => d.id === id && d.status === 'active'
  && !d.supersededById && d.revokedReason === undefined && (!!d.statement.trim() || !!d.selectedValue?.trim()) && !!d.rationale.trim() && !!d.responsibleRole.trim());

/** Whether an unknown is settled, by the rules in readiness.ts: a current decision, or a complete and reviewable assumption. Only a decision settles a critical unknown that blocks technical handoff. */
export function unknownSettled(doc: Pick<EngagementDocument, 'decisions'> & { scope: Pick<EngagementDocument['scope'], 'assumptions'> }, row: EngagementDocument['scope']['unknowns'][number]): boolean {
  const { resolution } = row;
  if (resolution?.kind === 'decision') return resolvedByDecision(doc, resolution.decisionId);
  if (resolution?.kind !== 'assumption' || (row.critical && row.blocks.includes('technical_handoff'))) return false;
  return doc.scope.assumptions.some(item => item.id === resolution.assumptionId && item.status === 'active' && item.reviewable && [item.statement, item.ownerRole, item.condition].every(text => !!text.trim()));
}

/**
 * Works out what still needs a person, from the records and the readiness results. Nothing is stored: the list is made
 * again after each edit, so a record is the only place where a status changes.
 */
export type DecisionStage = 'business_review' | 'technical_handoff' | 'scope_acceptance';
export type CheckArea = 'scope' | 'cost' | 'ownership' | 'posting' | 'timing' | 'reconciliation' | 'acceptance';
export interface DecisionItem {
  /** Stable while the cause stays the same. */
  key: string;
  kind: 'contradiction' | 'unknown' | 'question' | 'follow_up' | 'finding';
  /** The readiness finding behind the row, if there is one. */
  code: string | null;
  /** Internal wording. Never copy it into text for a recipient. */
  subject: string;
  refs: RecordRef[];
  responseIds: string[];
  evidenceRefs: RecordRef[];
  reasons: string[];
  /** The earliest stage this blocks, or null when it blocks none. */
  stage: DecisionStage | null;
  /** The role already recorded, or null. Never a guess. */
  owner: string | null;
  nextAction: string;
  /** Suggested checks, found by words in the subject. They do not say that anything changed. */
  checks: { area: CheckArea; check: string }[];
}

const STAGE_ORDER: (DecisionStage | null)[] = ['business_review', 'technical_handoff', 'scope_acceptance', null];
const CHECKS: { area: CheckArea; words: RegExp; check: string }[] = [
  { area: 'scope', words: /\b(?:scope|includ\w+|exclu\w+|requirements?)\b/i, check: 'Compare the inclusions and exclusions with the answer before the next freeze.' },
  { area: 'cost', words: /\b(?:costs?|prices?|fees?|budgets?|estimates?|rates?|hours)\b/i, check: 'Check the estimate and the commercial inputs again.' },
  { area: 'ownership', words: /\b(?:owns?|owners?|ownership|owned|responsib\w+|maintains?|system of record)\b/i, check: 'Check the ownership rule for each object named.' },
  { area: 'posting', words: /\b(?:posts?|posted|postings?|ledger|accounts?|accounting|journals?|tax|currenc\w+|revenue|invoic\w+)\b/i, check: 'Work one example through to its account, date and entity with the finance owner.' },
  { area: 'timing', words: /\b(?:cutoff|close[sd]?|periods?|settle\w*|settlement|late|delay\w*|deadline|schedule\w*|time ?zones?)\b/i, check: 'Work one example on each side of the cutoff.' },
  { area: 'reconciliation', words: /\b(?:reconcil\w+|tie-?out|tolerances?|duplicates?|refunds?|balances?|match\w*)\b/i, check: 'Name the totals to compare and the difference allowed.' },
  { area: 'acceptance', words: /\b(?:accept\w*|approv\w+|sign-?off|criteri\w+)\b/i, check: 'Check the acceptance criteria and who may approve them.' },
];
const normal = (text: string): string => text.trim().replace(/\s+/g, ' ').toLowerCase();
const role = (value: unknown): string | null => typeof value === 'string' && value.trim() ? value.trim() : null;
const sameRef = (a: RecordRef, b: RecordRef): boolean => a.type === b.type && a.id === b.id;
const byText = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;

/** Blocking stage first, then due date with undated rows last, then key. */
export function orderDecisions(items: readonly DecisionItem[], due: ReadonlyMap<string, string> = new Map()): DecisionItem[] {
  const last = '9999-99-99';
  return [...items].sort((a, b) => STAGE_ORDER.indexOf(a.stage) - STAGE_ORDER.indexOf(b.stage)
    || byText(due.get(a.key) ?? last, due.get(b.key) ?? last) || byText(a.key, b.key));
}

export function buildDecisionQueue(doc: EngagementDocument, readiness: Readiness): DecisionItem[] {
  const rows = new Map<string, DecisionItem>();
  const add = (row: Omit<DecisionItem, 'checks' | 'evidenceRefs' | 'code' | 'stage' | 'responseIds'> & Partial<Pick<DecisionItem, 'responseIds'>>): DecisionItem => {
    const held = rows.get(row.key);
    if (held) {
      held.reasons.push(...row.reasons.filter(reason => !held.reasons.includes(reason)));
      held.refs.push(...row.refs.filter(ref => !held.refs.some(other => sameRef(ref, other))));
      return held;
    }
    const item: DecisionItem = { ...row, refs: [...row.refs], reasons: [...row.reasons], code: null, stage: null, responseIds: row.responseIds ?? [], evidenceRefs: [], checks: [] };
    rows.set(item.key, item);
    return item;
  };
  const addContradiction = (id: string): DecisionItem | null => {
    const row = doc.discovery.contradictions.find(item => item.id === id); if (!row) return null;
    const question = doc.discovery.questions.find(item => item.id === row.questionId);
    return add({ key: `contradiction:${id}`, kind: 'contradiction', subject: question?.text ?? 'Conflicting answers', refs: [{ type: 'contradiction', id }, { type: 'question', id: row.questionId }],
      responseIds: [...row.responseIds], reasons: ['The recorded answers conflict and no current decision chooses between them.'], owner: null, nextAction: 'Resolve it with a decision, a rationale and a responsible role.' });
  };
  const addUnknown = (id: string): DecisionItem | null => {
    const row = doc.scope.unknowns.find(item => item.id === id); if (!row) return null;
    return add({ key: `unknown:${id}`, kind: 'unknown', subject: row.statement, refs: [{ type: 'unknown', id }], reasons: [], owner: role(row.ownerRole), nextAction: role(row.resolutionCondition) ?? 'Record what would resolve it.' });
  };

  // Readiness decides whether a contradiction or an unknown still blocks a stage.
  const stages: [DecisionStage, Finding[]][] = [
    ['business_review', readiness.stages.business_review_ready.findings],
    ['technical_handoff', readiness.stages.technical_handoff_ready.findings],
    ['scope_acceptance', readiness.stages.scope_acceptance_recorded.findings],
  ];
  for (const [stage, findings] of stages) for (const found of findings) {
    const only = found.records.length === 1 ? found.records[0] : null;
    const item = (only?.type === 'contradiction' && addContradiction(only.id)) || (only?.type === 'unknown' && addUnknown(only.id)) || add({
      // Findings without one record are told apart by their message, so two causes never share a row.
      key: `finding:${found.code}:${only ? only.id : digestCanonical({ message: found.message }).slice(0, 12)}`, kind: 'finding', subject: found.message, refs: found.records,
      reasons: [], owner: only ? recordedOwner(doc, only) : null, nextAction: found.nextAction,
    });
    if (!item.reasons.includes(found.message)) item.reasons.push(found.message);
    item.code ??= found.code; item.stage ??= stage;
  }

  for (const row of doc.discovery.contradictions) if (row.status === 'active' && (row.state === 'open' || !resolvedByDecision(doc, row.decisionId))) addContradiction(row.id);
  for (const row of doc.scope.unknowns) {
    if (row.status !== 'active' || unknownSettled(doc, row)) continue;
    const item = addUnknown(row.id);
    if (item && !item.reasons.length) item.reasons.push('No decision or reviewable assumption settles this.');
  }
  for (const row of doc.discovery.questions) {
    if (row.status !== 'active' || row.applicability === 'not_applicable') continue;
    const answers = doc.discovery.responses.filter(item => item.status === 'active' && item.questionId === row.id && item.text.trim() !== '');
    const conflicts = doc.discovery.contradictions.filter(item => item.status === 'active' && item.questionId === row.id);
    // A conflict row, open or settled, speaks for this question only while it covers every answer.
    if (conflicts.some(item => answers.every(answer => item.responseIds.includes(answer.id))) && answers.length) continue;
    if (answers.length && new Set(answers.map(item => normal(item.text))).size < 2) continue;
    const undecided = row.applicability === 'undecided' ? ' Nobody has said whether this question applies.' : '';
    add({ key: `question:${row.id}`, kind: 'question', subject: row.text, refs: [{ type: 'question', id: row.id }], responseIds: answers.map(item => item.id), owner: null,
      reasons: [answers.length ? 'The recorded answers differ and have not been compared.' : `No answer is recorded.${undecided}`],
      nextAction: answers.length ? 'Compare the answers. Record a conflict, or retire an answer that no longer applies.' : 'Ask the question and record each answer.' });
  }
  for (const row of doc.discovery.followUps) {
    if (row.status !== 'active' || row.state !== 'open') continue;
    add({ key: `follow_up:${row.id}`, kind: 'follow_up', subject: row.text, refs: [{ type: 'follow_up', id: row.id }], reasons: ['The follow-up is open.'], owner: role(row.ownerRole), nextAction: role(row.condition) ?? 'Record what would close it.' });
  }

  for (const item of rows.values()) {
    const linked = doc.links.filter(link => (link.kind === 'evidenced_by' || link.kind === 'derived_from') && item.refs.some(ref => ref.type === link.from.type && ref.id === link.from.id)).map(link => link.to as RecordRef);
    for (const ref of [...item.responseIds.map((id): RecordRef => ({ type: 'response', id })), ...linked]) if (!item.evidenceRefs.some(other => sameRef(ref, other))) item.evidenceRefs.push(ref);
    if (item.kind !== 'finding') item.checks = CHECKS.filter(entry => entry.words.test(item.subject)).map(({ area, check }) => ({ area, check }));
  }
  return orderDecisions([...rows.values()]);
}

function recordedOwner(doc: EngagementDocument, ref: RecordRef): string | null {
  const row = findRecord(doc, ref) as { ownerRole?: unknown; responsibleRole?: unknown } | undefined;
  return role(row?.ownerRole) ?? role(row?.responsibleRole);
}
