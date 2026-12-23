import { coveredDigest, latestBaseline } from './baselines';
import type { EngagementDocument } from './document';

export type DeliveryState = 'unverified' | 'manifest_only' | 'zip_checked' | 'response_recorded' | 'current_external' | 'stale';
export type DeliveryReason =
  | 'issue_receipt_missing' | 'issue_receipt_invalid' | 'engagement_mismatch' | 'baseline_mismatch'
  | 'zip_missing' | 'package_audience_mismatch' | 'package_integrity_mismatch' | 'zip_differs_from_issue' | 'draft_changed_since_baseline' | 'newer_baseline'
  | 'response_receipt_missing' | 'response_receipt_invalid' | 'response_mismatch' | 'response_before_review' | 'response_predates_package' | 'date_after_recording'
  | 'response_revoked' | 'response_superseded' | 'response_rejected' | 'conditions_open' | 'awaiting_reconfirmation' | 'later_response_recorded'
  | 'external_refreeze_required' | 'delivery_not_confirmed' | 'delivery_reference_mismatch';
/** The package that was verified. Present only once the exact ZIP matched its issue receipt and the current baseline. */
export interface IssuedPackage { baselineId: string; projectionDigest: string; packageId: string }
export interface DeliveryAssessment { state: DeliveryState; reasons: DeliveryReason[]; issued?: IssuedPackage }

/** The issued package an assessment vouches for, if it is about this baseline, this projection and the current draft. */
export function issuedPackage(doc: EngagementDocument, baselineId: string, projectionDigest: string, assessment: DeliveryAssessment | undefined): IssuedPackage | undefined {
  const issued = assessment?.issued;
  if (!issued || issued.baselineId !== baselineId || issued.projectionDigest !== projectionDigest) return undefined;
  if (!['zip_checked', 'response_recorded', 'current_external'].includes(assessment.state)) return undefined;
  const baseline = latestBaseline(doc);
  return baseline?.id === baselineId && coveredDigest(doc) === baseline.digest ? issued : undefined;
}
