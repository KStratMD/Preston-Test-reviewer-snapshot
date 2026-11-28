import { syntheticEngagement, T0 } from '../engagement/fixtures';
import { createBaseline, recordAcceptance } from '../../../../src/blueprint/engagement/baselines';
import { deriveReadiness, mappingDesignDigest, type ReadinessInputs } from '../../../../src/blueprint/engagement/readiness';
import { projectTechnicalContract } from '../../../../src/blueprint/engagement/contract';
import { projectBaseline, audienceProjectionDigest, type Audience } from '../../../../src/blueprint/engagement/packages/projection';
import { deps } from './deps';
export const CANARY = 'P5-UNMAPPED-PAYLOAD-9f73';
export const PASSTHROUGH = 'P5-PASSTHROUGH-7ac4';
export function readyEngagement(audience: Audience = 'internal_full', edit?: (doc: ReturnType<typeof syntheticEngagement>) => void) {
  const doc = syntheticEngagement(); const d = deps();
  // 1. Supply the missing target external key.
  doc.technical.objects[1].keyFields = ['externalId'];
  // 2. Resolve the critical technical unknown with a substantive responsible decision.
  doc.decisions.push({ id: 'dec_000000a1', status: 'active', shareable: false, statement: 'Use zero minor units', rationale: 'Synthetic exact tie-out', responsibleRole: 'finance_lead', decidedAt: T0 });
  doc.scope.unknowns[0].resolution = { kind: 'decision', decisionId: 'dec_000000a1' };
  // 3. Specify the required tolerance; 4. disposition the risk.
  doc.delivery.acceptanceCriteria[0].tolerance.value = '0 minor units';
  doc.scope.risks[0].disposition = 'accepted for synthetic offline checks';
  // 5. Select a mapping with golden cases and distinct unmapped/passthrough canaries.
  doc.technical.mappings[0].selectedForDelivery = true;
  doc.technical.mappings[0].goldenCases[0].input.fields = { name: PASSTHROUGH, extra: CANARY };
  doc.technical.mappings[0].goldenCases[0].expected = { fields: { externalId: PASSTHROUGH } };
  edit?.(doc);
  const c = projectTechnicalContract(doc); if (!c.ok) throw Error('Fixture contract cannot project: ' + JSON.stringify(c));
  // 6. Supply passing technical checks and whole-contract validation bound to actual digests.
  const inputs: ReadinessInputs = { technicalChecks: Object.fromEntries(doc.technical.mappings.map(m => [m.id, { ok: true, issues: [] as string[], goldenPassed: m.goldenCases.length, goldenTotal: m.goldenCases.length, coveredDesignDigest: mappingDesignDigest(m) }])), contractValidation: { ok: true, issues: [], reasons: [], coveredContractDigest: c.digest } };
  // 7. Create a genuine P2 baseline and independently compute the accepted audience digest.
  const frozen = createBaseline(doc, d); if (frozen.ok === false) throw Error(frozen.message);
  const audienceDigest = audienceProjectionDigest(projectBaseline(frozen.baseline, audience));
  const accepted = recordAcceptance(frozen.document, { baselineId: frozen.baseline.id, audience, audienceDigest, actorRole: 'sponsor', actorRef: 'synthetic-sponsor', sourceRef: 'offline-fixture', disposition: 'accepted', conditions: [] }, d);
  if (accepted.ok === false) throw Error(accepted.message);
  inputs.baselineId = frozen.baseline.id;
  inputs.audienceDigestFor = (id, a) => { const b = accepted.document.history.baselines.find(x => x.id === id); return b ? audienceProjectionDigest(projectBaseline(b, a)) : undefined; };
  const technical = deriveReadiness(accepted.document, inputs).stages.technical_handoff_ready;
  if (technical.status !== 'met' || technical.findings.length) throw Error('Fixture readiness drift: ' + JSON.stringify(technical));
  return { document: structuredClone(accepted.document), inputs };
}
export const actor = { role: 'architect', ref: 'preparer', authentication: 'operator_recorded' as const };
export function prepareInput(f = readyEngagement()) { return { document: f.document, baselineId: f.inputs.baselineId, mappingId: f.document.technical.mappings[0].id, actor, technicalChecks: f.inputs.technicalChecks, contractValidation: f.inputs.contractValidation }; }
