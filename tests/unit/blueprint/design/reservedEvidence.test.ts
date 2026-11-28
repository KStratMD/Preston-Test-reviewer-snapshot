import { applyEdit, type AuthoringDeps } from '../../../../src/blueprint/engagement/authoring';
import type { EngagementDocument } from '../../../../src/blueprint/engagement/document';
import { validateReferences } from '../../../../src/blueprint/engagement/references';
import { parseEngagementFile, serializeEngagement } from '../../../../src/blueprint/engagement/persistence';
import { syntheticEngagement, hex, T0 } from '../engagement/fixtures';
import { installNetworkGuard } from './networkGuard';

const prefixes = ['blueprint-mapping-test-review:', 'blueprint-design-suggestion:'];
const deps = (): AuthoringDeps => { let n = 700; return { newId: p => `${p}_${hex(n++)}`, now: () => T0 }; };
let restore: () => void;
beforeEach(() => { restore = installNetworkGuard(); });
afterEach(() => restore());
function reserved(prefix = prefixes[0]): EngagementDocument {
  const doc = syntheticEngagement();
  doc.evidence = [{ id: `ev_${hex(600)}`, status: 'active', label: 'synthetic_test', statement: 'Synthetic operator attribution', sourceRef: `${prefix}v99:synthetic-history` }];
  doc.links = [{ id: `link_${hex(600)}`, kind: 'evidenced_by', from: { type: 'mapping', id: doc.technical.mappings[0].id }, to: { type: 'evidence', id: doc.evidence[0].id } }];
  return doc;
}
function refused(doc: EngagementDocument, command: unknown): void {
  const bytes = JSON.stringify(doc), links = JSON.stringify(doc.links);
  expect(applyEdit(doc, doc.revision.number, command, deps())).toMatchObject({ ok: false, code: 'rejected' });
  expect(JSON.stringify(doc)).toBe(bytes); expect(JSON.stringify(doc.links)).toBe(links);
}
function retire(doc: EngagementDocument, type: 'mapping' | 'evidence'): EngagementDocument {
  const id = type === 'mapping' ? doc.technical.mappings[0].id : doc.evidence[0].id;
  const result = applyEdit(doc, doc.revision.number, { op: 'retire_record', type, id, reason: 'Retained synthetic history' }, deps());
  if (result.ok === false) throw Error(result.message);
  return result.document;
}

it('applyEdit rejects record_mapping_test_review as unknown op', () => {
  refused(syntheticEngagement(), { op: 'record_mapping_test_review', mappingId: `map_${hex(1)}`, reviewerRole: 'synthetic reviewer', statement: 'Reviewed' });
});
it.each(prefixes)('add_record cannot create a reserved prefix: %s', prefix => {
  refused(syntheticEngagement(), { op: 'add_record', type: 'evidence', record: { label: 'synthetic_test', statement: 'Forged attribution', sourceRef: prefix + 'future:abc' } });
});
it.each(prefixes)('update_record cannot add a reserved prefix: %s', prefix => {
  const doc = syntheticEngagement();
  refused(doc, { op: 'update_record', type: 'evidence', id: doc.evidence[0].id, patch: { sourceRef: prefix + 'v1:abc' } });
});
it.each(prefixes.flatMap(prefix => [
  { prefix, patch: { statement: 'Changed review' } },
  { prefix, patch: { sourceRef: 'ordinary-source' } },
  { prefix, patch: { sourceRef: `${prefix}v2:other` } },
  { prefix, patch: {}, clear: ['sourceRef'] },
  { prefix, patch: {}, clear: ['limitations'] },
]))('update_record cannot change, clear or edit reserved evidence: %j', ({ prefix, patch, ...extra }) => {
  const doc = reserved(prefix);
  refused(doc, { op: 'update_record', type: 'evidence', id: doc.evidence[0].id, patch, ...extra });
});
it.each(prefixes)('delete_record refuses unlinked reserved evidence: %s', prefix => {
  const doc = reserved(prefix); doc.links = [];
  refused(doc, { op: 'delete_record', type: 'evidence', id: doc.evidence[0].id });
});
it.each(prefixes)('forged unlink-then-delete is refused before and after the mapping is retired: %s', prefix => {
  for (const retired of [false, true]) {
    const initial = reserved(prefix), doc = retired ? retire(initial, 'mapping') : initial;
    refused(doc, { op: 'remove_link', id: doc.links[0].id });
    refused(doc, { op: 'delete_record', type: 'evidence', id: doc.evidence[0].id });
  }
});
it.each(prefixes)('retire_record with reason is allowed and historical cascade is refused: %s', prefix => {
  let doc = reserved(prefix); const evidence = JSON.stringify(doc.evidence[0]), links = JSON.stringify(doc.links);
  refused(doc, { op: 'retire_record', type: 'evidence', id: doc.evidence[0].id, reason: ' ' });
  doc = retire(doc, 'evidence');
  expect(doc.evidence[0]).toEqual({ ...JSON.parse(evidence), status: 'retired', retiredReason: 'Retained synthetic history' });
  expect(JSON.stringify(doc.links)).toBe(links);
  for (const retired of [false, true]) {
    const historical = retired ? retire(doc, 'mapping') : doc;
    refused(historical, { op: 'delete_record', type: 'mapping', id: historical.technical.mappings[0].id });
    refused(historical, { op: 'remove_link', id: historical.links[0].id });
    const reopened = parseEngagementFile(serializeEngagement(historical, T0));
    if (reopened.ok === false) throw Error(reopened.errors.join('; '));
    expect(JSON.stringify(reopened.document.links)).toBe(JSON.stringify(historical.links));
    expect(JSON.stringify(reopened.document.evidence)).toBe(JSON.stringify(historical.evidence));
    refused(reopened.document, { op: 'delete_record', type: 'mapping', id: historical.technical.mappings[0].id });
  }
});
it.each(['requirement', 'decision', 'assumption', 'risk', 'system', 'transport', 'mapping'] as const)('guards every historical attribution far endpoint before cascade: %s', type => {
  const doc = reserved();
  doc.decisions = [{ id: `dec_${hex(1)}`, status: 'retired', retiredReason: 'history', statement: 'Synthetic decision', rationale: 'test', responsibleRole: 'test', decidedAt: T0, shareable: false }];
  doc.scope.assumptions = [{ id: `asm_${hex(1)}`, status: 'retired', retiredReason: 'history', statement: 'Synthetic assumption', ownerRole: 'test', condition: 'test', reviewable: true }];
  const endpoints = { requirement: doc.scope.requirements[0], decision: doc.decisions[0], assumption: doc.scope.assumptions[0], risk: doc.scope.risks[0], system: doc.technical.systems[0], transport: doc.technical.transports[0], mapping: doc.technical.mappings[0] };
  const endpoint = endpoints[type]; endpoint.status = 'retired'; endpoint.retiredReason = 'history';
  doc.evidence[0].status = 'retired'; doc.evidence[0].retiredReason = 'history';
  // Remove unrelated fixture references so only the historical link protects it.
  doc.technical.objects = []; doc.technical.ownership = [];
  doc.technical.mappings = type === 'mapping' ? [{ ...doc.technical.mappings[0], sourceObjectId: undefined, targetObjectId: undefined }] : [];
  if (type === 'mapping') { delete doc.technical.mappings[0].sourceObjectId; delete doc.technical.mappings[0].targetObjectId; }
  doc.technical.transports = type === 'transport' ? [{ ...doc.technical.transports[0] }] : [];
  if (type === 'transport') { delete doc.technical.transports[0].fromSystemId; delete doc.technical.transports[0].toSystemId; }
  doc.links[0].from = { type, id: endpoint.id };
  expect(validateReferences(doc)).toEqual([]);
  refused(doc, { op: 'delete_record', type, id: endpoint.id });
});
it('ordinary evidence still supports add, update, unlink and delete', () => {
  const d = deps(); let doc = syntheticEngagement();
  for (const command of [
    { op: 'update_record', type: 'evidence', id: doc.evidence[0].id, patch: { statement: 'Ordinary edit' }, clear: ['sourceRef'] },
    { op: 'add_record', type: 'evidence', record: { label: 'reported', statement: 'Ordinary additional evidence', sourceRef: 'unreserved:source' } },
    { op: 'remove_link', id: doc.links[0].id },
    { op: 'delete_record', type: 'evidence', id: doc.evidence[0].id },
  ]) { const result = applyEdit(doc, doc.revision.number, command, d); if (result.ok === false) throw Error(result.message); doc = result.document; }
  expect(doc.evidence).toHaveLength(1);
});
it.each(prefixes)('generic add_link cannot attach reserved evidence, so no unremovable current link appears: %s', prefix => {
  const doc = reserved(prefix); doc.links = [];
  refused(doc, { op: 'add_link', kind: 'evidenced_by', from: { type: 'mapping', id: doc.technical.mappings[0].id }, to: { type: 'evidence', id: doc.evidence[0].id } });
});
it('generic add_link still attaches ordinary evidence', () => {
  const doc = syntheticEngagement(); doc.links = [];
  const result = applyEdit(doc, doc.revision.number, { op: 'add_link', kind: 'evidenced_by', from: { type: 'mapping', id: doc.technical.mappings[0].id }, to: { type: 'evidence', id: doc.evidence[0].id } }, deps());
  if (result.ok === false) throw Error(result.message);
  expect(result.document.links).toHaveLength(1);
});
