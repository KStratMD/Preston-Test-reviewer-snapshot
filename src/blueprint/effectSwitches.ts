export const EFFECT_SWITCHES = Object.freeze({
  real_identity_binding: false,
  hosted_publication_channel: false,
  real_invitation_delivery: false,
  real_customer_signoff: false,
  real_deletion_and_key_destruction: false,
  maintenance_recovery_issuance: false,
  residency_claims: false,
  customer_audit_exposure: false,
} as const);

export type RealEffect = keyof typeof EFFECT_SWITCHES;
