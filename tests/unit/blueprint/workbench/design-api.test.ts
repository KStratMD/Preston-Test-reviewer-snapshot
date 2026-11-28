import { createWorkbenchApi } from '../../../../src/blueprint/workbench/api';
import { SessionStore, IDLE_MS, type Session } from '../../../../src/blueprint/workbench/sessions';
import { syntheticEngagement, T0 } from '../engagement/fixtures';
import { syntheticCatalog } from '../design/fixtures';
import { mappingDesignDigest } from '../../../../src/blueprint/engagement/readiness';
import { serializeEngagement } from '../../../../src/blueprint/engagement/serialize';
import { digestCanonical } from '../../../../src/blueprint/engagement/canonical';
import * as catalogModule from '../../../../src/blueprint/design/catalog';
import * as diagnosticModule from '../../../../src/blueprint/design/diagnostics';
import * as draftModule from '../../../../src/blueprint/design/goldenDrafts';
import * as reviewModule from '../../../../src/blueprint/design/testReview';
import * as bounds from '../../../../src/blueprint/engagement/documentBounds';
import * as transportModule from '../../../../src/blueprint/workbench/server';
import type { AuthoringDeps } from '../../../../src/blueprint/engagement/authoring';
import http from 'node:http';
import { z } from 'zod';
import { validateMappingSet } from '../../../../src/domain/mapping/MappingContract';
import { EngagementDocumentSchema } from '../../../../src/blueprint/engagement/document';
import { validateBindings } from '../../../../src/blueprint/design/binding';
import { validateReferences } from '../../../../src/blueprint/engagement/references';
import { projectTechnicalContract } from '../../../../src/blueprint/engagement/contract';
import { installNetworkGuard } from '../design/networkGuard';

let restoreNetwork:()=>void=()=>undefined;
beforeAll(()=>{restoreNetwork=installNetworkGuard({allowLoopback:false});});
afterAll(()=>{restoreNetwork();});

type Snapshot = { digest: string; generation: number };
type Envelope = { ok: boolean; session: { sessionId: string; revision: number }; snapshot: Snapshot; releaseGuard: string; releaseStateFingerprint: string; catalogGeneration: number; bindingsGeneration: number; cleanupToken?: string; document: ReturnType<typeof syntheticEngagement>; file?: { bytes: string; revision: number; digest: string; saveId: string }; analysisId?: string };
const value = (response: { body: unknown }) => response.body as Envelope;
const mappingId = 'map_00000001';
async function setup(options: { prepare?: (session:Session) => void } = {}) {
  let clock = 1_000_000; let serial = 100;
  const store = new SessionStore(() => clock);
  const authoring: AuthoringDeps = { now: () => T0, newId: prefix => `${prefix}_${(++serial).toString(16).padStart(8, '0')}` };
  const runner = { terminateFor: jest.fn(async (): Promise<void> => undefined), run: jest.fn(async (_id:string,_operation:string,_payload:unknown): Promise<unknown> => { throw Error('unexpected compute'); }) };
  if(options.prepare){const create=store.create.bind(store);jest.spyOn(store,'create').mockImplementationOnce(async document=>{const session=await create(document);if(session)options.prepare?.(session);return session;});}
  const api = createWorkbenchApi({ store, runner, authoring, now: () => T0 });
  const opened = await api.handle({ method: 'POST', path: '/api/workbench/sessions', body: { fileBase64: Buffer.from(serializeEngagement(syntheticEngagement(), T0)).toString('base64') } });
  expect(opened.status).toBe(200); const initial = value(opened); const id = initial.session.sessionId;
  const session = store.getLive(id); if (!session) throw Error('missing synthetic session');
  const read = async () => value(await api.handle({ method: 'GET', path: '/api/workbench/session', sessionId: id }));
  const send = (action: string, body: unknown, epoch = session.mutationEpoch, signal?: AbortSignal) => api.handle({ method: 'POST', path: `/api/workbench/session/${action}`, sessionId: id, mutationEpoch: epoch, body, signal });
  const tokens = (state: Envelope) => ({ expectedSnapshot: state.snapshot, expectedCatalogGeneration: state.catalogGeneration, expectedBindingsGeneration: state.bindingsGeneration });
  const load = async (encoded = Buffer.from(JSON.stringify(syntheticCatalog())).toString('base64')) => send('catalog/import', { ...tokens(await read()), fileBase64: encoded });
  return { api, store, session, id, initial, read, send, tokens, load, runner, authoring, advance: (ms: number) => { clock += ms; } };
}
type Host = Awaited<ReturnType<typeof setup>>;
type PassiveFinish = 'release-guard'|'cleanup-token'|'zero-count-fence';
async function assertPassiveRefusal(h:Host, action:string, code:string, finish:PassiveFinish, selectedMapping=mappingId):Promise<void> {
  const {onReclaim,...state}=h.session;const before=JSON.stringify(state),document=h.session.document,checks=h.session.technicalChecks,contract=h.session.contractValidation;
  const snapshot=h.initial.snapshot;h.advance(1000);
  // Start both before awaiting: the second request must cross the same queue
  // after a refusal, without a retry or a tracked read that invalidates cleanup.
  const refused=h.send(action,{expectedSnapshot:snapshot,...(action.endsWith('test-drafts')?{mappingId:selectedMapping}:{})});
  const nextAction=action.endsWith('test-drafts')?'design/diagnostics':'design/test-drafts';
  const next=h.send(nextAction,{expectedSnapshot:snapshot,...(nextAction.endsWith('test-drafts')?{mappingId:selectedMapping}:{})});
  expect(await refused).toEqual({status:422,body:{ok:false,code}});
  const progressed=await next;expect(progressed.status).toBe(200);
  expect(progressed.body).toMatchObject({snapshot,catalogGeneration:h.initial.catalogGeneration,bindingsGeneration:h.initial.bindingsGeneration});
  const {onReclaim:afterReclaim,...after}=h.session;
  expect(JSON.stringify(after)).toBe(before);expect(afterReclaim).toBe(onReclaim);
  expect(h.session.document).toBe(document);expect(h.session.technicalChecks).toBe(checks);expect(h.session.contractValidation).toBe(contract);
  // Distinct fresh-session variants observe all private wrapper invariants:
  // guard accepts the exact state fingerprint/version, cleanup accepts its exact
  // token, and the fence accepts only admittedMutations===activeOperations===0.
  if(finish==='release-guard')expect(await h.send('release',{expectedRelease:h.initial.releaseGuard})).toEqual({status:200,body:{ok:true,released:true}});
  else if(finish==='cleanup-token')expect(await h.send('release',{cleanupToken:h.initial.cleanupToken})).toEqual({status:200,body:{ok:true,released:true}});
  else expect(await h.send('recovery-fence',{fenceId:'f'.repeat(64)})).toEqual({status:200,body:{ok:true,mutationEpoch:1}});
}
const passiveFinishes:PassiveFinish[]=['release-guard','cleanup-token','zero-count-fence'];
it('reports bounded diagnostic traversal refusal and leaves the session usable', async () => {
  const h = await setup();
  jest.spyOn(diagnosticModule, 'diagnoseMappings').mockImplementationOnce(() => { throw new diagnosticModule.DiagnosticLimitError(); });
  await assertPassiveRefusal(h, 'design/diagnostics', 'design_diagnostic_work_limit', 'release-guard');
});
const actions = ['catalog/import', 'catalog/clear', 'catalog/bind', 'design/diagnostics', 'design/test-drafts', 'design/test-review'];
it('pure host tests trap external network', () => {
  expect(() => http.request('https://example.invalid')).toThrow('NETWORK_DENIED');
  expect(() => fetch('https://example.invalid')).toThrow('NETWORK_DENIED');
});
it.each(actions)('%s rejects strict-body primitive and unknown-key inputs', async action => {
  const h = await setup();
  for (const body of [null, false, [], 1, '', {}, { expectedSnapshot: h.initial.snapshot, check: {} }]) {
    expect(await h.send(action, body)).toMatchObject({ status: 400, body: { error: 'invalid_request' } });
  }
});
it('all six routes enforce snapshot, revision and host-owned generation comparison tokens', async () => {
  const h = await setup(); const state = await h.read();
  const bodies = [
    { ...h.tokens(state), fileBase64: '' }, h.tokens(state), { ...h.tokens(state), bindings: {} },
    { expectedSnapshot: state.snapshot }, { mappingId, expectedSnapshot: state.snapshot },
    { mappingId, reviewerRole: 'staff', statement: 'reviewed', expectedRevision: state.session.revision, expectedSnapshot: state.snapshot },
  ];
  for (let i = 0; i < actions.length; i++) {
    expect(await h.send(actions[i], { ...bodies[i], expectedSnapshot: { ...state.snapshot, generation: 1 } })).toMatchObject({ status: 409, body: { error: 'stale_snapshot' } });
  }
  expect(await h.send('catalog/clear', { ...h.tokens(state), expectedCatalogGeneration: 1 })).toMatchObject({ status: 409, body: { error: 'stale_catalog' } });
  expect(await h.send('catalog/clear', { ...h.tokens(state), expectedBindingsGeneration: 1 })).toMatchObject({ status: 409, body: { error: 'stale_bindings' } });
  expect(await h.send('design/test-review', { ...bodies[5], expectedRevision: 0 })).toMatchObject({ status: 409, body: { error: 'stale_revision' } });
  expect(await h.send('catalog/clear', { ...h.tokens(state), expectedCatalogGeneration: Number.MAX_SAFE_INTEGER + 1 })).toMatchObject({ status: 400 });
});
it('catalogs stay session-local, increment on identical import/no-op bind/clear and defeat ABA', async () => {
  const h = await setup(); const original = structuredClone(h.session.document); const checks = h.session.technicalChecks;
  let state = value(await h.load()); expect(state.catalogGeneration).toBe(1); expect(state.bindingsGeneration).toBe(1);
  expect(state.releaseStateFingerprint).not.toBe(h.initial.releaseStateFingerprint);
  const first = h.session.design?.catalogDigest; expect(first).toBeDefined();
  state = value(await h.load()); expect(state.catalogGeneration).toBe(2); expect(state.bindingsGeneration).toBe(2);
  const bindings = { obj_00000001: { systemKey: 'synthetic-source', objectKey: 'synthetic-order' } };
  state = value(await h.send('catalog/bind', { ...h.tokens(state), bindings }));
  expect(state.bindingsGeneration).toBe(3);
  state = value(await h.send('catalog/bind', { ...h.tokens(state), bindings })); expect(state.bindingsGeneration).toBe(4);
  state = value(await h.send('catalog/clear', h.tokens(state))); expect(state.catalogGeneration).toBe(3); expect(state.bindingsGeneration).toBe(5); expect(h.session.design).toBeUndefined();
  state = value(await h.send('catalog/clear', h.tokens(state))); expect(state.catalogGeneration).toBe(4); expect(state.bindingsGeneration).toBe(6);
  state = value(await h.load()); expect(h.session.design?.catalogDigest).toBe(first); expect(state.catalogGeneration).toBe(5);
  expect(h.session.document).toEqual(original); expect(h.session.technicalChecks).toBe(checks);
  expect(state.document).not.toHaveProperty('design'); expect(JSON.stringify(state.document)).not.toContain('synthetic-order-catalog');
  const saved = value(await h.send('save', { expectedSnapshot: state.snapshot })); expect(saved.file?.bytes).not.toContain('synthetic-order-catalog');
  const other = await setup(); expect(other.session.design).toBeUndefined(); expect(other.initial.catalogGeneration).toBe(0);
});
it('automatic binding drop advances only bindings generation on an ordinary retirement', async () => {
  const h = await setup(); let state = value(await h.load());
  state = value(await h.send('catalog/bind', { ...h.tokens(state), bindings: { obj_00000001: { systemKey: 'synthetic-source', objectKey: 'synthetic-order' } } }));
  const result = await h.send('edit', { expectedRevision: state.session.revision, expectedSnapshot: state.snapshot, edit: { op: 'retire_record', type: 'object', id: 'obj_00000001', reason: 'Synthetic retirement' } });
  expect(result.status).toBe(200); const after = value(result);
  expect(after.bindingsGeneration).toBe(state.bindingsGeneration + 1); expect(after.catalogGeneration).toBe(state.catalogGeneration);
  expect(h.session.design?.bindings).toEqual({}); expect(after.snapshot.generation).toBe(state.snapshot.generation);
});
it.each(['%%%%', 'Zg=', 'Zh==', 'Zg===', 'Zg==\n', Buffer.from([0xff]).toString('base64'), Buffer.from('{').toString('base64')])('rejects hostile catalog encoding/text before mutation: %s', async fileBase64 => {
  const h = await setup(); const before = h.session.design; const parse = jest.spyOn(catalogModule, 'parseCatalogText');
  const result = await h.load(fileBase64); expect(result).toMatchObject({ status: 422, body: { error: 'invalid_catalog' } });
  expect(h.session.design).toBe(before); expect(h.session.catalogGeneration).toBe(0);
  if (fileBase64 !== Buffer.from('{').toString('base64')) expect(parse).not.toHaveBeenCalled();
});
it('refuses decoded overflow before catalog parser and rejects unavailable bindings', async () => {
  const h = await setup(); const parse = jest.spyOn(catalogModule, 'parseCatalogText');
  expect(await h.load(Buffer.alloc(2097153, 32).toString('base64'))).toMatchObject({ status: 413, body: { error: 'catalog_too_large' } });
  expect(parse).not.toHaveBeenCalled();
  expect(await h.send('catalog/bind', { ...h.tokens(await h.read()), bindings: {} })).toMatchObject({ status: 422, body: { error: 'invalid_bindings' } });
  const state = value(await h.load()); expect(await h.send('catalog/bind', { ...h.tokens(state), bindings: { unknown: { systemKey: 'x', objectKey: 'y' } } })).toMatchObject({ status: 422, body: { error: 'invalid_bindings' } });
  expect(await h.send('catalog/bind', h.tokens(state))).toMatchObject({ status:400, body:{error:'invalid_request'} });
});
it('passive success and refusals have exact bounded bodies and preserve activity/guard/generations', async () => {
  const h = await setup(); const state = await h.read(); const { onReclaim: _beforeReclaim, onInvalidate: beforeInvalidate, ...data } = h.session; const before = structuredClone(data);
  h.advance(1000);
  for (const [action, member] of [['design/diagnostics', 'diagnostics'], ['design/test-drafts', 'drafts']]) {
    const response = await h.send(action, { expectedSnapshot: state.snapshot, ...(member === 'drafts' ? { mappingId } : {}) });
    expect(response.status).toBe(200);
    expect(Object.keys(response.body as object).sort()).toEqual(['ok', 'snapshot', 'catalogGeneration', 'bindingsGeneration', member, ...(member === 'diagnostics' ? ['omitted'] : [])].sort());
  }
  const { onReclaim: _afterReclaim, onInvalidate: afterInvalidate, ...after } = h.session; expect(after).toEqual(before); expect(afterInvalidate).toBe(beforeInvalidate);
  const current = await h.read(); expect(current.snapshot).toEqual(state.snapshot); expect(current.releaseStateFingerprint).toBe(state.releaseStateFingerprint);
  // The intervening GET accounts twice; passive requests account zero times.
  expect(current.releaseGuard).toBe(digestCanonical({ state: state.releaseStateFingerprint, version: 4 }));
});
it('passive precedence is shape, unknown active mapping, snapshot, computation', async () => {
  const h = await setup(); const draft = jest.spyOn(draftModule, 'draftGoldenInputs');
  expect(await h.send('design/test-drafts', { mappingId: 'missing', expectedSnapshot: { digest: '0'.repeat(64), generation: 0 } })).toEqual({ status: 404, body: { ok: false, error: 'unknown_mapping' } });
  expect(await h.send('design/test-drafts', { mappingId, expectedSnapshot: { digest: '0'.repeat(64), generation: 0 } })).toEqual({ status: 409, body: { ok: false, error: 'stale_snapshot' } });
  expect(draft).not.toHaveBeenCalled();
});
it.each(['draft_array_index_limit', 'draft_array_property_conflict', 'draft_array_size_limit', 'draft_path_depth_limit'] as const)('typed %s preserves every passive invariant and next queue progress', async code => {
  for(const finish of passiveFinishes){
    const h=await setup();jest.spyOn(draftModule,'draftGoldenInputs').mockImplementationOnce(()=>{throw new draftModule.GoldenDraftLimitError(code);});
    await assertPassiveRefusal(h,'design/test-drafts',code,finish);
  }
});
const unavailableFailures:[string,()=>unknown][]=[
  ['ZodError',()=>{const result=z.string().safeParse(0);if(result.success===true)throw Error('missing synthetic ZodError');return result.error;}],
  ['TypeError',()=>new TypeError('SYNTHETIC-PRIVATE-TYPE')],
  ['plain RangeError matching a limit message',()=>new RangeError('draft_array_index_limit.')],
  ['plain RangeError with private text',()=>new RangeError('SYNTHETIC-PRIVATE-PATH')],
  ['forged non-instance name/code',()=>Object.assign(new Error('SYNTHETIC-VALUE'),{code:'draft_array_index_limit',name:'GoldenDraftLimitError'})],
  ['plain forged code',()=>({code:'draft_array_size_limit'})],
  ['typed instance with out-of-set code',()=>{const error=new draftModule.GoldenDraftLimitError();Object.defineProperty(error,'code',{value:'forged_out_of_set_code'});return error;}],
];
it.each(unavailableFailures)('%s refuses without text leaks, preserves all passive invariants and next queue progress',async(name,failure)=>{
  for(const finish of passiveFinishes){const h=await setup(),fault=failure();if(name==='typed instance with out-of-set code')expect(fault).toBeInstanceOf(draftModule.GoldenDraftLimitError);jest.spyOn(draftModule,'draftGoldenInputs').mockImplementationOnce(()=>{throw fault;});await assertPassiveRefusal(h,'design/test-drafts','design_result_unavailable',finish);}
});
it('a diagnostics computation throw preserves every passive invariant and next queue progress',async()=>{
  for(const finish of passiveFinishes){const h=await setup();jest.spyOn(diagnosticModule,'diagnoseMappings').mockImplementationOnce(()=>{throw new TypeError('SYNTHETIC-DIAGNOSTIC-PRIVATE');});await assertPassiveRefusal(h,'design/diagnostics','design_result_unavailable',finish);}
});
it('an organic malformed host path refuses without relabeling and preserves every passive invariant',async()=>{
  for(const finish of passiveFinishes){
    const h=await setup({prepare:session=>{session.document.technical.mappings[0].fieldMappings[0].sourceField='[]';}});
    const draft=jest.spyOn(draftModule,'draftGoldenInputs');draft.mockClear();await assertPassiveRefusal(h,'design/test-drafts','design_result_unavailable',finish);expect(draft).toHaveBeenCalledTimes(1);
  }
});
it('bounds complete results, rejects accessor/proxy invariants, and leaves capacity-ten empty', async () => {
  const h = await setup(); const mock = jest.spyOn(diagnosticModule, 'diagnoseMappings');
  mock.mockReturnValueOnce({ diagnostics: [{ message: 'x'.repeat(2097152) }] as never, omitted: 0 });
  expect(await h.send('design/diagnostics', { expectedSnapshot: h.initial.snapshot })).toEqual({ status: 422, body: { ok: false, code: 'design_response_limit' } });
  const getter = jest.fn(() => 'unsafe');
  mock.mockReturnValueOnce(Object.defineProperty({ diagnostics: [] }, 'omitted', { get: getter, enumerable: true }) as never);
  // Envelope construction must not invoke returned result accessors.
  expect(await h.send('design/diagnostics', { expectedSnapshot: h.initial.snapshot })).toEqual({ status: 422, body: { ok: false, code: 'design_result_unavailable' } });
  expect(getter).not.toHaveBeenCalled();
  h.session.document.technical.mappings[0].goldenCases = Array.from({ length: 10 }, () => h.session.document.technical.mappings[0].goldenCases[0]);
  const state = await h.read(); expect(await h.send('design/test-drafts', { mappingId, expectedSnapshot: state.snapshot })).toMatchObject({ status: 200, body: { drafts: [] } });
});
it('review uses only current host checks, preserving exact checks and one ordinary revision', async () => {
  const h = await setup(); const body = { mappingId, reviewerRole: 'synthetic staff', statement: 'Reviewed synthetic cases', expectedRevision: h.session.document.revision.number, expectedSnapshot: h.initial.snapshot };
  expect(await h.send('design/test-review', { ...body, check: {} })).toMatchObject({ status: 400 });
  expect(await h.send('design/test-review', body)).toMatchObject({ status: 409, body: { error: 'check_missing' } });
  const check: Session['technicalChecks'][string] = { ok: true, issues: [], goldenPassed: 1, goldenTotal: 1, coveredDesignDigest: mappingDesignDigest(h.session.document.technical.mappings[0]) };
  const checks = h.session.technicalChecks = { [mappingId]: check }; const contract:Session['contractValidation'] = { ok: true, issues: [], reasons: [], coveredContractDigest:'0'.repeat(64) }; h.session.contractValidation=contract;
  const state = await h.read();
  const result = await h.send('design/test-review', { ...body, expectedSnapshot: state.snapshot }); expect(result.status).toBe(200);
  expect(h.session.technicalChecks).toBe(checks); expect(h.session.technicalChecks[mappingId]).toBe(check); expect(h.session.contractValidation).toBe(contract);
  expect(h.session.document.revision.number).toBe(body.expectedRevision + 1); expect(h.session.dirty).toBe(true);
  expect(value(result).snapshot.generation).toBe(state.snapshot.generation); expect(value(result).releaseGuard).toBeDefined();
  expect(value(result).releaseStateFingerprint).not.toBe(state.releaseStateFingerprint); expect(h.session.document.evidence.at(-1)?.sourceRef).toContain('blueprint-mapping-test-review:');
});
it('composes actual test-mappings evidence with review using the stored strict mapping digest',async()=>{
  const h=await setup({prepare:session=>{session.document.technical.objects[1].keyFields=['externalId'];}});
  expect(projectTechnicalContract(h.session.document).ok).toBe(true);
  const parsed=EngagementDocumentSchema.safeParse(h.session.document);if(parsed.success===false)throw Error('invalid stored synthetic document');
  const stored=h.session.document.technical.mappings[0],normalized=validateMappingSet(stored.fieldMappings);
  expect(normalized.ok).toBe(true);expect(parsed.data.technical.mappings[0]).toEqual(stored);expect(normalized.mappings).toEqual(stored.fieldMappings);
  h.runner.run.mockImplementation(async(_id,operation,payload)=>{
    if(operation==='test_mappings'){
      const submitted=(payload as {mappings:Pick<typeof stored,'id'|'fieldMappings'|'goldenCases'>[]}).mappings;
      return Object.fromEntries(submitted.map(mapping=>{const validated=validateMappingSet(mapping.fieldMappings);expect(validated.ok).toBe(true);return[mapping.id,{ok:true,issues:[] as string[],goldenPassed:mapping.goldenCases.length,goldenTotal:mapping.goldenCases.length,coveredDesignDigest:mappingDesignDigest({...mapping,fieldMappings:validated.ok?validated.mappings:mapping.fieldMappings})}];}));
    }
    expect(operation).toBe('validate_contract');return{ok:true,issues:[],reasons:[]};
  });
  const tested=await h.send('test-mappings',{mappingIds:[mappingId],expectedSnapshot:h.initial.snapshot});expect(tested.status).toBe(200);
  const check=h.session.technicalChecks[mappingId],checks=h.session.technicalChecks,contract=h.session.contractValidation;
  expect(check).toMatchObject({ok:true,coveredDesignDigest:mappingDesignDigest(stored)});
  expect(h.runner.run.mock.calls.map(call=>call[1])).toEqual(['test_mappings','validate_contract']);
  const before=value(tested),reviewed=await h.send('design/test-review',{mappingId,reviewerRole:'synthetic staff',statement:'Reviewed the host test result',expectedRevision:before.session.revision,expectedSnapshot:before.snapshot});
  expect(reviewed.status).toBe(200);expect(h.session.document.revision.number).toBe(before.session.revision+1);expect(h.session.technicalChecks).toBe(checks);expect(h.session.technicalChecks[mappingId]).toBe(check);expect(h.session.contractValidation).toBe(contract);
  expect(reviewModule.mappingTestReviewStatus(h.session.document,mappingId)).toBe('current');
});
it.each(['stale', 'failing', 'partial', 'nonapplicable', 'blank'] as const)('review refuses %s current check state precisely', async mode => {
  const h = await setup(); const mapping = h.session.document.technical.mappings[0];
  if (mode === 'nonapplicable') mapping.testsApplicability = 'not_applicable';
  h.session.technicalChecks[mappingId] = { ok: mode !== 'failing', issues: [], goldenPassed: mode === 'partial' ? 0 : 1, goldenTotal: 1, coveredDesignDigest: mode === 'stale' ? '0'.repeat(64) : mappingDesignDigest(mapping) };
  const state = await h.read(); const original = h.session.document;
  expect(await h.send('design/test-review', { mappingId, reviewerRole: mode === 'blank' ? ' ' : 'staff', statement: 'reviewed', expectedRevision: state.session.revision, expectedSnapshot: state.snapshot })).toMatchObject({ status: mode === 'stale' ? 409 : 422, body: { error: mode === 'stale' ? 'stale_check' : 'review_ineligible' } });
  expect(h.session.document).toBe(original);
});
it('review and edit obey existing evidence boundary and forged generic review is rejected', async () => {
  const h = await setup(); h.session.technicalChecks[mappingId] = { ok: true, issues: [], goldenPassed: 1, goldenTotal: 1, coveredDesignDigest: mappingDesignDigest(h.session.document.technical.mappings[0]) };
  let state = await h.read(); const edit = { op: 'set_context', patch: { title: 'Synthetic revised' } };
  expect(await h.send('edit', { expectedRevision: state.session.revision, expectedSnapshot: state.snapshot, edit })).toMatchObject({ status: 409, body: { error: 'evidence_present' } });
  state = await h.read(); expect(await h.send('clear-evidence', { expectedRelease: state.releaseGuard })).toMatchObject({ status: 200 });
  state = await h.read(); expect(await h.send('edit', { expectedRevision: state.session.revision, expectedSnapshot: state.snapshot, edit })).toMatchObject({ status: 200 });
  state = await h.read(); expect(await h.send('design/test-review', { mappingId, reviewerRole: 'staff', statement: 'reviewed', expectedRevision: state.session.revision, expectedSnapshot: state.snapshot })).toMatchObject({ status: 409, body: { error: 'check_missing' } });
  expect(await h.send('edit', { expectedRevision: state.session.revision, expectedSnapshot: state.snapshot, edit: { op: 'record_mapping_test_review', mappingId } })).toMatchObject({ status: 422 });
});
it.each(['byte_limit_exceeded', 'invalid_or_traversal_limit', 'oversized'] as const)('review premeasures the original and refuses %s without authoring', async mode => {
  const h = await setup(); const record = jest.spyOn(reviewModule, 'recordMappingTestReview');
  h.session.technicalChecks[mappingId] = { ok: true, issues: [], goldenPassed: 1, goldenTotal: 1, coveredDesignDigest: mappingDesignDigest(h.session.document.technical.mappings[0]) };
  jest.spyOn(bounds, 'measureSavedBytes').mockReturnValueOnce(mode === 'oversized' ? { status: 'ok', bytes: 5242881, visited:1, maxChunkBytes:1 } : { status: mode } as never);
  expect(await h.send('design/test-review', { mappingId, reviewerRole: 'staff', statement: 'reviewed', expectedRevision: h.session.document.revision.number, expectedSnapshot: h.initial.snapshot })).toMatchObject({ status: 422, body: { error: mode === 'byte_limit_exceeded' ? 'repair_original_too_large' : mode === 'oversized' ? 'repair_confirmation_required' : 'repair_measurement_unavailable' } });
  expect(record).not.toHaveBeenCalled();
});
it.each(['replacement', 'epoch', 'abort', 'expiry', 'sameIdSession', 'throw'] as const)('review never partially installs after reentrant %s', async mode => {
  const h = await setup(); const original = h.session.document; const controller = new AbortController();
  h.session.technicalChecks[mappingId] = { ok: true, issues: [], goldenPassed: 1, goldenTotal: 1, coveredDesignDigest: mappingDesignDigest(original.technical.mappings[0]) };
  const record = reviewModule.recordMappingTestReview;
  let replacement: Session | undefined;
  jest.spyOn(reviewModule, 'recordMappingTestReview').mockImplementationOnce((...args) => {
    const result = record(...args);
    if (mode === 'replacement') h.session.document = structuredClone(original);
    if (mode === 'epoch') h.session.mutationEpoch++;
    if (mode === 'abort') controller.abort();
    if (mode === 'expiry') h.advance(IDLE_MS);
    if (mode === 'sameIdSession') { replacement = { ...h.session, document: structuredClone(original) }; jest.spyOn(h.store, 'withLive').mockImplementation((session, action, activity) => session === h.session ? { ok: false } : SessionStore.prototype.withLive.call(h.store, session, action, activity) as never); }
    if (mode === 'throw') throw Error('SYNTHETIC-PRIVATE-FAULT');
    return result;
  });
  const response = await h.send('design/test-review', { mappingId, reviewerRole: 'staff', statement: 'reviewed', expectedRevision: original.revision.number, expectedSnapshot: h.initial.snapshot }, 0, controller.signal);
  expect(response.status).toBeGreaterThanOrEqual(400); expect(h.session.document.revision.number).toBe(original.revision.number); expect(h.session.document.evidence).toEqual(original.evidence); expect(replacement?.document.revision.number ?? original.revision.number).toBe(original.revision.number);
});
it('passive queued requests retain identity, epoch, abort and expiry fences', async () => {
  const h = await setup(); const originalGet = h.store.get.bind(h.store); let resume: (() => void) | undefined;
  jest.spyOn(h.store, 'get').mockImplementationOnce(async (id, activity) => { await new Promise<void>(resolve => { resume = resolve; }); return originalGet(id, activity); });
  const pending = h.send('design/diagnostics', { expectedSnapshot: h.initial.snapshot }); await Promise.resolve(); await Promise.resolve();
  h.session.mutationEpoch++; resume?.(); expect((await pending).status).toBeGreaterThanOrEqual(400);
  const aborted = new AbortController(); aborted.abort(); expect(await h.send('design/diagnostics', { expectedSnapshot: h.initial.snapshot }, h.session.mutationEpoch, aborted.signal)).toMatchObject({ status: 499 });
  h.advance(IDLE_MS); expect(await h.send('design/diagnostics', { expectedSnapshot: h.initial.snapshot })).toMatchObject({ status: 404 });
});
it('create/import/save never compute catalog diagnostics or drafts automatically', async () => {
  const parse = jest.spyOn(catalogModule, 'parseCatalogText'); const diagnose = jest.spyOn(diagnosticModule, 'diagnoseMappings'); const drafts = jest.spyOn(draftModule, 'draftGoldenInputs');
  const h = await setup(); await h.send('save', { expectedSnapshot: h.initial.snapshot });
  expect(parse).not.toHaveBeenCalled(); expect(diagnose).not.toHaveBeenCalled(); expect(drafts).not.toHaveBeenCalled(); expect(h.runner.run).not.toHaveBeenCalled();
});

it('passive requests preserve the fresh cleanup token and do not join admitted/active counts', async()=>{
  const h=await setup();
  expect(await h.send('design/diagnostics',{expectedSnapshot:h.initial.snapshot})).toMatchObject({status:200});
  expect(await h.send('design/test-drafts',{mappingId,expectedSnapshot:h.initial.snapshot})).toMatchObject({status:200});
  expect(await h.send('release',{cleanupToken:h.initial.cleanupToken})).toEqual({status:200,body:{ok:true,released:true}});
  const other=await setup(); const original=other.store.get.bind(other.store); let entered!:()=>void; let resume!:()=>void;
  const waiting=new Promise<void>(resolve=>{entered=resolve;}); const gate=new Promise<void>(resolve=>{resume=resolve;});
  jest.spyOn(other.store,'get').mockImplementationOnce(async(id,activity)=>{entered();await gate;return original(id,activity);});
  const passive=other.send('design/diagnostics',{expectedSnapshot:other.initial.snapshot}); await waiting;
  expect(await other.send('recovery-fence',{fenceId:'d'.repeat(64)})).toEqual({status:200,body:{ok:true,mutationEpoch:1}});
  resume(); expect(await passive).toMatchObject({status:404});
});
it('exact passive actions retain passive refusal accounting even for the wrong method',async()=>{
  const h=await setup();
  expect(await h.api.handle({method:'GET',path:'/api/workbench/session/design/diagnostics',sessionId:h.id})).toEqual({status:405,body:{ok:false,error:'method_not_allowed'}});
  expect(await h.send('release',{cleanupToken:h.initial.cleanupToken})).toMatchObject({status:200});
});
it.each(['save','release','clear-evidence','repair','analyze'] as const)('interleaved passive poll preserves a current %s guard and exact operation counts',async action=>{
  const h=await setup(); let state=h.initial; let body:unknown; let path:string=action;
  if(action==='save') {
    state=value(await h.send('save',{expectedSnapshot:state.snapshot})); const file=state.file;if(!file)throw Error('missing save');
    body={expectedSnapshot:state.snapshot,expectedRelease:state.releaseGuard,confirm:{revision:file.revision,digest:file.digest,saveId:file.saveId}};
  } else if(action==='release'||action==='clear-evidence') body={expectedRelease:state.releaseGuard};
  else if(action==='repair') {
    h.session.document.context.purpose='x'.repeat(10000);h.session.document.technical.v1.transformations=Array.from({length:262},()=> 'x'.repeat(20000));
    expect(Buffer.byteLength(serializeEngagement(h.session.document,T0))).toBeGreaterThan(5242880);state=await h.read(); path='edit';
    jest.spyOn(transportModule,'repairCredentialPredicate').mockReturnValue(()=>false);
    body={expectedRevision:state.session.revision,expectedSnapshot:state.snapshot,expectedRelease:state.releaseGuard,confirmRepair:true,expectedOldValueDigest:digestCanonical({path:'context.purpose',value:h.session.document.context.purpose}),edit:{op:'set_context',patch:{purpose:'Synthetic repaired'}}};
  } else {
    const encoded=Buffer.from(serializeEngagement(h.session.document,T0)).toString('base64');
    state=value(await h.send('import/analyze',{fileBase64:encoded,expectedSnapshot:state.snapshot}));path='import/analyze';
    body={fileBase64:encoded,expectedSnapshot:state.snapshot,expectedRelease:state.releaseGuard,priorAnalysisId:state.analysisId,confirmReplaceAnalysis:true};
  }
  const poll=h.send('design/diagnostics',{expectedSnapshot:state.snapshot});
  const operation=h.send(path,body); expect((await poll).status).toBe(200); expect(await operation).toMatchObject({status:200});
});
it('real catalog mutation invalidates a release guard while tracked refusals retain accounting',async()=>{
  const h=await setup(); const before=h.initial;
  expect((await h.load()).status).toBe(200);
  expect(await h.send('release',{expectedRelease:before.releaseGuard})).toMatchObject({status:409});
  const state=await h.read(); const refused=await h.send('catalog/clear',{...h.tokens(state),expectedCatalogGeneration:0});
  expect(refused).toMatchObject({status:409,body:{error:'stale_catalog',releaseStateFingerprint:state.releaseStateFingerprint}});
  expect((refused.body as {releaseGuard:string}).releaseGuard).not.toBe(state.releaseGuard);
});
it('catalog A to B to A advances tokens and dropping/replacing/releasing never persists the sidecar',async()=>{
  const h=await setup(); await h.load(); const first=h.session.design?.catalogDigest;
  const other=syntheticCatalog();other.catalogId='synthetic-catalog-B';
  await h.load(Buffer.from(JSON.stringify(other)).toString('base64')); expect(h.session.design?.catalogDigest).not.toBe(first);
  const state=value(await h.load());expect(h.session.design?.catalogDigest).toBe(first);expect(state.catalogGeneration).toBe(3);
  const replacement=structuredClone(h.session.document); replacement.context.title='Synthetic replacement';
  const analyzed=value(await h.send('import/analyze',{fileBase64:Buffer.from(serializeEngagement(replacement,T0)).toString('base64'),expectedSnapshot:state.snapshot}));
  const replaced=value(await h.send('import/apply',{mode:'replace',analysisId:analyzed.analysisId,expectedSnapshot:analyzed.snapshot,expectedRelease:analyzed.releaseGuard,confirmUnsaved:true}));
  expect(h.session.design).toBeUndefined();expect(replaced.snapshot.generation).toBe(state.snapshot.generation+1);expect(replaced.session.revision).toBe(state.session.revision);
  const loaded=value(await h.load());expect(loaded.catalogGeneration).toBeGreaterThan(state.catalogGeneration);
  expect(await h.send('release',{expectedRelease:loaded.releaseGuard})).toMatchObject({status:200});expect(h.session.design).toBeUndefined();
  const expiring=await setup();await expiring.load();expiring.advance(IDLE_MS);
  expect(await expiring.send('design/diagnostics',{expectedSnapshot:expiring.initial.snapshot})).toMatchObject({status:404});
  expect(expiring.session.design).toBeUndefined();await expiring.store.sweep();
});
it.each(['replace','epoch','abort','expiry'] as const)('catalog install rejects reentrant %s without changing catalog tokens',async mode=>{
  const h=await setup(); const parse=catalogModule.parseCatalogText; const controller=new AbortController();
  jest.spyOn(catalogModule,'parseCatalogText').mockImplementationOnce(text=>{const result=parse(text);if(mode==='replace')h.session.document=structuredClone(h.session.document);if(mode==='epoch')h.session.mutationEpoch++;if(mode==='abort')controller.abort();if(mode==='expiry')h.advance(IDLE_MS);return result;});
  const response=await h.send('catalog/import',{...h.tokens(h.initial),fileBase64:Buffer.from(JSON.stringify(syntheticCatalog())).toString('base64')},0,controller.signal);
  expect(response.status).toBeGreaterThanOrEqual(400);expect(h.session.design).toBeUndefined();expect(h.session.catalogGeneration).toBe(0);expect(h.session.bindingsGeneration).toBe(0);
});
it('review refuses bounded candidate/history failure without altering checks or original',async()=>{
  const h=await setup();const original=h.session.document;h.session.technicalChecks[mappingId]={ok:true,issues:[],goldenPassed:1,goldenTotal:1,coveredDesignDigest:mappingDesignDigest(original.technical.mappings[0])};const checks=h.session.technicalChecks;
  const record=reviewModule.recordMappingTestReview;
  jest.spyOn(reviewModule,'recordMappingTestReview').mockImplementationOnce((...args)=>{const result=record(...args);if(result.ok)result.document.technical.v1.transformations=Array.from({length:300},()=> 'x'.repeat(20000));return result;});
  expect(await h.send('design/test-review',{mappingId,reviewerRole:'staff',statement:'reviewed',expectedRevision:original.revision.number,expectedSnapshot:h.initial.snapshot})).toMatchObject({status:422,body:{error:'commit_failed'}});
  expect(h.session.document).toBe(original);expect(h.session.technicalChecks).toBe(checks);
});
it.each(passiveFinishes)('escape-expansion refusal preserves complete passive invariants and next queue progress: %s',async finish=>{
  const h=await setup({prepare:session=>{
    // Populate only the trusted test store's fresh Session before the API issues
    // its initial envelope/cleanup token. Tracked catalog operations would
    // legitimately invalidate that token before this passive-refusal control.
    const doc=session.document,mapping=doc.technical.mappings[0],path='\u0001'.repeat(256);
    doc.technical.mappings=Array.from({length:20},(_,i):typeof mapping=>({...mapping,id:`map_${i.toString(16).padStart(32,'0')}`,goldenCases:[],fieldMappings:Array.from({length:20},()=>({sourceField:path,targetField:path,transformationType:'direct' as const,isRequired:true}))}));
    const link=doc.links.find(link=>link.kind==='tested_by');if(!link)throw Error('missing synthetic link');link.to.id=doc.technical.mappings[0].id;
    const parsed=catalogModule.parseCatalogText(JSON.stringify(syntheticCatalog()));if(!parsed.ok)throw Error('invalid synthetic catalog');
    const bindings=validateBindings(doc,parsed.catalog,{obj_00000001:{systemKey:'synthetic-source',objectKey:'synthetic-order'},obj_00000002:{systemKey:'synthetic-source',objectKey:'synthetic-order'}});if(!bindings.ok)throw Error('invalid synthetic bindings');
    session.design={catalog:parsed.catalog,catalogDigest:parsed.digest,bindings:bindings.bindings,bindingsDigest:bindings.digest};session.catalogGeneration=1;session.bindingsGeneration=1;
  }});
  expect(EngagementDocumentSchema.safeParse(h.session.document).success).toBe(true);expect(validateReferences(h.session.document)).toEqual([]);expect(bounds.checkDocumentBounds(h.session.document)).toEqual([]);
  await assertPassiveRefusal(h,'design/diagnostics','design_response_limit',finish,h.session.document.technical.mappings[0].id);
});
it('opening a distinct child session does not transfer the parent catalog or reject the new identity',async()=>{
  const h=await setup();const state=value(await h.load()),parentDesign=h.session.design;
  const analyzed=value(await h.send('import/analyze',{expectedSnapshot:state.snapshot,fileBase64:Buffer.from(serializeEngagement(h.session.document,T0)).toString('base64')}));
  const result=await h.send('import/apply',{mode:'new_session',analysisId:analyzed.analysisId,expectedSnapshot:analyzed.snapshot,expectedRelease:analyzed.releaseGuard});
  expect(result).toMatchObject({status:200});const child=value(result);expect(child.session.sessionId).not.toBe(h.id);expect(child.catalogGeneration).toBe(0);expect(child.bindingsGeneration).toBe(0);
  expect(h.store.getLive(child.session.sessionId)?.design).toBeUndefined();expect(h.session.design).toBe(parentDesign);
});
it.each(['design/diagnostics','design/test-review'])('queued %s rejects another Session instance with the same ID and document revision',async action=>{
  const h=await setup(),replacement:Session={...h.session,document:structuredClone(h.session.document)};
  jest.spyOn(h.store,'get').mockResolvedValueOnce(replacement);const diagnose=jest.spyOn(diagnosticModule,'diagnoseMappings'),review=jest.spyOn(reviewModule,'recordMappingTestReview');
  const body=action==='design/diagnostics'?{expectedSnapshot:h.initial.snapshot}:{mappingId,reviewerRole:'staff',statement:'reviewed',expectedRevision:h.initial.session.revision,expectedSnapshot:h.initial.snapshot};
  expect(await h.send(action,body)).toMatchObject({status:404,body:{error:'unknown_session'}});expect(diagnose).not.toHaveBeenCalled();expect(review).not.toHaveBeenCalled();expect(replacement.document).toEqual(h.session.document);
  expect(await h.send('design/diagnostics',{expectedSnapshot:h.initial.snapshot})).toMatchObject({status:200});
});
