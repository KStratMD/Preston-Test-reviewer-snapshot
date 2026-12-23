import { createHash } from 'node:crypto';
import { issuedPackage, type DeliveryAssessment } from '../deliveryAssessment';
import type { EngagementDocument } from '../document';
import type { Block } from './blocks';
import { snapshotDocument } from './generate';
import { printablePage } from './printablePage';
import { audienceProjectionDigest, projectBaseline, type ProjectedPackageModel } from './projection';

/** Draft layout. Squire has not approved a client template yet, and every copy says so. */
export const CLIENT_BRIEF_TEMPLATE = 1;
const COMPANION = 'Companion summary · review the referenced package';
const REFUSAL = 'The client brief cannot be made from this baseline.';
const DISCUSSION = 'Discussion draft. Not issued for a formal response.';

/** Role names a client may see. Anything else could be a person, a private note or an internal code. */
const ROLE_LABELS: ReadonlyMap<string, string> = new Map([
  ['client_lead', 'Client lead'], ['sponsor', 'Sponsor'], ['project_sponsor', 'Project sponsor'], ['project_manager', 'Project manager'],
  ['engagement_lead', 'Engagement lead'], ['delivery_lead', 'Delivery lead'], ['delivery_manager', 'Delivery manager'], ['implementation_lead', 'Implementation lead'],
  ['integration_architect', 'Integration architect'], ['integration_engineer', 'Integration engineer'], ['data_lead', 'Data lead'], ['test_lead', 'Test lead'], ['support_lead', 'Support lead'],
  ['finance_lead', 'Finance lead'], ['finance_engineer', 'Finance engineer'], ['controller', 'Controller'], ['operations_lead', 'Operations lead'], ['warehouse_lead', 'Warehouse lead'],
]);
const roleLabel = (role: string): string => ROLE_LABELS.get(role.trim().toLowerCase().replace(/[\s-]+/g, '_')) ?? 'Role to confirm';


export interface ClientBrief {
  html: string;
  /** The same content as plain Markdown, for the on-screen preview. */
  text: string;
  sha256: string; baselineRef: string; projectionDigest: string; templateVersion: number; status: 'discussion_draft' | 'issued';
  /** The client rejected this baseline and the rejection still stands, whether or not its receipt was chosen. */
  rejected?: true;
}

const heading = (text: string): Block => ({ kind: 'heading', level: 1, text });
const paragraph = (text: string): Block => ({ kind: 'paragraph', text });
const list = (items: string[], empty: string): Block => items.length ? { kind: 'list', items } : paragraph(empty);
const table = (headers: string[], rows: string[][], empty: string): Block => rows.length ? { kind: 'table', headers, rows } : paragraph(empty);

/** The only place that reads the projection. Each client field is named here, so a new projection field stays out until someone adds it. */
function briefBlocks(model: ProjectedPackageModel): Block[] {
  const titles = new Map(model.deliverables.map(item => [item.ref, item.title]));
  return [
    heading('Outcome'), list(model.outcomes.map(item => item.statement), 'No outcome is recorded in the shared scope.'),
    heading('Included work'), list([...model.inclusions, ...model.requirements].map(item => item.statement), 'No included work is recorded in the shared scope.'),
    heading('Excluded work'), list(model.exclusions.map(item => item.statement), 'No excluded work is recorded in the shared scope.'),
    heading('Decisions'), table(['Decision', 'Choice'], model.decisions.map(item => [item.statement, item.selectedValue?.trim() || 'Stated in the decision']), 'No decision is recorded in the shared scope.'),
    heading('Milestones'), list(model.milestones.map(item => item.title), 'No milestone is recorded in the shared scope.'),
    paragraph('This summary does not give dates. Agree them separately.'),
    heading('Deliverables and who is responsible'), table(['Deliverable', 'Responsible role'], model.deliverables.map(item => [item.title, roleLabel(item.responsibleRole)]), 'No deliverable is recorded in the shared scope.'),
    heading('How the work is accepted'), table(['Criterion', 'Deliverable', 'Tolerance'], model.acceptanceCriteria.map(item => [
      item.statement,
      item.deliverableRefs?.map(ref => titles.get(ref)).filter((title): title is string => title !== undefined).join('; ') || 'Not linked to a deliverable',
      item.tolerance.value ?? (item.tolerance.required ? 'Tolerance needed, not stated yet' : 'None stated'),
    ]), 'No acceptance criterion is recorded in the shared scope.'),
    heading('Open items'), list(model.gaps, 'The shared records list no open items.'),
    paragraph('This list covers shared records only. It does not show that discovery is complete.'),
    heading('How to respond'),
    { kind: 'list', items: [
      'Read the package with the reference above. This summary does not replace it.',
      'Reply to the message that carried the package: accept, accept with conditions, or reject and say what has to change.',
      'No reply is not an acceptance. This page is not a contract and has no place to sign.',
    ] },
  ];
}

/** Makes a one-page client summary of the External projection. The five package files are not read or changed. */
export function buildClientBrief(doc: EngagementDocument, baselineId: string, assessment?: DeliveryAssessment): ClientBrief {
  try {
    const baseline = doc.history.baselines.find(item => item.id === baselineId);
    if (!baseline) throw new Error('missing');
    snapshotDocument(doc, baseline); // the same integrity and attachment checks a package gets
    const model = projectBaseline(baseline, 'external_review');
    const projectionDigest = audienceProjectionDigest(model);
    const issued = issuedPackage(doc, baselineId, projectionDigest, assessment);
    const rejected = doc.history.acceptances.some(row => row.baselineId === baselineId && row.audience === 'external_review' && row.disposition === 'rejected' && !row.revokedAt && !row.supersededById);
    const counts = issued && !rejected && (assessment?.state === 'current_external' || (assessment?.state === 'zip_checked' && assessment.reasons.every(reason => reason === 'response_receipt_missing'))
      || (assessment?.state === 'response_recorded' && !assessment.reasons.some(reason => reason === 'response_rejected' || reason === 'later_response_recorded')));
    const status = counts ? 'issued' as const : 'discussion_draft' as const;
    const notice = status === 'issued' && issued ? `Issued for response with package ${issued.packageId}.` : DISCUSSION;
    const reference = `Package reference: ${model.baselineRef}. External content digest: ${projectionDigest}. Draft template ${CLIENT_BRIEF_TEMPLATE}, not yet approved by Squire for sending.`;
    const { html, text } = printablePage({ title: 'Scope summary', banner: COMPANION, notice, reference, blocks: briefBlocks(model) });
    return { html, text, sha256: createHash('sha256').update(html, 'utf8').digest('hex'), baselineRef: model.baselineRef, projectionDigest, templateVersion: CLIENT_BRIEF_TEMPLATE, status, ...(rejected ? { rejected } : {}) };
  } catch {
    // The caller may show this message, so it never repeats private content or diagnostics.
    throw new Error(REFUSAL);
  }
}
