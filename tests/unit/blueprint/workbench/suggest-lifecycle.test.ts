const {createLifecycle}=require('../../../../src/blueprint/workbench/ui/lifecycle.js');
const ordinary=require('../../../../src/blueprint/workbench/ui/ordinary-adapter.js');
import {syntheticEngagement,hex} from '../engagement/fixtures';

const sessionId='1'.repeat(64),token='2'.repeat(64),snapshot={digest:'a'.repeat(64),generation:0};
const context={revision:1,snapshot,mutationEpoch:0},attemptId='3'.repeat(64),requestPreviewId='4'.repeat(64),requestDigest='5'.repeat(64),selectionPreviewId='6'.repeat(64),selectionDigest='7'.repeat(64);
const fields=[{key:'s001',path:'sourceState',enumAvailable:true},{key:'t001',path:'targetState',enumAvailable:true}];
function envelope(revision=1){const document=syntheticEngagement();document.revision.number=revision;return {ok:true,session:{sessionId,revision,dirty:true},mutationEpoch:0,snapshot:revision===1?snapshot:{digest:'b'.repeat(64),generation:0},catalogGeneration:1,bindingsGeneration:1,designSuggestions:{configured:true},document,releaseGuard:'c'.repeat(64),releaseStateFingerprint:'d'.repeat(64),releaseReview:{technicalChecks:{},contractValidation:null,pendingImport:null,pendingSave:null}};}
function setup(configured=true){
  const fetcher=jest.fn(),lifecycle=createLifecycle(token,fetcher);const initial=envelope();initial.designSuggestions.configured=configured;lifecycle.activate(initial);
  const adapter=ordinary.create({lifecycle});
  const respond=(body:unknown,status=200)=>fetcher.mockResolvedValueOnce({ok:status<400,status,json:async()=>body});
  const requestPreview=(optInKeys:string[]=[])=>({ok:true,context,kind:'request',requestPreviewId,requestDigest,canonicalRequest:JSON.stringify({source:optInKeys.includes('s001')?'open':null,target:optInKeys.includes('t001')?'OPEN':null}),fields,optInKeys});
  const preview=async(optInKeys:string[]=[])=>{respond(requestPreview(optInKeys));return lifecycle.previewDesignSuggestions('map_'+hex(1),optInKeys);};
  const start=async()=>{await preview();respond({ok:true,context,attemptId,state:'running'},202);return lifecycle.requestDesignSuggestions();};
  const ready=async()=>{await start();respond({ok:true,context,attemptId,result:{state:'ready',batchDigest:'8'.repeat(64),suggestions:[{suggestionId:'g01',kind:'field_mapping',sourceFieldKey:'s001',targetFieldKey:'t001',transformationType:'direct',rationale:'Literal <img src=x> rationale'},{suggestionId:'g02',kind:'field_mapping',sourceFieldKey:'s002',targetFieldKey:'t002',transformationType:'direct',rationale:'Second choice'}]}});return lifecycle.pollDesignSuggestions();};
  const selection=async()=>{await ready();respond({ok:true,context,kind:'selection',attemptId,selectionPreviewId,selectionDigest,suggestionIds:['g02'],fieldMappings:[],diagnostics:{before:[],beforeOmitted:0,after:[],afterOmitted:0}});return lifecycle.previewDesignSuggestionSelection(['g02']);};
  return {fetcher,lifecycle,adapter,respond,requestPreview,preview,start,ready,selection};
}
test('keeps default/inert suggestion availability disabled without transport',async()=>{
  const f=setup(false);expect(f.lifecycle.suggestionState().configured).toBe(false);
  expect(await f.lifecycle.previewDesignSuggestions('map_'+hex(1),[])).toMatchObject({ok:false,error:'not_configured'});expect(f.fetcher).not.toHaveBeenCalled();
  expect(f.adapter.snapshot().suggestions.configured).toBe(false);
});
test('retains exact canonical previews and independent source/target opt-ins without editing the document',async()=>{
  const f=setup(),before=f.lifecycle.state().document;
  expect((await f.preview(['s001'])).ok).toBe(true);expect(f.lifecycle.suggestionState().requestPreview.canonicalRequest).toBe(f.requestPreview(['s001']).canonicalRequest);
  expect((await f.preview(['t001'])).ok).toBe(true);expect(JSON.parse(f.fetcher.mock.calls[1][1].body)).toEqual({kind:'request',mappingId:'map_'+hex(1),optInKeys:['t001'],expectedRevision:1,expectedSnapshot:snapshot});
  expect(f.lifecycle.state().document).toEqual(before);expect(f.lifecycle.state().mutationUncertain).toBe(false);
});
test('handles a 202 context envelope without expecting a session response or marking document uncertainty',async()=>{
  const f=setup();expect(await f.start()).toMatchObject({ok:true,attemptId});
  expect(f.lifecycle.suggestionState().attemptId).toBe(attemptId);expect(f.lifecycle.state().session.revision).toBe(1);expect(f.lifecycle.state().mutationUncertain).toBe(false);
  expect(JSON.parse(f.fetcher.mock.calls[1][1].body)).toEqual({requestPreviewId,requestDigest,expectedRevision:1,expectedSnapshot:snapshot});
  expect(f.fetcher.mock.calls[1][1].headers['X-Workbench-Epoch']).toBe('0');
});
test('recovers a lost dispatch reply through status without redispatching the preview',async()=>{
  const f=setup();await f.preview();f.fetcher.mockRejectedValueOnce(Error('lost 202'));f.respond({ok:true,context,attemptId,result:{state:'running'}});
  expect(await f.lifecycle.requestDesignSuggestions()).toMatchObject({ok:true,attemptId,recovered:true});
  expect(f.fetcher.mock.calls.slice(1).map((call:unknown[])=>call[0])).toEqual(['/api/workbench/session/design/suggest/request','/api/workbench/session/design/suggest/status']);
  expect(JSON.parse(f.fetcher.mock.calls[2][1].body)).toEqual({});expect(f.lifecycle.state().mutationUncertain).toBe(false);
});
test('previews only the explicit selected IDs and accepts only the owned receipt before refreshing authoritative state',async()=>{
  const f=setup();expect((await f.selection()).ok).toBe(true);
  expect(JSON.parse(f.fetcher.mock.calls[3][1].body)).toEqual({kind:'selection',attemptId,suggestionIds:['g02'],expectedRevision:1,expectedSnapshot:snapshot});
  f.respond({ok:true,context:{...context,revision:2,snapshot:{digest:'b'.repeat(64),generation:0}},attemptId,result:{state:'accepted',selectionDigest,revision:2},releaseGuard:'e'.repeat(64),releaseStateFingerprint:'f'.repeat(64)});f.respond(envelope(2));
  expect((await f.lifecycle.acceptDesignSuggestions('Reviewer')).ok).toBe(true);
  expect(JSON.parse(f.fetcher.mock.calls[4][1].body)).toEqual({attemptId,selectionPreviewId,selectionDigest,reviewerRole:'Reviewer',expectedRevision:1,expectedSnapshot:snapshot});
  expect(f.fetcher.mock.calls[5][0]).toBe('/api/workbench/session');expect(f.fetcher.mock.calls[5][1].method).toBe('GET');expect(f.lifecycle.state().session.revision).toBe(2);
});
test('discards in-flight preview responses after unmount while preserving manual typed input',async()=>{
  const f=setup();let finish:(value:unknown)=>void=()=>undefined;
  f.fetcher.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));const pending=f.lifecycle.previewDesignSuggestions('map_'+hex(1),[]);
  f.lifecycle.setPending('title','Unsubmitted title');f.adapter.dispose();finish({ok:true,status:200,json:async()=>f.requestPreview()});
  expect(await pending).toMatchObject({ok:false,stale:true});expect(f.lifecycle.suggestionState().requestPreview).toBeNull();expect(f.lifecycle.state().pending.title).toBe('Unsubmitted title');
});
test('recovers a lost acceptance once using matching status and authoritative GET',async()=>{
  const f=setup();await f.selection();f.fetcher.mockRejectedValueOnce(Error('lost accepted reply'));
  f.respond({ok:true,context:{...context,revision:2,snapshot:{digest:'b'.repeat(64),generation:0}},attemptId,result:{state:'accepted',selectionDigest,revision:2}});f.respond(envelope(2));
  expect(await f.lifecycle.acceptDesignSuggestions('Reviewer')).toMatchObject({ok:true,recovered:true});
  expect(f.fetcher.mock.calls.filter((call:unknown[])=>String(call[0]).endsWith('/accept'))).toHaveLength(1);expect(f.lifecycle.state().mutationUncertain).toBe(false);expect(f.lifecycle.state().session.revision).toBe(2);
});
test.each(['running','ready','missing','wrong-digest'])('retains ordinary uncertainty after lost acceptance and nonconclusive %s status',async mode=>{
  const f=setup();await f.selection();f.fetcher.mockRejectedValueOnce(Error('lost accept'));
  const result=mode==='missing'?null:mode==='wrong-digest'?{state:'accepted',selectionDigest:'9'.repeat(64),revision:2}:mode==='ready'?{state:'ready',batchDigest:'8'.repeat(64),suggestions:[]}:{state:'running'};
  f.respond({ok:true,context,attemptId:mode==='missing'?null:attemptId,result});
  expect(await f.lifecycle.acceptDesignSuggestions('Reviewer')).toMatchObject({ok:false,uncertain:true});expect(f.lifecycle.state().mutationUncertain).toBe(true);
  expect(f.fetcher.mock.calls.filter((call:unknown[])=>String(call[0]).endsWith('/accept'))).toHaveLength(1);expect(f.fetcher.mock.calls).toHaveLength(6);
});
test('keeps minimal sent-acceptance recovery across unmount and preserves edits typed meanwhile',async()=>{
  const f=setup();await f.selection();let finish:(value:unknown)=>void=()=>undefined;
  f.fetcher.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));const operation=f.lifecycle.acceptDesignSuggestions('Reviewer');
  f.lifecycle.setPending('title','Typed after acceptance');f.adapter.dispose();finish({ok:true,status:200,json:async()=>({ok:true,context,attemptId,result:{state:'accepted',selectionDigest,revision:2}})});
  expect(await operation).toMatchObject({ok:false,stale:true});expect(f.lifecycle.state().mutationUncertain).toBe(true);expect(f.lifecycle.suggestionState()).toMatchObject({requestPreview:null,selectionPreview:null,recoveryPending:true});
  f.respond({ok:true,context,attemptId,result:{state:'accepted',selectionDigest,revision:2}});f.respond(envelope(2));
  expect((await f.lifecycle.pollDesignSuggestions()).ok).toBe(true);expect(f.lifecycle.state().pending.title).toBe('Typed after acceptance');expect(f.lifecycle.state().mutationUncertain).toBe(false);
});
test('prevents repeated dispatch clicks while the first request is pending',async()=>{
  const f=setup();await f.preview();let finish:(value:unknown)=>void=()=>undefined;
  f.fetcher.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));const first=f.lifecycle.requestDesignSuggestions();expect((await f.lifecycle.requestDesignSuggestions()).ok).toBe(false);
  finish({ok:true,status:202,json:async()=>({ok:true,context,attemptId,state:'running'})});expect((await first).ok).toBe(true);expect(f.fetcher.mock.calls).toHaveLength(2);
});
test('recovered dispatch status does not guess ownership of a pre-existing attempt',async()=>{
  const f=setup();await f.preview();f.fetcher.mockRejectedValueOnce(Error('not delivered'));
  f.respond({ok:true,context,attemptId:'9'.repeat(64),result:{state:'ready',batchDigest:'8'.repeat(64),suggestions:[{suggestionId:'g01',kind:'field_mapping',sourceFieldKey:'s001',targetFieldKey:'t001',transformationType:'direct',rationale:'Older request'}]}});
  expect((await f.lifecycle.requestDesignSuggestions()).ok).toBe(true);expect(f.lifecycle.suggestionState().attemptRequestDigest).toBeNull();
  expect(await f.lifecycle.previewDesignSuggestionSelection(['g01'])).toMatchObject({ok:false,error:'not_ready'});expect(f.fetcher.mock.calls).toHaveLength(3);
});
test('rejects a status envelope naming another attempt instead of retargeting an owned batch',async()=>{
  const f=setup();await f.start();f.respond({ok:true,context,attemptId:'9'.repeat(64),result:{state:'running'}});
  expect((await f.lifecycle.pollDesignSuggestions()).ok).toBe(false);expect(f.lifecycle.suggestionState().attemptId).toBe(attemptId);
});
test('rejects a cancel response naming another attempt without changing the owned result',async()=>{
  const f=setup();await f.start();f.respond({ok:true,context,attemptId:'9'.repeat(64),result:{state:'cancelled',reason:'operator_cancelled'}});
  expect((await f.lifecycle.cancelDesignSuggestions()).ok).toBe(false);expect(f.lifecycle.suggestionState()).toMatchObject({attemptId,result:{state:'running'}});
});
test('preserves an ordinary release-review confirmation while polling unchanged accepted history',async()=>{
  const f=setup();await f.ready();f.respond(envelope());expect((await f.lifecycle.inspectSession()).ok).toBe(true);expect(f.lifecycle.state().releaseReviewCandidateText).not.toBe('');
  f.respond({ok:true,context,attemptId,result:{state:'accepted',selectionDigest,revision:2}});f.respond(envelope());
  expect((await f.lifecycle.pollDesignSuggestions()).ok).toBe(true);expect(f.lifecycle.state().releaseReviewCandidateText).not.toBe('');expect(f.lifecycle.adoptReleaseReview()).toBe(true);
  expect(f.fetcher.mock.calls.filter((call:unknown[])=>call[0]==='/api/workbench/session')).toHaveLength(1);
});

test.each([false,true])('retires sent-acceptance recovery only after explicit ordinary adoption (large=%s)',async large=>{
  const f=setup();await f.selection();f.fetcher.mockRejectedValueOnce(Error('lost accept'));f.fetcher.mockRejectedValueOnce(Error('lost status'));
  expect(await f.lifecycle.acceptDesignSuggestions('Reviewer')).toMatchObject({ok:false,uncertain:true});expect(f.lifecycle.suggestionState().recoveryPending).toBe(true);expect(f.lifecycle.adoptReleaseReview()).toBe(false);
  f.respond({ok:true,mutationEpoch:1});expect(await f.lifecycle.fenceRecovery()).toMatchObject({ok:true});expect(f.lifecycle.suggestionState().recoveryPending).toBe(true);
  f.lifecycle.setPending('title','Keep pending input');const fresh=envelope(2);fresh.mutationEpoch=1;if(large)fresh.document.context.title='Synthetic large review '+ 'x'.repeat(120000);
  f.respond(fresh);expect((await f.lifecycle.inspectSession()).ok).toBe(true);expect(f.lifecycle.suggestionState().recoveryPending).toBe(true);
  if(large){
    expect((await f.lifecycle.adoptLargeReview()).ok).toBe(false);expect(f.lifecycle.suggestionState().recoveryPending).toBe(true);
    const candidate=f.lifecycle.largeReviewPayload();expect(candidate).not.toBeNull();expect(f.lifecycle.startLargeReview(candidate.ticket,JSON.stringify(candidate.view))).toBe(true);
    for(let i=1;i<f.lifecycle.state().largeReviewPages;i++)expect(f.lifecycle.visitLargeReviewPage(candidate.ticket,i)).toBe(true);
    f.respond(fresh);expect((await f.lifecycle.adoptLargeReview()).ok).toBe(true);
  }else expect(f.lifecycle.adoptReleaseReview()).toBe(true);
  expect(f.lifecycle.state().mutationUncertain).toBe(false);expect(f.lifecycle.suggestionState().recoveryPending).toBe(false);expect(f.lifecycle.state().pending.title).toBe('Keep pending input');
  f.respond({ok:true,context:{revision:2,snapshot:fresh.snapshot,mutationEpoch:1},attemptId,result:{state:'accepted',selectionDigest,revision:2}});
  const calls=f.fetcher.mock.calls.length;expect((await f.lifecycle.pollDesignSuggestions()).ok).toBe(true);expect(f.fetcher.mock.calls.length).toBe(calls+1);expect(f.lifecycle.state().mutationUncertain).toBe(false);expect(f.fetcher.mock.calls.filter((call:unknown[])=>String(call[0]).endsWith('/accept'))).toHaveLength(1);
});

test('retires orphaned sent-acceptance recovery when explicitly discarding a confirmed-missing session',async()=>{
  const f=setup();await f.selection();f.fetcher.mockRejectedValueOnce(Error('lost accept'));f.fetcher.mockRejectedValueOnce(Error('lost status'));await f.lifecycle.acceptDesignSuggestions('Reviewer');
  f.respond({ok:false,error:'unknown_session'},404);expect(await f.lifecycle.inspectSession()).toMatchObject({alreadyGone:true});expect(f.lifecycle.suggestionState().recoveryPending).toBe(true);
  expect((await f.lifecycle.discardSession()).ok).toBe(true);expect(f.lifecycle.suggestionState().recoveryPending).toBe(false);expect(f.lifecycle.state().session).toBeNull();
  expect(f.lifecycle.activate(envelope())).toBe(true);expect(f.lifecycle.suggestionState().recoveryPending).toBe(false);expect(f.lifecycle.state().mutationUncertain).toBe(false);
});
