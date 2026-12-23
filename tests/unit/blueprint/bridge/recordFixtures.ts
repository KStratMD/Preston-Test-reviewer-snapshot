import { sealRecord } from '../../../../src/blueprint/bridge/records';
import { digestCanonical } from '../../../../src/blueprint/engagement/canonical';
import { projectMapping } from '../../../../src/blueprint/bridge/projection';
import { readyEngagement, actor } from './readyEngagement';
import { deps } from './deps';
export const H = 'a'.repeat(64);
export const adapter = { adapterId: 'inert-offline', adapterVersion: '1', kind: 'inert', tierLabel: 'synthetic-only' };
export function preparedContent() {
 const f = readyEngagement(); const p = projectMapping(f.document, f.document.technical.mappings[0].id); if (!p.ok) throw Error('projection');
 return { kind: 'prepared', runId: 'run_00000001', actor, adapter, evidenceClass: 'synthetic', tenantRef: 'synthetic-tenant', engagementId: f.document.engagementId, baselineId: f.inputs.baselineId, baselineDigest: f.document.history.baselines[0].digest, coveredDigest: f.document.history.baselines[0].digest, contractDigest: f.inputs.contractValidation?.coveredContractDigest, mappingId: f.document.technical.mappings[0].id, mappingDesignDigest: f.inputs.technicalChecks?.[f.document.technical.mappings[0].id].coveredDesignDigest, descriptor: p.descriptor, descriptorDigest: digestCanonical(p.descriptor), acceptanceId: f.document.history.acceptances[0].id, acceptanceAudience: 'internal_full', acceptanceLabel: 'Recorded acceptance — not authenticated by this application', readiness: { technical_handoff_ready: 'met' } };
}
export function chain() {
 const d = deps(); const prepared = sealRecord(preparedContent(), null, d);
 const common = { runId: prepared.runId, actor: { ...actor, ref: 'binder' }, adapter, evidenceClass: 'synthetic' };
 const binding = { tenantRef: 'synthetic-tenant', sourceSystemRef: 'sys_00000001', targetSystemRef: 'sys_00000002', sourceEntity: 'Order', targetEntity: 'salesorder', adapterSchemaDigest: H, ownershipCoverage: [{ operation: 'create', policyRef: 'own_00000001' }] };
 const bound = sealRecord({ ...common, kind: 'bound', preparedDigest: prepared.digest, ...binding, bindingDigest: digestCanonical(binding) }, prepared, d);
 const reviewed = sealRecord({ ...common, actor: { ...actor, ref: 'reviewer' }, kind: 'reviewed', preparedDigest: prepared.digest, boundDigest: bound.digest, acceptanceId: prepared.kind === 'prepared' ? prepared.acceptanceId : '', outcome: 'passed', permissionStatement: 'Review grants no runtime permission' }, bound, d);
 return [prepared, bound, reviewed];
}
/** Recompute every link and existing digest reference; leave deliberately dangling refs intact. */
export function rehash(records: ReturnType<typeof chain>) {
 const remapped = new Map<string, string>();
 return records.map((record, i) => {
  const { digest: oldDigest, ...body } = record;
  const content = { ...body, seq: i, prevDigest: i ? records[i - 1].digest : null };
  for (const key of ['preparedDigest', 'boundDigest', 'attemptDigest', 'outcomeDigest', 'expectedHead'] as const) {
   if (key in content) { const refs = content as unknown as Record<string, unknown>; const prior = refs[key]; if (typeof prior === 'string' && remapped.has(prior)) refs[key] = remapped.get(prior); }
  }
  const sealed = { ...content, digest: digestCanonical(content) };
  remapped.set(oldDigest, sealed.digest); records[i] = sealed; return sealed;
 });
}
