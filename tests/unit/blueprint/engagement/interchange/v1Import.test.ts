import { importRawV1 } from '../../../../../src/blueprint/engagement/interchange/v1Import';
import { EngagementDocumentSchema } from '../../../../../src/blueprint/engagement/document';
import { validateReferences } from '../../../../../src/blueprint/engagement/references';
import { contentHash } from '../../../../../src/blueprint/v1ContentHash';
import { BlueprintSpecSchema } from '../../../../../src/blueprint/schema/blueprintSpec';
import { fixture } from '../../helpers';
import { hex, T0 } from '../fixtures';
import { problematicFixture, unsortedFixture } from './v1Fixtures';
import { normalizeV1, importV1FindingsV1, verifyV1Attachment } from '../../../../../src/blueprint/engagement/contract';
import { serializeEngagement, parseEngagementFile } from '../../../../../src/blueprint/engagement/persistence';
import { MAX_DOCUMENT_BYTES, MAX_JSON_DEPTH, MAX_RECORDS, MAX_STRING_CHARS } from '../../../../../src/blueprint/engagement/bounds';
import { canonicalize } from '../../../../../src/blueprint/engagement/canonical';
import * as contract from '../../../../../src/blueprint/engagement/contract';
import { countIdentified } from '../../../../../src/blueprint/engagement/records';

const deps = () => { let n = 800; return { newId: (p: string) => `${p}_${hex(n++)}`, now: () => T0 }; };
it('preflights an under-5-MiB 12000-record import before findings or ID allocation', async () => {
  const spec = fixture(); spec.metadata.name = 'PRIVATE oversized input';
  spec.systems = Array.from({ length: 6000 }, (_, i) => ({ ...spec.systems[0], id: 's' + i }));
  spec.objects = Array.from({ length: 6000 }, (_, i) => ({ ...spec.objects[0], id: 'o' + i, system: 's5999' }));
  const raw = JSON.stringify(spec); expect(Buffer.byteLength(raw)).toBeLessThan(MAX_DOCUMENT_BYTES);
  let allocated = 0; const findings = jest.spyOn(contract, 'importV1FindingsV1');
  try {
    const result = await importRawV1(raw, { now: () => T0, newId: () => { allocated++; throw new Error('unexpected ID allocation'); } });
    expect(allocated).toBe(0); expect(findings).not.toHaveBeenCalled();
    expect(result).toEqual({ ok: false, errors: ['raw v1 import exceeds the 2000 identified records/links limit'] });
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
  } finally { findings.mockRestore(); }
});
it.each(['systems', 'integrationPaths', 'objects', 'ownership', 'mappings', 'risks', 'goals', 'exceptions', 'backlog', 'blockers', 'outcomes'] as const)('preflights identified %s rows using the expanded engagement count', async field => {
  const spec = fixture();
  // This fixture imports as 16 identified rows, including its attachment.
  const row = field === 'blockers' ? { id: 'private-blocker', statement: 'private', owner: 'lead' } : spec[field][0];
  spec[field] = [...spec[field], ...Array.from({ length: 1985 }, () => structuredClone(row))];
  let allocated = 0;
  const result = await importRawV1(JSON.stringify(spec), { now: () => T0, newId: () => { allocated++; throw new Error('unexpected ID allocation'); } });
  expect(allocated).toBe(0);
  expect(result).toEqual({ ok: false, errors: ['raw v1 import exceeds the 2000 identified records/links limit'] });
});
it('admits exactly 2000 expanded identified rows and refuses 2001 before allocating IDs', async () => {
  const spec = fixture();
  spec.goals = Array.from({ length: 1985 }, (_, i) => ({ ...spec.goals[0], id: 'g' + i }));
  const atLimit = await importRawV1(JSON.stringify(spec), deps());
  if (!atLimit.ok) throw new Error(atLimit.errors.join('; '));
  expect(countIdentified(atLimit.document)).toBe(2000);
  spec.goals.push({ ...spec.goals[0], id: 'over' });
  let allocated = 0;
  const overLimit = await importRawV1(JSON.stringify(spec), { now: () => T0, newId: () => { allocated++; throw new Error('unexpected ID allocation'); } });
  expect(allocated).toBe(0);
  expect(overLimit).toEqual({ ok: false, errors: ['raw v1 import exceeds the 2000 identified records/links limit'] });
});
it('does not count id-less adapter rows, nested criteria or inert transformations as identified records', async () => {
  const spec = fixture();
  spec.adapterRequirements = Array.from({ length: 2001 }, () => ({ system: 'shopify', capabilities: ['read'] }));
  spec.goals[0].successCriteria = Array.from({ length: 2001 }, () => 'criterion');
  spec.transformations = Array.from({ length: 2001 }, () => ({ inert: false }));
  const result = await importRawV1(JSON.stringify(spec), deps());
  if (!result.ok) throw new Error(result.errors.join('; '));
  expect(countIdentified(result.document)).toBe(16);
  expect(result.document.technical.v1.adapterRequirements).toHaveLength(2001);
  expect(result.document.technical.v1.goals[0].successCriteria).toHaveLength(2001);
  expect(result.document.technical.v1.transformations).toHaveLength(2001);
});

it('admits a schema-valid v1 document, preserves it as an immutable attachment and reports semantic findings without repairing them', async () => {
  const spec = problematicFixture(); const parsed = BlueprintSpecSchema.parse(spec);
  const result = await importRawV1(JSON.stringify(spec), deps());
  if (result.ok === false) throw new Error(result.errors.join('; '));
  const { document, report, attachmentId } = result;
  expect(EngagementDocumentSchema.safeParse(document).success).toBe(true); expect(validateReferences(document)).toEqual([]);
  const attachment = document.attachments.find(a => a.id === attachmentId);
  expect(attachment).toMatchObject({ kind: 'raw_v1_import', importedAt: T0, sha256: contentHash(parsed), document: parsed, findings: expect.arrayContaining([expect.stringContaining('duplicate id g1')]) });
  expect(report.findings).toEqual(expect.arrayContaining([
    'goals: duplicate id g1', 'object shipment references unknown system unknown-system', 'ownership: repeated entity order', 'mapping m_order_to_salesorder: repeated golden case name "paid order maps totals and customer"',
  ]));
  expect(report.warnings).toEqual(expect.arrayContaining(['1 v1 transformations entry retained as an inert legacy declaration (not executed)', 'legacy evidenceLevel/evidence rungs are imported assertions, not new observations']));
  expect(document.technical.v1.metadata).toEqual(parsed.metadata); expect(document.context.customerRef).toBe('customer-fixture-001'); expect(document.context.purpose).toBe(''); expect(document.context.responsibleStaffRole).toBe('');
  expect(document.technical.systems.map(s => s.legacy?.alias)).toEqual(['shopify', 'netsuite', 'shopify_payments']);
  expect(document.technical.objects[2].systemId).toBeUndefined(); expect(document.technical.objects[2].legacy).toEqual({ alias: 'shipment', index: 2, refs: { system: 'unknown-system' } }); // an unresolved reference leaves the key absent (toMatchObject with an undefined value demands the key exist — found by executing the test)
  expect(document.technical.ownership.map(o => o.legacy?.alias)).toEqual(['order', 'salesorder', 'order']);
  expect(document.technical.mappings[0]).toMatchObject({ selectedForDelivery: false, testsApplicability: 'applicable', legacy: { alias: 'm_order_to_salesorder', refs: { sourceObject: 'order', targetObject: 'salesorder' } } });
  expect(document.technical.v1.transformations).toEqual(spec.transformations);
  expect(document.technical.v1.testPlan.tolerances).toEqual({ amountMinorUnits: 0 }); expect(document.scope.risks[0]).toMatchObject({ legacy: { alias: 'r1' }, mitigation: 'Design on Level 1 first' });
  expect(document.evidence).toEqual([]); expect(document.history.acceptances).toEqual([]); // nothing invented
  // Codex R9 (importer path): the immutable-original invariant holds IMMEDIATELY after import, on nested values and findings, not only after a later edit or engagement-file parse
  const original = attachment as NonNullable<typeof attachment>; const goals = (original.document as { goals: Record<string, unknown>[] }).goals;
  expect(Object.isFrozen(original)).toBe(true); expect(Object.isFrozen(original.document)).toBe(true); expect(Object.isFrozen(goals)).toBe(true); expect(Object.isFrozen(goals[0])).toBe(true); expect(Object.isFrozen(original.findings)).toBe(true);
  expect(() => { goals.push({}); }).toThrow(/not extensible/); expect(() => { goals[0].id = 'tampered'; }).toThrow(/read only/); expect(() => { (original.findings as string[]).push('x'); }).toThrow(/not extensible/); // matched by message, not constructor: under Jest the TypeError comes from another realm (found by executing the test)
});
it('explicitly reports that executable validation was not run', async () => {
  const result = await importRawV1(JSON.stringify(problematicFixture()), deps());
  if (result.ok === false) throw new Error(result.errors.join('; '));
  expect(result.report).toMatchObject({ executableValidation: 'not_run' });
  expect(result.report).not.toHaveProperty('validator');
  expect(Object.isFrozen(result.document.attachments[0])).toBe(true); expect(Object.isFrozen(result.document.attachments[0].document)).toBe(true);
});
it('rejects schema-invalid, oversized-depth and non-object inputs without creating a document', async () => {
  const invalid = fixture(); invalid.metadata.version = 'not-semver';
  expect(await importRawV1(JSON.stringify(invalid), deps())).toMatchObject({ ok: false, errors: [expect.stringContaining('metadata.version')] });
  let deep: unknown = 'x'; for (let i = 0; i < 40; i++) deep = { d: deep };
  expect(await importRawV1(JSON.stringify({ ...fixture(), transformations: [deep] }), deps())).toMatchObject({ ok: false, errors: [expect.stringContaining('depth')] });
  expect(await importRawV1('{}', deps())).toMatchObject({ ok: false });
});

it('P-P2B-4: v1 original survives import', async () => {
  const spec = unsortedFixture(); const originalText = JSON.stringify(spec);
  const result = await importRawV1(originalText, deps());
  if (!result.ok) throw new Error(result.errors.join('; '));
  const a = result.document.attachments[0]; const normalized = normalizeV1(spec);
  expect(JSON.stringify(a.document)).toBe(JSON.stringify(normalized));
  expect(contentHash(normalized)).toBe(contentHash(BlueprintSpecSchema.parse(spec)));
  expect(JSON.stringify(a.document)).not.toBe(JSON.stringify(BlueprintSpecSchema.parse(spec)));
  expect(result.report.warnings.join(' ')).toMatch(/raw.*export.*bytes.*differ/i);
  expect(result.report.findings).toEqual(importV1FindingsV1(normalized));
  const reopened = parseEngagementFile(serializeEngagement(result.document, T0));
  if (!reopened.ok) throw new Error(reopened.errors.join('; '));
  expect(JSON.stringify(reopened.document.attachments[0].document)).toBe(JSON.stringify(normalized));
  expect(reopened.document.attachments[0].findings).toEqual(result.report.findings);
  expect(verifyV1Attachment(reopened.document.attachments[0]).ok).toBe(true);
  expect(Object.isFrozen(reopened.document.attachments[0].document)).toBe(true);
  expect(JSON.stringify(spec)).toBe(originalText);
});

it.each([
  ['invalid JSON', '{'],
  ['envelope', '{"exportSchemaVersion":1,"schemaVersion":1,"metadata":{},"systems":[],"mappings":[]}'],
  ['tutorial', '{"version":1,"drafts":[],"completed":[]}'], ['engagement', '{"format":"squire-engagement","engagementSchemaVersion":1}'],
  ['unknown format', '{}'], ['non-object', '[]'],
])('refuses %s before constructing a document', async (_label, raw) => {
  let allocated = 0;
  const result = await importRawV1(raw, { now: () => T0, newId: () => { allocated++; return 'eng_00000001'; } });
  expect(result.ok).toBe(false); expect(result).not.toHaveProperty('document'); expect(allocated).toBe(0);
  if (_label !== 'invalid JSON') expect(result).toMatchObject({ errors: ['expected a raw v1 Blueprint document, not an envelope, engagement, tutorial or unknown format'] });
});
it.each([
  ['BOM', (raw: string) => '\ufeff' + raw, 'raw v1 JSON must not contain a BOM'],
  ['prototype key', (raw: string) => raw.replace('{', '{"__proto__":{},'), 'forbidden JSON prototype key'],
  ['constructor key', (raw: string) => raw.replace('{', '{"x":{"constructor":1},'), 'forbidden JSON prototype key'],
  ['nested prototype key', (raw: string) => raw.replace('{', '{"x":{"prototype":1},'), 'forbidden JSON prototype key'],
  ['duplicate key', (raw: string) => raw.replace('{', '{"schemaVersion":1,'), 'duplicate JSON key'],
  ['escaped duplicate key', (raw: string) => raw.replace('{', '{"schema\\u0056ersion":1,'), 'duplicate JSON key'],
] as const)('rejects %s on an otherwise valid v1 source through its early guard', async (_label, alter, message) => {
  const valid = JSON.stringify(fixture());
  expect(BlueprintSpecSchema.safeParse(JSON.parse(valid)).success).toBe(true);
  let allocated = 0;
  const result = await importRawV1(alter(valid), { now: () => T0, newId: () => { allocated++; return 'eng_00000001'; } });
  expect(result).toMatchObject({ ok: false, errors: [expect.stringContaining(message)] });
  expect(result).not.toHaveProperty('document'); expect(allocated).toBe(0);
});
it('checks actual UTF-8 bytes, string bounds and hidden duplicate-key depth before recursive work', async () => {
  expect(await importRawV1(' '.repeat(MAX_DOCUMENT_BYTES) + '{}', deps())).toMatchObject({ ok: false });
  const multibyte = '{"x":"' + 'é'.repeat(MAX_DOCUMENT_BYTES / 2) + '"}';
  expect(multibyte.length).toBeLessThan(MAX_DOCUMENT_BYTES);
  expect(await importRawV1(multibyte, deps())).toMatchObject({ ok: false, errors: [expect.stringContaining('5 MiB')] });
  const spec = fixture(); spec.metadata.name = 'x'.repeat(20001);
  expect(await importRawV1(JSON.stringify(spec), deps())).toMatchObject({ ok: false, errors: [expect.stringContaining('characters')] });
  const valid = JSON.stringify(fixture());
  const hiddenDepth = valid.replace('{', '{"x":' + '['.repeat(100) + '0' + ']'.repeat(100) + ',"x":0,');
  expect(await importRawV1(hiddenDepth, deps())).toMatchObject({ ok: false, errors: [expect.stringContaining('JSON depth exceeds 32')] });
  const hiddenDuplicate = valid.replace('{', '{"x":{"duplicate":1,"duplicate":2},"x":0,');
  expect(await importRawV1(hiddenDuplicate, deps())).toMatchObject({ ok: false, errors: [expect.stringContaining('duplicate JSON key')] });
});
it('refuses an incomplete v1 source instead of inventing required fields', async () => {
  const spec = fixture(); delete spec.mappings[0].fieldMappings[0].isRequired;
  expect(BlueprintSpecSchema.safeParse(spec).success).toBe(false);
  expect(await importRawV1(JSON.stringify(spec), deps())).toMatchObject({ ok: false, errors: expect.arrayContaining([expect.stringContaining('isRequired')]) });
});
it('refuses an under-limit raw original whose expanded saved engagement exceeds byte or record bounds', async () => {
  const spec = fixture(); spec.risks = Array.from({ length: 150 }, (_, i) => ({ id: 'r' + i, statement: 'x'.repeat(19000), severity: 'low', mitigation: 'm' }));
  const raw = JSON.stringify(spec); expect(Buffer.byteLength(raw)).toBeLessThan(MAX_DOCUMENT_BYTES);
  expect(await importRawV1(raw, deps())).toMatchObject({ ok: false, errors: expect.arrayContaining([expect.stringContaining('5 MiB')]) });
  const over = fixture(); over.goals = Array.from({ length: MAX_RECORDS + 1 }, (_, i) => ({ ...over.goals[0], id: 'g' + i }));
  expect(await importRawV1(JSON.stringify(over), deps())).toMatchObject({ ok: false, errors: expect.arrayContaining([expect.stringContaining('identified records')]) });
});
it('converts every thrown import error, including RangeError, into a refusal', async () => {
  expect(await importRawV1(JSON.stringify(fixture()), { newId: () => { throw new RangeError('synthetic range failure'); }, now: () => T0 })).toMatchObject({ ok: false });
});
it('refuses import when the core attachment integrity gate detects a hash failure', async () => {
  // Fault injection at the core gate exercises the importer's refusal path;
  // the real verifier supplies the checksum failure rather than a fake verdict.
  const realVerify = contract.verifyV1Attachment;
  const verifier = jest.spyOn(contract, 'verifyV1Attachment').mockImplementation(a => realVerify({ ...a, sha256: '0'.repeat(64) }));
  try {
    const result = await importRawV1(JSON.stringify(fixture()), deps());
    expect(result).toMatchObject({ ok: false, errors: expect.arrayContaining([expect.stringContaining('hash mismatch')]) });
    expect(result).not.toHaveProperty('document');
  } finally { verifier.mockRestore(); }
  expect((await importRawV1(JSON.stringify(fixture()), deps())).ok).toBe(true);
});
it('checks order-sensitive normalized originals independently of canonical equality', async () => {
  const result = await importRawV1(JSON.stringify(unsortedFixture()), deps());
  if (!result.ok) throw new Error(result.errors.join('; '));
  const a = structuredClone(result.document.attachments[0]);
  const original = a.document as ReturnType<typeof BlueprintSpecSchema.parse>;
  original.mappings[0].goldenCases[0].input.fields = { z: 1, a: { a: 3, z: 2 } };
  expect(canonicalize(original)).toBe(canonicalize(normalizeV1(original)));
  expect(verifyV1Attachment(a)).toMatchObject({ ok: false, errors: expect.arrayContaining([expect.stringContaining('normalized')]) });
  const saved = structuredClone(result.document); saved.attachments[0] = a;
  expect(parseEngagementFile(JSON.stringify(saved))).toMatchObject({ ok: false, errors: expect.arrayContaining([expect.stringContaining('normalized')]) });
});
it('refuses non-JSON direct-call originals even when JSON.stringify would hide their values', async () => {
  const result = await importRawV1(JSON.stringify(fixture()), deps());
  if (!result.ok) throw new Error(result.errors.join('; '));
  for (const value of [undefined, () => 'inert but not JSON']) {
    const a = structuredClone(result.document.attachments[0]);
    const original = a.document as ReturnType<typeof BlueprintSpecSchema.parse>;
    original.transformations = [value]; a.sha256 = contentHash(original);
    expect(verifyV1Attachment(a).ok).toBe(false);
  }
});
it('pins the frozen v1 finding rules and shared mapping-contract messages with a complete golden report', () => {
  const spec = problematicFixture();
  spec.integrationPaths[0].from = 'unknown-from'; spec.integrationPaths[0].to = 'unknown-to';
  spec.ownership.push({ entity: 'unknown-owned', owner: 'unknown-owner', consumers: ['unknown-consumer'], conflictPolicy: 'source_wins', fieldOverrides: [{ field: 'x', owner: 'unknown-field-owner' }] });
  spec.mappings[0].sourceObject = 'unknown-source'; spec.mappings[0].targetObject = 'unknown-target';
  spec.mappings[0].fieldMappings = [
    { sourceField: 'a', targetField: 'out.x', transformationType: 'direct', isRequired: false },
    { sourceField: 'b', targetField: 'out.x', transformationType: 'direct', isRequired: false },
    { sourceField: 'c', targetField: 'out[x]', transformationType: 'direct', isRequired: false },
    { sourceField: 'd', targetField: 'declared', transformationType: 'split', isRequired: false },
  ];
  spec.adapterRequirements[0].system = 'unknown-adapter';
  expect(importV1FindingsV1(BlueprintSpecSchema.parse(spec))).toEqual([
    'goals: duplicate id g1',
    'object shipment references unknown system unknown-system',
    'path p1 references unknown system unknown-from',
    'path p1 references unknown system unknown-to',
    'ownership: repeated entity order',
    'ownership[3]: unknown object unknown-owned',
    'ownership[3]: unknown system unknown-owner',
    'ownership[3]: unknown system unknown-consumer',
    'ownership[3]: unknown system unknown-field-owner',
    'mapping m_order_to_salesorder references unknown object unknown-source',
    'mapping m_order_to_salesorder references unknown object unknown-target',
    'mapping m_order_to_salesorder: repeated golden case name "paid order maps totals and customer"',
    'adapterRequirements: unknown system unknown-adapter',
    'mapping m_order_to_salesorder: no ownership rule for target object unknown-target',
    'mapping m_order_to_salesorder: duplicate targetField: out.x',
    'mapping m_order_to_salesorder: duplicate targetField: out[x] addresses the same slot as out.x',
    "mapping m_order_to_salesorder: d -> declared: transformationType 'split' is declared but not executable",
  ]);
});
it('bounds raw-v1 nesting before parsing the entire input', async () => {
  const raw = '{"x":' + '['.repeat(1000) + '0' + ']'.repeat(1000) + '}'; const original = JSON.parse; let parsedWhole = false;
  const spy = jest.spyOn(JSON,'parse').mockImplementation((value,reviver) => { if (value === raw) {parsedWhole = true; throw new Error('whole parse should not run');} return original(value,reviver); });
  try { expect(await importRawV1(raw,deps())).toMatchObject({ok:false,errors:expect.arrayContaining([expect.stringContaining('depth')])}); expect(parsedWhole).toBe(false); }
  finally {spy.mockRestore();}
});
it('rejects depth after an overlong string without parsing the whole raw v1 input', async () => {
  const raw = '{"a":"' + 'x'.repeat(MAX_STRING_CHARS + 1) + '","b":' + '['.repeat(MAX_JSON_DEPTH + 1) + '0' + ']'.repeat(MAX_JSON_DEPTH + 1) + '}';
  const spy = jest.spyOn(JSON, 'parse');
  try {
    const result = await importRawV1(raw, deps());
    expect(spy.mock.calls.some(([value]) => value === raw)).toBe(false);
    expect(result).toMatchObject({ ok: false, errors: [`raw v1 import refused: JSON depth exceeds ${MAX_JSON_DEPTH}`] });
  } finally { spy.mockRestore(); }
});
it('retains the native syntax error for malformed raw-v1 JSON', async () => {
  const raw = '{"a'; let message = '';
  try { JSON.parse(raw); } catch (error) { message = error instanceof Error ? error.message : String(error); }
  expect(await importRawV1(raw, deps())).toMatchObject({ ok: false, errors: [`raw v1 import refused: ${message}`] });
  const overlong = JSON.stringify({ a: 'x'.repeat(20001) });
  expect(await importRawV1(overlong, deps())).toMatchObject({ ok: false, errors: ['raw v1 import refused: raw JSON string exceeds 20000 characters'] });
  expect(await importRawV1(JSON.stringify({ ['k'.repeat(20001)]: 0 }), deps())).toMatchObject({ ok: false, errors: ['raw v1 import refused: raw JSON string exceeds 20000 characters'] });
  const invalidAfterLong = '{"a":"' + 'x'.repeat(20001) + '",'; let laterMessage = '';
  try { JSON.parse(invalidAfterLong); } catch (error) { laterMessage = error instanceof Error ? error.message : String(error); }
  expect(await importRawV1(invalidAfterLong, deps())).toMatchObject({ ok: false, errors: [`raw v1 import refused: ${laterMessage}`] });
  expect(await importRawV1('{"a":1,"a":', deps())).toMatchObject({ ok: false, errors: ['raw v1 import refused: duplicate JSON key'] });
});
