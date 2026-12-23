import { coveredDigest, latestBaseline } from '../engagement/baselines';
import type { DecisionItem } from '../engagement/decisionQueue';
import type { EngagementDocument } from '../engagement/document';
import type { Readiness } from '../engagement/readiness';
import type { RecordRef } from '../engagement/records';

/**
 * What a person needs when they open a saved engagement: which file this is, what is open, and what has to be checked
 * again. It is made from the open document each time. Nothing here is stored.
 */
export interface ResumeSummary {
  engagementId: string;
  title: string;
  customerRef: string;
  revision: number;
  /** Missing until the engagement has been saved once. */
  savedAt?: string;
  latestBaseline: { id: string; createdAt: string; draftChanged: boolean } | null;
  /** True only while this session holds passing checks for the current design. A saved file never carries them. */
  currentTechnicalProof: boolean;
  /** Every open item, the ones that block the earliest stage first. */
  pending: Pick<DecisionItem, 'key' | 'code' | 'subject' | 'stage' | 'nextAction' | 'refs'>[];
  recheck: { kind: 'technical_checks' | 'baseline' | 'receipts' | 'agenda_dates'; message: string; refs: RecordRef[] }[];
}

/** Checks that a person has to run again, as opposed to a design that needs a repair. */
const RERUN = new Set(['synthetic_tests_not_run', 'synthetic_tests_stale', 'synthetic_tests_failed', 'contract_validation_not_run', 'contract_validation_stale', 'contract_validation_failed']);

export function resumeSummary(doc: EngagementDocument, readiness: Readiness, items: readonly DecisionItem[]): ResumeSummary {
  const technical = readiness.stages.technical_handoff_ready;
  const rerun = technical.findings.filter(row => RERUN.has(row.code));
  const baseline = latestBaseline(doc);
  const draftChanged = !!baseline && coveredDigest(doc) !== baseline.digest;
  const recheck: ResumeSummary['recheck'] = [];
  if (rerun.length) recheck.push({ kind: 'technical_checks', message: 'Run the mapping checks again. Their results are not saved in the engagement file.', refs: rerun.flatMap(row => row.records) });
  if (draftChanged) recheck.push({ kind: 'baseline', message: 'The draft changed after the latest baseline. Freeze a new baseline before you generate a package to send.', refs: [] });
  if (baseline) recheck.push({ kind: 'receipts', message: 'If a package was sent, check the sent ZIP against its issue receipt and any response receipt. This file does not hold them.', refs: [] });
  if (items.some(item => item.kind !== 'finding')) recheck.push({ kind: 'agenda_dates', message: 'If you keep a dates file, load it again. Due dates are not in this file, and some may no longer apply.', refs: [] });
  return {
    engagementId: doc.engagementId, title: doc.context.title, customerRef: doc.context.customerRef, revision: doc.revision.number, savedAt: doc.revision.savedAt,
    latestBaseline: baseline ? { id: baseline.id, createdAt: baseline.createdAt, draftChanged } : null,
    currentTechnicalProof: technical.integrationReady === true && doc.technical.mappings.some(row => row.status === 'active' && row.selectedForDelivery),
    pending: items.map(({ key, code, subject, stage, nextAction, refs }) => ({ key, code, subject, stage, nextAction, refs })),
    recheck,
  };
}
