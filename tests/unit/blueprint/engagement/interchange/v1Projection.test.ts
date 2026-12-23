import { readFileSync } from 'node:fs';
import path from 'node:path';
import isEqual from 'lodash/isEqual';
import { projectToV1, roundTripCheck, V1_PROJECTION_TABLE, diffPaths } from '../../../../../src/blueprint/engagement/interchange/v1Projection';
import { projectTechnicalContract, semanticFindings } from '../../../../../src/blueprint/engagement/contract';
import { importRawV1 } from '../../../../../src/blueprint/engagement/interchange/v1Import';
import { applyEdit } from '../../../../../src/blueprint/engagement/authoring';
import { coveredDigest } from '../../../../../src/blueprint/engagement/baselines';
import { BlueprintSpecSchema } from '../../../../../src/blueprint/schema/blueprintSpec';
import { contentHash } from '../../../../../src/blueprint/v1ContentHash';
import { fixture } from '../../helpers';
import { syntheticEngagement, hex, T0 } from '../fixtures';
import { problematicFixture, fullyPopulatedFixture } from './v1Fixtures';
import { normalizeV1 } from '../../../../../src/blueprint/engagement/contract';
import { parseEngagementFile, serializeEngagement } from '../../../../../src/blueprint/engagement/persistence';
import { exportBlueprint } from '../../../../../src/blueprint/export/exportBlueprint';
import { createHash } from 'node:crypto';
import * as engagement from '../../../../../src/blueprint/engagement';

const deps = () => { let n = 900; return { newId: (p: string) => `${p}_${hex(n++)}`, now: () => T0 }; };
const imported = async (spec = fixture()) => { const r = await importRawV1(JSON.stringify(spec), deps()); if (r.ok === false) throw new Error(r.errors.join('; ')); return r; };

it.each([{ keyFields: [''] }, { keyFields: [' ', 'externalId'] }])('preserves schema-valid blank key fields $keyFields through import, save, reopen and v1 projection while blocking handoff', async ({ keyFields }) => {
  const raw = fixture(); raw.objects[0].keyFields = keyFields;
  const original = BlueprintSpecSchema.parse(raw);
  const { document, attachmentId } = await imported(original);
  const saved = parseEngagementFile(serializeEngagement(document, T0));
  if (!saved.ok) throw new Error(saved.errors.join('; '));
  expect(projectTechnicalContract(saved.document)).toMatchObject({ ok: false, unsupported: expect.arrayContaining([expect.objectContaining({ path: 'objects[0].keyFields' })]) });
  const projected = projectToV1(saved.document);
  expect(projected.ok).toBe(true);
  if (!projected.ok) throw new Error(JSON.stringify(projected.unsupported));
  expect(projected.spec).toEqual(original);
  expect(projected.hash).toBe(contentHash(original));
  expect(roundTripCheck(saved.document, attachmentId)).toEqual({ faithful: true, differences: [], hash: contentHash(original), originalHash: contentHash(original) });
});

it('covers every v1 schema path in the explicit projection table', () => {
  const top = Object.keys(BlueprintSpecSchema.shape).sort(); const listed = [...new Set(V1_PROJECTION_TABLE.map(r => r.v1Path.split('.')[0].replace(/\[\]$/, '')))].sort();
  expect(listed).toEqual(top);
  for (const key of ['id', 'name', 'version', 'customerRef', 'author', 'createdAt', 'evidenceLevel']) expect(V1_PROJECTION_TABLE.some(r => r.v1Path === `metadata.${key}`)).toBe(true);
});
it.each([['clean', () => fixture()], ['semantically problematic', problematicFixture]])('reproduces the parsed v1 content and hash after a no-edit round trip (%s)', async (_label, make) => {
  const { document, attachmentId } = await imported(make());
  const original = BlueprintSpecSchema.parse(make());
  const projected = projectToV1(document);
  if (projected.ok === false) throw new Error(JSON.stringify(projected.unsupported));
  expect(isEqual(projected.spec, original)).toBe(true); expect(projected.hash).toBe(contentHash(original));
  expect(roundTripCheck(document, attachmentId)).toEqual({ faithful: true, differences: [], hash: contentHash(original), originalHash: contentHash(original) });
  expect(projected.outsideV1.sort()).toEqual(['capabilities', 'decisions', 'delivery', 'discovery', 'evidence', 'links', 'scope (except risks)', 'technical.implementationNotes', 'technical.importDispositions', 'technical.notApplicable', 'technical.operatingNotes', 'technical.rules', 'technical.securityRequirements']);
});
it('refuses edited bindings to the second row of a duplicate v1 alias while preserving a no-edit import', async () => {
  const raw = fixture();
  raw.systems.push({ ...raw.systems[0] });
  raw.objects.push({ ...raw.objects[0] });
  raw.ownership[0].consumers = ['shopify'];
  const { document, attachmentId } = await imported(raw);
  const original = BlueprintSpecSchema.parse(raw);
  const unchanged = projectToV1(document);
  if (!unchanged.ok) throw new Error(JSON.stringify(unchanged.unsupported));
  expect(unchanged.spec).toEqual(original);
  expect(roundTripCheck(document, attachmentId).faithful).toBe(true);
  const reimported = await imported(unchanged.spec);
  expect(reimported.document.technical.objects[0].systemId).toBe(reimported.document.technical.systems[0].id);
  expect(reimported.document.technical.mappings[0].sourceObjectId).toBe(reimported.document.technical.objects[0].id);
  expect(reimported.document.technical.ownership[0].consumerSystemIds).toEqual([reimported.document.technical.systems[0].id]);

  const secondSystem = document.technical.systems.at(-1)?.id;
  const secondObject = document.technical.objects.at(-1)?.id;
  if (!secondSystem || !secondObject) throw new Error('duplicate alias targets missing');
  for (const [path, edit] of [
    ['objects[0].system', (doc: typeof document) => { doc.technical.objects[0].systemId = secondSystem; }],
    ['mappings[0].sourceObject', (doc: typeof document) => { doc.technical.mappings[0].sourceObjectId = secondObject; }],
    ['ownership[0].consumers[0]', (doc: typeof document) => { doc.technical.ownership[0].consumerSystemIds = [secondSystem]; }],
  ] as const) {
    const edited = structuredClone(document);
    edit(edited);
    expect(projectToV1(edited)).toMatchObject({ ok: false, unsupported: expect.arrayContaining([expect.objectContaining({ path })]) });
    expect(roundTripCheck(edited, attachmentId)).toMatchObject({ faithful: false, differences: expect.arrayContaining([expect.stringContaining(path)]) });
  }
});
it('does not restore a resolved legacy reference after its engagement binding is cleared', async () => {
  const { document, attachmentId } = await imported();
  expect(roundTripCheck(document, attachmentId).faithful).toBe(true);
  const clearedObject = applyEdit(document, document.revision.number, { op: 'update_record', type: 'object', id: document.technical.objects[0].id, patch: {}, clear: ['systemId'] }, deps());
  if (!clearedObject.ok) throw new Error(clearedObject.message);
  expect(clearedObject.document.technical.objects[0].systemId).toBeUndefined();
  expect(projectToV1(clearedObject.document)).toMatchObject({ ok: false, unsupported: expect.arrayContaining([expect.objectContaining({ path: 'objects[0].system' })]) });
  expect(roundTripCheck(clearedObject.document, attachmentId)).toMatchObject({ faithful: false, differences: expect.arrayContaining([expect.stringContaining('objects[0].system')]) });

  for (const [path, clear] of [
    ['integrationPaths[0].from', (doc: typeof document) => { delete doc.technical.transports[0].fromSystemId; }],
    ['ownership[0].owner', (doc: typeof document) => { delete doc.technical.ownership[0].ownerSystemId; }],
    ['mappings[0].sourceObject', (doc: typeof document) => { delete doc.technical.mappings[0].sourceObjectId; }],
  ] as const) {
    const edited = structuredClone(document);
    clear(edited);
    expect(projectToV1(edited)).toMatchObject({ ok: false, unsupported: expect.arrayContaining([expect.objectContaining({ path })]) });
  }
});
it('does not restore a removed ownership consumer after its imported system is retired', async () => {
  const raw = fixture();
  raw.ownership[0].consumers = ['shopify_payments'];
  const { document, attachmentId } = await imported(raw);
  const system = document.technical.systems.find(s => s.legacy?.alias === 'shopify_payments');
  if (!system) throw new Error('missing imported consumer system');
  const retired = applyEdit(document, document.revision.number, { op: 'retire_record', type: 'system', id: system.id, reason: 'No longer a consumer' }, deps());
  if (!retired.ok) throw new Error(retired.message);
  const edited = structuredClone(retired.document);
  edited.technical.ownership[0].consumerSystemIds = [];
  const projected = projectToV1(edited);
  if (!projected.ok) throw new Error(JSON.stringify(projected.unsupported));
  expect(projected.spec.ownership[0].consumers).toEqual([]);
  expect(roundTripCheck(edited, attachmentId)).toMatchObject({ faithful: false, differences: expect.arrayContaining([expect.stringContaining('ownership[0].consumers[0]')]) });
});
it.each([false, true])('refuses a retained ownership consumer whose imported system was retired (duplicate alias: %s)', async duplicateAlias => {
  const raw = fixture();
  const consumer = raw.systems.find(system => system.id === 'shopify_payments');
  if (!consumer) throw new Error('missing fixture consumer');
  if (duplicateAlias) raw.systems.push({ ...consumer });
  raw.ownership[0].consumers = [consumer.id];
  const { document, attachmentId } = await imported(raw);
  const retiredSystem = document.technical.systems.find(system => system.legacy?.alias === consumer.id);
  if (!retiredSystem) throw new Error('missing imported consumer');
  const retired = applyEdit(document, document.revision.number, { op: 'retire_record', type: 'system', id: retiredSystem.id, reason: 'No longer active' }, deps());
  if (!retired.ok) throw new Error(retired.message);
  expect(retired.document.technical.ownership[0].consumerSystemIds).toContain(retiredSystem.id);
  expect(projectToV1(retired.document)).toMatchObject({ ok: false, unsupported: expect.arrayContaining([expect.objectContaining({ path: 'ownership[0].consumers[0]' })]) });
  expect(roundTripCheck(retired.document, attachmentId)).toMatchObject({ faithful: false, differences: expect.arrayContaining([expect.stringContaining('ownership[0].consumers[0]')]) });
});
it('does not restore cleared imported system references after their target is retired', async () => {
  const raw = fixture();
  raw.objects[0].system = 'shopify_payments';
  raw.integrationPaths[0].from = 'shopify_payments';
  raw.ownership[0].owner = 'shopify_payments';
  const { document } = await imported(raw);
  const target = document.technical.systems.find(system => system.legacy?.alias === 'shopify_payments');
  if (!target) throw new Error('missing imported system');
  const retired = applyEdit(document, document.revision.number, { op: 'retire_record', type: 'system', id: target.id, reason: 'No longer active' }, deps());
  if (!retired.ok) throw new Error(retired.message);
  for (const [path, clear] of [
    ['objects[0].system', (doc: typeof retired.document) => { delete doc.technical.objects[0].systemId; }],
    ['integrationPaths[0].from', (doc: typeof retired.document) => { delete doc.technical.transports[0].fromSystemId; }],
    ['ownership[0].owner', (doc: typeof retired.document) => { delete doc.technical.ownership[0].ownerSystemId; }],
  ] as const) {
    const edited = structuredClone(retired.document);
    clear(edited);
    expect(projectToV1(edited)).toMatchObject({ ok: false, unsupported: expect.arrayContaining([expect.objectContaining({ path })]) });
  }
});
it('does not restore cleared imported object references after their target is retired', async () => {
  const raw = fixture();
  const alias = raw.objects[0].id;
  raw.ownership[0].entity = alias;
  raw.mappings[0].sourceObject = alias;
  const { document } = await imported(raw);
  const target = document.technical.objects.find(object => object.legacy?.alias === alias);
  if (!target) throw new Error('missing imported object');
  const retired = applyEdit(document, document.revision.number, { op: 'retire_record', type: 'object', id: target.id, reason: 'No longer active' }, deps());
  if (!retired.ok) throw new Error(retired.message);
  for (const [path, clear] of [
    ['ownership[0].entity', (doc: typeof retired.document) => { delete doc.technical.ownership[0].objectId; }],
    ['mappings[0].sourceObject', (doc: typeof retired.document) => { delete doc.technical.mappings[0].sourceObjectId; }],
  ] as const) {
    const edited = structuredClone(retired.document);
    clear(edited);
    expect(projectToV1(edited)).toMatchObject({ ok: false, unsupported: expect.arrayContaining([expect.objectContaining({ path })]) });
  }
});
it('does not restore a cleared imported object system after deleting its original target', async () => {
  const raw = fixture(); raw.objects[0].system = 'shopify_payments';
  const { document, attachmentId } = await imported(raw);
  const target = document.technical.systems.find(s => s.legacy?.alias === 'shopify_payments');
  if (!target) throw new Error('missing imported system');
  const cleared = applyEdit(document, document.revision.number, { op: 'update_record', type: 'object', id: document.technical.objects[0].id, patch: {}, clear: ['systemId'] }, deps());
  if (!cleared.ok) throw new Error(cleared.message);
  const deleted = applyEdit(cleared.document, cleared.document.revision.number, { op: 'delete_record', type: 'system', id: target.id }, deps());
  if (!deleted.ok) throw new Error(deleted.message);
  expect(projectToV1(deleted.document)).toMatchObject({ ok: false, unsupported: expect.arrayContaining([expect.objectContaining({ path: 'objects[0].system' })]) });
  expect(roundTripCheck(deleted.document, attachmentId)).toMatchObject({ faithful: false, differences: expect.arrayContaining([expect.stringContaining('objects[0].system')]) });
});
it('keeps an explicitly cleared imported ownership consumer empty after deleting its original target', async () => {
  const raw = fixture(); raw.ownership[0].consumers = ['shopify_payments'];
  const { document, attachmentId } = await imported(raw);
  const target = document.technical.systems.find(s => s.legacy?.alias === 'shopify_payments');
  if (!target) throw new Error('missing imported system');
  const cleared = applyEdit(document, document.revision.number, { op: 'update_record', type: 'ownership', id: document.technical.ownership[0].id, patch: { consumerSystemIds: [] } }, deps());
  if (!cleared.ok) throw new Error(cleared.message);
  const deleted = applyEdit(cleared.document, cleared.document.revision.number, { op: 'delete_record', type: 'system', id: target.id }, deps());
  if (!deleted.ok) throw new Error(deleted.message);
  const projected = projectToV1(deleted.document);
  if (!projected.ok) throw new Error(JSON.stringify(projected.unsupported));
  expect(projected.spec.ownership[0].consumers).toEqual([]);
  expect(roundTripCheck(deleted.document, attachmentId)).toMatchObject({ faithful: false, differences: expect.arrayContaining([expect.stringContaining('ownership[0].consumers[0]')]) });
});
it('honours an explicit empty consumer edit when the imported consumer never resolved', async () => {
  const raw = fixture(); raw.ownership[0].consumers = ['unresolved-consumer'];
  const { document, attachmentId } = await imported(raw);
  const row = document.technical.ownership[0];
  expect(row.consumerSystemIds).toEqual([]);
  expect(row.legacy?.refs.consumers).toEqual(['unresolved-consumer']);
  const unchanged = projectToV1(document);
  if (!unchanged.ok) throw new Error(JSON.stringify(unchanged.unsupported));
  expect(unchanged.spec.ownership[0].consumers).toEqual(['unresolved-consumer']);
  const edited = applyEdit(document, document.revision.number, { op: 'update_record', type: 'ownership', id: row.id, patch: { consumerSystemIds: [] } }, deps());
  if (!edited.ok) throw new Error(edited.message);
  expect(edited.document.technical.ownership[0].legacy?.refs.consumers).toEqual(['unresolved-consumer']);
  const saved = parseEngagementFile(serializeEngagement(edited.document, T0));
  if (!saved.ok) throw new Error(saved.errors.join('; '));
  const projected = projectToV1(saved.document);
  if (!projected.ok) throw new Error(JSON.stringify(projected.unsupported));
  expect(projected.spec.ownership[0].consumers).toEqual([]);
  expect(roundTripCheck(saved.document, attachmentId).faithful).toBe(false);
});
it.each([
  { label: 'object system', collection: 'objects', type: 'object', field: 'systemId', target: 'systems', path: 'objects[0].system', setRaw: (raw: ReturnType<typeof fixture>) => { raw.objects[0].system = 'unresolved-system'; } },
  { label: 'transport source', collection: 'transports', type: 'transport', field: 'fromSystemId', target: 'systems', path: 'integrationPaths[0].from', setRaw: (raw: ReturnType<typeof fixture>) => { raw.integrationPaths[0].from = 'unresolved-system'; } },
  { label: 'transport destination', collection: 'transports', type: 'transport', field: 'toSystemId', target: 'systems', path: 'integrationPaths[0].to', setRaw: (raw: ReturnType<typeof fixture>) => { raw.integrationPaths[0].to = 'unresolved-system'; } },
  { label: 'ownership object', collection: 'ownership', type: 'ownership', field: 'objectId', target: 'objects', path: 'ownership[0].entity', setRaw: (raw: ReturnType<typeof fixture>) => { raw.ownership[0].entity = 'unresolved-object'; } },
  { label: 'ownership owner', collection: 'ownership', type: 'ownership', field: 'ownerSystemId', target: 'systems', path: 'ownership[0].owner', setRaw: (raw: ReturnType<typeof fixture>) => { raw.ownership[0].owner = 'unresolved-system'; } },
  { label: 'mapping source', collection: 'mappings', type: 'mapping', field: 'sourceObjectId', target: 'objects', path: 'mappings[0].sourceObject', setRaw: (raw: ReturnType<typeof fixture>) => { raw.mappings[0].sourceObject = 'unresolved-object'; } },
  { label: 'mapping destination', collection: 'mappings', type: 'mapping', field: 'targetObjectId', target: 'objects', path: 'mappings[0].targetObject', setRaw: (raw: ReturnType<typeof fixture>) => { raw.mappings[0].targetObject = 'unresolved-object'; } },
] as const)('does not restore an explicitly cleared imported $label alias', async ({ collection, type, field, target, path, setRaw }) => {
  const raw = fixture(); setRaw(raw);
  const { document } = await imported(raw);
  expect(projectToV1(document).ok).toBe(true); // no-edit import retains its original unresolved spelling
  const row = document.technical[collection][0];
  const selected = applyEdit(document, document.revision.number, { op: 'update_record', type, id: row.id, patch: { [field]: document.technical[target][0].id } }, deps());
  if (!selected.ok) throw new Error(selected.message);
  const cleared = applyEdit(selected.document, selected.document.revision.number, { op: 'update_record', type, id: row.id, patch: {}, clear: [field] }, deps());
  if (!cleared.ok) throw new Error(cleared.message);
  const saved = parseEngagementFile(serializeEngagement(cleared.document, T0));
  if (!saved.ok) throw new Error(saved.errors.join('; '));
  expect(projectToV1(saved.document)).toMatchObject({ ok: false, unsupported: expect.arrayContaining([expect.objectContaining({ path })]) });
});
it('discloses technical-only content excluded from the v1 hash', async () => {
  const { document } = await imported();
  const before = projectToV1(document);
  if (!before.ok) throw new Error('projection');
  document.technical.securityRequirements.push({ id: 'sec_' + hex(801), status: 'active', statement: 'Access restriction' });
  document.technical.rules.push({ id: 'rule_' + hex(802), status: 'active', description: 'Proposed rule' });
  document.technical.operatingNotes = 'Operate manually';
  document.technical.implementationNotes = 'Implementation note';
  document.technical.notApplicable.push({ section: 'mapping_tests', reason: 'Pending' });
  document.technical.importDispositions.push({ attachmentId: document.attachments[0].id, statement: 'Reviewed source', decidedAt: T0 });
  const after = projectToV1(document);
  if (!after.ok) throw new Error('projection');
  expect(after.hash).toBe(before.hash);
  for (const field of ['securityRequirements', 'rules', 'operatingNotes', 'implementationNotes', 'notApplicable', 'importDispositions']) expect(after.outsideV1).toContain(`technical.${field}`);
});
it('reports all differences for a bounded large edited open-question list without throwing', async () => {
  const spec = fixture();
  spec.openQuestions = Array.from({ length: 150000 }, () => 'q');
  const { document, attachmentId } = await imported(spec);
  document.technical.v1.openQuestions = Array.from({ length: 150000 }, () => 'r');
  const result = roundTripCheck(document, attachmentId);
  expect(result.faithful).toBe(false);
  expect(result.differences).toHaveLength(150000);
  expect(result.differences[0]).toBe('openQuestions[0]');
  expect(result.differences.at(-1)).toBe('openQuestions[149999]');
});
it('keeps explicit metadata at a later time, changes the hash only for technical edits, and leaves business edits outside v1 coverage', async () => {
  const { document } = await imported(); const before = projectToV1(document); if (before.ok === false) throw new Error('projection');
  const d = deps();
  const business = applyEdit(document, document.revision.number, { op: 'set_context', patch: { purpose: 'Business purpose added later' } }, { ...d, now: () => '2030-05-05T00:00:00.000Z' });
  if (business.ok === false) throw new Error(business.message);
  const after = projectToV1(business.document); if (after.ok === false) throw new Error('projection');
  expect(after.hash).toBe(before.hash); expect(after.spec.metadata.createdAt).toBe('2026-09-02'); expect(coveredDigest(business.document)).not.toBe(coveredDigest(document));
  const technical = applyEdit(document, document.revision.number, { op: 'update_record', type: 'mapping', id: document.technical.mappings[0].id, patch: { fieldMappings: [{ sourceField: 'name', targetField: 'externalId', transformationType: 'direct', isRequired: false }] } }, d);
  if (technical.ok === false) throw new Error(technical.message);
  const edited = projectToV1(technical.document); if (edited.ok === false) throw new Error('projection');
  expect(edited.hash).not.toBe(before.hash); expect(roundTripCheck(technical.document, technical.document.attachments[0].id)).toMatchObject({ faithful: false, differences: ['mappings[0].fieldMappings[0].isRequired', 'mappings[0].fieldMappings[1]', 'mappings[0].fieldMappings[2]'] }); // the patch replaces the three fixture field mappings with one, so the two dropped rows are differences too (found by executing the test)
});
it('emits legacy reference strings for unresolved references and aliases for edited ones', async () => {
  const { document } = await imported(problematicFixture());
  const projected = projectToV1(document); if (projected.ok === false) throw new Error('projection');
  expect(projected.spec.objects[2].system).toBe('unknown-system');
  const d = deps(); const shipment = document.technical.objects[2];
  const fixed = applyEdit(document, document.revision.number, { op: 'update_record', type: 'object', id: shipment.id, patch: { systemId: document.technical.systems[0].id } }, d);
  if (fixed.ok === false) throw new Error(fixed.message);
  const again = projectToV1(fixed.document); if (again.ok === false) throw new Error('projection');
  expect(again.spec.objects[2].system).toBe('shopify');
});
it('refuses projection with every unsupported path instead of synthesizing approvals, tolerances, metadata or systems', () => {
  const doc = syntheticEngagement(); // authored, never imported
  const result = projectToV1(doc);
  expect(result.ok).toBe(false);
  if (result.ok === true) return;
  const paths = result.unsupported.map(u => u.path);
  for (const p of ['metadata.id', 'metadata.name', 'metadata.version', 'metadata.author', 'metadata.createdAt', 'metadata.evidenceLevel', 'goals', 'approvals', 'dlp', 'testPlan.tolerances.amountMinorUnits', 'testPlan.acceptance', 'proposalInputs', 'objects[1].keyFields']) expect(paths).toContain(p);
  expect(result.unsupported.find(u => u.path === 'testPlan.tolerances.amountMinorUnits')?.reason).toContain('never synthesized');
  expect(JSON.stringify(result)).not.toContain('"spec"');
});
it('states the current technical contract of an authored draft without v1 metadata, and the contract/projection modules never import readiness, packages, authoring or the importer (Codex R24: no cycle)', () => {
  const doc = syntheticEngagement(); doc.technical.objects[1].keyFields = ['externalId'];
  const contract = projectTechnicalContract(doc);
  if (contract.ok === false) throw new Error(JSON.stringify(contract.unsupported));
  expect(contract.contract.systems.map(s => s.id)).toEqual(doc.technical.systems.filter(s => s.status === 'active').map(s => s.id)); expect(contract.contract.goals).toEqual([]); expect(semanticFindings(contract.contract)).toEqual([]);
  expect(projectToV1(doc).ok).toBe(false); // the contract is stated; the full v1 file is still refused because metadata, policies and inputs are never synthesized
  for (const file of ['src/blueprint/engagement/contract.ts', 'src/blueprint/engagement/interchange/v1Projection.ts']) expect(readFileSync(path.resolve(file), 'utf8')).not.toMatch(/from '\.{1,2}\/(readiness|packages\/|interchange\/v1Import|authoring)/);
});
it('diffPaths names nested differences deterministically', () => {
  expect(diffPaths({ a: [1, { b: 2 }], c: 'x' }, { a: [1, { b: 3 }], c: 'x', d: 1 })).toEqual(['a[1].b', 'd']);
});

it('P-P2B-5: v1 projection preserves hash or refuses', async () => {
  const raw = fullyPopulatedFixture(); const { document, attachmentId } = await imported(raw);
  const saved = parseEngagementFile(serializeEngagement(document, T0)); if (!saved.ok) throw new Error(saved.errors.join('; '));
  const original = saved.document.attachments[0].document as ReturnType<typeof BlueprintSpecSchema.parse>;
  const projected = projectToV1(saved.document); if (!projected.ok) throw new Error(JSON.stringify(projected.unsupported));
  expect(diffPaths(projected.spec, original)).toEqual([]);
  expect(JSON.stringify(normalizeV1(projected.spec))).toBe(JSON.stringify(original));
  expect(projected.hash).toBe(contentHash(BlueprintSpecSchema.parse(raw)));
  expect(roundTripCheck(saved.document, attachmentId).faithful).toBe(true);
  expect(projected.spec.mappings[0].fieldMappings[0]).toMatchObject({
    defaultValue: { a: 2, z: 1 }, cardinality: { resolution: 'aggregate', operator: 'join', separator: ', ' },
    transformationConfig: { mappings: { a: 2, z: 1 }, defaultValue: { a: 2, z: 1 }, fields: ['name'], required: true },
  });
  expect(projected.spec.mappings[0].fieldMappings[1].cardinality).toEqual({ resolution: 'select_one', orderBy: [{ field: 'createdAt', direction: 'desc' }], tieBreak: { field: 'id', direction: 'asc' } });
  const unsupported = structuredClone(saved.document); delete unsupported.technical.systems[0].evidenceRung; delete unsupported.scope.risks[0].mitigation;
  const refused = projectToV1(unsupported);
  expect(refused).toMatchObject({ ok: false, unsupported: expect.arrayContaining([expect.objectContaining({ path: 'systems[0].evidenceLevel' }), expect.objectContaining({ path: 'risks[0].mitigation' })]) });
  expect(refused).not.toHaveProperty('spec');
});
it('lists optional nested v1 paths explicitly in the source table', () => {
  for (const field of ['systems[].edition', 'systems[].apiVersion', 'integrationPaths[].product', 'mappings[].fieldMappings[].defaultValue', 'mappings[].fieldMappings[].transformationConfig', 'mappings[].fieldMappings[].cardinality', 'mappings[].goldenCases[].input.id', 'mappings[].goldenCases[].input.externalId']) {
    expect(V1_PROJECTION_TABLE.find(row => row.v1Path === field)).toMatchObject({ required: false, source: expect.any(String) });
  }
});
it('checks original integrity before declaring a faithful round trip', async () => {
  const { document, attachmentId } = await imported(fullyPopulatedFixture());
  const findings = structuredClone(document); findings.attachments[0].findings.push('forged findings');
  expect(roundTripCheck(findings, attachmentId)).toMatchObject({ faithful: false, differences: expect.arrayContaining([expect.stringContaining('frozen v1 findings mismatch')]) });
  const order = structuredClone(document); const original = order.attachments[0].document as ReturnType<typeof BlueprintSpecSchema.parse>;
  original.mappings[0].goldenCases[0].input.fields = Object.fromEntries(Object.entries(original.mappings[0].goldenCases[0].input.fields).reverse());
  expect(roundTripCheck(order, attachmentId)).toMatchObject({ faithful: false, differences: expect.arrayContaining([expect.stringContaining('normalized v1 form')]) });
});
it('exports the approved pure APIs from the public engagement entry point', () => {
  expect(engagement.importRawV1).toBe(importRawV1);
  expect(engagement.projectToV1).toBe(projectToV1);
  expect(engagement.roundTripCheck).toBe(roundTripCheck);
});

type Artifacts = ReturnType<typeof exportBlueprint>;
const sha = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
function fixedExport(spec: ReturnType<typeof BlueprintSpecSchema.parse>): Artifacts {
  const hash = contentHash(spec); // independently bind each export's validation to its own spec
  return exportBlueprint(spec, { ok: true, issues: [], executable: false, reasons: ['synthetic non-executable comparison; validation was not run'], hash }, [],
    { contentHash: hash, headSha: 'synthetic', reviewStateHash: null, registryHash: 'synthetic', derivedAt: T0 }, null, { exportedAt: T0 });
}
function sameArtifact(a: Partial<Artifacts>, b: Partial<Artifacts>, name: keyof Artifacts): boolean {
  const left = a[name]; const right = b[name];
  return typeof left === 'string' && typeof right === 'string' && Buffer.from(left, 'utf8').equals(Buffer.from(right, 'utf8')) && sha(left) === sha(right);
}
it.each([
  ['X-blueprint.export.json: legacy artifact blueprint.export.json is preserved', 'blueprint.export.json'],
  ['X-proposal.md: legacy artifact proposal.md is preserved', 'proposal.md'],
  ['X-backlog.md: legacy artifact backlog.md is preserved', 'backlog.md'],
  ['X-control-matrix.md: legacy artifact control-matrix.md is preserved', 'control-matrix.md'],
  ['X-test-plan.md: legacy artifact test-plan.md is preserved', 'test-plan.md'],
] as const)('%s', async (_title, artifact) => {
  const { document } = await imported(fullyPopulatedFixture());
  const saved = parseEngagementFile(serializeEngagement(document, T0)); if (!saved.ok) throw new Error(saved.errors.join('; '));
  const original = saved.document.attachments[0].document as ReturnType<typeof BlueprintSpecSchema.parse>;
  const projected = projectToV1(saved.document); if (!projected.ok) throw new Error(JSON.stringify(projected.unsupported));
  const originalBytes = fixedExport(original); const projectedBytes = fixedExport(projected.spec);
  expect(sameArtifact(originalBytes, projectedBytes, artifact)).toBe(true);
  expect(sha(projectedBytes[artifact])).toBe(sha(originalBytes[artifact]));
  const altered = { ...projectedBytes, [artifact]: projectedBytes[artifact] + '\nmodified' };
  expect(sameArtifact(originalBytes, altered, artifact)).toBe(false);
  const omitted: Partial<Artifacts> = { ...projectedBytes }; delete omitted[artifact];
  expect(sameArtifact(originalBytes, omitted, artifact)).toBe(false);
  const unsupported = structuredClone(saved.document); delete unsupported.technical.v1.approvals;
  const refused = projectToV1(unsupported);
  expect(refused).toMatchObject({ ok: false, unsupported: expect.arrayContaining([expect.objectContaining({ path: 'approvals' })]) });
  expect(refused).not.toHaveProperty('spec');
});
it('documents raw unsorted-record export limits while preserving direct bytes for unsorted outer keys with normalized records', async () => {
  const raw = fullyPopulatedFixture(); const normalized = normalizeV1(raw);
  expect(contentHash(BlueprintSpecSchema.parse(raw))).toBe(contentHash(normalized));
  expect(fixedExport(BlueprintSpecSchema.parse(raw))['blueprint.export.json']).not.toBe(fixedExport(normalized)['blueprint.export.json']);
  const outerOnly = Object.fromEntries(Object.entries(normalized).reverse());
  expect(Object.keys(outerOnly)).not.toEqual(Object.keys(normalized));
  const { document } = await imported(outerOnly);
  const saved = parseEngagementFile(serializeEngagement(document, T0)); if (!saved.ok) throw new Error(saved.errors.join('; '));
  const projected = projectToV1(saved.document); if (!projected.ok) throw new Error(JSON.stringify(projected.unsupported));
  expect(fixedExport(projected.spec)).toEqual(fixedExport(BlueprintSpecSchema.parse(outerOnly)));
});
