import { createHash } from 'node:crypto';
import { z } from 'zod';
import { buildStructuredChangeReview, compareDelivery, ImpactError, renderImpact, revisedWorkCsv, type ChangeImpact, type StructuredChangeReview } from '../engagement/changeImpact';
import type { DeliveryAssessment } from '../engagement/deliveryAssessment';
import { CsvCellError } from '../engagement/deliveryCsv';
import { buildDeliveryPack, type DeliveryPack } from '../engagement/deliveryPack';
import type { EngagementDocument } from '../engagement/document';
import { buildEstimate, carryEstimate, compareEstimates, EstimateError, parseEstimate, renderEstimate, serializeEstimate, type EstimateChanges, type EstimateWorksheet } from '../engagement/estimateWorksheet';
import { buildStoredZip } from '../engagement/packages/custody';
import type { Readiness, TechnicalCheckResult } from '../engagement/readiness';

/** Private delivery files made from a frozen baseline. These functions only read the engagement. */
export class MaterialError extends Error {
  constructor(readonly code: string, readonly key?: string) { super(code); this.name = 'MaterialError'; }
}
const MAX_WORKSHEET_CHARS = 2 * 1024 * 1024;
const BaselineId = z.string().max(64);

export const EstimateFields = {
  baselineId: BaselineId, previousJson: z.string().max(MAX_WORKSHEET_CHARS).optional(),
  rows: z.array(z.object({ key: z.string().max(200), quantity: z.number().optional(), lowMinutes: z.number().optional(), highMinutes: z.number().optional(), rationale: z.string().max(2000).optional(), reviewerRef: z.string().max(200).optional() }).strict()).max(5000).optional(),
};
const EstimateFieldsSchema = z.object(EstimateFields).strict();
export interface EstimateMaterial { worksheet: EstimateWorksheet; json: string; html: string; text: string; changes?: EstimateChanges }

const findBaseline = (doc: EngagementDocument, id: string) => {
  const baseline = doc.history.baselines.find(item => item.id === id);
  if (!baseline) throw new MaterialError('baseline_mismatch');
  return baseline;
};
const isOutdated = (doc: EngagementDocument, id: string): boolean => doc.history.baselines[doc.history.baselines.length - 1]?.id !== id;
/** Without `rows`, a saved worksheet supplies the numbers. With `rows`, it is only compared. */
export function estimateMaterial(doc: EngagementDocument, { baselineId, previousJson, rows }: z.infer<typeof EstimateFieldsSchema>): EstimateMaterial {
  const baseline = findBaseline(doc, baselineId);
  const previous = previousJson === undefined ? undefined : parseEstimate(previousJson);
  if (previous === null) throw new MaterialError('estimate_file_invalid');
  try {
    const carried = previous ? carryEstimate(previous, baseline) : [];
    const worksheet = buildEstimate(baseline, rows ?? carried);
    const changes = previous ? compareEstimates(previous, worksheet) : undefined;
    return { worksheet, json: serializeEstimate(worksheet), ...renderEstimate(worksheet, changes, isOutdated(doc, baselineId)), ...(changes ? { changes } : {}) };
  } catch (cause) {
    if (cause instanceof EstimateError) throw new MaterialError(cause.code, cause.key);
    throw cause;
  }
}

/** A spreadsheet cell names its file, row and column. Its content stays out of the message. */
const refusal = (cause: unknown): unknown => cause instanceof CsvCellError ? new MaterialError(`cell_${cause.problem}`, `${cause.file}, row ${cause.row}, ${cause.column}`)
  : cause instanceof ImpactError ? new MaterialError(cause.code)
  : cause instanceof Error && cause.message === 'baseline_invalid' ? new MaterialError('baseline_invalid') : cause;

export interface PackMaterial { status: DeliveryPack['status']; blockers: string[]; needsReview: number; baselineRef: string; zipBase64: string; sha256: string; text: string }
/** The files for the delivery team in one ZIP. `files` is for checks on the content before it leaves the host. */
export function packMaterial(doc: EngagementDocument, baselineId: string, assessment: DeliveryAssessment, readiness: Readiness, checks?: Readonly<Record<string, TechnicalCheckResult>>): { pack: PackMaterial; files: DeliveryPack['files'] } {
  const baseline = findBaseline(doc, baselineId);
  try {
    const { status, blockers, review, files } = buildDeliveryPack(baseline, assessment, readiness, checks, isOutdated(doc, baselineId));
    const zip = buildStoredZip(files);
    return { files, pack: { status, blockers, needsReview: review.length, baselineRef: baseline.externalRef, zipBase64: zip.toString('base64'), sha256: createHash('sha256').update(zip).digest('hex'), text: files['walkthrough.md'] } };
  } catch (cause) { throw refusal(cause); }
}

export const ImpactFields = { beforeId: BaselineId, baselineId: BaselineId };
export interface ImpactMaterial { beforeRef: string; afterRef: string; externalScopeChanged: boolean; html: string; text: string; review: StructuredChangeReview; csv?: string; csvProblem?: { code: string; key?: string } }
/** The earlier baseline cannot be reworded, so a cell that no spreadsheet can keep costs only the list, not the report. */
function revisedList(impact: ChangeImpact): Pick<ImpactMaterial, 'csv' | 'csvProblem'> {
  try { return { csv: revisedWorkCsv(impact) }; } catch (cause) {
    const refused = refusal(cause); if (!(cause instanceof CsvCellError) || !(refused instanceof MaterialError)) throw cause;
    return { csvProblem: { code: refused.code, ...(refused.key === undefined ? {} : { key: refused.key }) } };
  }
}
export function impactMaterial(doc: EngagementDocument, { beforeId, baselineId }: { beforeId: string; baselineId: string }): ImpactMaterial {
  const before = findBaseline(doc, beforeId); const after = findBaseline(doc, baselineId);
  if (doc.history.baselines.indexOf(before) > doc.history.baselines.indexOf(after)) throw new MaterialError('baseline_order');
  try {
    const impact = compareDelivery(before, after);
    return {
      beforeRef: impact.beforeRef,
      afterRef: impact.afterRef,
      externalScopeChanged: impact.externalScopeChanged,
      ...renderImpact(impact, isOutdated(doc, baselineId)),
      review: buildStructuredChangeReview(before, after, impact),
      ...revisedList(impact),
    };
  } catch (cause) { throw refusal(cause); }
}
