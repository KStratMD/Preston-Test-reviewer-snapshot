import { syntheticEngagement, hex, T0 } from '../fixtures';
import { fixture } from '../../helpers';

/** Private-content sentinels planted across internal-only fields; shared by the projection and generation suites (importing a test file would re-run its tests). */
export const SENTINELS = { notes: 'PRIVATE-NOTE-SENTINEL', price: 'PRIVATE-PRICE-SENTINEL', url: 'https://private.example/PRIVATE-URL-SENTINEL', ref: 'PRIVATE-REF-SENTINEL', history: 'PRIVATE-HISTORY-SENTINEL', v1: 'PRIVATE-V1-SENTINEL' };
export function sentinelEngagement() {
  const doc = syntheticEngagement();
  doc.context.customerRef = SENTINELS.ref; doc.discovery.interviewNotes = SENTINELS.notes + ' ' + SENTINELS.url;
  doc.delivery.commercialInputs = { disposition: 'provided', price: SENTINELS.price, basis: 'per scope', internalNotes: SENTINELS.notes };
  doc.evidence[0].sourceRef = SENTINELS.url; doc.discovery.responses[0].respondentRef = SENTINELS.ref;
  doc.technical.operatingNotes = SENTINELS.notes; doc.technical.v1.metadata = { author: SENTINELS.v1 };
  doc.scope.requirements.push({ id: 'req_' + hex(2), status: 'active', shareable: false, statement: SENTINELS.notes, kind: 'business', sourceResponseIds: [] });
  doc.decisions.push({ id: 'dec_' + hex(1), status: 'active', shareable: true, externalAlias: 'x-0000000000e1', statement: 'ERP owns the customer record', rationale: SENTINELS.notes, responsibleRole: 'lead', decidedAt: T0 });
  return doc;
}

export function sentinelV1() {
  const spec = fixture();
  spec.metadata.name = SENTINELS.notes; spec.metadata.customerRef = SENTINELS.ref;
  spec.metadata.author = SENTINELS.v1; spec.metadata.id = SENTINELS.history;
  return spec;
}
