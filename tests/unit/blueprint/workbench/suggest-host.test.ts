import { createWorkbenchSuggestions } from '../../../../src/blueprint/workbench/designSuggestions';
import { SessionStore, IDLE_MS } from '../../../../src/blueprint/workbench/sessions';
import { applyEdit } from '../../../../src/blueprint/engagement/authoring';
import { EngagementDocumentSchema } from '../../../../src/blueprint/engagement/document';
import { createDesignSuggestionAdapter } from '../../../../src/blueprint/design/suggestions/adapter';
import { createSuggestionState } from '../../../../src/blueprint/design/suggestions/pending';
import { SuggestionCommitDeadlineError, type SuggestionHostState } from '../../../../src/blueprint/design/suggestions/types';
import { Clock, setupDocument, T0, hex } from '../design/suggestions/fixtures';

async function fixture() {
  const clock = new Clock(), store = new SessionStore(clock.now), source = setupDocument(); let serial = 400;
  const authoring = {now:()=>T0,newId:(prefix:string)=>`${prefix}_${hex(++serial)}`};
  const session = await store.create(source.doc); if (!session) throw Error('fixture');
  const bindings={[source.doc.technical.objects[0].id]:{systemKey:'synthetic',objectKey:'source-OBJECT-ID-SENTINEL'},[source.doc.technical.objects[1].id]:{systemKey:'synthetic',objectKey:'target-OBJECT-ID-SENTINEL'}};
  session.design={catalog:source.catalog,catalogDigest:source.view.catalogDigest,bindings,bindingsDigest:source.view.bindingsDigest};
  const descriptor=createDesignSuggestionAdapter({mode:'replay',clock,script:{format:'blueprint-design-replay',schemaVersion:1,scriptId:'host-wrapper',provenance:'scripted_mock',entries:[]}}).descriptor;
  const service = createWorkbenchSuggestions({store,authoring,generation:()=>0,enqueue:async (_id,run)=>run(),schedule:clock.schedule,adapter:{descriptor,suggest:()=>new Promise(()=>undefined)}});
  const {host,coordinator} = service.forSession(session), fence = {epoch:0};
  const edit = applyEdit(session.document,session.document.revision.number,{op:'set_context',patch:{title:'Accepted proposal'}},authoring);
  if (!edit.ok) throw Error('fixture edit');
  return {clock,store,session,host,coordinator,service,fence,candidate:edit.document};
}
afterEach(()=>jest.restoreAllMocks());
it('keeps the admitted immutable document view stable after a successful document proposal', async()=>{
  const f=await fixture();
  await f.host.transact(f.fence,current=>{expect(Object.isFrozen(current.snapshot)).toBe(true);return {next:current as SuggestionHostState,value:{ok:true}};});
  await f.host.transact(f.fence,current=>({next:{...current,view:current.view as SuggestionHostState['view'],document:f.candidate,...f.host.committedIdentity(f.candidate)},value:{ok:true}}));
  let first:unknown;
  await f.host.transact(f.fence,current=>{
    first=current.document; expect(Object.isFrozen(current.document)).toBe(true); expect(Object.isFrozen(current.document.context)).toBe(true);
    return {next:current as SuggestionHostState,value:{ok:true}};
  });
  await f.host.transact(f.fence,current=>{expect(current.document).toBe(first);return {next:current as SuggestionHostState,value:{ok:true}};});
  expect(Object.isFrozen(f.session)).toBe(false);
});
it('rejects a same-count extra property replacing an undefined host-owned member',async()=>{
  const f=await fixture(), original=f.session.document, token=f.session.suggestionState;
  await expect(f.host.transact(f.fence,current=>{
    const next={...current,extra:'forged'}; delete (next as Partial<typeof next>).contractValidation;
    return {next:next as SuggestionHostState,value:{ok:true}};
  })).rejects.toThrow();
  expect(f.session.document).toBe(original);expect(f.session.suggestionState).toBe(token);
});
it('rejects inherited thenables before any installation',async()=>{
  const f=await fixture(), token=f.session.suggestionState;
  await expect(f.host.transact(f.fence,current=>Object.assign(Object.create({then:()=>undefined}),{next:current,value:{ok:true}}))).rejects.toThrow();
  expect(f.session.suggestionState).toBe(token);
});
it.each(['technicalChecks','contractValidation','mutationEpoch','documentGeneration','catalogGeneration','bindingsGeneration','sessionInstanceId','lifecycle'] as const)('refuses host-owned %s overrides',async key=>{
  const f=await fixture(), document=f.session.document, token=f.session.suggestionState;
  await expect(f.host.transact(f.fence,current=>({next:{...current,[key]:key==='technicalChecks'?{}:null} as SuggestionHostState,value:{ok:true}}))).rejects.toThrow();
  expect(f.session.document).toBe(document);expect(f.session.suggestionState).toBe(token);
});
it.each(['expiry','deadline','epoch','token','raw-document'] as const)('rechecks %s after candidate validation and before installation',async mode=>{
  const f=await fixture(), original=f.session.document, token=f.session.suggestionState;
  const parse=EngagementDocumentSchema.safeParse.bind(EngagementDocumentSchema);
  jest.spyOn(EngagementDocumentSchema,'safeParse').mockImplementation((...args)=>{
    const result=parse(...args);
    if(mode==='expiry') f.clock.advance(IDLE_MS,false);
    if(mode==='deadline') f.clock.advance(30000,false);
    if(mode==='epoch') f.session.mutationEpoch++;
    if(mode==='token') f.session.suggestionState=createSuggestionState();
    if(mode==='raw-document') original.context.title='Concurrent raw change';
    return result;
  });
  const operation=f.host.transact(f.fence,current=>({next:{...current,view:current.view as SuggestionHostState['view'],document:f.candidate,...f.host.committedIdentity(f.candidate)},value:{ok:true},commitDeadlineAt:31000}));
  if(mode==='deadline') await expect(operation).rejects.toBeInstanceOf(SuggestionCommitDeadlineError);
  else await expect(operation).rejects.toThrow();
  expect(f.session.document).toBe(original);
  if(mode!=='expiry'&&mode!=='token')expect(f.session.suggestionState).toBe(token);
});

it('revokes the old host after teardown without retaining a usable document authority',async()=>{
  const f=await fixture();f.service.destroy(f.session);
  expect(()=>f.host.committedIdentity(f.candidate)).toThrow('stale_binding');
  await expect(f.host.transact(f.fence,current=>({next:current as SuggestionHostState,value:{ok:true}}))).rejects.toThrow('stale_binding');
});
it('refuses a same-id different live instance before calling the transition',async()=>{
  const f=await fixture(),transition=jest.fn();jest.spyOn(f.store,'getLive').mockReturnValue({...f.session});
  await expect(f.host.transact(f.fence,transition)).rejects.toThrow('stale_binding');expect(transition).not.toHaveBeenCalled();
});

it.each(['duplicate','stale-sibling'] as const)('keeps a newer attempt alive after %s invalidation cleanup',async mode=>{
  const f=await fixture(),first=f.service.prepare(f.session),sibling=f.service.prepare(f.session);
  if(!first.invalidation||!sibling.invalidation)throw Error('fixture');
  f.session.suggestionState=first.invalidation.state;first.invalidation.afterInstall();
  const expected={expectedRevision:f.session.document.revision.number,expectedSnapshot:f.host.committedIdentity(f.session.document).snapshot};
  const preview=await f.coordinator.previewRequest({kind:'request',mappingId:f.session.document.technical.mappings[0].id,optInKeys:[],...expected},f.fence);if(!preview.ok)throw Error(preview.error);
  const request=await f.coordinator.request({requestPreviewId:preview.requestPreviewId,requestDigest:preview.requestDigest,...expected},f.fence);if(!request.ok)throw Error(request.error);
  if(mode==='duplicate')first.invalidation.afterInstall();else sibling.invalidation.afterInstall();
  try{expect(await f.coordinator.status(request.attemptId,f.fence)).toMatchObject({ok:true,result:{state:'running'}});}finally{f.service.destroy(f.session);}
});
