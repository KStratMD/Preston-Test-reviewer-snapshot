import { serializeEngagement, parseEngagementFile, detectFileFormat, wholeFileDigest, compareEngagements, saveFileName, SAVE_SUFFIX } from '../../../../src/blueprint/engagement/persistence';
import { MAX_DOCUMENT_BYTES, MAX_JSON_DEPTH, MAX_STRING_CHARS, checkJsonBounds, checkJsonBoundsBounded } from '../../../../src/blueprint/engagement/bounds';
import { measureSavedBytes, measureCanonicalContent, verifyDocumentAttachments } from '../../../../src/blueprint/engagement/documentBounds';
import * as documentBounds from '../../../../src/blueprint/engagement/documentBounds';
import { EngagementDocumentSchema } from '../../../../src/blueprint/engagement/document';
import { applyEdit } from '../../../../src/blueprint/engagement/authoring';
import { normalizeV1, importV1FindingsV1, verifyV1Attachment } from '../../../../src/blueprint/engagement/contract';
import * as contract from '../../../../src/blueprint/engagement/contract';
import { verifyBaselineAttachments } from '../../../../src/blueprint/engagement/baselines';
import { contentHash } from '../../../../src/blueprint/validate';
import { canonicalize, digestCanonical } from '../../../../src/blueprint/engagement/canonical';
import { acceptanceState } from '../../../../src/blueprint/engagement/baselines';
import { countIdentified } from '../../../../src/blueprint/engagement/records';
import { syntheticEngagement, hex, T0 } from './fixtures';
import { freeze } from './freeze';
import { fixture } from '../helpers';
import { execFileSync } from 'node:child_process';

const childEnv = (): NodeJS.ProcessEnv => ({ PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP, NODE_OPTIONS: process.env.NODE_OPTIONS });
const syntheticOriginal = () => normalizeV1({ schemaVersion: 1, metadata: { id: 's', name: 'Synthetic', version: '1.0.0', customerRef: '', author: '', createdAt: '', evidenceLevel: 'discovery' },
  goals: [{ id: 'g', statement: '', successCriteria: [], measurable: false }], systems: [{ id: 'a', role: 'commerce', vendor: 'a', authModel: '', evidenceLevel: 1 }, { id: 'b', role: 'erp', vendor: 'b', authModel: '', evidenceLevel: 1 }],
  integrationPaths: [], objects: [], ownership: [], mappings: [], transformations: [], exceptions: [], approvals: { separationOfDuties: true, requiredApprovers: 1, roles: [] }, dlp: { posture: 'block', sensitiveFields: [], allowPII: false },
  testPlan: { fixtureSets: [], goldenRecords: [], acceptance: ['a'], tolerances: { amountMinorUnits: 0 } }, adapterRequirements: [], architecture: { summary: '', diagramMermaid: '' }, backlog: [], risks: [], blockers: [], openQuestions: [], exclusions: [], proposalInputs: { phases: [], pricingPlaceholder: '', sowSections: [] }, outcomes: [] });
it('matches legacy attachment association errors and never reuses results across calls', () => {
  const spec = syntheticOriginal(); const doc = syntheticEngagement();
  doc.attachments = [{ id: 'att_00000001', kind: 'raw_v1_import', importedAt: T0, sha256: contentHash(spec), document: spec, findings: importV1FindingsV1(spec) }];
  const { document } = freeze(doc, { newId: p => `${p}_${hex(99)}`, now: () => T0 });
  const cases = Array.from({ length: 10 }, () => structuredClone(document));
  cases[1].attachments = [];
  cases[2].attachments.push(structuredClone(cases[2].attachments[0]));
  cases[3].attachments[0].sha256 = '0'.repeat(64);
  cases[4].attachments[0].findings.push('tampered');
  (cases[5].history.baselines[0].coveredContent as { attachmentDigests: unknown[] }).attachmentDigests.push(structuredClone((cases[5].history.baselines[0].coveredContent as { attachmentDigests: unknown[] }).attachmentDigests[0]));
  (cases[6].history.baselines[0].coveredContent as { attachmentDigests: unknown }).attachmentDigests = 'invalid';
  cases[7].attachments[0].kind = 'invalid' as never;
  cases[8].attachments.push(cases[8].attachments[0], structuredClone(cases[8].attachments[0]));
  const recorded = (cases[9].history.baselines[0].coveredContent as { attachmentDigests: unknown[] }).attachmentDigests;
  recorded.push(structuredClone(recorded[0])); cases[9].attachments[0].findings.push('invalid repeated body');
  for (const candidate of cases) {
    const result = verifyDocumentAttachments(candidate);
    expect(result.baselineErrors).toEqual(candidate.history.baselines.map(b => verifyBaselineAttachments(b, candidate.attachments).errors));
    expect(result.attachmentErrors).toEqual(candidate.attachments.map(a => verifyV1Attachment(a).errors));
  }
  const repeated = structuredClone(document);
  expect(verifyDocumentAttachments(repeated).attachmentErrors).toEqual([[]]);
  repeated.attachments[0].findings.push('later tampering');
  expect(verifyDocumentAttachments(repeated).attachmentErrors[0]).toContainEqual(expect.stringContaining('findings mismatch'));
  const two = structuredClone(document); two.history.baselines.push(structuredClone(two.history.baselines[0]));
  const spy = jest.spyOn(contract, 'verifyV1Attachment');
  try { expect(verifyDocumentAttachments(two)).toMatchObject({ baselineErrors: [[], []], attachmentErrors: [[]] }); expect(spy).toHaveBeenCalledTimes(1); }
  finally { spy.mockRestore(); }
  const mixed = structuredClone(document); const secondAttachment = structuredClone(mixed.attachments[0]); secondAttachment.id = 'att_00000002'; secondAttachment.findings.push('synthetic bad finding'); mixed.attachments.push(secondAttachment);
  mixed.history.baselines.push(structuredClone(mixed.history.baselines[0]));
  const firstRefs = (mixed.history.baselines[0].coveredContent as { attachmentDigests: { id: string; kind: string; sha256: string }[] }).attachmentDigests;
  firstRefs.push(structuredClone(firstRefs[0]), { id: secondAttachment.id, kind: secondAttachment.kind, sha256: secondAttachment.sha256 });
  (mixed.history.baselines[1].coveredContent as { attachmentDigests: unknown }).attachmentDigests = 'invalid';
  const mixedResult = verifyDocumentAttachments(mixed);
  expect(mixedResult.baselineErrors).toEqual(mixed.history.baselines.map(b => verifyBaselineAttachments(b, mixed.attachments).errors));
  expect(mixedResult.attachmentErrors).toEqual(mixed.attachments.map(a => verifyV1Attachment(a).errors));
  const unstable = structuredClone(document); let getterReads = 0;
  Object.defineProperty(unstable.attachments[0], 'document', { enumerable: true, get: () => { getterReads++; return spec; } });
  expect(verifyDocumentAttachments(unstable).attachmentErrors[0]).toContainEqual(expect.stringContaining('stable JSON'));
  expect(getterReads).toBe(0);
  const proxied = new Proxy(document, { get: () => { throw new Error('proxy trap must not run'); } });
  expect(verifyDocumentAttachments(proxied)).toMatchObject({ ok: false, error: expect.stringContaining('stable JSON') });
  const malformed = structuredClone(document); malformed.history.baselines = 'invalid' as never;
  expect(verifyDocumentAttachments(malformed)).toMatchObject({ ok: false, error: expect.stringContaining('stable JSON') });
  const primitive = structuredClone(two); primitive.attachments = [null as never];
  const failed = verifyDocumentAttachments(primitive);
  expect(failed.baselineErrors).toHaveLength(2); expect(failed.attachmentErrors).toHaveLength(1);
  expect(failed.attachmentErrors[0]).toContainEqual(expect.stringContaining('stable JSON'));
  const tooMany = structuredClone(document); tooMany.history.baselines = Array.from({ length: 21 }, () => structuredClone(document.history.baselines[0]));
  expect(verifyDocumentAttachments(tooMany)).toMatchObject({ ok: false, error: expect.stringContaining('stable JSON') });
});
it('bounds a very wide synthetic JSON array within a 256 MiB heap', () => {
  const source = "require('ts-node/register/transpile-only'); const {checkJsonBoundsBounded}=require('./src/blueprint/engagement/bounds.ts'); const issues=checkJsonBoundsBounded({rows:new Array(2200000).fill(0)}); process.stdout.write(JSON.stringify(issues));";
  expect(execFileSync(process.execPath, ['--max-old-space-size=256', '-e', source], { cwd: process.cwd(), env: childEnv(), encoding: 'utf8', timeout: 20000 }).trim()).toBe('[]');
}, 25000);
it('refuses oversized synthetic attachments before legacy integrity traversal', () => {
  const source = `
    require('ts-node/register/transpile-only'); const {syntheticEngagement,hex,T0}=require('./tests/unit/blueprint/engagement/fixtures.ts');
    const {createBaseline}=require('./src/blueprint/engagement/baselines.ts'); const {digestCanonical}=require('./src/blueprint/engagement/canonical.ts');
    const {parseEngagementFile}=require('./src/blueprint/engagement/persistence.ts'); const deps={newId:p=>p+'_'+hex(99),now:()=>T0};
    let doc=syntheticEngagement(); if(process.argv[1].includes('baseline')) {const made=createBaseline(doc,deps); if(!made.ok)throw Error('setup'); doc=structuredClone(made.document);}
    const a={id:'att_00000001',kind:'raw_v1_import',importedAt:T0,sha256:'0'.repeat(64),document:{rows:new Array(2200000).fill(0)},findings:[]}; doc.attachments=[a];
    if(process.argv[1].includes('baseline')){const b=doc.history.baselines[0];b.coveredContent.attachmentDigests=[{id:a.id,kind:a.kind,sha256:a.sha256}];b.digest=digestCanonical(b.coveredContent);}
    const raw=JSON.stringify(doc); const r=parseEngagementFile(raw,process.argv[1].startsWith('p2c')?{mode:'p2c'}:undefined); process.stdout.write(JSON.stringify({bytes:Buffer.byteLength(raw),ok:r.ok,errors:r.ok?[]:r.errors}));`;
  for (const mode of ['attachment', 'baseline', 'p2c-attachment', 'p2c-baseline']) {
    const result = JSON.parse(execFileSync(process.execPath, ['--max-old-space-size=256', '-e', source, mode], { cwd: process.cwd(), env: childEnv(), encoding: 'utf8', timeout: 20000 })) as { bytes: number; ok: boolean; errors: string[] };
    expect(result.bytes).toBeLessThan(MAX_DOCUMENT_BYTES); expect(result.ok).toBe(false); expect(result.errors).toContainEqual(expect.stringContaining(mode.startsWith('p2c') ? '10 MiB' : '5 MiB'));
  }
}, 45000);
it('still verifies synthetic attachment schema, hash and frozen findings below the size cap', () => {
  const spec = normalizeV1({ schemaVersion: 1, metadata: { id: 's', name: 'Synthetic', version: '1.0.0', customerRef: '', author: '', createdAt: '', evidenceLevel: 'discovery' },
    goals: [{ id: 'g', statement: '', successCriteria: [], measurable: false }], systems: [{ id: 'a', role: 'commerce', vendor: 'a', authModel: '', evidenceLevel: 1 }, { id: 'b', role: 'erp', vendor: 'b', authModel: '', evidenceLevel: 1 }],
    integrationPaths: [], objects: [], ownership: [], mappings: [], transformations: [], exceptions: [], approvals: { separationOfDuties: true, requiredApprovers: 1, roles: [] }, dlp: { posture: 'block', sensitiveFields: [], allowPII: false },
    testPlan: { fixtureSets: [], goldenRecords: [], acceptance: ['a'], tolerances: { amountMinorUnits: 0 } }, adapterRequirements: [], architecture: { summary: '', diagramMermaid: '' }, backlog: [], risks: [], blockers: [], openQuestions: [], exclusions: [], proposalInputs: { phases: [], pricingPlaceholder: '', sowSections: [] }, outcomes: [] });
  const doc = syntheticEngagement(); doc.attachments = [{ id: 'att_00000001', kind: 'raw_v1_import', importedAt: T0, sha256: contentHash(spec), document: spec, findings: importV1FindingsV1(spec) }];
  expect(parseEngagementFile(JSON.stringify(doc))).toMatchObject({ ok: true });
  const badHash = structuredClone(doc); badHash.attachments[0].sha256 = '0'.repeat(64);
  expect(parseEngagementFile(JSON.stringify(badHash))).toMatchObject({ ok: false, errors: expect.arrayContaining([expect.stringContaining('hash mismatch')]) });
  const badFindings = structuredClone(doc); badFindings.attachments[0].findings.push('forged synthetic finding');
  expect(parseEngagementFile(JSON.stringify(badFindings))).toMatchObject({ ok: false, errors: expect.arrayContaining([expect.stringContaining('findings mismatch')]) });
  const badSchema = structuredClone(doc); badSchema.attachments[0].document = { invalid: true };
  expect(parseEngagementFile(JSON.stringify(badSchema))).toMatchObject({ ok: false, errors: expect.arrayContaining([expect.stringContaining('not a valid v1')]) });
  const originalClone = globalThis.structuredClone; let documents = 0;
  const spy = jest.spyOn(globalThis, 'structuredClone').mockImplementation(<T>(value: T): T => { const copy = originalClone(value); if (value && typeof value === 'object' && (value as { format?: string }).format === 'squire-engagement' && ++documents === 2) (copy as unknown as typeof doc).attachments[0].findings.push('unexpected synthetic change'); return copy; });
  try {
    const policy = { mode: 'repair' as const, confirmRepair: true, expectedOldValueDigest: digestCanonical({ path: 'context.purpose', value: doc.context.purpose }) };
    expect(applyEdit(doc, 1, { op: 'set_context', patch: { purpose: 'short' } }, { newId: p => `${p}_${hex(99)}`, now: () => T0 }, policy)).toMatchObject({ ok: false, code: 'repair_frozen_changed' });
  } finally { spy.mockRestore(); }
});
it('parses and repairs nineteen baselines sharing a near-cap original in a bounded child', () => {
  const source = `
    require('ts-node/register/transpile-only'); const {syntheticEngagement,T0}=require('./tests/unit/blueprint/engagement/fixtures.ts');
    const {createBaseline}=require('./src/blueprint/engagement/baselines.ts'); const {normalizeV1,importV1FindingsV1}=require('./src/blueprint/engagement/contract.ts');
    const {contentHash}=require('./src/blueprint/v1ContentHash.ts'); const {digestCanonical}=require('./src/blueprint/engagement/canonical.ts');
    const {parseEngagementFile}=require('./src/blueprint/engagement/persistence.ts'); const {measureSavedBytes}=require('./src/blueprint/engagement/documentBounds.ts'); const {applyEdit}=require('./src/blueprint/engagement/authoring.ts');
    const spec={schemaVersion:1,metadata:{id:'s',name:'Synthetic',version:'1.0.0',customerRef:'',author:'',createdAt:'',evidenceLevel:'discovery'},goals:[{id:'g',statement:'',successCriteria:[],measurable:false}],systems:[{id:'a',role:'commerce',vendor:'a',authModel:'',evidenceLevel:1},{id:'b',role:'erp',vendor:'b',authModel:'',evidenceLevel:1}],integrationPaths:[],objects:[],ownership:[],mappings:[],transformations:[{rows:new Array(600000).fill(0)}],exceptions:[],approvals:{separationOfDuties:true,requiredApprovers:1,roles:[]},dlp:{posture:'block',sensitiveFields:[],allowPII:false},testPlan:{fixtureSets:[],goldenRecords:[],acceptance:['a'],tolerances:{amountMinorUnits:0}},adapterRequirements:[],architecture:{summary:'',diagramMermaid:''},backlog:[],risks:[],blockers:[],openQuestions:[],exclusions:[],proposalInputs:{phases:[],pricingPlaceholder:'',sowSections:[]},outcomes:[]};
    const normalized=normalizeV1(spec), sha256=contentHash(normalized), findings=importV1FindingsV1(normalized); const deps={newId:p=>p+'_00000099',now:()=>T0};
    const made=createBaseline(syntheticEngagement(),deps); if(!made.ok)throw Error('baseline setup'); const doc=structuredClone(made.document); doc.context.purpose='a'.repeat(1000);
    doc.attachments=[{id:'att_00000001',kind:'raw_v1_import',importedAt:T0,sha256,document:normalized,findings}]; const b=doc.history.baselines[0]; b.coveredContent.attachmentDigests=[{id:'att_00000001',kind:'raw_v1_import',sha256}]; b.digest=digestCanonical(b.coveredContent);
    doc.history.baselines=Array.from({length:19},(_,i)=>({...structuredClone(b),id:'bl_'+(i+100).toString(16).padStart(8,'0'),externalRef:'x-'+(i+100).toString(16).padStart(12,'0')}));
    const contract=require('./src/blueprint/engagement/contract.ts'), verify=contract.verifyV1Attachment; let calls=0; contract.verifyV1Attachment=function(...args){calls++;return verify(...args)};
    const raw=JSON.stringify(doc), start=Date.now(), parsed=parseEngagementFile(raw,{mode:'p2c'}); if(!parsed.ok)throw Error('valid original not admitted');
    const before=measureSavedBytes(parsed.document,'2000-01-01T00:00:00.000Z'); const policy={mode:'repair',confirmRepair:true,expectedOldValueDigest:digestCanonical({path:'context.purpose',value:parsed.document.context.purpose})};
    const result=applyEdit(parsed.document,parsed.document.revision.number,{op:'set_context',patch:{purpose:'short'}},deps,policy);
    process.stdout.write(JSON.stringify({rawBytes:Buffer.byteLength(raw),before,ok:result.ok,baselineCount:doc.history.baselines.length,referenceCount:doc.history.baselines.filter(x=>x.coveredContent.attachmentDigests.length===1).length,calls,elapsedMs:Date.now()-start,maxRSS:process.resourceUsage().maxRSS}));`;
  const result = JSON.parse(execFileSync(process.execPath, ['--max-old-space-size=256', '-e', source], { cwd: process.cwd(), env: childEnv(), encoding: 'utf8', timeout: 20000 })) as { rawBytes: number; before: { status: string; bytes: number }; ok: boolean; baselineCount: number; referenceCount: number; calls: number; elapsedMs: number; maxRSS: number };
  expect(result.rawBytes).toBeLessThan(MAX_DOCUMENT_BYTES); expect(result.before.status).toBe('ok'); expect(result.before.bytes).toBeGreaterThan(2 * MAX_DOCUMENT_BYTES - 100000); expect(result.before.bytes).toBeLessThanOrEqual(2 * MAX_DOCUMENT_BYTES); expect(result.baselineCount).toBe(19); expect(result.referenceCount).toBe(19); expect(result.calls).toBe(3); expect(result.ok).toBe(true); expect(result.elapsedMs).toBeLessThanOrEqual(20000);
  if (process.platform === 'win32' || process.platform === 'linux') expect(result.maxRSS).toBeLessThanOrEqual(512 * 1024);
}, 25000);
it('refuses a shallow oversized-shape attachment during parse and repair within a bounded child', () => {
  const source = `
    require('ts-node/register/transpile-only'); const {syntheticEngagement,T0}=require('./tests/unit/blueprint/engagement/fixtures.ts');
    const {parseEngagementFile}=require('./src/blueprint/engagement/persistence.ts'), {measureSavedBytes}=require('./src/blueprint/engagement/documentBounds.ts');
    const {applyEdit}=require('./src/blueprint/engagement/authoring.ts'), {digestCanonical}=require('./src/blueprint/engagement/canonical.ts');
    const doc=syntheticEngagement(); doc.attachments=[{id:'att_00000001',kind:'raw_v1_import',importedAt:T0,sha256:'0'.repeat(64),document:new Array(900000).fill(0),findings:[]}];
    const raw=JSON.stringify(doc), before=measureSavedBytes(doc,'2000-01-01T00:00:00.000Z'), start=Date.now();
    const result=process.argv[1]==='parse'?parseEngagementFile(raw,{mode:'p2c'}):applyEdit(doc,1,{op:'set_context',patch:{purpose:'short'}},{newId:()=>{throw Error('id')},now:()=>T0},{mode:'repair',confirmRepair:true,expectedOldValueDigest:digestCanonical({path:'context.purpose',value:doc.context.purpose})});
    process.stdout.write(JSON.stringify({rawBytes:Buffer.byteLength(raw),before,ok:result.ok,diagnostic:result.ok?'unexpected success':('errors' in result?result.errors.join('; '):result.code),elapsedMs:Date.now()-start,maxRSS:process.resourceUsage().maxRSS}));`;
  for (const mode of ['parse', 'repair']) {
    const result = JSON.parse(execFileSync(process.execPath, ['--max-old-space-size=256', '-e', source, mode], { cwd: process.cwd(), env: childEnv(), encoding: 'utf8', timeout: 20000 })) as { rawBytes: number; before: { status: string; bytes: number }; ok: boolean; diagnostic: string; elapsedMs: number; maxRSS: number };
    expect(result.rawBytes).toBeLessThan(MAX_DOCUMENT_BYTES); expect(result.before.status).toBe('ok'); expect(result.before.bytes).toBeGreaterThan(MAX_DOCUMENT_BYTES); expect(result.ok).toBe(false);
    expect(result.diagnostic).toContain(mode === 'parse' ? 'not a valid v1' : 'repair_invalid_document'); expect(result.elapsedMs).toBeLessThanOrEqual(20000);
    if (process.platform === 'win32' || process.platform === 'linux') expect(result.maxRSS).toBeLessThanOrEqual(512 * 1024);
  }
}, 45000);
it('preserves legacy JSON-bound issue ordering on synthetic values', () => {
  const oldCheck = (input: unknown, maxValues: number): string[] => {
    const issues: string[] = []; let visited = 0;
    const pending: { value: unknown; depth: number; path: string }[] = [{ value: input, depth: 0, path: '' }];
    while (pending.length) {
      const item = pending.pop(); if (!item) break;
      if (++visited > maxValues) return [...issues, `JSON value count exceeds ${maxValues}`];
      if (item.depth > MAX_JSON_DEPTH) return [...issues, `JSON depth exceeds ${MAX_JSON_DEPTH}`];
      if (typeof item.value === 'string') { if (item.value.length > MAX_STRING_CHARS) issues.push(`string at ${item.path || '$'} exceeds ${MAX_STRING_CHARS} characters`); continue; }
      if (item.value && typeof item.value === 'object') for (const [key, child] of Object.entries(item.value)) pending.push({ value: child, depth: item.depth + 1, path: item.path ? `${item.path}.${key}` : key });
    }
    return issues;
  };
  const sparse: unknown[] = new Array(3); sparse[0] = 'ok'; sparse[2] = 'x'.repeat(MAX_STRING_CHARS + 1);
  const cycle: Record<string, unknown> = {}; cycle.self = cycle;
  const cases: unknown[] = [null, 'x'.repeat(MAX_STRING_CHARS + 1), { a: 'x'.repeat(MAX_STRING_CHARS + 1), b: ['y'.repeat(MAX_STRING_CHARS + 1), { x: true }] }, sparse, cycle];
  for (const value of cases) for (const limit of [0, 1, 2, 5, 100]) { expect(checkJsonBounds(value, limit)).toEqual(oldCheck(value, limit)); expect(checkJsonBoundsBounded(value, limit)).toEqual(oldCheck(value, limit)); }
  const withGetters = () => { let changed = false; const value = {}; Object.defineProperty(value, 'a', { enumerable: true, get: () => changed ? 'short' : 'x'.repeat(MAX_STRING_CHARS + 1) }); Object.defineProperty(value, 'b', { enumerable: true, get: () => { changed = true; return 'short'; } }); return value; };
  expect(checkJsonBounds(withGetters(), 100)).toEqual(oldCheck(withGetters(), 100));
  expect(checkJsonBoundsBounded(withGetters(), 100)).toEqual(oldCheck(withGetters(), 100));
  const throws = () => { const value = {}; Object.defineProperty(value, 'a', { enumerable: true, get: () => { throw new Error('synthetic getter'); } }); Object.defineProperty(value, 'b', { enumerable: true, get: () => ({ child: true }) }); return value; };
  expect(() => checkJsonBounds(throws(), 1)).toThrow('synthetic getter');
  expect(() => oldCheck(throws(), 1)).toThrow('synthetic getter');
  expect(() => checkJsonBoundsBounded(throws(), 1)).toThrow('synthetic getter');
  const mutatingArray = () => { const value: unknown[] = [undefined, 'long']; Object.defineProperty(value, '0', { enumerable: true, get: () => { delete value[1]; return 'ok'; } }); return value; };
  expect(checkJsonBounds(mutatingArray(), 2)).toEqual(oldCheck(mutatingArray(), 2));
  expect(checkJsonBoundsBounded(mutatingArray(), 2)).toEqual(oldCheck(mutatingArray(), 2));
  const reenumbered = () => { const value: unknown[] = [undefined, 'long']; Object.defineProperty(value, '1', { value: 'long', enumerable: false, configurable: true }); Object.defineProperty(value, '0', { enumerable: true, get: () => { Object.defineProperty(value, '1', { enumerable: true }); return 'ok'; } }); return value; };
  expect(checkJsonBounds(reenumbered(), 2)).toEqual(oldCheck(reenumbered(), 2));
  expect(checkJsonBoundsBounded(reenumbered(), 2)).toEqual(oldCheck(reenumbered(), 2));
  const huge: unknown[] = new Array(100001); Object.defineProperty(huge, '0', { enumerable: true, get: () => { throw new Error('must not evaluate accessor'); } });
  expect(checkJsonBoundsBounded(huge)).toEqual(['JSON array accessors exceed traversal budget']);
  expect(() => checkJsonBounds(huge)).toThrow('must not evaluate accessor');
});

it('counts the exact synthetic pretty-save UTF-8 representation with a bounded cutoff', () => {
  const doc = syntheticEngagement();
  doc.technical.v1.transformations = [{ '10': '十', '2': '\ud83d\ude00', z: '\ud800', a: '\n\u0000' }];
  const stamp = '2000-01-01T00:00:00.000Z';
  const bytes = Buffer.byteLength(serializeEngagement(doc, stamp), 'utf8');
  expect(measureSavedBytes(doc, stamp, bytes)).toMatchObject({ status: 'ok', bytes });
  expect(measureSavedBytes(doc, stamp, bytes - 1)).toMatchObject({ status: 'byte_limit_exceeded' });
});
it('hashes the complete synthetic content without revision using canonical v1 bytes', () => {
  const doc = syntheticEngagement();
  doc.technical.v1.transformations = [{ '10': '十', '2': '\ud83d\ude00', z: '\ud800', a: '\n\u0000' }];
  const { revision: _revision, ...content } = doc;
  const text = canonicalize(content);
  expect(measureCanonicalContent(doc)).toMatchObject({ status: 'ok', bytes: Buffer.byteLength(text, 'utf8'), digest: digestCanonical(content) });
});
it('matches both serializers over a seeded synthetic scalar and key corpus', () => {
  let state = 0x12345678;
  const next = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state; };
  const scalars: unknown[] = [null, false, true, -0, 2.5, '', 'é', '\ud83d\ude00', '\ud800', '\n\r\t"\\'];
  const keys = ['0', '10', '2', '4294967294', '4294967295', 'é', 'a', '𐀀', 'a"b', 'key\n'];
  for (let i = 0; i < 80; i++) {
    const doc = syntheticEngagement();
    const row: Record<string, unknown> = {};
    for (let n = 0; n < 8; n++) row[keys[next() % keys.length]] = scalars[next() % scalars.length];
    doc.technical.v1.transformations = [row, [scalars[next() % scalars.length], { nested: row }]];
    const { revision: _revision, ...content } = doc;
    const stamp = '2000-01-01T00:00:00.000Z';
    const expected = Buffer.byteLength(serializeEngagement(doc, stamp), 'utf8');
    expect(measureSavedBytes(doc, stamp)).toMatchObject({ status: 'ok', bytes: expected });
    expect(measureCanonicalContent(doc)).toMatchObject({ status: 'ok', bytes: Buffer.byteLength(canonicalize(content), 'utf8'), digest: digestCanonical(content) });
  }
});
it('streams long keys with split-boundary surrogates and control characters exactly', () => {
  const doc = syntheticEngagement(); const key = 'x'.repeat(8191) + '\ud83d\ude00' + '\ud800X\udc00' + '\n"\\' + 'y'.repeat(12000);
  doc.technical.v1.transformations = [{ [key]: 0 }];
  const { revision: _revision, ...content } = doc; const stamp = '2000-01-01T00:00:00.000Z';
  expect(measureSavedBytes(doc, stamp)).toMatchObject({ status: 'ok', bytes: Buffer.byteLength(serializeEngagement(doc, stamp), 'utf8') });
  expect(measureCanonicalContent(doc)).toMatchObject({ status: 'ok', bytes: Buffer.byteLength(canonicalize(content), 'utf8'), digest: digestCanonical(content) });
  expect(measureSavedBytes(doc, stamp).maxChunkBytes).toBeLessThanOrEqual(49152);
});
it('fails closed for sparse arrays, cyclic content and an invalid measurement cap', () => {
  const doc = syntheticEngagement();
  const sparse = new Array(1);
  doc.technical.v1.transformations = sparse;
  expect(measureSavedBytes(doc, T0)).toMatchObject({ status: 'invalid_or_traversal_limit' });
  expect(measureCanonicalContent(doc)).toMatchObject({ status: 'invalid_or_traversal_limit' });
  const cycle: unknown[] = []; cycle.push(cycle); doc.technical.v1.transformations = cycle;
  expect(measureSavedBytes(doc, T0)).toMatchObject({ status: 'invalid_or_traversal_limit' });
  expect(measureCanonicalContent(doc)).toMatchObject({ status: 'invalid_or_traversal_limit' });
  expect(measureSavedBytes(syntheticEngagement(), T0, 2 * MAX_DOCUMENT_BYTES + 1)).toMatchObject({ status: 'invalid_or_traversal_limit' });
});
it('cuts off high-node synthetic pretty output without full indented stringify', () => {
  const doc = syntheticEngagement();
  const row = doc.scope.requirements[0];
  doc.scope.requirements = Array.from({ length: 160 }, (_, i) => ({ ...row, id: 'req_' + hex(i + 1), externalAlias: 'x-' + hex(i + 65536).padStart(12, '0'), statement: 'x'.repeat(19000) }));
  doc.technical.v1.transformations = [{ rows: Array.from({ length: 900000 }, () => 0) }];
  expect(Buffer.byteLength(JSON.stringify(doc), 'utf8')).toBeLessThan(MAX_DOCUMENT_BYTES);
  expect(EngagementDocumentSchema.safeParse(doc).success).toBe(true);
  const stringify = JSON.stringify;
  const raw = stringify(doc);
  const spy = jest.spyOn(JSON, 'stringify').mockImplementation((value, replacer, space) => {
    if (value && typeof value === 'object' && space !== undefined) throw new Error('full pretty stringify prohibited');
    return stringify(value, replacer as never, space);
  });
  try {
    const measurement = measureSavedBytes(doc, T0);
    expect(measurement).toMatchObject({ status: 'byte_limit_exceeded' });
    expect(measurement.visited).toBeGreaterThan(100000);
    expect(measurement.bytes).toBeGreaterThan(2 * MAX_DOCUMENT_BYTES);
    expect(measurement.maxChunkBytes).toBeLessThanOrEqual(120002);
    expect(parseEngagementFile(raw)).toMatchObject({ ok: false });
  }
  finally { spy.mockRestore(); }
});
it('serializes deterministically with sorted keys, a trailing newline and an opaque private file name', () => {
  const doc = syntheticEngagement();
  const a = serializeEngagement(doc, T0); const b = serializeEngagement(structuredClone(doc), T0);
  expect(a).toBe(b); expect(a.endsWith('\n')).toBe(true); expect(a.indexOf('"engagementId"')).toBeLessThan(a.indexOf('"format"'));
  expect(JSON.parse(a).revision.savedAt).toBe(T0);
  expect(saveFileName(doc)).toMatch(new RegExp(`^engagement-[a-f0-9]{8,32}${SAVE_SUFFIX.replace(/\./g, '\\.')}$`));
  expect(saveFileName(doc)).not.toContain('customer-fixture');
});
it('parses its own output, recomputes baseline digests and reports whole-file digests', () => {
  const { document } = freeze(syntheticEngagement(), { newId: p => `${p}_${hex(400)}`, now: () => T0 });
  const raw = serializeEngagement(document, T0);
  const parsed = parseEngagementFile(raw);
  if (parsed.ok === false) throw new Error(parsed.errors.join('; '));
  expect(parsed.document).toEqual(JSON.parse(raw)); expect(parsed.wholeFileDigest).toBe(wholeFileDigest(raw)); expect(parsed.warnings).toEqual([]);
  const tampered = JSON.parse(raw); tampered.history.baselines[0].coveredContent.context.title = 'tampered';
  expect(parseEngagementFile(JSON.stringify(tampered))).toMatchObject({ ok: false, errors: [expect.stringContaining('baseline bl_00000190 digest mismatch')] });
  const restamped = JSON.parse(raw); restamped.history.baselines[0].digest = 'e'.repeat(64);
  expect(parseEngagementFile(JSON.stringify(restamped)).ok).toBe(false);
  const trusted = JSON.parse(raw); trusted.history.acceptances = [{ id: 'acc_00000001', baselineId: 'bl_00000190', audience: 'external_review', audienceDigest: 'a'.repeat(64), actorRole: 'sponsor', actorRef: 'S', sourceRef: 's', recordedAt: T0, disposition: 'accepted', conditions: [], imported: false }];
  const imported = parseEngagementFile(JSON.stringify(trusted));
  if (imported.ok === false) throw new Error(imported.errors.join('; '));
  expect(imported.document.history.acceptances[0].imported).toBe(true); // foreign history is labeled imported
  expect(Object.isFrozen(imported.document.history.baselines[0].coveredContent)).toBe(true);
});
it('rejects contradictory imported acceptance dispositions and keeps historical conditions blocking readiness', () => {
  const { document, baseline } = freeze(syntheticEngagement(), { newId: p => `${p}_${hex(400)}`, now: () => T0 });
  const review = { id: 'acc_' + hex(401), baselineId: baseline.id, audience: 'external_review' as const, audienceDigest: 'a'.repeat(64), actorRole: 'sponsor', actorRef: 'S', sourceRef: 'email', recordedAt: T0, imported: true };
  const withCondition = structuredClone(document);
  withCondition.history.acceptances.push({ ...review, disposition: 'accepted', conditions: [{ id: 'cond_' + hex(402), statement: 'Confirm tolerance' }] });
  expect(parseEngagementFile(JSON.stringify(withCondition))).toMatchObject({ ok: false, errors: expect.arrayContaining([expect.stringContaining('conditions')]) });
  const withoutCondition = structuredClone(document);
  withoutCondition.history.acceptances.push({ ...review, disposition: 'accepted_with_conditions', conditions: [] });
  expect(parseEngagementFile(JSON.stringify(withoutCondition))).toMatchObject({ ok: false, errors: expect.arrayContaining([expect.stringContaining('conditions')]) });

  const history = structuredClone(document);
  history.history.acceptances.push({ ...review, disposition: 'accepted_with_conditions', conditions: [{ id: 'cond_' + hex(402), statement: 'Confirm tolerance' }] });
  history.history.acceptances.push({ ...review, id: 'acc_' + hex(403), disposition: 'accepted', conditions: [] });
  const parsed = parseEngagementFile(JSON.stringify(history));
  if (parsed.ok === false) throw new Error(parsed.errors.join('; '));
  expect(acceptanceState(parsed.document, baseline.id, () => review.audienceDigest)).toMatchObject({ unconditional: false, current: false, reason: 'conditional', acceptanceId: review.id });
});
it('counts identified attachments and acceptance conditions toward the imported-file record limit', () => {
  const original = normalizeV1(fixture());
  const withAttachment = syntheticEngagement();
  withAttachment.scope.constraints = Array.from({ length: 2000 - countIdentified(withAttachment) }, (_, i) => ({ id: `con_${hex(1000 + i)}`, status: 'active' as const, statement: 'c' }));
  withAttachment.attachments.push({ id: 'att_' + hex(1), kind: 'raw_v1_import', importedAt: T0, sha256: contentHash(original), document: original, findings: [] });
  expect(parseEngagementFile(serializeEngagement(withAttachment, T0))).toMatchObject({ ok: false, errors: expect.arrayContaining([expect.stringContaining('2000')]) });

  const base = freeze(syntheticEngagement(), { newId: p => `${p}_${hex(400)}`, now: () => T0 });
  const withConditions = structuredClone(base.document);
  withConditions.history.acceptances.push({ id: 'acc_' + hex(401), baselineId: base.baseline.id, audience: 'external_review', audienceDigest: 'a'.repeat(64), actorRole: 'sponsor', actorRef: 'S', sourceRef: 'email', recordedAt: T0, disposition: 'accepted_with_conditions', conditions: Array.from({ length: 2000 }, (_, i) => ({ id: 'cond_' + hex(1000 + i), statement: 'x' })), imported: true });
  expect(parseEngagementFile(serializeEngagement(withConditions, T0))).toMatchObject({ ok: false, errors: expect.arrayContaining([expect.stringContaining('2000')]) });
});
it('enforces the v1 row limit on parsed files by array length, including duplicate goals', () => {
  const doc = syntheticEngagement(); const goal = fixture().goals[0];
  const room = 2000 - countIdentified(doc);
  doc.technical.v1.goals = Array.from({ length: room }, (_, i) => ({ ...goal, id: `goal_${hex(10000 + i)}` }));
  expect(parseEngagementFile(serializeEngagement(doc, T0)).ok).toBe(true);
  doc.technical.v1.goals.push({ ...doc.technical.v1.goals[0] });
  expect(parseEngagementFile(serializeEngagement(doc, T0)))
    .toMatchObject({ ok: false, errors: expect.arrayContaining([expect.stringContaining('2000')]) });
});
it('validates every imported original against the v1 schema and its canonical v1 hash without restamping (Codex R9)', () => {
  const spec = normalizeV1(fixture()); const raw = JSON.parse(serializeEngagement(syntheticEngagement(), T0));
  const attach = (document: unknown, sha256: string) => ({ ...raw, attachments: [{ id: 'att_00000001', kind: 'raw_v1_import', importedAt: T0, sha256, document, findings: [] }] });
  const valid = parseEngagementFile(JSON.stringify(attach(spec, contentHash(spec))));
  if (valid.ok === false) throw new Error(valid.errors.join('; '));
  expect(Object.isFrozen(valid.document.attachments[0].document)).toBe(true);
  expect(() => { (valid.document.attachments[0].document as { metadata: { name: string } }).metadata.name = 'nudged'; }).toThrow(/not extensible|read only/);
  expect(parseEngagementFile(JSON.stringify(attach({ malformed: 'not a v1 blueprint' }, 'a'.repeat(64))))).toMatchObject({ ok: false, errors: [expect.stringContaining('not a valid v1 Blueprint original')] });
  expect(parseEngagementFile(JSON.stringify(attach(spec, 'b'.repeat(64))))).toMatchObject({ ok: false, errors: [expect.stringContaining('hash mismatch')] });
  const edited = structuredClone(spec); edited.metadata.name = 'edited original';
  expect(parseEngagementFile(JSON.stringify(attach(edited, contentHash(spec))))).toMatchObject({ ok: false, errors: [expect.stringContaining('hash mismatch')] });
});
it('rejects ambiguous or dangling history identity instead of repairing it (Codex R17)', () => {
  const d = { newId: (p: string) => `${p}_${hex(410)}`, now: () => T0 };
  const { document } = freeze(syntheticEngagement(), d); const raw = JSON.parse(serializeEngagement(document, T0));
  const duplicateBaseline = structuredClone(raw); const other = structuredClone(raw.history.baselines[0]); other.coveredContent.context.title = 'a different valid snapshot'; other.digest = digestCanonical(other.coveredContent); duplicateBaseline.history.baselines.push(other);
  expect(parseEngagementFile(JSON.stringify(duplicateBaseline))).toMatchObject({ ok: false, errors: expect.arrayContaining([expect.stringContaining('baseline: duplicate id')]) });
  const sameRef = structuredClone(raw); const second = structuredClone(raw.history.baselines[0]); second.id = 'bl_00000411'; sameRef.history.baselines.push(second);
  expect(parseEngagementFile(JSON.stringify(sameRef))).toMatchObject({ ok: false, errors: expect.arrayContaining([expect.stringContaining('baseline externalRef: duplicate id')]) });
  const dangling = structuredClone(raw); dangling.history.acceptances = [{ id: 'acc_00000001', baselineId: raw.history.baselines[0].id, audience: 'external_review', audienceDigest: 'a'.repeat(64), actorRole: 'x', actorRef: 'x', sourceRef: 'x', recordedAt: T0, disposition: 'accepted', conditions: [], imported: true, supersededById: 'acc_00000099' }];
  expect(parseEngagementFile(JSON.stringify(dangling))).toMatchObject({ ok: false, errors: [expect.stringContaining('supersededById references missing')] });
  const duplicateCondition = structuredClone(raw); duplicateCondition.history.acceptances = [{ id: 'acc_00000001', baselineId: raw.history.baselines[0].id, audience: 'external_review', audienceDigest: 'a'.repeat(64), actorRole: 'x', actorRef: 'x', sourceRef: 'x', recordedAt: T0, disposition: 'accepted_with_conditions', conditions: [{ id: 'cond_00000001', statement: 'a' }, { id: 'cond_00000001', statement: 'b' }], imported: true }];
  expect(parseEngagementFile(JSON.stringify(duplicateCondition))).toMatchObject({ ok: false, errors: [expect.stringContaining('acceptance condition: duplicate id')] });
});
it('dispatches formats explicitly and rejects envelopes, tutorial files and unknown JSON without trusting their flags', () => {
  expect(detectFileFormat(JSON.parse(serializeEngagement(syntheticEngagement(), T0)))).toBe('engagement');
  expect(detectFileFormat(fixture())).toBe('raw_v1');
  expect(detectFileFormat({ exportSchemaVersion: 1, exportedAt: T0, spec: fixture(), validation: { executable: true }, attestations: [], verification: {}, source: null })).toBe('export_envelope');
  expect(detectFileFormat({ version: 1, lesson: 'draft', drafts: [], completed: [], bookmarks: [] })).toBe('tutorial_progress');
  expect(detectFileFormat({ format: 'squire-engagement', engagementSchemaVersion: 2 })).toBe('unknown');
  expect(detectFileFormat([1])).toBe('unknown');
  expect(parseEngagementFile(JSON.stringify({ exportSchemaVersion: 1, validation: { executable: true } }))).toMatchObject({ ok: false, format: 'export_envelope' });
  expect(parseEngagementFile(JSON.stringify(fixture()))).toMatchObject({ ok: false, format: 'raw_v1', errors: [expect.stringContaining('raw v1 importer')] });
});
it('rejects oversized, deep, long-string, malformed and prototype-key inputs before schema or hashing work', () => {
  expect(parseEngagementFile('x'.repeat(MAX_DOCUMENT_BYTES + 1))).toMatchObject({ ok: false, errors: [expect.stringContaining('5 MiB')] });
  expect(parseEngagementFile('{')).toMatchObject({ ok: false, errors: [expect.stringContaining('JSON')] });
  let deep = '"leaf"'; for (let i = 0; i < MAX_JSON_DEPTH + 2; i++) deep = `{"c":${deep}}`;
  expect(parseEngagementFile(`{"format":"squire-engagement","engagementSchemaVersion":1,"x":${deep}}`)).toMatchObject({ ok: false, errors: [expect.stringContaining('depth')] });
  const doc = JSON.parse(serializeEngagement(syntheticEngagement(), T0)); doc.context.title = 'x'.repeat(20001);
  expect(parseEngagementFile(JSON.stringify(doc))).toMatchObject({ ok: false, errors: [expect.stringContaining('20000')] });
  expect(parseEngagementFile('{"format":"squire-engagement","engagementSchemaVersion":1,"__proto__":{"polluted":true}}').ok).toBe(false);
  expect(({} as Record<string, unknown>).polluted).toBeUndefined();
});
it('compares imports by engagement ID, revision and whole-file digest, never last-write-wins', () => {
  const current = syntheticEngagement(); const same = structuredClone(current);
  const compareWithoutMutation = (left: typeof current, right: typeof current, leftDigest: string, rightDigest: string) => {
    const leftBefore = JSON.stringify(left); const rightBefore = JSON.stringify(right);
    const result = compareEngagements(left, right, leftDigest, rightDigest);
    expect(JSON.stringify(left)).toBe(leftBefore); expect(JSON.stringify(right)).toBe(rightBefore);
    return result;
  };
  expect(compareWithoutMutation(current, same, wholeFileDigest(serializeEngagement(current, T0)), wholeFileDigest(serializeEngagement(same, T0)))).toMatchObject({ verdict: 'identical' });
  const historyOnly = structuredClone(current); historyOnly.history.acceptances.push({ id: 'acc_00000001', baselineId: 'bl_00000001', audience: 'external_review', audienceDigest: 'a'.repeat(64), actorRole: 'x', actorRef: 'x', sourceRef: 'x', recordedAt: T0, disposition: 'rejected', conditions: [], imported: true });
  expect(compareWithoutMutation(current, historyOnly, 'a'.repeat(64), 'b'.repeat(64))).toMatchObject({ verdict: 'conflict', differences: ['history.acceptances'] });
  const attachmentOnly = structuredClone(current); attachmentOnly.attachments.push({ id: 'att_00000001', kind: 'raw_v1_import', importedAt: T0, sha256: 'f'.repeat(64), document: {}, findings: [] });
  expect(compareWithoutMutation(current, attachmentOnly, 'a'.repeat(64), 'b'.repeat(64))).toMatchObject({ verdict: 'conflict', differences: ['attachments'] });
  const newer = structuredClone(current); newer.revision.number = 5; newer.context.purpose = 'newer';
  expect(compareWithoutMutation(current, newer, 'a'.repeat(64), 'b'.repeat(64))).toMatchObject({ verdict: 'newer', differences: ['context', 'revision'] });
  const other = structuredClone(current); other.engagementId = 'eng_00000099';
  expect(compareWithoutMutation(current, other, 'a'.repeat(64), 'b'.repeat(64))).toMatchObject({ verdict: 'different_engagement' });
});
it('associates every recorded baseline attachment injectively without restamping or repairing it', () => {
  const original = normalizeV1(fixture());
  const doc = syntheticEngagement();
  doc.attachments = [{ id: 'att_00000001', kind: 'raw_v1_import', importedAt: T0, sha256: contentHash(original), document: original, findings: importV1FindingsV1(original) }];
  const frozen = freeze(doc, { newId: p => `${p}_${hex(700)}`, now: () => T0 });
  const raw = JSON.parse(serializeEngagement(frozen.document, T0));
  expect(parseEngagementFile(JSON.stringify(raw)).ok).toBe(true);
  const forgedReport = structuredClone(raw); forgedReport.attachments[0].findings.push('forged finding');
  expect(parseEngagementFile(JSON.stringify(forgedReport)).ok).toBe(false);
  expect(verifyBaselineAttachments(raw.history.baselines[0], raw.attachments)).toEqual({ ok: true, errors: [] });
  const cases = [
    (d: typeof raw) => { d.attachments = []; },
    (d: typeof raw) => { d.attachments.push(structuredClone(d.attachments[0])); },
    (d: typeof raw) => { d.attachments[0].document.metadata.name = 'replaced valid original'; d.attachments[0].sha256 = contentHash(d.attachments[0].document); },
    (d: typeof raw) => { d.attachments[0].findings.push('forged finding'); },
    (d: typeof raw) => { d.attachments[0].kind = 'changed_kind'; },
    (d: typeof raw) => { const b = d.history.baselines[0]; b.coveredContent.attachmentDigests.push(structuredClone(b.coveredContent.attachmentDigests[0])); b.digest = digestCanonical(b.coveredContent); },
    (d: typeof raw) => { const b = d.history.baselines[0]; b.coveredContent.attachmentDigests[0].sha256 = 'a'.repeat(64); b.digest = digestCanonical(b.coveredContent); },
  ];
  for (const mutate of cases) {
    const tampered = structuredClone(raw); mutate(tampered); const before = JSON.stringify(tampered);
    expect(verifyBaselineAttachments(tampered.history.baselines[0], tampered.attachments).ok).toBe(false);
    expect(parseEngagementFile(before).ok).toBe(false);
    expect(JSON.stringify(tampered)).toBe(before);
  }
  const later = structuredClone(raw); later.attachments.push({ ...structuredClone(later.attachments[0]), id: 'att_00000002' });
  expect(parseEngagementFile(JSON.stringify(later)).ok).toBe(true);
  later.attachments[1].findings.push('forged later original report');
  expect(parseEngagementFile(JSON.stringify(later)).ok).toBe(false);
});
it('rejects duplicate and escaped-equivalent native JSON keys before values are lost', () => {
  const raw = JSON.stringify(syntheticEngagement());
  const duplicate = raw.replace('"revision":{', '"revision":{"number":999,');
  const escaped = raw.replace('"revision":{', '"revision":{"\\u006eumber":999,');
  expect(JSON.parse(duplicate).revision.number).toBe(1);
  expect(parseEngagementFile(duplicate)).toMatchObject({ok:false,errors:expect.arrayContaining([expect.stringContaining('duplicate JSON key')])});
  expect(parseEngagementFile(escaped)).toMatchObject({ok:false,errors:expect.arrayContaining([expect.stringContaining('duplicate JSON key')])});
  expect(parseEngagementFile(raw).ok).toBe(true);
  const forbidden = raw.replace('"transformations":[]', '"transformations":[{"__proto__":0}]');
  expect(parseEngagementFile(forbidden)).toMatchObject({ ok: false, errors: ['forbidden JSON prototype key'] });
});
it('preserves legacy native parse diagnostics for malformed syntax and an overlong value', () => {
  const malformed = '{"a'; let nativeMessage = '';
  try { JSON.parse(malformed); } catch (error) { nativeMessage = error instanceof Error ? error.message : String(error); }
  expect(parseEngagementFile(malformed)).toMatchObject({ ok: false, errors: [`not valid JSON: ${nativeMessage}`] });
  expect(parseEngagementFile(JSON.stringify({ a: 'x'.repeat(20001) }))).toMatchObject({ ok: false, errors: ['string at a exceeds 20000 characters'] });
  expect(parseEngagementFile('{"a":1,"a":')).toMatchObject({ ok: false, errors: ['duplicate JSON key'] });
});
it('fails closed if the legacy admission byte measurement is unavailable', () => {
  const spy = jest.spyOn(documentBounds, 'measureLegacySavedBytes').mockReturnValue({ status: 'invalid_or_traversal_limit', bytes: 0, visited: 0, maxChunkBytes: 0 });
  try { expect(parseEngagementFile(JSON.stringify(syntheticEngagement()))).toMatchObject({ ok: false, errors: expect.arrayContaining([expect.stringContaining('could not be measured')]) }); }
  finally { spy.mockRestore(); }
});
it('rejects excessive raw nesting before parsing the whole JSON document', () => {
  const raw = '{"x":' + '['.repeat(1000) + '0' + ']'.repeat(1000) + '}';
  const original = JSON.parse; let parsedWhole = false;
  const spy = jest.spyOn(JSON,'parse').mockImplementation((value, reviver) => { if (value === raw) {parsedWhole = true; throw new Error('whole parse should not run');} return original(value,reviver); });
  try { expect(parseEngagementFile(raw)).toMatchObject({ok:false,errors:expect.arrayContaining([expect.stringContaining('depth')])}); expect(parsedWhole).toBe(false); }
  finally { spy.mockRestore(); }
});
it('rejects depth after an overlong string without parsing the whole engagement input', () => {
  const raw = '{"a":"' + 'x'.repeat(MAX_STRING_CHARS + 1) + '","b":' + '['.repeat(MAX_JSON_DEPTH + 1) + '0' + ']'.repeat(MAX_JSON_DEPTH + 1) + '}';
  const spy = jest.spyOn(JSON, 'parse');
  try {
    const result = parseEngagementFile(raw);
    expect(spy.mock.calls.some(([value]) => value === raw)).toBe(false);
    expect(result).toMatchObject({ ok: false, errors: [`JSON depth exceeds ${MAX_JSON_DEPTH}`] });
  } finally { spy.mockRestore(); }
});
