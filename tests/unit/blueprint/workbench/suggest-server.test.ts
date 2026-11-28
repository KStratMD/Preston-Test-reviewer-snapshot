import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createWorkbenchServer, SMALL_BODY } from '../../../../src/blueprint/workbench/server';
import { createWorkbenchApi } from '../../../../src/blueprint/workbench/api';
import { SessionStore } from '../../../../src/blueprint/workbench/sessions';
import { serializeEngagement } from '../../../../src/blueprint/engagement/serialize';
import { installNetworkGuard } from '../design/networkGuard';
import { createDesignSuggestionAdapter } from '../../../../src/blueprint/design/suggestions/adapter';
import type { SuggestionAttempt } from '../../../../src/blueprint/design/suggestions/types';
import { Clock, setupDocument, T0, hex, mappingId, body, direct, drain } from '../design/suggestions/fixtures';

let restore=()=>undefined;
beforeAll(()=>{restore=installNetworkGuard({allowLoopback:true});});
afterAll(()=>restore());
async function host(configured=false) {
  jest.useRealTimers();let serial=100;
  const clock=new Clock(),store=new SessionStore(clock.now),source=setupDocument();
  const pending:{signal:AbortSignal;finish(value:SuggestionAttempt):void}[]=[];
  const descriptor=createDesignSuggestionAdapter({mode:'replay',clock,script:{format:'blueprint-design-replay',schemaVersion:1,scriptId:'transport',provenance:'scripted_mock',entries:[]}}).descriptor;
  const adapter={descriptor,suggest:(_request:unknown,_digest:string,_number:number,signal:AbortSignal):Promise<SuggestionAttempt>=>new Promise(finish=>pending.push({signal,finish}))};
  const api=createWorkbenchApi({store,runner:{run:jest.fn(async()=>{throw Error('unexpected worker');}),terminateFor:async()=>undefined},authoring:{now:()=>T0,newId:prefix=>`${prefix}_${hex(++serial)}`},now:()=>T0,...(configured?{suggestionAdapter:adapter,suggestionSchedule:clock.schedule}:{})});
  const server=createWorkbenchServer({api});await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const port=(server.address() as AddressInfo).port;let token='',sessionId='';
  const send=(path:string,raw='{}',override:Record<string,string|undefined>={},method='POST',chunked=false):Promise<{status:number;body:Record<string,unknown>;text:string}>=>new Promise((resolve,reject)=>{
    const headers:Record<string,string|undefined>={'x-workbench-token':token,'x-workbench-session':sessionId,'x-workbench-epoch':'0',origin:`http://127.0.0.1:${port}`,'content-type':'application/json',...(chunked?{}:{'content-length':String(Buffer.byteLength(raw))}),...override};
    for(const key of Object.keys(headers))if(headers[key]===undefined)delete headers[key];
    const request=http.request({hostname:'127.0.0.1',port,path,method,headers},response=>{const chunks:Buffer[]=[];response.on('data',chunk=>chunks.push(chunk));response.on('end',()=>{const text=Buffer.concat(chunks).toString('utf8');let body:Record<string,unknown>={};try{body=JSON.parse(text);}catch{/* bootstrap */}resolve({status:response.statusCode??0,body,text});});});
    request.on('error',reject);
    if(chunked){for(let offset=0;offset<raw.length;offset+=32768)request.write(raw.slice(offset,offset+32768));request.end();}else request.end(raw);
  });
  const bootstrap=await send('/','',{},'GET').catch(()=>undefined);
  // No credentials are fabricated or read from storage: bootstrap owns this launch.
  if(!bootstrap)throw Error('bootstrap');token=bootstrap.text.match(/name="workbench-token" content="([a-f0-9]{64})"/)?.[1]??'';expect(token).toHaveLength(64);
  const created=await send('/api/workbench/sessions',JSON.stringify({fileBase64:Buffer.from(serializeEngagement(source.doc,T0)).toString('base64')}));expect(created.status).toBe(200);sessionId=(created.body.session as {sessionId:string}).sessionId;
  const close=async()=>{server.closeAllConnections();await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));};
  return {send,close,api,created,source,pending};
}
it.each(['preview','request','status','cancel','accept'])('keeps token/Host/Origin/session/method/epoch transport guards on suggestion %s',async action=>{
  const h=await host(),path=`/api/workbench/session/design/suggest/${action}`;
  try{
    for(const override of [{'x-workbench-token':'bad'},{host:'example.invalid'},{origin:'https://example.invalid'},{'x-workbench-session':undefined}])expect((await h.send(path,'{}',override)).status).toBe(403);
    expect((await h.send(path,'',{},'GET')).status).toBe(405);
    expect((await h.send(path,'{}',{'x-workbench-epoch':undefined})).status).toBe(422);
    expect((await h.send(path,'{}',{'x-workbench-epoch':'1'})).status).toBe(409);
    expect((await h.send(path,'{}',{'content-type':'text/plain'})).status).toBe(403);
  }finally{await h.close();}
});
it('advertises default inert mode and preserves exact passive handler and malformed transport envelopes',async()=>{
  const h=await host();
  try{
    expect(h.created.body.designSuggestions).toEqual({configured:false});
    expect(await h.send('/api/workbench/session/design/suggest/status')).toMatchObject({status:503,body:{ok:false,error:'not_configured'}});
    expect((await h.send('/api/workbench/session/design/suggest/status')).body).toEqual({ok:false,error:'not_configured'});
    expect((await h.send('/api/workbench/session/design/suggest/status','{')).body).toEqual({ok:false});
    expect((await h.send('/api/workbench/session/design/suggest/status','{"attemptId":"bad"}')).body).toEqual({ok:false,error:'invalid_request'});
    expect((await h.send('/api/workbench/session/design/suggest/preview',JSON.stringify({kind:'request',mappingId,optInKeys:[],expectedRevision:1,expectedSnapshot:h.created.body.snapshot}))).status).toBe(503);
    expect(()=>http.request('https://example.invalid')).toThrow('NETWORK_DENIED');
  }finally{await h.close();}
});
it.each(['length','stream'])('enforces the 1 MiB %s request limit before the API',async mode=>{
  const h=await host(),handle=jest.spyOn(h.api,'handle');
  try{expect((await h.send('/api/workbench/session/design/suggest/status',mode==='stream'?' '.repeat(SMALL_BODY+1):'',mode==='length'?{'content-length':String(SMALL_BODY+1)}:{},'POST',mode==='stream')).status).toBe(413);expect(handle).not.toHaveBeenCalled();}
  finally{await h.close();}
});

it('runs the configured replay request, status, selection and acceptance through actual HTTP',async()=>{
  const h=await host(true),prefix='/api/workbench/session/';
  const post=(action:string,value:unknown)=>h.send(prefix+action,JSON.stringify(value));
  try{
    expect(h.created.body.designSuggestions).toEqual({configured:true});
    const catalog=await post('catalog/import',{expectedSnapshot:h.created.body.snapshot,expectedCatalogGeneration:0,expectedBindingsGeneration:0,fileBase64:Buffer.from(JSON.stringify(h.source.catalog)).toString('base64')});expect(catalog.status).toBe(200);
    const bindings={[h.source.doc.technical.objects[0].id]:{systemKey:'synthetic',objectKey:'source-OBJECT-ID-SENTINEL'},[h.source.doc.technical.objects[1].id]:{systemKey:'synthetic',objectKey:'target-OBJECT-ID-SENTINEL'}};
    const bound=await post('catalog/bind',{expectedSnapshot:catalog.body.snapshot,expectedCatalogGeneration:catalog.body.catalogGeneration,expectedBindingsGeneration:catalog.body.bindingsGeneration,bindings});expect(bound.status).toBe(200);
    const expected={expectedRevision:1,expectedSnapshot:bound.body.snapshot};
    const preview=await post('design/suggest/preview',{kind:'request',mappingId,optInKeys:[],...expected});expect(preview.status).toBe(200);
    const command={requestPreviewId:preview.body.requestPreviewId,requestDigest:preview.body.requestDigest,...expected};
    const dispatched=await post('design/suggest/request',command);expect(dispatched.status).toBe(202);expect(h.pending).toHaveLength(1);
    const running=await post('design/suggest/status',{});expect(running.body.result).toEqual({state:'running'});expect(running.body).not.toHaveProperty('releaseGuard');
    h.pending[0].finish({kind:'ok',body:body([direct()])});await drain();
    const selected=await post('design/suggest/preview',{kind:'selection',attemptId:dispatched.body.attemptId,suggestionIds:['g01'],...expected});expect(selected.status).toBe(200);
    const accepted=await post('design/suggest/accept',{attemptId:dispatched.body.attemptId,selectionPreviewId:selected.body.selectionPreviewId,selectionDigest:selected.body.selectionDigest,reviewerRole:'Reviewer',...expected});expect(accepted.status).toBe(200);expect(accepted.body).toHaveProperty('releaseGuard');
    expect((await post('design/suggest/status',{})).body.result).toMatchObject({state:'accepted',revision:2});
    const authoritative=await h.send('/api/workbench/session','',{},'GET');expect((authoritative.body.document as {revision:{number:number}}).revision.number).toBe(2);
  }finally{await h.close();}
});
