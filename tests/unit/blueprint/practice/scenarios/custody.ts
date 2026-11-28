// Deterministic builder for the C3 custody-comparison assets: one synthetic engagement at `current`, plus an older save,
// a newer save and a conflicting save (same revision, different content). Committed as bundled practice data; the asset
// suite pins committed bytes to this build. Test tooling only.
import { serializeEngagement } from '../../../../../src/blueprint/engagement/serialize';
import type { EngagementDocument } from '../../../../../src/blueprint/engagement/document';
import { Author, T_D, deps } from '../curriculumAuthoring';

export const CUSTODY_SAVED_AT = '2026-09-16T12:30:00.000Z';
export function buildCustodyAssets(): Record<'current' | 'older' | 'newer' | 'conflicting', string> {
  const a = Author.create(deps(0xdc000001, T_D), { title: 'Synthetic custody comparison engagement', customerRef: 'synthetic-custody-ref', profile: 'business_only', responsibleStaffRole: 'engagement_lead' });
  a.edit({ op: 'set_context', patch: { purpose: 'Practise comparing saved engagement files', currentProcess: 'Saves are emailed between staff', deliveryProcess: 'Scope review' } })
    .add('outcome', { statement: 'One authoritative engagement save per engagement', shareable: false }, 'outcome');
  const older: EngagementDocument = a.doc;
  const branch = new Author(older, deps(0xdc100001, T_D));
  a.add('exclusion', { statement: 'Payroll', shareable: false }, 'exclusion');
  const current = a.doc;
  a.add('constraint', { statement: 'Saves stay on the staff drive' }, 'constraint');
  const newer = a.doc;
  branch.add('dependency', { statement: 'Shared drive access' }, 'dependency'); // same revision as current, different content
  const conflicting = branch.doc;
  if (conflicting.revision.number !== current.revision.number) throw new Error('conflicting save must share the current revision');
  return { current: serializeEngagement(current, CUSTODY_SAVED_AT), older: serializeEngagement(older, CUSTODY_SAVED_AT), newer: serializeEngagement(newer, CUSTODY_SAVED_AT), conflicting: serializeEngagement(conflicting, CUSTODY_SAVED_AT) };
}
