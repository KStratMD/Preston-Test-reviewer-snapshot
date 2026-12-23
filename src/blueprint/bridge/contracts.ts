import { z } from 'zod';
export const Text = z.string().min(1).max(256);
export const Digest = z.string().regex(/^[a-f0-9]{64}$/);
export const Scalar = z.union([z.string().max(4096), z.boolean(), z.number().finite(), z.null()]);
export const ActorSchema = z.object({ role: Text, ref: Text, authentication: z.enum(['operator_recorded', 'verified']) }).strict();
export const AdapterIdentitySchema = z.object({ adapterId: Text, adapterVersion: Text, kind: z.enum(['inert', 'live']), tierLabel: Text }).strict();
export const TransformSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('direct'), configType: z.literal('direct').optional() }).strict(),
  z.object({ type: z.literal('lookup'), configType: z.literal('lookup'), lookupTable: z.string().min(1).max(4096), defaultValue: Scalar.optional(), required: z.boolean().optional() }).strict(),
  z.object({ type: z.literal('concatenation'), configType: z.literal('concatenation'), fields: z.array(Text).min(1).max(100), separator: z.string().max(256).optional() }).strict(),
]);
export const DescriptorSchema = z.object({ descriptorVersion: z.literal(1), sourceSystemRef: Text, targetSystemRef: Text, sourceEntity: Text, targetEntity: Text, direction: z.literal('source_to_target'), syncMode: z.literal('manual'), active: z.literal(false), fieldMappings: z.array(z.object({ sourceField: Text, targetField: Text, isRequired: z.boolean(), defaultValue: Scalar.optional(), transform: TransformSchema }).strict()).min(1).max(100) }).strict();
export type Descriptor = z.infer<typeof DescriptorSchema>;
export const STATES = ['prepared', 'bound', 'reviewed', 'staging_pending', 'staged', 'activation_pending', 'active', 'deactivation_pending', 'indeterminate', 'deactivated', 'withdrawn'] as const;
export const StateSchema = z.enum(STATES);
export type RunState = z.infer<typeof StateSchema>;
export const COMMANDS = ['prepare', 'bind', 'review', 'stage', 'activate', 'observe', 'reconcile', 'deactivate', 'withdraw'] as const;
export const REFUSAL_CODES = ['bounds_exceeded', 'contract_projection_failed', 'technical_handoff_not_met', 'baseline_unverified', 'acceptance_not_current', 'mapping_not_eligible', 'unsupported_coverage', 'invalid_transition', 'live_adapter_not_admitted', 'run_not_admitted', 'head_conflict', 'stale_revision', 'binding_unresolved', 'ownership_coverage_missing', 'self_review', 'kill_switch_engaged', 'authority_missing', 'authority_mismatch', 'authority_consumed', 'stage_conflict', 'already_active', 'adapter_read_failed', 'adapter_result_invalid'] as const;
export const RefusalCodeSchema = z.enum(REFUSAL_CODES);
export type RefusalCode = z.infer<typeof RefusalCodeSchema>;
const CanonicalRefusal = z.enum(['contract_projection_failed', 'technical_handoff_not_met', 'baseline_unverified', 'acceptance_not_current', 'mapping_not_eligible', 'unsupported_coverage', 'invalid_transition', 'stale_revision', 'binding_unresolved', 'ownership_coverage_missing', 'self_review', 'kill_switch_engaged', 'authority_missing', 'authority_mismatch', 'authority_consumed', 'stage_conflict', 'already_active', 'adapter_read_failed', 'adapter_result_invalid']);
export const TRANSITIONS: Readonly<Record<string, Partial<Record<RunState, string>>>> = Object.freeze({
 bind: { prepared: 'advance' }, review: { bound: 'advance' },
 stage: { reviewed: 'advance', staging_pending: 'lookup', staged: 'lookup' },
 activate: { staged: 'advance', activation_pending: 'lookup', active: 'lookup' },
 observe: { activation_pending: 'evidence', active: 'evidence', deactivation_pending: 'evidence', indeterminate: 'evidence', deactivated: 'evidence' },
 reconcile: { staging_pending: 'resolve', activation_pending: 'resolve', deactivation_pending: 'resolve', indeterminate: 'resolve' },
 deactivate: { staged: 'advance', activation_pending: 'fence', active: 'advance', deactivation_pending: 'lookup', indeterminate: 'fence' },
 withdraw: { prepared: 'advance', bound: 'advance', reviewed: 'advance' },
});
const Common = z.object({ schemaVersion: z.literal(1), recordId: Text, runId: Text, seq: z.number().int().min(0).max(10000), prevDigest: Digest.nullable(), at: z.string().datetime().max(64), actor: ActorSchema, evidenceClass: z.enum(['synthetic', 'observed']), adapter: AdapterIdentitySchema, digest: Digest });
Object.values(TRANSITIONS).forEach(Object.freeze);
const Resource = z.object({ identity: Text, version: Text }).strict();
const Grant = z.object({ id: Text, digest: Digest }).strict();
const Prepared = Common.extend({ kind: z.literal('prepared'), tenantRef: Text, engagementId: Text, baselineId: Text, baselineDigest: Digest, coveredDigest: Digest, contractDigest: Digest, mappingId: Text, mappingDesignDigest: Digest, descriptor: DescriptorSchema, descriptorDigest: Digest, acceptanceId: Text, acceptanceAudience: z.enum(['internal_full', 'external_review']), acceptanceLabel: z.literal('Recorded acceptance — not authenticated by this application'), readiness: z.object({ technical_handoff_ready: z.literal('met') }).strict() }).strict();
const Bound = Common.extend({ kind: z.literal('bound'), preparedDigest: Digest, tenantRef: Text, sourceSystemRef: Text, targetSystemRef: Text, sourceEntity: Text, targetEntity: Text, existingConfigurationRef: Text.optional(), adapterSchemaDigest: Digest, ownershipCoverage: z.array(z.object({ operation: Text, policyRef: Text }).strict()).min(1).max(100), bindingDigest: Digest }).strict();
const Reviewed = Common.extend({ kind: z.literal('reviewed'), preparedDigest: Digest, boundDigest: Digest, acceptanceId: Text, outcome: z.literal('passed'), permissionStatement: z.literal('Review grants no runtime permission') }).strict();
const Attempt = Common.extend({ kind: z.literal('attempt'), command: z.enum(['stage', 'activate', 'deactivate']), operationKey: Digest, requestDigest: Digest, expectedHead: Digest, resource: Resource, fenceRef: Text, grant: Grant.nullable(), priorState: z.enum(['reviewed', 'staged', 'active']), intent: z.object({ mode: z.literal('manual_single_run'), admittedOperations: z.array(Text).min(1).max(100).optional(), reason: Text.optional() }).strict() }).strict();
const Outcome = Common.extend({ kind: z.literal('attempt_outcome'), operationKey: Digest, attemptDigest: Digest, fenceRef: Text, class: z.enum(['confirmed', 'no_effect', 'unknown']), resultingState: StateSchema, inspectionRef: Text.optional(), dispatchStatus: z.enum(['pending', 'completed', 'revoked']) }).strict();
const Staged = Common.extend({ kind: z.literal('staged'), attemptDigest: Digest, operationKey: Digest, grant: Grant, resource: Resource, active: z.literal(false) }).strict();
const Activated = Common.extend({ kind: z.literal('activated'), attemptDigest: Digest, operationKey: Digest, grant: Grant, resource: Resource, revalidation: z.object({ ok: z.literal(true) }).strict(), admittedOperations: z.array(Text).min(1).max(100), mode: z.literal('manual_single_run') }).strict();
const Observed = Common.extend({ kind: z.literal('observed'), runRef: Text, configurationVersionRef: Text.optional(), environmentLabel: Text, counts: z.object({ succeeded: z.number().int().min(0).max(1000000), failed: z.number().int().min(0).max(1000000), unknown: z.number().int().min(0).max(1000000) }).strict(), coverageGaps: z.array(Text).max(100), lifecycleStatus: z.enum(['activation_pending', 'active', 'deactivation_pending', 'indeterminate', 'deactivated']), stale: z.boolean(), payloadPolicy: z.literal('refs_only') }).strict();
const Reconciled = Common.extend({ kind: z.literal('reconciled'), operationKey: Digest, attemptDigest: Digest, outcomeDigest: Digest, fenceRef: Text, inspection: z.enum(['effect', 'no_effect', 'unknown']), resultingState: StateSchema }).strict();
const Deactivated = Common.extend({ kind: z.literal('deactivated'), attemptDigest: Digest, operationKey: Digest, resource: Resource, active: z.literal(false), reason: Text }).strict();
const Withdrawn = Common.extend({ kind: z.literal('withdrawn'), reason: Text }).strict();
const Refused = Common.extend({ kind: z.literal('refused'), command: z.enum(COMMANDS), code: CanonicalRefusal, details: z.array(Text).max(20), state: StateSchema }).strict();
export const RecordSchema = z.discriminatedUnion('kind', [Prepared, Bound, Reviewed, Attempt, Outcome, Staged, Activated, Observed, Reconciled, Deactivated, Withdrawn, Refused]);
export type BridgeRecord = z.infer<typeof RecordSchema>;
export const AnchorSchema = z.object({ runId: Text, headDigest: Digest, count: z.number().int().min(1).max(10001) }).strict();
export type Anchor = z.infer<typeof AnchorSchema>;
export const RefusalResponseSchema = z.union([
 z.object({ status: z.literal('refused'), code: RefusalCodeSchema.exclude(['head_conflict']) }).strict(),
 z.object({ status: z.literal('refused'), code: z.literal('head_conflict'), headDigest: Digest }).strict(),
]);
/** Preflight is independent of P2 contracts; no error text or payload is retained. */
export function withinBounds(value: unknown): boolean {
 let nodes = 0; const seen = new Set<object>();
 function walk(v: unknown, depth: number): boolean {
  if (++nodes > 100000 || depth > 64) return false;
  if (typeof v === 'string') return v.length <= 16384;
  if (typeof v === 'number') return Number.isFinite(v);
  if (v === null || typeof v === 'boolean' || v === undefined) return true;
  if (typeof v !== 'object' || seen.has(v)) return false;
  if (Array.isArray(v) && v.length > 2000) return false;
  if (!Array.isArray(v)) { const proto = Object.getPrototypeOf(v); if (proto !== null && Object.getPrototypeOf(proto) !== null) return false; }
  seen.add(v); const descriptors = Object.values(Object.getOwnPropertyDescriptors(v)).filter(d => d.enumerable);
  const ok = descriptors.length <= 2000 && descriptors.every(d => 'value' in d && walk(d.value, depth + 1)); seen.delete(v); return ok;
 }
 try { return walk(value, 0); } catch { return false; }
}
