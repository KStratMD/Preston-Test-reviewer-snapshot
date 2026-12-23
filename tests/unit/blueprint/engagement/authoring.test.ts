import { createEngagement, applyEdit, type AuthoringDeps } from '../../../../src/blueprint/engagement/authoring';
import { validateReferences, liveReferencesTo } from '../../../../src/blueprint/engagement/references';
import { EngagementDocumentSchema } from '../../../../src/blueprint/engagement/document';
import { countIdentified } from '../../../../src/blueprint/engagement/records';
import { measureSavedBytes } from '../../../../src/blueprint/engagement/documentBounds';
import { MAX_DOCUMENT_BYTES } from '../../../../src/blueprint/engagement/bounds';
import { createBaseline, recordAcceptance } from '../../../../src/blueprint/engagement/baselines';
import { syntheticEngagement, hex, T0 } from './fixtures';
import { freeze } from './freeze';
import { fixture } from '../helpers';
import { digestCanonical } from '../../../../src/blueprint/engagement/canonical';
import { parseEngagementFile, serializeEngagement } from '../../../../src/blueprint/engagement/persistence';
import { execFileSync } from 'node:child_process';
import { importRawV1 } from '../../../../src/blueprint/engagement/interchange/v1Import';
import { deriveReadiness } from '../../../../src/blueprint/engagement/readiness';

const childEnv = (): NodeJS.ProcessEnv => ({ PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP, NODE_OPTIONS: process.env.NODE_OPTIONS });
const deps = (): AuthoringDeps => { let n = 100; return { newId: prefix => `${prefix}_${hex(n++)}`, now: () => T0 }; };
it.each(['disposition-first', 'repair-first'] as const)('keeps the raw import and current contract gates separate in %s order', async order => {
  const raw = fixture(); raw.mappings[0].goldenCases.push(structuredClone(raw.mappings[0].goldenCases[0]));
  const d = deps(); const imported = await importRawV1(JSON.stringify(raw), d); if (!imported.ok) throw new Error(imported.errors.join('; '));
  let doc = imported.document; const attachment = doc.attachments[0]; const mapping = doc.technical.mappings[0];
  const selected = applyEdit(doc, doc.revision.number, { op: 'update_record', type: 'mapping', id: mapping.id, patch: { selectedForDelivery: true } }, d); if (!selected.ok) throw new Error(selected.message); doc = selected.document;
  const codes = () => deriveReadiness(doc, {}).stages.technical_handoff_ready.findings.map(f => f.code);
  expect(codes()).toEqual(expect.arrayContaining(['contract_semantic_issue', 'imported_findings_undispositioned']));
  const disposition = () => { const result = applyEdit(doc, doc.revision.number, { op: 'disposition_import_findings', attachmentId: attachment.id, statement: 'Reviewed historical import findings' }, d); if (!result.ok) throw new Error(result.message); doc = result.document; };
  const repair = () => { const current = doc.technical.mappings[0]; const goldenCases = structuredClone(current.goldenCases); goldenCases[goldenCases.length - 1].name = 'Renamed synthetic example'; const result = applyEdit(doc, doc.revision.number, { op: 'update_record', type: 'mapping', id: current.id, patch: { goldenCases } }, d); if (!result.ok) throw new Error(result.message); doc = result.document; };
  if (order === 'disposition-first') { disposition(); expect(codes()).toContain('contract_semantic_issue'); expect(codes()).not.toContain('imported_findings_undispositioned'); repair(); }
  else { repair(); expect(codes()).toContain('imported_findings_undispositioned'); expect(codes()).not.toContain('contract_semantic_issue'); disposition(); }
  expect(codes()).not.toContain('contract_semantic_issue'); expect(codes()).not.toContain('imported_findings_undispositioned');
  expect(doc.attachments[0]).toEqual(attachment); expect(doc.attachments[0].document).toEqual(raw);
});
it('preserves the legacy result type for no-policy callers', () => {
  const doc = syntheticEngagement();
  const result: { ok: true; document: typeof doc } | { ok: false; code: 'stale_revision' | 'rejected'; message: string; currentRevision: number } = applyEdit(doc, 1, { op: 'set_context', patch: { purpose: 'updated' } }, deps());
  expect(result.ok).toBe(true);
});
it('refuses explicit repair of an already small synthetic document', () => {
  const doc = syntheticEngagement();
  const expectedOldValueDigest = digestCanonical({ path: 'context.purpose', value: doc.context.purpose });
  expect(applyEdit(doc, 1, { op: 'set_context', patch: { purpose: 'short' } }, deps(), { mode: 'repair', confirmRepair: true, expectedOldValueDigest })).toMatchObject({ ok: false, code: 'repair_not_needed' });
});
it('keeps normal P2C operations available and rejects an already oversized original with a typed reason', () => {
  const doc = syntheticEngagement();
  expect(applyEdit(doc, 1, { op: 'set_profile', profile: 'business_only' }, deps(), { mode: 'normal' })).toMatchObject({ ok: true });
  const row = doc.scope.requirements[0];
  doc.scope.requirements = Array.from({ length: 290 }, (_, i) => ({ ...structuredClone(row), id: 'req_' + hex(i + 1), externalAlias: 'x-' + hex(i + 65536).padStart(12, '0'), statement: 'x'.repeat(19000) }));
  expect(applyEdit(doc, 1, { op: 'set_context', patch: { purpose: 'short' } }, deps(), { mode: 'normal' })).toMatchObject({ ok: false, code: 'document_too_large' });
});
it('only shortens the confirmed field in an oversized synthetic document', () => {
  const doc = syntheticEngagement();
  doc.context.purpose = 'old purpose '.repeat(200);
  const row = doc.scope.requirements[0];
  doc.scope.requirements = Array.from({ length: 290 }, (_, i) => ({ ...structuredClone(row), id: 'req_' + hex(i + 1), externalAlias: 'x-' + hex(i + 65536).padStart(12, '0'), statement: 'x'.repeat(19000) }));
  expect(validateReferences(doc)).toEqual([]);
  const expectedOldValueDigest = digestCanonical({ path: 'context.purpose', value: doc.context.purpose });
  const result = applyEdit(doc, 1, { op: 'set_context', patch: { purpose: 'short' } }, deps(), { mode: 'repair', confirmRepair: true, expectedOldValueDigest });
  if (!result.ok) throw new Error(result.code);
  expect(result.document.context.purpose).toBe('short');
  expect(result.document.scope).toEqual(doc.scope);
  expect(doc.context.purpose).toBe('old purpose '.repeat(200));
  expect(result.document.revision.number).toBe(2);
  const { revision: _revision, ...originalContent } = doc;
  expect(result.document.revision.parentDigest).toBe(digestCanonical(originalContent));
});
it('rejects repair of an oversized document with a shared context object', () => {
  const doc = syntheticEngagement();
  doc.context.purpose = 'old purpose '.repeat(200);
  const row = doc.scope.requirements[0];
  doc.scope.requirements = Array.from({ length: 290 }, (_, i) => ({ ...structuredClone(row), id: 'req_' + hex(i + 1), externalAlias: 'x-' + hex(i + 65536).padStart(12, '0'), statement: 'x'.repeat(19000) }));
  doc.technical.v1.transformations = [doc.context];
  const before = structuredClone(doc);
  const expectedOldValueDigest = digestCanonical({ path: 'context.purpose', value: doc.context.purpose });
  const result = applyEdit(doc, 1, { op: 'set_context', patch: { purpose: 'short' } }, deps(), { mode: 'repair', confirmRepair: true, expectedOldValueDigest });
  expect(result).toMatchObject({ ok: false, code: 'repair_invalid_document' });
  expect(doc).toEqual(before);
  expect(doc.technical.v1.transformations[0]).toBe(doc.context);
});
it('requires the exact confirmed old field digest and rejects unsafe repair commands', () => {
  const doc = syntheticEngagement(); const d = deps();
  const digest = digestCanonical({ path: 'context.purpose', value: doc.context.purpose });
  const good = { mode: 'repair' as const, confirmRepair: true, expectedOldValueDigest: digest };
  const cmd = { op: 'set_context', patch: { purpose: 'short' } };
  expect(applyEdit(doc, 0, cmd, d, good)).toMatchObject({ ok: false, code: 'stale_revision' });
  expect(applyEdit(doc, 1, cmd, d, { ...good, confirmRepair: false })).toMatchObject({ ok: false, code: 'repair_confirmation_required' });
  expect(applyEdit(doc, 1, cmd, d, { ...good, expectedOldValueDigest: 'bad' })).toMatchObject({ ok: false, code: 'repair_digest_required' });
  expect(applyEdit(doc, 1, cmd, d, { ...good, expectedOldValueDigest: '0'.repeat(64) })).toMatchObject({ ok: false, code: 'repair_field_changed' });
  expect(applyEdit(doc, 1, cmd, d, { ...good, unexpected: true } as typeof good)).toMatchObject({ ok: false, code: 'rejected' });
  expect(applyEdit(doc, 1, { op: 'set_context', patch: { purpose: 'x', title: 'y' } }, d, good)).toMatchObject({ ok: false, code: 'repair_operation_not_allowed' });
  expect(applyEdit(doc, 1, { op: 'set_context', patch: { purpose: 'x'.repeat(20001), title: 'y' } }, d, good)).toMatchObject({ ok: false, code: 'repair_operation_not_allowed' });
  expect(applyEdit(doc, 1, { op: 'set_technical_fields', patch: { implementationNotes: 'x' } }, d, good)).toMatchObject({ ok: false, code: 'repair_operation_not_allowed' });
  expect(applyEdit(doc, 1, { op: 'set_context', patch: { purpose: 'x'.repeat(20001) } }, d, good)).toMatchObject({ ok: false, code: 'repair_field_too_long' });
  expect(applyEdit(doc, 1, { op: 'set_context', patch: { purpose: '\ud800' } }, d, good)).toMatchObject({ ok: false, code: 'repair_lone_surrogate' });
  expect(applyEdit(doc, 1, { op: 'set_context', patch: { purpose: '\udc00' } }, d, good)).toMatchObject({ ok: false, code: 'repair_lone_surrogate' });
  const invalidOld = structuredClone(doc); invalidOld.context.purpose = '\udc00';
  expect(applyEdit(invalidOld, 1, cmd, d, good)).toMatchObject({ ok: false, code: 'repair_lone_surrogate' });
  invalidOld.context.purpose = '\ud800';
  expect(applyEdit(invalidOld, 1, cmd, d, good)).toMatchObject({ ok: false, code: 'repair_lone_surrogate' });
  expect(applyEdit(doc, 1, { op: 'set_technical_fields', patch: { v1: doc.technical.v1 } }, d, good)).toMatchObject({ ok: false, code: 'repair_operation_not_allowed' });
  expect(applyEdit(doc, 1, { op: 'delete_record', type: 'requirement', id: doc.scope.requirements[0].id }, d, good)).toMatchObject({ ok: false, code: 'repair_operation_not_allowed' });
  expect(applyEdit(doc, 1, { op: 'retire_record', type: 'requirement', id: doc.scope.requirements[0].id, reason: 'synthetic' }, d, good)).toMatchObject({ ok: false, code: 'repair_operation_not_allowed' });
  expect(applyEdit(doc, 1, { op: 'remove_link', id: doc.links[0].id }, d, good)).toMatchObject({ ok: false, code: 'repair_operation_not_allowed' });
  expect(applyEdit(doc, 1, { op: 'add_link', kind: 'satisfied_by', from: { type: 'requirement', id: doc.scope.requirements[0].id }, to: { type: 'deliverable', id: doc.delivery.deliverables[0].id } }, d, good)).toMatchObject({ ok: false, code: 'repair_operation_not_allowed' });
  expect(applyEdit(doc, 1, { op: 'create_baseline' }, d, good)).toMatchObject({ ok: false, code: 'rejected' });
  expect(applyEdit(doc, 1, { op: 'record_acceptance' }, d, good)).toMatchObject({ ok: false, code: 'rejected' });
  expect(doc.context.purpose).toBe('Every paid order is invoiced in the ERP within 24h');
});
it('refuses traversal-budget exhaustion without mutating the original', () => {
  const doc = syntheticEngagement(); doc.technical.v1.transformations = new Array(1000001).fill(0);
  const policy = { mode: 'repair' as const, confirmRepair: true, expectedOldValueDigest: digestCanonical({ path: 'context.purpose', value: doc.context.purpose }) };
  expect(applyEdit(doc, 1, { op: 'set_context', patch: { purpose: 'short' } }, deps(), policy)).toMatchObject({ ok: false, code: 'repair_measurement_unavailable' });
  expect(doc.revision.number).toBe(1); expect(doc.technical.v1.transformations).toHaveLength(1000001);
});
it('bounds extreme array inspection in an isolated synthetic process', () => {
  const script = `
    require('ts-node/register/transpile-only');
    const {syntheticEngagement}=require('./tests/unit/blueprint/engagement/fixtures.ts');
    const {parseEngagementFile}=require('./src/blueprint/engagement/persistence.ts');
    const {applyEdit}=require('./src/blueprint/engagement/authoring.ts');
    const {digestCanonical}=require('./src/blueprint/engagement/canonical.ts');
    const doc=syntheticEngagement(); doc.technical.v1.transformations=[{rows:new Array(2200000).fill(0)}];
    const raw=JSON.stringify(doc); const original=JSON.stringify;
    JSON.stringify=function(value,replacer,space) { if(value && typeof value==='object' && space!==undefined) throw Error('full pretty stringify'); return original(value,replacer,space); };
    const start=Date.now(); const parsed=parseEngagementFile(raw);
    const policy={mode:'repair',confirmRepair:true,expectedOldValueDigest:digestCanonical({path:'context.purpose',value:doc.context.purpose})};
    const result=applyEdit(doc,1,{op:'set_context',patch:{purpose:'short'}},{newId:()=>{throw Error('id')},now:()=> '2026-09-15T12:00:00.000Z'},policy);
    process.stdout.write(original({rawBytes:Buffer.byteLength(raw),parsed:parsed.ok,code:result.ok?'unexpected_success':result.code,elapsedMs:Date.now()-start,maxRSS:process.resourceUsage().maxRSS}));`;
  const output = execFileSync(process.execPath, ['--max-old-space-size=256', '-e', script], { cwd: process.cwd(), env: childEnv(), encoding: 'utf8', timeout: 20000 });
  const result = JSON.parse(output) as { rawBytes: number; parsed: boolean; code: string; elapsedMs: number; maxRSS: number };
  expect(result.rawBytes).toBeLessThan(MAX_DOCUMENT_BYTES); expect(result.parsed).toBe(false); expect(result.code).toBe('repair_measurement_unavailable'); expect(result.elapsedMs).toBeLessThanOrEqual(20000);
  if (process.platform === 'win32' || process.platform === 'linux') expect(result.maxRSS).toBeLessThanOrEqual(512 * 1024); // Units calibrated against OS peak RSS on both hosts.
}, 25000);
it('repairs a high-node synthetic document below the inspection ceiling in an isolated process', () => {
  const script = `
    require('ts-node/register/transpile-only');
    const {syntheticEngagement}=require('./tests/unit/blueprint/engagement/fixtures.ts');
    const {parseEngagementFile}=require('./src/blueprint/engagement/persistence.ts');
    const {measureSavedBytes}=require('./src/blueprint/engagement/documentBounds.ts');
    const {applyEdit}=require('./src/blueprint/engagement/authoring.ts');
    const {digestCanonical}=require('./src/blueprint/engagement/canonical.ts');
    const doc=syntheticEngagement(); doc.context.purpose='a'.repeat(18000); doc.technical.v1.transformations=new Array(900000).fill(0);
    const raw=JSON.stringify(doc); const original=JSON.stringify;
    JSON.stringify=function(value,replacer,space) { if(value && typeof value==='object' && space!==undefined) throw Error('full pretty stringify'); return original(value,replacer,space); };
    const start=Date.now(); const parsed=parseEngagementFile(raw,{mode:'p2c'}); if(!parsed.ok) throw Error('synthetic input was not admitted');
    const before=measureSavedBytes(parsed.document,'2000-01-01T00:00:00.000Z');
    const policy={mode:'repair',confirmRepair:true,expectedOldValueDigest:digestCanonical({path:'context.purpose',value:parsed.document.context.purpose})};
    const result=applyEdit(parsed.document,1,{op:'set_context',patch:{purpose:'short'}},{newId:()=>{throw Error('id')},now:()=> '2026-09-15T12:00:00.000Z'},policy);
    process.stdout.write(original({rawBytes:Buffer.byteLength(raw),before,ok:result.ok,elapsedMs:Date.now()-start,maxRSS:process.resourceUsage().maxRSS}));`;
  const output = execFileSync(process.execPath, ['--max-old-space-size=256', '-e', script], { cwd: process.cwd(), env: childEnv(), encoding: 'utf8', timeout: 20000 });
  const result = JSON.parse(output) as { rawBytes: number; before: { status: string; bytes: number }; ok: boolean; elapsedMs: number; maxRSS: number };
  expect(result.rawBytes).toBeLessThan(MAX_DOCUMENT_BYTES); expect(result.before.status).toBe('ok'); expect(result.before.bytes).toBeGreaterThan(MAX_DOCUMENT_BYTES); expect(result.before.bytes).toBeLessThanOrEqual(2 * MAX_DOCUMENT_BYTES); expect(result.ok).toBe(true); expect(result.elapsedMs).toBeLessThanOrEqual(20000);
  if (process.platform === 'win32' || process.platform === 'linux') expect(result.maxRSS).toBeLessThanOrEqual(512 * 1024);
}, 25000);
it('distinguishes invalid original fields, structure and references before size decisions', () => {
  const original = syntheticEngagement(); const cmd = { op: 'set_context', patch: { purpose: 'short' } };
  const policy = { mode: 'repair' as const, confirmRepair: true, expectedOldValueDigest: digestCanonical({ path: 'context.purpose', value: original.context.purpose }) };
  const missing = structuredClone(original); missing.context.purpose = undefined as never;
  expect(applyEdit(missing, 1, cmd, deps(), policy)).toMatchObject({ ok: false, code: 'repair_original_field_invalid' });
  const malformed = structuredClone(original); malformed.technical.v1.transformations = new Array(1);
  expect(applyEdit(malformed, 1, cmd, deps(), policy)).toMatchObject({ ok: false, code: 'repair_invalid_document' });
  const hidden = structuredClone(original); Object.defineProperty(hidden.context, 'hidden', { value: 'synthetic', enumerable: false });
  expect(applyEdit(hidden, 1, cmd, deps(), policy)).toMatchObject({ ok: false, code: 'repair_invalid_document' });
  const proxied = structuredClone(original); proxied.technical.v1.transformations = [new Proxy({ value: 1 }, {})];
  expect(applyEdit(proxied, 1, cmd, deps(), policy)).toMatchObject({ ok: false, code: 'repair_invalid_document' });
  const getter = structuredClone(original); let reads = 0;
  Object.defineProperty(getter.context, 'purpose', { enumerable: true, get: () => { reads++; return original.context.purpose; } });
  expect(applyEdit(getter, 1, cmd, deps(), policy)).toMatchObject({ ok: false, code: 'repair_invalid_document' });
  expect(reads).toBe(0);
  const revisionGetter = structuredClone(original); let revisionReads = 0;
  Object.defineProperty(revisionGetter, 'revision', { enumerable: true, get: () => { revisionReads++; return original.revision; } });
  expect(applyEdit(revisionGetter, 1, cmd, deps(), policy)).toMatchObject({ ok: false, code: 'repair_invalid_document', currentRevision: -1 });
  expect(revisionReads).toBe(0);
  const refs = structuredClone(original); refs.links[0].to.id = 'del_ffffffff';
  expect(applyEdit(refs, 1, cmd, deps(), policy)).toMatchObject({ ok: false, code: 'repair_invalid_references' });
});
it('uses the captured revision when hostile command or policy getters alter it', () => {
  for (const kind of ['command', 'policy']) {
    const doc = syntheticEngagement(); const policy = { mode: 'repair' as const, confirmRepair: true, expectedOldValueDigest: digestCanonical({ path: 'context.purpose', value: doc.context.purpose }) };
    const command = { op: 'set_context', patch: { purpose: 'short' } };
    const poison = () => { Object.defineProperty(doc, 'revision', { configurable: true, get: () => { throw new Error('poisoned revision'); } }); };
    if (kind === 'command') Object.defineProperty(command, 'op', { enumerable: true, get: () => { poison(); return 'set_context'; } });
    else Object.defineProperty(policy, 'confirmRepair', { enumerable: true, get: () => { poison(); return false; } });
    const result = applyEdit(doc, 1, command, deps(), policy);
    expect(result).toMatchObject({ ok: false, currentRevision: 1 });
  }
  const doc = syntheticEngagement(); const policy = { mode: 'repair' as const, confirmRepair: true, expectedOldValueDigest: digestCanonical({ path: 'context.purpose', value: doc.context.purpose }) };
  const hostile = new Proxy(policy, { get: () => { throw new Error('policy trap'); }, ownKeys: () => { throw new Error('policy trap'); } });
  expect(applyEdit(doc, 1, { op: 'set_context', patch: { purpose: 'short' } }, deps(), hostile)).toMatchObject({ ok: false, code: 'rejected', currentRevision: 1 });
  const badCommand = new Proxy({ op: 'set_context', patch: { purpose: 'short' } }, { get: () => { throw new Error('command trap'); } });
  expect(applyEdit(doc, 1, badCommand, deps(), policy)).toMatchObject({ ok: false, code: 'rejected', currentRevision: 1 });
  const hiddenPolicy = { ...policy, [Symbol('hidden')]: true };
  expect(applyEdit(doc, 1, { op: 'set_context', patch: { purpose: 'short' } }, deps(), hiddenPolicy)).toMatchObject({ ok: false, code: 'rejected', currentRevision: 1 });
});
it('refuses inherited repair policy or command getters without invoking them', () => {
  const doc = syntheticEngagement(); let reads = 0;
  const inheritedPolicy = Object.create(Object.defineProperty({}, 'mode', { get: () => { reads++; return 'repair'; } })) as { mode: 'repair'; confirmRepair: boolean; expectedOldValueDigest: string };
  expect(applyEdit(doc, 1, { op: 'set_context', patch: { purpose: 'short' } }, deps(), inheritedPolicy)).toMatchObject({ ok: false });
  expect(reads).toBe(0);
  const policy = { mode: 'repair' as const, confirmRepair: true, expectedOldValueDigest: digestCanonical({ path: 'context.purpose', value: doc.context.purpose }) };
  const inheritedCommand = Object.create(Object.defineProperty({}, 'op', { get: () => { reads++; return 'set_context'; } }));
  expect(applyEdit(doc, 1, inheritedCommand, deps(), policy)).toMatchObject({ ok: false });
  expect(reads).toBe(0);
});
it('does not read an inherited patch from Object.prototype', () => {
  const doc = syntheticEngagement(); let reads = 0;
  const previous = Object.getOwnPropertyDescriptor(Object.prototype, 'patch');
  Object.defineProperty(Object.prototype, 'patch', { configurable: true, get: () => { reads++; throw new Error('inherited patch'); } });
  try {
    const policy = { mode: 'repair' as const, confirmRepair: true, expectedOldValueDigest: digestCanonical({ path: 'context.purpose', value: doc.context.purpose }) };
    expect(applyEdit(doc, 1, { op: 'set_context' }, deps(), policy)).toMatchObject({ ok: false });
    expect(reads).toBe(0);
  } finally {
    if (previous) Object.defineProperty(Object.prototype, 'patch', previous); else delete (Object.prototype as Record<string, unknown>).patch;
  }
});
it('accepts null-prototype repair envelopes and refuses other-realm policy objects', () => {
  const doc = syntheticEngagement();
  const policy = Object.assign(Object.create(null), { mode: 'repair', confirmRepair: true, expectedOldValueDigest: digestCanonical({ path: 'context.purpose', value: doc.context.purpose }) });
  const command = Object.assign(Object.create(null), { op: 'set_context', patch: Object.assign(Object.create(null), { purpose: 'short' }) });
  expect(applyEdit(doc, 1, command, deps(), policy)).toMatchObject({ ok: false, code: 'repair_not_needed' });
  const foreign = require('node:vm').runInNewContext('({ mode: "normal" })');
  expect(applyEdit(doc, 1, command, deps(), foreign)).toMatchObject({ ok: false, code: 'rejected', message: 'invalid edit policy' });
});
it('uses the captured revision after an inherited clock getter poisons the live revision', () => {
  const doc = syntheticEngagement(); const row = doc.scope.requirements[0]; doc.context.purpose = 'a'.repeat(1000);
  doc.scope.requirements = Array.from({ length: 290 }, (_, i) => ({ ...structuredClone(row), id: 'req_' + hex(i + 1), externalAlias: 'x-' + hex(i + 65536).padStart(12, '0'), statement: 'x'.repeat(19000) }));
  let reads = 0; const proto = Object.defineProperty({}, 'now', { get: () => { reads++; Object.defineProperty(doc, 'revision', { configurable: true, get: () => { throw new Error('poisoned revision'); } }); return () => T0; } });
  const injected = Object.assign(Object.create(proto), { newId: () => { throw new Error('unexpected id'); } }) as AuthoringDeps;
  const policy = { mode: 'repair' as const, confirmRepair: true, expectedOldValueDigest: digestCanonical({ path: 'context.purpose', value: doc.context.purpose }) };
  expect(applyEdit(doc, 1, { op: 'set_context', patch: { purpose: 'short' } }, injected, policy)).toMatchObject({ ok: false, currentRevision: 1 });
  expect(reads).toBe(1);
});
it('permits each of the eight specifically confirmed scalar paths', () => {
  const doc = syntheticEngagement(); const row = doc.scope.requirements[0];
  doc.scope.requirements = Array.from({ length: 290 }, (_, i) => ({ ...structuredClone(row), id: 'req_' + hex(i + 1), externalAlias: 'x-' + hex(i + 65536).padStart(12, '0'), statement: 'x'.repeat(19000) }));
  const paths = ['customerRef', 'title', 'purpose', 'responsibleStaffRole', 'deliveryProcess', 'currentProcess'] as const;
  for (const key of paths) {
    doc.context[key] = 'a'.repeat(1000);
    const result = applyEdit(doc, 1, { op: 'set_context', patch: { [key]: 'b' } }, deps(), { mode: 'repair', confirmRepair: true, expectedOldValueDigest: digestCanonical({ path: `context.${key}`, value: doc.context[key] }) });
    expect(result).toMatchObject({ ok: true, document: { context: { [key]: 'b' } } });
  }
  doc.discovery.interviewNotes = 'a'.repeat(1000); doc.technical.operatingNotes = 'a'.repeat(1000);
  expect(applyEdit(doc, 1, { op: 'set_interview_notes', text: 'b' }, deps(), { mode: 'repair', confirmRepair: true, expectedOldValueDigest: digestCanonical({ path: 'discovery.interviewNotes', value: doc.discovery.interviewNotes }) })).toMatchObject({ ok: true });
  expect(applyEdit(doc, 1, { op: 'set_technical_fields', patch: { operatingNotes: 'b' } }, deps(), { mode: 'repair', confirmRepair: true, expectedOldValueDigest: digestCanonical({ path: 'technical.operatingNotes', value: doc.technical.operatingNotes }) })).toMatchObject({ ok: true });
});
it('accepts a shrinking repair at the 20,000 UTF-16 code-unit boundary', () => {
  const doc = syntheticEngagement(); const row = doc.scope.requirements[0];
  doc.scope.requirements = Array.from({ length: 290 }, (_, i) => ({ ...structuredClone(row), id: 'req_' + hex(i + 1), externalAlias: 'x-' + hex(i + 65536).padStart(12, '0'), statement: 'x'.repeat(19000) }));
  doc.context.purpose = 'é'.repeat(20000);
  const policy = { mode: 'repair' as const, confirmRepair: true, expectedOldValueDigest: digestCanonical({ path: 'context.purpose', value: doc.context.purpose }) };
  expect(applyEdit(doc, 1, { op: 'set_context', patch: { purpose: 'a'.repeat(20000) } }, deps(), policy)).toMatchObject({ ok: true });
});
it('rejects unchanged or larger content and preserves an oversized input', () => {
  const doc = syntheticEngagement(); const row = doc.scope.requirements[0];
  doc.scope.requirements = Array.from({ length: 290 }, (_, i) => ({ ...structuredClone(row), id: 'req_' + hex(i + 1), externalAlias: 'x-' + hex(i + 65536).padStart(12, '0'), statement: 'x'.repeat(19000) }));
  const original = doc.context.purpose; const policy = { mode: 'repair' as const, confirmRepair: true, expectedOldValueDigest: digestCanonical({ path: 'context.purpose', value: original }) };
  expect(applyEdit(doc, 1, { op: 'set_context', patch: { purpose: original } }, deps(), policy)).toMatchObject({ ok: false, code: 'repair_no_content_change' });
  expect(applyEdit(doc, 1, { op: 'set_context', patch: { purpose: original + 'x' } }, deps(), policy)).toMatchObject({ ok: false, code: 'repair_content_not_smaller' });
  expect(applyEdit(doc, 1, { op: 'set_context', patch: { purpose: original.slice(0, -1) } }, deps(), policy)).toMatchObject({ ok: false, code: 'repair_whole_grew' });
  doc.revision.updatedAt = 'x'.repeat(20000);
  expect(applyEdit(doc, 1, { op: 'set_context', patch: { purpose: original } }, deps(), policy)).toMatchObject({ ok: false, code: 'repair_no_content_change' });
  expect(doc.context.purpose).toBe(original); expect(doc.revision.number).toBe(1);
});
it('detects unexpected changes to a frozen baseline during repair', () => {
  const d = deps(); const doc = freeze(syntheticEngagement(), d).document; const row = doc.scope.requirements[0];
  doc.context.purpose = 'a'.repeat(1000);
  doc.scope.requirements = Array.from({ length: 290 }, (_, i) => ({ ...structuredClone(row), id: 'req_' + hex(i + 1), externalAlias: 'x-' + hex(i + 65536).padStart(12, '0'), statement: 'x'.repeat(19000) }));
  const policy = { mode: 'repair' as const, confirmRepair: true, expectedOldValueDigest: digestCanonical({ path: 'context.purpose', value: doc.context.purpose }) };
  const original = globalThis.structuredClone; let documents = 0;
  const spy = jest.spyOn(globalThis, 'structuredClone').mockImplementation(<T>(value: T): T => {
    const copy = original(value); const broken = copy as unknown as typeof doc;
    if (value && typeof value === 'object' && (value as { format?: string }).format === 'squire-engagement' && ++documents === 2) (broken.history.baselines[0].coveredContent.context as { title: string }).title = 'unexpected change';
    return copy;
  });
  try { expect(applyEdit(doc, doc.revision.number, { op: 'set_context', patch: { purpose: 'short' } }, d, policy)).toMatchObject({ ok: false, code: 'repair_frozen_changed' }); }
  finally { spy.mockRestore(); }
});
it('detects unexpected non-target changes during repair', () => {
  const doc = syntheticEngagement(); const row = doc.scope.requirements[0]; doc.context.purpose = 'a'.repeat(1000);
  doc.scope.requirements = Array.from({ length: 290 }, (_, i) => ({ ...structuredClone(row), id: 'req_' + hex(i + 1), externalAlias: 'x-' + hex(i + 65536).padStart(12, '0'), statement: 'x'.repeat(19000) }));
  const policy = { mode: 'repair' as const, confirmRepair: true, expectedOldValueDigest: digestCanonical({ path: 'context.purpose', value: doc.context.purpose }) };
  const original = globalThis.structuredClone; let documents = 0;
  const spy = jest.spyOn(globalThis, 'structuredClone').mockImplementation(<T>(value: T): T => { const copy = original(value); if (value && typeof value === 'object' && (value as { format?: string }).format === 'squire-engagement' && ++documents === 2) (copy as unknown as typeof doc).context.title = 'unexpected change'; return copy; });
  try { expect(applyEdit(doc, 1, { op: 'set_context', patch: { purpose: 'short' } }, deps(), policy)).toMatchObject({ ok: false, code: 'repair_non_target_changed' }); }
  finally { spy.mockRestore(); }
});
it('rejects when the caller mutates the live document during repair', () => {
  const doc = syntheticEngagement(); const row = doc.scope.requirements[0]; doc.context.purpose = 'a'.repeat(1000);
  doc.scope.requirements = Array.from({ length: 290 }, (_, i) => ({ ...structuredClone(row), id: 'req_' + hex(i + 1), externalAlias: 'x-' + hex(i + 65536).padStart(12, '0'), statement: 'x'.repeat(19000) }));
  const policy = { mode: 'repair' as const, confirmRepair: true, expectedOldValueDigest: digestCanonical({ path: 'context.purpose', value: doc.context.purpose }) };
  const racing: AuthoringDeps = { newId: () => { throw new Error('unexpected id'); }, now: () => { doc.context.title = 'concurrent synthetic update'; return T0; } };
  expect(applyEdit(doc, 1, { op: 'set_context', patch: { purpose: 'short' } }, racing, policy)).toMatchObject({ ok: false, code: 'repair_non_target_changed' });
  expect(doc.context.title).toBe('concurrent synthetic update'); expect(doc.context.purpose).toBe('a'.repeat(1000));
});
it('rejects a candidate whose references unexpectedly change during repair', () => {
  const doc = syntheticEngagement(); const policy = { mode: 'repair' as const, confirmRepair: true, expectedOldValueDigest: digestCanonical({ path: 'context.purpose', value: doc.context.purpose }) };
  const original = globalThis.structuredClone; let documents = 0;
  const spy = jest.spyOn(globalThis, 'structuredClone').mockImplementation(<T>(value: T): T => { const copy = original(value); if (value && typeof value === 'object' && (value as { format?: string }).format === 'squire-engagement' && ++documents === 2) (copy as unknown as typeof doc).links[0].to.id = 'del_ffffffff'; return copy; });
  try { expect(applyEdit(doc, 1, { op: 'set_context', patch: { purpose: 'short' } }, deps(), policy)).toMatchObject({ ok: false, code: 'repair_invalid_references' }); }
  finally { spy.mockRestore(); }
});
it('refuses a structurally valid original whose pretty representation exceeds 10 MiB', () => {
  const doc = syntheticEngagement(); const row = doc.scope.requirements[0]; doc.context.purpose = 'a'.repeat(1000);
  doc.scope.requirements = Array.from({ length: 560 }, (_, i) => ({ ...structuredClone(row), id: 'req_' + hex(i + 1), externalAlias: 'x-' + hex(i + 65536).padStart(12, '0'), statement: 'x'.repeat(19000) }));
  const policy = { mode: 'repair' as const, confirmRepair: true, expectedOldValueDigest: digestCanonical({ path: 'context.purpose', value: doc.context.purpose }) };
  expect(applyEdit(doc, 1, { op: 'set_context', patch: { purpose: 'short' } }, deps(), policy)).toMatchObject({ ok: false, code: 'repair_original_too_large' });
  expect(doc.context.purpose).toBe('a'.repeat(1000));
});
it('refuses candidate revision growth past 10 MiB even when content shrinks', () => {
  const doc = syntheticEngagement(); const row = doc.scope.requirements[0]; doc.context.purpose = 'aaa'; doc.revision.number = 9;
  doc.scope.requirements = Array.from({ length: 500 }, (_, i) => ({ ...structuredClone(row), id: 'req_' + hex(i + 1), externalAlias: 'x-' + hex(i + 65536).padStart(12, '0'), statement: 'x'.repeat(19000) }));
  const stamp = '2000-01-01T00:00:00.000Z'; const targetBytes = 2 * MAX_DOCUMENT_BYTES - 30;
  let measured = measureSavedBytes(doc, stamp);
  while (measured.status === 'ok' && targetBytes - measured.bytes > 20064) { doc.technical.v1.transformations.push('x'.repeat(19000)); measured = measureSavedBytes(doc, stamp); }
  expect(measured.status).toBe('ok');
  doc.technical.v1.transformations.push(''); const withEmpty = measureSavedBytes(doc, stamp);
  if (withEmpty.status !== 'ok') throw new Error('unexpected synthetic setup cutoff');
  const padding = targetBytes - withEmpty.bytes; expect(padding).toBeGreaterThanOrEqual(0); expect(padding).toBeLessThanOrEqual(20000);
  doc.technical.v1.transformations[doc.technical.v1.transformations.length - 1] = 'x'.repeat(padding);
  expect(measureSavedBytes(doc, stamp)).toMatchObject({ status: 'ok', bytes: targetBytes });
  const policy = { mode: 'repair' as const, confirmRepair: true, expectedOldValueDigest: digestCanonical({ path: 'context.purpose', value: 'aaa' }) };
  expect(applyEdit(doc, 9, { op: 'set_context', patch: { purpose: 'aa' } }, deps(), policy)).toMatchObject({ ok: false, code: 'repair_representation_too_large' });
  expect(doc.context.purpose).toBe('aaa');
});
it('keeps baseline and acceptance on the original strict 5 MiB path', () => {
  const d = deps(); const frozen = freeze(syntheticEngagement(), d); const doc = frozen.document; const row = doc.scope.requirements[0];
  doc.scope.requirements = Array.from({ length: 290 }, (_, i) => ({ ...structuredClone(row), id: 'req_' + hex(i + 1), externalAlias: 'x-' + hex(i + 65536).padStart(12, '0'), statement: 'x'.repeat(19000) }));
  expect(createBaseline(doc, d)).toMatchObject({ ok: false, code: 'rejected', message: expect.stringContaining('limit is 5 MiB') });
  expect(recordAcceptance(doc, { baselineId: frozen.baseline.id, audience: 'external_review', audienceDigest: 'a'.repeat(64), actorRole: 'reviewer', actorRef: 'synthetic', sourceRef: 'synthetic', disposition: 'accepted', conditions: [] }, d)).toMatchObject({ ok: false, code: 'rejected', message: expect.stringContaining('limit is 5 MiB') });
  expect(doc.history.baselines).toHaveLength(1); expect(doc.history.acceptances).toHaveLength(0);
});
it('repairs an admitted compact synthetic file to a real save and reopen', () => {
  const doc = syntheticEngagement(); const row = doc.scope.requirements[0]; doc.context.purpose = 'a'.repeat(10000);
  doc.scope.requirements = Array.from({ length: 250 }, (_, i) => ({ ...structuredClone(row), id: 'req_' + hex(i + 1), externalAlias: 'x-' + hex(i + 65536).padStart(12, '0'), statement: 'x'.repeat(19000) }));
  const stamp = '2000-01-01T00:00:00.000Z'; const target = MAX_DOCUMENT_BYTES + 1000;
  let size = measureSavedBytes(doc, stamp);
  while (size.status === 'ok' && target - size.bytes > 20064) { doc.technical.v1.transformations.push('x'.repeat(19000)); size = measureSavedBytes(doc, stamp); }
  doc.technical.v1.transformations.push(''); const empty = measureSavedBytes(doc, stamp);
  if (empty.status !== 'ok') throw new Error('synthetic setup cutoff');
  const padding = target - empty.bytes; expect(padding).toBeGreaterThanOrEqual(0); expect(padding).toBeLessThanOrEqual(20000);
  doc.technical.v1.transformations[doc.technical.v1.transformations.length - 1] = 'x'.repeat(padding);
  const raw = JSON.stringify(doc); expect(Buffer.byteLength(raw, 'utf8')).toBeLessThanOrEqual(MAX_DOCUMENT_BYTES);
  expect(parseEngagementFile(raw)).toMatchObject({ ok: false, errors: [`saved document would be ${target} bytes; the limit is 5 MiB — save an archive and start a linked successor`] });
  const invalid = structuredClone(doc); invalid.links[0].to.id = 'del_ffffffff';
  const invalidRaw = JSON.stringify(invalid);
  expect(parseEngagementFile(invalidRaw)).toMatchObject({ ok: false, errors: [`saved document would be ${target} bytes; the limit is 5 MiB — save an archive and start a linked successor`] });
  expect(parseEngagementFile(invalidRaw, { mode: 'p2c' })).toMatchObject({ ok: false, errors: expect.arrayContaining([expect.stringContaining('del_ffffffff')]) });
  const opened = parseEngagementFile(raw, { mode: 'p2c' }); if (!opened.ok) throw new Error(opened.errors.join('; '));
  const old = opened.document.context.purpose;
  const repaired = applyEdit(opened.document, 1, { op: 'set_context', patch: { purpose: 'short' } }, deps(), { mode: 'repair', confirmRepair: true, expectedOldValueDigest: digestCanonical({ path: 'context.purpose', value: old }) });
  if (!repaired.ok) throw new Error(repaired.code);
  const saved = serializeEngagement(repaired.document, T0); expect(Buffer.byteLength(saved, 'utf8')).toBeLessThanOrEqual(MAX_DOCUMENT_BYTES);
  expect(parseEngagementFile(saved)).toMatchObject({ ok: true, document: { context: { purpose: 'short' } } });
  const boundary = structuredClone(doc); boundary.context.purpose = 'a'.repeat(9000);
  expect(measureSavedBytes(boundary, stamp)).toMatchObject({ status: 'ok', bytes: MAX_DOCUMENT_BYTES });
  const boundaryPolicy = { mode: 'repair' as const, confirmRepair: true, expectedOldValueDigest: digestCanonical({ path: 'context.purpose', value: boundary.context.purpose }) };
  expect(applyEdit(boundary, 1, { op: 'set_context', patch: { purpose: 'short' } }, deps(), boundaryPolicy)).toMatchObject({ ok: false, code: 'repair_not_needed' });
  expect(applyEdit(boundary, 1, { op: 'set_context', patch: { purpose: 'short' } }, deps(), { mode: 'normal' })).toMatchObject({ ok: true });
  expect(applyEdit(boundary, 1, { op: 'set_interview_notes', text: 'x'.repeat(1000) }, deps(), { mode: 'normal' })).toMatchObject({ ok: false, code: 'document_too_large' });
});
it('records the immediate parent content digest across two edits and save/reopen', () => {
  const d = deps(); const original = syntheticEngagement();
  const parentContentDigest = (document: typeof original): string => {
    const { revision: _revision, ...content } = document;
    return digestCanonical(content);
  };
  const originalDigest = parentContentDigest(original);
  const first = applyEdit(original, 1, { op: 'set_context', patch: { purpose: 'Map the order flow' } }, d);
  if (first.ok === false) throw new Error(first.message);
  expect(first.document.revision).toMatchObject({ number: 2, parentDigest: originalDigest });
  const saved = parseEngagementFile(serializeEngagement(first.document, T0));
  if (saved.ok === false) throw new Error(saved.errors.join('; '));
  expect(parentContentDigest(saved.document)).toBe(parentContentDigest(first.document));
  const second = applyEdit(saved.document, 2, { op: 'set_context', patch: { title: 'Order flow design' } }, d);
  if (second.ok === false) throw new Error(second.message);
  expect(second.document.revision).toMatchObject({ number: 3, parentDigest: parentContentDigest(saved.document) });
  expect(second.document.revision.parentDigest).not.toBe(originalDigest);
  const baselined = freeze(second.document, d).document;
  expect(baselined.revision.parentDigest).toBe(parentContentDigest(second.document));
  expect(parentContentDigest(baselined)).not.toBe(parentContentDigest(second.document)); // baseline history belongs to the next parent content
  const afterHistory = applyEdit(baselined, baselined.revision.number, { op: 'set_interview_notes', text: 'Reviewed' }, d);
  if (afterHistory.ok === false) throw new Error(afterHistory.message);
  expect(afterHistory.document.revision.parentDigest).toBe(parentContentDigest(baselined));
});
it('enforces the 2,000 row limit for v1 goals and a later id-bearing array', () => {
  const base = syntheticEngagement(); const goal = fixture().goals[0];
  const room = 2000 - countIdentified(base);
  base.technical.v1.goals = Array.from({ length: room }, (_, i) => ({ ...goal, id: `goal_${hex(10000 + i)}` }));
  const atLimit = applyEdit(base, 1, { op: 'set_technical_fields', patch: { v1: base.technical.v1 } }, deps());
  expect(atLimit.ok).toBe(true);
  base.technical.v1.blockers.push({ id: 'block_' + hex(1), statement: 'blocked', owner: 'owner' });
  expect(applyEdit(base, 1, { op: 'set_technical_fields', patch: { v1: base.technical.v1 } }, deps()))
    .toMatchObject({ ok: false, code: 'rejected', message: expect.stringContaining('2000') });
});
it('rejects a branching cyclic technical edit with a bounded depth message', () => {
  let reads = 0; const node: Record<string, unknown> = {};
  for (const key of ['left', 'right']) Object.defineProperty(node, key, { enumerable: true, get: () => { if (++reads > 68) throw new Error('unbounded traversal'); return node; } });
  const doc = syntheticEngagement(); const v1 = { ...doc.technical.v1, transformations: [node] };
  expect(applyEdit(doc, 1, { op: 'set_technical_fields', patch: { v1 } }, deps()))
    .toMatchObject({ ok: false, code: 'rejected', message: expect.stringContaining('JSON depth exceeds 32') });
  expect(reads).toBeLessThanOrEqual(68);
});

it('rejects a nested sparse legacy transformation during an ordinary technical edit', () => {
  const doc = syntheticEngagement();
  const sparse = new Array(3); sparse[0] = 1; sparse[2] = 3;
  const v1 = { ...doc.technical.v1, transformations: [sparse] };
  expect(applyEdit(doc, 1, { op: 'set_technical_fields', patch: { v1 } }, deps())).toMatchObject({ ok: false, code: 'rejected', message: expect.stringContaining('undefined array item') });
  expect(doc.technical.v1.transformations).toEqual([]);
});
it('keeps the legacy invalid-edit reason in normal mode for a sparse candidate', () => {
  const doc = syntheticEngagement(); const sparse = new Array(3); sparse[0] = 1; sparse[2] = 3;
  const command = { op: 'set_technical_fields', patch: { v1: { ...doc.technical.v1, transformations: [sparse] } } };
  const legacy = applyEdit(doc, 1, command, deps());
  expect(legacy).toMatchObject({ ok: false, code: 'rejected', message: expect.stringContaining('undefined array item') });
  expect(applyEdit(doc, 1, command, deps(), { mode: 'normal' })).toEqual(legacy);
  const cycle: Record<string, unknown> = {}; cycle.self = cycle;
  const cyclic = { op: 'set_technical_fields', patch: { v1: { ...doc.technical.v1, transformations: [cycle] } } };
  expect(applyEdit(doc, 1, cyclic, deps(), { mode: 'normal' })).toEqual(applyEdit(doc, 1, cyclic, deps()));
});
it('preserves normal-mode support for a long inert JSON object key', () => {
  const doc = syntheticEngagement(); const key = 'k'.repeat(20001);
  const command = { op: 'set_technical_fields', patch: { v1: { ...doc.technical.v1, transformations: [{ [key]: 0 }] } } };
  const legacy = applyEdit(doc, 1, command, deps());
  expect(legacy).toMatchObject({ ok: true });
  const normal = applyEdit(doc, 1, command, deps(), { mode: 'normal' });
  expect(normal.ok).toBe(true);
  if (normal.ok && legacy.ok) expect(normal.document).toEqual(legacy.document);
  for (const result of [legacy, normal]) if (result.ok) {
    const raw = serializeEngagement(result.document, T0);
    for (const parsed of [parseEngagementFile(raw), parseEngagementFile(raw, { mode: 'p2c' })]) {
      if (!parsed.ok) throw new Error('reopen failed');
      expect(parsed.document.technical.v1.transformations).toEqual([{ [key]: 0 }]);
    }
  }
});
it('round-trips a long escaped key while rejecting duplicate raw spellings', () => {
  const doc = syntheticEngagement(); const key = 'k'.repeat(20001) + '\n"\\\ud800X\udc00\ud83d\ude00';
  const command = { op: 'set_technical_fields', patch: { v1: { ...doc.technical.v1, transformations: [{ [key]: 0 }] } } };
  for (const result of [applyEdit(doc, 1, command, deps()), applyEdit(doc, 1, command, deps(), { mode: 'normal' })]) if (result.ok) {
    const raw = serializeEngagement(result.document, T0); const encoded = JSON.stringify(key);
    for (const parsed of [parseEngagementFile(raw), parseEngagementFile(raw, { mode: 'p2c' })]) {
      if (!parsed.ok) throw new Error('reopen failed');
      expect(parsed.document.technical.v1.transformations).toEqual([{ [key]: 0 }]);
    }
    const duplicate = raw.replace(`${encoded}: 0`, `${encoded}: 0, ${encoded}: 1`);
    expect(duplicate).not.toBe(raw);
    expect(parseEngagementFile(duplicate)).toMatchObject({ ok: false, errors: ['duplicate JSON key'] });
    expect(parseEngagementFile(duplicate, { mode: 'p2c' })).toMatchObject({ ok: false, errors: ['duplicate JSON key'] });
  } else throw new Error(result.code);
});
it('bounds near-limit long-key authoring and reopen in an isolated child', () => {
  const source = `
    require('ts-node/register/transpile-only'); const {syntheticEngagement,T0}=require('./tests/unit/blueprint/engagement/fixtures.ts');
    const {applyEdit}=require('./src/blueprint/engagement/authoring.ts'), {serializeEngagement,parseEngagementFile}=require('./src/blueprint/engagement/persistence.ts');
    const doc=syntheticEngagement(), key='k'.repeat(5*1024*1024-15000), command={op:'set_technical_fields',patch:{v1:{...doc.technical.v1,transformations:[{[key]:0}]}}}, deps={newId:()=>{throw Error('id')},now:()=>T0};
    const start=Date.now(), edit=applyEdit(doc,1,command,deps,{mode:'normal'}); if(!edit.ok)throw Error(edit.code);
    const raw=serializeEngagement(edit.document,T0), a=parseEngagementFile(raw), b=parseEngagementFile(raw,{mode:'p2c'});
    process.stdout.write(JSON.stringify({bytes:Buffer.byteLength(raw),defaultOk:a.ok,p2cOk:b.ok,elapsedMs:Date.now()-start,maxRSS:process.resourceUsage().maxRSS}));`;
  const result = JSON.parse(execFileSync(process.execPath, ['--max-old-space-size=256', '-e', source], { cwd: process.cwd(), env: childEnv(), encoding: 'utf8', timeout: 20000 })) as { bytes: number; defaultOk: boolean; p2cOk: boolean; elapsedMs: number; maxRSS: number };
  expect(result.bytes).toBeLessThanOrEqual(MAX_DOCUMENT_BYTES); expect(result.bytes).toBeGreaterThan(MAX_DOCUMENT_BYTES - 20000); expect(result.defaultOk).toBe(true); expect(result.p2cOk).toBe(true); expect(result.elapsedMs).toBeLessThanOrEqual(20000);
  if (process.platform === 'win32' || process.platform === 'linux') expect(result.maxRSS).toBeLessThanOrEqual(512 * 1024);
}, 25000);
it('can explicitly repair oversized state containing a long inert key', () => {
  const doc = syntheticEngagement(); const row = doc.scope.requirements[0]; const key = 'k'.repeat(20001) + '\n"\\\ud800X\udc00'; doc.context.purpose = 'a'.repeat(1000);
  doc.scope.requirements = Array.from({ length: 290 }, (_, i) => ({ ...structuredClone(row), id: 'req_' + hex(i + 1), externalAlias: 'x-' + hex(i + 65536).padStart(12, '0'), statement: 'x'.repeat(19000) }));
  doc.technical.v1.transformations = [{ [key]: 0 }];
  const policy = { mode: 'repair' as const, confirmRepair: true, expectedOldValueDigest: digestCanonical({ path: 'context.purpose', value: doc.context.purpose }) };
  const result = applyEdit(doc, 1, { op: 'set_context', patch: { purpose: 'short' } }, deps(), policy);
  expect(result.ok).toBe(true);
  if (result.ok) expect(result.document.technical.v1.transformations).toEqual([{ [key]: 0 }]);
});
it('validates a normal-mode command before measuring an invalid original', () => {
  const doc = syntheticEngagement(); doc.technical.v1.transformations = new Array(1);
  const invalid = { op: 'not_an_operation' };
  expect(applyEdit(doc, 1, invalid, deps(), { mode: 'normal' })).toEqual(applyEdit(doc, 1, invalid, deps()));
});

it('creates a new engagement with no systems and no invented answers', () => {
  const doc = createEngagement(deps(), { title: 'New', customerRef: 'cust-x', profile: 'business_only', responsibleStaffRole: 'lead' });
  expect(EngagementDocumentSchema.safeParse(doc).success).toBe(true);
  expect(doc.engagementId).toBe('eng_' + hex(100));
  expect(doc.technical.systems).toEqual([]); expect(doc.discovery.questions).toEqual([]); expect(doc.delivery.commercialInputs).toEqual({ disposition: 'unknown' });
  expect(doc.revision).toEqual({ number: 1, parentDigest: null, updatedAt: T0 });
});
it('validates typed references and uniqueness within a type', () => {
  const doc = syntheticEngagement();
  expect(validateReferences(doc)).toEqual([]);
  doc.technical.objects[0].systemId = 'sys_' + hex(9);
  doc.scope.requirements.push({ ...doc.scope.requirements[0] });
  doc.links.push({ id: 'link_' + hex(9), kind: 'delivers', from: { type: 'nope', id: 'x_00000001' } as never, to: { type: 'deliverable', id: 'del_' + hex(1) } });
  expect(validateReferences(doc)).toEqual([
    'requirement: duplicate id req_00000001',
    'external alias x-0000000000a1 is used by requirement req_00000001 and requirement req_00000001', // the pushed copy reuses the alias too
    'object obj_00000001.systemId references missing system sys_00000009', // record-level issues come first, then references (the order the validator produces)
    'link link_00000009.from: unknown record type nope',
  ]);
  const aliasClash = syntheticEngagement(); aliasClash.delivery.deliverables[0].externalAlias = 'x-0000000000a1';
  expect(validateReferences(aliasClash)).toEqual(['external alias x-0000000000a1 is used by requirement req_00000001 and deliverable del_00000001']);
  const noAlias = syntheticEngagement(); delete noAlias.scope.outcomes[0].externalAlias; // shareable without a persisted alias: authoring never produces this, a hand-edited file can; a baseline over it could not be projected for any audience
  expect(validateReferences(noAlias)).toEqual(['outcome out_00000001 is shareable but has no external alias']);
});
it('rejects stale revisions and applies edits with new revision numbers and stable IDs', () => {
  const d = deps(); const doc = syntheticEngagement();
  const beforeStale = JSON.stringify(doc);
  const stale = applyEdit(doc, 0, { op: 'set_context', patch: { purpose: 'changed' } }, d);
  expect(stale).toMatchObject({ ok: false, code: 'stale_revision', currentRevision: 1 });
  expect(JSON.stringify(doc)).toBe(beforeStale);
  const added = applyEdit(doc, 1, { op: 'add_record', type: 'deliverable', record: { title: 'Runbook', responsibleRole: 'ops', shareable: false } }, d);
  if (added.ok === false) throw new Error(added.message);
  expect(added.document.revision.number).toBe(2);
  expect(applyEdit(added.document, 1, { op: 'add_record', type: 'deliverable', record: { title: 'Runbook', responsibleRole: 'ops', shareable: false } }, d)).toMatchObject({ ok: false, code: 'stale_revision', currentRevision: 2 });
  expect(added.document.delivery.deliverables[1]).toEqual({ id: 'del_' + hex(100), status: 'active', title: 'Runbook', responsibleRole: 'ops', shareable: false });
  expect(doc.delivery.deliverables).toHaveLength(1); // input untouched
  const updated = applyEdit(added.document, 2, { op: 'update_record', type: 'deliverable', id: 'del_' + hex(100), patch: { title: 'Ops runbook' } }, d);
  if (updated.ok === false) throw new Error(updated.message);
  expect(updated.document.delivery.deliverables[1].id).toBe('del_' + hex(100));
  const badPatch = applyEdit(updated.document, 3, { op: 'update_record', type: 'deliverable', id: 'del_' + hex(100), patch: { id: 'del_ffffffff' } as never }, d);
  expect(badPatch).toMatchObject({ ok: false, code: 'rejected' });
});
it('refuses deletion while a live reference exists and requires a reason to retire', () => {
  const d = deps(); const doc = syntheticEngagement();
  expect(liveReferencesTo(doc, { type: 'deliverable', id: 'del_' + hex(1) }).map(r => `${r.type}:${r.id}`).sort()).toEqual(['acceptance_criterion:ac_00000001', 'inclusion:inc_00000001', 'requirement:req_00000001']);
  expect(applyEdit(doc, 1, { op: 'delete_record', type: 'deliverable', id: 'del_' + hex(1) }, d)).toMatchObject({ ok: false, code: 'rejected', message: expect.stringContaining('live reference') });
  expect(applyEdit(doc, 1, { op: 'retire_record', type: 'requirement', id: 'req_' + hex(1), reason: '' }, d)).toMatchObject({ ok: false, code: 'rejected' });
  const retired = applyEdit(doc, 1, { op: 'retire_record', type: 'requirement', id: 'req_' + hex(1), reason: 'Superseded by narrower requirement' }, d);
  if (retired.ok === false) throw new Error(retired.message);
  expect(retired.document.scope.requirements[0]).toMatchObject({ status: 'retired', retiredReason: 'Superseded by narrower requirement' });
  expect(retired.document.delivery.changeRequests).toContainEqual(expect.objectContaining({ state: 'open', statement: expect.stringContaining('req_00000001') }));
  const unreferenced = applyEdit(doc, 1, { op: 'delete_record', type: 'evidence', id: 'ev_' + hex(1) }, d);
  expect(unreferenced.ok).toBe(true);
});
it('promotes an answer to a proposed requirement with its source link and resolves a contradiction by decision', () => {
  const d = deps(); const doc = syntheticEngagement();
  const promoted = applyEdit(doc, 1, { op: 'promote_response', responseId: 'resp_' + hex(1), kind: 'requirement', statement: 'ERP is the customer master' }, d);
  if (promoted.ok === false) throw new Error(promoted.message);
  const req = promoted.document.scope.requirements[1];
  expect(req).toMatchObject({ statement: 'ERP is the customer master', kind: 'business', sourceResponseIds: ['resp_' + hex(1)], shareable: false });
  expect(promoted.document.links).toContainEqual(expect.objectContaining({ kind: 'derived_from', from: { type: 'requirement', id: req.id }, to: { type: 'response', id: 'resp_' + hex(1) } }));
  expect(promoted.document.discovery.responses[0].text).toBe('The ERP owns the customer record'); // original answer untouched
  const resolved = applyEdit(promoted.document, 2, { op: 'resolve_contradiction', contradictionId: 'contra_' + hex(1), decision: { statement: 'ERP owns the customer record', rationale: 'Finance is accountable for billing identity', responsibleRole: 'engagement_lead', selectedValue: 'erp' }, affectedLinks: [{ kind: 'decided_by', from: { type: 'requirement', id: req.id } }] }, d);
  if (resolved.ok === false) throw new Error(resolved.message);
  expect(resolved.document.discovery.contradictions[0]).toMatchObject({ state: 'resolved', decisionId: expect.stringMatching(/^dec_/) });
  expect(resolved.document.discovery.responses.map(r => r.text)).toEqual(['The ERP owns the customer record', 'The storefront owns the customer record']);
  expect(applyEdit(resolved.document, 3, { op: 'resolve_contradiction', contradictionId: 'contra_' + hex(1), decision: { statement: 'x', rationale: '', responsibleRole: 'lead' }, affectedLinks: [] }, d)).toMatchObject({ ok: false, code: 'rejected' });
});
it('assigns a random external alias once and rejects alias edits, profile erasure and record-count overflow', () => {
  const d = deps(); const doc = syntheticEngagement();
  const shared = applyEdit(doc, 1, { op: 'mark_shareable', type: 'outcome', id: 'out_' + hex(1), shareable: true }, d);
  if (shared.ok === false) throw new Error(shared.message);
  const alias = shared.document.scope.outcomes[0].externalAlias;
  expect(alias).toMatch(/^x-[a-f0-9]{12}$/);
  const again = applyEdit(shared.document, 2, { op: 'mark_shareable', type: 'outcome', id: 'out_' + hex(1), shareable: false }, d);
  if (again.ok === false) throw new Error(again.message);
  expect(again.document.scope.outcomes[0].externalAlias).toBe(alias); // alias persists across classification changes
  expect(applyEdit(doc, 1, { op: 'update_record', type: 'outcome', id: 'out_' + hex(1), patch: { externalAlias: 'x-badbadbadbad' } as never }, d)).toMatchObject({ ok: false });
  const profile = applyEdit(doc, 1, { op: 'set_profile', profile: 'business_only' }, d);
  if (profile.ok === false) throw new Error(profile.message);
  expect(profile.document.scope.unknowns).toHaveLength(1); // unresolved obligations survive a profile change
  const full = syntheticEngagement();
  full.scope.constraints = Array.from({ length: 2000 - countIdentified(full) }, (_, i) => ({ id: `con_${hex(1000 + i)}`, status: 'active' as const, statement: 'c' }));
  expect(applyEdit(full, 1, { op: 'add_record', type: 'constraint', record: { statement: 'one too many' } }, d)).toMatchObject({ ok: false, code: 'rejected', message: expect.stringContaining('2000') });
});
it('records and removes each optional capability intention independently as proposed only (Codex R5)', () => {
  const d = deps(); let doc = syntheticEngagement(); doc.capabilities = [];
  for (const capability of ['customer_collaboration', 'ai_design_assistance', 'suitecentral_connected_pilot', 'schema_tools'] as const) {
    const r = applyEdit(doc, doc.revision.number, { op: 'set_capability_intention', capability, rationale: `${capability} later` }, d);
    if (r.ok === false) throw new Error(r.message); doc = r.document;
    expect(doc.capabilities.at(-1)).toEqual({ id: expect.stringMatching(/^cap_/), capability, rationale: `${capability} later`, status: 'proposed' });
  }
  expect(doc.capabilities).toHaveLength(4); expect(JSON.stringify(doc.capabilities)).not.toMatch(/runtime|secret|active|ready/);
  const removed = applyEdit(doc, doc.revision.number, { op: 'remove_capability_intention', id: doc.capabilities[0].id }, d);
  if (removed.ok === false) throw new Error(removed.message); expect(removed.document.capabilities.map(c => c.capability)).toEqual(['ai_design_assistance', 'suitecentral_connected_pilot', 'schema_tools']); // the others do not depend on it
  expect(applyEdit(doc, doc.revision.number, { op: 'set_capability_intention', capability: 'schema_tools', rationale: 'x', status: 'active' } as never, d)).toMatchObject({ ok: false, message: expect.stringContaining('invalid edit') });
});
it('rejects unknown operations, extra properties, out-of-scope patch keys and collection injection before applying anything (Codex R16)', () => {
  const d = deps(); const doc = syntheticEngagement(); const before = JSON.stringify(doc);
  expect(applyEdit(doc, 1, { op: 'teleport', to: 'prod' }, d)).toMatchObject({ ok: false, code: 'rejected', message: expect.stringContaining('invalid edit') });
  expect(applyEdit(doc, 1, { op: 'set_context', patch: { purpose: 'p' }, extra: true }, d)).toMatchObject({ ok: false, message: expect.stringContaining('invalid edit') });
  expect(applyEdit(doc, 1, { op: 'set_context', patch: { profile: 'business_only' } }, d)).toMatchObject({ ok: false }); // profile has its own operation
  expect(applyEdit(doc, 1, { op: 'set_technical_fields', patch: { systems: [{ id: 'sys_deadbeef00', status: 'active' }] } }, d)).toMatchObject({ ok: false, message: expect.stringContaining('systems') });
  expect(applyEdit(doc, 1, { op: 'set_technical_fields', patch: { v1: { metadata: {}, goals: [], exceptions: [], testPlan: { fixtureSets: [], goldenRecords: [], acceptance: [], tolerances: {} }, adapterRequirements: [], backlog: [], blockers: [], openQuestions: [], exclusions: [], outcomes: [], transformations: [] } } }, d).ok).toBe(true);
  expect(applyEdit(doc, 1, { op: 'add_record', type: 'requirement', record: { statement: 's', kind: 'business', sourceResponseIds: [], shareable: false, status: 'retired' } }, d)).toMatchObject({ ok: false, message: expect.stringContaining('status') });
  expect(applyEdit(doc, 1, { op: 'add_record', type: 'nope', record: {} }, d)).toMatchObject({ ok: false, message: expect.stringContaining('invalid edit') });
  expect(applyEdit(doc, 1, { op: 'update_record', type: 'requirement', id: 'req_' + hex(1), patch: { statement: 's', bogus: 1 } }, d)).toMatchObject({ ok: false, message: expect.stringContaining('bogus') });
  expect(JSON.stringify(doc)).toBe(before); expect(doc.revision.number).toBe(1); // nothing applied, revision untouched
});
it('clears optional fields explicitly instead of silently retaining them (Codex R11)', () => {
  const d = deps(); const doc = syntheticEngagement();
  const beforeMissingAssumption = JSON.stringify(doc);
  const withResolution = applyEdit(doc, 1, { op: 'update_record', type: 'unknown', id: 'unk_' + hex(1), patch: { resolution: { kind: 'assumption', assumptionId: 'asm_' + hex(50) } } }, d);
  expect(withResolution).toMatchObject({ ok: false, message: expect.stringContaining('missing assumption') }); // references are validated at commit
  expect(JSON.stringify(doc)).toBe(beforeMissingAssumption);
  const assumption = applyEdit(doc, 1, { op: 'add_record', type: 'assumption', record: { statement: 'a', ownerRole: 'o', condition: 'c', reviewable: true } }, d); if (assumption.ok === false) throw new Error(assumption.message);
  const resolved = applyEdit(assumption.document, 2, { op: 'update_record', type: 'unknown', id: 'unk_' + hex(1), patch: { resolution: { kind: 'assumption', assumptionId: assumption.document.scope.assumptions[0].id } } }, d); if (resolved.ok === false) throw new Error(resolved.message);
  const silent = applyEdit(resolved.document, 3, { op: 'update_record', type: 'unknown', id: 'unk_' + hex(1), patch: {} }, d); if (silent.ok === false) throw new Error(silent.message);
  expect(silent.document.scope.unknowns[0].resolution).toBeDefined(); // an empty patch changes nothing
  const cleared = applyEdit(resolved.document, 3, { op: 'update_record', type: 'unknown', id: 'unk_' + hex(1), patch: {}, clear: ['resolution'] }, d); if (cleared.ok === false) throw new Error(cleared.message);
  expect(cleared.document.scope.unknowns[0].resolution).toBeUndefined();
  const clearedRef = applyEdit(cleared.document, 4, { op: 'update_record', type: 'object', id: 'obj_' + hex(1), patch: {}, clear: ['systemId'] }, d); if (clearedRef.ok === false) throw new Error(clearedRef.message);
  expect(clearedRef.document.technical.objects[0].systemId).toBeUndefined();
  const clearedText = applyEdit(clearedRef.document, 5, { op: 'update_record', type: 'risk', id: 'risk_' + hex(1), patch: {}, clear: ['disposition'] }, d); if (clearedText.ok === false) throw new Error(clearedText.message);
  expect('disposition' in clearedText.document.scope.risks[0]).toBe(false);
  expect(applyEdit(doc, 1, { op: 'update_record', type: 'requirement', id: 'req_' + hex(1), patch: {}, clear: ['statement'] }, d)).toMatchObject({ ok: false, message: expect.stringContaining('cannot be cleared') }); // required field
  expect(applyEdit(doc, 1, { op: 'update_record', type: 'requirement', id: 'req_' + hex(1), patch: {}, clear: ['externalAlias'] }, d)).toMatchObject({ ok: false, message: expect.stringContaining('cannot be cleared') }); // service-owned
});
it('never lets a generic patch bypass contradiction resolution or decision supersession, and validates link semantics', () => {
  const d = deps(); const doc = syntheticEngagement();
  expect(applyEdit(doc, 1, { op: 'update_record', type: 'contradiction', id: 'contra_' + hex(1), patch: { state: 'resolved' } }, d)).toMatchObject({ ok: false, message: expect.stringContaining('state') });
  expect(applyEdit(doc, 1, { op: 'update_record', type: 'contradiction', id: 'contra_' + hex(1), patch: { decisionId: 'dec_' + hex(1) } }, d)).toMatchObject({ ok: false, message: expect.stringContaining('decisionId') });
  expect(applyEdit(doc, 1, { op: 'add_record', type: 'contradiction', record: { questionId: 'q_' + hex(1), responseIds: ['resp_' + hex(1), 'resp_' + hex(2)], state: 'resolved' } }, d)).toMatchObject({ ok: false, message: expect.stringContaining('state') });
  const added = applyEdit(doc, 1, { op: 'add_record', type: 'contradiction', record: { questionId: 'q_' + hex(1), responseIds: ['resp_' + hex(1), 'resp_' + hex(2)] } }, d); if (added.ok === false) throw new Error(added.message);
  expect(added.document.discovery.contradictions[1].state).toBe('open'); // service default
  const resolved = applyEdit(doc, 1, { op: 'resolve_contradiction', contradictionId: 'contra_' + hex(1), decision: { statement: 'ERP owns', rationale: 'billing', responsibleRole: 'lead' }, affectedLinks: [] }, d); if (resolved.ok === false) throw new Error(resolved.message);
  const decisionId = resolved.document.discovery.contradictions[0].decisionId as string;
  expect(applyEdit(resolved.document, 2, { op: 'update_record', type: 'decision', id: decisionId, patch: { supersededById: decisionId } }, d)).toMatchObject({ ok: false, message: expect.stringContaining('supersededById') });
  const superseded = applyEdit(resolved.document, 2, { op: 'supersede_decision', decisionId, decision: { statement: 'Storefront owns after all', rationale: 'new evidence', responsibleRole: 'lead' } }, d); if (superseded.ok === false) throw new Error(superseded.message);
  expect(superseded.document.decisions[0].supersededById).toBe(superseded.document.decisions[1].id); expect(superseded.document.discovery.contradictions[0]).toMatchObject({ state: 'resolved', decisionId: superseded.document.decisions[1].id });
  expect(applyEdit(doc, 1, { op: 'add_link', kind: 'tested_by', from: { type: 'deliverable', id: 'del_' + hex(1) }, to: { type: 'requirement', id: 'req_' + hex(1) } }, d)).toMatchObject({ ok: false, message: expect.stringContaining('tested_by cannot start from a deliverable') });
  expect(applyEdit(doc, 1, { op: 'add_link', kind: 'delivers', from: { type: 'inclusion', id: 'inc_' + hex(1) }, to: { type: 'mapping', id: 'map_' + hex(1) } }, d)).toMatchObject({ ok: false, message: expect.stringContaining('cannot point to a mapping') });
});
it('rejects atomically when a promotion, retirement change record or large literal field would exceed document bounds (Codex R7)', () => {
  const d = deps(); const full = syntheticEngagement();
  full.scope.constraints = Array.from({ length: 2000 - countIdentified(full) }, (_, i) => ({ id: `con_${hex(1000 + i)}`, status: 'active' as const, statement: 'c' }));
  const snapshot = JSON.stringify(full);
  expect(applyEdit(full, 1, { op: 'promote_response', responseId: 'resp_' + hex(1), kind: 'requirement', statement: 'x' }, d)).toMatchObject({ ok: false, message: expect.stringContaining('2000') }); // record + derived_from link
  expect(applyEdit(full, 1, { op: 'retire_record', type: 'requirement', id: 'req_' + hex(1), reason: 'r' }, d)).toMatchObject({ ok: false, message: expect.stringContaining('2000') }); // generated change request
  expect(JSON.stringify(full)).toBe(snapshot);
  const big = syntheticEngagement(); big.technical.v1.transformations = Array.from({ length: 6 }, () => ({ blob: 'x'.repeat(19000) })); // ~114 KB per entry after pretty-print stays under 5 MiB
  const grown = applyEdit(big, 1, { op: 'set_technical_fields', patch: { v1: { ...big.technical.v1, transformations: Array.from({ length: 300 }, () => ({ blob: 'x'.repeat(19000) })) } } }, d);
  expect(grown).toMatchObject({ ok: false, message: expect.stringContaining('5 MiB') });
});

it('rejects overlong decision drafts without throwing or changing the input', () => {
  const doc = syntheticEngagement(); const before = JSON.stringify(doc);
  const result = applyEdit(doc, doc.revision.number, { op: 'resolve_contradiction', contradictionId: 'contra_' + hex(1), decision: { statement: 'Choose ERP', rationale: 'x'.repeat(20001), responsibleRole: 'sponsor' }, affectedLinks: [] }, deps());
  expect(result).toMatchObject({ ok: false, code: 'rejected' });
  expect(JSON.stringify(doc)).toBe(before);
});

const cyclicValue: Record<string, unknown> = {}; cyclicValue.self = cyclicValue;
it.each([new Date(0), NaN, 10n, cyclicValue])('rejects non-JSON technical values before committing: %p', invalid => {
  const doc = syntheticEngagement(); const before = JSON.stringify(doc);
  const result = applyEdit(doc, doc.revision.number, { op: 'set_technical_fields', patch: { v1: { ...doc.technical.v1, transformations: [{ when: invalid }] } } }, deps());
  expect(result).toMatchObject({ ok: false, code: 'rejected' });
  expect(JSON.stringify(doc)).toBe(before);
});

it('does not rewrite an existing condition disposition', () => {
  const d = deps(); const { document, baseline } = freeze(syntheticEngagement(), d);
  const conditional = recordAcceptance(document, { baselineId: baseline.id, audience: 'external_review', audienceDigest: 'a'.repeat(64), actorRole: 'sponsor', actorRef: 'S1', sourceRef: 'email', disposition: 'accepted_with_conditions', conditions: [{ statement: 'Confirm tolerance' }] }, d);
  if (conditional.ok === false) throw new Error(conditional.message);
  const acceptance = conditional.document.history.acceptances[0];
  const command = { op: 'disposition_condition', acceptanceId: acceptance.id, conditionId: acceptance.conditions[0].id, statement: 'Confirmed at zero' };
  const first = applyEdit(conditional.document, conditional.document.revision.number, command, d);
  if (first.ok === false) throw new Error(first.message);
  const before = JSON.stringify(first.document);
  expect(applyEdit(first.document, first.document.revision.number, { ...command, statement: 'Changed later' }, d)).toMatchObject({ ok: false, code: 'rejected' });
  expect(JSON.stringify(first.document)).toBe(before);
});

it('does not rewrite an existing acceptance revocation', () => {
  const d = deps(); const { document, baseline } = freeze(syntheticEngagement(), d);
  const accepted = recordAcceptance(document, { baselineId: baseline.id, audience: 'external_review', audienceDigest: 'a'.repeat(64), actorRole: 'sponsor', actorRef: 'S1', sourceRef: 'email', disposition: 'accepted', conditions: [] }, d);
  if (accepted.ok === false) throw new Error(accepted.message);
  const first = applyEdit(accepted.document, accepted.document.revision.number, { op: 'revoke_acceptance', acceptanceId: accepted.document.history.acceptances[0].id, reason: 'Withdrawn' }, d);
  if (first.ok === false) throw new Error(first.message);
  const before = JSON.stringify(first.document);
  expect(applyEdit(first.document, first.document.revision.number, { op: 'revoke_acceptance', acceptanceId: accepted.document.history.acceptances[0].id, reason: 'Rewritten reason' }, d)).toMatchObject({ ok: false, code: 'rejected' });
  expect(JSON.stringify(first.document)).toBe(before);
});
