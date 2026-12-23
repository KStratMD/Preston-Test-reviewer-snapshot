import { acceptanceState, coveredDigest, verifyBaseline } from '../engagement/baselines';
import { audienceProjectionDigest, projectBaseline } from '../engagement/packages/projection';
import { digestCanonical } from '../engagement/canonical';
import { projectTechnicalContract } from '../engagement/contract';
import { mappingDesignDigest } from '../engagement/readiness';
import type { BridgeRecord } from './contracts';
import type { Binding } from './ports';
import { projectMapping } from './projection';
type Prepared = Extract<BridgeRecord, { kind: 'prepared' }>;
type Bound = Extract<BridgeRecord, { kind: 'bound' }>;
export interface UpstreamDigests { coveredDigest: string; baselineDigest: string; contractDigest: string; mappingDesignDigest: string; descriptorDigest: string; bindingDigest: string }
/** Missing/ambiguous upstream data and projection failures are staleness, not prepare errors. */
export function recomputeUpstream(raw: unknown, prepared: Prepared, binding: Binding): UpstreamDigests | undefined {
 try {
  const document = raw as Parameters<typeof projectTechnicalContract>[0]; if (document.engagementId !== prepared.engagementId) return undefined;
  const baselines = document.history.baselines.filter(b => b.id === prepared.baselineId); const mappings = document.technical.mappings.filter(m => m.id === prepared.mappingId && m.status === 'active');
  if (baselines.length !== 1 || mappings.length !== 1 || !verifyBaseline(baselines[0]).ok) return undefined;
  const contract = projectTechnicalContract(document); const projection = projectMapping(document, prepared.mappingId); if (!contract.ok || !projection.ok) return undefined;
  return { coveredDigest: coveredDigest(document), baselineDigest: baselines[0].digest, contractDigest: contract.digest, mappingDesignDigest: mappingDesignDigest(mappings[0]), descriptorDigest: digestCanonical(projection.descriptor), bindingDigest: digestCanonical(binding) };
 } catch { return undefined; }
}
export function sameUpstream(prepared: Prepared, bound: Bound | undefined, actual: UpstreamDigests | undefined): boolean {
 return !!actual && actual.coveredDigest === prepared.coveredDigest && actual.baselineDigest === prepared.baselineDigest && actual.contractDigest === prepared.contractDigest && actual.mappingDesignDigest === prepared.mappingDesignDigest && actual.descriptorDigest === prepared.descriptorDigest && (!bound || actual.bindingDigest === bound.bindingDigest);
}
/** Six-digest admission precedes this separate effective-acceptance revalidation. */
export function currentAcceptance(raw: unknown, prepared: Prepared): boolean {
 try {
  const document = raw as Parameters<typeof projectTechnicalContract>[0];
  const state = acceptanceState(document, prepared.baselineId, (id, audience) => {
   try { const baseline = document.history.baselines.find(b => b.id === id); return baseline ? audienceProjectionDigest(projectBaseline(baseline, audience)) : undefined; } catch { return undefined; }
  });
  const entries = document.history.acceptances.filter(a => a.id === state.acceptanceId);
  return state.current && state.acceptanceId === prepared.acceptanceId && entries.length === 1 && entries[0].audience === prepared.acceptanceAudience && entries[0].disposition === 'accepted' && entries[0].conditions.length === 0;
 } catch { return false; }
}
