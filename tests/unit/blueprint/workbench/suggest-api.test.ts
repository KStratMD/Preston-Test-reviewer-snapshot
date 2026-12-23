import { createWorkbenchApi } from '../../../../src/blueprint/workbench/api';
import { SessionStore, IDLE_MS } from '../../../../src/blueprint/workbench/sessions';
import { serializeEngagement } from '../../../../src/blueprint/engagement/serialize';
import type { EngagementDocument } from '../../../../src/blueprint/engagement/document';
import type { DesignSuggestionAdapter } from '../../../../src/blueprint/design/suggestions/adapter';
import { createDesignSuggestionAdapter } from '../../../../src/blueprint/design/suggestions/adapter';
import type { RequestPreviewResponse, DispatchResponse, StatusResponse, SelectionPreviewResponse, AcceptResponse, SuggestionAttempt, SuggestionContext } from '../../../../src/blueprint/design/suggestions/types';
import { installNetworkGuard } from '../design/networkGuard';
import * as diagnosticsModule from '../../../../src/blueprint/design/diagnostics';
import * as hostModule from '../../../../src/blueprint/workbench/designSuggestions';
import { Clock, setupDocument, mappingId, body, direct, drain, T0, hex } from '../design/suggestions/fixtures';

type Response = Awaited<ReturnType<ReturnType<typeof createWorkbenchApi>['handle']>>;
type Envelope = { session: { sessionId: string }; mutationEpoch: number; snapshot: { digest: string; generation: number }; document: EngagementDocument; catalogGeneration: number; bindingsGeneration: number; releaseGuard: string; releaseStateFingerprint: string; designSuggestions: { configured: boolean } };
const data = <T>(response: Response) => response.body as T;
function controlled() {
  const pending: { signal: AbortSignal; finish(value: SuggestionAttempt): void }[] = [];
  const descriptor = createDesignSuggestionAdapter({ mode: 'replay', clock: new Clock(), script: { format: 'blueprint-design-replay', schemaVersion: 1, scriptId: 'workbench', provenance: 'scripted_mock', entries: [] } }).descriptor;
  const adapter: DesignSuggestionAdapter = { descriptor, suggest: (_r, _d, _n, signal) => new Promise(finish => pending.push({ signal, finish })) };
  return { adapter, pending };
}
async function setup(adapter?: DesignSuggestionAdapter, document?:EngagementDocument, catalog?:ReturnType<typeof setupDocument>['catalog']) {
  const clock = new Clock(), store = new SessionStore(clock.now), f = setupDocument(); let serial = 100;
  if(document)f.doc=document;if(catalog)f.catalog=catalog;
  const runner = { run: jest.fn(async (): Promise<unknown> => { throw Error('unexpected compute'); }), terminateFor: jest.fn(async () => undefined) };
  const api = createWorkbenchApi({ store, runner, authoring: { now: () => T0, newId: prefix => `${prefix}_${hex(++serial)}` }, now: () => T0, ...{ suggestionAdapter: adapter, suggestionSchedule: clock.schedule } });
  const opened = await api.handle({ method: 'POST', path: '/api/workbench/sessions', body: { fileBase64: Buffer.from(serializeEngagement(f.doc, T0)).toString('base64') } });
  expect(opened.status).toBe(200); let current = data<Envelope>(opened); let context: SuggestionContext = { revision: current.document.revision.number, snapshot: current.snapshot, mutationEpoch: current.mutationEpoch };
  const id = current.session.sessionId, session = store.getLive(id); if (!session) throw Error('session fixture');
  const send = async (action: string, value: unknown, epoch = session.mutationEpoch, signal?: AbortSignal) => {
    const response = await api.handle({ method: 'POST', path: `/api/workbench/session/${action}`, sessionId: id, mutationEpoch: epoch, body: value, signal });
    if (response.status < 300 && response.body && typeof response.body === 'object') {
      if ('session' in response.body) { current = data<Envelope>(response); context = { revision: current.document.revision.number, snapshot: current.snapshot, mutationEpoch: session.mutationEpoch }; }
      if ('context' in response.body) context = data<{ context: SuggestionContext }>(response).context;
    }
    return response;
  };
  const tokens = () => ({ expectedSnapshot: current.snapshot, expectedCatalogGeneration: current.catalogGeneration, expectedBindingsGeneration: current.bindingsGeneration });
  const bindings = { [f.doc.technical.objects[0].id]: { systemKey: 'synthetic', objectKey: 'source-OBJECT-ID-SENTINEL' }, [f.doc.technical.objects[1].id]: { systemKey: 'synthetic', objectKey: 'target-OBJECT-ID-SENTINEL' } };
  const bindCatalog=async()=>{
    expect((await send('catalog/import', { ...tokens(), fileBase64: Buffer.from(JSON.stringify(f.catalog)).toString('base64') })).status).toBe(200);
    expect((await send('catalog/bind', { ...tokens(), bindings })).status).toBe(200);
  };
  await bindCatalog();
  const expected = () => ({ expectedRevision: context.revision, expectedSnapshot: context.snapshot });
  const preview = async (optInKeys: string[] = []) => { const r = await send('design/suggest/preview', { kind: 'request', mappingId, optInKeys, ...expected() }); expect(r.status).toBe(200); return data<RequestPreviewResponse>(r); };
  const start = async () => { const p = await preview(); const r = await send('design/suggest/request', { requestPreviewId: p.requestPreviewId, requestDigest: p.requestDigest, ...expected() }); expect(r.status).toBe(202); return data<DispatchResponse>(r); };
  const refresh=async()=>{const response=await api.handle({method:'GET',path:'/api/workbench/session',sessionId:id});expect(response.status).toBe(200);current=data<Envelope>(response);context={revision:current.document.revision.number,snapshot:current.snapshot,mutationEpoch:session.mutationEpoch};};
  return { api, store, runner, clock, id, session, send, expected, preview, start, bindCatalog, refresh, original: f.doc, current: () => current };
}
async function replace(f:Awaited<ReturnType<typeof setup>>, document=f.session.document) {
  await f.refresh();
  const replacement=structuredClone(document);replacement.context.title='Synthetic replacement';
  const analyzed=await f.send('import/analyze',{expectedSnapshot:f.current().snapshot,fileBase64:Buffer.from(serializeEngagement(replacement,T0)).toString('base64')});expect(analyzed.status).toBe(200);
  const analysis=data<Envelope&{analysisId:string}>(analyzed);
  const applied=await f.send('import/apply',{mode:'replace',confirmUnsaved:true,analysisId:analysis.analysisId,expectedSnapshot:analysis.snapshot,expectedRelease:analysis.releaseGuard});expect(applied.status).toBe(200);
}
let restore: () => void;
beforeAll(() => { restore = installNetworkGuard({ allowLoopback: false }); });
afterAll(() => restore());
afterEach(()=>jest.restoreAllMocks());

it('advertises inert availability and returns the exact not-configured core envelope', async () => {
  const f = await setup(); expect(f.current().designSuggestions).toEqual({ configured: false });
  expect(await f.send('design/suggest/status', {})).toEqual({ status: 503, body: { ok: false, error: 'not_configured' } });
});
it('projects independent enum opt-ins through the actual host and fences reused previews', async () => {
  const c = controlled(), f = await setup(c.adapter); expect(f.current().designSuggestions).toEqual({ configured: true });
  const source = await f.preview(['s002']); expect(source.canonicalRequest).toContain('"open"'); expect(source.canonicalRequest).not.toContain('"OPEN"');
  const target = await f.preview(['t002']); expect(target.canonicalRequest).toContain('"OPEN"'); expect(target.canonicalRequest).not.toContain('"open"');
  expect(await f.send('design/suggest/request', { ...f.expected(), requestPreviewId: source.requestPreviewId, requestDigest: source.requestDigest })).toEqual({ status: 409, body: { ok: false, error: 'preview_missing' } });
  expect(c.pending).toHaveLength(0);
});
it('returns 202 before adapter settlement, recovers the lost reply and never redispatches a consumed preview', async () => {
  const c = controlled(), f = await setup(c.adapter); const p = await f.preview();
  const command = { ...f.expected(), requestPreviewId: p.requestPreviewId, requestDigest: p.requestDigest };
  const dispatched = await f.send('design/suggest/request', command); expect(dispatched.status).toBe(202); expect(c.pending).toHaveLength(1);
  const recovered = await f.send('design/suggest/status', {}); expect(recovered.status).toBe(200);
  expect(data<StatusResponse>(recovered)).toMatchObject({ attemptId: data<DispatchResponse>(dispatched).attemptId, result: { state: 'running' } });
  expect(await f.send('design/suggest/request', command)).toEqual({ status: 409, body: { ok: false, error: 'preview_missing' } }); expect(c.pending).toHaveLength(1);
});
it('keeps passive polling and a running attempt out of the release guard and activity accounting', async () => {
  const c = controlled(), f = await setup(c.adapter); const guard = f.current().releaseGuard, activity = f.session.lastActivity;
  const started = await f.start(); f.clock.advance(5000, false);
  for (let i = 0; i < 3; i++) expect((await f.send('design/suggest/status', { attemptId: started.attemptId })).status).toBe(200);
  expect(f.session.lastActivity).toBe(activity);
  const released = await f.send('release', { expectedRelease: guard }); expect(released.status).toBe(200); expect(c.pending[0].signal.aborted).toBe(true); expect(f.store.getLive(f.id)).toBeUndefined();
});
it('ends an abort-ignoring attempt at the shared deadline even with delayed timer delivery', async () => {
  const c = controlled(), f = await setup(c.adapter); const started = await f.start(), activity = f.session.lastActivity;
  f.clock.advance(30000, false);
  expect(await f.send('design/suggest/status', {})).toMatchObject({ status: 200, body: { attemptId: started.attemptId, result: { state: 'unavailable', reason: 'deadline' } } });
  expect(f.session.lastActivity).toBe(activity); c.pending[0].finish({ kind: 'ok', body: body([direct()]) }); await drain();
  expect(await f.send('design/suggest/status', {})).toMatchObject({ body: { result: { state: 'unavailable', reason: 'deadline' } } });
});
it('invalidates a session synchronously on expiry before asynchronous reclamation', async () => {
  const c = controlled(), f = await setup(c.adapter); await f.start(); f.clock.advance(IDLE_MS, false);
  expect(f.store.getLive(f.id)).toBeUndefined(); expect(c.pending[0].signal.aborted).toBe(true);
  expect((await f.send('design/suggest/status', {})).status).toBe(404);
});
it('stales pending authority and aborts immediately when the bound catalog is cleared', async () => {
  const c = controlled(), f = await setup(c.adapter); await f.start();
  const current = f.current();
  expect((await f.send('catalog/clear', { expectedSnapshot: current.snapshot, expectedCatalogGeneration: current.catalogGeneration, expectedBindingsGeneration: current.bindingsGeneration })).status).toBe(200);
  expect(c.pending[0].signal.aborted).toBe(true);
  expect(await f.send('design/suggest/status', {})).toMatchObject({body:{result:{state:'stale',reason:'binding_changed'}}});
});
it('commits ordinary edits and stale suggestion state before firing abort listeners', async () => {
  const c = controlled(), f = await setup(c.adapter); await f.start(); let observed = '';
  c.pending[0].signal.addEventListener('abort', () => { observed = f.session.document.context.title; });
  const edited = await f.send('edit', {...f.expected(),edit:{op:'set_context',patch:{title:'Changed after dispatch'}}});
  expect(edited.status).toBe(200); expect(observed).toBe('Changed after dispatch');
  expect(await f.send('design/suggest/status', {})).toMatchObject({body:{result:{state:'stale'}}});
});
it('retains ten-attempt quota across a same-session replacement and never waits for the adapter',async()=>{
  const c=controlled(),f=await setup(c.adapter);
  for(let i=0;i<9;i++){const started=await f.start();expect((await f.send('design/suggest/cancel',{attemptId:started.attemptId})).status).toBe(200);}
  await f.start();expect(c.pending).toHaveLength(10);await replace(f);expect(c.pending[9].signal.aborted).toBe(true);
  await f.bindCatalog();const p=await f.preview();
  expect(await f.send('design/suggest/request',{...f.expected(),requestPreviewId:p.requestPreviewId,requestDigest:p.requestDigest})).toEqual({status:429,body:{ok:false,error:'attempt_quota'}});expect(c.pending).toHaveLength(10);
});
it('installs replacement generation before synchronous adapter abort observers run',async()=>{
  const create=hostModule.createWorkbenchSuggestions;let service:ReturnType<typeof create>|undefined;
  jest.spyOn(hostModule,'createWorkbenchSuggestions').mockImplementation(deps=>{service=create(deps);return service;});
  const c=controlled(),f=await setup(c.adapter);await f.start();let observed=-1;
  c.pending[0].signal.addEventListener('abort',()=>{if(service)observed=service.forSession(f.session).host.committedIdentity(f.session.document).snapshot.generation;});
  await replace(f);expect(observed).toBe(1);
});
it('retains historical accepted recovery after replacement without reapplying the edit',async()=>{
  const c=controlled(),f=await setup(c.adapter),started=await f.start();c.pending[0].finish({kind:'ok',body:body([direct()])});await drain();
  const selected=data<SelectionPreviewResponse<unknown>>(await f.send('design/suggest/preview',{kind:'selection',attemptId:started.attemptId,suggestionIds:['g01'],...f.expected()}));
  const command={...f.expected(),attemptId:started.attemptId,selectionPreviewId:selected.selectionPreviewId,selectionDigest:selected.selectionDigest,reviewerRole:'Reviewer'};
  expect((await f.send('design/suggest/accept',command)).status).toBe(200);await replace(f,f.original);
  const current=f.session.document;expect(current.revision.number).toBe(1);
  expect(await f.send('design/suggest/status',{})).toMatchObject({body:{context:{revision:1},result:{state:'accepted',revision:2}}});
  expect(await f.send('design/suggest/accept',command)).toMatchObject({status:409,body:{error:'already_accepted'}});expect(f.session.document).toBe(current);
});
it('revokes running work at the actual recovery fence and retains the epoch receipt',async()=>{
  const c=controlled(),f=await setup(c.adapter);await f.start();const command={fenceId:'b'.repeat(64)};
  expect(await f.send('recovery-fence',command,0)).toEqual({status:200,body:{ok:true,mutationEpoch:1}});expect(c.pending[0].signal.aborted).toBe(true);
  expect(await f.send('recovery-fence',command,0)).toEqual({status:200,body:{ok:true,mutationEpoch:1}});
  expect(await f.send('design/suggest/status',{},0)).toMatchObject({status:409,body:{error:'mutation_epoch_changed'}});
  expect(await f.send('design/suggest/status',{},1)).toMatchObject({body:{result:{state:'stale'}}});
});
it('previews and atomically accepts a selected list, then recovers accepted status without another edit', async () => {
  const c = controlled(), f = await setup(c.adapter); const started = await f.start();
  c.pending[0].finish({ kind: 'ok', body: body([direct()]) }); await drain();
  const response = await f.send('design/suggest/preview', { kind: 'selection', attemptId: started.attemptId, suggestionIds: ['g01'], ...f.expected() }); expect(response.status).toBe(200);
  const selected = data<SelectionPreviewResponse<unknown>>(response); expect(selected.fieldMappings).toHaveLength(2); expect(selected.diagnostics).toHaveProperty('before');
  const command = { ...f.expected(), attemptId: started.attemptId, selectionPreviewId: selected.selectionPreviewId, selectionDigest: selected.selectionDigest, reviewerRole: 'Reviewer' };
  const accepted = await f.send('design/suggest/accept', command); expect(accepted.status).toBe(200); expect(accepted.body).toHaveProperty('releaseGuard'); expect(accepted.body).toHaveProperty('releaseStateFingerprint');
  expect(f.session.document.revision.number).toBe(2); expect(f.session.document.technical.mappings[0].fieldMappings).toEqual(selected.fieldMappings); expect(f.session.technicalChecks).toEqual({});
  expect(data<AcceptResponse>(accepted)).toMatchObject({ result: { state: 'accepted', revision: 2 } });
  expect(await f.send('design/suggest/status', {})).toMatchObject({ body: { result: { state: 'accepted', revision: 2 } } });
  expect(await f.send('design/suggest/accept', command)).toMatchObject({ status: 409, body: { ok: false, error: 'already_accepted' } }); expect(f.session.document.revision.number).toBe(2);
});
it('returns a usable refreshed guard on acceptance refusal and retains the receipt while checks clear', async()=>{
  const c=controlled(),f=await setup(c.adapter),started=await f.start();c.pending[0].finish({kind:'ok',body:body([direct()])});await drain();
  const response=await f.send('design/suggest/preview',{kind:'selection',attemptId:started.attemptId,suggestionIds:['g01'],...f.expected()});
  const selected=data<SelectionPreviewResponse<unknown>>(response);
  f.session.technicalChecks[mappingId]={ok:true,issues:[],goldenPassed:0,goldenTotal:0,coveredDesignDigest:'a'.repeat(64)};
  const command={...f.expected(),attemptId:started.attemptId,selectionPreviewId:selected.selectionPreviewId,selectionDigest:selected.selectionDigest,reviewerRole:'Reviewer'};
  const refused=await f.send('design/suggest/accept',command);expect(refused).toMatchObject({status:409,body:{error:'evidence_present',releaseGuard:expect.stringMatching(/^[a-f0-9]{64}$/),releaseStateFingerprint:expect.any(String)}});
  expect((await f.send('clear-evidence',{expectedRelease:data<{releaseGuard:string}>(refused).releaseGuard})).status).toBe(200);
  expect((await f.send('design/suggest/accept',command)).status).toBe(200);expect(f.session.document.revision.number).toBe(2);
});
it('bounds the complete escaped selection response before replacing the prior receipt',async()=>{
  const c=controlled(),f=await setup(c.adapter),started=await f.start();c.pending[0].finish({kind:'ok',body:body([direct()])});await drain();
  const command={kind:'selection',attemptId:started.attemptId,suggestionIds:['g01'],...f.expected()};
  const previous=data<SelectionPreviewResponse<unknown>>(await f.send('design/suggest/preview',command));
  const diagnostic:diagnosticsModule.Diagnostic={code:'mapping_tests_unreviewed',severity:'advisory',mappingId,message:'"'.repeat(500),nextAction:'"'.repeat(100),basis:{mappingDesignDigest:'a'.repeat(64),catalogDigest:null,bindingsDigest:null}};
  const spy=jest.spyOn(diagnosticsModule,'diagnoseMappings').mockReturnValue({diagnostics:Array.from({length:1000},()=>diagnostic),omitted:0});
  expect(await f.send('design/suggest/preview',command)).toEqual({status:413,body:{ok:false,error:'response_too_large'}});spy.mockRestore();
  expect((await f.send('design/suggest/accept',{...f.expected(),attemptId:started.attemptId,selectionPreviewId:previous.selectionPreviewId,selectionDigest:previous.selectionDigest,reviewerRole:'Reviewer'})).status).toBe(200);
});
it.each([{diagnostics:[],omitted:-1},{diagnostics:[],omitted:0,authority:'forged'},{diagnostics:[{code:'forged'}],omitted:0}])('refuses malformed diagnostic presentation before issuing a receipt: %j',async invalid=>{
  const c=controlled(),f=await setup(c.adapter),started=await f.start();c.pending[0].finish({kind:'ok',body:body([direct()])});await drain();
  jest.spyOn(diagnosticsModule,'diagnoseMappings').mockReturnValue(invalid as unknown as ReturnType<typeof diagnosticsModule.diagnoseMappings>);
  expect(await f.send('design/suggest/preview',{kind:'selection',attemptId:started.attemptId,suggestionIds:['g01'],...f.expected()})).toEqual({status:500,body:{ok:false,error:'operation_failed'}});
  expect(f.session.document.revision.number).toBe(1);
});
it.each([
  ['preview', {}], ['preview', { kind: 'request', mappingId, optInKeys: [], expectedRevision: '1', expectedSnapshot: { digest: 'a'.repeat(64), generation: 0 } }],
  ['preview', { kind: 'selection', attemptId: 'a'.repeat(64), suggestionIds: [], expectedRevision: 1, expectedSnapshot: { digest: 'a'.repeat(64), generation: 0 } }],
  ['request', { requestPreviewId: 'a'.repeat(64), requestDigest: 'a'.repeat(64), expectedRevision: 1, expectedSnapshot: { digest: 'a'.repeat(64), generation: 0 }, bindings: {} }],
  ['status', { attemptId: 'bad' }], ['status', { provenance: 'forged' }], ['cancel', { attemptId: 'a'.repeat(64), extra: true }],
  ['accept', { attemptId: 'a'.repeat(64), selectionPreviewId: 'a'.repeat(64), selectionDigest: 'a'.repeat(64), expectedRevision: 1, expectedSnapshot: { digest: 'a'.repeat(64), generation: 0 }, reviewerRole: 'Reviewer', mappings: [] }],
] as const)('strictly rejects malformed or caller-authoritative %s body', async (action, payload) => {
  const c = controlled(), f = await setup(c.adapter); const document = f.session.document;
  const response=await f.send(`design/suggest/${action}`, payload);
  if(action==='accept') expect(response).toMatchObject({status:400,body:{ok:false,error:'invalid_request',releaseGuard:expect.any(String),releaseStateFingerprint:expect.any(String)}});
  else expect(response).toEqual({ status: 400, body: { ok: false, error: 'invalid_request' } });
  expect(f.session.document).toBe(document); expect(c.pending).toHaveLength(0);
});

it.each([
  ['status',()=>({attemptId:'d'.repeat(64)}),404,'attempt_missing'],
  ['cancel',()=>({attemptId:'d'.repeat(64)}),404,'attempt_missing'],
  ['preview',()=>({kind:'request',mappingId:'map_missing',optInKeys:[]}),404,'unknown_mapping'],
  ['preview',()=>({kind:'request',mappingId,optInKeys:['s999']}),422,'unknown_opt_in'],
  ['preview',()=>({kind:'request',mappingId,optInKeys:['s001','s001']}),400,'invalid_request'],
  ['preview',()=>({kind:'selection',attemptId:'d'.repeat(64),suggestionIds:['g01','g01']}),400,'invalid_request'],
  ['preview',()=>({kind:'selection',attemptId:'d'.repeat(64),suggestionIds:['g01']}),404,'attempt_missing'],
] as const)('maps configured %s refusal %s through the actual route',async(action,payload,status,error)=>{
  const c=controlled(),f=await setup(c.adapter);expect(await f.send('design/suggest/'+action,{...(action==='status'||action==='cancel'?{}:f.expected()),...payload()})).toEqual({status,body:{ok:false,error}});
});

it('keeps a save confirmation usable through passive polls and invalidates on confirmed save only',async()=>{
  const c=controlled(),f=await setup(c.adapter);await f.start();
  const offered=await f.send('save',{expectedSnapshot:f.current().snapshot});expect(offered.status).toBe(200);expect(c.pending[0].signal.aborted).toBe(false);
  const saved=data<Envelope&{file:{revision:number;digest:string;saveId:string}}>(offered);
  for(let i=0;i<3;i++)expect((await f.send('design/suggest/status',{})).status).toBe(200);
  expect((await f.send('save',{expectedSnapshot:saved.snapshot,expectedRelease:saved.releaseGuard,confirm:{revision:saved.file.revision,digest:saved.file.digest,saveId:saved.file.saveId}})).status).toBe(200);
  expect(c.pending[0].signal.aborted).toBe(true);expect(f.session.dirty).toBe(false);
});
it('overlays diagnostics on only the validated mapping when two mappings are identical',async()=>{
  const source=setupDocument(),document=structuredClone(source.doc),catalog=structuredClone(source.catalog),secondId='map_'+hex(2);
  document.technical.mappings.push({...structuredClone(document.technical.mappings[0]),id:secondId});
  catalog.systems[0].objects[1].fields[1].readOnly=true;
  const c=controlled(),f=await setup(c.adapter,document,catalog);
  const preview=data<RequestPreviewResponse>(await f.send('design/suggest/preview',{kind:'request',mappingId:secondId,optInKeys:[],...f.expected()}));
  const started=data<DispatchResponse>(await f.send('design/suggest/request',{requestPreviewId:preview.requestPreviewId,requestDigest:preview.requestDigest,...f.expected()}));
  c.pending[0].finish({kind:'ok',body:body([direct()])});await drain();
  const response=await f.send('design/suggest/preview',{kind:'selection',attemptId:started.attemptId,suggestionIds:['g01'],...f.expected()});expect(response.status).toBe(200);
  const selected=data<SelectionPreviewResponse<{before:diagnosticsModule.Diagnostic[];after:diagnosticsModule.Diagnostic[]}>>(response);
  expect(selected.diagnostics.after).toContainEqual(expect.objectContaining({code:'read_only_target_written',mappingId:secondId,fieldMappingIndex:1}));
  expect(selected.diagnostics.after.filter(d=>d.mappingId===mappingId)).toEqual(selected.diagnostics.before.filter(d=>d.mappingId===mappingId));
  expect(f.session.document.technical.mappings.map(m=>m.fieldMappings.length)).toEqual([1,1]);
});
