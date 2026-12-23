import { createWorkbenchApi } from '../../../../src/blueprint/workbench/api';
import { createWorkbenchAiHost } from '../../../../src/blueprint/workbench/aiHost';
import { createWorkbenchServer } from '../../../../src/blueprint/workbench/server';
import * as transportModule from '../../../../src/blueprint/workbench/server';
import { digestCanonical } from '../../../../src/blueprint/engagement/canonical';
import { SessionStore, IDLE_MS } from '../../../../src/blueprint/workbench/sessions';
import { ComputeError, ComputeRunner } from '../../../../src/blueprint/workbench/compute';
import { mappingDesignDigest } from '../../../../src/blueprint/engagement/readiness';
import { validateMappingSet } from '../../../../src/domain/mapping/MappingContract';
import { syntheticEngagement, hex, T0 } from '../engagement/fixtures';
import { freeze } from '../engagement/freeze';
import { fixture } from '../helpers';
import { parseEngagementFile, serializeEngagement, wholeFileDigest } from '../../../../src/blueprint/engagement/persistence';
import { buildStoredZip } from '../../../../src/blueprint/engagement/packages/custody';
import * as custody from '../../../../src/blueprint/engagement/packages/custody';
import { contentHash } from '../../../../src/blueprint/v1ContentHash';
import { SENTINELS, sentinelEngagement } from '../engagement/packages/sentinels';
import { verifyPackage } from '../../../../src/blueprint/engagement/packages/generate';
import * as packageGenerator from '../../../../src/blueprint/engagement/packages/generate';
import { audienceProjectionDigest, projectBaseline } from '../../../../src/blueprint/engagement/packages/projection';
import * as rawV1Import from '../../../../src/blueprint/engagement/interchange/v1Import';
import * as documentBounds from '../../../../src/blueprint/engagement/documentBounds';
import * as authoringModule from '../../../../src/blueprint/engagement/authoring';
import type { AuthoringDeps } from '../../../../src/blueprint/engagement/authoring';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

function setup() {
  let clock = 1_000_000; let serial = 0;
  const store = new SessionStore(() => clock);
  const authoring: AuthoringDeps = { newId: prefix => `${prefix}_${(++serial).toString(16).padStart(8, '0')}`, now: () => '2026-01-01T00:00:00.000Z' };
  const runner = { terminateFor: jest.fn(async () => undefined), run: jest.fn(async (_id:string, _operation:string, _payload:unknown):Promise<unknown> => {throw new Error('unexpected compute');}) };
  const api = createWorkbenchApi({ store, runner, authoring, now: () => '2026-01-01T00:00:00.000Z' });
  const create = () => api.handle({method:'POST',path:'/api/workbench/sessions',body:{create:{title:'Synthetic',customerRef:'synthetic',profile:'business_only',responsibleStaffRole:'staff'}}});
  return { api, store, runner, create, advance: (ms: number) => { clock += ms; } };
}
it('serves only the bundled question bank without session data and rejects writes', async () => {
  const {api,create}=setup(); await create();
  const result=await api.handle({method:'GET',path:'/api/workbench/question-bank'});
  expect(result).toEqual({status:200,body:{ok:true,questions:require('../../../../src/blueprint/schema/questionnaire').QUESTIONNAIRE}});
  expect(await api.handle({method:'POST',path:'/api/workbench/question-bank'})).toMatchObject({status:405});
});
it('requires authenticated transport for a well-formed repair request', async () => {
  const {api,create}=setup();
  const opened=await create();
  const state=opened.body as {session:{sessionId:string;revision:number};snapshot:unknown;releaseGuard:string};
  const result=await api.handle({method:'POST',path:'/api/workbench/session/edit',sessionId:state.session.sessionId,mutationEpoch:0,body:{expectedRevision:state.session.revision,expectedSnapshot:state.snapshot,expectedRelease:state.releaseGuard,edit:{op:'set_context',patch:{title:'Revised'}},confirmRepair:true,expectedOldValueDigest:'0'.repeat(64)}});
  expect(result).toMatchObject({status:403,body:{error:'repair_guarded_transport_required'}});
});
it('refuses an oversized directly stored document without native admission', async () => {
  const {api,store}=setup();const doc=syntheticEngagement();doc.context.purpose='x'.repeat(10000);doc.technical.v1.transformations=Array.from({length:263},()=> 'x'.repeat(20000));
  const session=await store.create(doc);if(!session)throw new Error('missing');
  expect(Buffer.byteLength(serializeEngagement(doc,'2000-01-01T00:00:00.000Z'))).toBeGreaterThan(5*1024*1024);
  const viewed=await api.handle({method:'GET',path:'/api/workbench/session',sessionId:session.id});
  const state=viewed.body as {snapshot:unknown;releaseGuard:string};const before=structuredClone(session.document);const dirty=session.dirty;
  const brand=jest.spyOn(transportModule,'repairCredentialPredicate').mockReturnValue(()=>false);const apply=jest.spyOn(authoringModule,'applyEdit');
  try {
    const result=await api.handle({method:'POST',path:'/api/workbench/session/edit',sessionId:session.id,mutationEpoch:0,body:{expectedRevision:doc.revision.number,expectedSnapshot:state.snapshot,expectedRelease:state.releaseGuard,confirmRepair:true,expectedOldValueDigest:digestCanonical({path:'context.purpose',value:doc.context.purpose}),edit:{op:'set_context',patch:{purpose:'short'}}}});
    expect(result.status).toBe(422);expect(result.body.error).toBe('repair_measurement_unavailable');expect(apply).not.toHaveBeenCalled();expect(session.document).toEqual(before);expect(session.dirty).toBe(dirty);
  } finally {brand.mockRestore();apply.mockRestore();}
});
it('repairs an admitted native document whose saved representation exceeds 5 MiB', async () => {
  const {api,store}=setup(); const doc=syntheticEngagement(); const limit=5*1024*1024;
  doc.context.purpose='"'.repeat(10000);
  doc.technical.v1.transformations=Array.from({length:130},()=> '"'.repeat(20000));
  const remainder=limit-Buffer.byteLength(JSON.stringify(doc))-3;
  expect(remainder).toBeGreaterThan(0); expect(remainder).toBeLessThanOrEqual(40000);
  doc.technical.v1.transformations.push('"'.repeat(Math.floor(remainder/2))+(remainder%2?'x':''));
  const raw=JSON.stringify(doc); expect(Buffer.byteLength(raw)).toBe(limit);
  const measured=Buffer.byteLength(serializeEngagement(doc,'2000-01-01T00:00:00.000Z'));
  expect(measured).toBeGreaterThan(limit); expect(measured).toBeLessThanOrEqual(2*limit);
  const opened=await api.handle({method:'POST',path:'/api/workbench/sessions',body:{fileBase64:Buffer.from(raw).toString('base64')}});
  expect(opened.status).toBe(200);
  const state=opened.body as {session:{sessionId:string;revision:number};snapshot:unknown;releaseGuard:string};
  const id=state.session.sessionId; const session=await store.get(id,false); if(!session) throw new Error('missing session');
  const before=structuredClone(session.document); const brand=jest.spyOn(transportModule,'repairCredentialPredicate').mockReturnValue(()=>false);
  try {
    const repaired=await api.handle({method:'POST',path:'/api/workbench/session/edit',sessionId:id,mutationEpoch:0,body:{expectedRevision:state.session.revision,expectedSnapshot:state.snapshot,expectedRelease:state.releaseGuard,confirmRepair:true,expectedOldValueDigest:digestCanonical({path:'context.purpose',value:before.context.purpose}),edit:{op:'set_context',patch:{purpose:'Short synthetic purpose'}}}});
    expect(repaired.status).toBe(200);
    expect(session.document.context.purpose).toBe('Short synthetic purpose');
    expect(session.document.revision.number).toBe(before.revision.number+1);
    expect({...session.document,context:{...session.document.context,purpose:before.context.purpose},revision:before.revision}).toEqual(before);
    const saved=await api.handle({method:'POST',path:'/api/workbench/session/save',sessionId:id,mutationEpoch:0,body:{expectedSnapshot:(repaired.body as {snapshot:unknown}).snapshot}});
    expect(saved.status).toBe(200);
    expect(Buffer.byteLength((saved.body as {file:{bytes:string}}).file.bytes)).toBeLessThanOrEqual(limit);
  } finally {brand.mockRestore();}
},30000);
it.each([['x'.repeat(20000),403,'repair_guarded_transport_required'],['x'.repeat(20001),422,'repair_field_too_long'],['😀'.repeat(10000),403,'repair_guarded_transport_required'],['😀'.repeat(10001),422,'repair_field_too_long']] as const)('checks a repair field length boundary before guards',async (value,status,code)=>{
  const {api,create}=setup(); const opened=await create();
  const state=opened.body as {session:{sessionId:string;revision:number};snapshot:unknown;releaseGuard:string};
  const result=await api.handle({method:'POST',path:'/api/workbench/session/edit',sessionId:state.session.sessionId,mutationEpoch:0,body:{expectedRevision:state.session.revision,expectedSnapshot:state.snapshot,expectedRelease:state.releaseGuard,edit:{op:'set_context',patch:{title:value}},confirmRepair:true,expectedOldValueDigest:'0'.repeat(64)}});
  expect(result).toMatchObject({status,body:{error:code}});
});
it('enforces repair guards in order and preserves the original document', async () => {
  const {api,store,create}=setup(); const opened=await create();
  const state=opened.body as {session:{sessionId:string;revision:number};snapshot:unknown;releaseGuard:string};
  const id=state.session.sessionId; const session=await store.get(id,false); if (!session) throw new Error('missing session');
  const credential='SYNTHETIC-LAUNCH-CREDENTIAL';
  const brand=jest.spyOn(transportModule,'repairCredentialPredicate').mockReturnValue(value=>value.includes(credential));
  const base={expectedRevision:state.session.revision,expectedSnapshot:state.snapshot,expectedRelease:state.releaseGuard,edit:{op:'set_context',patch:{title:'New'}},confirmRepair:true,expectedOldValueDigest:digestCanonical({path:'context.title',value:session.document.context.title})};
  const send=async (overrides:Record<string,unknown>)=>{const current=await api.handle({method:'GET',path:'/api/workbench/session',sessionId:id}); return api.handle({method:'POST',path:'/api/workbench/session/edit',sessionId:id,mutationEpoch:0,body:{...base,expectedRelease:(current.body as {releaseGuard:string}).releaseGuard,...overrides}});};
  const before=structuredClone(session.document);
  try {
    expect(await send({confirmRepair:'yes'})).toMatchObject({status:422,body:{error:'invalid_edit'}});
    expect(await send({edit:{op:'set_context',patch:{title:'x',purpose:'y'}}})).toMatchObject({status:422,body:{error:'repair_operation_not_allowed'}});
    expect(await send({edit:{op:'set_context',patch:{title:credential+'x'.repeat(20001-credential.length)}}})).toMatchObject({status:422,body:{error:'repair_field_too_long'}});
    expect(await send({expectedRelease:'invalid',edit:{op:'set_context',patch:{title:credential}}})).toMatchObject({status:422,body:{error:'invalid_edit'}});
    expect(await send({confirmRepair:false})).toMatchObject({status:422,body:{error:'repair_confirmation_required'}});
    expect(await send({expectedOldValueDigest:'bad'})).toMatchObject({status:422,body:{error:'repair_digest_required'}});
    expect(await send({expectedRelease:'0'.repeat(64),edit:{op:'set_context',patch:{title:credential}}})).toMatchObject({status:409,body:{error:'session_changed'}});
    expect(await send({edit:{op:'set_context',patch:{title:credential}},expectedOldValueDigest:'0'.repeat(64)})).toMatchObject({status:422,body:{error:'repair_credential_literal'}});
    expect(await send({edit:{op:'set_context',patch:{title:id}}})).toMatchObject({status:422,body:{error:'repair_credential_literal'}});
    expect(await send({edit:{op:'set_context',patch:{title:'\ud800'}}})).toMatchObject({status:422,body:{error:'repair_lone_surrogate'}});
    expect(await send({expectedOldValueDigest:'0'.repeat(64)})).toMatchObject({status:409,body:{error:'repair_field_changed'}});
    expect(await send({})).toMatchObject({status:422,body:{error:'repair_not_needed'}});
    expect(session.document).toEqual(before);
  } finally {brand.mockRestore();}
});
it('refuses repair when another admitted mutation is in flight', async () => {
  const {api,create}=setup(); const opened=await create(); const state=opened.body as {session:{sessionId:string;revision:number};snapshot:unknown;releaseGuard:string};
  const id=state.session.sessionId; const brand=jest.spyOn(transportModule,'repairCredentialPredicate').mockReturnValue(()=>false);
  let other:Promise<unknown>|undefined; const measure=documentBounds.measureSavedBytes;
  const spy=jest.spyOn(documentBounds,'measureSavedBytes').mockImplementationOnce((...args)=>{other=api.handle({method:'POST',path:'/api/workbench/session/clear-evidence',sessionId:id,mutationEpoch:0,body:{expectedRelease:state.releaseGuard}});return measure(...args);});
  try {
    const response=await api.handle({method:'POST',path:'/api/workbench/session/edit',sessionId:id,mutationEpoch:0,body:{expectedRevision:state.session.revision,expectedSnapshot:state.snapshot,expectedRelease:state.releaseGuard,edit:{op:'set_context',patch:{title:'New'}},confirmRepair:true,expectedOldValueDigest:digestCanonical({path:'context.title',value:'Synthetic'})}});
    expect(response).toMatchObject({status:409,body:{error:'repair_in_flight'}}); await other;
  } finally {spy.mockRestore();brand.mockRestore();}
});
it('refuses repair with evidence or a pending save', async () => {
  const {api,store,create}=setup(); const opened=await create(); const id=(opened.body as {session:{sessionId:string}}).session.sessionId;
  const session=await store.get(id,false); if (!session) throw new Error('missing session');
  const brand=jest.spyOn(transportModule,'repairCredentialPredicate').mockReturnValue(()=>false);
  const send=async()=>{const current=await api.handle({method:'GET',path:'/api/workbench/session',sessionId:id});const state=current.body as {snapshot:unknown;releaseGuard:string};return api.handle({method:'POST',path:'/api/workbench/session/edit',sessionId:id,mutationEpoch:0,body:{expectedRevision:session.document.revision.number,expectedSnapshot:state.snapshot,expectedRelease:state.releaseGuard,edit:{op:'set_context',patch:{title:'New'}},confirmRepair:true,expectedOldValueDigest:digestCanonical({path:'context.title',value:session.document.context.title})}});};
  try {
    session.contractValidation={ok:true,issues:[],reasons:[],coveredContractDigest:'0'.repeat(64)};
    expect(await send()).toMatchObject({status:409,body:{error:'repair_blocker_present'}});
    session.contractValidation=undefined;
    const current=await api.handle({method:'GET',path:'/api/workbench/session',sessionId:id});
    const saved=await api.handle({method:'POST',path:'/api/workbench/session/save',sessionId:id,mutationEpoch:0,body:{expectedSnapshot:(current.body as {snapshot:unknown}).snapshot}}); expect(saved.status).toBe(200);
    expect(await send()).toMatchObject({status:409,body:{error:'repair_blocker_present'}});
  } finally {brand.mockRestore();}
});
it('refuses a missing original repair field after a current guard', async () => {
  const {api,store,create}=setup(); const opened=await create(); const id=(opened.body as {session:{sessionId:string}}).session.sessionId;
  const session=await store.get(id,false); if (!session) throw new Error('missing session');
  (session.document.context as unknown as Record<string,unknown>).title=null;
  const current=await api.handle({method:'GET',path:'/api/workbench/session',sessionId:id}); const state=current.body as {snapshot:unknown;releaseGuard:string};
  const brand=jest.spyOn(transportModule,'repairCredentialPredicate').mockReturnValue(()=>false);
  try { expect(await api.handle({method:'POST',path:'/api/workbench/session/edit',sessionId:id,mutationEpoch:0,body:{expectedRevision:session.document.revision.number,expectedSnapshot:state.snapshot,expectedRelease:state.releaseGuard,edit:{op:'set_context',patch:{title:'New'}},confirmRepair:true,expectedOldValueDigest:'0'.repeat(64)}})).toMatchObject({status:422,body:{error:'repair_original_field_invalid'}}); }
  finally {brand.mockRestore();}
});
it('rechecks the measured original before committing a repair result', async () => {
  const {api,store,create}=setup(); const opened=await create(); const state=opened.body as {session:{sessionId:string;revision:number};snapshot:unknown;releaseGuard:string};
  const id=state.session.sessionId; const session=await store.get(id,false); if (!session) throw new Error('missing session');
  const replacement=structuredClone(session.document); const candidate=structuredClone(session.document); candidate.context.title='Candidate';
  const brand=jest.spyOn(transportModule,'repairCredentialPredicate').mockReturnValue(()=>false);
  const apply=jest.spyOn(authoringModule,'applyEdit').mockImplementationOnce(()=>{session.document=replacement;return {ok:true,document:candidate};});
  try {
    const result=await api.handle({method:'POST',path:'/api/workbench/session/edit',sessionId:id,mutationEpoch:0,body:{expectedRevision:state.session.revision,expectedSnapshot:state.snapshot,expectedRelease:state.releaseGuard,edit:{op:'set_context',patch:{title:'Candidate'}},confirmRepair:true,expectedOldValueDigest:digestCanonical({path:'context.title',value:'Synthetic'})}});
    expect(result).toMatchObject({status:409,body:{error:'session_changed'}}); expect(session.document).toBe(replacement);
  } finally {apply.mockRestore();brand.mockRestore();}
});
const body = (response: {body: unknown}) => response.body as { ok: boolean; session?: { sessionId: string; revision: number; dirty: boolean }; document?: { context: { title: string }; revision: {number:number} }; file?: { bytes: string; digest: string; revision: number } };
const saveIds=new WeakMap<object,Map<string,string>>();
const analyses=new WeakMap<object,Map<string,{analysisId:string;snapshot:unknown}>>();
const request = async (api: ReturnType<typeof createWorkbenchApi>, sessionId: string | undefined, action = '', input?: unknown) => {
  let body=input as Record<string,unknown> | undefined; let readBody:Record<string,unknown>|undefined;
  if (sessionId && ['baseline','acceptance','packages','save','import/analyze','test-mappings','keep-working'].includes(action) && body && !Object.hasOwn(body,'expectedSnapshot')) {const read=await api.handle({method:'GET',path:'/api/workbench/session',sessionId});readBody=read.body as Record<string,unknown>;body={...body,expectedSnapshot:readBody.snapshot};}
  if (sessionId && action === 'import/analyze' && body && !Object.hasOwn(body,'priorAnalysisId')) {const prior=analyses.get(api)?.get(sessionId);if(prior){if(!readBody)readBody=(await api.handle({method:'GET',path:'/api/workbench/session',sessionId})).body as Record<string,unknown>;body={...body,priorAnalysisId:prior.analysisId,expectedRelease:readBody.releaseGuard,confirmReplaceAnalysis:true};}}
  if (sessionId && action === 'import/apply' && body && !Object.hasOwn(body,'analysisId')) {const prior=analyses.get(api)?.get(sessionId);if(prior)body={...body,analysisId:prior.analysisId,expectedSnapshot:prior.snapshot};}
  if(sessionId && action === 'save' && body) {const id=saveIds.get(api)?.get(sessionId) ?? '0'.repeat(64);if ('cancel' in body && !('saveId' in body)) body={...body,saveId:id};if ('confirm' in body && typeof body.confirm === 'object' && body.confirm !== null && !('saveId' in body.confirm)) body={...body,confirm:{...body.confirm,saveId:id}};}
  if(sessionId && body && (action==='import/apply' || (action==='save' && ('cancel' in body || 'confirm' in body))) && !Object.hasOwn(body,'expectedRelease')) {if(!readBody)readBody=(await api.handle({method:'GET',path:'/api/workbench/session',sessionId})).body as Record<string,unknown>;body={...body,expectedRelease:readBody.releaseGuard ?? '0'.repeat(64)};}
  const response=await api.handle({mutationEpoch:0, method: action ? 'POST':'GET', path:`/api/workbench/session${action ? '/' + action : ''}`, sessionId, body });
  if (sessionId && action === 'import/analyze' && response.status===200) {const value=response.body as {analysisId:string;snapshot:unknown};let map=analyses.get(api);if(!map){map=new Map();analyses.set(api,map);}map.set(sessionId,{analysisId:value.analysisId,snapshot:value.snapshot});}
  if (sessionId && action === 'import/apply' && response.status===200) analyses.get(api)?.delete(sessionId);
  if(sessionId && action === 'save' && response.status === 200 && (response.body as {file?:{saveId:string}}).file) {let ids=saveIds.get(api);if(!ids){ids=new Map();saveIds.set(api,ids);}ids.set(sessionId,(response.body as {file:{saveId:string}}).file.saveId);}
  return response;
};


const editRequest = async (api: ReturnType<typeof createWorkbenchApi>, id: string, input: {expectedRevision:number;edit:unknown}) => {const current=await request(api,id);return request(api,id,'edit',{...input,expectedSnapshot:(current.body as {snapshot:unknown}).snapshot});};
it('returns a typed refusal when evidence has live references', async () => {
  const {api,store}=setup(); const doc=syntheticEngagement();
  doc.links.push({id:'lnk_00000001',kind:'evidenced_by',from:{type:'requirement',id:'req_00000001'},to:{type:'evidence',id:'ev_00000001'}});
  const session=await store.create(doc); if (!session) throw new Error('missing session');
  const before=structuredClone(session.document);
  const result=await editRequest(api,session.id,{expectedRevision:doc.revision.number,edit:{op:'delete_record',type:'evidence',id:'ev_00000001'}});
  expect(result).toMatchObject({status:422,body:{error:'evidence_referenced'}}); expect(session.document).toEqual(before);
});
it.each([
  ['byte_limit_exceeded','repair_original_too_large'],
  ['invalid_or_traversal_limit','repair_measurement_unavailable'],
] as const)('refuses %s original measurement before snapshot and edit checks', async (status,code) => {
  const {api,store,create}=setup(); const id=body(await create()).session!.sessionId; const session=await store.get(id,false); if(!session) throw new Error('missing');
  const before=structuredClone(session.document); const spy=jest.spyOn(documentBounds,'measureSavedBytes').mockReturnValue({status,bytes:0,visited:0,maxChunkBytes:0});
  try {const result=await request(api,id,'edit',{expectedRevision:1,edit:{op:'unsupported'}}); expect(result).toMatchObject({status:422,body:{error:code}}); expect(session.document).toEqual(before);} finally {spy.mockRestore();}
});
it('maps normal policy codes without inspecting messages', async () => {
  const {api,create}=setup(); const id=body(await create()).session!.sessionId;
  const spy=jest.spyOn(authoringModule,'applyEdit');
  try {
    for (const [code,status] of [['stale_revision',409],['document_too_large',422],['repair_measurement_unavailable',422],['rejected',422]] as const) {
      spy.mockReturnValueOnce({ok:false,code,message:'unrelated diagnostic',currentRevision:1});
      expect(await editRequest(api,id,{expectedRevision:1,edit:{op:'set_context',patch:{title:'Test'}}})).toMatchObject({status,body:{error:code}});
      expect(spy).toHaveBeenLastCalledWith(expect.anything(),1,expect.anything(),expect.anything(),{mode:'normal'});
    }
  } finally {spy.mockRestore();}
});
it.each(['replace','new_session'] as const)('refuses %s when native import admission provenance is lost', async mode => {
  const {api,store,create}=setup(); const id=body(await create()).session!.sessionId; const session=await store.get(id,false); if(!session) throw new Error('missing');
  const before=structuredClone(session.document); const raw=JSON.stringify(syntheticEngagement());
  expect((await request(api,id,'import/analyze',{fileBase64:Buffer.from(raw).toString('base64')})).status).toBe(200);
  if (!session.pendingImport) throw new Error('missing pending import');
  session.pendingImport={...session.pendingImport};
  expect(await request(api,id,'import/apply',{mode,confirmUnsaved:true})).toMatchObject({status:422,body:{error:'repair_measurement_unavailable'}});
  expect(session.document).toEqual(before); expect(store.size).toBe(1);
});
it('refuses an edit when the session expires during original measurement', async () => {
  const {api,store,create,advance}=setup(); const id=body(await create()).session!.sessionId; const session=await store.get(id,false); if(!session) throw new Error('missing');
  const before=structuredClone(session.document); const original=documentBounds.measureSavedBytes;
  const spy=jest.spyOn(documentBounds,'measureSavedBytes').mockImplementation((...args)=>{const result=original(...args); advance(IDLE_MS); return result;});
  try {expect(await editRequest(api,id,{expectedRevision:1,edit:{op:'set_context',patch:{title:'Late'}}})).toMatchObject({status:409,body:{error:'session_changed'}}); expect(session.document).toEqual(before);} finally {spy.mockRestore();}
});
it('records baseline and acceptance at the expected revision and reports distinct readiness stages', async () => {
  const {api,store,create} = setup(); const id = body(await create()).session!.sessionId; const session = await store.get(id,false); if (!session) throw new Error('missing');
  session.document = sentinelEngagement(); const before = structuredClone(session.document);
  expect((await request(api,id,'baseline',{expectedRevision:0})).status).toBe(409); expect(session.document).toEqual(before);
  const baselineResponse = await request(api,id,'baseline',{expectedRevision:1}); expect(baselineResponse.status).toBe(200);
  const baseline = session.document.history.baselines[0]; expect(Object.isFrozen(baseline.coveredContent)).toBe(true);
  const input = {expectedRevision:2,baselineId:baseline.id,audience:'external_review',actorRole:'sponsor',actorRef:'SYNTHETIC-PRIVATE-ACTOR',sourceRef:'SYNTHETIC-PRIVATE-SOURCE',disposition:'accepted',conditions:[]};
  expect((await request(api,id,'acceptance',{...input,audienceDigest:'a'.repeat(64)})).status).toBe(422);
  expect(session.document.history.acceptances).toHaveLength(0);
  const accepted = await request(api,id,'acceptance',input); expect(accepted.status).toBe(200);
  expect(session.document.history.acceptances[0].audienceDigest).toBe(audienceProjectionDigest(projectBaseline(baseline,'external_review')));
  expect(accepted.body).toMatchObject({readiness:{stages:{scope_acceptance_recorded:{status:'met'},platform_preparation:{status:'unavailable'}}}});
  expect(session.document.revision.number).toBe(3);
});
it('does not promote stale synthetic mapping evidence into technical readiness', async () => {
  const {api,store,create} = setup(); const id = body(await create()).session!.sessionId; const session = await store.get(id,false); if (!session) throw new Error('missing');
  const doc = syntheticEngagement(); doc.technical.objects[1].keyFields = ['externalId']; session.document = doc;
  const mappingId = doc.technical.mappings[0].id;
  session.technicalChecks = {[mappingId]:{ok:true,issues:[],goldenPassed:1,goldenTotal:1,coveredDesignDigest:'0'.repeat(64)}};
  const result = await request(api,id); const readiness = (result.body as {readiness:{stages:{technical_handoff_ready:{status:string;findings:{code:string}[]};platform_preparation:{status:string}}}}).readiness;
  expect(readiness.stages.technical_handoff_ready.status).toBe('blocked');
  expect(readiness.stages.technical_handoff_ready.findings.map(f => f.code)).toContain('synthetic_tests_stale');
  expect(readiness.stages.platform_preparation.status).toBe('unavailable');
});
it('returns bounded internal artifacts and keeps external responses unavailable and generic', async () => {
  const {api,store,create} = setup(); const id = body(await create()).session!.sessionId; const session = await store.get(id,false); if (!session) throw new Error('missing');
  const doc = sentinelEngagement(); doc.scope.requirements[0].statement = 'SYNTHETIC-SHARED-PACKAGE-SENTINEL';
  doc.technical.v1.metadata.name = 'SYNTHETIC-PRIVATE-FILENAME.squire-engagement.private.json';
  doc.technical.v1.transformations.push({attribute:'SYNTHETIC-PRIVATE-ATTRIBUTE'});
  doc.discovery.responses[0].sourceRef = 'SYNTHETIC-PRIVATE-TRACE'; session.document = doc;
  expect((await request(api,id,'baseline',{expectedRevision:1})).status).toBe(200); const baseline = session.document.history.baselines[0];
  expect((await request(api,id,'acceptance',{expectedRevision:2,baselineId:baseline.id,audience:'external_review',actorRole:'sponsor',actorRef:'SYNTHETIC-PRIVATE-ACTOR',sourceRef:'SYNTHETIC-PRIVATE-SOURCE',disposition:'accepted',conditions:[]})).status).toBe(200);
  const edited = await editRequest(api,id,{expectedRevision:3,edit:{op:'set_context',patch:{title:'SYNTHETIC-POST-BASELINE-TITLE'}}}); expect(edited.status).toBe(200);
  expect(edited.body).toMatchObject({readiness:{stages:{scope_acceptance_recorded:{status:'blocked'}}}});
  const args = {expectedRevision:4,baselineId:baseline.id,audience:'external_review'};
  const external = await request(api,id,'packages',args); expect(external.status).toBe(503); const entire = JSON.stringify(external);
  for (const sentinel of [...Object.values(SENTINELS),id,baseline.id,'SYNTHETIC-PRIVATE-ACTOR','SYNTHETIC-PRIVATE-SOURCE','SYNTHETIC-PRIVATE-FILENAME','SYNTHETIC-PRIVATE-ATTRIBUTE','SYNTHETIC-PRIVATE-TRACE','SYNTHETIC-POST-BASELINE-TITLE']) expect(entire.includes(sentinel)).toBe(false);
  expect(entire.includes('SYNTHETIC-SHARED-PACKAGE-SENTINEL')).toBe(false); expect(entire.includes('"session"')).toBe(false); expect(entire.includes('"model"')).toBe(false);
  const internal = await request(api,id,'packages',{...args,audience:'internal_full'}); expect(internal.status).toBe(200); expect(verifyPackage((internal.body as {artifacts:Record<string,string>}).artifacts,'internal_full').ok).toBe(true);
  expect(JSON.stringify(internal).includes('SYNTHETIC-SHARED-PACKAGE-SENTINEL')).toBe(true);
  const internalManifest = (internal.body as {manifest:{v1ProjectionDigest?:unknown;v1ProjectionUnavailable?:unknown}}).manifest; expect(Boolean(internalManifest.v1ProjectionDigest) !== Boolean(internalManifest.v1ProjectionUnavailable)).toBe(true);
  const invalid = await request(api,id,'packages',{...args,filename:'SYNTHETIC-PRIVATE-FILENAME'}); expect(invalid.status).toBe(422); expect(JSON.stringify(invalid).includes('SYNTHETIC-PRIVATE-FILENAME')).toBe(false);
  const training = await request(api,id,'packages',{...args,audience:'internal_full',training:true}); expect(training.status).toBe(422);
  const failure = jest.spyOn(packageGenerator,'generatePackage').mockImplementation(() => {throw new Error('SYNTHETIC-PRIVATE-DIAGNOSTIC');});
  try { const exception = await request(api,id,'packages',{...args,audience:'internal_full'}); expect(exception.status).toBe(422); expect(JSON.stringify(exception).includes('SYNTHETIC-PRIVATE-DIAGNOSTIC')).toBe(false); } finally {failure.mockRestore();}
  const broken = structuredClone(session.document); broken.history.baselines[0].digest = 'b'.repeat(64); session.document = broken;
  const refused = await request(api,id,'packages',args); expect(refused.status).toBe(503); for (const sentinel of [...Object.values(SENTINELS),id,baseline.id]) expect(JSON.stringify(refused).includes(sentinel)).toBe(false);
});
it('fails closed before rendering external packages until launch-token output protection is available', async () => {
  const {api,store,create} = setup(); const id = body(await create()).session!.sessionId; const session = await store.get(id,false); if (!session) throw new Error('missing');
  session.document = sentinelEngagement(); expect((await request(api,id,'baseline',{expectedRevision:1})).status).toBe(200); const baselineId = session.document.history.baselines[0].id;
  const render = jest.spyOn(packageGenerator,'generatePackage');
  try { const result = await request(api,id,'packages',{expectedRevision:2,baselineId,audience:'external_review'}); expect(result.status).toBe(503); expect(render).not.toHaveBeenCalled(); expect(JSON.stringify(result).includes(id)).toBe(false); }
  finally {render.mockRestore();}
});
it('bounds package input before rendering and leaves the session unchanged', async () => {
  const {api,store,create} = setup(); const id = body(await create()).session!.sessionId; const session = await store.get(id,false); if (!session) throw new Error('missing');
  session.document = sentinelEngagement(); expect((await request(api,id,'baseline',{expectedRevision:1})).status).toBe(200); const baseline = session.document.history.baselines[0];
  session.document.discovery.interviewNotes = 'x'.repeat(1024*1024); const before = session.document.revision.number;
  const render = jest.spyOn(packageGenerator,'generatePackage');
  try {
    const result = await request(api,id,'packages',{expectedRevision:before,baselineId:baseline.id,audience:'internal_full'});
    expect(result).toMatchObject({status:413,body:{ok:false,error:'package_failed'}}); expect(render).not.toHaveBeenCalled(); expect(session.document.revision.number).toBe(before);
  } finally {render.mockRestore();}
});
it('fails closed for a direct external package request containing the session credential', async () => {
  const {api,store,create} = setup(); const id = body(await create()).session!.sessionId; const session = await store.get(id,false); if (!session) throw new Error('missing');
  const doc = sentinelEngagement(); doc.scope.requirements[0].statement = `SYNTHETIC-CREDENTIAL-${id}`; session.document = doc;
  expect((await request(api,id,'baseline',{expectedRevision:1})).status).toBe(200); const baselineId = session.document.history.baselines[0].id;
  const response = await request(api,id,'packages',{expectedRevision:2,baselineId,audience:'external_review'});
  expect(response.status).toBe(503); expect(JSON.stringify(response).includes(id)).toBe(false);
});
it('does not return a package if the session expires while rendering', async () => {
  let clock = 1_000_000; let serial = 0; const store = new SessionStore(() => clock);
  const runner = {terminateFor:jest.fn(async () => undefined),run:jest.fn(async ():Promise<unknown> => {throw new Error('unexpected compute');})};
  const authoring:AuthoringDeps = {newId:prefix => `${prefix}_${(++serial).toString(16).padStart(8,'0')}`,now:() => T0};
  const api = createWorkbenchApi({store,runner,authoring,now:() => {clock += IDLE_MS; return T0;}});
  const created = await api.handle({method:'POST',path:'/api/workbench/sessions',body:{create:{title:'Synthetic',customerRef:'synthetic',profile:'business_only',responsibleStaffRole:'staff'}}}); const id = body(created).session!.sessionId;
  expect((await request(api,id,'baseline',{expectedRevision:1})).status).toBe(200); const session = await store.get(id,false); if (!session) throw new Error('missing');
  const result = await request(api,id,'packages',{expectedRevision:2,baselineId:session.document.history.baselines[0].id,audience:'internal_full'});
  expect(result.status).toBe(404); expect((result.body as {artifacts?:unknown}).artifacts).toBeUndefined();
});
it('keeps private sentinels and both credentials out of the whole external HTTP response', async () => {
  jest.useRealTimers(); const {api,store,create} = setup(); const id = body(await create()).session!.sessionId;
  const session = await store.get(id,false); if (!session) throw new Error('missing'); const doc = sentinelEngagement(); doc.scope.requirements[0].statement = 'SYNTHETIC-SHARED-HTTP'; session.document = doc;
  expect((await request(api,id,'baseline',{expectedRevision:1})).status).toBe(200); const baselineId = session.document.history.baselines[0].id;
  const server = createWorkbenchServer({api}); await new Promise<void>(resolve => server.listen(0,'127.0.0.1',resolve)); const port = (server.address() as AddressInfo).port;
  const call = (method:'GET'|'POST',route:string,value?:unknown, token='') => new Promise<{status:number;headers:http.IncomingHttpHeaders;text:string}>((resolve,reject) => {
    const req = http.request({host:'127.0.0.1',port,path:route,method,headers:{'X-Workbench-Token':token,'X-Workbench-Session':id,'X-Workbench-Epoch':'0',...(method === 'POST' ? {Origin:`http://127.0.0.1:${port}`,'Content-Type':'application/json'} : {})}},res => {let text=''; res.on('data',c => {text += c;}); res.on('end',() => resolve({status:res.statusCode ?? 0,headers:res.headers,text}));}); req.on('error',reject); req.end(value === undefined ? undefined : JSON.stringify(value));
  });
  try {
    const root = await call('GET','/'); const token = root.text.match(/content="([a-f0-9]{64})"/)?.[1] ?? '';
    const result = await call('POST','/api/workbench/session/packages',{expectedRevision:2,expectedSnapshot:((await request(api,id)).body as {snapshot:unknown}).snapshot,baselineId,audience:'external_review'},token);
    expect(result.status).toBe(200); const all = JSON.stringify(result); expect(all.includes('SYNTHETIC-SHARED-HTTP')).toBe(true);
    for (const secret of [...Object.values(SENTINELS),id,token,baselineId]) expect(all.includes(secret)).toBe(false);
    const broken = structuredClone(session.document); broken.history.baselines[0].digest = 'c'.repeat(64); session.document = broken;
    const refused = await call('POST','/api/workbench/session/packages',{expectedRevision:2,expectedSnapshot:((await request(api,id)).body as {snapshot:unknown}).snapshot,baselineId,audience:'external_review'},token);
    expect(refused.status).toBe(422); for (const secret of [...Object.values(SENTINELS),id,token,baselineId]) expect(JSON.stringify(refused).includes(secret)).toBe(false);
  } finally {server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));}
});
it('allows only server-guarded external packages and refuses token-bearing shareable content', async () => {
  jest.useRealTimers(); const {api,store,create} = setup(); const id = body(await create()).session!.sessionId; const session = await store.get(id,false); if (!session) throw new Error('missing');
  let captured:unknown;
  const server = createWorkbenchServer({api:{handle:async request => {const result = await api.handle(request); if (request.path.endsWith('/packages')) captured = result; return result;}}}); await new Promise<void>(resolve => server.listen(0,'127.0.0.1',resolve)); const port = (server.address() as AddressInfo).port;
  const call = (method:'GET'|'POST',route:string,value?:unknown, token='') => new Promise<{status:number;headers:http.IncomingHttpHeaders;text:string}>((resolve,reject) => {
    const req = http.request({host:'127.0.0.1',port,path:route,method,headers:{'X-Workbench-Token':token,'X-Workbench-Session':id,'X-Workbench-Epoch':'0',...(method === 'POST' ? {Origin:`http://127.0.0.1:${port}`,'Content-Type':'application/json'} : {})}},res => {let text=''; res.on('data',c => {text += c;}); res.on('end',() => resolve({status:res.statusCode ?? 0,headers:res.headers,text}));}); req.on('error',reject); req.end(value === undefined ? undefined : JSON.stringify(value));
  });
  try {
    const root = await call('GET','/'); const token = root.text.match(/content="([a-f0-9]{64})"/)?.[1] ?? ''; expect(token).toHaveLength(64);
    const doc = sentinelEngagement(); doc.scope.requirements[0].statement='SYNTHETIC-SHARED-CONTENT'; session.document=doc;
    expect((await request(api,id,'baseline',{expectedRevision:1})).status).toBe(200); const baselineId=session.document.history.baselines[0].id;
    const payload={expectedRevision:2,expectedSnapshot:((await request(api,id)).body as {snapshot:unknown}).snapshot,baselineId,audience:'external_review'};
    expect((await request(api,id,'packages',payload)).status).toBe(503);
    expect((await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/packages',sessionId:id,body:payload,guarded:true} as never)).status).toBe(503);
    const clean=await call('POST','/api/workbench/session/packages',payload,token); expect(clean.status).toBe(200); expect(clean.text.includes('SYNTHETIC-SHARED-CONTENT')).toBe(true);
    for (const secret of [...Object.values(SENTINELS),token,id,baselineId]) expect(JSON.stringify(clean).includes(secret)).toBe(false);
    expect(verifyPackage((JSON.parse(clean.text) as {artifacts:Record<string,string>}).artifacts,'external_review').ok).toBe(true);
    expect((await editRequest(api,id,{expectedRevision:2,edit:{op:'update_record',type:'requirement',id:doc.scope.requirements[0].id,patch:{statement:`SYNTHETIC-TOKEN-${token}`}}})).status).toBe(200);
    expect((await request(api,id,'baseline',{expectedRevision:3})).status).toBe(200); const tokenBaseline=session.document.history.baselines[1].id;
    const rejected=await call('POST','/api/workbench/session/packages',{expectedRevision:4,expectedSnapshot:((await request(api,id)).body as {snapshot:unknown}).snapshot,baselineId:tokenBaseline,audience:'external_review'},token);
    expect(rejected.status).toBe(422); for(const secret of [token,id,tokenBaseline]) expect(JSON.stringify(rejected).includes(secret)).toBe(false);
    expect(JSON.stringify(captured).includes(token)).toBe(false);
    expect((await editRequest(api,id,{expectedRevision:4,edit:{op:'update_record',type:'requirement',id:doc.scope.requirements[0].id,patch:{statement:`SYNTHETIC-SESSION-${id}`}}})).status).toBe(200);
    expect((await request(api,id,'baseline',{expectedRevision:5})).status).toBe(200); const sessionBaseline=session.document.history.baselines[2].id;
    const sessionRejected=await call('POST','/api/workbench/session/packages',{expectedRevision:6,expectedSnapshot:((await request(api,id)).body as {snapshot:unknown}).snapshot,baselineId:sessionBaseline,audience:'external_review'},token);
    expect(sessionRejected.status).toBe(422); for(const secret of [token,id,sessionBaseline]) expect(JSON.stringify(sessionRejected).includes(secret)).toBe(false);
    expect(JSON.stringify(captured).includes(id)).toBe(false);
  } finally {server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));}
});
it('does not commit an edit after its HTTP client disconnects during the session recheck', async () => {
  jest.useRealTimers(); const {api,store,create} = setup(); const id = body(await create()).session!.sessionId; const session = await store.get(id,false); if (!session) throw new Error('missing');
  const snapshot=((await request(api,id)).body as {snapshot:unknown}).snapshot; const original = store.get.bind(store); let release: () => void = () => undefined; let started: () => void = () => undefined;
  const gate = new Promise<void>(resolve => {release = resolve;}); const waiting = new Promise<void>(resolve => {started = resolve;});
  const spy = jest.spyOn(store,'get').mockImplementation(async (key,activity) => {if (activity) {started(); await gate;} return original(key,activity);});
  let observed: () => void = () => undefined; const abortedAtServer = new Promise<void>(resolve => {observed = resolve;});
  const server = createWorkbenchServer({api:{handle: req => {if (req.path.endsWith('/edit')) req.signal?.addEventListener('abort',observed,{once:true}); return api.handle(req);}}}); await new Promise<void>(resolve => server.listen(0,'127.0.0.1',resolve)); const port = (server.address() as AddressInfo).port;
  try {
    const root = await new Promise<string>((resolve,reject) => http.get(`http://127.0.0.1:${port}/`,res => {let text='';res.on('data',c => {text += c;});res.on('end',() => resolve(text));}).on('error',reject));
    const token = root.match(/content="([a-f0-9]{64})"/)?.[1] ?? '';
    const outgoing = http.request({host:'127.0.0.1',port,path:'/api/workbench/session/edit',method:'POST',headers:{Origin:`http://127.0.0.1:${port}`,'Content-Type':'application/json','X-Workbench-Token':token,'X-Workbench-Session':id,'X-Workbench-Epoch':'0'}});
    outgoing.on('error',() => undefined); outgoing.end(JSON.stringify({expectedRevision:1,expectedSnapshot:snapshot,edit:{op:'set_context',patch:{title:'ABORTED-SYNTHETIC'}}}));
    await waiting; const closed = new Promise<void>(resolve => outgoing.once('close',() => resolve())); outgoing.destroy(); await closed; await abortedAtServer; release();
    await new Promise(resolve => setTimeout(resolve,100)); expect(session.document.revision.number).toBe(1); expect(session.document.context.title).toBe('Synthetic');
  } finally {release();spy.mockRestore();server.closeAllConnections();await new Promise<void>(resolve => server.close(() => resolve()));}
}, 10000);
it('does not commit an edit after its HTTP request deadline expires', async () => {
  jest.useRealTimers(); const {api,store,create} = setup(); const id = body(await create()).session!.sessionId; const session = await store.get(id,false); if (!session) throw new Error('missing');
  const snapshot=((await request(api,id)).body as {snapshot:unknown}).snapshot; const original = store.get.bind(store); let release: () => void = () => undefined; let started: () => void = () => undefined;
  const gate = new Promise<void>(resolve => {release = resolve;}); const waiting = new Promise<void>(resolve => {started = resolve;});
  const spy = jest.spyOn(store,'get').mockImplementation(async (key,activity) => {if (activity) {started(); await gate;} return original(key,activity);});
  const server = createWorkbenchServer({api,requestTimeoutMs:250}); await new Promise<void>(resolve => server.listen(0,'127.0.0.1',resolve)); const port = (server.address() as AddressInfo).port;
  try {
    const root = await new Promise<string>((resolve,reject) => http.get(`http://127.0.0.1:${port}/`,res => {let text='';res.on('data',c => {text += c;});res.on('end',() => resolve(text));}).on('error',reject)); const token = root.match(/content="([a-f0-9]{64})"/)?.[1] ?? '';
    const response = new Promise<number>((resolve,reject) => {const outgoing = http.request({host:'127.0.0.1',port,path:'/api/workbench/session/edit',method:'POST',headers:{Origin:`http://127.0.0.1:${port}`,'Content-Type':'application/json','X-Workbench-Token':token,'X-Workbench-Session':id,'X-Workbench-Epoch':'0'}},res => {res.resume();res.on('end',() => resolve(res.statusCode ?? 0));});outgoing.on('error',reject);outgoing.end(JSON.stringify({expectedRevision:1,expectedSnapshot:snapshot,edit:{op:'set_context',patch:{title:'TIMEOUT-SYNTHETIC'}}}));});
    await waiting; expect(await response).toBe(408); release(); await new Promise(resolve => setTimeout(resolve,100));
    expect(session.document.revision.number).toBe(1); expect(session.document.context.title).toBe('Synthetic');
  } finally {release();spy.mockRestore();server.closeAllConnections();await new Promise<void>(resolve => server.close(() => resolve()));}
}, 10000);

it('opens native and raw-v1 synthetic files from original bytes with separate source digests', async () => {
  const {api,store,runner} = setup();
  const native = JSON.stringify(syntheticEngagement());
  const opened = await api.handle({method:'POST',path:'/api/workbench/sessions',body:{fileBase64:Buffer.from(native).toString('base64')}});
  expect(opened.status).toBe(200); expect(opened.body).toMatchObject({sourceFormat:'engagement',wholeFileDigest:wholeFileDigest(native),session:{dirty:false}});
  const nativeId = body(opened).session!.sessionId;
  expect((await request(api,nativeId)).body).toMatchObject({wholeFileDigest:wholeFileDigest(native)});
  expect((await editRequest(api,nativeId,{expectedRevision:1,edit:{op:'set_context',patch:{title:'Synthetic edit'}}})).status).toBe(200);
  expect((await request(api,nativeId)).body).toMatchObject({wholeFileDigest:wholeFileDigest(native)});
  const spec = fixture(); spec.transformations = [{description:'synthetic inert declaration',kind:'declared-only'}]; const raw = JSON.stringify(spec);
  const legacy = await api.handle({method:'POST',path:'/api/workbench/sessions',body:{fileBase64:Buffer.from(raw).toString('base64')}});
  expect(legacy.status).toBe(200); expect(legacy.body).toMatchObject({sourceFormat:'raw_v1',wholeFileDigest:wholeFileDigest(raw),session:{dirty:true},report:{executableValidation:'not_run'}});
  const id = body(legacy).session!.sessionId; const session = await store.get(id,false); if (!session) throw new Error('missing');
  expect(session.document.attachments[0].sha256).toBe(contentHash(spec)); expect(session.document.attachments[0].document).toEqual(spec); expect(Object.isFrozen(session.document.attachments[0].document)).toBe(true); expect(session.document.technical.v1.transformations).toEqual(spec.transformations); expect(runner.run).not.toHaveBeenCalled();
});
it('refuses invalid byte encodings, ambiguous JSON and oversized documents without changing existing sessions', async () => {
  const {api,store,create} = setup(); const id = body(await create()).session!.sessionId;
  const existing = await store.get(id,false); if (!existing) throw new Error('missing'); const before = structuredClone({document:existing.document,dirty:existing.dirty,checks:existing.technicalChecks,pending:existing.pendingImport});
  const raw = JSON.stringify(syntheticEngagement()); const legacy = JSON.stringify(fixture());
  const canonicalRaw = raw + ' '.repeat((2 - Buffer.byteLength(raw) % 3 + 3) % 3);
  const canonical = Buffer.from(canonicalRaw).toString('base64'); const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const noncanonical = canonical.slice(0,-2) + alphabet[alphabet.indexOf(canonical[canonical.length-2]) + 1] + '=';
  expect(Buffer.from(noncanonical,'base64')).toEqual(Buffer.from(canonical,'base64'));
  const marked = raw.replace('Synthetic order-to-cash assurance','P2C_UTF8_MARKER'); const marker = Buffer.from('P2C_UTF8_MARKER'); const markedBytes = Buffer.from(marked); const index = markedBytes.indexOf(marker);
  if (index < 0) throw new Error('synthetic marker missing');
  const invalidUtf8 = Buffer.concat([markedBytes.subarray(0,index),Buffer.from([0xc3,0x28]),markedBytes.subarray(index+marker.length)]);
  const oversized = raw + ' '.repeat(5*1024*1024 + 1 - Buffer.byteLength(raw));
  expect(parseEngagementFile(invalidUtf8.toString('utf8')).ok).toBe(true);
  expect(parseEngagementFile(canonicalRaw).ok).toBe(true);
  const cases = [
    noncanonical, '!!!=', Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),Buffer.from(raw)]).toString('base64'), invalidUtf8.toString('base64'),
    Buffer.from(raw.replace('"revision":{','"revision":{"\\u006eumber":7,')).toString('base64'),
    Buffer.from(raw.replace('"revision":{','"revision":{"__proto__":{},')).toString('base64'),
    Buffer.from(raw.replace('"revision":{','"revision":{"\\u005f_proto__":{},')).toString('base64'),
    Buffer.from(raw.replace('"history":{','"history":{"baselines":[],')).toString('base64'),
    Buffer.from(legacy.replace('"metadata":{','"metadata":{"\\u006eame":"duplicate",')).toString('base64'),
    Buffer.from('{').toString('base64'), Buffer.from(JSON.stringify({exportSchemaVersion:1})).toString('base64'), Buffer.from(oversized).toString('base64'),
  ];
  for (const [index,fileBase64] of cases.entries()) { const response = await api.handle({method:'POST',path:'/api/workbench/sessions',body:{fileBase64}}); expect(response.status).toBe(index === cases.length - 1 ? 413 : 422); expect(store.size).toBe(1); expect({document:existing.document,dirty:existing.dirty,checks:existing.technicalChecks,pending:existing.pendingImport}).toEqual(before); }
});
it('rejects unknown fields in reused native v1 shapes while preserving explicitly opaque values', async () => {
  const {api,store} = setup(); const doc = syntheticEngagement(); const goal = fixture().goals[0];
  doc.technical.v1.goals = [{...goal,unexpected:'synthetic value'}] as never;
  const rejected = await api.handle({method:'POST',path:'/api/workbench/sessions',body:{fileBase64:Buffer.from(JSON.stringify(doc)).toString('base64')}});
  expect(rejected.status).toBe(422); expect(store.size).toBe(0);
  doc.technical.v1.goals = [goal]; doc.technical.v1.transformations = [{opaque:'preserved', nested:{additional:true}}];
  const accepted = await api.handle({method:'POST',path:'/api/workbench/sessions',body:{fileBase64:Buffer.from(JSON.stringify(doc)).toString('base64')}});
  expect(accepted.status).toBe(200); const opened = await store.get(body(accepted).session!.sessionId,false);
  expect(opened?.document.technical.v1.transformations).toEqual(doc.technical.v1.transformations);
  expect(opened?.dirty).toBe(false);
});
it('accepts a valid native document at the exact decoded 5 MiB boundary', async () => {
  const {api} = setup(); const doc = syntheticEngagement(); doc.context.purpose = '"'.repeat(10000);
  const json = JSON.stringify(doc); const raw = json + ' '.repeat(5*1024*1024-Buffer.byteLength(json));
  expect(Buffer.byteLength(raw)).toBe(5*1024*1024);
  const result = await api.handle({method:'POST',path:'/api/workbench/sessions',body:{fileBase64:Buffer.from(raw).toString('base64')}});
  expect(result.status).toBe(200);
}, 30000);
it.each([['missing', undefined], ['blank', ''], ['unknown', 'no_reply'], ['null', null]])('refuses a response with a %s disposition and adds no history', async (_label, disposition) => {
  const {api,store,create}=setup(); const opened=await create(); const id=(opened.body as {session:{sessionId:string}}).session.sessionId;
  expect((await request(api,id,'baseline',{expectedRevision:1})).status).toBe(200);
  const session=await store.get(id,false); if(!session) throw new Error('missing'); const revision=session.document.revision.number;
  const refused=await request(api,id,'acceptance',{expectedRevision:revision,baselineId:session.document.history.baselines[0].id,audience:'external_review',actorRole:'sponsor',actorRef:'Synthetic',sourceRef:'Synthetic call',conditions:[],...(disposition === undefined ? {} : {disposition})});
  expect(refused.status).toBe(422);
  expect((await store.get(id,false))?.document.history.acceptances).toHaveLength(0);
});
it('labels foreign acceptance history as imported and keeps the changed draft unsaved', async () => {
  const {api,store} = setup();
  const {document} = freeze(syntheticEngagement(),{newId: prefix => `${prefix}_${hex(400)}`,now:() => T0});
  const doc = structuredClone(document); const baselineId = doc.history.baselines[0].id;
  doc.history.acceptances.push({id:'acc_00000001',baselineId,audience:'external_review',audienceDigest:'a'.repeat(64),actorRole:'sponsor',actorRef:'S',sourceRef:'s',recordedAt:T0,disposition:'accepted',conditions:[],imported:false});
  const raw = JSON.stringify(doc); const response = await api.handle({method:'POST',path:'/api/workbench/sessions',body:{fileBase64:Buffer.from(raw).toString('base64')}});
  expect(response.status).toBe(200); expect(response.body).toMatchObject({session:{dirty:true},wholeFileDigest:wholeFileDigest(raw),report:{warnings:expect.any(Array)}});
  const session = await store.get(body(response).session!.sessionId,false); expect(session?.document.history.acceptances[0].imported).toBe(true);
});
it('compares its own saved native acceptance history through the same normalization', async () => {
  const {api,store,create} = setup(); const id = body(await create()).session!.sessionId; const session = await store.get(id,false); if (!session) throw new Error('missing');
  const {document} = freeze(syntheticEngagement(),{newId: prefix => `${prefix}_${hex(400)}`,now:() => T0}); const doc = structuredClone(document);
  doc.history.acceptances.push({id:'acc_00000001',baselineId:doc.history.baselines[0].id,audience:'external_review',audienceDigest:'a'.repeat(64),actorRole:'sponsor',actorRef:'S',sourceRef:'s',recordedAt:T0,disposition:'accepted',conditions:[],imported:false}); session.document = doc;
  const saved = body(await request(api,id,'save',{})).file!;
  const input = {fileBase64:Buffer.from(saved.bytes).toString('base64')};
  const first = await request(api,id,'import/analyze',input); const second = await request(api,id,'import/analyze',input);
  expect(first.status).toBe(200); expect(first.body).toMatchObject({comparison:{verdict:'identical'}}); expect(second.body).toMatchObject({comparison:{verdict:'identical'}});
  expect(session.document.history.acceptances[0].imported).toBe(false);
});
it('compares an opened file with imported acceptance labels as identical', async () => {
  const {api} = setup(); const {document} = freeze(syntheticEngagement(),{newId: prefix => `${prefix}_${hex(400)}`,now:() => T0}); const doc = structuredClone(document);
  doc.history.acceptances.push({id:'acc_00000001',baselineId:doc.history.baselines[0].id,audience:'external_review',audienceDigest:'a'.repeat(64),actorRole:'sponsor',actorRef:'S',sourceRef:'s',recordedAt:T0,disposition:'accepted',conditions:[],imported:false});
  const input = {fileBase64:Buffer.from(JSON.stringify(doc)).toString('base64')};
  const opened = await api.handle({method:'POST',path:'/api/workbench/sessions',body:input}); const id = body(opened).session!.sessionId;
  expect((await request(api,id,'import/analyze',input)).body).toMatchObject({comparison:{verdict:'identical'}});
});
it('compares its own confirmed saved file using the stored save stamp', async () => {
  const {api,create} = setup(); const id = body(await create()).session!.sessionId;
  const file = body(await request(api,id,'save',{})).file!;
  expect((await request(api,id,'save',{confirm:{revision:file.revision,digest:file.digest}})).status).toBe(200);
  const result = await request(api,id,'import/analyze',{fileBase64:Buffer.from(file.bytes).toString('base64')});
  expect(result.body).toMatchObject({comparison:{verdict:'identical'}});
});
it('reports same-ID same-revision changes as a conflict and does not replace automatically', async () => {
  const {api,store,create} = setup(); const id = body(await create()).session!.sessionId; const session = await store.get(id,false); if (!session) throw new Error('missing');
  const incoming = structuredClone(session.document); incoming.context.title = 'Different synthetic title'; const before = structuredClone(session.document);
  const result = await request(api,id,'import/analyze',{fileBase64:Buffer.from(JSON.stringify(incoming)).toString('base64')});
  expect(result.status).toBe(200); expect(result.body).toMatchObject({comparison:{verdict:'conflict'}}); expect(session.document).toEqual(before); expect(session.pendingImport).toBeDefined();
});
it.each([['newer',4],['older',2]] as const)('reports a %s revision number without asserting lineage', async (verdict,number) => {
  const {api,store,create} = setup(); const id = body(await create()).session!.sessionId; const session = await store.get(id,false); if (!session) throw new Error('missing');
  session.document.revision.number = 3; const incoming = structuredClone(session.document); incoming.revision.number = number;
  const result = await request(api,id,'import/analyze',{fileBase64:Buffer.from(JSON.stringify(incoming)).toString('base64')});
  expect(result.body).toMatchObject({comparison:{verdict,differences:['revision']}});
});
it('reports a different engagement without changing the current document', async () => {
  const {api,store,create} = setup(); const id = body(await create()).session!.sessionId; const session = await store.get(id,false); if (!session) throw new Error('missing');
  const incoming = structuredClone(session.document); incoming.engagementId = 'eng_00000099';
  const result = await request(api,id,'import/analyze',{fileBase64:Buffer.from(JSON.stringify(incoming)).toString('base64')});
  expect(result.body).toMatchObject({comparison:{verdict:'different_engagement',differences:['engagementId']}}); expect(session.document.engagementId).not.toBe(incoming.engagementId);
});
it('includes revision save metadata in normalized comparison', async () => {
  const {api,store,create} = setup(); const id = body(await create()).session!.sessionId; const session = await store.get(id,false); if (!session) throw new Error('missing');
  const incoming = structuredClone(session.document); incoming.revision.savedAt = '2026-02-01T00:00:00.000Z';
  const result = await request(api,id,'import/analyze',{fileBase64:Buffer.from(JSON.stringify(incoming)).toString('base64')});
  expect(result.body).toMatchObject({comparison:{verdict:'conflict',differences:['revision.savedAt']}});
});
it('compares a valid near-limit compact native file without a pretty-print size penalty', async () => {
  const {api} = setup(); const doc = syntheticEngagement(); doc.revision.savedAt = 's'.repeat(20000);
  doc.technical.v1.transformations = Array.from({length:260}, () => 'x'.repeat(20000));
  const prefix = JSON.stringify(doc); const remaining = 5*1024*1024 - 512 - Buffer.byteLength(prefix) - 3;
  expect(remaining).toBeGreaterThan(0); expect(remaining).toBeLessThanOrEqual(20000);
  doc.technical.v1.transformations.push('x'.repeat(remaining)); const raw = JSON.stringify(doc);
  expect(Buffer.byteLength(raw)).toBe(5*1024*1024 - 512); const parsed = parseEngagementFile(raw); expect(parsed.ok).toBe(true); if (parsed.ok === false) throw new Error('fixture rejected');
  expect(Buffer.byteLength(serializeEngagement(parsed.document,doc.revision.savedAt))).toBeGreaterThan(5*1024*1024);
  for (const source of [raw, raw + ' '.repeat(512)]) {
    const fileBase64 = Buffer.from(source).toString('base64'); const opened = await api.handle({method:'POST',path:'/api/workbench/sessions',body:{fileBase64}}); expect(opened.status).toBe(200);
    const id = body(opened).session!.sessionId; const analyzed = await request(api,id,'import/analyze',{fileBase64});
    expect(analyzed.status).toBe(200); expect(analyzed.body).toMatchObject({comparison:{verdict:'identical'}});
  }
},30000);
it('reports the incoming source digest separately from the current session source', async () => {
  const {api} = setup(); const first = syntheticEngagement(); const second = structuredClone(first); second.context.title = 'Different synthetic document';
  const sourceA = JSON.stringify(first), sourceB = JSON.stringify(second);
  const opened = await api.handle({method:'POST',path:'/api/workbench/sessions',body:{fileBase64:Buffer.from(sourceA).toString('base64')}}); const id = body(opened).session!.sessionId;
  const analyzed = await request(api,id,'import/analyze',{fileBase64:Buffer.from(sourceB).toString('base64')});
  expect(analyzed.body).toMatchObject({sourceFormat:'engagement',wholeFileDigest:wholeFileDigest(sourceB),currentSourceWholeFileDigest:wholeFileDigest(sourceA),summary:{wholeFileDigest:wholeFileDigest(sourceB)}});
  const legacy = JSON.stringify(fixture()); const rawAnalysis = await request(api,id,'import/analyze',{fileBase64:Buffer.from(legacy).toString('base64')});
  expect(rawAnalysis.body).toMatchObject({sourceFormat:'raw_v1',wholeFileDigest:wholeFileDigest(legacy),currentSourceWholeFileDigest:wholeFileDigest(sourceA),comparison:null,report:{executableValidation:'not_run'}});
});
it('requires explicit discard and resolves a pending save before replacing; cancel preserves the draft', async () => {
  const {api,store,create} = setup(); const id = body(await create()).session!.sessionId; const session = await store.get(id,false); if (!session) throw new Error('missing'); const before = structuredClone(session.document);
  const raw = JSON.stringify(fixture()); const analyze = () => request(api,id,'import/analyze',{fileBase64:Buffer.from(raw).toString('base64')});
  expect((await analyze()).status).toBe(200);
  expect(await request(api,id,'import/apply',{mode:'replace'})).toMatchObject({status:409,body:{error:'unsaved_changes'}}); expect(session.document).toEqual(before);
  expect((await request(api,id,'import/apply',{mode:'cancel'})).status).toBe(200); expect(session.pendingImport).toBeUndefined(); expect(session.document).toEqual(before);
  const save = await request(api,id,'save',{}); expect(save.status).toBe(200); expect((await analyze()).status).toBe(200);
  expect(await request(api,id,'import/apply',{mode:'replace',confirmUnsaved:true})).toMatchObject({status:409,body:{error:'unsaved_changes'}}); expect(session.document).toEqual(before);
  expect((await request(api,id,'save',{cancel:true})).status).toBe(200);
  session.technicalChecks = {map_synthetic:{ok:true,issues:[],goldenPassed:1,goldenTotal:1,coveredDesignDigest:'synthetic'}};
  session.contractValidation = {coveredContractDigest:'synthetic',ok:true,issues:[],reasons:[]};
  expect((await request(api,id,'import/apply',{mode:'replace',confirmUnsaved:true})).status).toBe(409);
  const reviewed = await request(api,id); expect((await request(api,id,'clear-evidence',{expectedRelease:reviewed.body.releaseGuard})).status).toBe(200);
  expect((await request(api,id,'import/apply',{mode:'replace',confirmUnsaved:true})).status).toBe(200);
  expect(session.document.attachments).toHaveLength(1); expect(session.dirty).toBe(true); expect(session.pendingImport).toBeUndefined(); expect(session.technicalChecks).toEqual({}); expect(session.contractValidation).toBeUndefined();
});
it('preserves an earlier pending analysis when a later import is invalid and rejects stale apply after edits', async () => {
  const {api,store,create} = setup(); const id = body(await create()).session!.sessionId; const session = await store.get(id,false); if (!session) throw new Error('missing');
  const raw = JSON.stringify(fixture()); const valid = {fileBase64:Buffer.from(raw).toString('base64')};
  expect((await request(api,id,'import/analyze',valid)).status).toBe(200); const prior = session.pendingImport;
  expect((await request(api,id,'import/analyze',{fileBase64:Buffer.from(raw.replace('"metadata":{','"metadata":{"\\u006eame":"duplicate",')).toString('base64')})).status).toBe(422);
  expect(session.pendingImport).toBe(prior);
  expect((await editRequest(api,id,{expectedRevision:1,edit:{op:'set_context',patch:{title:'Changed'}}})).status).toBe(200);
  expect(await request(api,id,'import/apply',{mode:'replace',confirmUnsaved:true})).toMatchObject({status:409,body:{error:'analysis_stale'}}); expect(session.document.context.title).toBe('Changed');
  expect((await request(api,id,'import/apply',{mode:'cancel'})).status).toBe(409); expect(session.pendingImport).toBeDefined();
});
it('opens pending raw-v1 as a distinct unsaved session without changing the original draft', async () => {
  const {api,store,runner,create} = setup(); const id = body(await create()).session!.sessionId; const session = await store.get(id,false); if (!session) throw new Error('missing'); const before = structuredClone(session.document);
  const raw = JSON.stringify(fixture()); expect((await request(api,id,'import/analyze',{fileBase64:Buffer.from(raw).toString('base64')})).status).toBe(200);
  const opened = await request(api,id,'import/apply',{mode:'new_session'}); expect(opened.status).toBe(200); expect(body(opened).session?.dirty).toBe(true);
  const other = body(opened).session!.sessionId; expect(other).not.toBe(id); expect(session.document).toEqual(before); expect(session.pendingImport).toBeUndefined();
  expect((await store.get(other,false))?.document.attachments).toHaveLength(1); expect(runner.run).not.toHaveBeenCalled();
});
it('keeps pending import intact when a new-session choice hits capacity', async () => {
  const {api,store,create} = setup(); const first = await create(); const id = body(first).session!.sessionId;
  for (let i=0;i<7;i++) expect((await create()).status).toBe(200);
  expect((await request(api,id,'import/analyze',{fileBase64:Buffer.from(JSON.stringify(fixture())).toString('base64')})).status).toBe(200);
  const session = await store.get(id,false); const pending = session?.pendingImport;
  expect((await request(api,id,'import/apply',{mode:'new_session'})).status).toBe(429); expect(session?.pendingImport).toBe(pending); expect(store.size).toBe(8);
});
it('does not orphan a new imported session if its source session is released during creation', async () => {
  const {api,store,create} = setup(); const id = body(await create()).session!.sessionId; const raw = JSON.stringify(fixture());
  expect((await request(api,id,'import/analyze',{fileBase64:Buffer.from(raw).toString('base64')})).status).toBe(200);
  const original = store.create.bind(store); let release: () => void = () => undefined; let started: () => void = () => undefined; let created: Awaited<ReturnType<typeof store.create>>;
  const gate = new Promise<void>(resolve => {release = resolve;}); const waiting = new Promise<void>(resolve => {started = resolve;});
  const spy = jest.spyOn(store,'create').mockImplementation(async document => {created = await original(document); started(); await gate; return created;});
  try {
    const pending = request(api,id,'import/apply',{mode:'new_session'}); await waiting; if (!created) throw new Error('missing');
    expect(await store.release(id)).toBe(true); release(); expect((await pending).status).toBe(404); expect(await store.get(created.id,false)).toBeUndefined(); expect(store.size).toBe(0);
  } finally {release(); spy.mockRestore();}
});
it.each(['release','expiry'] as const)('does not stage a raw-v1 import after %s during admission', async action => {
  const {api,store,create,advance} = setup(); const id = body(await create()).session!.sessionId; const session = await store.get(id,false); if (!session) throw new Error('missing');
  let finish: () => void = () => undefined; let started: () => void = () => undefined; const gate = new Promise<void>(resolve => {finish = resolve;}); const waiting = new Promise<void>(resolve => {started = resolve;});
  const original = rawV1Import.importRawV1; const spy = jest.spyOn(rawV1Import,'importRawV1').mockImplementation(async (raw,deps) => {started(); await gate; return original(raw,deps);});
  try {
    const pending = request(api,id,'import/analyze',{fileBase64:Buffer.from(JSON.stringify(fixture())).toString('base64')}); await waiting;
    if (action === 'release') expect(await store.release(id)).toBe(true); else {advance(IDLE_MS); await store.sweep();}
    finish(); expect((await pending).status).toBe(404); expect(session.pendingImport).toBeUndefined();
  } finally {finish(); spy.mockRestore();}
});
it('will not replace after an unconfirmed save even if the current session was clean', async () => {
  const {api,store} = setup(); const raw = JSON.stringify(syntheticEngagement());
  const opened = await api.handle({method:'POST',path:'/api/workbench/sessions',body:{fileBase64:Buffer.from(raw).toString('base64')}}); const id = body(opened).session!.sessionId;
  const session = await store.get(id,false); if (!session) throw new Error('missing'); expect(session.dirty).toBe(false);
  expect((await request(api,id,'save',{})).status).toBe(200); expect((await request(api,id,'import/analyze',{fileBase64:Buffer.from(JSON.stringify(fixture())).toString('base64')})).status).toBe(200);
  expect((await request(api,id,'import/apply',{mode:'replace'})).status).toBe(409); expect(session.document.attachments).toHaveLength(0);
});
it('requires fresh analysis after save confirmation changes revision metadata', async () => {
  const {api,store,create} = setup(); const id = body(await create()).session!.sessionId; const session = await store.get(id,false); if (!session) throw new Error('missing');
  const file = body(await request(api,id,'save',{})).file!; const input = {fileBase64:Buffer.from(JSON.stringify(fixture())).toString('base64')};
  expect((await request(api,id,'import/analyze',input)).status).toBe(200);
  expect((await request(api,id,'save',{confirm:{revision:file.revision,digest:file.digest}})).status).toBe(200);
  expect((await request(api,id,'import/apply',{mode:'replace'})).status).toBe(409); expect(session.document.attachments).toHaveLength(0);
  expect((await request(api,id,'import/analyze',input)).status).toBe(200); expect((await request(api,id,'import/apply',{mode:'replace'})).status).toBe(200);
});
it('imports synthetic raw-v1 in a fresh process with forbidden-edge controls', () => {
  const script = `
    require('ts-node/register/transpile-only'); const fs=require('node:fs'); const path=require('node:path'); const Module=require('node:module');
    const [control,raw]=process.argv.slice(1); process.env.P2C_SYNTHETIC_SECRET='SYNTHETIC-IMPORT-PRIVATE-SENTINEL';
    process.env=new Proxy(process.env,{get(t,k){if(k==='P2C_SYNTHETIC_SECRET')throw new Error('synthetic forbidden environment');return Reflect.get(t,k);},has(t,k){if(k==='P2C_SYNTHETIC_SECRET')throw new Error('synthetic forbidden environment');return Reflect.has(t,k);},getOwnPropertyDescriptor(t,k){if(k==='P2C_SYNTHETIC_SECRET')throw new Error('synthetic forbidden environment');return Reflect.getOwnPropertyDescriptor(t,k);}});
    const read=fs.readFileSync; fs.readFileSync=function(p,...rest){if(typeof p==='string' && /(?:^|[\\\\/])\\.env(?:[\\\\/]|$)/i.test(p))throw new Error('synthetic forbidden file');return read.call(this,p,...rest);};
    fs.writeFileSync=()=>{throw new Error('synthetic forbidden write');}; fs.writeFile=()=>{throw new Error('synthetic forbidden write');}; fs.promises.writeFile=()=>{throw new Error('synthetic forbidden write');};
    const load=Module._load; let injected=false; Module._load=function(name,...rest){
      if (/^(dotenv(?:\\/.*)?|(?:node:)?(?:net|http|https|http2|tls|dgram|dns(?:\\/promises)?|undici|child_process))$/.test(name)) throw new Error('synthetic forbidden import');
      if(!injected && name.endsWith('/engagement/interchange/v1Import')){injected=true; if(control==='network')require('node:net'); if(control==='dotenv')require('dotenv'); if(control==='file')fs.readFileSync(path.join(path.resolve('tests/unit/blueprint/workbench/api.test.ts'),'.env')); if(control==='write')fs.writeFileSync(path.join(path.resolve('tests/unit/blueprint/workbench/api.test.ts'),'never'),'synthetic'); if(control==='environment')void process.env.P2C_SYNTHETIC_SECRET;}
      return load.call(this,name,...rest);
    };
    try {
      const {createWorkbenchApi}=require('./src/blueprint/workbench/api.ts'); const {SessionStore}=require('./src/blueprint/workbench/sessions.ts'); let n=0;
      const api=createWorkbenchApi({store:new SessionStore(),runner:{terminateFor:async()=>{},run:async()=>{throw new Error('unexpected compute');}},authoring:{newId:p=>p+'_'+(++n).toString(16).padStart(8,'0'),now:()=> '2026-01-01T00:00:00.000Z'},now:()=> '2026-01-01T00:00:00.000Z'});
      api.handle({method:'POST',path:'/api/workbench/sessions',body:{create:{title:'Synthetic',customerRef:'synthetic',profile:'business_only',responsibleStaffRole:'staff'}}}).then(created=>api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/import/analyze',sessionId:created.body.session.sessionId,body:{fileBase64:Buffer.from(raw).toString('base64'),expectedSnapshot:created.body.snapshot}})).then(result=>process.stdout.write(JSON.stringify({status:result.status,validation:result.body.report?.executableValidation})),()=>{process.exitCode=1;});
    } catch(e) {process.stdout.write(JSON.stringify({trap:String(e.message)}));}
  `;
  const run = (control:string) => {
    const child = spawnSync(process.execPath,['-e',script,control,JSON.stringify(fixture())],{env:{TS_NODE_PROJECT:path.resolve('tsconfig.dev.json'),DISABLE_V8_COMPILE_CACHE:'1'},encoding:'utf8',timeout:15000});
    expect(child.status).toBe(0); expect(child.stderr).toBe(''); expect(child.stdout).not.toContain('SYNTHETIC-IMPORT-PRIVATE-SENTINEL'); return JSON.parse(child.stdout);
  };
  expect(run('none')).toEqual({status:200,validation:'not_run'});
  expect(run('network')).toEqual({trap:'synthetic forbidden import'}); expect(run('dotenv')).toEqual({trap:'synthetic forbidden import'});
  expect(run('file')).toEqual({trap:'synthetic forbidden file'}); expect(run('write')).toEqual({trap:'synthetic forbidden write'}); expect(run('environment')).toEqual({trap:'synthetic forbidden environment'});
}, 30000);

it('requires both launch and session credentials through the loopback transport', async () => {
  jest.useRealTimers(); const {api} = setup(); const server = createWorkbenchServer({api}); await new Promise<void>(resolve => server.listen(0,'127.0.0.1',resolve)); const port = (server.address() as AddressInfo).port;
  const call = (route:string, method:'GET'|'POST', value?:unknown, token = '', session = '') => new Promise<{status:number; text:string}>((resolve,reject) => {
    const req = http.request({host:'127.0.0.1',port,path:route,method,headers:{'X-Workbench-Token':token,'X-Workbench-Session':session,'X-Workbench-Epoch':'0',...(method === 'POST' ? {Origin:`http://127.0.0.1:${port}`,'Content-Type':'application/json'} : {})}}, res => {let text=''; res.on('data',c => {text += c;}); res.on('end',() => resolve({status:res.statusCode ?? 0,text}));}); req.on('error',reject); req.end(value === undefined ? undefined : JSON.stringify(value));
  });
  try {
    const root = await call('/','GET'); const token = root.text.match(/content="([a-f0-9]{64})"/)?.[1] ?? '';
    const created = await call('/api/workbench/sessions','POST',{create:{title:'Synthetic',customerRef:'synthetic',profile:'business_only',responsibleStaffRole:'staff'}},token);
    const id = JSON.parse(created.text).session.sessionId as string; expect(id).toHaveLength(64);
    const imported = await call('/api/workbench/sessions','POST',{fileBase64:Buffer.from(JSON.stringify(syntheticEngagement())).toString('base64')},token);
    expect(imported.status).toBe(200); expect(JSON.parse(imported.text)).toMatchObject({sourceFormat:'engagement'});
    expect((await call('/api/workbench/session','GET',undefined,'wrong',id)).status).toBe(403);
    expect((await call('/api/workbench/session','GET',undefined,token,'')).status).toBe(403);
    expect((await call('/api/workbench/session','GET',undefined,token,'0'.repeat(64))).status).toBe(404);
    expect((await call('/api/workbench/session','GET',undefined,token,id)).status).toBe(200);
    const analysis = await call('/api/workbench/session/import/analyze','POST',{fileBase64:Buffer.from(JSON.stringify(fixture())).toString('base64'),expectedSnapshot:((await request(api,id)).body as {snapshot:unknown}).snapshot},token,id);
    expect(analysis.status).toBe(200); expect(JSON.parse(analysis.text)).toMatchObject({sourceFormat:'raw_v1',report:{executableValidation:'not_run'}});
    const analyzed=JSON.parse(analysis.text);expect((await call('/api/workbench/session/import/apply','POST',{mode:'cancel',analysisId:analyzed.analysisId,expectedSnapshot:analyzed.snapshot,expectedRelease:analyzed.releaseGuard},token,id)).status).toBe(200);
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});

it('requires an existing session credential, isolates sessions and invalidates on release or restart', async () => {
  const {api, store, runner, create} = setup(); const a = body(await create()).session!; const b = body(await create()).session!;
  expect(a.sessionId).not.toBe(b.sessionId); expect((await request(api, undefined)).status).toBe(403); expect((await request(api, '0'.repeat(64))).status).toBe(404);
  expect((await request(api, a.sessionId)).status).toBe(200);
  const reviewed = await request(api,a.sessionId); expect((await request(api, a.sessionId, 'release', {expectedRelease:reviewed.body.releaseGuard})).status).toBe(200); expect(runner.terminateFor).toHaveBeenCalledWith(a.sessionId); expect((await request(api, a.sessionId)).status).toBe(404); expect((await request(api, b.sessionId)).status).toBe(200);
  const fresh = setup(); expect((await request(fresh.api,b.sessionId)).status).toBe(404); expect(store.size).toBe(1);
});
it('does not return a newly created session released before creation resumes', async () => {
  const {store,create} = setup(); const original = store.create.bind(store); let release: () => void = () => undefined; let started: () => void = () => undefined;
  const gate = new Promise<void>(resolve => { release = resolve; }); const waiting = new Promise<void>(resolve => { started = resolve; }); let captured: Awaited<ReturnType<typeof store.create>>;
  const spy = jest.spyOn(store,'create').mockImplementation(async doc => { captured = await original(doc); started(); await gate; return captured; });
  try { const pending = create(); await waiting; if (!captured) throw new Error('missing'); await store.release(captured.id); release(); expect((await pending).status).toBe(404); }
  finally { release(); spy.mockRestore(); }
});
it('rejects stale, invalid and bad-reference edits without changing the session; commits a valid revision', async () => {
  const {api, store, create} = setup(); const id = body(await create()).session!.sessionId; const session = await store.get(id,false); if (!session) throw new Error('missing');
  const before = structuredClone(session.document);
  for (const input of [
    {expectedRevision:0,edit:{op:'set_context',patch:{title:'stale'}}},
    {expectedRevision:1,edit:{op:'invalid'}},
    {expectedRevision:1,edit:{op:'delete_record',type:'requirement',id:'req_00000001'}},
  ]) { const r = await editRequest(api,id,input); expect([409,422]).toContain(r.status); expect(session.document).toEqual(before); }
  expect((await request(api,id,'unrecognized',{})).status).toBe(404); expect(session.document).toEqual(before);
  const result = await editRequest(api,id,{expectedRevision:1,edit:{op:'set_context',patch:{title:'Updated'}}});
  expect(result.status).toBe(200); expect(body(result).document).toMatchObject({context:{title:'Updated'},revision:{number:2}}); expect(body(result).session?.dirty).toBe(true);
});
it('serializes competing edits so only one may advance the expected revision', async () => {
  const {api,create} = setup(); const id = body(await create()).session!.sessionId;
  const edit = (title:string) => editRequest(api,id,{expectedRevision:1,edit:{op:'set_context',patch:{title}}});
  const responses = await Promise.all([edit('first'), edit('second')]); expect(responses.map(r => r.status).sort()).toEqual([200,409]); expect(body(await request(api,id)).document?.revision.number).toBe(2);
});
it('does not expose a mutable reference to the stored session document', async () => {
  const {api,create} = setup(); const id = body(await create()).session!.sessionId;
  const read = body(await request(api,id)); if (!read.document) throw new Error('missing document');
  read.document.context.title = 'Mutated response';
  expect(body(await request(api,id)).document?.context.title).toBe('Synthetic');
});
it('requires explicit evidence clearing before a successful edit', async () => {
  const {api,store,create} = setup(); const id = body(await create()).session!.sessionId;
  const session = await store.get(id,false); if (!session) throw new Error('missing');
  session.technicalChecks = {map_synthetic:{ok:true,issues:[],goldenPassed:1,goldenTotal:1,coveredDesignDigest:'synthetic'}};
  session.contractValidation = {coveredContractDigest:'synthetic',ok:true,issues:[],reasons:[]};
  expect((await editRequest(api,id,{expectedRevision:0,edit:{op:'set_technical_fields',patch:{operatingNotes:'x'}}})).status).toBe(409);
  expect(session.technicalChecks.map_synthetic).toBeDefined(); expect(session.contractValidation).toBeDefined();
  expect((await editRequest(api,id,{expectedRevision:1,edit:{op:'set_technical_fields',patch:{operatingNotes:'x'}}})).status).toBe(409);
  const reviewed=await request(api,id); expect((await request(api,id,'clear-evidence',{expectedRelease:reviewed.body.releaseGuard})).status).toBe(200);
  expect((await editRequest(api,id,{expectedRevision:1,edit:{op:'set_technical_fields',patch:{operatingNotes:'x'}}})).status).toBe(200);
  expect(session.technicalChecks).toEqual({}); expect(session.contractValidation).toBeUndefined();
});
it('expires idle sessions, preserves polling semantics and enforces the session cap', async () => {
  const {api,store,create,advance} = setup(); const ids = [];
  for (let i=0;i<8;i++) { const response = await create(); expect(response.status).toBe(200); ids.push(body(response).session!.sessionId); }
  expect((await create()).status).toBe(429); advance(IDLE_MS-1); expect((await request(api,ids[0])).status).toBe(200);
  advance(1); expect((await request(api,ids[0])).status).toBe(404); expect((await create()).status).toBe(200); expect(store.size).toBeLessThanOrEqual(8);
});
it('requires confirmation of the exact current save before marking the session clean', async () => {
  const {api,create} = setup(); const id = body(await create()).session!.sessionId;
  const save = await request(api,id,'save',{}); const file = body(save).file!; expect(file.bytes).toContain('squire-engagement'); expect(body(save).session?.dirty).toBe(true);
  expect((await editRequest(api,id,{expectedRevision:1,edit:{op:'set_context',patch:{title:'Changed'}}})).status).toBe(200);
  expect((await request(api,id,'save',{confirm:{revision:file.revision,digest:file.digest}})).status).toBe(409); expect(body(await request(api,id)).session?.dirty).toBe(true);
  expect((await request(api,id,'save',{cancel:true})).status).toBe(200);const next = body(await request(api,id,'save',{})).file!; const confirmed = await request(api,id,'save',{confirm:{revision:next.revision,digest:next.digest}}); expect(confirmed.status).toBe(200); expect(body(confirmed).session?.dirty).toBe(false);
});
it('refuses to offer a saved file that exceeds the import byte limit', async () => {
  const {api,store,create} = setup(); const id = body(await create()).session!.sessionId;
  const session = await store.get(id,false); if (!session) throw new Error('missing');
  session.document.discovery.interviewNotes = 'x'.repeat(5 * 1024 * 1024);
  expect((await request(api,id,'save',{})).status).toBe(422); expect(session.dirty).toBe(true);
});
it('rejects a save if the document changes while the session is being rechecked', async () => {
  const {api,store,create} = setup(); const id = body(await create()).session!.sessionId;
  const session = await store.get(id,false); if (!session) throw new Error('missing');
  const original = store.get.bind(store); let release: () => void = () => undefined; let started: () => void = () => undefined;
  const gate = new Promise<void>(resolve => { release = resolve; }); const waiting = new Promise<void>(resolve => { started = resolve; });
  const spy = jest.spyOn(store,'get').mockImplementation(async (key, activity) => { if (activity) { started(); await gate; } return original(key,activity); });
  try {
    const saving = request(api,id,'save',{}); await waiting;
    session.document = {...session.document, context:{...session.document.context,title:'Changed while saving'}, revision:{...session.document.revision,number:2}};
    release(); expect((await saving).status).toBe(409); expect(session.dirty).toBe(true);
  } finally { release(); spy.mockRestore(); }
});
it('refuses an edit if the session is released while its activity check is pending', async () => {
  const {api,store,create} = setup(); const id = body(await create()).session!.sessionId;
  const session = await store.get(id,false); if (!session) throw new Error('missing');
  const before = structuredClone(session.document); const snapshot=((await request(api,id)).body as {snapshot:unknown}).snapshot; const original = store.get.bind(store); let release: () => void = () => undefined; let started: () => void = () => undefined;
  const gate = new Promise<void>(resolve => { release = resolve; }); const waiting = new Promise<void>(resolve => { started = resolve; });
  const spy = jest.spyOn(store,'get').mockImplementation(async (key, activity) => { if (activity) { started(); await gate; } return original(key,activity); });
  try {
    const edit = request(api,id,'edit',{expectedRevision:1,expectedSnapshot:snapshot,edit:{op:'set_context',patch:{title:'Not committed'}}}); await waiting;
    expect(await store.release(id)).toBe(true); release(); expect((await edit).status).toBe(409); expect(session.document).toEqual(before);
  } finally { release(); spy.mockRestore(); }
});
it('rejects a captured activity result if release occurs before its continuation', async () => {
  const {api,store,create} = setup(); const id = body(await create()).session!.sessionId;
  const session = await store.get(id,false); if (!session) throw new Error('missing'); const before = structuredClone(session.document);
  const snapshot=((await request(api,id)).body as {snapshot:unknown}).snapshot; const original = store.get.bind(store); let release: () => void = () => undefined; let started: () => void = () => undefined;
  const gate = new Promise<void>(resolve => { release = resolve; }); const waiting = new Promise<void>(resolve => { started = resolve; });
  const spy = jest.spyOn(store,'get').mockImplementation(async (key, activity) => { const captured = await original(key,activity); if (activity) { started(); await gate; } return captured; });
  try {
    const edit = request(api,id,'edit',{expectedRevision:1,expectedSnapshot:snapshot,edit:{op:'set_context',patch:{title:'Detached'}}}); await waiting;
    expect(await store.release(id)).toBe(true); release(); expect((await edit).status).toBe(409); expect(session.document).toEqual(before);
  } finally { release(); spy.mockRestore(); }
});
it('does not return a captured session after release while a read is pending', async () => {
  const {api,store,create} = setup(); const id = body(await create()).session!.sessionId;
  const original = store.get.bind(store); let release: () => void = () => undefined; let started: () => void = () => undefined;
  const gate = new Promise<void>(resolve => { release = resolve; }); const waiting = new Promise<void>(resolve => { started = resolve; }); let first = true;
  const spy = jest.spyOn(store,'get').mockImplementation(async (key, activity) => { const result = await original(key,activity); if (first) { first = false; started(); await gate; } return result; });
  try {
    const read = request(api,id); await waiting; expect(await store.release(id)).toBe(true); release();
    expect((await read).status).toBe(404);
  } finally { release(); spy.mockRestore(); }
});
it('does not overwrite a same-revision document change during the edit recheck', async () => {
  const {api,store,create} = setup(); const id = body(await create()).session!.sessionId;
  const session = await store.get(id,false); if (!session) throw new Error('missing');
  const snapshot=((await request(api,id)).body as {snapshot:unknown}).snapshot; const original = store.get.bind(store); let release: () => void = () => undefined; let started: () => void = () => undefined;
  const gate = new Promise<void>(resolve => { release = resolve; }); const waiting = new Promise<void>(resolve => { started = resolve; });
  const spy = jest.spyOn(store,'get').mockImplementation(async (key, activity) => { if (activity) { started(); await gate; } return original(key,activity); });
  try {
    const edit = request(api,id,'edit',{expectedRevision:1,expectedSnapshot:snapshot,edit:{op:'set_context',patch:{title:'Edit'}}}); await waiting;
    session.document = {...session.document, context:{...session.document.context,title:'Concurrent'}};
    release(); expect((await edit).status).toBe(409); expect(session.document.context.title).toBe('Concurrent');
  } finally { release(); spy.mockRestore(); }
});
it('does not commit an edit when the session expires during its activity recheck', async () => {
  const {api,store,create,advance} = setup(); const id = body(await create()).session!.sessionId;
  const session = await store.get(id,false); if (!session) throw new Error('missing'); const before = structuredClone(session.document);
  const snapshot=((await request(api,id)).body as {snapshot:unknown}).snapshot; const original = store.get.bind(store); let release: () => void = () => undefined; let started: () => void = () => undefined;
  const gate = new Promise<void>(resolve => { release = resolve; }); const waiting = new Promise<void>(resolve => { started = resolve; });
  const spy = jest.spyOn(store,'get').mockImplementation(async (key, activity) => { if (activity) { started(); await gate; } return original(key,activity); });
  try {
    const edit = request(api,id,'edit',{expectedRevision:1,expectedSnapshot:snapshot,edit:{op:'set_context',patch:{title:'Expired'}}}); await waiting;
    advance(IDLE_MS); release(); expect((await edit).status).toBe(409); expect(session.document).toEqual(before); expect(await store.get(id,false)).toBeUndefined();
  } finally { release(); spy.mockRestore(); }
});
function mappingEvidence(payload: unknown) {
  const mappings = (payload as {mappings:{id:string;fieldMappings:unknown[];goldenCases:unknown[]}[]}).mappings;
  return Object.fromEntries(mappings.map(m => {const checked = validateMappingSet(m.fieldMappings); return [m.id,{ok:true,issues:[],goldenPassed:m.goldenCases.length,goldenTotal:m.goldenCases.length,coveredDesignDigest:mappingDesignDigest({...m,fieldMappings:checked.ok ? checked.mappings : m.fieldMappings} as never)}];}));
}
async function computeSetup() {
  const context = setup(); const id = body(await context.create()).session!.sessionId; const session = await context.store.get(id,false); if (!session) throw new Error('missing');
  const doc = syntheticEngagement(); doc.technical.objects[1].keyFields = ['externalId']; session.document = doc;
  return {...context,id,session,mappingId:doc.technical.mappings[0].id};
}
async function nativeComputeSetup(runner = new ComputeRunner()) {
  const { store, advance, session, id, mappingId } = await computeSetup();
  const api = createWorkbenchApi({
    store,
    runner,
    authoring: { newId: () => { throw new Error('unexpected authoring'); }, now: () => T0 },
    now: () => T0,
  });
  return { api, store, advance, session, id, mappingId, runner };
}
it('does not fence an in-flight compute before its evidence transition finishes',async()=>{
 const {api,runner,id,session,mappingId}=await computeSetup();let finish!:()=>void;let started!:()=>void;const gate=new Promise<void>(r=>{finish=r;});const entered=new Promise<void>(r=>{started=r;});runner.run.mockImplementation(async(_id,operation,payload)=>{if(operation==='test_mappings'){started();await gate;return mappingEvidence(payload);}return {ok:true,issues:[],reasons:[]};});const operation=request(api,id,'test-mappings',{mappingIds:[mappingId]});await entered;const fence={method:'POST' as const,path:'/api/workbench/session/recovery-fence',sessionId:id,mutationEpoch:0,body:{fenceId:'f'.repeat(64)}};expect((await api.handle(fence)).status).toBe(409);finish();expect((await operation).status).toBe(200);expect(session.technicalChecks[mappingId]).toBeDefined();expect((await api.handle(fence)).status).toBe(200);
});
it('commits mapping and whole-contract evidence together with normalized design digests', async () => {
  const {api,runner,id,session,mappingId} = await computeSetup();
  runner.run.mockImplementation(async (_id, operation, payload) => operation === 'test_mappings' ? mappingEvidence(payload) : {ok:true,issues:[],reasons:[]});
  const response = await request(api,id,'test-mappings',{mappingIds:[mappingId]});
  expect(response.status).toBe(200); expect(runner.run.mock.calls.map(call => call[1])).toEqual(['test_mappings','validate_contract']);
  expect(session.technicalChecks[mappingId]).toMatchObject({ok:true,goldenPassed:1}); expect(session.contractValidation).toMatchObject({ok:true,coveredContractDigest:expect.stringMatching(/^[a-f0-9]{64}$/)});
  const returned = response.body as {results:Record<string,{ok:boolean}>; contractValidation:{ok:boolean}};
  returned.results[mappingId].ok = false; returned.contractValidation.ok = false;
  expect(session.technicalChecks[mappingId].ok).toBe(true); expect(session.contractValidation?.ok).toBe(true);
});
it('accepts evidence from the actual synthetic compute worker', async () => {
  jest.useRealTimers(); const {store} = setup(); let serial = 0;
  const runner = new ComputeRunner();
  const api = createWorkbenchApi({store,runner,authoring:{newId: prefix => `${prefix}_${(++serial).toString(16).padStart(8,'0')}`,now:() => '2026-01-01T00:00:00.000Z'},now:() => '2026-01-01T00:00:00.000Z'});
  const created = await api.handle({method:'POST',path:'/api/workbench/sessions',body:{create:{title:'Synthetic',customerRef:'synthetic',profile:'business_only',responsibleStaffRole:'staff'}}});
  const id = body(created).session!.sessionId; const session = await store.get(id,false); if (!session) throw new Error('missing');
  const doc = syntheticEngagement(); doc.technical.objects[1].keyFields = ['externalId']; session.document = doc;
  const mappingId = doc.technical.mappings[0].id;
  expect((await request(api,id,'test-mappings',{mappingIds:[mappingId]})).status).toBe(200);
  expect(session.technicalChecks[mappingId]).toMatchObject({ok:true,goldenPassed:1}); expect(session.contractValidation).toBeDefined();
}, 30000);
it('preserves the losing session deadline and release guard when mapping checks race for the runner', async () => {
  const busyWorker = path.resolve('tests/fixtures/blueprint-tutorial/busy-worker.cjs');
  const { api, store, advance, session, id, mappingId, runner } = await nativeComputeSetup(new ComputeRunner({ entry: busyWorker }));
  const owner = await store.create(session.document);
  if (!owner) throw new Error('missing competing session');
  const ownerView = await api.handle({ method: 'GET', path: '/api/workbench/session', sessionId: owner.id });
  const viewed = await api.handle({ method: 'GET', path: '/api/workbench/session', sessionId: id });
  const { snapshot, releaseGuard } = viewed.body as { snapshot: unknown; releaseGuard: string };
  expect(releaseGuard).toMatch(/^[a-f0-9]{64}$/);
  const before = store.envelope(session);
  advance(1234);
  const request = { method: 'POST' as const, path: '/api/workbench/session/test-mappings', mutationEpoch: 0 };
  const ownerInput = { mappingIds: [mappingId], expectedSnapshot: (ownerView.body as { snapshot: unknown }).snapshot };
  const controller = new AbortController();
  const running = api.handle({
    ...request,
    sessionId: owner.id,
    signal: controller.signal,
    body: ownerInput,
  });
  try {
    const refusal = await api.handle({ ...request, sessionId: id, body: { mappingIds: [mappingId], expectedSnapshot: snapshot } });
    const busy = { status: 409, body: { ok: false, error: 'compute_failed' } };
    expect(refusal).toEqual(busy);
    expect(await api.handle({ ...request, sessionId: owner.id, body: ownerInput })).toEqual(busy);
    expect(await api.handle({ ...request, sessionId: id, body: { mappingIds: [] } }))
      .toMatchObject({ status: 422, body: { error: 'invalid_mapping_selection' } });
    expect(await api.handle({
      ...request,
      sessionId: id,
      body: { mappingIds: [mappingId], expectedSnapshot: { digest: '0'.repeat(64), generation: 0 } },
    })).toMatchObject({ status: 409, body: { error: 'session_changed', releaseGuard } });
    const after = store.envelope(session);
    const release = await api.handle({
      ...request, path: '/api/workbench/session/release', sessionId: id, body: { expectedRelease: releaseGuard },
    });
    expect({ warnAt: after.warnAt, expiresAt: after.expiresAt, release }).toEqual({
      warnAt: before.warnAt,
      expiresAt: before.expiresAt,
      release: { status: 200, body: { ok: true, released: true } },
    });
  } finally {
    const ownerHeldSlot = runner.busy;
    controller.abort();
    await runner.terminateFor(owner.id);
    expect(await running).toMatchObject({ status: 499, body: { error: 'request_aborted' } });
    expect(ownerHeldSlot).toBe(true);
  }
  expect(runner.busy).toBe(false);
});
it('preserves the idle deadline and release guard when the launch heap policy refuses compute', async () => {
  const { api, store, advance, session, id, mappingId, runner } = await nativeComputeSetup();
  const reserve = jest.spyOn(runner, 'reserve');
  const viewed = await api.handle({ method: 'GET', path: '/api/workbench/session', sessionId: id });
  expect(viewed.status).toBe(200);
  const { snapshot, releaseGuard } = viewed.body as { snapshot: unknown; releaseGuard: string };
  expect(releaseGuard).toMatch(/^[a-f0-9]{64}$/);
  const before = store.envelope(session);
  advance(1234);
  const request = { method: 'POST' as const, sessionId: id, mutationEpoch: 0 };
  const prior = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = '--max-old-space-size=512';
  try {
    const refused = await api.handle({
      ...request,
      path: '/api/workbench/session/test-mappings',
      body: { mappingIds: [mappingId], expectedSnapshot: snapshot },
    });
    expect(refused).toMatchObject({ status: 422, body: { ok: false, error: 'compute_failed' } });
    expect(reserve).toHaveBeenCalledWith(id);
    expect(reserve).toHaveReturnedWith(422);
    expect(runner.busy).toBe(false);
    const after = store.envelope(session);
    const release = await api.handle({
      ...request,
      path: '/api/workbench/session/release',
      body: { expectedRelease: releaseGuard },
    });
    expect({ warnAt: after.warnAt, expiresAt: after.expiresAt, refused, release }).toEqual({
      warnAt: before.warnAt,
      expiresAt: before.expiresAt,
      refused: { status: 422, body: { ok: false, error: 'compute_failed' } },
      release: { status: 200, body: { ok: true, released: true } },
    });
  } finally {
    if (prior === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = prior;
  }
});
it('validates the snapshot and overwrite confirmation before a passive heap refusal', async () => {
  const { api, store, advance, session, id, mappingId } = await nativeComputeSetup();
  const evidence = { ok: false, issues: ['prior'], goldenPassed: 0, goldenTotal: 1, coveredDesignDigest: 'prior' };
  session.technicalChecks = { [mappingId]: evidence };
  const viewed = await api.handle({ method: 'GET', path: '/api/workbench/session', sessionId: id });
  const { snapshot, releaseGuard, releaseStateFingerprint, releaseGuardVersion } = viewed.body as { snapshot: unknown; releaseGuard: string; releaseStateFingerprint: string; releaseGuardVersion: number };
  const before = store.envelope(session);
  advance(1234);
  const request = { method: 'POST' as const, sessionId: id, mutationEpoch: 0 };
  const check = (input: unknown) => api.handle({ ...request, path: '/api/workbench/session/test-mappings', body: input });
  const selection = { mappingIds: [mappingId], expectedSnapshot: snapshot };
  const prior = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = '--max-old-space-size=512';
  try {
    const conflict = { status: 409, body: { ok: false, error: 'session_changed', releaseGuard, releaseStateFingerprint, releaseGuardVersion } };
    expect(await check({ ...selection, expectedSnapshot: { digest: '0'.repeat(64), generation: 0 } }))
      .toEqual(conflict);
    expect(await check(selection)).toEqual(conflict);
    expect(await check({ ...selection, confirmEvidenceOverwrite: true, expectedRelease: '0'.repeat(64) }))
      .toEqual(conflict);
    expect(await check({ ...selection, confirmEvidenceOverwrite: true, expectedRelease: releaseGuard }))
      .toEqual({ status: 422, body: { ok: false, error: 'compute_failed' } });
    expect(session.technicalChecks).toEqual({ [mappingId]: evidence });
    expect(store.envelope(session).expiresAt).toBe(before.expiresAt);
    expect(await api.handle({ ...request, path: '/api/workbench/session/clear-evidence', body: { expectedRelease: releaseGuard } }))
      .toMatchObject({ status: 200, body: { releaseReview: { technicalChecks: {} } } });
  } finally {
    if (prior === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = prior;
  }
});
it('leaves all evidence unchanged if the contract worker fails after mapping results', async () => {
  const {api,runner,id,session,mappingId} = await computeSetup();
  const old = {ok:false,issues:['prior'],goldenPassed:0,goldenTotal:1,coveredDesignDigest:'prior'};
  session.technicalChecks = {prior:old}; session.contractValidation = {ok:false,issues:['prior'],reasons:[],coveredContractDigest:'prior'};
  runner.run.mockImplementation(async (_id, operation, payload) => {if (operation === 'test_mappings') return mappingEvidence(payload); throw new ComputeError('oversize',413);});
  const viewed=await request(api,id); const refused = await request(api,id,'test-mappings',{mappingIds:[mappingId],expectedSnapshot:viewed.body.snapshot,expectedRelease:viewed.body.releaseGuard,confirmEvidenceOverwrite:true});
  expect(refused).toMatchObject({status:413,body:{ok:false,error:'contract_validation_unavailable_too_large'}});
  expect(session.technicalChecks).toEqual({prior:old}); expect(session.contractValidation).toEqual({ok:false,issues:['prior'],reasons:[],coveredContractDigest:'prior'});
});
it.each(['edit','release','expiry'] as const)('does not commit detached or stale mapping results after %s', async action => {
  const {api,store,runner,id,session,mappingId,advance} = await computeSetup(); let finish: () => void = () => undefined; let started: () => void = () => undefined;
  const gate = new Promise<void>(resolve => {finish = resolve;}); const waiting = new Promise<void>(resolve => {started = resolve;});
  runner.run.mockImplementation(async (_id, operation, payload) => {if (operation === 'test_mappings') {started(); await gate; return mappingEvidence(payload);} return {ok:true,issues:[],reasons:[]};});
  const pending = request(api,id,'test-mappings',{mappingIds:[mappingId]}); await waiting;
  if (action === 'edit') expect((await editRequest(api,id,{expectedRevision:1,edit:{op:'set_context',patch:{title:'Changed'}}})).status).toBe(200);
  else if (action === 'release') expect(await store.release(id)).toBe(true);
  else {advance(IDLE_MS); await store.sweep();}
  finish(); expect([404,409]).toContain((await pending).status); expect(session.technicalChecks).toEqual({}); expect(session.contractValidation).toBeUndefined(); expect(runner.run).toHaveBeenCalledTimes(1);
});
it.each(['edit','release','expiry'] as const)('does not commit evidence after %s during the contract run', async action => {
  const {api,store,runner,id,session,mappingId,advance} = await computeSetup(); let finish: () => void = () => undefined; let started: () => void = () => undefined;
  const gate = new Promise<void>(resolve => {finish = resolve;}); const waiting = new Promise<void>(resolve => {started = resolve;});
  runner.run.mockImplementation(async (_id, operation, payload) => {if (operation === 'test_mappings') return mappingEvidence(payload); started(); await gate; return {ok:true,issues:[],reasons:[]};});
  const pending = request(api,id,'test-mappings',{mappingIds:[mappingId]}); await waiting;
  if (action === 'edit') expect((await editRequest(api,id,{expectedRevision:1,edit:{op:'set_context',patch:{title:'Changed'}}})).status).toBe(200);
  else if (action === 'release') expect(await store.release(id)).toBe(true);
  else {advance(IDLE_MS); await store.sweep();}
  finish(); expect([404,409]).toContain((await pending).status); expect(session.technicalChecks).toEqual({}); expect(session.contractValidation).toBeUndefined();
});
it('refuses replacement while identical-document mapping checks are in flight', async () => {
  const {api,runner,id,session,mappingId} = await computeSetup(); let finish: () => void = () => undefined; let started: () => void = () => undefined;
  const gate = new Promise<void>(resolve => {finish = resolve;}); const waiting = new Promise<void>(resolve => {started = resolve;});
  runner.run.mockImplementation(async (_id, operation, payload) => {if (operation === 'test_mappings') return mappingEvidence(payload); started(); await gate; return {ok:true,issues:[],reasons:[]};});
  const pending = request(api,id,'test-mappings',{mappingIds:[mappingId]}); await waiting;
  const input = {fileBase64:Buffer.from(JSON.stringify(session.document)).toString('base64')}; expect((await request(api,id,'import/analyze',input)).status).toBe(200);
  expect((await request(api,id,'import/apply',{mode:'replace',confirmUnsaved:true})).status).toBe(409);
  finish(); expect((await pending).status).toBe(200); expect(session.pendingImport).toBeDefined(); expect(session.technicalChecks[mappingId]).toBeDefined(); expect(session.contractValidation).toBeDefined();
});
it('rejects worker evidence with a wrong digest or an impossible passed count without committing', async () => {
  const {api,runner,id,session,mappingId} = await computeSetup();
  for (const corrupt of ['digest','count']) {
    runner.run.mockImplementation(async (_id, operation, payload) => {
      if (operation !== 'test_mappings') return {ok:true,issues:[],reasons:[]};
      const evidence = mappingEvidence(payload) as Record<string,{coveredDesignDigest:string;goldenPassed:number}>;
      if (corrupt === 'digest') evidence[mappingId].coveredDesignDigest = '0'.repeat(64); else evidence[mappingId].goldenPassed = 0;
      return evidence;
    });
    expect((await request(api,id,'test-mappings',{mappingIds:[mappingId]})).status).toBe(422);
    expect(session.technicalChecks).toEqual({}); expect(session.contractValidation).toBeUndefined();
  }
});
it('batches more than ten selected mappings and commits only after whole-contract validation', async () => {
  const {api,runner,id,session,mappingId} = await computeSetup(); const original = session.document.technical.mappings[0];
  for (let i=2;i<=11;i++) session.document.technical.mappings.push({...structuredClone(original),id:`map_${i.toString(16).padStart(8,'0')}`});
  const ids = session.document.technical.mappings.map(m => m.id);
  runner.run.mockImplementation(async (_id, operation, payload) => operation === 'test_mappings' ? mappingEvidence(payload) : {ok:true,issues:[],reasons:[]});
  expect((await request(api,id,'test-mappings',{mappingIds:ids})).status).toBe(200);
  expect(runner.run.mock.calls.map(c => c[1])).toEqual(['test_mappings','test_mappings','validate_contract']);
  expect(Object.keys(session.technicalChecks)).toHaveLength(11); expect(session.technicalChecks[mappingId]).toBeDefined();
});
it('bounds accumulated batch evidence before committing or returning it', async () => {
  const {api,runner,id,session} = await computeSetup(); const original = session.document.technical.mappings[0];
  for (let i=2;i<=60;i++) session.document.technical.mappings.push({...structuredClone(original),id:`map_${i.toString(16).padStart(8,'0')}`});
  const ids = session.document.technical.mappings.map(m => m.id);
  runner.run.mockImplementation(async (_id, operation, payload) => {
    if (operation !== 'test_mappings') return {ok:true,issues:[],reasons:[]};
    const evidence = mappingEvidence(payload) as Record<string,{ok:boolean; issues:string[]; goldenPassed:number}>;
    for (const value of Object.values(evidence)) {value.ok = false; value.issues = Array(100).fill('x'.repeat(200)); value.goldenPassed = 0;}
    return evidence;
  });
  expect((await request(api,id,'test-mappings',{mappingIds:ids})).status).toBe(413);
  expect(session.technicalChecks).toEqual({}); expect(session.contractValidation).toBeUndefined();
});
it('does not stage an import when cancellation is observed during raw-v1 admission', async () => {
  const {api,store,create} = setup(); const id = body(await create()).session!.sessionId; const session = await store.get(id,false); if (!session) throw new Error('missing');
  const controller = new AbortController(); let finish: () => void = () => undefined; let started: () => void = () => undefined; const gate = new Promise<void>(resolve => {finish = resolve;}); const waiting = new Promise<void>(resolve => {started = resolve;});
  const original = rawV1Import.importRawV1; const spy = jest.spyOn(rawV1Import,'importRawV1').mockImplementation(async (raw,deps) => {started(); await gate; return original(raw,deps);});
  try {const pending = api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/import/analyze',sessionId:id,signal:controller.signal,body:{fileBase64:Buffer.from(JSON.stringify(fixture())).toString('base64'),expectedSnapshot:((await request(api,id)).body as {snapshot:unknown}).snapshot}}); await waiting; controller.abort(); finish(); expect((await pending).status).toBe(499); expect(session.pendingImport).toBeUndefined();}
  finally {finish(); spy.mockRestore();}
});
it('does not confirm a save when cancellation is observed before its commit', async () => {
  const {api,store,create} = setup(); const id = body(await create()).session!.sessionId; const session = await store.get(id,false); if (!session) throw new Error('missing'); const file = body(await request(api,id,'save',{})).file!;const reviewed=await request(api,id);const snapshot=reviewed.body.snapshot;const saveId=saveIds.get(api)!.get(id)!;
  const controller = new AbortController(); const original = store.get.bind(store); let finish: () => void = () => undefined; let started: () => void = () => undefined; const gate = new Promise<void>(resolve => {finish = resolve;}); const waiting = new Promise<void>(resolve => {started = resolve;});
  const spy = jest.spyOn(store,'get').mockImplementation(async (key,activity) => {if (activity) {started(); await gate;} return original(key,activity);});
  try {const pending = api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/save',sessionId:id,signal:controller.signal,body:{expectedSnapshot:snapshot,expectedRelease:reviewed.body.releaseGuard,confirm:{revision:file.revision,digest:file.digest,saveId}}}); await waiting; controller.abort(); finish(); expect((await pending).status).toBe(499); expect(session.dirty).toBe(true); expect(session.document.revision.savedAt).toBeUndefined();}
  finally {finish(); spy.mockRestore();}
});
it('does not commit compute evidence when cancellation is observed before a worker result', async () => {
  const {api,runner,id,session,mappingId} = await computeSetup(); const controller = new AbortController(); let finish: () => void = () => undefined; let started: () => void = () => undefined; const gate = new Promise<void>(resolve => {finish = resolve;}); const waiting = new Promise<void>(resolve => {started = resolve;});
  runner.run.mockImplementation(async (_id,operation,payload) => {if (operation === 'test_mappings') {started(); await gate; return mappingEvidence(payload);} return {ok:true,issues:[],reasons:[]};});
  const snapshot=((await request(api,id)).body as {snapshot:unknown}).snapshot;const pending = api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/test-mappings',sessionId:id,signal:controller.signal,body:{mappingIds:[mappingId],expectedSnapshot:snapshot}}); await waiting; controller.abort(); finish();
  expect((await pending).status).toBe(499); expect(session.technicalChecks).toEqual({}); expect(session.contractValidation).toBeUndefined(); expect(runner.run).toHaveBeenCalledTimes(1);
});
it('cleans up a newly allocated session if cancellation precedes creation response', async () => {
  const {api,store} = setup(); const controller = new AbortController(); const original = store.create.bind(store); let finish: () => void = () => undefined; let started: () => void = () => undefined; let captured: Awaited<ReturnType<typeof store.create>>;
  const gate = new Promise<void>(resolve => {finish = resolve;}); const waiting = new Promise<void>(resolve => {started = resolve;});
  const spy = jest.spyOn(store,'create').mockImplementation(async document => {captured = await original(document); started(); await gate; return captured;});
  try {
    const pending = api.handle({method:'POST',path:'/api/workbench/sessions',signal:controller.signal,body:{create:{title:'Synthetic',customerRef:'synthetic',profile:'business_only',responsibleStaffRole:'staff'}}});
    await waiting; controller.abort(); finish(); expect((await pending).status).toBe(499); if (!captured) throw new Error('missing'); expect(await store.get(captured.id,false)).toBeUndefined(); expect(store.size).toBe(0);
  } finally {finish(); spy.mockRestore();}
});
it('does not clear pending import or retain a new session if cancellation occurs during allocation', async () => {
  const {api,store,create} = setup(); const id = body(await create()).session!.sessionId; const session = await store.get(id,false); if (!session) throw new Error('missing');
  const analyzed=await request(api,id,'import/analyze',{fileBase64:Buffer.from(JSON.stringify(fixture())).toString('base64')});expect(analyzed.status).toBe(200); const prior = session.pendingImport;
  const controller = new AbortController(); const original = store.create.bind(store); let finish: () => void = () => undefined; let started: () => void = () => undefined; let child: Awaited<ReturnType<typeof store.create>>;
  const gate = new Promise<void>(resolve => {finish = resolve;}); const waiting = new Promise<void>(resolve => {started = resolve;});
  const spy = jest.spyOn(store,'create').mockImplementation(async document => {child = await original(document); started(); await gate; return child;});
  try {const pending = api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/import/apply',sessionId:id,signal:controller.signal,body:{mode:'new_session',analysisId:analyses.get(api)!.get(id)!.analysisId,expectedSnapshot:analyses.get(api)!.get(id)!.snapshot,expectedRelease:analyzed.body.releaseGuard}}); await waiting; controller.abort(); finish(); expect((await pending).status).toBe(499); if (!child) throw new Error('missing'); expect(await store.get(child.id,false)).toBeUndefined(); expect(session.pendingImport).toBe(prior); expect(store.size).toBe(1);}
  finally {finish(); spy.mockRestore();}
});
it('does not commit a baseline if cancellation is observed before the synchronous commit', async () => {
  let serial=0; let cancelDuringBaseline=false; const controller = new AbortController(); const store = new SessionStore();
  const authoring:AuthoringDeps={newId:prefix => `${prefix}_${(++serial).toString(16).padStart(8,'0')}`,now:() => {if(cancelDuringBaseline) controller.abort(); return T0;}};
  const runner={terminateFor:async () => undefined,run:async ():Promise<unknown> => {throw new Error('unexpected compute');}};
  const api=createWorkbenchApi({store,runner,authoring,now:() => T0}); const created=await api.handle({method:'POST',path:'/api/workbench/sessions',body:{create:{title:'Synthetic',customerRef:'synthetic',profile:'business_only',responsibleStaffRole:'staff'}}});
  const id=body(created).session!.sessionId; const session=await store.get(id,false); if(!session) throw new Error('missing'); cancelDuringBaseline=true;
  const result=await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/baseline',sessionId:id,signal:controller.signal,body:{expectedRevision:1,expectedSnapshot:(created.body as {snapshot:unknown}).snapshot}});
  expect(result.status).toBe(499); expect(session.document.revision.number).toBe(1); expect(session.document.history.baselines).toHaveLength(0);
});
it('admits exact-limit quote-dense compact native input and refuses an oversized save without mutation', async () => {
  const {api,store} = setup(); const doc = syntheticEngagement();
  doc.technical.v1.transformations = Array.from({length:130}, () => '"'.repeat(20000));
  const limit = 5*1024*1024; const remainder = limit - Buffer.byteLength(JSON.stringify(doc)) - 3;
  expect(remainder).toBeGreaterThan(0); expect(remainder).toBeLessThanOrEqual(40000);
  doc.technical.v1.transformations.push('"'.repeat(Math.floor(remainder / 2)) + (remainder % 2 ? 'x' : ''));
  const raw = JSON.stringify(doc); expect(Buffer.byteLength(raw)).toBe(limit);
  expect(Buffer.byteLength(serializeEngagement(doc,'2000-01-01T00:00:00.000Z'))).toBeGreaterThan(limit);
  expect(parseEngagementFile(raw,{mode:'p2c'}).ok).toBe(true);
  const opened = await api.handle({method:'POST',path:'/api/workbench/sessions',body:{fileBase64:Buffer.from(raw).toString('base64')}});
  expect(opened.status).toBe(200); const id = body(opened).session!.sessionId; const session = await store.get(id,false); if (!session) throw new Error('missing');
  const before = structuredClone(session.document); const dryPreview=await api.handle({method:'POST',path:`/api/workbench/sessions/${id}/readiness/dry-run`,sessionId:id,mutationEpoch:0,body:{expectedRevision:session.document.revision.number,expectedSnapshot:(opened.body as {snapshot:unknown}).snapshot,expectedReplacementGeneration:0,edit:{op:'set_context',patch:{title:'Edited'}}}}); expect(dryPreview).toMatchObject({status:422,body:{error:'repair_confirmation_required'}}); const edit=await request(api,id,'edit',{expectedRevision:session.document.revision.number,expectedSnapshot:(opened.body as {snapshot:unknown}).snapshot,edit:{op:'set_context',patch:{title:'Edited'}}});expect(edit).toMatchObject({status:422,body:{error:'repair_confirmation_required'}});expect(session.document).toEqual(before);const analyzed = await request(api,id,'import/analyze',{fileBase64:Buffer.from(raw).toString('base64')});
  expect(analyzed.status).toBe(200); expect(analyzed.body).toMatchObject({comparison:{verdict:'identical'}});
  const saved = await request(api,id,'save',{}); expect(saved).toMatchObject({status:422,body:{error:'save_too_large'}}); expect(session.document).toEqual(before);
  const over = await api.handle({method:'POST',path:'/api/workbench/sessions',body:{fileBase64:Buffer.from(raw + ' ').toString('base64')}}); expect(over.status).toBe(413); expect(store.size).toBe(1);
},30000);
it('does not record acceptance when cancellation is observed during authoring', async () => {
  let serial=0; let cancel=false; const controller=new AbortController(); const store=new SessionStore();
  const authoring:AuthoringDeps={newId:prefix => `${prefix}_${(++serial).toString(16).padStart(8,'0')}`,now:() => {if(cancel) controller.abort(); return T0;}};
  const runner={terminateFor:async () => undefined,run:async ():Promise<unknown> => {throw new Error('unexpected');}}; const api=createWorkbenchApi({store,runner,authoring,now:() => T0});
  const created=await api.handle({method:'POST',path:'/api/workbench/sessions',body:{create:{title:'Synthetic',customerRef:'synthetic',profile:'business_only',responsibleStaffRole:'staff'}}}); const id=body(created).session!.sessionId;
  expect((await request(api,id,'baseline',{expectedRevision:1})).status).toBe(200); const session=await store.get(id,false); if(!session) throw new Error('missing'); const before=structuredClone(session.document); const snapshot=((await request(api,id)).body as {snapshot:unknown}).snapshot;cancel=true;
  const result=await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/acceptance',sessionId:id,signal:controller.signal,body:{expectedRevision:2,expectedSnapshot:snapshot,baselineId:session.document.history.baselines[0].id,audience:'internal_full',actorRole:'sponsor',actorRef:'synthetic',sourceRef:'meeting',disposition:'accepted',conditions:[]}});
  expect(result.status).toBe(499); expect(session.document).toEqual(before);
});
it.each(['save-cancel','import-replace'] as const)('preserves staged state when %s is aborted before the session recheck', async operation => {
  const {api,store,create}=setup(); const id=body(await create()).session!.sessionId; const session=await store.get(id,false); if(!session) throw new Error('missing');
  const file=body(await request(api,id,'save',{})).file!;
  if(operation === 'import-replace') {expect((await request(api,id,'save',{cancel:true})).status).toBe(200); expect((await request(api,id,'import/analyze',{fileBase64:Buffer.from(JSON.stringify(fixture())).toString('base64')})).status).toBe(200);}
  const prior=structuredClone(session.document); const priorImport=session.pendingImport; const original=store.get.bind(store); let finish:()=>void=()=>undefined; let started:()=>void=()=>undefined;
  const gate=new Promise<void>(r => {finish=r;}); const waiting=new Promise<void>(r => {started=r;}); const spy=jest.spyOn(store,'get').mockImplementation(async (key,activity) => {started(); await gate; return original(key,activity);}); const controller=new AbortController();
  try {
    const pending=api.handle({mutationEpoch:0,method:'POST',path:operation === 'save-cancel' ? '/api/workbench/session/save' : '/api/workbench/session/import/apply',sessionId:id,signal:controller.signal,body:operation === 'save-cancel' ? {cancel:true} : {mode:'replace',confirmUnsaved:true}});
    await waiting; controller.abort(); finish(); expect((await pending).status).toBe(499); expect(session.document).toEqual(prior); expect(session.pendingImport).toBe(priorImport);
  } finally {finish(); spy.mockRestore();}
  if(operation === 'save-cancel') expect((await request(api,id,'save',{confirm:{revision:file.revision,digest:file.digest}})).status).toBe(200);
});
it('does not run an aborted operation waiting in the per-session queue', async () => {
  const {api,store,create}=setup(); const id=body(await create()).session!.sessionId; const session=await store.get(id,false); if(!session) throw new Error('missing');
  const snapshot=((await request(api,id)).body as {snapshot:unknown}).snapshot; const original=store.get.bind(store); let finish:()=>void=()=>undefined; let started:()=>void=()=>undefined; let held=false;
  const gate=new Promise<void>(r => {finish=r;}); const waiting=new Promise<void>(r => {started=r;}); const spy=jest.spyOn(store,'get').mockImplementation(async (key,activity) => {if(!held){held=true;started();await gate;} return original(key,activity);});
  const controller=new AbortController();
  try {
    const first=request(api,id,'edit',{expectedRevision:1,expectedSnapshot:snapshot,edit:{op:'set_context',patch:{title:'First'}}}); await waiting;
    const second=api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/edit',sessionId:id,signal:controller.signal,body:{expectedRevision:2,edit:{op:'set_context',patch:{title:'Second'}}}});
    controller.abort(); finish(); expect((await first).status).toBe(200); expect((await second).status).toBe(499); expect(session.document.context.title).toBe('First'); expect(session.document.revision.number).toBe(2);
  } finally {finish(); spy.mockRestore();}
});
it('atomically checks reviewed document digest and generation before applying an edit', async () => {
  const {api,store,create}=setup(); const created=await create(); const opened=created.body as {session:{sessionId:string;revision:number};snapshot:{digest:string;generation:number}}; const id=opened.session.sessionId; const session=await store.get(id,false); if(!session) throw new Error('missing');
  expect(opened.snapshot).toMatchObject({digest:expect.stringMatching(/^[a-f0-9]{64}$/),generation:0});
  const stale=structuredClone(session.document); stale.context.title='Same revision replacement'; session.document=stale;
  const rejected=await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/edit',sessionId:id,body:{expectedRevision:opened.session.revision,expectedSnapshot:opened.snapshot,edit:{op:'set_context',patch:{purpose:'Pending'}}}});
  expect(rejected.status).toBe(409); expect(session.document.context.purpose).toBe('');
  const fresh=await request(api,id); const snapshot=(fresh.body as {snapshot:{digest:string;generation:number}}).snapshot;
  const applied=await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/edit',sessionId:id,body:{expectedRevision:1,expectedSnapshot:snapshot,edit:{op:'set_context',patch:{purpose:'Pending'}}}});
  expect(applied.status).toBe(200); expect(session.document.context.purpose).toBe('Pending');
  const replay=await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/edit',sessionId:id,body:{expectedRevision:1,expectedSnapshot:snapshot,edit:{op:'set_context',patch:{purpose:'Duplicate'}}}}); expect(replay.status).toBe(409); expect(session.document.context.purpose).toBe('Pending');
});
it('rejects a reviewed snapshot after an identical same-revision replacement', async () => {
  const {api,store,create}=setup(); const opened=await create(); const data=opened.body as {session:{sessionId:string};snapshot:{digest:string;generation:number}}; const id=data.session.sessionId; const session=await store.get(id,false); if(!session) throw new Error('missing');
  const source=Buffer.from(JSON.stringify(session.document)).toString('base64'); expect((await request(api,id,'import/analyze',{fileBase64:source})).status).toBe(200); expect((await request(api,id,'import/apply',{mode:'replace',confirmUnsaved:true})).status).toBe(200);
  const latest=(await request(api,id)).body as {snapshot:{digest:string;generation:number}}; expect(latest.snapshot.digest).toBe(data.snapshot.digest); expect(latest.snapshot.generation).toBe(data.snapshot.generation+1);
  const result=await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/edit',sessionId:id,body:{expectedRevision:1,expectedSnapshot:data.snapshot,edit:{op:'set_context',patch:{title:'Wrong generation'}}}}); expect(result.status).toBe(409); expect(session.document.context.title).toBe('Synthetic');
});
it('rechecks full reviewed snapshot at the synchronous edit commit', async () => {
  const {api,store,create}=setup(); const opened=await create();const data=opened.body as {session:{sessionId:string};snapshot:{digest:string;generation:number}};const id=data.session.sessionId;const session=await store.get(id,false);if(!session)throw new Error('missing');
  const original=store.get.bind(store);let finish:()=>void=()=>undefined;let started:()=>void=()=>undefined;const gate=new Promise<void>(resolve=>{finish=resolve;});const waiting=new Promise<void>(resolve=>{started=resolve;});
  const spy=jest.spyOn(store,'get').mockImplementation(async (key,activity)=>{if(activity){started();await gate;}return original(key,activity);});
  try {const pending=api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/edit',sessionId:id,body:{expectedRevision:1,expectedSnapshot:data.snapshot,edit:{op:'set_context',patch:{purpose:'Pending'}}}});await waiting;session.document.revision.savedAt='2026-02-01T00:00:00.000Z';finish();expect((await pending).status).toBe(409);expect(session.document.context.purpose).toBe('');}
  finally {finish();spy.mockRestore();}
});

it.each(['fieldMappings','goldenCases'] as const)('requires a full snapshot for mapping %s replacements at the API boundary', async key => {
  const {api,store,create}=setup();const opened=await create();const data=opened.body as {session:{sessionId:string};snapshot:{digest:string;generation:number}};const id=data.session.sessionId;const session=await store.get(id,false);if(!session)throw new Error('missing');session.document=syntheticEngagement();const initial=await request(api,id);const snapshot=(initial.body as {snapshot:{digest:string;generation:number}}).snapshot;const mapping=session.document.technical.mappings[0];const edit={op:'update_record',type:'mapping',id:mapping.id,patch:{[key]:structuredClone(mapping[key])}};const before=structuredClone(session.document);const unguarded=await request(api,id,'edit',{expectedRevision:before.revision.number,edit});expect(unguarded.status).toBe(422);expect(session.document).toEqual(before);expect((await request(api,id,'edit',{expectedRevision:before.revision.number,expectedSnapshot:snapshot,edit})).status).toBe(200);
});

it.each(['consumers','overrides','commercial','inclusion','tolerance'] as const)('requires an API snapshot for wholesale %s updates',async kind=>{
  const {api,store,create}=setup();const opened=await create();const id=(opened.body as {session:{sessionId:string}}).session.sessionId;const session=await store.get(id,false);if(!session)throw new Error('missing');session.document=syntheticEngagement();const snapshot=((await request(api,id)).body as {snapshot:{digest:string;generation:number}}).snapshot;const document=session.document;const edit=kind==='commercial'?{op:'set_delivery_fields',patch:{commercialInputs:{...document.delivery.commercialInputs,disposition:'unknown'}}}:kind==='inclusion'?{op:'update_record',type:'inclusion',id:document.scope.inclusions[0].id,patch:{disposition:{kind:'unresolved',ownerRole:'owner',condition:'review'}}}:kind==='tolerance'?{op:'update_record',type:'acceptance_criterion',id:document.delivery.acceptanceCriteria[0].id,patch:{tolerance:{required:false}}}:{op:'update_record',type:'ownership',id:document.technical.ownership[0].id,patch:kind==='consumers'?{consumerSystemIds:[...document.technical.ownership[0].consumerSystemIds]}:{fieldOverrides:[...document.technical.ownership[0].fieldOverrides]}};
  const before=structuredClone(document);expect((await request(api,id,'edit',{expectedRevision:before.revision.number,edit})).status).toBe(422);expect(session.document).toEqual(before);session.document.context.title='Concurrent synthetic change';expect((await request(api,id,'edit',{expectedRevision:before.revision.number,expectedSnapshot:snapshot,edit})).status).toBe(409);expect(session.document.context.title).toBe('Concurrent synthetic change');session.document.context.title=before.context.title;expect((await request(api,id,'edit',{expectedRevision:before.revision.number,expectedSnapshot:snapshot,edit})).status).toBe(200);
});

it('requires snapshots for narrow scalar risk and inclusion patches',async()=>{
  const {api,store,create}=setup();const opened=await create();const id=(opened.body as {session:{sessionId:string}}).session.sessionId;const session=await store.get(id,false);if(!session)throw new Error('missing');session.document=syntheticEngagement();const risk=session.document.scope.risks[0];const riskEdit={op:'update_record',type:'risk',id:risk.id,patch:{severity:'high'}};expect((await request(api,id,'edit',{expectedRevision:session.document.revision.number,edit:riskEdit})).status).toBe(422);expect((await editRequest(api,id,{expectedRevision:session.document.revision.number,edit:riskEdit})).status).toBe(200);const inclusion=session.document.scope.inclusions[0];const inclusionEdit={op:'update_record',type:'inclusion',id:inclusion.id,patch:{statement:'Edited'}};expect((await request(api,id,'edit',{expectedRevision:session.document.revision.number,edit:inclusionEdit})).status).toBe(422);expect((await editRequest(api,id,{expectedRevision:session.document.revision.number,edit:inclusionEdit})).status).toBe(200);
});

it('rejects a stale copied commercial object after a same-revision change',async()=>{
  const {api,store,create}=setup();const opened=await create();const id=(opened.body as {session:{sessionId:string}}).session.sessionId;const session=await store.get(id,false);if(!session)throw new Error('missing');session.document=syntheticEngagement();const snapshot=((await request(api,id)).body as {snapshot:{digest:string;generation:number}}).snapshot;const copied={...session.document.delivery.commercialInputs,disposition:'unknown'};const revision=session.document.revision.number;session.document.delivery.commercialInputs.internalNotes='Concurrent synthetic notes';const edit={op:'set_delivery_fields',patch:{commercialInputs:copied}};expect((await request(api,id,'edit',{expectedRevision:revision,edit})).status).toBe(422);expect((await request(api,id,'edit',{expectedRevision:revision,expectedSnapshot:snapshot,edit})).status).toBe(409);expect(session.document.delivery.commercialInputs.internalNotes).toBe('Concurrent synthetic notes');
});

it('rejects a snapshot from another session with identical document and generation',async()=>{
  const {api,store,create}=setup();const first=await create();const second=await create();const a=first.body as {session:{sessionId:string};snapshot:{digest:string;generation:number}};const b=second.body as {session:{sessionId:string};snapshot:{digest:string;generation:number}};const secondSession=await store.get(b.session.sessionId,false);if(!secondSession)throw new Error('missing');const firstSession=await store.get(a.session.sessionId,false);if(!firstSession)throw new Error('missing');secondSession.document=structuredClone(firstSession.document);const before=structuredClone(secondSession.document);const secondSnapshot=((await request(api,b.session.sessionId)).body as {snapshot:unknown}).snapshot;expect(await request(api,b.session.sessionId,'edit',{expectedRevision:before.revision.number,expectedSnapshot:a.snapshot,edit:{op:'set_context',patch:{title:'Wrong session'}}})).toMatchObject({status:409});expect(secondSession.document).toEqual(before);expect(await request(api,b.session.sessionId,'edit',{expectedRevision:before.revision.number,expectedSnapshot:secondSnapshot,edit:{op:'set_context',patch:{title:'Right session'}}})).toMatchObject({status:200});
});

it('requires a snapshot for new records and permits a guarded add',async()=>{
  const {api,create}=setup();const opened=await create();const value=opened.body as {session:{sessionId:string;revision:number};snapshot:unknown};const edit={op:'add_record',type:'outcome',record:{statement:'Synthetic outcome',shareable:false}};expect((await request(api,value.session.sessionId,'edit',{expectedRevision:value.session.revision,edit})).status).toBe(422);expect((await request(api,value.session.sessionId,'edit',{expectedRevision:value.session.revision,expectedSnapshot:value.snapshot,edit})).status).toBe(200);
});

it('refuses a baseline made against a replaced same-revision document',async()=>{
  const {api,store,create}=setup();const opened=await create();const data=opened.body as {session:{sessionId:string;revision:number};snapshot:unknown};const id=data.session.sessionId;const session=await store.get(id,false);if(!session)throw new Error('missing');const replacement=structuredClone(session.document);replacement.context.title='Replacement';expect((await request(api,id,'import/analyze',{fileBase64:Buffer.from(JSON.stringify(replacement)).toString('base64')})).status).toBe(200);expect((await request(api,id,'import/apply',{mode:'replace',confirmUnsaved:true})).status).toBe(200);const before=structuredClone(session.document);expect((await request(api,id,'baseline',{expectedRevision:data.session.revision,expectedSnapshot:data.snapshot})).status).toBe(409);expect(session.document).toEqual(before);
});
it('refuses to apply an import after a different analysis superseded the reviewed file',async()=>{
  const {api,store,create}=setup();const opened=await create();const id=(opened.body as {session:{sessionId:string}}).session.sessionId;const session=await store.get(id,false);if(!session)throw new Error('missing');const one=structuredClone(session.document);one.context.title='File one';const two=structuredClone(session.document);two.context.title='File two';const first=await request(api,id,'import/analyze',{fileBase64:Buffer.from(JSON.stringify(one)).toString('base64')});expect(first.status).toBe(200);expect((await request(api,id,'import/analyze',{fileBase64:Buffer.from(JSON.stringify(two)).toString('base64')})).status).toBe(200);const before=structuredClone(session.document);expect((await request(api,id,'import/apply',{mode:'replace',confirmUnsaved:true,analysisId:first.body.analysisId,expectedSnapshot:first.body.snapshot})).status).toBe(409);expect(session.document).toEqual(before);
});

it.each(['replace','cancel','new_session'] as const)('refuses %s for a superseded import analysis and leaves the new analysis intact',async mode=>{
  const {api,store,create}=setup();const opened=await create();const id=(opened.body as {session:{sessionId:string}}).session.sessionId;const session=await store.get(id,false);if(!session)throw new Error('missing');const one=structuredClone(session.document);one.context.title='One';const two=structuredClone(session.document);two.context.title='Two';const first=await request(api,id,'import/analyze',{fileBase64:Buffer.from(JSON.stringify(one)).toString('base64')});const second=await request(api,id,'import/analyze',{fileBase64:Buffer.from(JSON.stringify(two)).toString('base64')});const before=structuredClone(session.document);const staged=session.pendingImport;const size=store.size;expect(first.body.analysisId).not.toBe(second.body.analysisId);expect((await request(api,id,'import/apply',{mode,confirmUnsaved:true,analysisId:first.body.analysisId,expectedSnapshot:first.body.snapshot})).status).toBe(409);expect(session.document).toEqual(before);expect(session.pendingImport).toBe(staged);expect(store.size).toBe(size);expect((await request(api,id,'import/apply',{mode:'cancel',analysisId:second.body.analysisId,expectedSnapshot:second.body.snapshot})).status).toBe(200);
});
it.each(['acceptance','packages'] as const)('rejects %s against a same-revision replaced document',async action=>{
  const {api,store,create}=setup();const opened=await create();const id=(opened.body as {session:{sessionId:string}}).session.sessionId;expect((await request(api,id,'baseline',{expectedRevision:1})).status).toBe(200);const reviewed=(await request(api,id)).body as {snapshot:unknown};const session=await store.get(id,false);if(!session)throw new Error('missing');const baselineId=session.document.history.baselines[0].id;const replacement=structuredClone(session.document);replacement.context.title='Replaced';expect((await request(api,id,'import/analyze',{fileBase64:Buffer.from(JSON.stringify(replacement)).toString('base64')})).status).toBe(200);expect((await request(api,id,'import/apply',{mode:'replace',confirmUnsaved:true})).status).toBe(200);const before=structuredClone(session.document);const data={expectedRevision:2,expectedSnapshot:reviewed.snapshot,baselineId,audience:'internal_full',...(action==='acceptance'?{actorRole:'sponsor',actorRef:'synthetic',sourceRef:'meeting',disposition:'accepted',conditions:[]}:{})};expect((await request(api,id,action,data)).status).toBe(409);expect(session.document).toEqual(before);
});
it('does not allow one session to apply another session analysis',async()=>{
  const {api,create}=setup();const a=await create();const b=await create();const aid=(a.body as {session:{sessionId:string}}).session.sessionId;const bid=(b.body as {session:{sessionId:string}}).session.sessionId;const input={fileBase64:Buffer.from(JSON.stringify(syntheticEngagement())).toString('base64')};const first=await request(api,aid,'import/analyze',input);const second=await request(api,bid,'import/analyze',input);expect((await request(api,bid,'import/apply',{mode:'cancel',analysisId:first.body.analysisId,expectedSnapshot:first.body.snapshot})).status).toBe(409);expect((await request(api,bid,'import/apply',{mode:'cancel',analysisId:second.body.analysisId,expectedSnapshot:second.body.snapshot})).status).toBe(200);
});

it('does not prepare a save against a same-revision replacement',async()=>{
  const {api,store,create}=setup();const opened=await create();const data=opened.body as {session:{sessionId:string};snapshot:unknown};const id=data.session.sessionId;const session=await store.get(id,false);if(!session)throw new Error('missing');const replacement=structuredClone(session.document);replacement.context.title='Replaced';expect((await request(api,id,'import/analyze',{fileBase64:Buffer.from(JSON.stringify(replacement)).toString('base64')})).status).toBe(200);expect((await request(api,id,'import/apply',{mode:'replace',confirmUnsaved:true})).status).toBe(200);expect((await request(api,id,'save',{expectedSnapshot:data.snapshot})).status).toBe(409);
});

it('binds save cancellation and confirmation to the offered candidate',async()=>{
  const {api,store,create}=setup();const opened=await create();const id=(opened.body as {session:{sessionId:string}}).session.sessionId;const session=await store.get(id,false);if(!session)throw new Error('missing');const prepared=await request(api,id,'save',{});expect(prepared.status).toBe(200);const file=prepared.body.file as {revision:number;digest:string;saveId:string};const snapshot=prepared.body.snapshot;const before=structuredClone(session.document);expect((await request(api,id,'save',{expectedSnapshot:snapshot})).status).toBe(409);expect((await request(api,id,'save',{expectedSnapshot:snapshot,cancel:true,saveId:'f'.repeat(64)})).status).toBe(409);expect((await request(api,id,'save',{expectedSnapshot:snapshot,confirm:{revision:file.revision,digest:file.digest,saveId:'f'.repeat(64)}})).status).toBe(409);expect(session.document).toEqual(before);expect((await request(api,id,'save',{expectedSnapshot:snapshot,cancel:true,saveId:file.saveId})).status).toBe(200);expect((await request(api,id,'save',{expectedSnapshot:snapshot,cancel:true,saveId:file.saveId})).status).toBe(409);expect(session.dirty).toBe(true);
});
it('rejects import analysis against a stale same-revision snapshot',async()=>{
  const {api,store,create}=setup();const opened=await create();const data=opened.body as {session:{sessionId:string};snapshot:unknown};const id=data.session.sessionId;const session=await store.get(id,false);if(!session)throw new Error('missing');session.document.context.title='Concurrent synthetic change';const before=structuredClone(session.document);expect((await request(api,id,'import/analyze',{expectedSnapshot:data.snapshot,fileBase64:Buffer.from(JSON.stringify(syntheticEngagement())).toString('base64')})).status).toBe(409);expect(session.document).toEqual(before);expect(session.pendingImport).toBeUndefined();
});

it.each(['baseline','acceptance','packages','import/analyze','save'] as const)('rejects %s without the reviewed snapshot',async action=>{
  const {api,create}=setup();const opened=await create();const id=(opened.body as {session:{sessionId:string}}).session.sessionId;const payload=action==='baseline'?{expectedRevision:1}:action==='acceptance'?{expectedRevision:1,baselineId:'bl_00000001',audience:'internal_full',actorRole:'sponsor',actorRef:'synthetic',sourceRef:'meeting',disposition:'accepted',conditions:[]}:action==='packages'?{expectedRevision:1,baselineId:'bl_00000001',audience:'internal_full'}:action==='import/analyze'?{fileBase64:Buffer.from(JSON.stringify(syntheticEngagement())).toString('base64')}:{};expect((await api.handle({mutationEpoch:0,method:'POST',path:`/api/workbench/session/${action}`,sessionId:id,body:payload})).status).toBe(422);
});

it('rejects mapping evidence when full snapshot metadata changes during a worker run',async()=>{
  const {api,runner,id,session,mappingId}=await computeSetup();let finish:()=>void=()=>undefined;let started:()=>void=()=>undefined;const gate=new Promise<void>(r=>{finish=r;});const waiting=new Promise<void>(r=>{started=r;});runner.run.mockImplementation(async (_id,operation,payload)=>{if(operation==='test_mappings'){started();await gate;return mappingEvidence(payload);}return {ok:true,issues:[],reasons:[]};});const pending=request(api,id,'test-mappings',{mappingIds:[mappingId]});await waiting;session.document.revision.savedAt='2026-02-01T00:00:00.000Z';finish();expect((await pending).status).toBe(409);expect(session.technicalChecks).toEqual({});expect(session.contractValidation).toBeUndefined();expect(runner.run).toHaveBeenCalledTimes(1);
});
it('requires a session-bound snapshot for mapping checks and renewal',async()=>{
  const {api,store,runner,create}=setup();const first=await create();const second=await create();const a=first.body as {session:{sessionId:string};snapshot:unknown};const b=second.body as {session:{sessionId:string};snapshot:unknown};const firstSession=await store.get(a.session.sessionId,false);const secondSession=await store.get(b.session.sessionId,false);if(!firstSession || !secondSession)throw new Error('missing');secondSession.document=structuredClone(firstSession.document);for(const action of ['test-mappings','keep-working']){const body=action==='test-mappings'?{mappingIds:['map_00000001']} : {};expect((await api.handle({mutationEpoch:0,method:'POST',path:`/api/workbench/session/${action}`,sessionId:b.session.sessionId,body})).status).toBe(422);expect((await api.handle({mutationEpoch:0,method:'POST',path:`/api/workbench/session/${action}`,sessionId:b.session.sessionId,body:{...body,expectedSnapshot:a.snapshot}})).status).toBe(409);}expect(runner.run).not.toHaveBeenCalled();expect(secondSession.technicalChecks).toEqual({});
});
it('rechecks the reviewed snapshot after renewal waits for the session',async()=>{
  const {api,store,create}=setup();const opened=await create();const data=opened.body as {session:{sessionId:string};snapshot:unknown};const id=data.session.sessionId;const session=await store.get(id,false);if(!session)throw new Error('missing');const original=store.get.bind(store);let finish:()=>void=()=>undefined;let started:()=>void=()=>undefined;const gate=new Promise<void>(r=>{finish=r;});const waiting=new Promise<void>(r=>{started=r;});const spy=jest.spyOn(store,'get').mockImplementation(async(key,activity)=>{if(activity){started();await gate;}return original(key,activity);});try {const pending=api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/keep-working',sessionId:id,body:{expectedSnapshot:data.snapshot}});await waiting;session.document.context.title='Concurrent synthetic change';finish();expect((await pending).status).toBe(409);expect(session.document.context.title).toBe('Concurrent synthetic change');}finally{finish();spy.mockRestore();}
});

it('rejects release when state changed after the reviewed response', async () => {
  const {api,create,store}=setup(); const opened=await create(); const original=opened.body as {session:{sessionId:string};releaseGuard:string;cleanupToken:string}; const id=original.session.sessionId;
  const session=await store.get(id,false); if(!session) throw new Error('missing'); session.document.context.title='Unseen same-revision replacement';
  expect((await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/release',sessionId:id,body:{expectedRelease:original.releaseGuard}})).status).toBe(409);
  expect((await store.get(id,false))?.document.context.title).toBe('Unseen same-revision replacement');
});
it('does not clean a newly created session after another authenticated operation', async () => {
  const {api,create,store}=setup(); const opened=await create(); const original=opened.body as {session:{sessionId:string};releaseGuard:string;cleanupToken:string}; const id=original.session.sessionId;
  await api.handle({method:'GET',path:'/api/workbench/session',sessionId:id});
  expect((await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/release',sessionId:id,body:{cleanupToken:original.cleanupToken}})).status).toBe(409);
  expect(await store.get(id,false)).toBeDefined();
});

it.each(['save','import/analyze'] as const)('rejects a release reviewed before a pending %s', async action => {
  const {api,create,store}=setup(); const opened=await create(); const original=opened.body as {session:{sessionId:string};releaseGuard:string;snapshot:unknown}; const id=original.session.sessionId;
  const input=action==='save' ? {expectedSnapshot:original.snapshot} : {expectedSnapshot:original.snapshot,fileBase64:Buffer.from(JSON.stringify(syntheticEngagement())).toString('base64')};
  expect((await api.handle({mutationEpoch:0,method:'POST',path:`/api/workbench/session/${action}`,sessionId:id,body:input})).status).toBe(200);
  expect((await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/release',sessionId:id,body:{expectedRelease:original.releaseGuard}})).status).toBe(409);
  expect(await store.get(id,false)).toBeDefined();
});
it('refuses release while an authenticated operation is still in flight', async () => {
  const {api,create,store}=setup(); const opened=await create(); const original=opened.body as {session:{sessionId:string};releaseGuard:string;snapshot:unknown}; const id=original.session.sessionId;
  const originalGet=store.get.bind(store); let resume:()=>void=()=>undefined; let started:()=>void=()=>undefined; const gate=new Promise<void>(r=>{resume=r;}); const waiting=new Promise<void>(r=>{started=r;});
  let blocked=false; const spy=jest.spyOn(store,'get').mockImplementation(async (key,activity)=>{ if(key===id && !blocked){blocked=true;started();await gate;} return originalGet(key,activity); });
  try { const operation=api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/test-mappings',sessionId:id,body:{mappingIds:['missing'],expectedSnapshot:original.snapshot}}); await waiting;
    const releasing=api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/release',sessionId:id,body:{expectedRelease:original.releaseGuard}}); expect((await releasing).status).toBe(409); resume(); await operation; expect(await originalGet(id,false)).toBeDefined();
  } finally { resume(); spy.mockRestore(); }
});
it('fails closed even with a fresh release guard while undisplayed mapping evidence exists', async () => {
  const {api,create,store}=setup(); const opened=await create(); const id=(opened.body as {session:{sessionId:string}}).session.sessionId; const session=await store.get(id,false); if(!session)throw new Error('missing');
  session.technicalChecks.synthetic={ok:true,issues:[],goldenPassed:0,goldenTotal:0,coveredDesignDigest:'0'.repeat(64)};
  const reviewed=await request(api,id); expect((await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/release',sessionId:id,body:{expectedRelease:reviewed.body.releaseGuard}})).status).toBe(409); expect(await store.get(id,false)).toBeDefined();
});
it('exposes actual evidence and clears only the explicitly reviewed unchanged evidence', async () => {
  const {api,create,store}=setup(); const opened=await create(); const id=(opened.body as {session:{sessionId:string}}).session.sessionId; const session=await store.get(id,false); if(!session)throw new Error('missing');
  session.technicalChecks.synthetic={ok:false,issues:['Synthetic finding'],goldenPassed:0,goldenTotal:1,coveredDesignDigest:'0'.repeat(64)};
  const reviewed=await request(api,id); expect(reviewed.body).toMatchObject({releaseReview:{technicalChecks:{synthetic:{issues:['Synthetic finding']}},pendingImport:null,pendingSave:null}});
  const guard=reviewed.body.releaseGuard; session.technicalChecks.synthetic.issues.push('Unseen finding');
  expect((await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/clear-evidence',sessionId:id,body:{expectedRelease:guard}})).status).toBe(409); expect(session.technicalChecks.synthetic.issues).toHaveLength(2);
  const fresh=await request(api,id); const cleared=await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/clear-evidence',sessionId:id,body:{expectedRelease:fresh.body.releaseGuard}});
  expect(cleared.status).toBe(200); expect(session.technicalChecks).toEqual({}); expect((await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/release',sessionId:id,body:{expectedRelease:(cleared.body as {releaseGuard:string}).releaseGuard}})).status).toBe(200);
});
it('exposes a pending save for explicit exact-ID cancellation after another client prepared it',async()=>{
  const {api,create,store}=setup();const opened=await create();const id=(opened.body as {session:{sessionId:string}}).session.sessionId;
  const prepared=await request(api,id,'save',{});const file=prepared.body.file as {saveId:string;digest:string;revision:number};const viewed=await request(api,id);
  expect(viewed.body).toMatchObject({releaseReview:{pendingSave:{saveId:file.saveId,digest:file.digest,revision:file.revision}}});
  expect((await request(api,id,'save',{cancel:true,saveId:file.saveId,expectedSnapshot:viewed.body.snapshot})).status).toBe(200);expect((await store.get(id,false))?.dirty).toBe(true);
});
it('shows the staged import and its exact analysis ID for cancellation',async()=>{
  const {api,create,store}=setup();const opened=await create();const id=(opened.body as {session:{sessionId:string}}).session.sessionId;const incoming=syntheticEngagement();incoming.context.title='Reviewed staged import';
  const analyzed=await request(api,id,'import/analyze',{fileBase64:Buffer.from(JSON.stringify(incoming)).toString('base64')}); expect(analyzed.status).toBe(200);const viewed=await request(api,id);expect(viewed.body).toMatchObject({releaseReview:{pendingImport:{analysisId:analyzed.body.analysisId,document:{context:{title:'Reviewed staged import'}}}}});
  expect((await request(api,id,'import/apply',{mode:'cancel',analysisId:analyzed.body.analysisId,expectedSnapshot:viewed.body.snapshot})).status).toBe(200);expect((await store.get(id,false))?.pendingImport).toBeUndefined();
});
it('checks live identity before tracking authenticated operations on unknown credentials',async()=>{
  const {api,store}=setup();const spy=jest.spyOn(store,'isLive');for(let i=0;i<40;i++){const id=i.toString(16).padStart(64,'0');expect((await api.handle({method:'GET',path:'/api/workbench/session',sessionId:id})).status).toBe(404);expect(spy).toHaveBeenCalledWith(id);}spy.mockRestore();
});
it.each(['save','import/analyze'] as const)('refuses fresh-guard release while %s remains pending',async action=>{
 const {api,create,store}=setup();const opened=await create();const id=(opened.body as {session:{sessionId:string}}).session.sessionId;const input=action==='save'?{}:{fileBase64:Buffer.from(JSON.stringify(syntheticEngagement())).toString('base64')};expect((await request(api,id,action,input)).status).toBe(200);const reviewed=await request(api,id);expect((await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/release',sessionId:id,body:{expectedRelease:reviewed.body.releaseGuard}})).status).toBe(409);expect(await store.get(id,false)).toBeDefined();
});
it('refuses fresh-guard release when only contract validation exists',async()=>{
 const {api,create,store}=setup();const opened=await create();const id=(opened.body as {session:{sessionId:string}}).session.sessionId;const session=await store.get(id,false);if(!session)throw new Error('missing');session.contractValidation={ok:true,issues:[],reasons:[],coveredContractDigest:'0'.repeat(64)};const reviewed=await request(api,id);expect((await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/release',sessionId:id,body:{expectedRelease:reviewed.body.releaseGuard}})).status).toBe(409);expect(await store.get(id,false)).toBeDefined();
});
it('allows untouched creation cleanup with its own capability',async()=>{
 const {api,create,store}=setup();const opened=await create();const data=opened.body as {session:{sessionId:string};cleanupToken:string};expect((await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/release',sessionId:data.session.sessionId,body:{cleanupToken:data.cleanupToken}})).status).toBe(200);expect(await store.get(data.session.sessionId,false)).toBeUndefined();
});
it('rejects a matching guard while a mapping operation remains active',async()=>{
 const {digestCanonical}=require('../../../../src/blueprint/engagement/canonical');const {api,create,store}=setup();const opened=await create();const data=opened.body as {session:{sessionId:string};snapshot:unknown};const id=data.session.sessionId;const session=await store.get(id,false);if(!session)throw new Error('missing');
 const originalGet=store.get.bind(store);let blocked=false;let resume:()=>void=()=>undefined;let started:()=>void=()=>undefined;const gate=new Promise<void>(r=>{resume=r;});const waiting=new Promise<void>(r=>{started=r;});const spy=jest.spyOn(store,'get').mockImplementation(async(key,activity)=>{if(key===id&&!blocked){blocked=true;started();await gate;}return originalGet(key,activity);});
 try{const operation=api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/test-mappings',sessionId:id,body:{mappingIds:['missing'],expectedSnapshot:data.snapshot}});await waiting;const state=digestCanonical({sessionId:id,document:session.document,dirty:session.dirty,technicalChecks:session.technicalChecks,contractValidation:null,pendingImport:null,pendingBase:null,save:null,sourceDigest:null});const guard=digestCanonical({state,version:1});expect((await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/release',sessionId:id,body:{expectedRelease:guard}})).status).toBe(409);resume();await operation;expect(await originalGet(id,false)).toBeDefined();}finally{resume();spy.mockRestore();}
});
it('does not replace an import over mapping evidence added after analysis',async()=>{
 const {api,create,store}=setup();const opened=await create();const id=(opened.body as {session:{sessionId:string}}).session.sessionId;const session=await store.get(id,false);if(!session)throw new Error('missing');const imported=syntheticEngagement();imported.context.title='Synthetic replacement';const analyzed=await request(api,id,'import/analyze',{fileBase64:Buffer.from(JSON.stringify(imported)).toString('base64')});expect(analyzed.status).toBe(200);
 session.technicalChecks.synthetic={ok:false,issues:['Unseen concurrent evidence'],goldenPassed:0,goldenTotal:1,coveredDesignDigest:'0'.repeat(64)};const before=structuredClone(session.document);const replaced=await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/import/apply',sessionId:id,body:{mode:'replace',confirmUnsaved:true,analysisId:analyzed.body.analysisId,expectedSnapshot:analyzed.body.snapshot,expectedRelease:analyzed.body.releaseGuard}});expect(replaced.status).toBe(409);expect(session.document).toEqual(before);expect(session.technicalChecks.synthetic.issues).toEqual(['Unseen concurrent evidence']);expect(session.pendingImport).toBeDefined();
});
it('does not edit over mapping evidence added after the displayed document',async()=>{
 const {api,create,store}=setup();const opened=await create();const data=opened.body as {session:{sessionId:string;revision:number};snapshot:unknown};const id=data.session.sessionId;const session=await store.get(id,false);if(!session)throw new Error('missing');session.technicalChecks.synthetic={ok:false,issues:['Unseen concurrent evidence'],goldenPassed:0,goldenTotal:1,coveredDesignDigest:'0'.repeat(64)};const before=structuredClone(session.document);const result=await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/edit',sessionId:id,body:{expectedRevision:data.session.revision,expectedSnapshot:data.snapshot,edit:{op:'set_context',patch:{title:'Changed'}}}});expect(result.status).toBe(409);expect(session.document).toEqual(before);expect(session.technicalChecks.synthetic.issues).toEqual(['Unseen concurrent evidence']);
});
it('clears reviewed evidence without discarding a pending import and then permits replacement',async()=>{
 const {api,create,store}=setup();const opened=await create();const id=(opened.body as {session:{sessionId:string}}).session.sessionId;const session=await store.get(id,false);if(!session)throw new Error('missing');const analyzed=await request(api,id,'import/analyze',{fileBase64:Buffer.from(JSON.stringify(syntheticEngagement())).toString('base64')});session.technicalChecks.synthetic={ok:false,issues:['Reviewed'],goldenPassed:0,goldenTotal:1,coveredDesignDigest:'0'.repeat(64)};const viewed=await request(api,id);const cleared=await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/clear-evidence',sessionId:id,body:{expectedRelease:viewed.body.releaseGuard}});expect(cleared.status).toBe(200);expect(session.pendingImport).toBeDefined();expect(session.technicalChecks).toEqual({});expect((await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/import/apply',sessionId:id,body:{mode:'replace',confirmUnsaved:true,analysisId:analyzed.body.analysisId,expectedSnapshot:analyzed.body.snapshot,expectedRelease:cleared.body.releaseGuard}})).status).toBe(200);
});
it('does not overwrite concurrent evidence while mapping checks are running',async()=>{
 const {api,runner,id,session,mappingId}=await computeSetup();let finish:()=>void=()=>undefined;let started:()=>void=()=>undefined;const gate=new Promise<void>(r=>{finish=r;});const waiting=new Promise<void>(r=>{started=r;});runner.run.mockImplementation(async(_id,operation,payload)=>{if(operation==='test_mappings'){started();await gate;return mappingEvidence(payload);}return {ok:true,issues:[],reasons:[]};});const operation=request(api,id,'test-mappings',{mappingIds:[mappingId]});await waiting;const evidence={ok:false,issues:['Concurrent check'],goldenPassed:0,goldenTotal:1,coveredDesignDigest:'0'.repeat(64)};session.technicalChecks[mappingId]=evidence;finish();expect((await operation).status).toBe(409);expect(session.technicalChecks[mappingId]).toEqual(evidence);expect(session.contractValidation).toBeUndefined();
});
it('does not overwrite already present evidence without explicit guarded confirmation',async()=>{
 const {api,runner,id,session,mappingId}=await computeSetup();const old={ok:false,issues:['Unseen earlier result'],goldenPassed:0,goldenTotal:1,coveredDesignDigest:'0'.repeat(64)};session.technicalChecks[mappingId]=old;runner.run.mockImplementation(async(_id,operation,payload)=>operation==='test_mappings'?mappingEvidence(payload):{ok:true,issues:[],reasons:[]});const viewed=await request(api,id);const result=await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/test-mappings',sessionId:id,body:{mappingIds:[mappingId],expectedSnapshot:viewed.body.snapshot}});expect(result.status).toBe(409);expect(session.technicalChecks[mappingId]).toEqual(old);expect(runner.run).not.toHaveBeenCalled();
});
it('permits only explicitly confirmed evidence replacement against the reviewed full state',async()=>{
 const {api,runner,id,session,mappingId}=await computeSetup();session.technicalChecks[mappingId]={ok:false,issues:['Old result'],goldenPassed:0,goldenTotal:1,coveredDesignDigest:'0'.repeat(64)};runner.run.mockImplementation(async(_id,operation,payload)=>operation==='test_mappings'?mappingEvidence(payload):{ok:true,issues:[],reasons:[]});const viewed=await request(api,id);const result=await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/test-mappings',sessionId:id,body:{mappingIds:[mappingId],expectedSnapshot:viewed.body.snapshot,expectedRelease:viewed.body.releaseGuard,confirmEvidenceOverwrite:true}});expect(result.status).toBe(200);expect(session.technicalChecks[mappingId].ok).toBe(true);
});
it('rejects a previously confirmed mapping overwrite when reviewed evidence changes',async()=>{
 const {api,runner,id,session,mappingId}=await computeSetup();session.technicalChecks[mappingId]={ok:false,issues:['Old result'],goldenPassed:0,goldenTotal:1,coveredDesignDigest:'0'.repeat(64)};const viewed=await request(api,id);session.technicalChecks[mappingId].issues.push('New unseen result');const result=await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/test-mappings',sessionId:id,body:{mappingIds:[mappingId],expectedSnapshot:viewed.body.snapshot,expectedRelease:viewed.body.releaseGuard,confirmEvidenceOverwrite:true}});expect(result.status).toBe(409);expect(session.technicalChecks[mappingId].issues).toEqual(['Old result','New unseen result']);expect(runner.run).not.toHaveBeenCalled();
});
it('returns a stable full-state fingerprint and changes it for hidden evidence',async()=>{
 const {api,create,store}=setup();const opened=await create();const id=(opened.body as {session:{sessionId:string}}).session.sessionId;const a=await request(api,id);const b=await request(api,id);expect(a.body.releaseStateFingerprint).toEqual(b.body.releaseStateFingerprint);expect(a.body.releaseGuard).not.toEqual(b.body.releaseGuard);const session=await store.get(id,false);if(!session)throw new Error('missing');session.technicalChecks.synthetic={ok:false,issues:['Synthetic evidence'],goldenPassed:0,goldenTotal:1,coveredDesignDigest:'0'.repeat(64)};const c=await request(api,id);expect(c.body.releaseStateFingerprint).not.toEqual(b.body.releaseStateFingerprint);
});
it('reports known evidence separately from a stale document on edit and replacement',async()=>{
 const {api,create,store}=setup();const opened=await create();const data=opened.body as {session:{sessionId:string;revision:number};snapshot:unknown};const id=data.session.sessionId;const session=await store.get(id,false);if(!session)throw Error('missing');session.technicalChecks.synthetic={ok:false,issues:['Review'],goldenPassed:0,goldenTotal:1,coveredDesignDigest:'0'.repeat(64)};const edit=await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/edit',sessionId:id,body:{expectedRevision:data.session.revision,expectedSnapshot:data.snapshot,edit:{op:'set_context',patch:{title:'New'}}}});expect(edit).toMatchObject({status:409,body:{error:'evidence_present'}});const analyzed=await request(api,id,'import/analyze',{fileBase64:Buffer.from(JSON.stringify(syntheticEngagement())).toString('base64')});const replaced=await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/import/apply',sessionId:id,body:{mode:'replace',confirmUnsaved:true,analysisId:analyzed.body.analysisId,expectedSnapshot:analyzed.body.snapshot,expectedRelease:analyzed.body.releaseGuard}});expect(replaced).toMatchObject({status:409,body:{error:'evidence_present'}});
});
it('does not replace another client pending analysis without explicit exact-ID cancellation',async()=>{
 const {api,store,create}=setup();const opened=await create();const initial=opened.body as {session:{sessionId:string};snapshot:unknown};const id=initial.session.sessionId;const first=syntheticEngagement();first.context.title='File one';const second=structuredClone(first);second.context.title='File two';const f1=await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/import/analyze',sessionId:id,body:{fileBase64:Buffer.from(JSON.stringify(first)).toString('base64'),expectedSnapshot:initial.snapshot}});expect(f1.status).toBe(200);const session=await store.get(id,false);if(!session)throw Error('missing');const staged=session.pendingImport;const f2=await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/import/analyze',sessionId:id,body:{fileBase64:Buffer.from(JSON.stringify(second)).toString('base64'),expectedSnapshot:initial.snapshot}});expect(f2).toMatchObject({status:409,body:{error:'analysis_pending'}});expect(session.pendingImport).toBe(staged);expect(session.pendingImport?.document.context.title).toBe('File one');
});
it('serializes concurrent analyses and preserves staged evidence and pending save',async()=>{
 const {api,store,create}=setup();const opened=await create();const id=(opened.body as {session:{sessionId:string}}).session.sessionId;const session=await store.get(id,false);if(!session)throw Error('missing');const saved=await request(api,id,'save',{});expect(saved.status).toBe(200);const snapshot=saved.body.snapshot;let finish:()=>void=()=>undefined;let started:()=>void=()=>undefined;const gate=new Promise<void>(r=>{finish=r;});const waiting=new Promise<void>(r=>{started=r;});const original=rawV1Import.importRawV1;const spy=jest.spyOn(rawV1Import,'importRawV1').mockImplementation(async(raw,deps)=>{started();await gate;return original(raw,deps);});try{const first=api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/import/analyze',sessionId:id,body:{fileBase64:Buffer.from(JSON.stringify(fixture())).toString('base64'),expectedSnapshot:snapshot}});await waiting;const second=api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/import/analyze',sessionId:id,body:{fileBase64:Buffer.from(JSON.stringify(syntheticEngagement())).toString('base64'),expectedSnapshot:snapshot}});const evidence={ok:false,issues:['Concurrent evidence'],goldenPassed:0,goldenTotal:1,coveredDesignDigest:'0'.repeat(64)};session.technicalChecks.synthetic=evidence;finish();expect((await first).status).toBe(200);expect(await second).toMatchObject({status:409,body:{error:'analysis_pending'}});expect(session.pendingImport?.sourceFormat).toBe('raw_v1');expect(session.technicalChecks.synthetic).toEqual(evidence);const viewed=await request(api,id);expect(viewed.body.releaseReview.pendingSave.saveId).toBe(saved.body.file.saveId);}finally{finish();spy.mockRestore();}
});
it('allows reanalysis only after exact-ID cancellation and rejects wrong-session cancellation',async()=>{
 const {api,store,create}=setup();const a=await create();const b=await create();const aid=(a.body as {session:{sessionId:string};snapshot:unknown}).session.sessionId;const bid=(b.body as {session:{sessionId:string}}).session.sessionId;const first=await request(api,aid,'import/analyze',{fileBase64:Buffer.from(JSON.stringify(syntheticEngagement())).toString('base64')});const other=await request(api,bid,'import/analyze',{fileBase64:Buffer.from(JSON.stringify(syntheticEngagement())).toString('base64')});expect((await request(api,aid,'import/apply',{mode:'cancel',analysisId:other.body.analysisId,expectedSnapshot:first.body.snapshot})).status).toBe(409);expect((await store.get(aid,false))?.pendingImport).toBeDefined();expect((await request(api,aid,'import/apply',{mode:'cancel',analysisId:first.body.analysisId,expectedSnapshot:first.body.snapshot})).status).toBe(200);const second=await request(api,aid,'import/analyze',{fileBase64:Buffer.from(JSON.stringify(syntheticEngagement())).toString('base64')});expect(second.status).toBe(200);expect(second.body.analysisId).not.toBe(first.body.analysisId);
});
it('rejects wrong analysis ID, wrong-session guard and stale guard without replacing the staged import',async()=>{
 const {api,store,create}=setup();const one=await create();const two=await create();const a=(one.body as {session:{sessionId:string};snapshot:unknown});const b=(two.body as {session:{sessionId:string};snapshot:unknown});const input=Buffer.from(JSON.stringify(syntheticEngagement())).toString('base64');const first=await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/import/analyze',sessionId:a.session.sessionId,body:{fileBase64:input,expectedSnapshot:a.snapshot}});const other=await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/import/analyze',sessionId:b.session.sessionId,body:{fileBase64:input,expectedSnapshot:b.snapshot}});const session=await store.get(a.session.sessionId,false);if(!session)throw Error('missing');const staged=session.pendingImport;
 for(const wrong of ['id','session','stale']){const viewed=await api.handle({method:'GET',path:'/api/workbench/session',sessionId:a.session.sessionId});if(wrong==='stale')await api.handle({method:'GET',path:'/api/workbench/session',sessionId:a.session.sessionId});const result=await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/import/analyze',sessionId:a.session.sessionId,body:{fileBase64:input,expectedSnapshot:viewed.body.snapshot,priorAnalysisId:wrong==='id'?other.body.analysisId:first.body.analysisId,expectedRelease:wrong==='session'?other.body.releaseGuard:viewed.body.releaseGuard,confirmReplaceAnalysis:true}});expect(result).toMatchObject({status:409,body:{error:'analysis_pending'}});expect(session.pendingImport).toBe(staged);}
});
it('does not replace a reviewed analysis when evidence changes during admission',async()=>{
 const {api,store,create}=setup();const created=await create();const id=(created.body as {session:{sessionId:string}}).session.sessionId;const first=await request(api,id,'import/analyze',{fileBase64:Buffer.from(JSON.stringify(syntheticEngagement())).toString('base64')});const viewed=await api.handle({method:'GET',path:'/api/workbench/session',sessionId:id});const session=await store.get(id,false);if(!session)throw Error('missing');const staged=session.pendingImport;let finish:()=>void=()=>undefined;let started:()=>void=()=>undefined;const gate=new Promise<void>(r=>{finish=r;});const waiting=new Promise<void>(r=>{started=r;});const original=rawV1Import.importRawV1;const spy=jest.spyOn(rawV1Import,'importRawV1').mockImplementation(async(raw,deps)=>{started();await gate;return original(raw,deps);});try{const pending=api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/import/analyze',sessionId:id,body:{fileBase64:Buffer.from(JSON.stringify(fixture())).toString('base64'),expectedSnapshot:viewed.body.snapshot,priorAnalysisId:first.body.analysisId,expectedRelease:viewed.body.releaseGuard,confirmReplaceAnalysis:true}});await waiting;const evidence={ok:false,issues:['New evidence'],goldenPassed:0,goldenTotal:1,coveredDesignDigest:'0'.repeat(64)};session.technicalChecks.synthetic=evidence;finish();expect((await pending).status).toBe(409);expect(session.pendingImport).toBe(staged);expect(session.technicalChecks.synthetic).toEqual(evidence);}finally{finish();spy.mockRestore();}
});
it('does not replace a reviewed analysis while another save is queued',async()=>{
 const {api,store,create}=setup();const created=await create();const id=(created.body as {session:{sessionId:string}}).session.sessionId;const first=await request(api,id,'import/analyze',{fileBase64:Buffer.from(JSON.stringify(syntheticEngagement())).toString('base64')});const viewed=await api.handle({method:'GET',path:'/api/workbench/session',sessionId:id});const session=await store.get(id,false);if(!session)throw Error('missing');const staged=session.pendingImport;let finish:()=>void=()=>undefined;let started:()=>void=()=>undefined;const gate=new Promise<void>(r=>{finish=r;});const waiting=new Promise<void>(r=>{started=r;});const original=rawV1Import.importRawV1;const spy=jest.spyOn(rawV1Import,'importRawV1').mockImplementation(async(raw,deps)=>{started();await gate;return original(raw,deps);});try{const pending=api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/import/analyze',sessionId:id,body:{fileBase64:Buffer.from(JSON.stringify(fixture())).toString('base64'),expectedSnapshot:viewed.body.snapshot,priorAnalysisId:first.body.analysisId,expectedRelease:viewed.body.releaseGuard,confirmReplaceAnalysis:true}});await waiting;const save=api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/save',sessionId:id,body:{expectedSnapshot:viewed.body.snapshot}});finish();expect((await pending).status).toBe(409);expect((await save).status).toBe(200);expect(session.pendingImport).toBe(staged);}finally{finish();spy.mockRestore();}
});
it('rejects canceling an analysis when the reviewed full session state changed',async()=>{
 const {api,store,create}=setup();const opened=await create();const id=(opened.body as {session:{sessionId:string}}).session.sessionId;const first=await request(api,id,'import/analyze',{fileBase64:Buffer.from(JSON.stringify(syntheticEngagement())).toString('base64')});const session=await store.get(id,false);if(!session)throw Error('missing');const pending=session.pendingImport;session.technicalChecks.synthetic={ok:false,issues:['Unseen evidence'],goldenPassed:0,goldenTotal:1,coveredDesignDigest:'0'.repeat(64)};const result=await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/import/apply',sessionId:id,body:{mode:'cancel',analysisId:first.body.analysisId,expectedSnapshot:first.body.snapshot,expectedRelease:first.body.releaseGuard}});expect(result.status).toBe(409);expect(session.pendingImport).toBe(pending);expect(session.technicalChecks.synthetic.issues).toEqual(['Unseen evidence']);
});
it('rejects canceling a save when other reviewed session state changed',async()=>{
 const {api,store,create}=setup();const opened=await create();const id=(opened.body as {session:{sessionId:string}}).session.sessionId;const prepared=await request(api,id,'save',{});const file=prepared.body.file as {saveId:string};const session=await store.get(id,false);if(!session)throw Error('missing');session.technicalChecks.synthetic={ok:false,issues:['Unseen evidence'],goldenPassed:0,goldenTotal:1,coveredDesignDigest:'0'.repeat(64)};const result=await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/save',sessionId:id,body:{cancel:true,saveId:file.saveId,expectedSnapshot:prepared.body.snapshot,expectedRelease:prepared.body.releaseGuard}});expect(result.status).toBe(409);const viewed=await request(api,id);expect(viewed.body.releaseReview.pendingSave.saveId).toBe(file.saveId);
});
it('requires the full-state guard to cancel a staged import even for a small document',async()=>{
 const {api,store,create}=setup();const created=await create();const id=(created.body as {session:{sessionId:string}}).session.sessionId;const analysis=await request(api,id,'import/analyze',{fileBase64:Buffer.from(JSON.stringify(syntheticEngagement())).toString('base64')});const session=await store.get(id,false);if(!session)throw Error('missing');const before=session.pendingImport;const result=await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/import/apply',sessionId:id,body:{mode:'cancel',analysisId:analysis.body.analysisId,expectedSnapshot:analysis.body.snapshot}});expect(result.status).toBe(422);expect(session.pendingImport).toBe(before);
});
it('requires the full-state guard to cancel or confirm a pending save even for a small document',async()=>{
 const {api,create}=setup();const created=await create();const id=(created.body as {session:{sessionId:string}}).session.sessionId;const prepared=await request(api,id,'save',{});const file=prepared.body.file as {saveId:string;digest:string;revision:number};for(const operation of [{cancel:true,saveId:file.saveId},{confirm:{revision:file.revision,digest:file.digest,saveId:file.saveId}}]){const result=await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/save',sessionId:id,body:{expectedSnapshot:prepared.body.snapshot,...operation}});expect(result.status).toBe(422);}const read=await request(api,id);expect(read.body.releaseReview.pendingSave.saveId).toBe(file.saveId);
});
it('does not open a new session if reviewed evidence changes during allocation',async()=>{
 const {api,store,create}=setup();const created=await create();const id=(created.body as {session:{sessionId:string}}).session.sessionId;const analyzed=await request(api,id,'import/analyze',{fileBase64:Buffer.from(JSON.stringify(syntheticEngagement())).toString('base64')});const session=await store.get(id,false);if(!session)throw Error('missing');const pending=session.pendingImport;const original=store.create.bind(store);let finish:()=>void=()=>undefined;let started:()=>void=()=>undefined;let child:Awaited<ReturnType<typeof store.create>>;const gate=new Promise<void>(r=>{finish=r;});const waiting=new Promise<void>(r=>{started=r;});const spy=jest.spyOn(store,'create').mockImplementation(async doc=>{child=await original(doc);started();await gate;return child;});try{const opening=api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/import/apply',sessionId:id,body:{mode:'new_session',analysisId:analyzed.body.analysisId,expectedSnapshot:analyzed.body.snapshot,expectedRelease:analyzed.body.releaseGuard}});await waiting;const evidence={ok:false,issues:['Concurrent'],goldenPassed:0,goldenTotal:1,coveredDesignDigest:'0'.repeat(64)};session.technicalChecks.synthetic=evidence;finish();expect((await opening).status).toBe(409);expect(session.pendingImport).toBe(pending);expect(session.technicalChecks.synthetic).toEqual(evidence);expect(child && await store.get(child.id,false)).toBeUndefined();}finally{finish();spy.mockRestore();}
});
it('rejects confirming a save when other reviewed session state changed',async()=>{
 const {api,store,create}=setup();const opened=await create();const id=(opened.body as {session:{sessionId:string}}).session.sessionId;const prepared=await request(api,id,'save',{});const file=prepared.body.file as {saveId:string;digest:string;revision:number};const session=await store.get(id,false);if(!session)throw Error('missing');session.technicalChecks.synthetic={ok:false,issues:['Unseen'],goldenPassed:0,goldenTotal:1,coveredDesignDigest:'0'.repeat(64)};const result=await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/save',sessionId:id,body:{confirm:{saveId:file.saveId,digest:file.digest,revision:file.revision},expectedSnapshot:prepared.body.snapshot,expectedRelease:prepared.body.releaseGuard}});expect(result.status).toBe(409);expect(session.dirty).toBe(true);const viewed=await request(api,id);expect(viewed.body.releaseReview.pendingSave.saveId).toBe(file.saveId);
});

it('opens starter example northwind via POST /api/workbench/sessions and enforces packageVerification on /acceptance', async () => {
  const { api, store } = setup();
  const opened = await api.handle({ method: 'POST', path: '/api/workbench/sessions', body: { example: 'northwind' } });
  expect(opened.status).toBe(200);
  const openedBody = opened.body as { session: { sessionId: string; revision: number }; document: { context: { title: string } } };
  expect(openedBody.document.context.title).toBe('Northwind Storefront to ERP (Synthetic Onboarding)');

  const id = openedBody.session.sessionId;
  const session = await store.get(id, false);
  if (!session) throw new Error('missing');
  // Freeze baseline on Northwind directly (its sample data already has shareable records for both audiences)
  const baselineRes = await request(api, id, 'baseline', { expectedRevision: openedBody.session.revision });
  expect(baselineRes.status).toBe(200);
  const baselineId = session.document.history.baselines[0].id;

  const extArtifacts = packageGenerator.generatePackage(session.document, baselineId, 'external_review', { generatedAt: T0, packageId: 'pkg_00000001' }).artifacts;
  const intRes = await request(api, id, 'packages', {
    expectedRevision: session.document.revision.number,
    baselineId,
    audience: 'internal_full',
  });
  expect(intRes.status).toBe(200);

  const intArtifacts = (intRes.body as { artifacts: Record<string, string> }).artifacts;
  const intZipB64 = buildStoredZip(intArtifacts).toString('base64');
  const extZipB64 = buildStoredZip(extArtifacts).toString('base64');

  const acceptanceBase = {
    expectedRevision: session.document.revision.number,
    baselineId,
    audience: 'external_review',
    actorRole: 'sponsor',
    actorRef: 'northwind-sponsor',
    sourceRef: 'review-meeting',
    disposition: 'accepted',
    conditions: [],
  };

  // Renamed internal ZIP submitted for external acceptance must fail with zero mutation
  const mismatch = await request(api, id, 'acceptance', {
    ...acceptanceBase,
    packageVerification: { kind: 'zip', zipBase64: intZipB64 },
  });
  expect(mismatch).toMatchObject({ status: 422, body: { error: 'package_audience_mismatch' } });
  expect(session.document.history.acceptances).toHaveLength(0);

  // Tampered manifest must fail integrity check with zero mutation
  const tamperedManifest = JSON.stringify({
    ...JSON.parse(intArtifacts['package-manifest.json']),
    audience: 'external_review',
  });
  const tampered = await request(api, id, 'acceptance', {
    ...acceptanceBase,
    packageVerification: { kind: 'manifest', manifestJson: tamperedManifest },
  });
  expect(tampered).toMatchObject({ status: 422, body: { error: 'package_integrity_mismatch' } });
  expect(session.document.history.acceptances).toHaveLength(0);

  // Valid manifest + valid ZIP both succeed
  const okManifest = await request(api, id, 'acceptance', {
    ...acceptanceBase,
    packageVerification: { kind: 'manifest', manifestJson: extArtifacts['package-manifest.json'] },
  });
  expect(okManifest.status).toBe(200);
  expect(session.document.history.acceptances).toHaveLength(1);

  const okZip = await request(api, id, 'acceptance', {
    ...acceptanceBase,
    expectedRevision: session.document.revision.number,
    supersedes: session.document.history.acceptances[0].id,
    packageVerification: { kind: 'zip', zipBase64: extZipB64 },
  });
  expect(okZip.status).toBe(200);
  expect(session.document.history.acceptances).toHaveLength(2);
});

it('returns 409 session_changed if document state changes while verifyPackageForAcceptance is in flight', async () => {
  const { api, store } = setup();
  const opened = await api.handle({ method: 'POST', path: '/api/workbench/sessions', body: { example: 'northwind' } });
  expect(opened.status).toBe(200);
  const openedBody = opened.body as { session: { sessionId: string; revision: number }; snapshot: { digest: string; generation: number } };
  const id = openedBody.session.sessionId;
  const session = await store.get(id, false);
  if (!session) throw new Error('missing');
  const baselineRes = await request(api, id, 'baseline', { expectedRevision: openedBody.session.revision });
  expect(baselineRes.status).toBe(200);
  const baselineId = session.document.history.baselines[0].id;
  const viewed = await request(api, id);

  let releaseVerify: () => void = () => undefined;
  let verifyStarted: () => void = () => undefined;
  const verifyGate = new Promise<void>(resolve => { releaseVerify = resolve; });
  const verifyEntered = new Promise<void>(resolve => { verifyStarted = resolve; });
  const spy = jest.spyOn(custody, 'verifyPackageForAcceptance').mockImplementation(async () => {
    verifyStarted();
    await verifyGate;
    return { ok: false, code: 'package_integrity_mismatch', message: 'Synthetic failure after stale mutation' };
  });

  try {
    const pending = api.handle({
      mutationEpoch: 0,
      method: 'POST',
      path: '/api/workbench/session/acceptance',
      sessionId: id,
      body: {
        expectedRevision: viewed.body.session.revision,
        expectedSnapshot: viewed.body.snapshot,
        baselineId,
        audience: 'external_review',
        actorRole: 'sponsor',
        actorRef: 'northwind-sponsor',
        sourceRef: 'review-meeting',
        disposition: 'accepted',
        conditions: [],
        packageVerification: { kind: 'manifest', manifestJson: '{}' },
      },
    });
    await verifyEntered;
    session.document = {
      ...session.document,
      context: { ...session.document.context, purpose: 'Concurrent edit during verification' },
      revision: { ...session.document.revision, number: session.document.revision.number + 1 },
    };
    releaseVerify();
    const acceptanceResult = await pending;
    expect(acceptanceResult.status).toBe(409);
    expect(acceptanceResult.body).toMatchObject({ ok: false, error: 'session_changed' });
  } finally {
    releaseVerify();
    spy.mockRestore();
  }
});

it('opens Northwind starter with real aiHost enabled, freezes baseline, verifies internal package and external snapshot policy, and bounds verified /acceptance by INPUT_LIMIT', async () => {
  const { SessionStore: Store } = require('../../../../src/blueprint/workbench/sessions');
  const prefDir = mkdtempSync(path.join(tmpdir(), 'bp-northwind-aihost-'));
  try {
    let serial = 0;
    const store = new Store(() => 1_000_000);
    const authoring: AuthoringDeps = { newId: prefix => `${prefix}_${(++serial).toString(16).padStart(8, '0')}`, now: () => '2026-01-01T00:00:00.000Z' };
    const runner = { terminateFor: jest.fn(async () => undefined), run: jest.fn(async () => { throw new Error('unexpected compute'); }) };
    const aiHost = createWorkbenchAiHost({ diagnosticsSafe: true, store, launchToken: 'northwind-ai-host-token', preferencesDirectory: prefDir, environment: {} });
    const api = createWorkbenchApi({ store, runner, authoring, now: authoring.now, aiHost });

    const opened = await api.handle({ method: 'POST', path: '/api/workbench/sessions', body: { example: 'northwind' } });
    expect(opened.status).toBe(200);
    const id = (opened.body as { session: { sessionId: string; revision: number } }).session.sessionId;
    const session = await store.get(id, false);
    if (!session) throw new Error('missing');

    // Immediate freeze succeeds cleanly under real aiHost without stale attribution blockers
    const baselineRes = await request(api, id, 'baseline', { expectedRevision: session.document.revision.number });
    expect(baselineRes.status).toBe(200);
    const baselineId = session.document.history.baselines[0].id;
    const baseline = session.document.history.baselines[0];
    expect(aiHost.allowsExternalSnapshot(packageGenerator.snapshotDocument(session.document, baseline))).toBe(true);

    // Internal package generation + verified internal acceptance lists unverifiedManifestFields explicitly
    const intRes = await request(api, id, 'packages', { expectedRevision: session.document.revision.number, baselineId, audience: 'internal_full' });
    expect(intRes.status).toBe(200);
    const intArtifacts = (intRes.body as { artifacts: Record<string, string> }).artifacts;
    const accInt = await request(api, id, 'acceptance', {
      expectedRevision: session.document.revision.number,
      baselineId,
      audience: 'internal_full',
      actorRole: 'lead',
      actorRef: 'northwind-lead',
      sourceRef: 'internal-signoff',
      disposition: 'accepted',
      conditions: [],
      packageVerification: { kind: 'zip', zipBase64: buildStoredZip(intArtifacts).toString('base64') },
    });
    expect(accInt.status).toBe(200);
    expect((accInt.body as { packageVerification: { verified: boolean; unverifiedManifestFields: string[] } }).packageVerification).toMatchObject({
      verified: true,
      audience: 'internal_full',
      unverifiedManifestFields: [
        'readinessSummary.scope_acceptance_recorded',
        'readinessSummary.technical_handoff_ready',
        'readinessSummary.platform_preparation',
      ],
    });

    // Exceeding INPUT_LIMIT rejects verified /acceptance with 413 package_too_large before regenerating
    session.document.context.purpose = 'x'.repeat(1024 * 1024 + 1024);
    const tooLarge = await request(api, id, 'acceptance', {
      expectedRevision: session.document.revision.number,
      baselineId,
      audience: 'internal_full',
      actorRole: 'lead',
      actorRef: 'northwind-lead',
      sourceRef: 'internal-signoff',
      disposition: 'accepted',
      conditions: [],
      packageVerification: { kind: 'manifest', manifestJson: '{}' },
    });
    expect(tooLarge).toMatchObject({ status: 413, body: { ok: false, error: 'package_too_large' } });
  } finally {
    rmSync(prefDir, { recursive: true, force: true });
  }
});

it('PR 1B readiness dry-run computes finding deltas and blockers without mutating session or pending saves', async () => {
  const { api, store, create } = setup();
  const opened = await create();
  expect(opened.status).toBe(200);
  const openedBody = opened.body as { session: { sessionId: string; revision: number }; snapshot: { digest: string; generation: number }; mutationEpoch: number };
  const id = openedBody.session.sessionId;
  const session = await store.get(id, false);
  if (!session) throw new Error('missing session');

  // Stage a pending save to verify dry-run does not clear or mutate it.
  const saveRes = await request(api, id, 'save', {});
  expect(saveRes.status).toBe(200);
  const current = await request(api, id);
  const currentBody = current.body as {
    session: { revision: number };
    snapshot: { digest: string; generation: number };
    mutationEpoch: number;
    evidenceDigest: string;
    releaseGuard: string;
  };
  const beforeDoc = structuredClone(session.document);

  const dryRun = await api.handle({
    method: 'POST',
    path: `/api/workbench/sessions/${id}/readiness/dry-run`,
    sessionId: id,
    mutationEpoch: currentBody.mutationEpoch,
    body: {
      expectedRevision: currentBody.session.revision,
      expectedSnapshot: currentBody.snapshot,
      expectedReplacementGeneration: currentBody.snapshot.generation,
      edit: { op: 'set_context', patch: { purpose: 'Synchronize customer orders reliably across ERP and CRM.' } },
    },
  });
  expect(dryRun.status).toBe(200);
  const dryBody = dryRun.body as {
    ok: boolean;
    mutationEpoch: number;
    snapshot: { digest: string; generation: number };
    replacementGeneration: number;
    evidenceDigest: string;
    cleared: Array<{ stage: string; code: string; occurrenceIndex: number }>;
    added: Array<{ stage: string; code: string; occurrenceIndex: number }>;
    blockers: string[];
    pendingSave: boolean;
    pendingImport: boolean;
  };
  expect(dryBody.ok).toBe(true);
  expect(dryBody.mutationEpoch).toBe(currentBody.mutationEpoch);
  expect(dryBody.snapshot).toEqual(currentBody.snapshot);
  expect(dryBody.replacementGeneration).toBe(currentBody.snapshot.generation);
  expect(dryBody.evidenceDigest).toBe(currentBody.evidenceDigest);
  expect(dryBody.cleared).toContainEqual(expect.objectContaining({ stage: 'business_review_ready', code: 'purpose_missing', occurrenceIndex: 0 }));
  expect(dryBody.added).toEqual([]);
  expect(dryBody.blockers).toEqual([]);
  expect(dryBody.pendingSave).toBe(true);
  expect(dryBody.pendingImport).toBe(false);
  expect(session.document).toEqual(beforeDoc);

  // Confirming the pending save still succeeds cleanly because dry-run preserved releaseGuard & pendingSave.
  const confirmRes = await request(api, id, 'save', {
    confirm: {
      revision: currentBody.session.revision,
      digest: (saveRes.body as { file: { digest: string } }).file.digest,
      saveId: (saveRes.body as { file: { saveId: string } }).file.saveId,
    },
  });
  expect(confirmRes.status).toBe(200);

  // Guard checks on dry-run: wrong :id, stale epoch, stale snapshot, missing/stale replacementGeneration, isolated authoring, and evidence_present blocker.
  const afterSave = (await request(api, id)).body as typeof currentBody;
  expect((await api.handle({
    method: 'POST',
    path: `/api/workbench/sessions/${'0'.repeat(64)}/readiness/dry-run`,
    sessionId: id,
    mutationEpoch: afterSave.mutationEpoch,
    body: { expectedRevision: afterSave.session.revision, expectedSnapshot: afterSave.snapshot, expectedReplacementGeneration: afterSave.snapshot.generation, edit: { op: 'set_context', patch: { title: 'X' } } },
  })).status).toBe(403);
  expect((await api.handle({
    method: 'POST',
    path: `/api/workbench/sessions/${id}/readiness/dry-run`,
    sessionId: id,
    mutationEpoch: afterSave.mutationEpoch + 1,
    body: { expectedRevision: afterSave.session.revision, expectedSnapshot: afterSave.snapshot, expectedReplacementGeneration: afterSave.snapshot.generation, edit: { op: 'set_context', patch: { title: 'X' } } },
  })).status).toBe(409);
  expect((await api.handle({
    method: 'POST',
    path: `/api/workbench/sessions/${id}/readiness/dry-run`,
    sessionId: id,
    mutationEpoch: afterSave.mutationEpoch,
    body: { expectedRevision: afterSave.session.revision, expectedSnapshot: { digest: '0'.repeat(64), generation: 0 }, expectedReplacementGeneration: afterSave.snapshot.generation, edit: { op: 'set_context', patch: { title: 'X' } } },
  })).status).toBe(409);
  expect((await api.handle({
    method: 'POST',
    path: `/api/workbench/sessions/${id}/readiness/dry-run`,
    sessionId: id,
    mutationEpoch: afterSave.mutationEpoch,
    body: { expectedRevision: afterSave.session.revision, expectedSnapshot: afterSave.snapshot, edit: { op: 'set_context', patch: { title: 'X' } } },
  })).status).toBe(422);
  expect((await api.handle({
    method: 'POST',
    path: `/api/workbench/sessions/${id}/readiness/dry-run`,
    sessionId: id,
    mutationEpoch: afterSave.mutationEpoch,
    body: { expectedRevision: afterSave.session.revision, expectedSnapshot: afterSave.snapshot, expectedReplacementGeneration: 99, edit: { op: 'set_context', patch: { title: 'X' } } },
  })).status).toBe(409);

  // Allocating edit in dry-run must not advance the live authoring ID counter on commit.
  const dryAlloc = await api.handle({
    method: 'POST',
    path: `/api/workbench/sessions/${id}/readiness/dry-run`,
    sessionId: id,
    mutationEpoch: afterSave.mutationEpoch,
    body: {
      expectedRevision: afterSave.session.revision,
      expectedSnapshot: afterSave.snapshot,
      expectedReplacementGeneration: afterSave.snapshot.generation,
      edit: { op: 'add_record', type: 'deliverable', record: { title: 'Dry deliverable', responsibleRole: 'Lead', shareable: false } },
    },
  });
  expect(dryAlloc.status).toBe(200);
  const dryDeliverableId = ((dryAlloc.body as { afterReadiness?: unknown; dryRunDigest?: string }).dryRunDigest ?? '');
  expect(dryDeliverableId).toMatch(/^[a-f0-9]{64}$/);
  const liveAlloc = await api.handle({
    method: 'POST',
    path: '/api/workbench/session/edit',
    sessionId: id,
    mutationEpoch: afterSave.mutationEpoch,
    body: {
      expectedRevision: afterSave.session.revision,
      expectedSnapshot: afterSave.snapshot,
      edit: { op: 'add_record', type: 'outcome', record: { statement: 'Real outcome', shareable: false } },
    },
  });
  expect(liveAlloc.status).toBe(200);
  expect((liveAlloc.body as { document: { scope: { outcomes: Array<{ id: string }> } } }).document.scope.outcomes.at(-1)?.id).toBe('out_00000002');
  const afterAlloc = liveAlloc.body as typeof currentBody;

  session.contractValidation = { ok: true, issues: [], reasons: [], coveredContractDigest: '0'.repeat(64) };
  const blockedDryRun = await api.handle({
    method: 'POST',
    path: `/api/workbench/sessions/${id}/readiness/dry-run`,
    sessionId: id,
    mutationEpoch: afterAlloc.mutationEpoch,
    body: { expectedRevision: afterAlloc.session.revision, expectedSnapshot: afterAlloc.snapshot, expectedReplacementGeneration: afterAlloc.snapshot.generation, edit: { op: 'set_context', patch: { title: 'Still read-only' } } },
  });
  expect(blockedDryRun.status).toBe(200);
  expect((blockedDryRun.body as { blockers: string[] }).blockers).toContain('evidence_present');
  expect(session.document.context.title).toBe('Synthetic');
});

it('PR 1B edit with expectedEvidenceDigest and expectedDryRunDigest refuses stale commit and pendingSave drift without advancing releaseGuard', async () => {
  const { api, store, create } = setup();
  const opened = await create();
  const id = (opened.body as { session: { sessionId: string } }).session.sessionId;
  const session = await store.get(id, false);
  if (!session) throw new Error('missing session');

  session.contractValidation = { ok: true, issues: [], reasons: [], coveredContractDigest: '0'.repeat(64) };
  const initial = (await request(api, id)).body as {
    session: { revision: number };
    snapshot: { digest: string; generation: number };
    evidenceDigest: string;
    releaseGuard: string;
  };
  expect(initial.evidenceDigest).toMatch(/^[a-f0-9]{64}$/);

  // Clear evidence at the same revision so expectedEvidenceDigest from dry-run is now stale, and verify releaseGuard is preserved on 409.
  const cleared = await api.handle({
    method: 'POST',
    path: '/api/workbench/session/clear-evidence',
    sessionId: id,
    mutationEpoch: 0,
    body: { expectedRelease: initial.releaseGuard },
  });
  expect(cleared.status).toBe(200);
  const afterClear = cleared.body as { snapshot: { digest: string; generation: number }; evidenceDigest: string; releaseGuard: string; releaseStateFingerprint: string };
  expect(afterClear.evidenceDigest).not.toBe(initial.evidenceDigest);

  const staleCommit = await api.handle({
    method: 'POST',
    path: '/api/workbench/session/edit',
    sessionId: id,
    mutationEpoch: 0,
    body: {
      expectedRevision: initial.session.revision,
      expectedSnapshot: afterClear.snapshot,
      expectedEvidenceDigest: initial.evidenceDigest,
      edit: { op: 'set_context', patch: { title: 'Should fail due to evidence drift' } },
    },
  });
  expect(staleCommit).toMatchObject({
    status: 409,
    body: { ok: false, error: 'session_changed', releaseGuard: afterClear.releaseGuard, releaseStateFingerprint: afterClear.releaseStateFingerprint },
  });
  expect(session.document.context.title).toBe('Synthetic');

  // Dry-run binds both pendingSave and exact edit via evidenceDigest + dryRunDigest.
  const previewEdit = { op: 'set_context', patch: { purpose: 'Reviewed purpose' } };
  const previewed = await api.handle({
    method: 'POST',
    path: `/api/workbench/sessions/${id}/readiness/dry-run`,
    sessionId: id,
    mutationEpoch: 0,
    body: {
      expectedRevision: initial.session.revision,
      expectedSnapshot: afterClear.snapshot,
      expectedReplacementGeneration: afterClear.snapshot.generation,
      edit: previewEdit,
    },
  });
  expect(previewed.status).toBe(200);
  const previewBody = previewed.body as { evidenceDigest: string; dryRunDigest: string };

  // Submitting a different edit with the first edit's dryRunDigest is rejected cleanly without bumping releaseGuard.
  const wrongEditRes = await api.handle({
    method: 'POST',
    path: '/api/workbench/session/edit',
    sessionId: id,
    mutationEpoch: 0,
    body: {
      expectedRevision: initial.session.revision,
      expectedSnapshot: afterClear.snapshot,
      expectedEvidenceDigest: previewBody.evidenceDigest,
      expectedDryRunDigest: previewBody.dryRunDigest,
      edit: { op: 'set_context', patch: { title: 'Different edit' } },
    },
  });
  expect(wrongEditRes).toMatchObject({ status: 409, body: { error: 'session_changed', releaseGuard: afterClear.releaseGuard } });

  // Staging a private save invalidates evidenceDigest even for the exact previewed edit.
  const stagedSave = await request(api, id, 'save', {});
  expect(stagedSave.status).toBe(200);
  const afterSave = stagedSave.body as { snapshot: { digest: string; generation: number }; releaseGuard: string; releaseStateFingerprint: string };
  const afterSaveCommit = await api.handle({
    method: 'POST',
    path: '/api/workbench/session/edit',
    sessionId: id,
    mutationEpoch: 0,
    body: {
      expectedRevision: initial.session.revision,
      expectedSnapshot: afterSave.snapshot,
      expectedEvidenceDigest: previewBody.evidenceDigest,
      expectedDryRunDigest: previewBody.dryRunDigest,
      edit: previewEdit,
    },
  });
  expect(afterSaveCommit).toMatchObject({
    status: 409,
    body: { ok: false, error: 'session_changed', releaseGuard: afterSave.releaseGuard, releaseStateFingerprint: afterSave.releaseStateFingerprint },
  });
  expect(session.document.context.purpose).not.toBe('Reviewed purpose');

  // Advancing mutationEpoch via recovery-fence invalidates an earlier dryRunDigest even for identical edit/evidence.
  expect((await request(api, id, 'save', { cancel: true, saveId: (stagedSave.body as { file: { saveId: string } }).file.saveId })).status).toBe(200);
  const fenced = await api.handle({
    method: 'POST',
    path: '/api/workbench/session/recovery-fence',
    sessionId: id,
    mutationEpoch: 0,
    body: { fenceId: 'a'.repeat(64) },
  });
  expect(fenced.status).toBe(200);
  const afterFence = (await request(api, id)).body as typeof initial & { mutationEpoch: number };
  const afterFenceCommit = await api.handle({
    method: 'POST',
    path: '/api/workbench/session/edit',
    sessionId: id,
    mutationEpoch: afterFence.mutationEpoch,
    body: {
      expectedRevision: afterFence.session.revision,
      expectedSnapshot: afterFence.snapshot,
      expectedEvidenceDigest: previewBody.evidenceDigest,
      expectedDryRunDigest: previewBody.dryRunDigest,
      edit: previewEdit,
    },
  });
  expect(afterFenceCommit).toMatchObject({ status: 409, body: { error: 'session_changed' } });
});

it('invalidates readiness dry-run evidenceDigest when reanalyzing the identical import file', async () => {
  const { api, create } = setup();
  const id = body(await create()).session!.sessionId;
  const raw = JSON.stringify(syntheticEngagement());
  const fileBase64 = Buffer.from(raw).toString('base64');

  const firstAnalyze = await request(api, id, 'import/analyze', { fileBase64 });
  expect(firstAnalyze.status).toBe(200);
  const firstAnalysisId = (firstAnalyze.body as { analysisId: string }).analysisId;
  const sessionAfterFirst = (await request(api, id)).body as {
    session: { revision: number };
    snapshot: { digest: string; generation: number };
    evidenceDigest: string;
    mutationEpoch: number;
  };

  const previewEdit = { op: 'set_context', patch: { purpose: 'Import-reviewed purpose' } };
  const previewed = await api.handle({
    method: 'POST',
    path: `/api/workbench/sessions/${id}/readiness/dry-run`,
    sessionId: id,
    mutationEpoch: sessionAfterFirst.mutationEpoch,
    body: {
      expectedRevision: sessionAfterFirst.session.revision,
      expectedSnapshot: sessionAfterFirst.snapshot,
      expectedReplacementGeneration: sessionAfterFirst.snapshot.generation,
      edit: previewEdit,
    },
  });
  expect(previewed.status).toBe(200);
  const previewBody = previewed.body as { evidenceDigest: string; dryRunDigest: string };
  expect(previewBody.evidenceDigest).toBe(sessionAfterFirst.evidenceDigest);

  const secondAnalyze = await request(api, id, 'import/analyze', { fileBase64 });
  expect(secondAnalyze.status).toBe(200);
  const secondAnalysisId = (secondAnalyze.body as { analysisId: string }).analysisId;
  expect(secondAnalysisId).not.toBe(firstAnalysisId);
  const sessionAfterSecond = (await request(api, id)).body as {
    session: { revision: number };
    snapshot: { digest: string; generation: number };
    evidenceDigest: string;
    mutationEpoch: number;
  };
  expect(sessionAfterSecond.evidenceDigest).not.toBe(previewBody.evidenceDigest);

  const commit = await api.handle({
    method: 'POST',
    path: '/api/workbench/session/edit',
    sessionId: id,
    mutationEpoch: sessionAfterSecond.mutationEpoch,
    body: {
      expectedRevision: sessionAfterSecond.session.revision,
      expectedSnapshot: sessionAfterSecond.snapshot,
      expectedEvidenceDigest: previewBody.evidenceDigest,
      expectedDryRunDigest: previewBody.dryRunDigest,
      edit: previewEdit,
    },
  });
  expect(commit).toMatchObject({ status: 409, body: { error: 'session_changed' } });
});

it('returns updated sourceEvidenceDigest and sourceReleaseGuard when applying an import as a new_session', async () => {
  const { api, create } = setup();
  const initial = body(await create());
  const id = initial.session!.sessionId;
  const raw = JSON.stringify(syntheticEngagement());
  const fileBase64 = Buffer.from(raw).toString('base64');

  const analyzeRes = await request(api, id, 'import/analyze', { fileBase64 });
  expect(analyzeRes.status).toBe(200);
  const newSessionRes = await request(api, id, 'import/apply', { mode: 'new_session' });
  expect(newSessionRes.status).toBe(200);
  const { sourceEvidenceDigest, sourceReleaseGuard, sourceReleaseStateFingerprint } = newSessionRes.body as {
    sourceEvidenceDigest: string;
    sourceReleaseGuard: string;
    sourceReleaseStateFingerprint: string;
  };
  expect(sourceReleaseGuard).toMatch(/^[a-f0-9]{64}$/);
  // Prove sourceReleaseGuard is the valid live releaseGuard immediately after new_session without needing a GET refresh.
  const clearRes = await api.handle({
    method: 'POST',
    path: '/api/workbench/session/clear-evidence',
    sessionId: id,
    mutationEpoch: 0,
    body: { expectedRelease: sourceReleaseGuard },
  });
  expect(clearRes.status).toBe(200);
  expect(sourceEvidenceDigest).toBe((clearRes.body as { evidenceDigest: string }).evidenceDigest);
  expect(sourceReleaseStateFingerprint).toBe((clearRes.body as { releaseStateFingerprint: string }).releaseStateFingerprint);
});

it('preserves commit-time sourceReleaseStateFingerprint and omits sourceReleaseGuard/Version when source mutates before new_session enrichment', async () => {
  const { api, create, store } = setup();
  const initial = body(await create());
  const id = initial.session!.sessionId;
  const baselineView = await api.handle({ method: 'GET', path: '/api/workbench/session', sessionId: id });
  expect(baselineView.status).toBe(200);
  const expectedCommitFingerprint = (baselineView.body as { releaseStateFingerprint?: string }).releaseStateFingerprint;
  expect(expectedCommitFingerprint).toMatch(/^[a-f0-9]{64}$/);
  const fileBase64 = Buffer.from(JSON.stringify(syntheticEngagement()), 'utf8').toString('base64');

  const analyzeRes = await request(api, id, 'import/analyze', { fileBase64 });
  expect(analyzeRes.status).toBe(200);
  const analyzed = analyzeRes.body as { analysisId: string; snapshot: unknown; releaseGuard: string };

  let mutated = false;
  const origGet = store.get.bind(store);
  const getSpy = jest.spyOn(store, 'get').mockImplementation(async (sessionId, touch) => {
    const found = await origGet(sessionId, touch);
    if (!mutated && sessionId === id && touch === false && found && found.pendingImport === undefined) {
      mutated = true;
      found.technicalChecks.concurrent = {
        ok: false,
        issues: ['Concurrent source mutation'],
        goldenPassed: 0,
        goldenTotal: 1,
        coveredDesignDigest: '0'.repeat(64),
      };
    }
    return found;
  });

  try {
    const applied = await api.handle({
      method: 'POST',
      path: '/api/workbench/session/import/apply',
      sessionId: id,
      mutationEpoch: 0,
      body: {
        mode: 'new_session',
        analysisId: analyzed.analysisId,
        expectedSnapshot: analyzed.snapshot,
        expectedRelease: analyzed.releaseGuard,
      },
    });
    expect(applied.status).toBe(200);
    expect(mutated).toBe(true);
    const appliedBody = applied.body as {
      sourceReleaseStateFingerprint?: string;
      sourceReleaseGuard?: string;
      sourceReleaseGuardVersion?: number;
    };
    const afterMutationView = await api.handle({ method: 'GET', path: '/api/workbench/session', sessionId: id });
    expect(afterMutationView.status).toBe(200);
    const mutatedLiveFingerprint = (afterMutationView.body as { releaseStateFingerprint?: string }).releaseStateFingerprint;
    expect(mutatedLiveFingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(appliedBody.sourceReleaseStateFingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(mutatedLiveFingerprint).not.toBe(expectedCommitFingerprint);
    expect(appliedBody.sourceReleaseStateFingerprint).toBe(expectedCommitFingerprint);
    expect(appliedBody.sourceReleaseGuard).toBeUndefined();
    expect(appliedBody.sourceReleaseGuardVersion).toBeUndefined();
  } finally {
    getSpy.mockRestore();
  }
});
