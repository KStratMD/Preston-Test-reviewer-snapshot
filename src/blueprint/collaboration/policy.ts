import { z } from 'zod';

const positive = z.int().positive();
const nonnegative = z.int().nonnegative();
const policySchema = z.strictObject({
  id: z.literal('synthetic_rehearsal_unapproved'),
  invitations: z.strictObject({
    defaultTtlMs: positive,
    maxTtlMs: positive,
    maxOutstanding: positive,
    purgeDays: positive,
  }),
  retention: z.strictObject({
    contentDays: positive,
    evidenceYears: positive,
    deploymentDays: positive,
    checkpointDays: positive,
    markerDays: positive,
  }),
  audit: z.strictObject({
    maxEvents: positive,
    segmentMaxEvents: positive,
    segmentMaxDays: positive,
    maxMarkers: positive,
  }),
  reserves: z.strictObject({
    global: nonnegative,
    destination: nonnegative,
    markers: nonnegative,
  }),
  registration: z.strictObject({
    maxActive: positive,
    servedResidencies: z.array(z.string().regex(/^[a-z][a-z0-9-]{0,63}$/)).min(1),
  }),
}).refine(policy =>
  policy.invitations.defaultTtlMs <= policy.invitations.maxTtlMs &&
  policy.reserves.global <= policy.audit.maxEvents &&
  policy.reserves.destination <= Math.min(policy.reserves.global, policy.audit.segmentMaxEvents) &&
  policy.reserves.markers <= policy.audit.maxMarkers &&
  new Set(policy.registration.servedResidencies).size === policy.registration.servedResidencies.length,
);

export type CollaborationPolicy = z.infer<typeof policySchema>;

export function validatePolicy(input: unknown): Readonly<CollaborationPolicy> {
  const result = policySchema.safeParse(input);
  if (!result.success) throw new Error('invalid_policy');
  const policy = result.data;
  Object.freeze(policy.invitations);
  Object.freeze(policy.retention);
  Object.freeze(policy.audit);
  Object.freeze(policy.reserves);
  Object.freeze(policy.registration.servedResidencies);
  Object.freeze(policy.registration);
  return Object.freeze(policy);
}
