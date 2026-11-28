import { EngagementDocumentSchema, ENGAGEMENT_FORMAT, EVIDENCE_LABELS } from '../../../../src/blueprint/engagement/document';
import { RECORD_REGISTRY, RECORD_TYPES, listRecords, findRecord, countIdentified } from '../../../../src/blueprint/engagement/records';
import { syntheticEngagement, emptyEngagement } from './fixtures';
import { fixture } from '../helpers';

it('accepts the synthetic order-to-cash engagement and an empty draft with absent fields', () => {
  for (const doc of [syntheticEngagement(), emptyEngagement()]) {
    const parsed = EngagementDocumentSchema.safeParse(doc);
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data).toEqual(doc); // no defaults injected, no fake values
  }
  expect(emptyEngagement().technical.systems).toEqual([]);
  expect(emptyEngagement().delivery.commercialInputs).toEqual({ disposition: 'unknown' });
});
it('counts every identified v1 draft row while leaving id-less adapter requirements out', () => {
  const doc = syntheticEngagement(); const original = fixture(); const base = countIdentified(doc);
  doc.technical.v1.goals = Array.from({ length: 1 }, () => original.goals[0]);
  doc.technical.v1.exceptions = Array.from({ length: 2 }, () => original.exceptions[0]);
  doc.technical.v1.backlog = Array.from({ length: 3 }, () => original.backlog[0]);
  doc.technical.v1.blockers = Array.from({ length: 4 }, (_, i) => ({ id: `block_${i}`, statement: 'blocked', owner: 'owner' }));
  doc.technical.v1.outcomes = Array.from({ length: 5 }, () => original.outcomes[0]);
  doc.technical.v1.adapterRequirements = Array.from({ length: 6 }, () => original.adapterRequirements[0]);
  expect(countIdentified(doc)).toBe(base + 15);
});
it('never keys on v1 schemaVersion and rejects unknown core keys, wrong versions and bad IDs', () => {
  const doc = syntheticEngagement();
  expect(EngagementDocumentSchema.safeParse({ ...doc, extensions: {} }).success).toBe(false);
  expect(EngagementDocumentSchema.safeParse({ ...doc, engagementSchemaVersion: 2 }).success).toBe(false);
  expect(EngagementDocumentSchema.safeParse({ ...doc, format: 'blueprint' }).success).toBe(false);
  expect(EngagementDocumentSchema.safeParse({ ...doc, schemaVersion: 1 }).success).toBe(false);
  const { format: _format, ...withoutFormat } = doc;
  expect(EngagementDocumentSchema.safeParse({ ...withoutFormat, schemaVersion: 1 }).success).toBe(false);
  const badId = syntheticEngagement(); badId.scope.requirements[0].id = 'requirement 1';
  expect(EngagementDocumentSchema.safeParse(badId).success).toBe(false);
  const badLabel = syntheticEngagement(); (badLabel.evidence[0] as { label: string }).label = 'independently_authenticated';
  expect(EngagementDocumentSchema.safeParse(badLabel).success).toBe(false);
  expect(EVIDENCE_LABELS).toEqual(['reported', 'assumed', 'inferred', 'synthetic_test', 'recorded_external_observation']);
  expect(ENGAGEMENT_FORMAT).toBe('squire-engagement');
});
it('keeps capability intentions proposed-only and rejects runtime identifiers', () => {
  const doc = syntheticEngagement();
  (doc.capabilities[0] as { status: string }).status = 'active';
  expect(EngagementDocumentSchema.safeParse(doc).success).toBe(false);
  const withRuntime = syntheticEngagement();
  (withRuntime.capabilities[0] as Record<string, unknown>).runtimeId = 'conn-1';
  expect(EngagementDocumentSchema.safeParse(withRuntime).success).toBe(false);
});
it('uses canonical field mappings and rejects a second mapping shape', () => {
  const doc = syntheticEngagement();
  (doc.technical.mappings[0].fieldMappings[0] as Record<string, unknown>).transformationType = 'magic';
  expect(EngagementDocumentSchema.safeParse(doc).success).toBe(false);
});
it('registers every record type with a section path and prefix, and counts identified rows', () => {
  const doc = syntheticEngagement();
  for (const type of RECORD_TYPES) {
    const entry = RECORD_REGISTRY[type];
    expect(entry.prefix).toMatch(/^[a-z]+$/);
    expect(Array.isArray(listRecords(doc, type))).toBe(true);
  }
  const requirement = doc.scope.requirements[0];
  expect(findRecord(doc, { type: 'requirement', id: requirement.id })).toBe(requirement);
  expect(findRecord(doc, { type: 'requirement', id: 'req_missing' })).toBeUndefined();
  expect(countIdentified(doc)).toBe(RECORD_TYPES.reduce((n, t) => n + listRecords(doc, t).length, 0) + doc.links.length + doc.history.baselines.length + doc.history.acceptances.length + doc.history.acceptances.reduce((n, a) => n + a.conditions.length, 0) + doc.attachments.length);
});
