import { z } from 'zod';
import { AdapterIdentitySchema, DescriptorSchema, Digest, Scalar, Text } from './contracts';
export type AdapterIdentity = z.infer<typeof AdapterIdentitySchema>;
export const ResourceSchema = z.object({ identity: Text, version: Text }).strict();
export const GrantRefSchema = z.object({ id: Text, digest: Digest }).strict();
export type Resource = z.infer<typeof ResourceSchema>;
export type GrantRef = z.infer<typeof GrantRefSchema>;
export const StageResultSchema = z.union([z.object({ ok: z.literal(true), resource: ResourceSchema, active: z.literal(false) }).strict(), z.object({ ok: z.literal(false) }).strict()]);
export const InspectionSchema = z.union([z.object({ status: z.literal('effect'), resource: ResourceSchema, active: z.literal(false) }).strict(), z.object({ status: z.literal('no_effect') }).strict(), z.object({ status: z.literal('unknown') }).strict()]);
const Operations = z.array(Text).min(1).max(100);
export const ActivateResultSchema = z.union([z.object({ ok: z.literal(true), resource: ResourceSchema, active: z.literal(true), admittedOperations: Operations }).strict(), z.object({ ok: z.literal(false) }).strict()]);
export const ActivateInspectionSchema = z.union([z.object({ status: z.literal('effect'), resource: ResourceSchema, active: z.literal(true), admittedOperations: Operations }).strict(), z.object({ status: z.literal('no_effect') }).strict(), z.object({ status: z.literal('unknown') }).strict()]);
export const ObservationContextSchema = z.object({ runRef: Text, stagedOperationKey: Digest, resource: ResourceSchema }).strict();
export const ObservationResultSchema = z.object({ counts: z.object({ succeeded: z.number().int().min(0).max(1000000), failed: z.number().int().min(0).max(1000000), unknown: z.number().int().min(0).max(1000000) }).strict(), configurationVersionRef: Text.optional() }).strict();
export const BindingSchema = z.object({ tenantRef: Text, sourceSystemRef: Text, targetSystemRef: Text, sourceEntity: Text, targetEntity: Text, existingConfigurationRef: Text.optional(), adapterSchemaDigest: Digest, ownershipCoverage: z.array(z.object({ operation: Text, policyRef: Text }).strict()).max(100) }).strict();
export type Binding = z.infer<typeof BindingSchema>;
export const BindingRequestSchema = z.object({ tenantRef: Text, descriptor: DescriptorSchema }).strict();
export const BindingResultSchema = z.union([z.object({ status: z.literal('resolved'), binding: BindingSchema }).strict(), z.object({ status: z.literal('unresolved') }).strict()]);
export const AuthorityResultSchema = z.union([
 z.object({ ok: z.literal(true), grant: GrantRefSchema.extend({ action: z.enum(['stage', 'activate']), recordDigest: Digest }).strict() }).strict(),
 z.object({ ok: z.literal(false), code: z.enum(['authority_missing', 'authority_mismatch']) }).strict(),
]);
export interface AuthorityPort { validate(grantId: string, action: 'stage' | 'activate', recordDigest: string): unknown | Promise<unknown> }
export interface KillSwitchPort { state(): unknown }
export const StopSchema = z.object({ engaged: z.boolean() }).strict();
export const refuseAllAuthority: Readonly<AuthorityPort> = Object.freeze({ validate: () => ({ ok: false, code: 'authority_missing' }) });
export const engagedKillSwitch: Readonly<KillSwitchPort> = Object.freeze({ state: () => ({ engaged: true }) });
export interface BridgeAdapter {
 describe(): AdapterIdentity;
 resolveBinding(input: unknown): Promise<unknown>;
 inspect(operationKey: string): Promise<unknown>;
 collectObservations(context: z.infer<typeof ObservationContextSchema>): Promise<unknown>;
 stageInactive(token: unknown): Promise<unknown>;
 activate(token: unknown): Promise<unknown>;
 deactivate(token: unknown): Promise<unknown>;
}
const EntitySchema = z.object({ ref: Text, operations: z.array(Text).min(1).max(100), policyRef: Text.optional(), noPolicyDeclared: z.boolean().optional(), payload: z.record(z.string(), Scalar).optional() }).strict();
export const InertWorldSchema = z.object({
 systems: z.array(z.object({ ref: Text, entities: z.array(EntitySchema).max(100) }).strict()).max(100).default([]),
 configurations: z.array(z.object({ ref: Text, tenantRef: Text, sourceSystemRef: Text, targetSystemRef: Text, sourceEntity: Text, targetEntity: Text, resource: ResourceSchema, active: z.literal(false) }).strict()).max(100).default([]),
}).strict();
export type InertWorld = z.input<typeof InertWorldSchema>;
export type InertSeed = z.output<typeof InertWorldSchema>;
