import { z } from 'zod';
import { projectTechnicalContract } from '../engagement/contract';
import { deriveReadiness, mappingDesignDigest, type ReadinessInputs } from '../engagement/readiness';
import { acceptanceState, verifyBaseline, verifyBaselineAttachments, coveredDigest } from '../engagement/baselines';
import { audienceProjectionDigest, projectBaseline, ProjectionError } from '../engagement/packages/projection';
import { digestCanonical } from '../engagement/canonical';
import { ActorSchema, Text, withinBounds, type RefusalCode } from './contracts';
import { checkMappingEligibility, projectMapping } from './projection';
import { commandPrepare, inertIdentity, type BridgeCoordinator } from './coordinator';
type Document = Parameters<typeof projectTechnicalContract>[0];
const TechnicalCheck = z.object({ ok: z.boolean(), issues: z.array(Text).max(100), goldenPassed: z.number().int().min(0).max(10000), goldenTotal: z.number().int().min(0).max(10000), coveredDesignDigest: z.string().max(256) }).strict();
const ContractValidation = z.object({ ok: z.boolean(), issues: z.array(Text).max(100), reasons: z.array(Text).max(100), coveredContractDigest: z.string().max(256) }).strict();
export const PrepareInputSchema = z.object({ document: z.unknown(), baselineId: Text, mappingId: Text, actor: ActorSchema, technicalChecks: z.record(z.string(), TechnicalCheck).optional(), contractValidation: ContractValidation.optional() }).strict();
export const refused = (code: RefusalCode) => ({ status: 'refused' as const, code });
/** Only the shipped owner's admission path may turn this assessment into a registration. */
export function assessPrepare(input: unknown, adapter: unknown, tenantRef: string) {
 if (!withinBounds(input)) return { ok: false as const, response: refused('bounds_exceeded') };
 let snapshot: unknown;
 try { snapshot = structuredClone(input); } catch { return { ok: false as const, response: refused('bounds_exceeded') }; }
 if (!withinBounds(snapshot)) return { ok: false as const, response: refused('bounds_exceeded') };
 const parsed = PrepareInputSchema.safeParse(snapshot);
 if (!parsed.success) return { ok: false as const, response: refused('bounds_exceeded') };
 const identity = inertIdentity(adapter); if (!identity) return { ok: false as const, response: refused('live_adapter_not_admitted') };
 const { document: raw, baselineId, mappingId, actor, technicalChecks, contractValidation } = parsed.data;
 if (actor.authentication !== 'operator_recorded') return { ok: false as const, response: refused('live_adapter_not_admitted') };
 const document = raw as Document;
 try {
  const contract = projectTechnicalContract(document);
  if (!contract.ok) return { ok: false as const, response: refused('contract_projection_failed') };
  const audienceDigestFor: NonNullable<ReadinessInputs['audienceDigestFor']> = (id, audience) => {
   const baseline = document.history.baselines.find(b => b.id === id); if (!baseline) return undefined;
   try { return audienceProjectionDigest(projectBaseline(baseline, audience)); } catch (error) { if (error instanceof ProjectionError) return undefined; throw error; }
  };
  const readiness = deriveReadiness(document, { baselineId, technicalChecks, contractValidation, audienceDigestFor });
  if (readiness.stages.technical_handoff_ready.status !== 'met') return { ok: false as const, response: refused('technical_handoff_not_met') };
  const baselines = document.history.baselines.filter(b => b.id === baselineId); const baseline = baselines[0];
  if (baselines.length !== 1 || !verifyBaseline(baseline).ok || !verifyBaselineAttachments(baseline, document.attachments).ok) return { ok: false as const, response: refused('baseline_unverified') };
  const acceptance = acceptanceState(document, baselineId, audienceDigestFor);
  if (!acceptance.current) return { ok: false as const, response: refused('acceptance_not_current') };
  const eligible = checkMappingEligibility(document, mappingId, technicalChecks); if (!eligible.ok) return { ok: false as const, response: refused('mapping_not_eligible') };
  const projection = projectMapping(document, mappingId); if (!projection.ok) return { ok: false as const, response: refused('unsupported_coverage') };
  const acceptedRecords = document.history.acceptances.filter(a => a.id === acceptance.acceptanceId); const accepted = acceptedRecords[0]; const mapping = document.technical.mappings.find(m => m.id === mappingId && m.status === 'active');
  if (acceptedRecords.length !== 1 || accepted.disposition !== 'accepted' || !mapping) return { ok: false as const, response: refused('acceptance_not_current') };
  return { ok: true as const, content: { kind: 'prepared' as const, actor, adapter: identity, evidenceClass: 'synthetic' as const, tenantRef, engagementId: document.engagementId, baselineId, baselineDigest: baseline.digest, coveredDigest: coveredDigest(document), contractDigest: contract.digest, mappingId, mappingDesignDigest: mappingDesignDigest(mapping), descriptor: projection.descriptor, descriptorDigest: digestCanonical(projection.descriptor), acceptanceId: accepted.id, acceptanceAudience: accepted.audience, acceptanceLabel: 'Recorded acceptance — not authenticated by this application' as const, readiness: { technical_handoff_ready: 'met' as const } } };
 } catch { return { ok: false as const, response: refused('contract_projection_failed') }; }
}
/** A convenience command using a genuine shipped owner; no caller-installed write callback. */
export function prepareRun(input: unknown, adapter: unknown, owner: BridgeCoordinator) { return commandPrepare(owner, input, adapter); }
