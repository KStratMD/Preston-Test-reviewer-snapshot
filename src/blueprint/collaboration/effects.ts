import type { RealEffect } from '../effectSwitches';
import type { EffectPorts, Refusal, Result } from './contracts';

export const effectRefusals = Object.freeze({
  real_identity_binding: 'effect_unavailable_identity',
  hosted_publication_channel: 'effect_unavailable_channel',
  real_invitation_delivery: 'effect_unavailable_invitation',
  real_customer_signoff: 'effect_unavailable_signoff',
  real_deletion_and_key_destruction: 'effect_unavailable_deletion',
  maintenance_recovery_issuance: 'effect_unavailable_recovery',
  residency_claims: 'effect_unavailable_residency',
  customer_audit_exposure: 'effect_unavailable_audit_view',
} as const satisfies Record<RealEffect, Refusal>);

function refuse(kind: RealEffect): () => Result<void> {
  return () => ({ ok: false, code: effectRefusals[kind] });
}

export const refusingPorts: Readonly<EffectPorts> = Object.freeze({
  real_identity_binding: refuse('real_identity_binding'),
  hosted_publication_channel: refuse('hosted_publication_channel'),
  real_invitation_delivery: refuse('real_invitation_delivery'),
  real_customer_signoff: refuse('real_customer_signoff'),
  real_deletion_and_key_destruction: refuse('real_deletion_and_key_destruction'),
  maintenance_recovery_issuance: refuse('maintenance_recovery_issuance'),
  residency_claims: refuse('residency_claims'),
  customer_audit_exposure: refuse('customer_audit_exposure'),
});
