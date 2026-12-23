const { createLifecycle } = require('../../../../src/blueprint/workbench/ui/lifecycle.js');

test.each([['commitAiEvidenceRepair', 'repairs/commit', 'handle'], ['acceptAiMapping', 'mapping/accept', 'selectionHandle']])(
  '%s uses the current server epoch and posts only its reviewed handle',
  async (method, route, key) => {
    const sessionId = 'synthetic-session';
    const handle = 'd56827dd-cdf7-4776-a266-0390bacc3952';
    const snapshot = { digest: 'a'.repeat(64), generation: 1 };
    const before = { session: { sessionId, revision: 3, dirty: true }, document: { context: { title: 'Before' } }, snapshot, mutationEpoch: 7 };
    const after = { ...before, session: { ...before.session, revision: 4 }, document: { context: { title: 'After' } },
      snapshot: { ...snapshot, digest: 'b'.repeat(64) }, ok: true };
    const fetcher = jest.fn()
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ ok: true, revision: 4 }) })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => after });
    const lifecycle = createLifecycle('synthetic-launch-key', fetcher);
    lifecycle.activate(before);
    expect(await lifecycle[method](handle, snapshot)).toEqual({ ok: true });
    expect(fetcher.mock.calls[0]).toEqual(['/api/workbench/sessions/' + sessionId + '/ai/' + route,
      expect.objectContaining({ headers: expect.objectContaining({ 'X-Workbench-Session': sessionId, 'X-Workbench-Epoch': '7' }),
        body: JSON.stringify({ [key]: handle }) })]);
    expect(lifecycle.state().document).toEqual(after.document);
  },
);

test('a throwing change listener does not interrupt pending updates or other listeners', () => {
  const life = createLifecycle('secret', jest.fn());
  const listener = jest.fn();
  life.onChange(() => { throw new Error('listener failed'); });
  const unsubscribe = life.onChange(listener);
  expect(life.setPending('title', 'draft')).toBe(true);
  expect(life.state().pending.title).toBe('draft');
  expect(listener).toHaveBeenCalledTimes(1);
  unsubscribe();
  life.setPending('title', 'next');
  expect(listener).toHaveBeenCalledTimes(1);
});

describe('readiness authoring navigation', () => {
  function navigate(code:string, records:Array<{type:string,id:string}>, pending:Record<string,string> = {}, emptyFields = false) {
    const fs=require('fs'); const vm=require('vm');
    const source=fs.readFileSync(require.resolve('../../../../src/blueprint/workbench/ui/view.js'),'utf8');
    const navigation='const sectionPages = null;\n' + source.slice(source.indexOf('  const findingTargets ='),source.indexOf('  function mount(')) + source.slice(source.indexOf('  function navigateFinding('),source.indexOf('    function render()'));
    const heading={tagName:'H2',disabled:false,closest:()=>null,hasAttribute:()=>false,focus:jest.fn(),scrollIntoView:jest.fn()};
    const acceptance={tagName:'SELECT',id:'',disabled:false,closest:()=>null,hasAttribute:()=>false,focus:jest.fn(),scrollIntoView:jest.fn(),options:[],value:''};
    const form={dataset:{section:'trace'}};
    const requirement={tagName:'SELECT',id:'',name:'trace.requirement',form,disabled:false,closest:()=>null,hasAttribute:()=>false,focus:jest.fn(),scrollIntoView:jest.fn(),dispatchEvent:jest.fn(),options:[{value:'req_1'},{value:'req_2'}],value:'req_1'};
    const makeSelect=(section:string,name:string,values:string[])=>({tagName:'SELECT',id:'',name,form:{dataset:{section}},disabled:false,closest:()=>null,hasAttribute:()=>false,focus:jest.fn(),scrollIntoView:jest.fn(),dispatchEvent:jest.fn(),options:values.map(value=>({value})),value:values[0]});
    const inclusion=makeSelect('editInclusion','',['inc_1','inc_2']);
    const mapping=makeSelect('golden','golden.mapping',['map_1','map_2']);
    const objectSystem=makeSelect('object','object.system',['sys_1','sys_2']);
    const ownershipObject=makeSelect('ownership','ownership.object',['obj_1','obj_2']);
    const mappingSelect=makeSelect('checks','mapping.select',['map_1','map_2']);
    const fields=makeSelect('fieldEdit','',['map_1:0',...(emptyFields ? [] : ['map_2:0'])]);
    const status={textContent:''};
    const document={querySelector:(selector:string)=>({'#trace-requirement':requirement,'#acceptance-baseline':acceptance,'#disposition-inclusion':inclusion,'#golden-mapping':mapping,'#object-system':objectSystem,'#ownership-object':ownershipObject,'#mapping-select':mappingSelect,'#field-edit-choice':fields}[selector] ?? null),getElementById:()=>heading};
    const stateDocument={technical:{objects:[{id:'obj_1',systemId:'sys_1'},{id:'obj_2',systemId:'sys_2'}],ownership:[{id:'own_1',objectId:'obj_1'},{id:'own_2',objectId:'obj_2'}],mappings:[{id:'map_1',targetObjectId:'obj_1',fieldMappings:[{}]},{id:'map_2',targetObjectId:'obj_2',fieldMappings:emptyFields ? [] : [{}]}]}};
    vm.runInNewContext(navigation+'\nnavigateFinding(finding);',{document,scope:document,renderAuthoring:jest.fn(),status,adapter:{snapshot:()=>({pending,document:stateDocument}),setPending:jest.fn()},finding:{code,records}});
    return {heading,acceptance,requirement,inclusion,mapping,objectSystem,ownershipObject,mappingSelect,fields,status};
  }
  it('routes every readiness finding to its fixed control and referenced option', () => {
    const cases:Array<[string,string,string,string,string]> = [];
    const add=(codes:string,selector:string,type:string,value:string)=>codes.split(' ').forEach(code=>cases.push([code,selector,type,value]));
    add('purpose_missing','#context-form [name="purpose"]','none','');
    add('outcomes_missing','[name="outcome.statement"]','none','');
    add('requirement_or_deliverable_missing','[name="deliverable.title"]','none','');
    add('inclusions_exclusions_missing','[name="inclusion.statement"]','none','');
    add('responsibility_missing','#context-form [name="responsibleStaffRole"]','deliverable','');
    add('acceptance_criteria_missing','[name="criterion.statement"]','none','');
    add('commercial_inputs_undispositioned','[name="commercial.disposition"]','none','');
    add('imported_findings_undispositioned','#import-disposition','none','');
    add('no_baseline draft_changed_since_baseline','#create-baseline','none','');
    add('none_recorded revoked_or_superseded rejected awaiting_reconfirmation audience_digest_unavailable audience_digest_mismatch','#acceptance-baseline','none','');
    add('conditional','#condition-select','none','');
    add('inclusion_unlinked inclusion_unresolved_incomplete','#disposition-inclusion','inclusion','inc_2');
    add('contradiction_open','#resolve-contradiction','contradiction','con_2');
    add('critical_unknown_unresolved','#resolve-unknown','unknown','unk_2');
    add('requirement_uncovered','#trace-requirement','requirement','req_2');
    add('tolerance_unspecified','#tolerance-criterion','acceptance_criterion','crit_2');
    add('risk_without_disposition','#risk-disposition-select','risk','risk_2');
    add('change_request_open','#change-disposition','change_request','change_2');
    add('profile_conflict_selected_mapping','[name="profile.value"]','mapping','');
    add('not_applicable_reason_missing','[name="technicalApplicability.reason"]','none','');
    add('not_applicable_conflicts_profile','[name="profile.value"]','none','');
    add('systems_missing','[name="system.vendor"]','none','');
    add('objects_missing','[name="object.system"]','none','');
    add('no_mapping_selected','#mapping-delivery-select','none','');
    add('contract_not_projectable','#mapping-select','none','');
    add('system_incomplete','#edit-system-select','system','sys_2');
    add('object_system_unresolved object_api_missing','#object-system','object','sys_2');
    add('object_key_missing','#object-keys-select','object','obj_2');
    add('ownership_unresolved','#ownership-object','ownership','obj_2');
    add('ownership_missing','#ownership-object','mapping','obj_2');
    add('transport_unresolved','#transport-from','transport','sys_2');
    add('mapping_tests_not_applicable_while_selected','#mapping-delivery-select','mapping','map_2');
    add('design_reference_unresolved synthetic_tests_not_run synthetic_tests_stale synthetic_tests_failed','#mapping-select','mapping','map_2');
    add('mapping_contract_invalid','#field-edit-choice','mapping','map_2:0');
    add('golden_cases_missing','#golden-mapping','mapping','map_2');
    add('contract_semantic_issue','#technical-heading','none','');
    add('contract_validation_not_run contract_validation_stale contract_validation_failed','#test-mapping','none','');
    // Unknown finding codes use the fixed record fallback routes.
    cases.push(
      ['unknown_code','#requirement-edit-select','requirement','req_2'], ['unknown_code','#edit-deliverable-select','deliverable','del_2'],
      ['unknown_code','#edit-inclusion-select','inclusion','inc_2'], ['unknown_code','#resolve-contradiction','contradiction','con_2'],
      ['unknown_code','#resolve-unknown','unknown','unk_2'], ['unknown_code','#change-disposition','change_request','change_2'],
      ['unknown_code','#mapping-select','mapping','map_2'], ['unknown_code','#edit-system-select','system','sys_2'],
      ['unknown_code','#object-keys-select','object','obj_2'], ['unknown_code','#consumer-add-ownership','ownership','own_2'],
      ['unknown_code','#tolerance-criterion','acceptance_criterion','crit_2'], ['unknown_code','#risk-detail-select','risk','risk_2']
    );
    const ids:Record<string,string>={deliverable:'del_2',inclusion:'inc_2',contradiction:'con_2',unknown:'unk_2',requirement:'req_2',acceptance_criterion:'crit_2',risk:'risk_2',change_request:'change_2',system:'sys_2',object:'obj_2',ownership:'own_2',mapping:'map_2',transport:'transport_2'};
    const fs=require('fs'); const vm=require('vm');
    const source=fs.readFileSync(require.resolve('../../../../src/blueprint/workbench/ui/view.js'),'utf8');
    const navigation='const sectionPages = null;\n' + source.slice(source.indexOf('  const findingTargets ='),source.indexOf('  function mount(')) + source.slice(source.indexOf('  function navigateFinding('),source.indexOf('    function render()'));
    const technical={objects:[{id:'obj_1',systemId:'sys_1'},{id:'obj_2',systemId:'sys_2'}],ownership:[{id:'own_1',objectId:'obj_1'},{id:'own_2',objectId:'obj_2'}],transports:[{id:'transport_1',fromSystemId:'sys_1'},{id:'transport_2',fromSystemId:'sys_2'}],mappings:[{id:'map_1',targetObjectId:'obj_1',fieldMappings:[{}]},{id:'map_2',targetObjectId:'obj_2',fieldMappings:[{}]}]};
    const stateDocument={technical,scope:{requirements:[{id:'req_1'},{id:'req_2'}],inclusions:[{id:'inc_1'},{id:'inc_2'}],unknowns:[{id:'unk_1'},{id:'unk_2'}],risks:[{id:'risk_1'},{id:'risk_2'}]},delivery:{deliverables:[{id:'del_1'},{id:'del_2'}],acceptanceCriteria:[{id:'crit_1'},{id:'crit_2'}],changeRequests:[{id:'change_1'},{id:'change_2'}]},discovery:{contradictions:[{id:'con_1'},{id:'con_2'}]}};
    for (const [code,selector,type,value] of cases) {
      const first=value ? value.replace(/_2(?=:|$)/,'_1') : 'first';
      const target={tagName:'SELECT',id:'',name:'choice',form:{dataset:{section:'edit'}},disabled:false,closest:()=>null,hasAttribute:()=>false,focus:jest.fn(),scrollIntoView:jest.fn(),dispatchEvent:jest.fn(),options:[{value:first},{value:value || 'second'}],value:first};
      const heading={...target,tagName:'H2',focus:jest.fn()};
      const document={querySelector:(actual:string)=>actual===selector ? target : null,getElementById:()=>heading};
      const finding={code,records:type==='none' ? [] : [{type,id:ids[type]}]};
      vm.runInNewContext(navigation+'\nnavigateFinding(finding);',{document,scope:document,renderAuthoring:jest.fn(),finding,status:{textContent:''},adapter:{snapshot:()=>({pending:{},document:stateDocument}),setPending:jest.fn()}});
      expect([code,target.value,target.focus.mock.calls.length]).toEqual([code,value || first,1]);
      expect(heading.focus).not.toHaveBeenCalled();
    }
  });
  it('keeps the selected field row when a mapping has no rows', () => {
    const result=navigate('mapping_contract_invalid',[{type:'mapping',id:'map_2'}],{},true);
    expect(result.fields.value).toBe('map_1:0'); expect(result.heading.focus).toHaveBeenCalled();
  });
  it('does not switch a field row with pending edits', () => {
    const result=navigate('mapping_contract_invalid',[{type:'mapping',id:'map_2'}],{'fieldEdit.mapping':'map_1','fieldEdit.index':'0','fieldEdit.source':'draft'});
    expect(result.fields.value).toBe('map_1:0'); expect(result.status.textContent).toMatch(/pending/i);
  });
  it.each(['none_recorded','revoked_or_superseded'])('directs %s to acceptance authoring', code => {
    const result=navigate(code,[]); expect(result.acceptance.focus).toHaveBeenCalled();expect(result.heading.focus).not.toHaveBeenCalled();
  });
  it('selects the referenced requirement', () => {
    const result=navigate('requirement_uncovered',[{type:'requirement',id:'req_2'}]);
    expect(result.requirement.value).toBe('req_2');expect(result.requirement.focus).toHaveBeenCalled();
  });
  it('explains a conflicting draft without changing the selected requirement', () => {
    const result=navigate('requirement_uncovered',[{type:'requirement',id:'req_2'}],{'trace.requirement':'req_1','trace.deliverable':'del_1'});
    expect(result.requirement.value).toBe('req_1');expect(result.status.textContent).toMatch(/pending/i);expect(result.requirement.focus).not.toHaveBeenCalled();
  });
  it.each([['inclusion_unlinked','inclusion','inc_2','inclusion'],['golden_cases_missing','mapping','map_2','mapping']] as const)('selects the second record for %s', (code,type,id,control) => {
    const result=navigate(code,[{type,id}]);expect(result[control].value).toBe(id);expect(result[control].focus).toHaveBeenCalled();
  });
  it.each([['inclusion_unlinked','inclusion','inc_2','inclusion',{'editInclusion.id':'inc_1','editInclusion.owner':'draft'}],['golden_cases_missing','mapping','map_2','mapping',{'golden.mapping':'map_1','golden.name':'draft'}]] as const)('keeps the pending draft for %s', (code,type,id,control,pending) => {
    const result=navigate(code,[{type,id}],pending);expect(result[control].value).not.toBe(id);expect(result.status.textContent).toMatch(/pending/i);expect(result[control].focus).not.toHaveBeenCalled();
  });
  it.each([['object_api_missing','object','obj_2','objectSystem','sys_2'],['ownership_unresolved','ownership','own_2','ownershipObject','obj_2']] as const)('selects the parent option for %s', (code,type,id,control,value) => {
    const result=navigate(code,[{type,id}]);expect(result[control].value).toBe(value);expect(result[control].focus).toHaveBeenCalled();expect(result.status.textContent).not.toMatch(/unavailable/i);
  });
  it.each([['object_system_unresolved','object','missing','objectSystem','sys_1'],['ownership_unresolved','ownership','missing','ownershipObject','obj_1']] as const)('focuses %s when the parent cannot be resolved', (code,type,id,control,value) => {
    const result=navigate(code,[{type,id}]);expect(result[control].value).toBe(value);expect(result[control].focus).toHaveBeenCalled();expect(result.status.textContent).not.toMatch(/unavailable/i);
  });
});

it.each([
  ['editEvidence', {'editEvidence.id':'ev_00000001','editEvidence.statement':'old','editEvidence.label':'reported'}, 'editEvidence.statement', 'editEvidence.id', 'ev_00000001'],
  ['revoke', {'revoke.acceptance':'acc_00000001','revoke.reason':'old'}, 'revoke.reason', 'revoke.acceptance', 'acc_00000001'],
  ['intention', {'intention.capability':'schema_tools','intention.rationale':'old'}, 'intention.rationale', 'intention.capability', 'schema_tools'],
] as const)('keeps the %s target bound to a newer draft after delayed success', async (section, fields, draft, target, expected) => {
  let finish:(value:unknown)=>void=()=>{};
  const initial={session:{sessionId:'session',revision:1},snapshot:{digest:'a'.repeat(64),generation:0},document:{evidence:[{id:'ev_00000001'}],history:{acceptances:[{id:'acc_00000001'}]},capabilities:[]}};
  const life=createLifecycle('launch',()=>new Promise(resolve=>{finish=resolve;}));life.activate(initial);
  for(const [key,value] of Object.entries(fields)) life.setPending(key,value);
  const action=life.applySection(section);life.setPending(draft,'newer');
  finish({ok:true,status:200,json:async()=>({ok:true,...initial})});
  expect(await action).toEqual({ok:true});expect(life.state().pending[draft]).toBe('newer');expect(life.state().pending[target]).toBe(expected);
});

it('sends evidence details and capability intentions through guarded edits', async () => {
  const fetcher=jest.fn(async (_url:string, options:RequestInit) => ({ok:false,status:422,json:async()=>({ok:false,error:'invalid_edit'})}));
  const life=createLifecycle('launch',fetcher);
  life.activate({session:{sessionId:'session',revision:1},snapshot:{digest:'a'.repeat(64),generation:0},mutationEpoch:0,document:{evidence:[],capabilities:[]}});
  for (const [key,value] of Object.entries({'evidence.statement':'Observed','evidence.label':'reported','evidence.observedAt':'2026-01-01','evidence.environment':'test','evidence.limitations':'limited'})) life.setPending(key,value);
  await life.applySection('evidence');
  expect(JSON.parse(String(fetcher.mock.calls[0][1].body)).edit.record).toMatchObject({observedAt:'2026-01-01',environment:'test',limitations:'limited'});
  expect(life.state().pending['evidence.limitations']).toBe('limited');
  life.setPending('intention.capability','schema_tools'); life.setPending('intention.rationale','Later');
  await life.applySection('intention');
  expect(JSON.parse(String(fetcher.mock.calls[1][1].body)).edit).toEqual({op:'set_capability_intention',capability:'schema_tools',rationale:'Later'});
});

it('removes only a current evidence record or intention through guarded edits and preserves drafts on refusal', async () => {
  const fetcher=jest.fn(async (_url:string,_options:RequestInit)=>({ok:false,status:422,json:async()=>({ok:false,error:'evidence_referenced'})}));
  const life=createLifecycle('launch',fetcher);
  life.activate({session:{sessionId:'session',revision:3},snapshot:{digest:'a'.repeat(64),generation:0},mutationEpoch:0,document:{evidence:[{id:'ev_00000001'}],capabilities:[{id:'cap_00000001'}]}});
  life.setPending('intention.rationale','draft');
  expect(await life.removeEvidence('ev_00000001')).toMatchObject({ok:false,error:'evidence_referenced'});
  expect(JSON.parse(String(fetcher.mock.calls[0][1].body))).toMatchObject({expectedRevision:3,edit:{op:'delete_record',type:'evidence',id:'ev_00000001'}});
  expect(life.state().pending['intention.rationale']).toBe('draft');
  await life.removeIntention('cap_00000001');
  expect(JSON.parse(String(fetcher.mock.calls[1][1].body)).edit).toEqual({op:'remove_capability_intention',id:'cap_00000001'});
  await life.removeIntention('cap_missing'); expect(fetcher).toHaveBeenCalledTimes(2);
});
it('does not add a bank question whose path is retained in the document', async () => {
  const fetcher=jest.fn();const life=createLifecycle('launch',fetcher);
  life.activate({session:{sessionId:'session',revision:1},snapshot:{digest:'a'.repeat(64),generation:0},document:{discovery:{questions:[{questionId:'goals',status:'retired'}],responses:[{text:'keep'}]}}});
  expect(await life.addBankQuestion({path:'goals',question:'Question'})).toEqual({ok:false,duplicate:true});
  expect(fetcher).not.toHaveBeenCalled();expect(life.state().document.discovery.responses).toEqual([{text:'keep'}]);
});
it('edits an existing evidence record and explicitly clears optional fields', async () => {
  const fetcher=jest.fn(async (_url:string,_options:RequestInit)=>({ok:false,status:422,json:async()=>({ok:false,error:'rejected'})}));
  const life=createLifecycle('launch',fetcher);
  life.activate({session:{sessionId:'session',revision:1},snapshot:{digest:'a'.repeat(64),generation:0},document:{evidence:[{id:'ev_00000001',sourceRef:'old'}]}});
  for(const [key,value] of Object.entries({'editEvidence.id':'ev_00000001','editEvidence.statement':'Revised','editEvidence.label':'reported','editEvidence.source':'','editEvidence.environment':'lab'})) life.setPending(key,value);
  await life.applySection('editEvidence');
  expect(JSON.parse(String(fetcher.mock.calls[0][1].body)).edit).toMatchObject({op:'update_record',type:'evidence',id:'ev_00000001',patch:{statement:'Revised',label:'reported',environment:'lab'},clear:['sourceRef']});
  expect(life.state().pending['editEvidence.statement']).toBe('Revised');
});
it('does not revoke an already revoked acceptance and retains the reason', async () => {
  const fetcher=jest.fn();const life=createLifecycle('launch',fetcher);
  life.activate({session:{sessionId:'session',revision:1},snapshot:{digest:'a'.repeat(64),generation:0},document:{history:{acceptances:[{id:'acc_00000001',revokedAt:'2026-01-01'}]}}});
  life.setPending('revoke.acceptance','acc_00000001');life.setPending('revoke.reason','reason');
  expect(await life.applySection('revoke')).toEqual({ok:false});expect(fetcher).not.toHaveBeenCalled();expect(life.state().pending['revoke.reason']).toBe('reason');
});

it('sends revocation for a current acceptance and retains the returned history', async () => {
  const initial={session:{sessionId:'session',revision:1},snapshot:{digest:'a'.repeat(64),generation:0},document:{history:{acceptances:[{id:'acc_00000001',disposition:'accepted',conditions:[]}]}}};
  const updated=structuredClone(initial);updated.session.revision=2;
  Object.assign(updated.document.history.acceptances[0],{revokedAt:'2026-01-01',revokedReason:'Withdrawn'});
  const fetcher=jest.fn(async (_url:string,_options:RequestInit)=>({ok:true,status:200,json:async()=>({ok:true,...updated})}));
  const life=createLifecycle('launch',fetcher);life.activate(initial);
  life.setPending('revoke.acceptance','acc_00000001');life.setPending('revoke.reason','Withdrawn');
  expect(await life.applySection('revoke')).toEqual({ok:true});
  expect(JSON.parse(String(fetcher.mock.calls[0][1].body)).edit).toEqual({op:'revoke_acceptance',acceptanceId:'acc_00000001',reason:'Withdrawn'});
  expect(life.state().document.history.acceptances[0]).toMatchObject({revokedAt:'2026-01-01',revokedReason:'Withdrawn'});
});

it.each([['launch-secret','value'],['launch-secret','key'],['session-secret','value'],['session-secret','key']] as const)('detects credential %s in staged import %s and inspected server document', async (secret,location) => {
  const unsafe=location==='key'?{[secret]:'synthetic'}:{title:`synthetic ${secret}`};
  const base={session:{sessionId:'session-secret',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},releaseGuard:'b'.repeat(64),document:{context:{title:'Safe'}}};
  const response={...base,releaseReview:{technicalChecks:{},contractValidation:null,pendingSave:null,pendingImport:{analysisId:'c'.repeat(64),document:{context:unsafe}}}};
  const life=createLifecycle('launch-secret',async()=>({ok:true,status:200,json:async()=>({ok:true,...response})}));life.activate(response);
  expect(life.hasCredentialInRenderPayload()).toBe(true);
  const inspected=createLifecycle('launch-secret',async()=>({ok:true,status:200,json:async()=>({ok:true,...base,document:{context:unsafe},releaseReview:{technicalChecks:{},contractValidation:null,pendingSave:null,pendingImport:null}})}));inspected.activate(base);await inspected.inspectSession();
  expect(inspected.hasCredentialInRenderPayload()).toBe(true);
});

it('refuses credential and lone-surrogate repair previews without sending or echoing values', () => {
  const fetcher = jest.fn();
  const life = createLifecycle('launch-secret',fetcher);
  life.activate({session:{sessionId:'session-secret',revision:1},snapshot:{digest:'a'.repeat(64),generation:0},releaseGuard:'b'.repeat(64),mutationEpoch:0,document:{context:{title:'original'}}});
  expect(life.previewRepair('context.title','launch-secret')).toEqual({ok:false,error:'repair_credential_literal'});
  expect(life.previewRepair('context.title','\ud800')).toEqual({ok:false,error:'repair_lone_surrogate'});
  expect(fetcher).not.toHaveBeenCalled();
});

it('aborts a repair when pending text changes during the digest', async () => {
  const fetcher = jest.fn(); const life = createLifecycle('launch',fetcher);
  life.activate({session:{sessionId:'session',revision:1},snapshot:{digest:'a'.repeat(64),generation:0},releaseGuard:'b'.repeat(64),mutationEpoch:0,document:{context:{title:'original'}}});
  life.setPending('repair.value','short'); const preview=life.previewRepair('context.title','short');
  const action=life.confirmRepair(preview); life.setPending('repair.value','newer');
  expect(await action).toEqual({ok:false,error:'session_changed'}); expect(fetcher).not.toHaveBeenCalled(); expect(life.state().pending['repair.value']).toBe('newer');
});

it('aborts a confirmed repair when its preview is closed during a deferred digest', async () => {
  let finish:(value:ArrayBuffer)=>void=()=>{};
  const digest=jest.spyOn(crypto.subtle,'digest').mockImplementation(()=>new Promise<ArrayBuffer>(resolve=>{finish=resolve;}));
  try {
    const fetcher=jest.fn();const life=createLifecycle('launch',fetcher);
    life.activate({session:{sessionId:'session',revision:1},snapshot:{digest:'a'.repeat(64),generation:0},releaseGuard:'b'.repeat(64),mutationEpoch:0,document:{context:{title:'original'}}});
    life.setPending('repair.value','short');const preview=life.previewRepair('context.title','short');const action=life.confirmRepair(preview);
    life.invalidateRepairPreview();finish(new ArrayBuffer(32));
    expect(await action).toEqual({ok:false,error:'session_changed'});expect(fetcher).not.toHaveBeenCalled();
  } finally {digest.mockRestore();}
});

it('does not dispatch repair when a concurrent edit becomes uncertain during the digest', async () => {
  let finish:(value:ArrayBuffer)=>void=()=>{};
  const digest=jest.spyOn(crypto.subtle,'digest').mockImplementation(()=>new Promise<ArrayBuffer>(resolve=>{finish=resolve;}));
  try {
    const fetcher=jest.fn(async()=>{throw new Error('response lost');});
    const life=createLifecycle('launch',fetcher);
    life.activate({session:{sessionId:'session',revision:1},snapshot:{digest:'a'.repeat(64),generation:0},releaseGuard:'b'.repeat(64),mutationEpoch:0,document:{context:{title:'original'}}});
    life.setPending('title','edit');life.setPending('repair.value','short');
    const action=life.confirmRepair(life.previewRepair('context.title','short'));
    await life.editContext();expect(life.state().mutationUncertain).toBe(true);
    finish(new ArrayBuffer(32));
    expect(await action).toEqual({ok:false,error:'session_changed'});
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(life.state().pending['repair.value']).toBe('short');
  } finally {digest.mockRestore();}
});

it('sends the confirmed one-field repair with the reviewed guards and canonical digest', async () => {
  const fetcher=jest.fn(async (_url:string,options:RequestInit)=>({ok:true,status:200,json:async()=>({ok:true,session:{sessionId:'session',revision:2},snapshot:{digest:'c'.repeat(64),generation:1},releaseGuard:'d'.repeat(64),mutationEpoch:0,document:{context:{title:'short'}}})}));
  const life=createLifecycle('launch',fetcher);const snapshot={digest:'a'.repeat(64),generation:0};
  life.activate({session:{sessionId:'session',revision:1},snapshot,releaseGuard:'b'.repeat(64),mutationEpoch:0,document:{context:{title:'original'}}});life.setPending('repair.value','short');
  expect(await life.confirmRepair(life.previewRepair('context.title','short'))).toEqual({ok:true});
  const options=fetcher.mock.calls[0][1];expect(options.headers).toMatchObject({'X-Workbench-Epoch':'0','X-Workbench-Session':'session'});
  expect(JSON.parse(String(options.body))).toEqual({expectedRevision:1,expectedSnapshot:snapshot,expectedRelease:'b'.repeat(64),edit:{op:'set_context',patch:{title:'short'}},confirmRepair:true,expectedOldValueDigest:require('../../../../src/blueprint/engagement/canonical').digestCanonical({path:'context.title',value:'original'})});
});

describe('workbench lifecycle', () => {
  it('keeps pending input on failure and sends credentials only in headers', async () => {
    const calls: {url:string; options:RequestInit}[] = [];
    const fetcher = jest.fn(async (url:string,options:RequestInit) => { calls.push({url,options}); return {ok:false,status:409,json:async () => ({error:'stale_revision'})}; });
    const life = createLifecycle('launch-secret',fetcher);
    life.activate({session:{sessionId:'session-secret',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Original'}}});
    life.setPending('title','Half typed');
    expect(await life.editContext()).toEqual({ok:false,status:409});
    expect(life.state().pending.title).toBe('Half typed');
    expect(calls[0].url).toBe('/api/workbench/session/edit');
    expect(calls[0].options.headers).toMatchObject({'X-Workbench-Token':'launch-secret','X-Workbench-Session':'session-secret'});
    expect(calls[0].url.includes('secret')).toBe(false);
  });
  it('rejects switching with pending or dirty work and ignores stale responses', async () => {
    let resolve!: (value:unknown) => void;
    const fetcher = jest.fn(() => new Promise(r => {resolve = r;}));
    const life = createLifecycle('launch',fetcher);
    const a = {session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}};
    const b = {session:{sessionId:'b',revision:2,dirty:false},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'B'}}};
    life.activate(a); life.setPending('title','draft');
    expect(life.activate(b)).toBe(false);
    const action = life.editContext();
    expect(life.activate(b,{discard:true})).toBe(false);
    resolve({ok:true,status:200,json:async () => ({...a,session:{...a.session,revision:2},ok:true})});
    expect(await action).toEqual({ok:true});
    expect(life.state().session.sessionId).toBe('a');
    expect(life.state().document.context.title).toBe('A');
  });
  it('retains newer typing when an earlier edit succeeds', async () => {
    let resolve!: (value:unknown) => void;
    const life = createLifecycle('launch',() => new Promise(r => {resolve = r;}));
    life.activate({session:{sessionId:'a',revision:1,dirty:false},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}});
    life.setPending('title','first'); const action = life.editContext(); life.setPending('title','second');
    resolve({ok:true,status:200,json:async () => ({ok:true,session:{sessionId:'a',revision:2,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'first'}}})});
    expect((await action).ok).toBe(true); expect(life.state().pending.title).toBe('second');
  });
});
it('blocks creating another session while work is unsaved and creates through the session endpoint otherwise', async () => {
  const fetcher = jest.fn(async (url:string) => url.endsWith('/release') ? ({ok:true,status:200,json:async () => ({ok:true,released:true})}) : ({ok:true,status:200,json:async () => ({ok:true,cleanupToken:'c'.repeat(64),session:{sessionId:'new',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'New'}}})}));
  const life = createLifecycle('launch',fetcher);
  life.activate({session:{sessionId:'old',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Old'}}});
  const input = {title:'New',customerRef:'Synthetic',profile:'business_only',responsibleStaffRole:'Staff'};
  expect(await life.create(input)).toEqual({ok:false,needsDiscard:true}); expect(fetcher).not.toHaveBeenCalled();
  expect(await life.create(input,{discard:true})).toEqual({ok:true});
  expect(fetcher.mock.calls[0][0]).toBe('/api/workbench/sessions'); expect(life.state().session.sessionId).toBe('new');
});
it('does not discard typing entered while a session creation is in flight', async () => {
  let resolve!: (value:unknown) => void;
  const life = createLifecycle('launch',(url:string) => url.endsWith('/release') ? Promise.resolve({ok:true,json:async () => ({ok:true,released:true})}) : new Promise(r => {resolve = r;}));
  life.activate({session:{sessionId:'old',revision:1,dirty:false},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Old'}}});
  const started = life.create({title:'New',customerRef:'C',profile:'business_only',responsibleStaffRole:'Staff'});
  life.setPending('title','keep this');
  resolve({ok:true,status:200,json:async () => ({ok:true,cleanupToken:'c'.repeat(64),session:{sessionId:'new',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'New'}}})});
  expect(await started).toEqual({ok:false,stale:true}); expect(life.state().pending.title).toBe('keep this'); expect(life.state().session.sessionId).toBe('old');
});
it('releases a stale created session without releasing the current session', async () => {
  let resolve!: (value:unknown) => void; const releases:string[] = [];
  const fetcher = jest.fn((url:string, options:RequestInit) => {
    if (url.endsWith('/release')) { releases.push((options.headers as Record<string,string>)['X-Workbench-Session']); return Promise.resolve({ok:true,status:200,json:async () => ({ok:true,released:true})}); }
    return new Promise(r => {resolve = r;});
  });
  const life = createLifecycle('launch',fetcher); life.activate({session:{sessionId:'old',revision:1,dirty:false},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Old'}}});
  const action = life.create({title:'New'}); life.setPending('title','keep');
  resolve({ok:true,status:200,json:async () => ({ok:true,cleanupToken:'c'.repeat(64),session:{sessionId:'new',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'New'}}})});
  expect(await action).toEqual({ok:false,stale:true}); expect(releases).toEqual(['new']); expect(life.state().pending.title).toBe('keep');
});
it('preserves the old draft and reports uncertain release if switching release fails', async () => {
  const releases:string[] = [];
  const fetcher = jest.fn(async (url:string, options:RequestInit) => {
    if (url.endsWith('/release')) { const id = (options.headers as Record<string,string>)['X-Workbench-Session']; releases.push(id); if (id === 'old') throw new Error('connection lost'); return {ok:true,status:200,json:async () => ({ok:true,released:true})}; }
    return {ok:true,status:200,json:async () => ({ok:true,cleanupToken:'c'.repeat(64),session:{sessionId:'new',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'New'}}})};
  });
  const life = createLifecycle('launch',fetcher); life.activate({session:{sessionId:'old',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Old'}}}); life.setPending('title','draft');
  expect(await life.create({title:'New'},{discard:true})).toEqual({ok:false,releaseUncertain:true});
  expect(life.state()).toMatchObject({session:{sessionId:'old'},pending:{title:'draft'},releaseUncertain:true}); expect(releases).toEqual(['old','new']);
});
it('retains failed stale-session cleanup for explicit retry', async () => {
  let resolve!: (value:unknown) => void; let releaseOk = false;
  const fetcher = jest.fn((url:string) => url.endsWith('/release') ? Promise.resolve({ok:releaseOk,json:async () => ({ok:releaseOk,released:releaseOk})}) : new Promise(r => {resolve = r;}));
  const life = createLifecycle('launch',fetcher); life.activate({session:{sessionId:'old',revision:1,dirty:false},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Old'}}});
  const action = life.create({title:'New'}); life.setPending('title','keep');
  resolve({ok:true,status:200,json:async () => ({ok:true,cleanupToken:'c'.repeat(64),session:{sessionId:'new',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'New'}}})});
  expect(await action).toEqual({ok:false,stale:true}); expect(life.state().cleanupPending).toBe(1);
  releaseOk = true; expect(await life.retryCleanup()).toBe(true); expect(life.state().cleanupPending).toBe(0); expect(life.state().pending.title).toBe('keep');
});
it('requires explicit confirmation for the exact downloaded save and never clears newer pending edits', async () => {
  const calls:{url:string; body:unknown}[] = [];
  const fetcher = jest.fn(async (url:string, options:RequestInit) => {
    const body = JSON.parse(String(options.body)); calls.push({url,body});
    if (body.confirm) return {ok:true,status:200,json:async () => ({ok:true,session:{sessionId:'a',revision:1,dirty:false},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}})};
    return {ok:true,status:200,json:async () => ({ok:true,session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}},file:{name:'engagement.json',bytes:'exact saved bytes',revision:1,digest:'a'.repeat(64),saveId:'c'.repeat(64)}})};
  });
  const life = createLifecycle('launch',fetcher); life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}});
  expect(await life.prepareSave()).toMatchObject({ok:true,file:{bytes:'exact saved bytes'}}); expect(life.state().session.dirty).toBe(true);
  life.setPending('title','new typing'); expect(await life.confirmStored()).toEqual({ok:false}); expect(calls).toHaveLength(1);
  expect(life.state().session.dirty).toBe(true); expect(life.state().pending.title).toBe('new typing');
});
it('confirms the server-provided revision and digest only after the user asserts storage', async () => {
  const calls:unknown[] = []; const digest = 'a'.repeat(64);
  const fetcher = jest.fn(async (_url:string, options:RequestInit) => { const data = JSON.parse(String(options.body)); calls.push(data); return {ok:true,status:200,json:async () => data.confirm ? {ok:true,session:{sessionId:'a',revision:1,dirty:false},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}} : {ok:true,session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}},file:{name:'file',bytes:'data',revision:1,digest,saveId:'c'.repeat(64)}}}; });
  const life = createLifecycle('launch',fetcher); life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}});
  expect((await life.prepareSave()).ok).toBe(true); expect(life.state().session.dirty).toBe(true);
  expect(await life.confirmStored()).toEqual({ok:true}); expect(calls[1]).toEqual({expectedSnapshot:{digest:'a'.repeat(64),generation:0},confirm:{revision:1,digest,saveId:'c'.repeat(64)}}); expect(life.state().session.dirty).toBe(false);
});
it('requires explicit discard before switching away from an unconfirmed download', async () => {
  const digest = 'a'.repeat(64); const fetcher = jest.fn(async () => ({ok:true,status:200,json:async () => ({ok:true,session:{sessionId:'a',revision:1,dirty:false},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}},file:{name:'file',bytes:'data',revision:1,digest,saveId:'c'.repeat(64)}})}));
  const life = createLifecycle('launch',fetcher); life.activate({session:{sessionId:'a',revision:1,dirty:false},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}});
  expect((await life.prepareSave()).ok).toBe(true); expect(await life.create({title:'New'})).toEqual({ok:false,needsDiscard:true}); expect(fetcher).toHaveBeenCalledTimes(1);
});
it('analyzes original bytes with canonical base64 and keeps input after a rejected import', async () => {
  const requests:{url:string; options:RequestInit}[] = []; const fetcher = jest.fn(async (url:string,options:RequestInit) => {requests.push({url,options}); return {ok:false,status:422,json:async () => ({ok:false,error:'import_rejected'})};});
  const life = createLifecycle('launch',fetcher); life.activate({session:{sessionId:'secret',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}}); life.setPending('title','draft');
  const bytes = new Uint8Array([0xef,0xbb,0xbf,0xff,0,0x22]);
  expect(await life.analyzeImport(bytes)).toEqual({ok:false,status:422});
  expect(JSON.parse(String(requests[0].options.body))).toEqual({fileBase64:Buffer.from(bytes).toString('base64'),expectedSnapshot:{digest:'a'.repeat(64),generation:0}});
  expect(requests[0].options.headers).toMatchObject({'X-Workbench-Session':'secret','X-Workbench-Token':'launch'}); expect(requests[0].url.includes('secret')).toBe(false);
  expect(life.state().pending.title).toBe('draft'); expect(life.state().document.context.title).toBe('A');
});
it('requires explicit discard before replacing and preserves pending input on cancel', async () => {
  const calls:{url:string;body:unknown}[] = []; const fetcher = jest.fn(async (url:string, options:RequestInit) => {calls.push({url,body:JSON.parse(String(options.body))}); return {ok:true,status:200,json:async () => ({ok:true,session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}},analysisId:'b'.repeat(64),comparison:{verdict:'conflict',differences:['context']},summary:{revision:1}})};});
  const life = createLifecycle('launch',fetcher); life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}}); life.setPending('title','draft');
  expect((await life.analyzeImport(new Uint8Array([123,125]))).ok).toBe(true);
  expect(await life.applyImport('replace')).toEqual({ok:false,needsDiscard:true}); expect(calls).toHaveLength(1);
  expect(await life.applyImport('cancel')).toEqual({ok:true}); expect(calls[1].body).toEqual({mode:'cancel',analysisId:'b'.repeat(64),expectedSnapshot:{digest:'a'.repeat(64),generation:0}}); expect(life.state().pending.title).toBe('draft');
});
it('does not allow replacement while a save is unconfirmed', async () => {
  const fetcher = jest.fn(async (url:string) => ({ok:true,status:200,json:async () => ({ok:true,session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}},...(url.endsWith('/save') ? {file:{name:'file',bytes:'data',revision:1,digest:'a'.repeat(64),saveId:'c'.repeat(64)}} : {analysisId:'b'.repeat(64),comparison:{verdict:'identical'}})})}));
  const life = createLifecycle('launch',fetcher); life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}});
  expect((await life.prepareSave()).ok).toBe(true); expect((await life.analyzeImport(new Uint8Array([123,125]))).ok).toBe(true);
  expect(await life.applyImport('replace',{discard:true})).toEqual({ok:false,savePending:true}); expect(fetcher).toHaveBeenCalledTimes(2);
});
it('opens an analyzed import as a separate session while retaining the original draft across switches', async () => {
  const old = {session:{sessionId:'old',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Old'}}};
  const fetcher = jest.fn(async (_url:string, options:RequestInit) => {const request = JSON.parse(String(options.body)); return {ok:true,status:200,json:async () => request.mode === 'new_session' ? {ok:true,cleanupToken:'c'.repeat(64),session:{sessionId:'new',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Imported'}}} : {ok:true,...old,analysisId:'b'.repeat(64),comparison:{verdict:'different_engagement'}}};});
  const life = createLifecycle('launch',fetcher); life.activate(old); life.setPending('title','unsaved typing');
  expect((await life.analyzeImport(new Uint8Array([123,125]))).ok).toBe(true); expect(await life.applyImport('new_session')).toEqual({ok:true});
  expect(life.state().session.sessionId).toBe('old'); expect(life.state().pending.title).toBe('unsaved typing'); expect(life.state().parkedAvailable).toBe(true);
  expect(life.switchSession()).toBe(true); expect(life.state().session.sessionId).toBe('new'); expect(life.state().document.context.title).toBe('Imported');
  expect(life.switchSession()).toBe(true); expect(life.state().session.sessionId).toBe('old'); expect(life.state().pending.title).toBe('unsaved typing');
});
it('blocks replacement after an ambiguous transport failure and keeps the draft visible', async () => {
  const fetcher = jest.fn(async (url:string) => {if (url.endsWith('/apply')) throw new Error('connection lost'); return {ok:true,status:200,json:async () => ({ok:true,session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}},analysisId:'b'.repeat(64),comparison:null})};});
  const life = createLifecycle('launch',fetcher); life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}}); life.setPending('title','draft');
  expect((await life.analyzeImport(new Uint8Array([123,125]))).ok).toBe(true); expect(await life.applyImport('replace',{discard:true})).toEqual({ok:false});
  expect(life.state()).toMatchObject({mutationUncertain:true,pending:{title:'draft'},document:{context:{title:'A'}}}); expect(await life.editContext()).toEqual({ok:false});
});
it('blocks applying an earlier analysis after an ambiguous later analysis request', async () => {
  let attempts = 0; const fetcher = jest.fn(async () => { if (++attempts === 2) throw new Error('lost response'); return {ok:true,status:200,json:async () => ({ok:true,session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}},analysisId:'b'.repeat(64),releaseGuard:'c'.repeat(64),releaseReview:{pendingImport:{analysisId:'b'.repeat(64)}},comparison:{verdict:'conflict'}})}; });
  const life = createLifecycle('launch',fetcher); life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}});
  expect((await life.analyzeImport(new Uint8Array([123,125]))).ok).toBe(true); expect((await life.analyzeImport(new Uint8Array([91,93]),{discard:true})).ok).toBe(false);
  expect(life.state().mutationUncertain).toBe(true); expect(await life.applyImport('replace',{discard:true})).toEqual({ok:false}); expect(fetcher).toHaveBeenCalledTimes(2);
});
it('requires discard before closing a session with an analyzed import', async () => {
  const fetcher = jest.fn(async () => ({ok:true,status:200,json:async () => ({ok:true,session:{sessionId:'a',revision:1,dirty:false},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}},analysisId:'b'.repeat(64),comparison:null})}));
  const life = createLifecycle('launch',fetcher); life.activate({session:{sessionId:'a',revision:1,dirty:false},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}});
  expect((await life.analyzeImport(new Uint8Array([123,125]))).ok).toBe(true); expect(await life.create({title:'New'})).toEqual({ok:false,needsDiscard:true}); expect(fetcher).toHaveBeenCalledTimes(1);
});
it('uses the selected session credential after switching and preserves the other session pending text', async () => {
  const edits:string[] = [];
  const fetcher = jest.fn(async (url:string, options:RequestInit) => {
    const request = JSON.parse(String(options.body)); const sessionId = (options.headers as Record<string,string>)['X-Workbench-Session'];
    if (url.endsWith('/edit')) {edits.push(sessionId); return {ok:true,status:200,json:async () => ({ok:true,session:{sessionId,revision:2,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Edited'}}})};}
    if (request.mode === 'new_session') return {ok:true,status:200,json:async () => ({ok:true,cleanupToken:'c'.repeat(64),session:{sessionId:'new',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'New'}}})};
    return {ok:true,status:200,json:async () => ({ok:true,session:{sessionId:'old',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Old'}},analysisId:'b'.repeat(64),comparison:null})};
  });
  const life = createLifecycle('launch',fetcher); life.activate({session:{sessionId:'old',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Old'}}});
  life.setPending('title','keep old'); await life.analyzeImport(new Uint8Array([123,125])); await life.applyImport('new_session'); life.switchSession(); life.setPending('title','new');
  expect(await life.editContext()).toEqual({ok:true}); expect(edits).toEqual(['new']); life.switchSession(); expect(life.state().pending.title).toBe('keep old');
});
it('requires explicit choice before replacing an earlier analysis', async () => {
  const fetcher = jest.fn(async () => ({ok:true,status:200,json:async () => ({ok:true,session:{sessionId:'a',revision:1,dirty:false},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}},analysisId:'b'.repeat(64),comparison:null})}));
  const life = createLifecycle('launch',fetcher); life.activate({session:{sessionId:'a',revision:1,dirty:false},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}});
  expect((await life.analyzeImport(new Uint8Array([123,125]))).ok).toBe(true);
  expect(await life.analyzeImport(new Uint8Array([91,93]))).toEqual({ok:false,needsDiscard:true}); expect(fetcher).toHaveBeenCalledTimes(1);
});
it('applies semantic section edits without overwriting hidden imported technical fields', async () => {
  const {applyEdit} = require('../../../../src/blueprint/engagement/authoring'); const {syntheticEngagement} = require('../engagement/fixtures');
  let doc = syntheticEngagement(); doc.technical.v1.transformations.push({attribute:'hidden-imported'}); const hidden = structuredClone(doc.technical.v1);
  let serial = 100; const deps = {newId:(prefix:string) => `${prefix}_${(++serial).toString(16).padStart(8,'0')}`,now:() => '2026-01-01T00:00:00.000Z'};
  const commands:unknown[] = [];
  const fetcher = jest.fn(async (_url:string,options:RequestInit) => {const body = JSON.parse(String(options.body)); commands.push(body.edit); const result = applyEdit(doc,body.expectedRevision,body.edit,deps); if (!result.ok) return {ok:false,status:422,json:async () => ({ok:false})}; doc = result.document; return {ok:true,status:200,json:async () => ({ok:true,session:{sessionId:'a',revision:doc.revision.number,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:doc})};});
  const life = createLifecycle('launch',fetcher); life.activate({session:{sessionId:'a',revision:doc.revision.number,dirty:false},snapshot:{digest:'a'.repeat(64),generation:0},document:doc});
  life.setPending('discovery.notes','Discovery notes'); life.setPending('technical.operatingNotes',''); life.setPending('scope.requirement','Synthetic need'); life.setPending('delivery.supportRole','Support');
  for (const section of ['discovery','technical','scope','delivery']) expect(await life.applySection(section)).toEqual({ok:true});
  expect(doc.discovery.interviewNotes).toBe('Discovery notes'); expect(doc.technical.operatingNotes).toBe(''); expect(doc.technical.v1).toEqual(hidden); expect(doc.scope.requirements.at(-1).statement).toBe('Synthetic need'); expect(doc.delivery.supportRole).toBe('Support');
  expect(commands[1]).toEqual({op:'set_technical_fields',patch:{operatingNotes:''}});
});
it('keeps failed section input and unrelated pending context', async () => {
  const fetcher = jest.fn(async () => ({ok:false,status:409,json:async () => ({ok:false})})); const life = createLifecycle('launch',fetcher);
  life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}}); life.setPending('title','context draft'); life.setPending('discovery.notes','notes draft');
  expect(await life.applySection('discovery')).toEqual({ok:false,status:409}); expect(life.state().pending).toMatchObject({title:'context draft','discovery.notes':'notes draft'});
});
it('submits only the selected section and preserves other pending fields', async () => {
  let request:Record<string,unknown> = {}; const fetcher = jest.fn(async (_url:string,options:RequestInit) => {request = JSON.parse(String(options.body)); return {ok:true,status:200,json:async () => ({ok:true,session:{sessionId:'a',revision:2,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Edited'}}})};});
  const life = createLifecycle('launch',fetcher); life.activate({session:{sessionId:'a',revision:1,dirty:false},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}});
  life.setPending('title','Edited'); life.setPending('discovery.notes','Unapplied notes');
  expect(await life.editContext()).toEqual({ok:true}); expect(request.edit).toEqual({op:'set_context',patch:{title:'Edited'}}); expect(life.state().pending['discovery.notes']).toBe('Unapplied notes');
});
it('retains the save candidate after an edit and explicitly cancels it', async () => {
  const calls:unknown[] = []; const fetcher = jest.fn(async (url:string, options:RequestInit) => { const request = JSON.parse(String(options.body)); calls.push(request); const revision = url.endsWith('/edit') ? 2 : calls.length > 2 ? 2 : 1; return {ok:true,status:200,json:async () => ({ok:true,session:{sessionId:'a',revision,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}},...(url.endsWith('/save') && !request.cancel ? {file:{name:'file',bytes:'data',revision:1,digest:'a'.repeat(64),saveId:'c'.repeat(64)}} : {}),...(request.cancel ? {saveCancelled:true} : {})})}; });
  const life = createLifecycle('launch',fetcher); life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}});
  expect((await life.prepareSave()).ok).toBe(true); life.setPending('title','edited'); expect((await life.editContext()).ok).toBe(true);
  expect(life.state().pendingSave).toBe(true); expect(await life.confirmStored()).toEqual({ok:false,savePending:true}); expect(await life.cancelSave()).toEqual({ok:true}); expect(calls.at(-1)).toEqual({cancel:true,saveId:'c'.repeat(64),expectedSnapshot:{digest:'a'.repeat(64),generation:0}}); expect(life.state().pendingSave).toBe(false);
});
it('blocks cancellation of ambiguous save preparation without a receipt', async () => {
  let count = 0; const fetcher = jest.fn(async () => {if (++count === 1) throw new Error('lost'); return {ok:true,status:200,json:async () => ({ok:true,session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}},saveCancelled:true})};});
  const life = createLifecycle('launch',fetcher); life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}});
  expect(await life.prepareSave()).toEqual({ok:false}); expect(life.state().saveUncertain).toBe(true); expect(await life.prepareSave()).toEqual({ok:false});
  expect(await life.cancelSave()).toEqual({ok:false}); expect(life.state().saveUncertain).toBe(true); expect(fetcher).toHaveBeenCalledTimes(1);
});
it('creates baselines only with no pending text and sends the current revision', async () => {
  const calls:unknown[] = []; const fetcher = jest.fn(async (_url:string,options:RequestInit) => {calls.push(JSON.parse(String(options.body))); return {ok:true,status:200,json:async () => ({ok:true,session:{sessionId:'a',revision:2,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}})};});
  const life = createLifecycle('launch',fetcher); life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}}); life.setPending('title','draft');
  expect(await life.createBaseline()).toEqual({ok:false}); expect(calls).toHaveLength(0); await life.editContext(); expect(await life.createBaseline()).toEqual({ok:true}); expect(calls[1]).toEqual({expectedRevision:2,expectedSnapshot:{digest:'a'.repeat(64),generation:0}});
});
it('requests packages with the selected credential and leaves the draft unchanged on rejection', async () => {
  const calls:{url:string; options:RequestInit}[] = []; const fetcher = jest.fn(async (url:string, options:RequestInit) => {calls.push({url,options}); return {ok:false,status:422,json:async () => ({ok:false})};});
  const life = createLifecycle('launch',fetcher); life.activate({session:{sessionId:'secret',revision:3,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}}); life.setPending('title','draft');
  expect(await life.generatePackage('baseline','external_review')).toEqual({ok:false,status:422}); expect(JSON.parse(String(calls[0].options.body))).toEqual({expectedRevision:3,expectedSnapshot:{digest:'a'.repeat(64),generation:0},baselineId:'baseline',audience:'external_review'});
  expect(calls[0].options.headers).toMatchObject({'X-Workbench-Token':'launch','X-Workbench-Session':'secret'}); expect(life.state().pending.title).toBe('draft');
});
it('records acceptance with current revision and preserves pending fields on rejection', async () => {
  const requests:unknown[] = []; const fetcher = jest.fn(async (_url:string,options:RequestInit) => {requests.push(JSON.parse(String(options.body))); return {ok:false,status:409,json:async () => ({ok:false})};});
  const life = createLifecycle('launch',fetcher); life.activate({session:{sessionId:'a',revision:7,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}});
  for (const [key,value] of Object.entries({'acceptance.baselineId':'bl_00000001','acceptance.actorRole':'sponsor','acceptance.actorRef':'synthetic','acceptance.sourceRef':'meeting','acceptance.disposition':'accepted','acceptance.audience':'external_review'})) life.setPending(key,value);
  expect(await life.recordAcceptance()).toEqual({ok:false,status:409}); expect(requests[0]).toEqual({expectedRevision:7,expectedSnapshot:{digest:'a'.repeat(64),generation:0},baselineId:'bl_00000001',audience:'external_review',actorRole:'sponsor',actorRef:'synthetic',sourceRef:'meeting',disposition:'accepted',conditions:[]}); expect(life.state().pending['acceptance.actorRef']).toBe('synthetic');
});
it('refuses credential-bearing package output before returning artifacts', async () => {
  const artifacts = {'discovery.md':'launch-secret','scope-proposal.md':'','technical-handoff.md':'','index.html':'','package-manifest.json':''};
  const life = createLifecycle('launch-secret',async () => ({ok:true,status:200,json:async () => ({ok:true,artifacts})})); life.activate({session:{sessionId:'session-secret',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}});
  expect(await life.generatePackage('bl_00000001','internal_full')).toEqual({ok:false});
});
it('returns exact package artifact content including markup and rejects missing or mismatched manifests', async () => {
  const text = '<script>malicious()</script>\n';
  const manifest = { audience: 'external_review', baselineRef: 'x-000000000001' };
  const artifacts = {'discovery.md':'shared','scope-proposal.md':'scope','technical-handoff.md':'technical','index.html':text,'package-manifest.json':JSON.stringify(manifest)};
  const life = createLifecycle('launch-secret',async () => ({ok:true,status:200,json:async () => ({ok:true,artifacts,manifest})})); life.activate({session:{sessionId:'session-secret',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}});
  const result = await life.generatePackage('bl_00000001','external_review'); expect(result.ok).toBe(true); expect(result.artifacts['index.html']).toBe(text);

  const missingManifestLife = createLifecycle('launch-secret', async () => ({ok:true,status:200,json:async () => ({ok:true,artifacts})}));
  missingManifestLife.activate({session:{sessionId:'session-secret',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}});
  expect(await missingManifestLife.generatePackage('bl_00000001','external_review')).toEqual({ok:false});

  const mismatchLife = createLifecycle('launch-secret', async () => ({ok:true,status:200,json:async () => ({ok:true,artifacts,manifest:{audience:'internal_full',baselineRef:'bl_00000001'}})}));
  mismatchLife.activate({session:{sessionId:'session-secret',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}});
  expect(await mismatchLife.generatePackage('bl_00000001','external_review')).toEqual({ok:false});

  const conflictPkgIdLife = createLifecycle('launch-secret', async () => ({ok:true,status:200,json:async () => ({ok:true,artifacts,manifest:{...manifest,packageId:'pkg_ffffffff'}})}));
  conflictPkgIdLife.activate({session:{sessionId:'session-secret',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}});
  expect(await conflictPkgIdLife.generatePackage('bl_00000001','external_review')).toEqual({ok:false});

  const missingRefManifest = { audience: 'external_review' };
  const missingRefArtifacts = { ...artifacts, 'package-manifest.json': JSON.stringify(missingRefManifest) };
  const missingRefLife = createLifecycle('launch-secret', async () => ({ok:true,status:200,json:async () => ({ok:true,artifacts:missingRefArtifacts,manifest:missingRefManifest})}));
  missingRefLife.activate({session:{sessionId:'session-secret',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}});
  expect(await missingRefLife.generatePackage('bl_00000001','external_review')).toEqual({ok:false});
});
it('keeps cancellation blocked after a save response is lost without a receipt', async () => {
  const fetcher=jest.fn(async()=>{throw new Error('lost');});const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}});await life.prepareSave();expect(await life.cancelSave()).toEqual({ok:false});expect(life.state().saveUncertain).toBe(true);expect(fetcher).toHaveBeenCalledTimes(1);
});
it('uses the actual API to freeze a baseline and record a synthetic acceptance', async () => {
  const {createWorkbenchApi} = require('../../../../src/blueprint/workbench/api'); const {SessionStore} = require('../../../../src/blueprint/workbench/sessions'); const {syntheticEngagement} = require('../engagement/fixtures');
  let serial = 100; const store = new SessionStore(() => 1000); const deps = {newId:(prefix:string) => `${prefix}_${(++serial).toString(16).padStart(8,'0')}`,now:() => '2026-01-01T00:00:00.000Z'};
  const api = createWorkbenchApi({store,authoring:deps,now:deps.now,runner:{run:async () => {throw new Error('unexpected');},terminateFor:async () => undefined}});
  const session = await store.create(syntheticEngagement()); if (!session) throw new Error('missing');
  const fetcher = async (url:string, options:RequestInit) => {const result = await api.handle({mutationEpoch:0,method:'POST',path:url,sessionId:(options.headers as Record<string,string>)['X-Workbench-Session'],body:JSON.parse(String(options.body))}); return {ok:result.status < 400,status:result.status,json:async () => result.body};};
  const life = createLifecycle('launch',fetcher); life.activate((await api.handle({method:'GET',path:'/api/workbench/session',sessionId:session.id})).body);
  expect(await life.createBaseline()).toEqual({ok:true}); const baselineId = life.state().document.history.baselines[0].id;
  for (const [key,value] of Object.entries({'acceptance.baselineId':baselineId,'acceptance.audience':'internal_full','acceptance.actorRole':'sponsor','acceptance.actorRef':'synthetic','acceptance.sourceRef':'meeting','acceptance.disposition':'accepted'})) life.setPending(key,value);
  expect(await life.recordAcceptance()).toEqual({ok:true}); expect(life.state().document.history.acceptances).toHaveLength(1); expect(life.state().session.revision).toBe(3);
});
it('records conditional acceptance without dropping condition text', async () => {
  let sent:unknown; const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{sent=JSON.parse(String(options.body)); return {ok:false,status:422,json:async()=>({ok:false})};});
  const life=createLifecycle('launch',fetcher); life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}});
  for (const [key,value] of Object.entries({'acceptance.baselineId':'bl_00000001','acceptance.audience':'internal_full','acceptance.actorRole':'sponsor','acceptance.actorRef':'synthetic','acceptance.sourceRef':'meeting','acceptance.disposition':'accepted_with_conditions','acceptance.conditions':'First condition\nSecond condition'})) life.setPending(key,value);
  expect(await life.recordAcceptance()).toEqual({ok:false,status:422}); expect(sent).toMatchObject({disposition:'accepted_with_conditions',conditions:[{statement:'First condition'},{statement:'Second condition'}]}); expect(life.state().pending['acceptance.conditions']).toBe('First condition\nSecond condition');
});
it('creates a deliverable and a valid requirement-to-deliverable trace without touching hidden fields', async () => {
  const {applyEdit}=require('../../../../src/blueprint/engagement/authoring'); const {syntheticEngagement}=require('../engagement/fixtures'); let doc=syntheticEngagement(); const hidden=structuredClone(doc.technical.v1); let serial=200;
  const deps={newId:(prefix:string)=>`${prefix}_${(++serial).toString(16).padStart(8,'0')}`,now:()=> '2026-01-01T00:00:00.000Z'};
  const fetcher=async (_url:string,options:RequestInit)=>{const request=JSON.parse(String(options.body));const result=applyEdit(doc,request.expectedRevision,request.edit,deps);if(!result.ok)return {ok:false,status:422,json:async()=>({ok:false})};doc=result.document;return {ok:true,status:200,json:async()=>({ok:true,session:{sessionId:'a',revision:doc.revision.number,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:doc})};};
  const life=createLifecycle('launch',fetcher); life.activate({session:{sessionId:'a',revision:doc.revision.number,dirty:false},snapshot:{digest:'a'.repeat(64),generation:0},document:doc}); life.setPending('deliverable.title','Synthetic deliverable'); life.setPending('deliverable.role','Staff'); expect(await life.applySection('deliverable')).toEqual({ok:true});
  life.setPending('trace.requirement',doc.scope.requirements[0].id); life.setPending('trace.deliverable',doc.delivery.deliverables.at(-1).id); expect(await life.applySection('trace')).toEqual({ok:true});
  expect(doc.links.at(-1)).toMatchObject({kind:'satisfied_by',from:{type:'requirement',id:doc.scope.requirements[0].id},to:{type:'deliverable',id:doc.delivery.deliverables.at(-1).id}}); expect(doc.technical.v1).toEqual(hidden);
});
it('keeps a session alive without discarding typed input and uses the server envelope', async () => {
  const calls:unknown[]=[]; const fetcher=jest.fn(async (url:string,options:RequestInit)=>{calls.push({url,headers:options.headers}); return {ok:true,status:200,json:async()=>({ok:true,session:{sessionId:'a',revision:1,dirty:true,warnInMs:3000,expiresInMs:6000},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}})};});
  const life=createLifecycle('launch',fetcher); life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}}); life.setPending('title','not yet applied');
  expect(await life.keepWorking()).toEqual({ok:true}); expect(life.state().pending.title).toBe('not yet applied'); expect(life.state().session.expiresInMs).toBe(6000); expect(calls[0]).toMatchObject({url:'/api/workbench/session/keep-working',headers:{'X-Workbench-Session':'a'}});
});
it('sends typed acceptance condition and revocation commands, preserving rejected drafts', async () => {
  const requests:unknown[]=[]; const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{requests.push(JSON.parse(String(options.body))); return {ok:false,status:409,json:async()=>({ok:false})};});
  const life=createLifecycle('launch',fetcher); life.activate({session:{sessionId:'a',revision:3,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}});
  life.setPending('condition.acceptance','acc_00000001'); life.setPending('condition.id','cond_00000001'); life.setPending('condition.statement','Disposition draft');
  expect(await life.applySection('condition')).toEqual({ok:false,status:409}); expect(requests[0]).toMatchObject({expectedRevision:3,edit:{op:'disposition_condition',acceptanceId:'acc_00000001',conditionId:'cond_00000001',statement:'Disposition draft'}}); expect(life.state().pending['condition.statement']).toBe('Disposition draft');
  const other=createLifecycle('launch',fetcher); other.activate({session:{sessionId:'a',revision:3,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'},history:{acceptances:[{id:'acc_00000001'}]}}}); other.setPending('revoke.acceptance','acc_00000001'); other.setPending('revoke.reason','Revocation draft'); expect(await other.applySection('revoke')).toEqual({ok:false,status:409}); expect(requests[1]).toMatchObject({edit:{op:'revoke_acceptance',acceptanceId:'acc_00000001',reason:'Revocation draft'}});
});
it('runs mapping and contract checks with selected session credentials and preserves pending input on failure', async () => {
  const requests:{url:string;options:RequestInit}[]=[]; const fetcher=jest.fn(async (url:string,options:RequestInit)=>{requests.push({url,options}); return {ok:false,status:409,json:async()=>({ok:false})};});
  const life=createLifecycle('launch',fetcher); life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}}); life.setPending('title','draft');
  expect(await life.testMappings(['map_00000001'])).toEqual({ok:false,needsEdits:true}); expect(requests).toHaveLength(0);
  const other=createLifecycle('launch',fetcher); other.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}});
  expect(await other.testMappings(['map_00000001'])).toEqual({ok:false,status:409}); expect(JSON.parse(String(requests[0].options.body))).toEqual({mappingIds:['map_00000001'],expectedSnapshot:{digest:'a'.repeat(64),generation:0}}); expect(requests[0].options.headers).toMatchObject({'X-Workbench-Session':'a'}); expect(life.state().pending.title).toBe('draft');
});
it('runs mapping and contract checks through the actual synthetic API', async () => {
  const {createWorkbenchApi}=require('../../../../src/blueprint/workbench/api'); const {SessionStore}=require('../../../../src/blueprint/workbench/sessions'); const {syntheticEngagement}=require('../engagement/fixtures'); const {mappingDesignDigest}=require('../../../../src/blueprint/engagement/readiness'); const {validateMappingSet}=require('../../../../src/domain/mapping/MappingContract');
  const doc=syntheticEngagement(); doc.technical.objects[1].keyFields=['externalId']; const store=new SessionStore(()=>1000); const session=await store.create(doc); if(!session) throw new Error('missing');
  const calls:string[]=[]; const runner={terminateFor:async()=>undefined,run:async (_id:string,operation:string,payload:{mappings?:{id:string;fieldMappings:unknown[];goldenCases:unknown[]}[]})=>{calls.push(operation); if(operation !== 'test_mappings') return {ok:true,issues:[],reasons:[]}; return Object.fromEntries((payload.mappings ?? []).map(mapping=>{const validated=validateMappingSet(mapping.fieldMappings);return [mapping.id,{ok:true,issues:[],goldenPassed:mapping.goldenCases.length,goldenTotal:mapping.goldenCases.length,coveredDesignDigest:mappingDesignDigest({...mapping,fieldMappings:validated.ok ? validated.mappings : mapping.fieldMappings})}];}));}};
  const api=createWorkbenchApi({store,runner,authoring:{newId:(prefix:string)=>`${prefix}_00000100`,now:()=> '2026-01-01T00:00:00.000Z'},now:()=> '2026-01-01T00:00:00.000Z'});
  const fetcher=async (url:string,options:RequestInit)=>{const response=await api.handle({mutationEpoch:0,method:'POST',path:url,sessionId:(options.headers as Record<string,string>)['X-Workbench-Session'],body:JSON.parse(String(options.body))});return {ok:response.status<400,status:response.status,json:async()=>response.body};};
  const life=createLifecycle('launch',fetcher); life.activate((await api.handle({method:'GET',path:'/api/workbench/session',sessionId:session.id})).body);
  expect(await life.testMappings([doc.technical.mappings[0].id])).toEqual({ok:true}); expect(calls).toEqual(['test_mappings','validate_contract']); expect(life.state().contractValidation.ok).toBe(true); expect(life.state().results[doc.technical.mappings[0].id].ok).toBe(true);
});
it('keeps typing added during a timed-out mapping check and blocks uncertain follow-up', async () => {
  let finish!:(value:unknown)=>void; const life=createLifecycle('launch',()=>new Promise(resolve=>{finish=resolve;})); life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}});
  const action=life.testMappings(['map_00000001']); life.setPending('title','typed while waiting'); finish({ok:false,status:408,json:async()=>({ok:false})});
  expect(await action).toEqual({ok:false,status:408}); expect(life.state()).toMatchObject({mutationUncertain:true,pending:{title:'typed while waiting'}}); expect(await life.editContext()).toEqual({ok:false});
});
it('creates a requirement-to-mapping test trace through authoring', async () => {
  const {applyEdit}=require('../../../../src/blueprint/engagement/authoring'); const {syntheticEngagement}=require('../engagement/fixtures'); let doc=syntheticEngagement(); let serial=300;
  const fetcher=async (_url:string,options:RequestInit)=>{const body=JSON.parse(String(options.body));const result=applyEdit(doc,body.expectedRevision,body.edit,{newId:(prefix:string)=>`${prefix}_${(++serial).toString(16).padStart(8,'0')}`,now:()=> '2026-01-01T00:00:00.000Z'});if(!result.ok)return {ok:false,status:422,json:async()=>({ok:false})};doc=result.document;return {ok:true,status:200,json:async()=>({ok:true,session:{sessionId:'a',revision:doc.revision.number,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:doc})};};
  const life=createLifecycle('launch',fetcher); life.activate({session:{sessionId:'a',revision:1,dirty:false},snapshot:{digest:'a'.repeat(64),generation:0},document:doc}); life.setPending('testtrace.requirement',doc.scope.requirements[0].id); life.setPending('testtrace.mapping',doc.technical.mappings[0].id);
  expect(await life.applySection('testtrace')).toEqual({ok:true}); expect(doc.links.at(-1)).toMatchObject({kind:'tested_by',from:{type:'requirement',id:doc.scope.requirements[0].id},to:{type:'mapping',id:doc.technical.mappings[0].id}});
});
it('keeps condition text and blocks retries after an uncertain timeout', async () => {
  const life=createLifecycle('launch',async()=>({ok:false,status:408,json:async()=>({ok:false})})); life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}});
  life.setPending('condition.acceptance','acc_00000001'); life.setPending('condition.id','cond_00000001'); life.setPending('condition.statement','Pending disposition');
  expect(await life.applySection('condition')).toEqual({ok:false,status:408}); expect(life.state()).toMatchObject({mutationUncertain:true,pending:{'condition.statement':'Pending disposition'}}); expect(await life.applySection('condition')).toEqual({ok:false});
});
it('uses the server warning duration with monotonic elapsed time and renews it on keep-working', async () => {
  let clock=100; const fetcher=jest.fn(async()=>({ok:true,status:200,json:async()=>({ok:true,session:{sessionId:'a',revision:1,dirty:true,warnInMs:6000,expiresInMs:12000},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}})}));
  const life=createLifecycle('launch',fetcher,()=>clock); life.activate({session:{sessionId:'a',revision:1,dirty:true,warnInMs:1000,expiresInMs:2000},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}});
  expect(life.state().warningInMs).toBe(1000); clock+=1001; expect(life.state().warningInMs).toBe(0); expect(await life.keepWorking()).toEqual({ok:true}); expect(life.state().warningInMs).toBe(6000); clock+=2000; expect(life.state().warningInMs).toBe(4000);
});
it('inspects uncertain server revision without replacing local document or clearing pending input', async () => {
  let calls=0; const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{if(++calls===1) throw new Error('lost'); expect(options.method).toBe('GET'); return {ok:true,status:200,json:async()=>({ok:true,session:{sessionId:'a',revision:2,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Server committed'}}})};});
  const life=createLifecycle('launch',fetcher); life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Local'}}}); life.setPending('title','Unsaved typing');
  expect(await life.editContext()).toEqual({ok:false}); expect(await life.inspectSession()).toEqual({ok:true,serverRevision:2}); expect(life.state()).toMatchObject({mutationUncertain:true,document:{context:{title:'Local'}},pending:{title:'Unsaved typing'}});
});
it('keeps the draft on an unavailable server-session inspection', async () => {
  const fetcher=jest.fn(async()=>({ok:false,status:404,json:async()=>({ok:false})})); const life=createLifecycle('launch',fetcher);
  life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Local'}}}); life.setPending('title','pending');
  expect(await life.inspectSession()).toEqual({ok:false,status:404}); expect(life.state()).toMatchObject({session:{sessionId:'a',revision:1},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Local'}},pending:{title:'pending'}});
});
it('blocks repeat creation after an ambiguous lost creation response', async () => {
  const fetcher=jest.fn(async()=>{throw new Error('connection lost');}); const life=createLifecycle('launch',fetcher);
  life.activate({session:{sessionId:'a',revision:1,dirty:false},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Local'}}});
  expect(await life.create({title:'New'})).toEqual({ok:false}); expect(life.state().creationUncertain).toBe(true); expect(await life.create({title:'Again'})).toEqual({ok:false}); expect(fetcher).toHaveBeenCalledTimes(1); expect(life.state().document.context.title).toBe('Local');
});
it('retains the prior analysis when an explicitly selected replacement import is rejected', async () => {
  let count=0; const fetcher=jest.fn(async()=>{if(++count===2)return {ok:false,status:422,json:async()=>({ok:false})}; return {ok:true,status:200,json:async()=>({ok:true,session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}},analysisId:'b'.repeat(64),releaseGuard:'c'.repeat(64),releaseReview:{pendingImport:{analysisId:'b'.repeat(64)}},comparison:{verdict:'conflict',differences:['context']}})};});
  const life=createLifecycle('launch',fetcher); life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}}); life.setPending('title','draft');
  expect(await life.analyzeImport(new Uint8Array([123,125]))).toEqual({ok:true}); expect(await life.analyzeImport(new Uint8Array([91,93]),{discard:true})).toEqual({ok:false,status:422}); expect(life.state().importResult.comparison.verdict).toBe('conflict'); expect(life.state().pending.title).toBe('draft');
});
it('adds semantic discovery and technical records and patches only the requirement statement', async () => {
  const {applyEdit}=require('../../../../src/blueprint/engagement/authoring'); const {syntheticEngagement}=require('../engagement/fixtures'); let doc=syntheticEngagement(); let serial=400;
  const before=structuredClone(doc.scope.requirements[0]); const hidden=structuredClone(doc.technical.v1);
  const fetcher=async (_url:string,options:RequestInit)=>{const body=JSON.parse(String(options.body));const result=applyEdit(doc,body.expectedRevision,body.edit,{newId:(prefix:string)=>`${prefix}_${(++serial).toString(16).padStart(8,'0')}`,now:()=> '2026-01-01T00:00:00.000Z'});if(!result.ok)return {ok:false,status:422,json:async()=>({ok:false})};doc=result.document;return {ok:true,status:200,json:async()=>({ok:true,session:{sessionId:'a',revision:doc.revision.number,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:doc})};};
  const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:false},snapshot:{digest:'a'.repeat(64),generation:0},document:doc});
  life.setPending('question.ref','Q-synthetic'); life.setPending('question.text','What is needed?'); expect(await life.applySection('question')).toEqual({ok:true});
  life.setPending('system.vendor','Synthetic vendor'); expect(await life.applySection('system')).toEqual({ok:true});
  life.setPending('requirement.id',before.id); life.setPending('requirement.statement','Updated requirement'); expect(await life.applySection('requirement')).toEqual({ok:true});
  expect(doc.discovery.questions.at(-1)).toMatchObject({questionId:'Q-synthetic',text:'What is needed?',applicability:'undecided'}); expect(doc.technical.systems.at(-1).vendor).toBe('Synthetic vendor'); expect(doc.scope.requirements[0]).toEqual({...before,statement:'Updated requirement'}); expect(doc.technical.v1).toEqual(hidden);
});
it('retains semantic record drafts on rejected edits', async () => {
  const fetcher=jest.fn(async()=>({ok:false,status:409,json:async()=>({ok:false})})); const life=createLifecycle('launch',fetcher); life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}});
  life.setPending('question.ref','Q'); life.setPending('question.text','Draft question'); expect(await life.applySection('question')).toEqual({ok:false,status:409}); expect(life.state().pending['question.text']).toBe('Draft question');
});
it('retains a semantic record draft and blocks retries after an uncertain timeout', async () => {
  const life=createLifecycle('launch',async()=>({ok:false,status:408,json:async()=>({ok:false})})); life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}});
  life.setPending('question.ref','Q'); life.setPending('question.text','Draft question'); expect(await life.applySection('question')).toEqual({ok:false,status:408}); expect(life.state()).toMatchObject({mutationUncertain:true,pending:{'question.text':'Draft question'}}); expect(await life.applySection('question')).toEqual({ok:false});
});
it('records a discovery response with the explicit question and provenance fields', async () => {
  const {applyEdit}=require('../../../../src/blueprint/engagement/authoring'); const {syntheticEngagement}=require('../engagement/fixtures'); let doc=syntheticEngagement(); let serial=600;
  const fetcher=async (_url:string,options:RequestInit)=>{const body=JSON.parse(String(options.body));const result=applyEdit(doc,body.expectedRevision,body.edit,{newId:(prefix:string)=>`${prefix}_${(++serial).toString(16).padStart(8,'0')}`,now:()=> '2026-01-01T00:00:00.000Z'});if(!result.ok)return {ok:false,status:422,json:async()=>({ok:false})};doc=result.document;return {ok:true,status:200,json:async()=>({ok:true,session:{sessionId:'a',revision:doc.revision.number,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:doc})};};
  const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:false},snapshot:{digest:'a'.repeat(64),generation:0},document:doc});
  for(const [key,value] of Object.entries({'response.question':doc.discovery.questions[0].id,'response.text':'Synthetic answer','response.role':'Sponsor','response.ref':'synthetic','response.recordedRole':'Staff','response.recordedAt':'2026-01-01T00:00:00.000Z','response.label':'reported','response.sourceRef':'meeting'})) life.setPending(key,value);
  expect(await life.applySection('response')).toEqual({ok:true}); expect(doc.discovery.responses.at(-1)).toMatchObject({questionId:doc.discovery.questions[0].id,text:'Synthetic answer',respondentRole:'Sponsor',respondentRef:'synthetic',recordedByRole:'Staff',recordedAt:'2026-01-01T00:00:00.000Z',evidenceLabel:'reported',sourceRef:'meeting'});
});
it('links a requirement to its source response with the supported derived-from relation', async () => {
  const {applyEdit}=require('../../../../src/blueprint/engagement/authoring'); const {syntheticEngagement}=require('../engagement/fixtures'); let doc=syntheticEngagement(); let serial=700;
  const fetcher=async (_url:string,options:RequestInit)=>{const body=JSON.parse(String(options.body));const result=applyEdit(doc,body.expectedRevision,body.edit,{newId:(prefix:string)=>`${prefix}_${(++serial).toString(16).padStart(8,'0')}`,now:()=> '2026-01-01T00:00:00.000Z'});if(!result.ok)return {ok:false,status:422,json:async()=>({ok:false})};doc=result.document;return {ok:true,status:200,json:async()=>({ok:true,session:{sessionId:'a',revision:doc.revision.number,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:doc})};};
  const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:false},snapshot:{digest:'a'.repeat(64),generation:0},document:doc}); life.setPending('derived.requirement',doc.scope.requirements[0].id); life.setPending('derived.response',doc.discovery.responses[0].id);
  expect(await life.applySection('derived')).toEqual({ok:true}); expect(doc.links.at(-1)).toMatchObject({kind:'derived_from',from:{type:'requirement',id:doc.scope.requirements[0].id},to:{type:'response',id:doc.discovery.responses[0].id}});
});
it('changes sharing explicitly without altering the remaining requirement fields', async () => {
  const {applyEdit}=require('../../../../src/blueprint/engagement/authoring'); const {syntheticEngagement}=require('../engagement/fixtures'); let doc=syntheticEngagement(); const before=structuredClone(doc.scope.requirements[0]);
  const fetcher=async (_url:string,options:RequestInit)=>{const body=JSON.parse(String(options.body));const result=applyEdit(doc,body.expectedRevision,body.edit,{newId:(prefix:string)=>`${prefix}_00000900`,now:()=> '2026-01-01T00:00:00.000Z'});if(!result.ok)return {ok:false,status:422,json:async()=>({ok:false})};doc=result.document;return {ok:true,status:200,json:async()=>({ok:true,session:{sessionId:'a',revision:doc.revision.number,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:doc})};};
  const life=createLifecycle('launch',fetcher); life.activate({session:{sessionId:'a',revision:1,dirty:false},snapshot:{digest:'a'.repeat(64),generation:0},document:doc}); life.setPending('sharing.type','requirement'); life.setPending('sharing.id',before.id); life.setPending('sharing.value','share');
  expect(await life.applySection('sharing')).toEqual({ok:true}); expect(doc.scope.requirements[0]).toEqual({...before,shareable:true,externalAlias:expect.stringMatching(/^x-[a-f0-9]{12}$/)});
});
it.each([['the same record type','same'],['a different record type','cross'],['a different record type with the same ID','sameId']])('keeps a sharing choice retargeted to %s while the earlier sharing edit is saving', async (_label, variant) => {
  const {applyEdit}=require('../../../../src/blueprint/engagement/authoring'); const {syntheticEngagement}=require('../engagement/fixtures');
  // A valid import may reuse one ID across record types, so the same-ID case proves the type is part of the target.
  let doc=variant === 'sameId' ? JSON.parse(JSON.stringify(syntheticEngagement()).split('del_00000001').join('req_00000001')) : syntheticEngagement();
  const makePrivate=(record:{shareable?:boolean,externalAlias?:string})=>{record.shareable=false;delete record.externalAlias;};
  makePrivate(doc.scope.requirements[0]); makePrivate(doc.delivery.deliverables[0]);
  if (variant === 'same') doc.scope.requirements.push({...structuredClone(doc.scope.requirements[0]),id:'req_00000777',statement:'Second requirement'});
  const crossType=variant !== 'same';
  const first=doc.scope.requirements[0]; const second=crossType ? {type:'deliverable',id:doc.delivery.deliverables[0].id} : {type:'requirement',id:'req_00000777'};
  if (variant === 'sameId') expect(second.id).toBe(first.id);
  let release:()=>void=()=>{}; let held=true;
  const fetcher=async (_url:string,options:RequestInit)=>{const body=JSON.parse(String(options.body));if(held){held=false;await new Promise<void>(resolve=>{release=resolve;});}const result=applyEdit(doc,body.expectedRevision,body.edit,{newId:(prefix:string)=>`${prefix}_00000900`,now:()=> '2026-01-01T00:00:00.000Z'});if(!result.ok)return {ok:false,status:422,json:async()=>({ok:false})};doc=result.document;return {ok:true,status:200,json:async()=>({ok:true,session:{sessionId:'a',revision:doc.revision.number,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:doc})};};
  const life=createLifecycle('launch',fetcher); life.activate({session:{sessionId:'a',revision:1,dirty:false},snapshot:{digest:'a'.repeat(64),generation:0},document:doc});
  life.setPending('sharing.type','requirement'); life.setPending('sharing.id',first.id); life.setPending('sharing.value','share');
  const saving=life.applySection('sharing'); await new Promise(resolve=>setImmediate(resolve));
  // The user accepts "Apply the pending sharing choice to a different record?" while the first edit is in flight.
  life.setPending('sharing.type',second.type); life.setPending('sharing.id',second.id);
  release(); expect(await saving).toEqual({ok:true});
  expect(doc.scope.requirements.find((item:{id:string})=>item.id===first.id).shareable).toBe(true);
  expect(life.state().pending).toMatchObject({'sharing.type':second.type,'sharing.id':second.id,'sharing.value':'share'});
  expect(await life.applySection('sharing')).toEqual({ok:true});
  const target=crossType ? doc.delivery.deliverables.find((item:{id:string})=>item.id===second.id) : doc.scope.requirements.find((item:{id:string})=>item.id===second.id);
  expect(target.shareable).toBe(true);
  expect(['sharing.type','sharing.id','sharing.value'].filter(key=>Object.hasOwn(life.state().pending,key))).toEqual([]);
});
it.each([['a refusal',{ok:false,status:422,json:async()=>({ok:false})}],['a lost response',null]])('keeps a choice moved to another record when the earlier sharing edit ends in %s', async (_label, outcome) => {
  const {syntheticEngagement}=require('../engagement/fixtures'); const doc=syntheticEngagement(); const first=doc.scope.requirements[0]; first.shareable=false; delete first.externalAlias;
  let release:()=>void=()=>{};
  const fetcher=async()=>{await new Promise<void>(resolve=>{release=resolve;});if(!outcome)throw new Error('lost');return outcome;};
  const life=createLifecycle('launch',fetcher); life.activate({session:{sessionId:'a',revision:1,dirty:false},snapshot:{digest:'a'.repeat(64),generation:0},document:doc});
  life.setPending('sharing.type','requirement'); life.setPending('sharing.id',first.id); life.setPending('sharing.value','share');
  const saving=life.applySection('sharing'); await new Promise(resolve=>setImmediate(resolve));
  life.setPending('sharing.type','deliverable'); life.setPending('sharing.id','del_00000001');
  release(); expect(await saving).toMatchObject({ok:false});
  expect(life.state().document.scope.requirements[0].shareable).toBe(false);
  expect(life.state().pending).toMatchObject({'sharing.type':'deliverable','sharing.id':'del_00000001','sharing.value':'share'});
});
it.each([['never chosen',undefined],['blank','']])('does not send a response whose disposition was %s', async (_label, disposition) => {
  const fetcher=jest.fn(); const life=createLifecycle('launch',fetcher);
  life.activate({session:{sessionId:'a',revision:1,dirty:false},snapshot:{digest:'a'.repeat(64),generation:0},document:require('../engagement/fixtures').syntheticEngagement()});
  for (const [key,value] of Object.entries({'acceptance.baselineId':'bl_00000001','acceptance.audience':'external_review','acceptance.actorRole':'sponsor','acceptance.actorRef':'Synthetic','acceptance.sourceRef':'Synthetic call',...(disposition === undefined ? {} : {'acceptance.disposition':disposition})})) life.setPending(key,value);
  expect(await life.recordAcceptance()).toMatchObject({ok:false});
  expect(fetcher).not.toHaveBeenCalled();
});
it('keeps a sharing choice changed for the same record while its earlier sharing edit is saving', async () => {
  const {applyEdit}=require('../../../../src/blueprint/engagement/authoring'); const {syntheticEngagement}=require('../engagement/fixtures'); let doc=syntheticEngagement(); const first=doc.scope.requirements[0]; first.shareable=false; delete first.externalAlias;
  let release:()=>void=()=>{}; let held=true;
  const fetcher=async (_url:string,options:RequestInit)=>{const body=JSON.parse(String(options.body));if(held){held=false;await new Promise<void>(resolve=>{release=resolve;});}const result=applyEdit(doc,body.expectedRevision,body.edit,{newId:(prefix:string)=>`${prefix}_00000900`,now:()=> '2026-01-01T00:00:00.000Z'});doc=result.document;return {ok:true,status:200,json:async()=>({ok:true,session:{sessionId:'a',revision:doc.revision.number,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:doc})};};
  const life=createLifecycle('launch',fetcher); life.activate({session:{sessionId:'a',revision:1,dirty:false},snapshot:{digest:'a'.repeat(64),generation:0},document:doc});
  life.setPending('sharing.type','requirement'); life.setPending('sharing.id',first.id); life.setPending('sharing.value','share');
  const saving=life.applySection('sharing'); await new Promise(resolve=>setImmediate(resolve));
  life.setPending('sharing.value','private');
  release(); expect(await saving).toEqual({ok:true}); expect(doc.scope.requirements[0].shareable).toBe(true);
  // The new choice stays bound to its record, so it cannot drift to whichever record is selected next.
  expect(life.state().pending).toMatchObject({'sharing.type':'requirement','sharing.id':first.id,'sharing.value':'private'});
});
it('clears a saved sharing choice moved to another record and back before the save finished', async () => {
  const {applyEdit}=require('../../../../src/blueprint/engagement/authoring'); const {syntheticEngagement}=require('../engagement/fixtures'); let doc=syntheticEngagement(); const first=doc.scope.requirements[0]; first.shareable=false; delete first.externalAlias;
  let release:()=>void=()=>{}; let held=true;
  const fetcher=async (_url:string,options:RequestInit)=>{const body=JSON.parse(String(options.body));if(held){held=false;await new Promise<void>(resolve=>{release=resolve;});}const result=applyEdit(doc,body.expectedRevision,body.edit,{newId:(prefix:string)=>`${prefix}_00000900`,now:()=> '2026-01-01T00:00:00.000Z'});doc=result.document;return {ok:true,status:200,json:async()=>({ok:true,session:{sessionId:'a',revision:doc.revision.number,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:doc})};};
  const life=createLifecycle('launch',fetcher); life.activate({session:{sessionId:'a',revision:1,dirty:false},snapshot:{digest:'a'.repeat(64),generation:0},document:doc});
  life.setPending('sharing.type','requirement'); life.setPending('sharing.id',first.id); life.setPending('sharing.value','share');
  const saving=life.applySection('sharing'); await new Promise(resolve=>setImmediate(resolve));
  life.setPending('sharing.type','deliverable'); life.setPending('sharing.id','del_00000001'); life.setPending('sharing.type','requirement'); life.setPending('sharing.id',first.id);
  release(); expect(await saving).toEqual({ok:true}); expect(doc.scope.requirements[0].shareable).toBe(true);
  expect(['sharing.type','sharing.id','sharing.value'].filter(key=>Object.hasOwn(life.state().pending,key))).toEqual([]);
});
it('clears a sharing choice that still names the saved record', async () => {
  const {applyEdit}=require('../../../../src/blueprint/engagement/authoring'); const {syntheticEngagement}=require('../engagement/fixtures'); let doc=syntheticEngagement(); const first=doc.scope.requirements[0]; first.shareable=false; delete first.externalAlias;
  const fetcher=async (_url:string,options:RequestInit)=>{const body=JSON.parse(String(options.body));const result=applyEdit(doc,body.expectedRevision,body.edit,{newId:(prefix:string)=>`${prefix}_00000900`,now:()=> '2026-01-01T00:00:00.000Z'});doc=result.document;return {ok:true,status:200,json:async()=>({ok:true,session:{sessionId:'a',revision:doc.revision.number,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:doc})};};
  const life=createLifecycle('launch',fetcher); life.activate({session:{sessionId:'a',revision:1,dirty:false},snapshot:{digest:'a'.repeat(64),generation:0},document:doc});
  life.setPending('sharing.type','requirement'); life.setPending('sharing.id',first.id); life.setPending('sharing.value','share');
  expect(await life.applySection('sharing')).toEqual({ok:true});
  expect(['sharing.type','sharing.id','sharing.value'].filter(key=>Object.hasOwn(life.state().pending,key))).toEqual([]);
});
it('keeps sharing selections on failure and rejects invalid sharing values', async () => {
  const fetcher=jest.fn(async()=>({ok:false,status:409,json:async()=>({ok:false})})); const life=createLifecycle('launch',fetcher); life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}});
  life.setPending('sharing.type','deliverable'); life.setPending('sharing.id','del_00000001'); life.setPending('sharing.value','unexpected'); expect(await life.applySection('sharing')).toEqual({ok:false}); expect(fetcher).not.toHaveBeenCalled();
  life.setPending('sharing.value','private'); expect(await life.applySection('sharing')).toEqual({ok:false,status:409}); expect(life.state().pending['sharing.value']).toBe('private');
});
it('keeps a 409 conflict blocked after inspecting the same revision with different content', async () => {
  let calls=0; const fetcher=jest.fn(async (_url:string, options:RequestInit)=>{calls++;if(options.method==='POST')return {ok:false,status:409,json:async()=>({ok:false,error:'session_changed'})};return {ok:true,status:200,json:async()=>({ok:true,session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Different same-revision content'}}})};});
  const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Local'}}}); life.setPending('title','Pending text');
  expect(await life.editContext()).toEqual({ok:false,status:409}); expect(life.state().conflict).toBe(true); expect(await life.inspectSession()).toEqual({ok:true,serverRevision:1});
  expect(await life.editContext()).toEqual({ok:false}); expect(calls).toBe(2); expect(life.state()).toMatchObject({conflict:true,document:{context:{title:'Local'}},pending:{title:'Pending text'}});
});
it('requires explicit discard of unsubmitted input without clearing conflict', async () => {
  const fetcher=jest.fn(async()=>({ok:false,status:409,json:async()=>({ok:false})})); const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Local'}}});life.setPending('title','Pending text');await life.editContext();
  expect(life.discardPending()).toBe(true); expect(life.state()).toMatchObject({conflict:true,pending:{},document:{context:{title:'Local'}}}); expect(await life.editContext()).toEqual({ok:false}); expect(await life.keepWorking()).toEqual({ok:false}); expect(await life.prepareSave()).toEqual({ok:false}); expect(fetcher).toHaveBeenCalledTimes(1);
});
it('discards a conflicted session only after release is confirmed and preserves it when release is ambiguous', async () => {
  let releases=0; const fetcher=jest.fn(async (url:string)=>{if(url.endsWith('/edit')) return {ok:false,status:409,json:async()=>({ok:false})}; releases++; if(releases===1) throw new Error('lost'); return {ok:true,status:200,json:async()=>({ok:true,released:true})};});
  const life=createLifecycle('launch',fetcher); life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Local'}}}); life.setPending('title','Pending'); await life.editContext();
  expect(await life.discardSession()).toEqual({ok:false}); expect(life.state()).toMatchObject({releaseUncertain:true,conflict:true,pending:{title:'Pending'}});
  expect(await life.discardSession()).toEqual({ok:false,unsettled:true}); expect(life.state()).toMatchObject({releaseUncertain:true,conflict:true,pending:{title:'Pending'}});
});
it('refuses an inspection response carrying another session identity', async () => {
  const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{expect(options.headers).toMatchObject({'X-Workbench-Session':'a'});return {ok:true,status:200,json:async()=>({ok:true,session:{sessionId:'b',revision:9},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Other'}}})};});
  const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Local'}}});life.setPending('title','Pending');
  expect(await life.inspectSession()).toEqual({ok:false,status:200}); expect(life.state()).toMatchObject({session:{sessionId:'a'},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Local'}},pending:{title:'Pending'}});
});
it('retains a conflict when inspection fails and allows a read-only retry', async () => {
  let checks=0;const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{if(options.method==='POST')return {ok:false,status:409,json:async()=>({ok:false})}; if(++checks===1) throw new Error('lost'); return {ok:true,status:200,json:async()=>({ok:true,session:{sessionId:'a',revision:2},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Remote'}}})};});
  const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Local'}}});life.setPending('title','Pending');await life.editContext();
  expect(await life.inspectSession()).toEqual({ok:false}); expect(await life.inspectSession()).toEqual({ok:true,serverRevision:2}); expect(life.state()).toMatchObject({conflict:true,pending:{title:'Pending'},document:{context:{title:'Local'}}});
});
it('blocks stale import analysis when the server reports a concurrent session change', async () => {
  const life=createLifecycle('launch',async()=>({ok:false,status:409,json:async()=>({ok:false,error:'session_changed'})}));life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Local'}}});life.setPending('title','Pending');
  expect(await life.analyzeImport(new Uint8Array([123,125]))).toEqual({ok:false,status:409});expect(life.state()).toMatchObject({conflict:true,pending:{title:'Pending'},document:{context:{title:'Local'}}});
});
it('keeps conflicts and pending input attached to their session when switching', async () => {
  const first={ok:true,session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'First'}},analysisId:'b'.repeat(64),comparison:null};
  const second={ok:true,session:{sessionId:'b',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Second'}}};
  const fetcher=jest.fn(async (url:string)=>url.endsWith('/edit') ? {ok:false,status:409,json:async()=>({ok:false,error:'session_changed'})} : {ok:true,status:200,json:async()=>url.endsWith('/apply') ? second : first});
  const life=createLifecycle('launch',fetcher);life.activate(first); expect(await life.analyzeImport(new Uint8Array([123,125]))).toEqual({ok:true}); expect(await life.applyImport('new_session')).toEqual({ok:true});
  life.setPending('title','First draft');expect(await life.editContext()).toEqual({ok:false,status:409}); expect(life.switchSession()).toBe(true);expect(life.state()).toMatchObject({conflict:false,session:{sessionId:'b'},pending:{}});
  expect(life.switchSession()).toBe(true);expect(life.state()).toMatchObject({conflict:true,session:{sessionId:'a'},pending:{title:'First draft'}});
});
it('does not switch sessions while a read-only inspection is in flight', async () => {
  let finish!:(value:unknown)=>void;const first={ok:true,session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'First'}},analysisId:'b'.repeat(64),comparison:null};const second={ok:true,session:{sessionId:'b',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Second'}}};
  const fetcher=jest.fn((url:string,options:RequestInit)=>options.method==='GET' ? new Promise(resolve=>{finish=resolve;}) : Promise.resolve({ok:true,status:200,json:async()=>url.endsWith('/apply') ? second : first}));
  const life=createLifecycle('launch',fetcher);life.activate(first);await life.analyzeImport(new Uint8Array([123,125]));await life.applyImport('new_session'); const check=life.inspectSession();expect(life.switchSession()).toBe(false);
  finish({ok:true,status:200,json:async()=>({ok:true,session:{sessionId:'a',revision:2}})});expect(await check).toEqual({ok:true,serverRevision:2});expect(life.state().session.sessionId).toBe('a');expect(life.switchSession()).toBe(true);expect(life.state().session.sessionId).toBe('b');
});
it('requires review and explicit context reapply using the server snapshot CAS', async () => {
  const calls:{method:string; body?:unknown}[]=[]; let edits=0;const snapshot={digest:'a'.repeat(64),generation:2};
  const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{calls.push({method:String(options.method),body:options.body ? JSON.parse(String(options.body)) : undefined}); if(options.method==='GET')return {ok:true,status:200,json:async()=>({ok:true,session:{sessionId:'a',revision:2,dirty:true},snapshot,document:{context:{title:'Remote',purpose:'Remote purpose'}}})}; if(++edits===1)return {ok:false,status:409,json:async()=>({ok:false,error:'session_changed'})}; return {ok:false,status:409,json:async()=>({ok:false,error:'session_changed'})};});
  const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Local'}}});life.setPending('title','Pending title');
  expect(await life.editContext()).toEqual({ok:false,status:409});expect(await life.inspectSession()).toEqual({ok:true,serverRevision:2}); expect(life.state().reviewAvailable).toBe(true); expect(life.state().pending.title).toBe('Pending title');
  expect(life.adoptReviewed()).toBe(true);expect(calls).toHaveLength(2);expect(life.state()).toMatchObject({repairing:true,pending:{title:'Pending title'},session:{revision:2}});
  expect(await life.editContext()).toEqual({ok:false,status:409}); expect(calls[2].body).toMatchObject({expectedRevision:2,expectedSnapshot:snapshot,edit:{op:'set_context',patch:{title:'Pending title'}}});expect(life.state()).toMatchObject({conflict:true,pending:{title:'Pending title'}});
});
it.each(['keepWorking','prepareSave'] as const)('allows %s after adopting the reviewed server version and discarding pending context', async action => {
  const snapshot={digest:'a'.repeat(64),generation:2};
  const fetcher=jest.fn(async (url:string,options:RequestInit)=>{
    if(options.method==='GET')return {ok:true,status:200,json:async()=>({ok:true,session:{sessionId:'a',revision:2,dirty:true},snapshot,document:{context:{title:'Remote'}}})};
    if(url.endsWith('/edit'))return {ok:false,status:409,json:async()=>({ok:false,error:'session_changed'})};
    return {ok:false,status:422,json:async()=>({ok:false})};
  });
  const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Local'}}});life.setPending('title','Pending');
  expect(await life.editContext()).toEqual({ok:false,status:409});expect(await life.inspectSession()).toEqual({ok:true,serverRevision:2});expect(life.adoptReviewed()).toBe(true);expect(life.state().repairing).toBe(true);
  expect(life.discardPending()).toBe(true);expect(await life[action]()).toEqual({ok:false,status:422});expect(fetcher).toHaveBeenCalledTimes(3);expect(fetcher.mock.calls[2][0]).toBe(action==='keepWorking'?'/api/workbench/session/keep-working':'/api/workbench/session/save');expect(life.state()).toMatchObject({repairing:false,conflict:false,pending:{},document:{context:{title:'Remote'}}});
});
it('does not offer automatic repair for non-context pending work or uncertain outcomes', async () => {
  let count=0;const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{if(options.method==='GET')return {ok:true,status:200,json:async()=>({ok:true,session:{sessionId:'a',revision:2},snapshot:{digest:'a'.repeat(64),generation:1},document:{context:{title:'Remote'}}})};count++;return {ok:false,status:count===1?409:408,json:async()=>({ok:false})};});
  const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Local'}}});life.setPending('question.ref','Q');life.setPending('question.text','Pending');await life.applySection('question');await life.inspectSession();expect(life.state().reviewAvailable).toBe(false);expect(life.adoptReviewed()).toBe(false);expect(life.state().pending['question.text']).toBe('Pending');
});

it('never treats a lost edit response as a repairable conflict', async () => {
  const fetcher=jest.fn(async (_url:string,options:RequestInit)=> options.method === 'GET' ? {ok:true,status:200,json:async()=>({ok:true,session:{sessionId:'a',revision:2},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Remote'}}})} : {ok:false,status:408,json:async()=>({ok:false})});
  const life=createLifecycle('launch',fetcher); life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Original'}}}); life.setPending('title','Keep me'); await life.editContext(); await life.inspectSession();
  expect(life.state()).toMatchObject({mutationUncertain:true,reviewAvailable:false,pending:{title:'Keep me'}}); expect(life.adoptReviewed()).toBe(false); expect((await life.editContext()).ok).toBe(false); expect(fetcher).toHaveBeenCalledTimes(2);
});

it('rejects wrong-session inspection and invalidates review when pending text changes', async () => {
  let wrong=true; const fetcher=jest.fn(async (_url:string,options:RequestInit)=> options.method === 'GET' ? {ok:true,status:200,json:async()=>({ok:true,session:{sessionId:wrong?'other':'a',revision:2},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Remote'}}})} : {ok:false,status:409,json:async()=>({ok:false})});
  const life=createLifecycle('launch',fetcher); life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Original'}}}); life.setPending('title','First'); await life.editContext(); expect((await life.inspectSession()).ok).toBe(false); expect(life.adoptReviewed()).toBe(false);
  wrong=false; await life.inspectSession(); expect(life.state().reviewAvailable).toBe(true); life.setPending('title','Changed after review'); expect(life.adoptReviewed()).toBe(false); expect(life.state().pending.title).toBe('Changed after review');
});

it('submits semantic assumption and milestone records while retaining pending text on failure', async () => {
  const calls: {edit:unknown}[] = []; const fetcher=jest.fn(async (_url:string,options:RequestInit) => { calls.push(JSON.parse(String(options.body))); return {ok:false,status:422,json:async()=>({ok:false})}; });
  const life=createLifecycle('launch',fetcher); life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'}}});
  life.setPending('assumption.statement','Assumed access');life.setPending('assumption.owner','Staff');life.setPending('assumption.condition','Verify access');life.setPending('assumption.reviewable','yes');
  expect(await life.applySection('assumption')).toMatchObject({ok:false,status:422});expect(calls[0].edit).toEqual({op:'add_record',type:'assumption',record:{statement:'Assumed access',ownerRole:'Staff',condition:'Verify access',reviewable:true}});expect(life.state().pending['assumption.statement']).toBe('Assumed access');
  life.setPending('milestone.title','Handoff');life.setPending('milestone.target','Next month');await life.applySection('milestone');expect(calls[1].edit).toEqual({op:'add_record',type:'milestone',record:{title:'Handoff',target:'Next month',shareable:false}});expect(life.state().pending['milestone.target']).toBe('Next month');
});

it('builds decision records and typed requirement decision links', async () => {
  const calls: {edit:unknown}[]=[]; const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{calls.push(JSON.parse(String(options.body))); return {ok:false,status:422,json:async()=>({ok:false})};});
  const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'}}});
  for (const [key,value] of Object.entries({'decision.statement':'Proceed','decision.rationale':'Needed','decision.role':'Lead','decision.at':'2026-01-01','decision.value':'Option A'})) life.setPending(key,value);
  await life.applySection('decision'); expect(calls[0].edit).toEqual({op:'add_record',type:'decision',record:{statement:'Proceed',rationale:'Needed',responsibleRole:'Lead',decidedAt:'2026-01-01',selectedValue:'Option A',shareable:false}});
  life.setPending('decided.requirement','req_12345678');life.setPending('decided.decision','decision_12345678');await life.applySection('decided');expect(calls[1].edit).toEqual({op:'add_link',kind:'decided_by',from:{type:'requirement',id:'req_12345678'},to:{type:'decision',id:'decision_12345678'}});expect(life.state().pending['decision.statement']).toBe('Proceed');
});

it('patches only an assumption statement and retains retirement reasons on rejection', async () => {
  const calls: {edit:unknown}[]=[]; const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{calls.push(JSON.parse(String(options.body)));return {ok:false,status:422,json:async()=>({ok:false})};});
  const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'}}});
  life.setPending('assumptionEdit.id','assumption_12345678');life.setPending('assumptionEdit.statement','Edited');await life.applySection('assumptionEdit');
  expect(calls[0].edit).toEqual({op:'update_record',type:'assumption',id:'assumption_12345678',patch:{statement:'Edited'}});expect(life.state().pending['assumptionEdit.statement']).toBe('Edited');
  life.setPending('retireRequirement.id','req_12345678');life.setPending('retireRequirement.reason','Superseded');await life.applySection('retireRequirement');
  expect(calls[1].edit).toEqual({op:'retire_record',type:'requirement',id:'req_12345678',reason:'Superseded'});expect(life.state().pending['retireRequirement.reason']).toBe('Superseded');
});

it('creates an explicit unresolved technical unknown without inventing a resolution', async () => {
  let command:unknown; const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{command=JSON.parse(String(options.body)).edit;return {ok:false,status:422,json:async()=>({ok:false})};});
  const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'}}});
  for(const [key,value] of Object.entries({'unknown.statement':'Access unclear','unknown.owner':'Lead','unknown.condition':'Confirm','unknown.critical':'yes','unknown.blocks':'technical_handoff'}))life.setPending(key,value);
  await life.applySection('unknown');expect(command).toEqual({op:'add_record',type:'unknown',record:{statement:'Access unclear',ownerRole:'Lead',resolutionCondition:'Confirm',critical:true,blocks:['technical_handoff']}});expect(life.state().pending['unknown.statement']).toBe('Access unclear');
});

it('resolves an unknown through a selected decision with a narrow patch', async () => {
  let edit:unknown;const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{edit=JSON.parse(String(options.body)).edit;return {ok:false,status:409,json:async()=>({ok:false})};});
  const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'}}});life.setPending('resolveUnknown.id','unknown_12345678');life.setPending('resolveUnknown.decision','decision_12345678');await life.applySection('resolveUnknown');
  expect(edit).toEqual({op:'update_record',type:'unknown',id:'unknown_12345678',patch:{resolution:{kind:'decision',decisionId:'decision_12345678'}}});expect(life.state().pending['resolveUnknown.decision']).toBe('decision_12345678');expect(life.state().conflict).toBe(true);
});

it('builds a contradiction only from distinct responses to its selected question', async () => {
  const calls:{edit:unknown}[]=[];const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{calls.push(JSON.parse(String(options.body)));return {ok:false,status:422,json:async()=>({ok:false})};});
  const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'},discovery:{responses:[{id:'response_11111111',questionId:'question_11111111'},{id:'response_22222222',questionId:'question_11111111'},{id:'response_33333333',questionId:'question_22222222'}]}}});
  life.setPending('contradiction.question','question_11111111');life.setPending('contradiction.first','response_11111111');life.setPending('contradiction.second','response_33333333');expect((await life.applySection('contradiction')).ok).toBe(false);expect(calls).toHaveLength(0);
  life.setPending('contradiction.second','response_22222222');await life.applySection('contradiction');expect(calls[0].edit).toEqual({op:'add_record',type:'contradiction',record:{questionId:'question_11111111',responseIds:['response_11111111','response_22222222']}});expect(life.state().pending['contradiction.second']).toBe('response_22222222');
});
it('uses atomic contradiction resolution and assumption-based unknown patches', async () => {
  const calls:{edit:unknown}[]=[];const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{calls.push(JSON.parse(String(options.body)));return {ok:false,status:422,json:async()=>({ok:false})};});const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'}}});
  for(const [key,value] of Object.entries({'resolveContradiction.id':'contradiction_11111111','resolveContradiction.statement':'Selected','resolveContradiction.rationale':'Reason','resolveContradiction.role':'Lead','resolveContradiction.value':'Choice'})) life.setPending(key,value);
  await life.applySection('resolveContradiction');expect(calls[0].edit).toEqual({op:'resolve_contradiction',contradictionId:'contradiction_11111111',decision:{statement:'Selected',rationale:'Reason',responsibleRole:'Lead',selectedValue:'Choice'},affectedLinks:[]});
  life.setPending('resolveAssumption.id','unknown_11111111');life.setPending('resolveAssumption.assumption','assumption_11111111');await life.applySection('resolveAssumption');expect(calls[1].edit).toEqual({op:'update_record',type:'unknown',id:'unknown_11111111',patch:{resolution:{kind:'assumption',assumptionId:'assumption_11111111'}}});expect(life.state().pending['resolveContradiction.rationale']).toBe('Reason');
});

it('patches displayed record fields without replacing imported metadata and retains failed edits', async () => {
  const calls:{edit:unknown}[]=[];const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{calls.push(JSON.parse(String(options.body)));return {ok:false,status:422,json:async()=>({ok:false})};});const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'}}});
  for (const [type,id,field,value] of [['response','response_11111111','text','Edited response'],['system','system_11111111','vendor','Edited vendor'],['deliverable','deliverable_11111111','title','Edited deliverable'],['milestone','milestone_11111111','title','Edited milestone']]) {
    life.setPending(`edit.${type}.id`,id);life.setPending(`edit.${type}.value`,value);await life.applySection(`edit.${type}`);expect(calls.at(-1)?.edit).toEqual({op:'update_record',type,id,patch:{[field]:value}});expect(life.state().pending[`edit.${type}.value`]).toBe(value);
  }
});

it('supersedes a decision through its dedicated history-preserving operation', async () => {
  let command:unknown;const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{command=JSON.parse(String(options.body)).edit;return {ok:false,status:409,json:async()=>({ok:false})};});const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'}}});
  for(const [key,value] of Object.entries({'supersede.id':'decision_11111111','supersede.statement':'New decision','supersede.rationale':'Updated evidence','supersede.role':'Lead','supersede.value':'Choice'}))life.setPending(key,value);
  await life.applySection('supersede');expect(command).toEqual({op:'supersede_decision',decisionId:'decision_11111111',decision:{statement:'New decision',rationale:'Updated evidence',responsibleRole:'Lead',selectedValue:'Choice'}});expect(life.state()).toMatchObject({conflict:true,pending:{'supersede.statement':'New decision'}});
});

it('creates mappings and appends or narrowly edits field rows without losing hidden config', async () => {
  const calls:{edit:unknown}[]=[];const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{calls.push(JSON.parse(String(options.body)));return {ok:false,status:422,json:async()=>({ok:false})};});
  const mapping={id:'map_11111111',fieldMappings:[{sourceField:'old',targetField:'out',transformationType:'lookup',isRequired:true,defaultValue:'fallback',transformationConfig:{type:'lookup',lookupTable:'table',mappings:{a:'b'},defaultValue:'hidden',required:true}}],goldenCases:[],selectedForDelivery:true,testsApplicability:'applicable'};
  const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'},technical:{mappings:[mapping]}}});
  life.setPending('mappingCreate.selected','yes');await life.applySection('mappingCreate');expect(calls[0].edit).toEqual({op:'add_record',type:'mapping',record:{fieldMappings:[],goldenCases:[],selectedForDelivery:true,testsApplicability:'applicable'}});
  for(const [key,value] of Object.entries({'fieldEdit.mapping':'map_11111111','fieldEdit.index':'0','fieldEdit.source':'new','fieldEdit.target':'out'}))life.setPending(key,value);await life.applySection('fieldEdit');expect(calls[1].edit).toEqual({op:'update_record',type:'mapping',id:mapping.id,patch:{fieldMappings:[{...mapping.fieldMappings[0],sourceField:'new'}]}});expect(life.state().pending['fieldEdit.source']).toBe('new');
});
it('appends string golden examples without changing existing cases', async () => {
  let command:unknown;const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{command=JSON.parse(String(options.body)).edit;return {ok:false,status:422,json:async()=>({ok:false})};});const mapping={id:'map_11111111',fieldMappings:[],goldenCases:[{name:'existing',input:{fields:{x:1},metadata:{keep:'yes'}},expected:{error:'expected'}}]};
  const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'},technical:{mappings:[mapping]}}});for(const [key,value] of Object.entries({'golden.mapping':mapping.id,'golden.name':'case','golden.inputKey':'name','golden.inputValue':'alpha','golden.expectedKey':'out','golden.expectedValue':'alpha'}))life.setPending(key,value);await life.applySection('golden');
  expect(command).toEqual({op:'update_record',type:'mapping',id:mapping.id,patch:{goldenCases:[...mapping.goldenCases,{name:'case',input:{fields:{name:'alpha'},metadata:{}},expected:{fields:{out:'alpha'}}}]}});expect(life.state().pending['golden.name']).toBe('case');
});

it('builds supported field transforms from labeled text and rejects unsafe lookup keys', async () => {
  const calls:{edit:{patch:{fieldMappings:unknown[]}}}[]=[];const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{calls.push(JSON.parse(String(options.body)));return {ok:false,status:422,json:async()=>({ok:false})};});const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'},technical:{mappings:[{id:'map_11111111',fieldMappings:[],goldenCases:[]}]}}});
  for(const [key,value] of Object.entries({'field.mapping':'map_11111111','field.source':'source','field.target':'target','field.type':'lookup','field.required':'yes','field.lookup':'a=b\nc=d'}))life.setPending(key,value);await life.applySection('field');expect(calls[0].edit.patch.fieldMappings).toEqual([{sourceField:'source',targetField:'target',transformationType:'lookup',isRequired:true,transformationConfig:{type:'lookup',lookupTable:'inline',mappings:{a:'b',c:'d'}}}]);
  life.setPending('field.lookup','__proto__=bad');await life.applySection('field');expect(calls).toHaveLength(1);
  life.setPending('field.type','calculation');life.setPending('field.expression','VALUE*2');await life.applySection('field');expect(calls[1].edit.patch.fieldMappings[0]).toMatchObject({transformationType:'calculation',transformationConfig:{type:'calculation',expression:'VALUE*2'}});
  life.setPending('field.type','concatenation');life.setPending('field.parts','first\nlast');life.setPending('field.separator',' ');await life.applySection('field');expect(calls[2].edit.patch.fieldMappings[0]).toMatchObject({transformationType:'concatenation',transformationConfig:{type:'concatenation',fields:['first','last'],separator:' '}});
  life.setPending('field.type','direct');await life.applySection('field');expect(calls[3].edit.patch.fieldMappings[0]).toEqual({sourceField:'source',targetField:'target',transformationType:'direct',isRequired:true});
});

it('creates explicit technical systems, objects, transports and ownership records', async () => {
  const calls:{edit:unknown}[]=[];const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{calls.push(JSON.parse(String(options.body)));return {ok:false,status:422,json:async()=>({ok:false})};});const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'}}});
  for (const [key,value] of Object.entries({'system.vendor':'Vendor','system.role':'commerce','system.auth':'oauth'}))life.setPending(key,value);await life.applySection('system');expect(calls[0].edit).toEqual({op:'add_record',type:'system',record:{vendor:'Vendor',role:'commerce',authModel:'oauth'}});
  for (const [key,value] of Object.entries({'object.system':'sys_11111111','object.name':'Order','object.keys':'id\nexternalId'}))life.setPending(key,value);await life.applySection('object');expect(calls[1].edit).toEqual({op:'add_record',type:'object',record:{systemId:'sys_11111111',apiObject:'Order',keyFields:['id','externalId']}});
  for (const [key,value] of Object.entries({'transport.from':'sys_11111111','transport.to':'sys_22222222','transport.owner':'customer_built','transport.product':'Synthetic','transport.role':'observe_and_propose'}))life.setPending(key,value);await life.applySection('transport');expect(calls[2].edit).toEqual({op:'add_record',type:'transport',record:{fromSystemId:'sys_11111111',toSystemId:'sys_22222222',owner:'customer_built',product:'Synthetic',squireRole:'observe_and_propose'}});
  for (const [key,value] of Object.entries({'ownership.object':'obj_11111111','ownership.owner':'sys_22222222','ownership.consumer':'sys_11111111','ownership.policy':'source_wins'}))life.setPending(key,value);await life.applySection('ownership');expect(calls[3].edit).toEqual({op:'add_record',type:'ownership',record:{objectId:'obj_11111111',ownerSystemId:'sys_22222222',consumerSystemIds:['sys_11111111'],conflictPolicy:'source_wins',fieldOverrides:[]}});expect(life.state().pending['object.name']).toBe('Order');
});

it('preserves numeric and boolean golden values instead of coercing them to text', async () => {
  let command:unknown;const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{command=JSON.parse(String(options.body)).edit;return {ok:false,status:422,json:async()=>({ok:false})};});const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'},technical:{mappings:[{id:'map_11111111',fieldMappings:[],goldenCases:[]}]}}});
  for(const [key,value] of Object.entries({'golden.mapping':'map_11111111','golden.name':'typed','golden.inputKey':'amount','golden.inputValue':'2','golden.inputType':'number','golden.expectedKey':'enabled','golden.expectedValue':'true','golden.expectedType':'boolean'}))life.setPending(key,value);await life.applySection('golden');
  expect(command).toMatchObject({patch:{goldenCases:[{input:{fields:{amount:2}},expected:{fields:{enabled:true}}}]}});
});

it.each([['input','9007199254740993'],['input','1e-324'],['input','1e309'],['expected','9007199254740993'],['expected','1e-324'],['expected','1e309']] as const)('refuses lossy new example %s number %s', async (side,value) => {
    const fetcher=jest.fn(); const life=createLifecycle('launch',fetcher);
    life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'},technical:{mappings:[{id:'map_11111111',fieldMappings:[],goldenCases:[]}]}}});
    for(const [key,text] of Object.entries({'golden.mapping':'map_11111111','golden.name':'example','golden.inputKey':'in','golden.inputValue':'1','golden.inputType':'number','golden.expectedKey':'out','golden.expectedValue':'1','golden.expectedType':'number',[`golden.${side}Value`]:value})) life.setPending(key,text);
    expect((await life.applySection('golden')).ok).toBe(false); expect(fetcher).not.toHaveBeenCalled(); expect(life.state().pending[`golden.${side}Value`]).toBe(value);
});

it('rejects malformed numeric or boolean examples without losing the draft', async () => {
  const fetcher=jest.fn();const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'},technical:{mappings:[{id:'map_11111111',fieldMappings:[],goldenCases:[]}]}}});
  for(const [key,value] of Object.entries({'golden.mapping':'map_11111111','golden.name':'bad','golden.inputKey':'amount','golden.inputValue':'Infinity','golden.inputType':'number','golden.expectedKey':'out','golden.expectedValue':'maybe','golden.expectedType':'boolean'}))life.setPending(key,value);expect((await life.applySection('golden')).ok).toBe(false);expect(fetcher).not.toHaveBeenCalled();expect(life.state().pending['golden.inputValue']).toBe('Infinity');
});

it('patches calculation expression without replacing hidden configuration and guards type changes', async () => {
  const calls:{edit:unknown}[]=[];const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{calls.push(JSON.parse(String(options.body)));return {ok:false,status:422,json:async()=>({ok:false})};});const mapping={id:'map_11111111',fieldMappings:[{sourceField:'a',targetField:'b',transformationType:'calculation',isRequired:true,defaultValue:'keep',transformationConfig:{type:'calculation',expression:'VALUE+1',defaultValue:'hidden',required:true}}],goldenCases:[]};const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'},technical:{mappings:[mapping]}}});
  for(const [key,value] of Object.entries({'configEdit.mapping':mapping.id,'configEdit.index':'0','configEdit.mode':'calculation','configEdit.expression':'VALUE*2'}))life.setPending(key,value);await life.applySection('configEdit');expect(calls[0].edit).toEqual({op:'update_record',type:'mapping',id:mapping.id,patch:{fieldMappings:[{...mapping.fieldMappings[0],transformationConfig:{...mapping.fieldMappings[0].transformationConfig,expression:'VALUE*2'}}]}});
  life.setPending('configEdit.mode','direct');await life.applySection('configEdit');expect(calls).toHaveLength(1);life.setPending('configEdit.confirm','yes');await life.applySection('configEdit');expect(calls[1].edit).toEqual({op:'update_record',type:'mapping',id:mapping.id,patch:{fieldMappings:[{sourceField:'a',targetField:'b',transformationType:'direct',isRequired:true,defaultValue:'keep'}]}});
});
it('adds two scalar fields and an expected-error case without altering earlier complex examples', async () => {
  let edit:unknown;const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{edit=JSON.parse(String(options.body)).edit;return {ok:false,status:422,json:async()=>({ok:false})};});const old={name:'nested',input:{fields:{nested:{key:'kept'}},metadata:{origin:'synthetic'}},expected:{fields:{out:[1,2]}}};const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'},technical:{mappings:[{id:'map_11111111',fieldMappings:[],goldenCases:[old]}]}}});
  for(const [key,value] of Object.entries({'golden.mapping':'map_11111111','golden.name':'error case','golden.inputKey':'name','golden.inputValue':'a','golden.inputType':'text','golden.inputKey2':'count','golden.inputValue2':'2','golden.inputType2':'number','golden.expectedKind':'error','golden.error':'missing'}))life.setPending(key,value);await life.applySection('golden');expect(edit).toEqual({op:'update_record',type:'mapping',id:'map_11111111',patch:{goldenCases:[old,{name:'error case',input:{fields:{name:'a',count:2},metadata:{}},expected:{error:'missing'}}]}});expect(life.state().pending['golden.error']).toBe('missing');
});

it('refuses inline lookup edits and duplicate scalar names without changing pending input', async () => {
  const fetcher=jest.fn();const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'},technical:{mappings:[{id:'map_11111111',fieldMappings:[{sourceField:'a',targetField:'b',transformationType:'lookup',isRequired:true,transformationConfig:{type:'lookup',lookupTable:'{"a":"b"}',mappings:{hidden:'kept'}}}],goldenCases:[]}]}}});
  for(const [key,value] of Object.entries({'configEdit.mapping':'map_11111111','configEdit.index':'0','configEdit.mode':'lookup','configEdit.lookup':'a=c'}))life.setPending(key,value);expect((await life.applySection('configEdit')).ok).toBe(false);expect(fetcher).not.toHaveBeenCalled();expect(life.state().pending['configEdit.lookup']).toBe('a=c');
  for(const [key,value] of Object.entries({'golden.mapping':'map_11111111','golden.name':'duplicate','golden.inputKey':'same','golden.inputValue':'a','golden.inputKey2':'same','golden.inputValue2':'b','golden.expectedKey':'out','golden.expectedValue':'c'}))life.setPending(key,value);expect((await life.applySection('golden')).ok).toBe(false);expect(fetcher).not.toHaveBeenCalled();expect(life.state().pending['golden.inputValue2']).toBe('b');
});

it('renames an existing golden example without rewriting nested fields or metadata', async () => {
  let edit:unknown;const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{edit=JSON.parse(String(options.body)).edit;return {ok:false,status:422,json:async()=>({ok:false})};});const original={name:'old',input:{id:'synthetic',fields:{nested:{value:[1,2]}},metadata:{origin:'kept'}},expected:{fields:{result:{nested:true}}}};const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'},technical:{mappings:[{id:'map_11111111',fieldMappings:[],goldenCases:[original]}]}}});
  for(const [key,value] of Object.entries({'goldenRename.mapping':'map_11111111','goldenRename.index':'0','goldenRename.name':'renamed'}))life.setPending(key,value);await life.applySection('goldenRename');expect(edit).toEqual({op:'update_record',type:'mapping',id:'map_11111111',patch:{goldenCases:[{...original,name:'renamed'}]}});expect(life.state().pending['goldenRename.name']).toBe('renamed');
});

it('does not introduce a separator or normalize unchanged concatenation paths', async () => {
  let edit:unknown;const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{edit=JSON.parse(String(options.body)).edit;return {ok:false,status:422,json:async()=>({ok:false})};});const row={sourceField:'a',targetField:'b',transformationType:'concatenation',isRequired:true,transformationConfig:{type:'concatenation',fields:[' spaced ','last'],defaultValue:'kept'}};const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'},technical:{mappings:[{id:'map_11111111',fieldMappings:[row],goldenCases:[]}]}}});for(const [key,value] of Object.entries({'configEdit.mapping':'map_11111111','configEdit.index':'0','configEdit.mode':'concatenation','configEdit.parts':' spaced \nlast','configEdit.separator':''}))life.setPending(key,value);await life.applySection('configEdit');expect(edit).toEqual({op:'update_record',type:'mapping',id:'map_11111111',patch:{fieldMappings:[row]}});
});

it('promotes responses and links labeled evidence without consuming unrelated drafts', async () => {
  const calls:{edit:unknown}[]=[];const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{calls.push(JSON.parse(String(options.body)));return {ok:false,status:422,json:async()=>({ok:false})};});const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'}}});
  for(const [key,value] of Object.entries({'promote.response':'resp_11111111','promote.kind':'decision','promote.statement':'Choose route','promote.rationale':'Evidence','promote.role':'Lead'}))life.setPending(key,value);await life.applySection('promote');expect(calls[0].edit).toEqual({op:'promote_response',responseId:'resp_11111111',kind:'decision',statement:'Choose route',rationale:'Evidence',responsibleRole:'Lead'});
  for(const [key,value] of Object.entries({'evidence.statement':'Synthetic observation','evidence.label':'reported','evidence.source':'Synthetic reference'}))life.setPending(key,value);await life.applySection('evidence');expect(calls[1].edit).toEqual({op:'add_record',type:'evidence',record:{statement:'Synthetic observation',label:'reported',sourceRef:'Synthetic reference'}});
  life.setPending('evidenceLink.requirement','req_11111111');life.setPending('evidenceLink.evidence','ev_11111111');await life.applySection('evidenceLink');expect(calls[2].edit).toEqual({op:'add_link',kind:'evidenced_by',from:{type:'requirement',id:'req_11111111'},to:{type:'evidence',id:'ev_11111111'}});expect(life.state().pending['promote.statement']).toBe('Choose route');
});
it('uses explicit import and change-request dispositions and retains failed statements', async () => {
  const calls:{edit:unknown}[]=[];const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{calls.push(JSON.parse(String(options.body)));return {ok:false,status:422,json:async()=>({ok:false})};});const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'}}});
  life.setPending('importDisposition.id','att_11111111');life.setPending('importDisposition.statement','Reviewed original');await life.applySection('importDisposition');expect(calls[0].edit).toEqual({op:'disposition_import_findings',attachmentId:'att_11111111',statement:'Reviewed original'});
  life.setPending('changeDisposition.id','cr_11111111');life.setPending('changeDisposition.statement','Action taken');await life.applySection('changeDisposition');expect(calls[1].edit).toEqual({op:'update_record',type:'change_request',id:'cr_11111111',patch:{state:'dispositioned',disposition:'Action taken'}});expect(life.state().pending['changeDisposition.statement']).toBe('Action taken');
});

it('keeps decision-only promotion text when promoting a requirement', async () => {
  const fetcher=jest.fn(async()=>({ok:true,status:200,json:async()=>({ok:true,session:{sessionId:'a',revision:2},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'}}})}));const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'}}});
  for(const [key,value] of Object.entries({'promote.response':'resp_11111111','promote.kind':'requirement','promote.statement':'Need','promote.rationale':'Keep rationale','promote.role':'Lead'}))life.setPending(key,value);expect((await life.applySection('promote')).ok).toBe(true);expect(life.state().pending).toMatchObject({'promote.rationale':'Keep rationale','promote.role':'Lead'});
});

it('creates scope and acceptance records and preserves hidden commercial fields', async () => {
  const calls:{edit:unknown}[]=[];const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{calls.push(JSON.parse(String(options.body)));return {ok:false,status:422,json:async()=>({ok:false})};});const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'},delivery:{commercialInputs:{disposition:'unknown',price:'Keep estimate',internalNotes:'Keep notes'}}}});
  life.setPending('outcome.statement','Outcome');await life.applySection('outcome');expect(calls[0].edit).toEqual({op:'add_record',type:'outcome',record:{statement:'Outcome',shareable:false}});
  for(const [key,value] of Object.entries({'inclusion.statement':'Included','inclusion.kind':'unresolved','inclusion.owner':'Lead','inclusion.condition':'Review'}))life.setPending(key,value);await life.applySection('inclusion');expect(calls[1].edit).toEqual({op:'add_record',type:'inclusion',record:{statement:'Included',shareable:false,disposition:{kind:'unresolved',ownerRole:'Lead',condition:'Review'}}});
  life.setPending('exclusion.statement','Excluded');await life.applySection('exclusion');expect(calls[2].edit).toEqual({op:'add_record',type:'exclusion',record:{statement:'Excluded',shareable:false}});
  for(const [key,value] of Object.entries({'criterion.statement':'Accepted','criterion.deliverable':'del_11111111','criterion.required':'yes','criterion.tolerance':'1 unit'}))life.setPending(key,value);await life.applySection('criterion');expect(calls[3].edit).toEqual({op:'add_record',type:'acceptance_criterion',record:{statement:'Accepted',deliverableId:'del_11111111',tolerance:{required:true,value:'1 unit'},shareable:false}});
  life.setPending('commercial.disposition','deferred');await life.applySection('commercial');expect(calls[4].edit).toEqual({op:'set_delivery_fields',patch:{commercialInputs:{disposition:'deferred',price:'Keep estimate',internalNotes:'Keep notes'}}});expect(life.state().pending['outcome.statement']).toBe('Outcome');
});

it('records question applicability and follow-ups and links inclusions to deliverables', async () => {
  const calls:{edit:unknown}[]=[];const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{calls.push(JSON.parse(String(options.body)));return {ok:false,status:422,json:async()=>({ok:false})};});const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'}}});
  for(const [key,value] of Object.entries({'applicability.id':'q_11111111','applicability.value':'not_applicable','applicability.reason':'Out of scope'}))life.setPending(key,value);await life.applySection('applicability');expect(calls[0].edit).toEqual({op:'update_record',type:'question',id:'q_11111111',patch:{applicability:'not_applicable',notApplicableReason:'Out of scope'}});
  for(const [key,value] of Object.entries({'followup.text':'Check','followup.owner':'Lead','followup.condition':'By review'}))life.setPending(key,value);await life.applySection('followup');expect(calls[1].edit).toEqual({op:'add_record',type:'follow_up',record:{text:'Check',ownerRole:'Lead',condition:'By review',state:'open'}});
  life.setPending('includeLink.inclusion','inc_11111111');life.setPending('includeLink.deliverable','del_11111111');await life.applySection('includeLink');expect(calls[2].edit).toEqual({op:'add_link',kind:'delivers',from:{type:'inclusion',id:'inc_11111111'},to:{type:'deliverable',id:'del_11111111'}});
  life.setPending('profile.value','integration_design');await life.applySection('profile');expect(calls[3].edit).toEqual({op:'set_profile',profile:'integration_design'});
});

it('creates explicit scope options, constraints, dependencies and risks', async () => {
  const calls:{edit:unknown}[]=[];const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{calls.push(JSON.parse(String(options.body)));return {ok:false,status:422,json:async()=>({ok:false})};});const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'}}});
  for(const type of ['option','constraint','dependency']) {life.setPending(`${type}.statement`,`${type} text`);await life.applySection(type);expect(calls.at(-1)?.edit).toEqual({op:'add_record',type,record:{statement:`${type} text`}});}
  life.setPending('risk.statement','Risk');life.setPending('risk.severity','high');life.setPending('risk.mitigation','Mitigate');await life.applySection('risk');expect(calls.at(-1)?.edit).toEqual({op:'add_record',type:'risk',record:{statement:'Risk',severity:'high',mitigation:'Mitigate'}});expect(life.state().pending['risk.statement']).toBe('Risk');
});

it('records a change request as an open obligation', async () => {
  let edit:unknown;const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{edit=JSON.parse(String(options.body)).edit;return {ok:false,status:422,json:async()=>({ok:false})};});const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'}}});life.setPending('changeRequest.statement','Review scope change');await life.applySection('changeRequest');expect(edit).toEqual({op:'add_record',type:'change_request',record:{statement:'Review scope change',state:'open'}});expect(life.state().pending['changeRequest.statement']).toBe('Review scope change');
});

it('guards merged commercial input changes with the current full snapshot', async () => {
  const calls:{expectedSnapshot?:unknown}[]=[];const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{calls.push(JSON.parse(String(options.body)));return {ok:false,status:409,json:async()=>({ok:false})};});const snapshot={digest:'a'.repeat(64),generation:2};const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot,document:{context:{title:'Synthetic'},delivery:{commercialInputs:{disposition:'unknown',internalNotes:'Keep'}}}});life.setPending('commercial.disposition','deferred');await life.applySection('commercial');expect(calls[0].expectedSnapshot).toEqual(snapshot);expect(life.state().pending['commercial.disposition']).toBe('deferred');
  const unbound=createLifecycle('launch',fetcher);unbound.activate({session:{sessionId:'b',revision:1,dirty:true},document:{context:{title:'Synthetic'},delivery:{commercialInputs:{disposition:'unknown'}}}});unbound.setPending('commercial.disposition','deferred');expect((await unbound.applySection('commercial')).ok).toBe(false);expect(calls).toHaveLength(1);
});

it('retains unused unresolved-inclusion and applicability-reason text', async () => {
  const fetcher=jest.fn(async()=>({ok:true,status:200,json:async()=>({ok:true,session:{sessionId:'a',revision:2},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'}}})}));const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'}}});
  for(const [key,value] of Object.entries({'inclusion.statement':'Scope','inclusion.kind':'linked','inclusion.owner':'Preserve owner','inclusion.condition':'Preserve condition'}))life.setPending(key,value);await life.applySection('inclusion');expect(life.state().pending).toMatchObject({'inclusion.owner':'Preserve owner','inclusion.condition':'Preserve condition'});
  for(const [key,value] of Object.entries({'applicability.id':'q_11111111','applicability.value':'applicable','applicability.reason':'Preserve reason'}))life.setPending(key,value);await life.applySection('applicability');expect(life.state().pending['applicability.reason']).toBe('Preserve reason');
});

it('edits scope statements, completes follow-ups, and supports explicit sharing and retirement', async () => {
  const calls:{edit:unknown}[]=[];const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{calls.push(JSON.parse(String(options.body)));return {ok:false,status:422,json:async()=>({ok:false})};});const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'}}});
  for (const [section,type,id] of [['edit.outcome','outcome','out_11111111'],['edit.inclusion','inclusion','inc_11111111'],['edit.exclusion','exclusion','exc_11111111'],['edit.criterion','acceptance_criterion','ac_11111111']]) {life.setPending(`${section}.id`,id);life.setPending(`${section}.value`,'Edited');await life.applySection(section);expect(calls.at(-1)?.edit).toEqual({op:'update_record',type,id,patch:{statement:'Edited'}});}
  life.setPending('completeFollowup.id','follow_11111111');await life.applySection('completeFollowup');expect(calls.at(-1)?.edit).toEqual({op:'update_record',type:'follow_up',id:'follow_11111111',patch:{state:'done'}});
  for(const [key,value] of Object.entries({'retireScope.type':'outcome','retireScope.id':'out_11111111','retireScope.reason':'Obsolete'}))life.setPending(key,value);await life.applySection('retireScope');expect(calls.at(-1)?.edit).toEqual({op:'retire_record',type:'outcome',id:'out_11111111',reason:'Obsolete'});
  for(const [key,value] of Object.entries({'sharing.type':'acceptance_criterion','sharing.id':'ac_11111111','sharing.value':'share'}))life.setPending(key,value);await life.applySection('sharing');expect(calls.at(-1)?.edit).toEqual({op:'mark_shareable',type:'acceptance_criterion',id:'ac_11111111',shareable:true});expect(life.state().pending['retireScope.reason']).toBe('Obsolete');
});

it('updates inclusion disposition and criterion tolerance with a full snapshot guard', async () => {
  const calls:{edit:unknown;expectedSnapshot:unknown}[]=[];const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{calls.push(JSON.parse(String(options.body)));return {ok:false,status:422,json:async()=>({ok:false})};});const snapshot={digest:'a'.repeat(64),generation:1};const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot,document:{context:{title:'Synthetic'}}});
  for(const [key,value] of Object.entries({'editInclusion.id':'inc_11111111','editInclusion.kind':'unresolved','editInclusion.owner':'Owner','editInclusion.condition':'Review'}))life.setPending(key,value);await life.applySection('editInclusion');expect(calls[0]).toMatchObject({expectedSnapshot:snapshot,edit:{op:'update_record',type:'inclusion',id:'inc_11111111',patch:{disposition:{kind:'unresolved',ownerRole:'Owner',condition:'Review'}}}});
  for(const [key,value] of Object.entries({'editTolerance.id':'ac_11111111','editTolerance.required':'yes','editTolerance.value':'one unit'}))life.setPending(key,value);await life.applySection('editTolerance');expect(calls[1]).toMatchObject({expectedSnapshot:snapshot,edit:{op:'update_record',type:'acceptance_criterion',id:'ac_11111111',patch:{tolerance:{required:true,value:'one unit'}}}});expect(life.state().pending['editTolerance.value']).toBe('one unit');
});

it('patches option, constraint, dependency and risk statements and retires them explicitly', async () => {
  const calls:{edit:unknown}[]=[];const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{calls.push(JSON.parse(String(options.body)));return {ok:false,status:422,json:async()=>({ok:false})};});const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'}}});
  for(const [type,id] of [['option','option_11111111'],['constraint','constraint_11111111'],['dependency','dependency_11111111'],['risk','risk_11111111']]) {life.setPending(`edit.${type}.id`,id);life.setPending(`edit.${type}.value`,'Updated');await life.applySection(`edit.${type}`);expect(calls.at(-1)?.edit).toEqual({op:'update_record',type,id,patch:{statement:'Updated'}});life.setPending('retireScope.type',type);life.setPending('retireScope.id',id);life.setPending('retireScope.reason','Reason');await life.applySection('retireScope');expect(calls.at(-1)?.edit).toEqual({op:'retire_record',type,id,reason:'Reason'});}
});
it('updates only selected risk details and explicitly clears an edited mitigation', async () => {
  let edit:unknown;const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{edit=JSON.parse(String(options.body)).edit;return {ok:false,status:422,json:async()=>({ok:false})};});const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'},scope:{risks:[{id:'risk_11111111',severity:'high',mitigation:'Existing',legacy:{alias:'keep'}}]}}});
  for(const [key,value] of Object.entries({'riskDetail.id':'risk_11111111','riskDetail.severity':'medium','riskDetail.mitigation':''}))life.setPending(key,value);await life.applySection('riskDetail');expect(edit).toEqual({op:'update_record',type:'risk',id:'risk_11111111',patch:{severity:'medium'},clear:['mitigation']});expect(life.state().pending['riskDetail.severity']).toBe('medium');
});

it('leaves an absent risk mitigation absent on a no-op detail edit', async () => {
  let edit:unknown;const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{edit=JSON.parse(String(options.body)).edit;return {ok:false,status:422,json:async()=>({ok:false})};});const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'},scope:{risks:[{id:'risk_11111111',severity:'high'}]}}});life.setPending('riskDetail.id','risk_11111111');life.setPending('riskDetail.severity','high');life.setPending('riskDetail.mitigation','');await life.applySection('riskDetail');expect(edit).toEqual({op:'update_record',type:'risk',id:'risk_11111111',patch:{severity:'high'}});
});

it('requires explicit legacy-consumer acknowledgement and snapshot CAS for multi-consumer edits', async () => {
  const calls:{edit:unknown;expectedSnapshot?:unknown}[]=[];const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{calls.push(JSON.parse(String(options.body)));return {ok:false,status:422,json:async()=>({ok:false})};});const snapshot={digest:'a'.repeat(64),generation:2};const record={id:'own_11111111',consumerSystemIds:['sys_11111111','sys_11111111'],fieldOverrides:[{field:'sku',owner:'original alias'}],legacy:{alias:'object',index:0,refs:{consumers:['legacy-a','unresolved','legacy-a']},originalConsumerIds:['sys_11111111',null,'sys_11111111']}};const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot,document:{context:{title:'Synthetic'},technical:{ownership:[record],systems:[{id:'sys_22222222'}]}}});
  for(const [key,value] of Object.entries({'consumerAdd.ownership':record.id,'consumerAdd.system':'sys_22222222'}))life.setPending(key,value);expect((await life.applySection('consumerAdd')).ok).toBe(false);expect(calls).toHaveLength(0);life.setPending('consumerAdd.confirm','yes');await life.applySection('consumerAdd');expect(calls[0]).toMatchObject({expectedSnapshot:snapshot,edit:{op:'update_record',type:'ownership',id:record.id,patch:{consumerSystemIds:['sys_11111111','sys_11111111','sys_22222222']}}});expect(life.state().pending['consumerAdd.system']).toBe('sys_22222222');
});
it('edits one ownership override without changing consumers or existing overrides', async () => {
  let request:{edit:unknown;expectedSnapshot?:unknown}|undefined;const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{request=JSON.parse(String(options.body));return {ok:false,status:422,json:async()=>({ok:false})};});const snapshot={digest:'b'.repeat(64),generation:0};const record={id:'own_11111111',consumerSystemIds:['sys_11111111'],fieldOverrides:[{field:'sku',owner:'legacy-owner'}],legacy:{alias:'object',index:0,refs:{consumers:['unknown']},originalConsumerIds:[null]}};const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot,document:{context:{title:'Synthetic'},technical:{systems:[{id:'sys_22222222',status:'active',legacy:{alias:'synthetic owner'}}],ownership:[record]}}});for(const [key,value] of Object.entries({'overrideAdd.ownership':record.id,'overrideAdd.field':'amount','overrideAdd.owner':'synthetic owner'}))life.setPending(key,value);await life.applySection('overrideAdd');expect(request).toMatchObject({expectedSnapshot:snapshot,edit:{op:'update_record',type:'ownership',id:record.id,patch:{fieldOverrides:[{field:'sku',owner:'legacy-owner'},{field:'amount',owner:'synthetic owner'}]}}});
});

it('removes only the selected consumer or override and refuses an unguarded snapshot', async () => {
  const calls:{edit:unknown}[]=[];const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{calls.push(JSON.parse(String(options.body)));return {ok:false,status:422,json:async()=>({ok:false})};});const doc={context:{title:'Synthetic'},technical:{ownership:[{id:'own_11111111',consumerSystemIds:['sys_11111111','sys_22222222','sys_11111111'],fieldOverrides:[{field:'x',owner:'A'},{field:'x',owner:'B'}]}]}};const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'c'.repeat(64),generation:0},document:doc});for(const [key,value] of Object.entries({'consumerRemove.ownership':'own_11111111','consumerRemove.index':'1'}))life.setPending(key,value);await life.applySection('consumerRemove');expect(calls[0].edit).toEqual({op:'update_record',type:'ownership',id:'own_11111111',patch:{consumerSystemIds:['sys_11111111','sys_11111111']}});for(const [key,value] of Object.entries({'overrideRemove.ownership':'own_11111111','overrideRemove.index':'0'}))life.setPending(key,value);await life.applySection('overrideRemove');expect(calls[1].edit).toEqual({op:'update_record',type:'ownership',id:'own_11111111',patch:{fieldOverrides:[{field:'x',owner:'B'}]}});const noSnapshot=createLifecycle('launch',fetcher);noSnapshot.activate({session:{sessionId:'b',revision:1,dirty:true},document:doc});noSnapshot.setPending('overrideAdd.ownership','own_11111111');noSnapshot.setPending('overrideAdd.field','new');noSnapshot.setPending('overrideAdd.owner','owner');expect((await noSnapshot.applySection('overrideAdd')).ok).toBe(false);expect(calls).toHaveLength(2);
});

it('rejects stale ownership array edits at the real API snapshot boundary', async () => {
  const {createWorkbenchApi}=require('../../../../src/blueprint/workbench/api');const {SessionStore}=require('../../../../src/blueprint/workbench/sessions');const {syntheticEngagement}=require('../engagement/fixtures');const {defaultAuthoringDeps}=require('../../../../src/blueprint/engagement/authoring');const store=new SessionStore();const session=await store.create(syntheticEngagement());if(!session)throw new Error('missing synthetic session');const api=createWorkbenchApi({store,authoring:defaultAuthoringDeps,now:()=>new Date().toISOString(),runner:{run:async()=>{throw new Error('unexpected');},terminateFor:async()=>undefined}});const initial=await api.handle({method:'GET',path:'/api/workbench/session',sessionId:session.id});const fetcher=async(url:string,options:RequestInit)=>{const response=await api.handle({mutationEpoch:0,method:'POST',path:url,sessionId:session.id,body:JSON.parse(String(options.body))});return {ok:response.status<400,status:response.status,json:async()=>response.body};};const life=createLifecycle('launch',fetcher);life.activate(initial.body);life.setPending('overrideAdd.ownership',session.document.technical.ownership[0].id);life.setPending('overrideAdd.field','new');life.setPending('overrideAdd.owner',session.document.technical.systems[0].id);session.document.technical.ownership[0].fieldOverrides.push({field:'concurrent',owner:'other'});const result=await life.applySection('overrideAdd');expect(result).toMatchObject({ok:false,status:409});expect(session.document.technical.ownership[0].fieldOverrides).toEqual([{field:'concurrent',owner:'other'}]);expect(life.state().pending['overrideAdd.field']).toBe('new');
});

it('rejects a stale consumer removal when the same-revision ownership changed', async () => {
  const {createWorkbenchApi}=require('../../../../src/blueprint/workbench/api');const {SessionStore}=require('../../../../src/blueprint/workbench/sessions');const {syntheticEngagement}=require('../engagement/fixtures');const {defaultAuthoringDeps}=require('../../../../src/blueprint/engagement/authoring');const store=new SessionStore();const session=await store.create(syntheticEngagement());if(!session)throw new Error('missing synthetic session');const api=createWorkbenchApi({store,authoring:defaultAuthoringDeps,now:()=>new Date().toISOString(),runner:{run:async()=>{throw new Error('unexpected');},terminateFor:async()=>undefined}});const initial=await api.handle({method:'GET',path:'/api/workbench/session',sessionId:session.id});const fetcher=async(url:string,options:RequestInit)=>{const response=await api.handle({mutationEpoch:0,method:'POST',path:url,sessionId:session.id,body:JSON.parse(String(options.body))});return {ok:response.status<400,status:response.status,json:async()=>response.body};};const life=createLifecycle('launch',fetcher);life.activate(initial.body);life.setPending('consumerRemove.ownership',session.document.technical.ownership[0].id);life.setPending('consumerRemove.index','0');session.document.technical.ownership[0].consumerSystemIds.push(session.document.technical.systems[1].id);const expected=[...session.document.technical.ownership[0].consumerSystemIds];expect(await life.applySection('consumerRemove')).toMatchObject({ok:false,status:409});expect(session.document.technical.ownership[0].consumerSystemIds).toEqual(expected);expect(life.state().pending['consumerRemove.index']).toBe('0');
});

it('refuses to invent a field override owner when an active alias is ambiguous', async () => {
  const fetcher=jest.fn();const doc={context:{title:'Synthetic'},technical:{systems:[{id:'sys_11111111',status:'active',legacy:{alias:'duplicate'}},{id:'sys_22222222',status:'active',legacy:{alias:'duplicate'}}],ownership:[{id:'own_11111111',consumerSystemIds:[],fieldOverrides:[]}]}};const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:doc});for(const [key,value] of Object.entries({'overrideAdd.ownership':'own_11111111','overrideAdd.field':'amount','overrideAdd.owner':'duplicate'}))life.setPending(key,value);expect((await life.applySection('overrideAdd')).ok).toBe(false);expect(fetcher).not.toHaveBeenCalled();expect(life.state().pending['overrideAdd.owner']).toBe('duplicate');
});

it.each(['replacement','concurrent change'])('rejects stale mapping arrays after a same-revision synthetic %s', async (change) => {
  const {createWorkbenchApi}=require('../../../../src/blueprint/workbench/api');const {SessionStore}=require('../../../../src/blueprint/workbench/sessions');const {syntheticEngagement}=require('../engagement/fixtures');const {defaultAuthoringDeps}=require('../../../../src/blueprint/engagement/authoring');const store=new SessionStore();const api=createWorkbenchApi({store,authoring:defaultAuthoringDeps,now:()=>new Date().toISOString(),runner:{run:async()=>{throw new Error('unexpected');},terminateFor:async()=>undefined}});const initial=await api.handle({method:'POST',path:'/api/workbench/sessions',body:{fileBase64:Buffer.from(JSON.stringify(syntheticEngagement())).toString('base64')}});const session=await store.get(initial.body.session.sessionId,false);if(!session)throw new Error('missing synthetic session');const fetcher=async(url:string,options:RequestInit)=>{const response=await api.handle({mutationEpoch:0,method:'POST',path:url,sessionId:session.id,body:JSON.parse(String(options.body))});return {ok:response.status<400,status:response.status,json:async()=>response.body};};const life=createLifecycle('launch',fetcher);life.activate(initial.body);const mapping=session.document.technical.mappings[0];for(const [key,value] of Object.entries({'fieldEdit.mapping':mapping.id,'fieldEdit.index':'0','fieldEdit.source':'name','fieldEdit.target':'clientTarget'}))life.setPending(key,value);
  if(change === 'replacement') {const replacement=structuredClone(session.document);replacement.technical.mappings[0].fieldMappings[0].targetField='serverTarget';const fileBase64=Buffer.from(JSON.stringify(replacement)).toString('base64');const analyzed=await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/import/analyze',sessionId:session.id,body:{fileBase64,expectedSnapshot:initial.body.snapshot}});expect(analyzed.status).toBe(200);expect((await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/import/apply',sessionId:session.id,body:{mode:'replace',confirmUnsaved:true,analysisId:analyzed.body.analysisId,expectedSnapshot:analyzed.body.snapshot,expectedRelease:analyzed.body.releaseGuard}})).status).toBe(200);} else session.document.technical.mappings[0].fieldMappings[0].targetField='serverTarget';
  expect(await life.applySection('fieldEdit')).toMatchObject({ok:false,status:409});expect(session.document.technical.mappings[0].fieldMappings[0].targetField).toBe('serverTarget');expect(life.state().pending['fieldEdit.target']).toBe('clientTarget');
});

it.each([
  ['field',{'field.mapping':'map_11111111','field.source':'new','field.target':'out','field.type':'direct','field.required':'yes'}],
  ['fieldEdit',{'fieldEdit.mapping':'map_11111111','fieldEdit.index':'0','fieldEdit.source':'new','fieldEdit.target':'out'}],
  ['configEdit',{'configEdit.mapping':'map_11111111','configEdit.index':'0','configEdit.mode':'direct'}],
  ['golden',{'golden.mapping':'map_11111111','golden.name':'new','golden.inputKey':'in','golden.inputValue':'value','golden.expectedKey':'out','golden.expectedValue':'value'}],
  ['goldenRename',{'goldenRename.mapping':'map_11111111','goldenRename.index':'0','goldenRename.name':'new'}],
])('requires the full snapshot for %s array edits and preserves drafts on refusal',async (section,fields)=>{
  const calls:{expectedSnapshot?:unknown}[]=[];const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{calls.push(JSON.parse(String(options.body)));return {ok:false,status:409,json:async()=>({ok:false})};});const document={context:{title:'Synthetic'},technical:{mappings:[{id:'map_11111111',fieldMappings:[{sourceField:'old',targetField:'out',transformationType:'direct',isRequired:true}],goldenCases:[{name:'old',input:{fields:{},metadata:{}},expected:{error:'old'}}]}]}};
  const noSnapshot=createLifecycle('launch',fetcher);noSnapshot.activate({session:{sessionId:'a',revision:1,dirty:true},document});for(const [key,value] of Object.entries(fields))noSnapshot.setPending(key,value);expect((await noSnapshot.applySection(section)).ok).toBe(false);expect(fetcher).not.toHaveBeenCalled();expect(noSnapshot.state().pending).toMatchObject(fields);
  const snapshot={digest:'a'.repeat(64),generation:2};const guarded=createLifecycle('launch',fetcher);guarded.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot,document});for(const [key,value] of Object.entries(fields))guarded.setPending(key,value);expect(await guarded.applySection(section)).toMatchObject({ok:false,status:409});expect(calls[0].expectedSnapshot).toEqual(snapshot);expect(guarded.state().pending).toMatchObject(fields);
});

it.each(['context','outcome'])('rejects a stale %s edit after a same-revision replacement',async kind=>{
  const {createWorkbenchApi}=require('../../../../src/blueprint/workbench/api');const {SessionStore}=require('../../../../src/blueprint/workbench/sessions');const {syntheticEngagement}=require('../engagement/fixtures');const {defaultAuthoringDeps}=require('../../../../src/blueprint/engagement/authoring');const store=new SessionStore();const api=createWorkbenchApi({store,authoring:defaultAuthoringDeps,now:()=>new Date().toISOString(),runner:{run:async()=>{throw new Error('unexpected');},terminateFor:async()=>undefined}});const initial=await api.handle({method:'POST',path:'/api/workbench/sessions',body:{fileBase64:Buffer.from(JSON.stringify(syntheticEngagement())).toString('base64')}});const session=await store.get(initial.body.session.sessionId,false);if(!session)throw new Error('missing');const fetcher=async(url:string,options:RequestInit)=>{const response=await api.handle({mutationEpoch:0,method:'POST',path:url,sessionId:session.id,body:JSON.parse(String(options.body))});return {ok:response.status<400,status:response.status,json:async()=>response.body};};const life=createLifecycle('launch',fetcher);life.activate(initial.body);if(kind==='context')life.setPending('title','Pending title');else life.setPending('outcome.statement','Pending outcome');const replacement=structuredClone(session.document);replacement.context.title='Replacement title';const fileBase64=Buffer.from(JSON.stringify(replacement)).toString('base64');const analyzed=await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/import/analyze',sessionId:session.id,body:{fileBase64,expectedSnapshot:initial.body.snapshot}});expect(analyzed.status).toBe(200);expect((await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/import/apply',sessionId:session.id,body:{mode:'replace',confirmUnsaved:true,analysisId:analyzed.body.analysisId,expectedSnapshot:analyzed.body.snapshot,expectedRelease:analyzed.body.releaseGuard}})).status).toBe(200);const result=kind==='context'?await life.editContext():await life.applySection('outcome');expect(result).toMatchObject({ok:false,status:409});expect(session.document.context.title).toBe('Replacement title');expect(life.state().pending[kind==='context'?'title':'outcome.statement']).toBe(kind==='context'?'Pending title':'Pending outcome');
});

it.each(['context','outcome'])('refuses an unbound %s edit without losing pending input',async kind=>{
  const fetcher=jest.fn();const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},document:{context:{title:'Synthetic'}}});if(kind==='context')life.setPending('title','Pending title');else life.setPending('outcome.statement','Pending outcome');expect(kind==='context'?await life.editContext():await life.applySection('outcome')).toEqual({ok:false});expect(fetcher).not.toHaveBeenCalled();expect(life.state().pending[kind==='context'?'title':'outcome.statement']).toBe(kind==='context'?'Pending title':'Pending outcome');
});

it('edits one golden scalar and preserves other nested fields, metadata and cases',async()=>{
  let edit:unknown;const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{edit=JSON.parse(String(options.body)).edit;return {ok:false,status:409,json:async()=>({ok:false})};});const original={name:'complex',input:{fields:{first:'old',nested:{values:[1,2]},third:true},metadata:{kept:'yes'}},expected:{fields:{result:'ok',extra:{keep:true}}}};const mapping={id:'map_11111111',fieldMappings:[],goldenCases:[original]};const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'},technical:{mappings:[mapping]}}});for(const [key,value] of Object.entries({'goldenValue.mapping':mapping.id,'goldenValue.index':'0','goldenValue.side':'input','goldenValue.key':'first','goldenValue.type':'text','goldenValue.value':'new','goldenValue.confirm':'yes'}))life.setPending(key,value);expect(await life.applySection('goldenValue')).toMatchObject({ok:false,status:409});expect(edit).toMatchObject({patch:{goldenCases:[{...original,input:{...original.input,fields:{...original.input.fields,first:'new'}}}]}});expect(life.state().pending['goldenValue.value']).toBe('new');
});
it('refuses to replace a nested golden value with a scalar',async()=>{
  const fetcher=jest.fn();const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'},technical:{mappings:[{id:'map_11111111',fieldMappings:[],goldenCases:[{name:'nested',input:{fields:{nested:{keep:true}},metadata:{}},expected:{error:'test'}}]}]}}});for(const [key,value] of Object.entries({'goldenValue.mapping':'map_11111111','goldenValue.index':'0','goldenValue.side':'input','goldenValue.key':'nested','goldenValue.type':'text','goldenValue.value':'new','goldenValue.confirm':'yes'}))life.setPending(key,value);expect((await life.applySection('goldenValue')).ok).toBe(false);expect(fetcher).not.toHaveBeenCalled();expect(life.state().pending['goldenValue.value']).toBe('new');
});

it('adds a third typed golden input field and rejects silent scalar type changes',async()=>{
  const calls:{edit:{patch:{goldenCases:{input:{fields:Record<string,unknown>}}[]}}}[]=[];const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{calls.push(JSON.parse(String(options.body)));return {ok:false,status:422,json:async()=>({ok:false})};});const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'},technical:{mappings:[{id:'map_11111111',fieldMappings:[],goldenCases:[{name:'case',input:{fields:{first:'a',second:2},metadata:{}},expected:{error:'expected'}}]}]}}});for(const [key,value] of Object.entries({'goldenValue.mapping':'map_11111111','goldenValue.index':'0','goldenValue.side':'input','goldenValue.key':'third','goldenValue.type':'boolean','goldenValue.value':'true','goldenValue.confirm':'yes'}))life.setPending(key,value);await life.applySection('goldenValue');expect(calls[0].edit.patch.goldenCases[0].input.fields).toEqual({first:'a',second:2,third:true});life.setPending('goldenValue.key','second');life.setPending('goldenValue.type','text');life.setPending('goldenValue.value','2');expect((await life.applySection('goldenValue')).ok).toBe(false);expect(calls).toHaveLength(1);expect(life.state().pending['goldenValue.value']).toBe('2');life.setPending('goldenValue.side','expected');expect((await life.applySection('goldenValue')).ok).toBe(false);expect(calls).toHaveLength(1);
});

it('updates an existing nested array scalar and expected error without touching siblings',async()=>{
  const calls:{edit:{patch:{goldenCases:unknown[]}}}[]=[];const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{calls.push(JSON.parse(String(options.body)));return {ok:false,status:422,json:async()=>({ok:false})};});const example={name:'case',input:{fields:{nested:{values:[{x:1},{x:2}],keep:'yes'}},metadata:{source:'synthetic'}},expected:{error:'old'}};const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'},technical:{mappings:[{id:'map_11111111',fieldMappings:[],goldenCases:[example]}]}}});for(const [key,value] of Object.entries({'goldenValue.mapping':'map_11111111','goldenValue.index':'0','goldenValue.side':'input','goldenValue.key':'/nested/values/1/x','goldenValue.type':'number','goldenValue.value':'3','goldenValue.confirm':'yes'}))life.setPending(key,value);await life.applySection('goldenValue');expect(calls[0].edit.patch.goldenCases[0]).toEqual({...example,input:{...example.input,fields:{nested:{values:[{x:1},{x:3}],keep:'yes'}}}});life.setPending('goldenValue.side','error');life.setPending('goldenValue.value','new');await life.applySection('goldenValue');expect(calls[1].edit.patch.goldenCases[0]).toEqual({...example,expected:{error:'new'}});
});
it.each(['/nested/__proto__/x','/nested/values/01','/nested/values/1000000','/nested/values/-','/nested/~2','/'+'x/'.repeat(33)+'z'])('refuses unsafe or nonexistent golden path %s',async path=>{
  const fetcher=jest.fn();const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'},technical:{mappings:[{id:'map_11111111',fieldMappings:[],goldenCases:[{name:'case',input:{fields:{nested:{values:[1,2]}},metadata:{}},expected:{error:'test'}}]}]}}});for(const [key,value] of Object.entries({'goldenValue.mapping':'map_11111111','goldenValue.index':'0','goldenValue.side':'input','goldenValue.key':path,'goldenValue.type':'number','goldenValue.value':'4','goldenValue.confirm':'yes'}))life.setPending(key,value);expect((await life.applySection('goldenValue')).ok).toBe(false);expect(fetcher).not.toHaveBeenCalled();expect(life.state().pending['goldenValue.key']).toBe(path);
});

it('requires explicit confirmation and supports escaped pointer names',async()=>{
  const calls:{edit:{patch:{goldenCases:unknown[]}}}[]=[];const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{calls.push(JSON.parse(String(options.body)));return {ok:false,status:422,json:async()=>({ok:false})};});const example={name:'case',input:{fields:{'a/b':{'~key':'old'}},metadata:{}},expected:{error:'test'}};const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'},technical:{mappings:[{id:'map_11111111',fieldMappings:[],goldenCases:[example]}]}}});for(const [key,value] of Object.entries({'goldenValue.mapping':'map_11111111','goldenValue.index':'0','goldenValue.side':'input','goldenValue.key':'/a~1b/~0key','goldenValue.type':'text','goldenValue.value':'new'}))life.setPending(key,value);expect((await life.applySection('goldenValue')).ok).toBe(false);expect(fetcher).not.toHaveBeenCalled();life.setPending('goldenValue.confirm','yes');await life.applySection('goldenValue');expect(calls[0].edit.patch.goldenCases[0]).toEqual({...example,input:{...example.input,fields:{'a/b':{'~key':'new'}}}});
});

it('keeps a reviewed import and draft when another client lacks its analysis guard',async()=>{
  const {createWorkbenchApi}=require('../../../../src/blueprint/workbench/api');const {SessionStore}=require('../../../../src/blueprint/workbench/sessions');const {syntheticEngagement}=require('../engagement/fixtures');const {defaultAuthoringDeps}=require('../../../../src/blueprint/engagement/authoring');const store=new SessionStore();const api=createWorkbenchApi({store,authoring:defaultAuthoringDeps,now:()=>new Date().toISOString(),runner:{run:async()=>{throw new Error('unexpected');},terminateFor:async()=>undefined}});const initial=await api.handle({method:'POST',path:'/api/workbench/sessions',body:{fileBase64:Buffer.from(JSON.stringify(syntheticEngagement())).toString('base64')}});const id=initial.body.session.sessionId;const session=await store.get(id,false);if(!session)throw new Error('missing');const fetcher=async(url:string,options:RequestInit)=>{const result=await api.handle({mutationEpoch:0,method:'POST',path:url,sessionId:id,body:JSON.parse(String(options.body))});return {ok:result.status<400,status:result.status,json:async()=>result.body};};const life=createLifecycle('launch',fetcher);life.activate(initial.body);life.setPending('title','Pending draft');const first=structuredClone(session.document);first.context.title='File one';expect((await life.analyzeImport(new Uint8Array(Buffer.from(JSON.stringify(first))))).ok).toBe(true);const second=structuredClone(session.document);second.context.title='File two';const before=structuredClone(session.document);expect((await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/import/analyze',sessionId:id,body:{fileBase64:Buffer.from(JSON.stringify(second)).toString('base64'),expectedSnapshot:initial.body.snapshot}})).status).toBe(409);expect(session.document).toEqual(before);expect(session.pendingImport?.document.context.title).toBe('File one');expect(life.state().pending.title).toBe('Pending draft');expect(life.state().conflict).toBe(false);
});

it('refuses mapping checks from a stale UI after same-revision replacement',async()=>{
  const {createWorkbenchApi}=require('../../../../src/blueprint/workbench/api');const {SessionStore}=require('../../../../src/blueprint/workbench/sessions');const {syntheticEngagement}=require('../engagement/fixtures');const {defaultAuthoringDeps}=require('../../../../src/blueprint/engagement/authoring');const {mappingDesignDigest}=require('../../../../src/blueprint/engagement/readiness');const {validateMappingSet}=require('../../../../src/domain/mapping/MappingContract');const store=new SessionStore();const runner={run:jest.fn(async (_id:string,operation:string,payload:{mappings?:{id:string;fieldMappings:unknown[];goldenCases:unknown[]}[]})=>operation==='validate_contract'?{ok:true,issues:[],reasons:[]}:Object.fromEntries(payload.mappings!.map(m=>{const checked=validateMappingSet(m.fieldMappings);return [m.id,{ok:true,issues:[],goldenPassed:m.goldenCases.length,goldenTotal:m.goldenCases.length,coveredDesignDigest:mappingDesignDigest({...m,fieldMappings:checked.ok?checked.mappings:m.fieldMappings})}];}))),terminateFor:async()=>undefined};const api=createWorkbenchApi({store,authoring:defaultAuthoringDeps,now:()=>new Date().toISOString(),runner});const doc=syntheticEngagement();doc.technical.objects[1].keyFields=['externalId'];const initial=await api.handle({method:'POST',path:'/api/workbench/sessions',body:{fileBase64:Buffer.from(JSON.stringify(doc)).toString('base64')}});const id=initial.body.session.sessionId;const session=await store.get(id,false);if(!session)throw new Error('missing');const fetcher=async(url:string,options:RequestInit)=>{const result=await api.handle({mutationEpoch:0,method:'POST',path:url,sessionId:id,body:JSON.parse(String(options.body))});return {ok:result.status<400,status:result.status,json:async()=>result.body};};const life=createLifecycle('launch',fetcher);life.activate(initial.body);const mappingId=session.document.technical.mappings[0].id;const replacement=structuredClone(session.document);replacement.technical.mappings[0].fieldMappings[0].targetField='newTarget';const analysis=await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/import/analyze',sessionId:id,body:{fileBase64:Buffer.from(JSON.stringify(replacement)).toString('base64'),expectedSnapshot:initial.body.snapshot}});expect(analysis.status).toBe(200);expect((await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/import/apply',sessionId:id,body:{mode:'replace',confirmUnsaved:true,analysisId:analysis.body.analysisId,expectedSnapshot:analysis.body.snapshot,expectedRelease:analysis.body.releaseGuard}})).status).toBe(200);expect(await life.testMappings([mappingId])).toMatchObject({ok:false,status:409});expect(runner.run).not.toHaveBeenCalled();expect(session.technicalChecks).toEqual({});expect(life.state().document.technical.mappings[0].fieldMappings[0].targetField).toBe('externalId');
});

it('does not silently adopt a same-revision replacement while renewing a session with pending edits',async()=>{
  const {createWorkbenchApi}=require('../../../../src/blueprint/workbench/api');const {SessionStore}=require('../../../../src/blueprint/workbench/sessions');const {syntheticEngagement}=require('../engagement/fixtures');const {defaultAuthoringDeps}=require('../../../../src/blueprint/engagement/authoring');const store=new SessionStore();const api=createWorkbenchApi({store,authoring:defaultAuthoringDeps,now:()=>new Date().toISOString(),runner:{run:async()=>{throw new Error('unexpected');},terminateFor:async()=>undefined}});const initial=await api.handle({method:'POST',path:'/api/workbench/sessions',body:{fileBase64:Buffer.from(JSON.stringify(syntheticEngagement())).toString('base64')}});const id=initial.body.session.sessionId;const session=await store.get(id,false);if(!session)throw new Error('missing');const fetcher=async(url:string,options:RequestInit)=>{const result=await api.handle({mutationEpoch:0,method:'POST',path:url,sessionId:id,body:JSON.parse(String(options.body))});return {ok:result.status<400,status:result.status,json:async()=>result.body};};const life=createLifecycle('launch',fetcher);life.activate(initial.body);life.setPending('title','Pending title');const replacement=structuredClone(session.document);replacement.context.title='Replacement title';const analysis=await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/import/analyze',sessionId:id,body:{fileBase64:Buffer.from(JSON.stringify(replacement)).toString('base64'),expectedSnapshot:initial.body.snapshot}});expect((await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/import/apply',sessionId:id,body:{mode:'replace',confirmUnsaved:true,analysisId:analysis.body.analysisId,expectedSnapshot:analysis.body.snapshot,expectedRelease:analysis.body.releaseGuard}})).status).toBe(200);expect(await life.keepWorking()).toMatchObject({ok:false,status:409});expect(life.state().document.context.title).toBe(initial.body.document.context.title);expect(life.state().pending.title).toBe('Pending title');expect(life.state().conflict).toBe(true);
});
it('clears only explicitly reviewed evidence using its full release guard', async () => {
  const requests:{url:string;body:Record<string,unknown>}[]=[]; const guard='d'.repeat(64); const review={technicalChecks:{synthetic:{ok:false,issues:['Review this finding']}},contractValidation:null,pendingImport:false,pendingSave:false};
  const life=createLifecycle('launch',async (url:string,options:RequestInit)=>{requests.push({url,body:JSON.parse(String(options.body))});return {ok:true,status:200,json:async()=>({ok:true,session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},releaseGuard:'e'.repeat(64),releaseReview:{technicalChecks:{},contractValidation:null,pendingImport:false,pendingSave:false},document:{context:{title:'A'}}})};});
  life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},releaseGuard:guard,releaseReview:review,document:{context:{title:'A'}}});
  expect(life.state().releaseReview).toEqual(review); expect(await life.clearEvidence()).toEqual({ok:true}); expect(requests[0]).toMatchObject({url:'/api/workbench/session/clear-evidence',body:{expectedRelease:guard}}); expect(life.state().releaseReview.technicalChecks).toEqual({});
});
it.each(['pendingSave','pendingImport'])('cancels reviewed %s with its exact ID and snapshot',async kind=>{
  const calls:{url:string;body:Record<string,unknown>}[]=[]; const snapshot={digest:'a'.repeat(64),generation:0}; const id='b'.repeat(64); const review={technicalChecks:{},contractValidation:null,pendingSave:kind==='pendingSave'?{saveId:id}:null,pendingImport:kind==='pendingImport'?{analysisId:id}:null};
  const life=createLifecycle('launch',async(url:string,options:RequestInit)=>{calls.push({url,body:JSON.parse(String(options.body))});return {ok:true,status:200,json:async()=>({ok:true,session:{sessionId:'a',revision:1,dirty:true},snapshot,releaseGuard:'d'.repeat(64),releaseReview:{technicalChecks:{},contractValidation:null,pendingSave:null,pendingImport:null},document:{context:{title:'A'}}})};});
  life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot,releaseGuard:'c'.repeat(64),releaseReview:review,document:{context:{title:'A'}}});
  expect(await life.cancelReviewedBlocker(kind)).toEqual({ok:true}); expect(calls[0]).toEqual(kind==='pendingSave'?{url:'/api/workbench/session/save',body:{cancel:true,saveId:id,expectedSnapshot:snapshot,expectedRelease:'c'.repeat(64)}}:{url:'/api/workbench/session/import/apply',body:{mode:'cancel',analysisId:id,expectedSnapshot:snapshot,expectedRelease:'c'.repeat(64)}});
});
it('treats release 409 as refusal and requires review before adopting changed session state',async()=>{
  const local={session:{sessionId:'a',revision:1,dirty:true},document:{context:{title:'Local'}},snapshot:{digest:'a'.repeat(64),generation:0},releaseGuard:'b'.repeat(64),releaseReview:{technicalChecks:{},contractValidation:null,pendingImport:null,pendingSave:null}};
  const changed={...local,document:{context:{title:'Server changed'}},releaseGuard:'c'.repeat(64)};
  const fetcher=jest.fn(async (url:string)=>url.endsWith('/release')?{ok:false,status:409,json:async()=>({ok:false,error:'session_changed'})}:{ok:true,status:200,json:async()=>({ok:true,...changed})});const life=createLifecycle('launch',fetcher);life.activate(local);life.setPending('title','Pending');
  expect(await life.discardSession()).toMatchObject({ok:false,refused:true});expect(life.state()).toMatchObject({releaseUncertain:false,document:{context:{title:'Local'}},pending:{title:'Pending'}});
  expect((await life.inspectSession()).ok).toBe(true);expect(life.state().releaseReviewCandidateText).toContain('Server changed');expect(life.state().document.context.title).toBe('Local');expect(life.adoptReleaseReview()).toBe(true);expect(life.state()).toMatchObject({document:{context:{title:'Server changed'}},pending:{title:'Pending'},releaseGuard:'c'.repeat(64)});
});
it('does not adopt a review after pending input changes',async()=>{
 const original={session:{sessionId:'a',revision:1,dirty:true},document:{context:{title:'Local'}},snapshot:{digest:'a'.repeat(64),generation:0},releaseGuard:'b'.repeat(64),releaseReview:{technicalChecks:{},contractValidation:null,pendingImport:null,pendingSave:null}};const life=createLifecycle('launch',async()=>({ok:true,status:200,json:async()=>({ok:true,...original,releaseGuard:'c'.repeat(64)})}));life.activate(original);expect((await life.inspectSession()).ok).toBe(true);life.setPending('title','New input');expect(life.adoptReleaseReview()).toBe(false);expect(life.state().pending.title).toBe('New input');
});
it('blocks adoption after an uncertain release outcome',async()=>{
 const data={session:{sessionId:'a',revision:1,dirty:true},document:{context:{title:'Local'}},snapshot:{digest:'a'.repeat(64),generation:0},releaseGuard:'b'.repeat(64),releaseReview:{technicalChecks:{},contractValidation:null,pendingImport:null,pendingSave:null}};const life=createLifecycle('launch',async(url:string)=>{if(url.endsWith('/release'))throw new Error('lost response');return {ok:true,status:200,json:async()=>({ok:true,...data,releaseGuard:'c'.repeat(64)})};});life.activate(data);life.setPending('title','Pending');expect((await life.discardSession()).ok).toBe(false);expect(life.state().releaseUncertain).toBe(true);await life.inspectSession();expect(life.adoptReleaseReview()).toBe(false);expect(life.state()).toMatchObject({releaseUncertain:true,pending:{title:'Pending'}});
});
it('sends the displayed full-state guard when the user discards',async()=>{
 let proof:Record<string,unknown>={};const life=createLifecycle('launch',async(_url:string,options:RequestInit)=>{proof=JSON.parse(String(options.body));return {ok:true,status:200,json:async()=>({ok:true,released:true})};});life.activate({session:{sessionId:'a',revision:1,dirty:true},document:{context:{title:'Synthetic'}},snapshot:{digest:'a'.repeat(64),generation:0},releaseGuard:'b'.repeat(64)});expect(await life.discardSession()).toEqual({ok:true});expect(proof).toEqual({expectedRelease:'b'.repeat(64)});
});
it('requires explicit reviewed confirmation before overwriting mapping evidence',async()=>{
 const requests:{body:Record<string,unknown>}[]=[];const guard='c'.repeat(64);const life=createLifecycle('launch',async(_url:string,options:RequestInit)=>{requests.push({body:JSON.parse(String(options.body))});return {ok:true,status:200,json:async()=>({ok:true,session:{sessionId:'a',revision:1,dirty:true},document:{context:{title:'Synthetic'}},snapshot:{digest:'a'.repeat(64),generation:0}})};});life.activate({session:{sessionId:'a',revision:1,dirty:true},document:{context:{title:'Synthetic'}},snapshot:{digest:'a'.repeat(64),generation:0},releaseGuard:guard,releaseReview:{technicalChecks:{mapping:{issues:['review']}},contractValidation:null,pendingImport:null,pendingSave:null}});
 expect(await life.testMappings(['mapping'])).toMatchObject({ok:false,needsEvidenceReview:true});expect(requests).toHaveLength(0);expect((await life.testMappings(['mapping'],{confirmEvidenceOverwrite:true})).ok).toBe(true);expect(requests[0].body).toMatchObject({expectedRelease:guard,confirmEvidenceOverwrite:true});
});
it('blocks adoption after an uncertain mutation without retrying it',async()=>{
 const original={session:{sessionId:'a',revision:1,dirty:true},document:{context:{title:'Local'}},snapshot:{digest:'a'.repeat(64),generation:0},releaseGuard:'b'.repeat(64),releaseReview:{technicalChecks:{},contractValidation:null,pendingImport:null,pendingSave:null}};let calls=0;const life=createLifecycle('launch',async(url:string)=>{calls++;if(url.endsWith('/edit'))throw new Error('lost response');return {ok:true,status:200,json:async()=>({ok:true,...original,document:{context:{title:'Server result'}},releaseGuard:'c'.repeat(64)})};});life.activate(original);life.setPending('title','Unsubmitted');expect((await life.editContext()).ok).toBe(false);expect(life.state().mutationUncertain).toBe(true);await life.inspectSession();expect(life.adoptReleaseReview()).toBe(false);expect(life.state()).toMatchObject({mutationUncertain:true,pending:{title:'Unsubmitted'},document:{context:{title:'Local'}}});expect(calls).toBe(2);
});
it('invalidates a pre-existing review when a later mutation has an unknown outcome',async()=>{
 const original={session:{sessionId:'a',revision:1,dirty:true},document:{context:{title:'Local'}},snapshot:{digest:'a'.repeat(64),generation:0},releaseGuard:'b'.repeat(64),releaseReview:{technicalChecks:{},contractValidation:null,pendingImport:null,pendingSave:null}};
 const life=createLifecycle('launch',async(url:string)=>{if(url.endsWith('/edit'))throw new Error('lost response');return {ok:true,status:200,json:async()=>({ok:true,...original})};});life.activate(original);life.setPending('title','Keep');await life.inspectSession();expect(life.state().releaseReviewCandidateText).not.toBe('');expect((await life.editContext()).ok).toBe(false);expect(life.adoptReleaseReview()).toBe(false);expect(life.state()).toMatchObject({mutationUncertain:true,pending:{title:'Keep'}});
});
it('cannot adopt an old review during or after a deferred mutation response is lost',async()=>{
 const original={session:{sessionId:'a',revision:1,dirty:true},document:{context:{title:'Local'}},snapshot:{digest:'a'.repeat(64),generation:0},releaseGuard:'b'.repeat(64),releaseReview:{technicalChecks:{},contractValidation:null,pendingImport:null,pendingSave:null}};
 let rejectRequest!:(reason:Error)=>void;const deferred=new Promise<never>((_resolve,reject)=>{rejectRequest=reject;});const life=createLifecycle('launch',async(url:string)=>url.endsWith('/edit')?deferred:{ok:true,status:200,json:async()=>({ok:true,...original})});life.activate(original);life.setPending('title','Keep');await life.inspectSession();const operation=life.editContext();expect(life.adoptReleaseReview()).toBe(false);rejectRequest(Error('response lost'));expect((await operation).ok).toBe(false);expect(life.adoptReleaseReview()).toBe(false);expect(life.state()).toMatchObject({mutationUncertain:true,pending:{title:'Keep'}});
});
it('keeps recovery blocked when a held edit arrives after inspection',async()=>{
 const {createWorkbenchApi}=require('../../../../src/blueprint/workbench/api');const {SessionStore}=require('../../../../src/blueprint/workbench/sessions');const {defaultAuthoringDeps}=require('../../../../src/blueprint/engagement/authoring');const api=createWorkbenchApi({store:new SessionStore(),authoring:defaultAuthoringDeps,now:()=>new Date().toISOString(),runner:{run:async()=>{},terminateFor:async()=>{}}});const initial=(await api.handle({method:'POST',path:'/api/workbench/sessions',body:{create:{title:'Original',customerRef:'Synthetic',profile:'business_only',responsibleStaffRole:'staff'}}})).body;const id=initial.session.sessionId;let held:unknown;const life=createLifecycle('launch',async(url:string,options:RequestInit)=>{if(url.endsWith('/edit')){held={method:'POST',path:url,sessionId:id,mutationEpoch:Number((options.headers as Record<string,string>)['X-Workbench-Epoch']),body:JSON.parse(String(options.body))};throw Error('delivery unknown');}const r=await api.handle({method:'GET',path:url,sessionId:id});return {ok:r.status===200,status:r.status,json:async()=>r.body};});life.activate(initial);life.setPending('title','Delayed edit');await life.editContext();await life.inspectSession();expect(life.adoptReleaseReview()).toBe(false);expect(await life.discardSession()).toEqual({ok:false,unsettled:true});expect((await api.handle(held)).status).toBe(200);expect(life.state()).toMatchObject({mutationUncertain:true,document:{context:{title:'Original'}},pending:{title:'Delayed edit'}});
});
it('marks a lost import cancellation uncertain and invalidates the prior review',async()=>{
 const original={session:{sessionId:'a',revision:1,dirty:true},document:{context:{title:'Local'}},snapshot:{digest:'a'.repeat(64),generation:0},releaseGuard:'b'.repeat(64),releaseReview:{technicalChecks:{},contractValidation:null,pendingImport:{analysisId:'c'.repeat(64)},pendingSave:null}};
 const life=createLifecycle('launch',async(url:string)=>{if(url.endsWith('/import/apply'))throw Error('lost cancellation response');return {ok:true,status:200,json:async()=>url.endsWith('/import/analyze')?{ok:true,...original,analysisId:'c'.repeat(64)}:{ok:true,...original}};});life.activate(original);await life.analyzeImport(new Uint8Array([1]));await life.inspectSession();expect(life.state().releaseReviewCandidateText).not.toBe('');expect((await life.applyImport('cancel')).ok).toBe(false);expect(life.state().mutationUncertain).toBe(true);expect(life.adoptReleaseReview()).toBe(false);
});
it('allows explicit discard of a confirmed expired current session and restores the parked session',async()=>{
 const old={session:{sessionId:'old',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},releaseGuard:'b'.repeat(64),document:{context:{title:'Old'}}};const child={session:{sessionId:'child',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},releaseGuard:'c'.repeat(64),document:{context:{title:'Child'}}};const life=createLifecycle('launch',async(url:string,options:RequestInit)=>url.endsWith('/release')?{ok:false,status:404,json:async()=>({ok:false,error:'unknown_session'})}:{ok:true,status:200,json:async()=>JSON.parse(String(options.body)).mode==='new_session'?{ok:true,...child}:{ok:true,...old,analysisId:'d'.repeat(64),comparison:null}});life.activate(old);await life.analyzeImport(new Uint8Array([1]));await life.applyImport('new_session');expect(life.state().parkedAvailable).toBe(true);expect(await life.discardSession()).toEqual({ok:true,alreadyGone:true});expect(life.state()).toMatchObject({session:{sessionId:'child'},releaseUncertain:false});
});
it('removes a session review when switching to a parked session',async()=>{
 const old={session:{sessionId:'old',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},releaseGuard:'b'.repeat(64),releaseReview:{technicalChecks:{},contractValidation:null,pendingImport:null,pendingSave:null},document:{context:{title:'Old'}}};const child={...old,session:{sessionId:'child',revision:1,dirty:true},document:{context:{title:'Child'}}};const life=createLifecycle('launch',async(url:string,options:RequestInit)=>{if(url.endsWith('/import/analyze'))return {ok:true,status:200,json:async()=>({ok:true,...old,analysisId:'d'.repeat(64),comparison:null})};if(url.endsWith('/import/apply'))return {ok:true,status:200,json:async()=>({ok:true,...child})};return {ok:true,status:200,json:async()=>({ok:true,...old})};});life.activate(old);await life.analyzeImport(new Uint8Array([1]));await life.applyImport('new_session');await life.inspectSession();expect(life.state().releaseReviewCandidateText).toContain('Old');expect(life.switchSession()).toBe(true);expect(life.state().releaseReviewCandidateText).toBe('');expect(life.adoptReleaseReview()).toBe(false);
});
it('retains the warning and blocks recovery for a possibly created session',async()=>{
 const old={session:{sessionId:'old',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},releaseGuard:'b'.repeat(64),releaseReview:{technicalChecks:{},contractValidation:null,pendingImport:null,pendingSave:null},document:{context:{title:'Old'}}};const life=createLifecycle('launch',async(url:string)=>{if(url.endsWith('/import/apply'))throw new Error('lost');return {ok:true,status:200,json:async()=>url.endsWith('/import/analyze')?{ok:true,...old,analysisId:'d'.repeat(64),comparison:null}:{ok:true,...old,releaseGuard:'c'.repeat(64)}};});life.activate(old);await life.analyzeImport(new Uint8Array([1]));await life.applyImport('new_session');expect(life.state()).toMatchObject({mutationUncertain:true,unlocatedSessionPossible:true});await life.inspectSession();expect(life.adoptReleaseReview()).toBe(false);expect(life.state()).toMatchObject({mutationUncertain:true,unlocatedSessionPossible:true});
});
it('refreshes only the guard when inspected full session state is unchanged',async()=>{
 const original={session:{sessionId:'a',revision:1,dirty:true},document:{context:{title:'Local'}},snapshot:{digest:'a'.repeat(64),generation:0},releaseGuard:'b'.repeat(64),releaseStateFingerprint:'d'.repeat(64),releaseReview:{technicalChecks:{},contractValidation:null,pendingImport:null,pendingSave:null}};let proof:Record<string,unknown>={};const life=createLifecycle('launch',async(url:string,options:RequestInit)=>{if(url.endsWith('/release')){proof=JSON.parse(String(options.body));return {ok:true,status:200,json:async()=>({ok:true,released:true})};}return {ok:true,status:200,json:async()=>({ok:true,...original,releaseGuard:'c'.repeat(64)})};});life.activate(original);life.setPending('title','Pending');await life.inspectSession();expect(life.state()).toMatchObject({document:{context:{title:'Local'}},pending:{title:'Pending'},releaseGuard:'c'.repeat(64)});expect((await life.discardSession()).ok).toBe(true);expect(proof.expectedRelease).toBe('c'.repeat(64));
});
it('blocks recovery of a lost save preparation even when inspection shows no candidate',async()=>{
 const {createWorkbenchApi}=require('../../../../src/blueprint/workbench/api');const {SessionStore}=require('../../../../src/blueprint/workbench/sessions');const {defaultAuthoringDeps}=require('../../../../src/blueprint/engagement/authoring');const api=createWorkbenchApi({store:new SessionStore(),authoring:defaultAuthoringDeps,now:()=>new Date().toISOString(),runner:{run:async()=>{},terminateFor:async()=>{}}});const initial=(await api.handle({method:'POST',path:'/api/workbench/sessions',body:{create:{title:'Synthetic',customerRef:'Synthetic',profile:'business_only',responsibleStaffRole:'staff'}}})).body;let calls=0;const life=createLifecycle('launch',async(url:string,options:RequestInit)=>{if(url.endsWith('/save')){calls++;throw new Error('request lost before delivery');}const result=await api.handle({method:'GET',path:url,sessionId:initial.session.sessionId});return {ok:result.status===200,status:result.status,json:async()=>result.body};});life.activate(initial);await life.prepareSave();expect(life.state().saveUncertain).toBe(true);life.setPending('title','Unsubmitted');await life.inspectSession();expect(life.state().releaseReviewCandidateText).toContain('saveOutcomeUncertain');expect(life.adoptReleaseReview()).toBe(false);expect(life.state()).toMatchObject({saveUncertain:true,pending:{title:'Unsubmitted'}});expect(calls).toBe(1);
});
it('preserves the local receipt after a lost save confirmation',async()=>{
 const {createWorkbenchApi}=require('../../../../src/blueprint/workbench/api');const {SessionStore}=require('../../../../src/blueprint/workbench/sessions');const {defaultAuthoringDeps}=require('../../../../src/blueprint/engagement/authoring');const store=new SessionStore();const api=createWorkbenchApi({store,authoring:defaultAuthoringDeps,now:()=>new Date().toISOString(),runner:{run:async()=>{},terminateFor:async()=>{}}});const initial=(await api.handle({method:'POST',path:'/api/workbench/sessions',body:{create:{title:'Synthetic',customerRef:'Synthetic',profile:'business_only',responsibleStaffRole:'staff'}}})).body;const id=initial.session.sessionId;let confirms=0;const life=createLifecycle('launch',async(url:string,options:RequestInit)=>{const input=options.body?JSON.parse(String(options.body)):undefined;const result=await api.handle({mutationEpoch:0,method:url.endsWith('/session')?'GET':'POST',path:url,sessionId:id,body:input});if(input?.confirm){confirms++;throw new Error('confirmation response lost');}return {ok:result.status===200,status:result.status,json:async()=>result.body};});life.activate(initial);expect((await life.prepareSave()).ok).toBe(true);expect((await life.confirmStored()).ok).toBe(false);life.setPending('title','Unsubmitted');await life.inspectSession();expect(life.state().releaseReviewCandidateText).toContain('localSaveReceipt');expect(life.adoptReleaseReview()).toBe(false);expect(life.state()).toMatchObject({mutationUncertain:true,pendingSave:true,pending:{title:'Unsubmitted'}});expect(life.discardStaleSaveReceipt()).toBe(false);expect((await store.get(id,false)).dirty).toBe(false);expect(confirms).toBe(1);
});
it('keeps a server save created by a lost preparation while recovery is blocked',async()=>{
 const {createWorkbenchApi}=require('../../../../src/blueprint/workbench/api');const {SessionStore}=require('../../../../src/blueprint/workbench/sessions');const {defaultAuthoringDeps}=require('../../../../src/blueprint/engagement/authoring');const store=new SessionStore();const api=createWorkbenchApi({store,authoring:defaultAuthoringDeps,now:()=>new Date().toISOString(),runner:{run:async()=>{},terminateFor:async()=>{}}});const initial=(await api.handle({method:'POST',path:'/api/workbench/sessions',body:{create:{title:'Synthetic',customerRef:'Synthetic',profile:'business_only',responsibleStaffRole:'staff'}}})).body;const id=initial.session.sessionId;let lost=true;const life=createLifecycle('launch',async(url:string,options:RequestInit)=>{const input=options.body?JSON.parse(String(options.body)):undefined;const result=await api.handle({mutationEpoch:0,method:url.endsWith('/session')?'GET':'POST',path:url,sessionId:id,body:input});if(url.endsWith('/save') && !input?.cancel && lost){lost=false;throw new Error('prepared response lost');}return {ok:result.status===200,status:result.status,json:async()=>result.body};});life.activate(initial);expect((await life.prepareSave()).ok).toBe(false);life.setPending('title','Keep this');await life.inspectSession();expect(life.state().releaseReviewCandidateText).toContain('pendingSave');expect(life.adoptReleaseReview()).toBe(false);expect(life.state().saveUncertain).toBe(true);expect((await life.cancelReviewedBlocker('pendingSave')).ok).toBe(false);expect(life.state()).toMatchObject({saveUncertain:true,pending:{title:'Keep this'}});expect((await store.get(id,false)).dirty).toBe(true);
});
it('cannot discard the local receipt while it still identifies the server pending save',async()=>{
 const receipt={revision:1,digest:'a'.repeat(64),saveId:'c'.repeat(64)};const life=createLifecycle('launch',async()=>({ok:true,status:200,json:async()=>({ok:true,session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},releaseGuard:'b'.repeat(64),releaseReview:{technicalChecks:{},contractValidation:null,pendingSave:receipt,pendingImport:null},document:{context:{title:'A'}},file:{...receipt,name:'a.json',bytes:'data'}})}));life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}});expect((await life.prepareSave()).ok).toBe(true);expect(life.discardStaleSaveReceipt()).toBe(false);expect(life.state().pendingSave).toBe(true);
});
it('discarding a stale local receipt does not cancel a different server save',async()=>{
 const {createWorkbenchApi}=require('../../../../src/blueprint/workbench/api');const {SessionStore}=require('../../../../src/blueprint/workbench/sessions');const {defaultAuthoringDeps}=require('../../../../src/blueprint/engagement/authoring');const api=createWorkbenchApi({store:new SessionStore(),authoring:defaultAuthoringDeps,now:()=>new Date().toISOString(),runner:{run:async()=>{},terminateFor:async()=>{}}});const initial=(await api.handle({method:'POST',path:'/api/workbench/sessions',body:{create:{title:'Synthetic',customerRef:'Synthetic',profile:'business_only',responsibleStaffRole:'staff'}}})).body;const id=initial.session.sessionId;const fetcher=async(url:string,options:RequestInit)=>{const input=options.body?JSON.parse(String(options.body)):undefined;const result=await api.handle({mutationEpoch:0,method:url.endsWith('/session')?'GET':'POST',path:url,sessionId:id,body:input});return {ok:result.status===200,status:result.status,json:async()=>result.body};};const life=createLifecycle('launch',fetcher);life.activate(initial);await life.prepareSave();const first=await api.handle({method:'GET',path:'/api/workbench/session',sessionId:id});const old=first.body.releaseReview.pendingSave;expect((await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/save',sessionId:id,body:{expectedSnapshot:first.body.snapshot,expectedRelease:first.body.releaseGuard,cancel:true,saveId:old.saveId}})).status).toBe(200);const fresh=await api.handle({method:'GET',path:'/api/workbench/session',sessionId:id});const other=await api.handle({mutationEpoch:0,method:'POST',path:'/api/workbench/session/save',sessionId:id,body:{expectedSnapshot:fresh.body.snapshot}});expect(other.status).toBe(200);await life.inspectSession();expect(life.adoptReleaseReview()).toBe(true);expect(life.discardStaleSaveReceipt()).toBe(true);const after=await api.handle({method:'GET',path:'/api/workbench/session',sessionId:id});expect(after.body.releaseReview.pendingSave.saveId).toBe(other.body.file.saveId);expect(life.state().pendingSave).toBe(false);
});
it('does not claim cleanup completed when an unavailable session may still be reclaiming',async()=>{
 let finish!:(value:unknown)=>void;const life=createLifecycle('launch',(url:string)=>url.endsWith('/release')?Promise.resolve({ok:false,status:404,json:async()=>({ok:false,error:'unknown_session'})}):new Promise(resolve=>{finish=resolve;}));life.activate({session:{sessionId:'old',revision:1,dirty:false},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Old'}}});const creating=life.create({title:'Synthetic'});life.setPending('title','Keep');finish({ok:true,status:200,json:async()=>({ok:true,cleanupToken:'c'.repeat(64),session:{sessionId:'new',revision:1,dirty:true},document:{context:{title:'New'}}})});expect(await creating).toMatchObject({ok:false,stale:true});expect(life.state().cleanupPending).toBe(1);expect(await life.retryCleanup()).toBe(false);expect(life.state().cleanupPending).toBe(1);
});
it('keeps pending input editable and reviewed evidence clearable after an evidence-present refusal',async()=>{
 const state={session:{sessionId:'a',revision:1,dirty:true},document:{context:{title:'Local'}},snapshot:{digest:'a'.repeat(64),generation:0},releaseGuard:'b'.repeat(64),releaseReview:{technicalChecks:{m:{issues:['Review']}},contractValidation:null,pendingImport:null,pendingSave:null}};const life=createLifecycle('launch',async(url:string)=>url.endsWith('/edit')?{ok:false,status:409,json:async()=>({ok:false,error:'evidence_present'})}:{ok:true,status:200,json:async()=>({ok:true,...state,releaseReview:{technicalChecks:{},contractValidation:null,pendingImport:null,pendingSave:null}})});life.activate(state);life.setPending('title','Pending');expect(await life.editContext()).toMatchObject({ok:false,evidencePresent:true});expect(life.state()).toMatchObject({conflict:false,pending:{title:'Pending'}});expect((await life.clearEvidence()).ok).toBe(true);expect(life.state().pending.title).toBe('Pending');
});
it('refreshes the guard after a non-mutating evidence refusal and permits explicit clear',async()=>{
 const {createWorkbenchApi}=require('../../../../src/blueprint/workbench/api');const {SessionStore}=require('../../../../src/blueprint/workbench/sessions');const {defaultAuthoringDeps}=require('../../../../src/blueprint/engagement/authoring');const store=new SessionStore();const api=createWorkbenchApi({store,authoring:defaultAuthoringDeps,now:()=>new Date().toISOString(),runner:{run:async()=>{},terminateFor:async()=>{}}});const created=await api.handle({method:'POST',path:'/api/workbench/sessions',body:{create:{title:'Synthetic',customerRef:'Synthetic',profile:'business_only',responsibleStaffRole:'staff'}}});const id=created.body.session.sessionId;const session=await store.get(id,false);session.technicalChecks.m={ok:false,issues:['Synthetic'],goldenPassed:0,goldenTotal:1,coveredDesignDigest:'0'.repeat(64)};const viewed=await api.handle({method:'GET',path:'/api/workbench/session',sessionId:id});const life=createLifecycle('launch',async(url:string,options:RequestInit)=>{const result=await api.handle({mutationEpoch:0,method:'POST',path:url,sessionId:id,body:JSON.parse(String(options.body))});return {ok:result.status===200,status:result.status,json:async()=>result.body};});life.activate(viewed.body);life.setPending('title','Keep');expect(await life.editContext()).toMatchObject({ok:false,evidencePresent:true});expect(life.state().conflict).toBe(false);expect((await life.clearEvidence()).ok).toBe(true);expect(life.state().pending.title).toBe('Keep');expect(session.technicalChecks).toEqual({});
});
it('recovers an unchanged stale guard after an intervening operation without adopting server data',async()=>{
 const {createWorkbenchApi}=require('../../../../src/blueprint/workbench/api');const {SessionStore}=require('../../../../src/blueprint/workbench/sessions');const {defaultAuthoringDeps}=require('../../../../src/blueprint/engagement/authoring');const {syntheticEngagement}=require('../engagement/fixtures');const {mappingDesignDigest}=require('../../../../src/blueprint/engagement/readiness');const {validateMappingSet}=require('../../../../src/domain/mapping/MappingContract');const store=new SessionStore();const runner={terminateFor:async()=>{},run:async(_id:string,op:string,payload:{mappings?:{id:string;fieldMappings:unknown[];goldenCases:unknown[]}[]})=>op==='validate_contract'?{ok:true,issues:[],reasons:[]} : Object.fromEntries(payload.mappings!.map(m=>{const checked=validateMappingSet(m.fieldMappings);return [m.id,{ok:true,issues:[],goldenPassed:m.goldenCases.length,goldenTotal:m.goldenCases.length,coveredDesignDigest:mappingDesignDigest({...m,fieldMappings:checked.ok?checked.mappings:m.fieldMappings})}];}))};const api=createWorkbenchApi({store,runner,authoring:defaultAuthoringDeps,now:()=>new Date().toISOString()});const initial=await api.handle({method:'POST',path:'/api/workbench/sessions',body:{fileBase64:Buffer.from(JSON.stringify(syntheticEngagement())).toString('base64')}});const id=initial.body.session.sessionId;const session=await store.get(id,false);session.document.technical.objects[1].keyFields=['externalId'];const mapId=session.document.technical.mappings[0].id;session.technicalChecks[mapId]={ok:false,issues:['Reviewed'],goldenPassed:0,goldenTotal:1,coveredDesignDigest:'0'.repeat(64)};const viewed=await api.handle({method:'GET',path:'/api/workbench/session',sessionId:id});const life=createLifecycle('launch',async(url:string,options:RequestInit)=>{const result=await api.handle({mutationEpoch:0,method:'POST',path:url,sessionId:id,body:JSON.parse(String(options.body))});return {ok:result.status===200,status:result.status,json:async()=>result.body};});life.activate(viewed.body);await api.handle({method:'GET',path:'/api/workbench/session',sessionId:id});expect(await life.testMappings([mapId],{confirmEvidenceOverwrite:true})).toMatchObject({ok:false,needsEvidenceReview:true});expect(life.state().conflict).toBe(false);expect((await life.testMappings([mapId],{confirmEvidenceOverwrite:true})).ok).toBe(true);
});
it('preserves local import analysis after an uncertain applied replacement',async()=>{
 const {createWorkbenchApi}=require('../../../../src/blueprint/workbench/api');const {SessionStore}=require('../../../../src/blueprint/workbench/sessions');const {defaultAuthoringDeps}=require('../../../../src/blueprint/engagement/authoring');const {syntheticEngagement}=require('../engagement/fixtures');const api=createWorkbenchApi({store:new SessionStore(),authoring:defaultAuthoringDeps,now:()=>new Date().toISOString(),runner:{run:async()=>{},terminateFor:async()=>{}}});const created=await api.handle({method:'POST',path:'/api/workbench/sessions',body:{create:{title:'Old',customerRef:'Synthetic',profile:'business_only',responsibleStaffRole:'staff'}}});const id=created.body.session.sessionId;let applies=0;const life=createLifecycle('launch',async(url:string,options:RequestInit)=>{const input=options.body?JSON.parse(String(options.body)):undefined;const result=await api.handle({mutationEpoch:0,method:url.endsWith('/session')?'GET':'POST',path:url,sessionId:id,body:input});if(url.endsWith('/import/apply')&&input.mode==='replace'){applies++;throw Error('lost response');}return {ok:result.status===200,status:result.status,json:async()=>result.body};});life.activate(created.body);const imported=syntheticEngagement();imported.context.title='Replacement';expect((await life.analyzeImport(new TextEncoder().encode(JSON.stringify(imported)))).ok).toBe(true);expect((await life.applyImport('replace',{discard:true})).ok).toBe(false);life.setPending('title','Keep');await life.inspectSession();expect(life.state().releaseReviewCandidateText).toContain('localImportAnalysis');expect(life.adoptReleaseReview()).toBe(false);expect(life.state()).toMatchObject({mutationUncertain:true,pending:{title:'Keep'},document:{context:{title:'Old'}}});expect(life.discardStaleImportResult()).toBe(false);expect(applies).toBe(1);
});
it('does not refresh a stale guard or adopt unseen evidence after a refused check',async()=>{
 const {createWorkbenchApi}=require('../../../../src/blueprint/workbench/api');const {SessionStore}=require('../../../../src/blueprint/workbench/sessions');const {defaultAuthoringDeps}=require('../../../../src/blueprint/engagement/authoring');const {syntheticEngagement}=require('../engagement/fixtures');const store=new SessionStore();let ran=0;const api=createWorkbenchApi({store,runner:{terminateFor:async()=>{},run:async()=>{ran++;return {};}},authoring:defaultAuthoringDeps,now:()=>new Date().toISOString()});const initial=await api.handle({method:'POST',path:'/api/workbench/sessions',body:{fileBase64:Buffer.from(JSON.stringify(syntheticEngagement())).toString('base64')}});const id=initial.body.session.sessionId;const session=await store.get(id,false);const mapId=session.document.technical.mappings[0].id;session.technicalChecks[mapId]={ok:false,issues:['Old'],goldenPassed:0,goldenTotal:1,coveredDesignDigest:'0'.repeat(64)};const viewed=await api.handle({method:'GET',path:'/api/workbench/session',sessionId:id});const life=createLifecycle('launch',async(url:string,options:RequestInit)=>{const result=await api.handle({mutationEpoch:0,method:'POST',path:url,sessionId:id,body:JSON.parse(String(options.body))});return {ok:result.status===200,status:result.status,json:async()=>result.body};});life.activate(viewed.body);session.technicalChecks[mapId].issues.push('Unseen');const result=await life.testMappings([mapId],{confirmEvidenceOverwrite:true});expect(result.status).toBe(409);expect(life.state()).toMatchObject({conflict:true,releaseGuard:viewed.body.releaseGuard});expect(life.state().releaseReview.technicalChecks[mapId].issues).toEqual(['Old']);expect(session.technicalChecks[mapId].issues).toEqual(['Old','Unseen']);expect(ran).toBe(0);
});
it('keeps the reviewed clear guard after a rejected import that changed no state',async()=>{
 const {createWorkbenchApi}=require('../../../../src/blueprint/workbench/api');const {SessionStore}=require('../../../../src/blueprint/workbench/sessions');const {defaultAuthoringDeps}=require('../../../../src/blueprint/engagement/authoring');const store=new SessionStore();const api=createWorkbenchApi({store,authoring:defaultAuthoringDeps,now:()=>new Date().toISOString(),runner:{run:async()=>{},terminateFor:async()=>{}}});const created=await api.handle({method:'POST',path:'/api/workbench/sessions',body:{create:{title:'Synthetic',customerRef:'Synthetic',profile:'business_only',responsibleStaffRole:'staff'}}});const id=created.body.session.sessionId;const session=await store.get(id,false);session.technicalChecks.m={ok:false,issues:['Synthetic'],goldenPassed:0,goldenTotal:1,coveredDesignDigest:'0'.repeat(64)};const viewed=await api.handle({method:'GET',path:'/api/workbench/session',sessionId:id});const life=createLifecycle('launch',async(url:string,options:RequestInit)=>{const result=await api.handle({mutationEpoch:0,method:'POST',path:url,sessionId:id,body:JSON.parse(String(options.body))});return {ok:result.status===200,status:result.status,json:async()=>result.body};});life.activate(viewed.body);expect((await life.analyzeImport(new TextEncoder().encode('invalid'))).status).toBe(422);expect((await life.clearEvidence()).ok).toBe(true);expect(session.technicalChecks).toEqual({});
});
it('refreshes the guard after a rejected package without exposing guard in the package response',async()=>{
 const {createWorkbenchApi}=require('../../../../src/blueprint/workbench/api');const {SessionStore}=require('../../../../src/blueprint/workbench/sessions');const {defaultAuthoringDeps}=require('../../../../src/blueprint/engagement/authoring');const store=new SessionStore();const api=createWorkbenchApi({store,authoring:defaultAuthoringDeps,now:()=>new Date().toISOString(),runner:{run:async()=>{},terminateFor:async()=>{}}});const created=await api.handle({method:'POST',path:'/api/workbench/sessions',body:{create:{title:'Synthetic',customerRef:'Synthetic',profile:'business_only',responsibleStaffRole:'staff'}}});const id=created.body.session.sessionId;const session=await store.get(id,false);session.technicalChecks.m={ok:false,issues:['Synthetic'],goldenPassed:0,goldenTotal:1,coveredDesignDigest:'0'.repeat(64)};const viewed=await api.handle({method:'GET',path:'/api/workbench/session',sessionId:id});let packageBody:unknown;const life=createLifecycle('launch',async(url:string,options:RequestInit)=>{const result=await api.handle({mutationEpoch:0,method:url.endsWith('/session')?'GET':'POST',path:url,sessionId:id,body:options.body?JSON.parse(String(options.body)):undefined});if(url.endsWith('/packages'))packageBody=result.body;return {ok:result.status===200,status:result.status,json:async()=>result.body};});life.activate(viewed.body);expect((await life.generatePackage('missing','internal_full')).ok).toBe(false);expect(packageBody).not.toHaveProperty('releaseGuard');expect((await life.clearEvidence()).ok).toBe(true);expect(session.technicalChecks).toEqual({});
});
it('requires explicit confirmation and a full-state guard before replacing analysis',async()=>{
 const requests:{url:string;body:Record<string,unknown>}[]=[];const first={ok:true,session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},releaseGuard:'c'.repeat(64),releaseReview:{pendingImport:{analysisId:'b'.repeat(64)}},document:{context:{title:'A'}},analysisId:'b'.repeat(64),comparison:null};const life=createLifecycle('launch',async(url:string,options:RequestInit)=>{requests.push({url,body:JSON.parse(String(options.body))});return {ok:true,status:200,json:async()=>first};});life.activate(first);life.setPending('title','Keep');expect((await life.analyzeImport(new Uint8Array([1]))).ok).toBe(true);expect(await life.analyzeImport(new Uint8Array([2]))).toMatchObject({ok:false,needsDiscard:true});expect(requests).toHaveLength(1);expect((await life.analyzeImport(new Uint8Array([2]),{discard:true})).ok).toBe(true);expect(requests[1].body).toMatchObject({priorAnalysisId:'b'.repeat(64),expectedRelease:'c'.repeat(64),confirmReplaceAnalysis:true});expect(life.state()).toMatchObject({pending:{title:'Keep'},importResult:{analysisId:'b'.repeat(64)}});
});
it('requires all pages of a large exact review before adopting changed server state',async()=>{
 const review={technicalChecks:{m:{issues:['x'.repeat(120000)]}},contractValidation:null,pendingImport:null,pendingSave:null};const initial={session:{sessionId:'a',revision:1,dirty:true},document:{context:{title:'Local'}},snapshot:{digest:'a'.repeat(64),generation:0},releaseGuard:'b'.repeat(64),releaseStateFingerprint:'d'.repeat(64),releaseReview:review};const server={...initial,document:{context:{title:'Server'}},releaseGuard:'c'.repeat(64)};const life=createLifecycle('launch',async()=>({ok:true,status:200,json:async()=>({ok:true,...server})}));life.activate(initial);expect(life.state().releaseReviewIsLarge).toBe(true);expect((await life.clearEvidence()).ok).toBe(false);await life.inspectSession();const candidate=life.largeReviewPayload();const text=JSON.stringify(candidate.view,null,2);expect(text).toContain('Server');expect(text).not.toContain('launch');expect(life.startLargeReview(candidate.ticket,text,2)).toBe(true);expect((await life.adoptLargeReview()).ok).toBe(false);expect(life.visitLargeReviewPage(candidate.ticket,1)).toBe(true);expect((await life.adoptLargeReview()).ok).toBe(true);expect(life.state().releaseReviewAcknowledged).toBe(true);
});
it('invalidates an incomplete large review on local pending change',async()=>{
 const original={session:{sessionId:'a',revision:1,dirty:true},document:{context:{title:'Local'}},snapshot:{digest:'a'.repeat(64),generation:0},releaseGuard:'b'.repeat(64),releaseReview:{technicalChecks:{m:{issues:['x'.repeat(120000)]}},contractValidation:null,pendingImport:null,pendingSave:null}};const life=createLifecycle('launch',async()=>({ok:true,status:200,json:async()=>({ok:true,...original})}));life.activate(original);await life.inspectSession();const candidate=life.largeReviewPayload();life.setPending('title','Keep');expect(life.startLargeReview(candidate.ticket,JSON.stringify(candidate.view),1)).toBe(false);expect(life.adoptReleaseReview()).toBe(false);expect(life.state().pending.title).toBe('Keep');
});
it('blocks sensitive large-state actions until every page is reviewed',async()=>{
 const fetcher=jest.fn();const initial={session:{sessionId:'a',revision:1,dirty:true},document:{context:{title:'Local'}},snapshot:{digest:'a'.repeat(64),generation:0},releaseGuard:'b'.repeat(64),releaseReview:{technicalChecks:{m:{issues:['x'.repeat(120000)]}},contractValidation:null,pendingImport:null,pendingSave:null}};const life=createLifecycle('launch',fetcher);life.activate(initial);life.setPending('title','Keep');expect(life.discardPending()).toBe(false);expect((await life.discardSession()).ok).toBe(false);expect((await life.clearEvidence()).ok).toBe(false);expect((await life.testMappings(['m'],{confirmEvidenceOverwrite:true})).ok).toBe(false);expect(fetcher).not.toHaveBeenCalled();expect(life.state().pending.title).toBe('Keep');
});
it('fails closed on canceled review or credential-bearing review text',async()=>{
 const token='d'.repeat(64);const original={session:{sessionId:'a',revision:1,dirty:true},document:{context:{title:'Local'}},snapshot:{digest:'a'.repeat(64),generation:0},releaseGuard:'b'.repeat(64),releaseReview:{technicalChecks:{m:{issues:['x'.repeat(120000)]}},contractValidation:null,pendingImport:null,pendingSave:null}};const life=createLifecycle(token,async()=>({ok:true,status:200,json:async()=>({ok:true,...original})}));life.activate(original);await life.inspectSession();const first=life.largeReviewPayload();const text=JSON.stringify(first.view,null,2);const pages=Math.ceil(text.length/(64*1024));expect(life.startLargeReview(first.ticket,text+token,Math.ceil((text.length+token.length)/(64*1024)))).toBe(false);expect(life.cancelLargeReview(first.ticket)).toBe(true);expect(life.startLargeReview(first.ticket,text,pages)).toBe(false);expect(life.adoptReleaseReview()).toBe(false);
});
it('keeps supplementary Unicode intact at a review page boundary',async()=>{
 const original={session:{sessionId:'a',revision:1,dirty:true},document:{context:{title:'Local'}},snapshot:{digest:'a'.repeat(64),generation:0},releaseGuard:'b'.repeat(64),releaseReview:{technicalChecks:{m:{issues:['x'.repeat(120000)]}},contractValidation:null,pendingImport:null,pendingSave:null}};const life=createLifecycle('launch',async()=>({ok:true,status:200,json:async()=>({ok:true,...original})}));life.activate(original);await life.inspectSession();const candidate=life.largeReviewPayload();const text='x'.repeat(65535)+'😀'+'x'.repeat(10);expect(life.startLargeReview(candidate.ticket,text)).toBe(true);expect(life.largeReviewPage(candidate.ticket,0)).toBe('x'.repeat(65535));expect(life.visitLargeReviewPage(candidate.ticket,1)).toBe(true);expect(life.largeReviewPage(candidate.ticket,1)).toBe('😀'+'x'.repeat(10));
});
it('refuses adoption of a fully paged large review if server state changed',async()=>{
 const review={technicalChecks:{m:{issues:['x'.repeat(120000)]}},contractValidation:null,pendingImport:null,pendingSave:null};const original={session:{sessionId:'a',revision:1,dirty:true},document:{context:{title:'Local'}},snapshot:{digest:'a'.repeat(64),generation:0},releaseGuard:'b'.repeat(64),releaseStateFingerprint:'d'.repeat(64),releaseReview:review};let calls=0;const life=createLifecycle('launch',async()=>({ok:true,status:200,json:async()=>({ok:true,...original,releaseStateFingerprint:++calls===1?'d'.repeat(64):'e'.repeat(64),releaseGuard:'c'.repeat(64)})}));life.activate(original);life.setPending('title','Keep');await life.inspectSession();const candidate=life.largeReviewPayload();const text=JSON.stringify(candidate.view,null,2);expect(life.startLargeReview(candidate.ticket,text)).toBe(true);for(let i=1;i<life.state().largeReviewPages;i++)expect(life.visitLargeReviewPage(candidate.ticket,i)).toBe(true);expect(await life.adoptLargeReview()).toMatchObject({ok:false,changed:true});expect(life.state()).toMatchObject({document:{context:{title:'Local'}},pending:{title:'Keep'}});
});
it('invalidates large review preparation when switching to another session',async()=>{
 const old={session:{sessionId:'old',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},releaseGuard:'b'.repeat(64),releaseReview:{technicalChecks:{},contractValidation:null,pendingImport:null,pendingSave:null},document:{context:{title:'Old'}}};const child={...old,session:{sessionId:'child',revision:1,dirty:true},document:{context:{title:'x'.repeat(120000)}}};const life=createLifecycle('launch',async(url:string,options:RequestInit)=>{if(url.endsWith('/import/analyze'))return {ok:true,status:200,json:async()=>({ok:true,...old,analysisId:'d'.repeat(64),comparison:null})};if(url.endsWith('/import/apply'))return {ok:true,status:200,json:async()=>({ok:true,...child})};return {ok:true,status:200,json:async()=>({ok:true,...child})};});life.activate(old);await life.analyzeImport(new Uint8Array([1]));await life.applyImport('new_session');expect(life.switchSession()).toBe(true);await life.inspectSession();const review=life.largeReviewPayload();expect(review).not.toBeNull();expect(life.switchSession()).toBe(true);expect(life.startLargeReview(review.ticket,JSON.stringify(review.view))).toBe(false);expect((await life.adoptLargeReview()).ok).toBe(false);expect(life.state().document.context.title).toBe('Old');
});
it('invalidates a completed large review when local pending input changes',async()=>{
 const review={technicalChecks:{m:{issues:['x'.repeat(120000)]}},contractValidation:null,pendingImport:null,pendingSave:null};const original={session:{sessionId:'a',revision:1,dirty:true},document:{context:{title:'Local'}},snapshot:{digest:'a'.repeat(64),generation:0},releaseGuard:'b'.repeat(64),releaseStateFingerprint:'d'.repeat(64),releaseReview:review};let calls=0;const life=createLifecycle('launch',async()=>{calls++;return {ok:true,status:200,json:async()=>({ok:true,...original,releaseGuard:'c'.repeat(64)})};});life.activate(original);await life.inspectSession();const candidate=life.largeReviewPayload();const text=JSON.stringify(candidate.view,null,2);expect(life.startLargeReview(candidate.ticket,text)).toBe(true);for(let i=1;i<life.state().largeReviewPages;i++)expect(life.visitLargeReviewPage(candidate.ticket,i)).toBe(true);expect((await life.adoptLargeReview()).ok).toBe(true);expect(life.state().releaseReviewAcknowledged).toBe(true);life.setPending('title','New input');expect(life.state().releaseReviewAcknowledged).toBe(false);expect((await life.clearEvidence()).ok).toBe(false);expect(life.discardPending()).toBe(false);expect(life.state().pending.title).toBe('New input');expect(calls).toBe(2);
});
it('does not permit skipping review pages or adopting an incomplete review',async()=>{
 const original={session:{sessionId:'a',revision:1,dirty:true},document:{context:{title:'Local'}},snapshot:{digest:'a'.repeat(64),generation:0},releaseGuard:'b'.repeat(64),releaseStateFingerprint:'d'.repeat(64),releaseReview:{technicalChecks:{m:{issues:['x'.repeat(200000)]}},contractValidation:null,pendingImport:null,pendingSave:null}};const life=createLifecycle('launch',async()=>({ok:true,status:200,json:async()=>({ok:true,...original})}));life.activate(original);await life.inspectSession();const item=life.largeReviewPayload();const text=JSON.stringify(item.view);expect(life.startLargeReview(item.ticket,text)).toBe(true);expect(life.state().largeReviewPages).toBeGreaterThan(2);expect(life.visitLargeReviewPage(item.ticket,2)).toBe(false);expect((await life.adoptLargeReview()).ok).toBe(false);expect(life.state().document.context.title).toBe('Local');
});
it('allows explicit discard of a confirmed missing large session and restores parked input',async()=>{
 const old={session:{sessionId:'old',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},releaseGuard:'b'.repeat(64),document:{context:{title:'Old'}}};const child={...old,session:{sessionId:'child',revision:1,dirty:true},document:{context:{title:'x'.repeat(120000)}},releaseReview:{technicalChecks:{},contractValidation:null,pendingImport:null,pendingSave:null}};const life=createLifecycle('launch',async(url:string,options:RequestInit)=>{if(url.endsWith('/import/analyze'))return {ok:true,status:200,json:async()=>({ok:true,...old,analysisId:'d'.repeat(64),comparison:null})};if(url.endsWith('/import/apply'))return {ok:true,status:200,json:async()=>({ok:true,...child})};return {ok:false,status:404,json:async()=>({ok:false,error:'unknown_session'})};});life.activate(old);life.setPending('title','Parked input');await life.analyzeImport(new Uint8Array([1]));await life.applyImport('new_session');expect(life.switchSession()).toBe(true);expect((await life.inspectSession()).status).toBe(404);expect(await life.discardSession()).toEqual({ok:true,alreadyGone:true});expect(life.state()).toMatchObject({session:{sessionId:'old'},pending:{title:'Parked input'}});
});
it('keeps large input when an inspection failure does not prove the session missing',async()=>{
 const large={session:{sessionId:'large',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},releaseGuard:'b'.repeat(64),document:{context:{title:'x'.repeat(120000)}},releaseReview:{technicalChecks:{},contractValidation:null,pendingImport:null,pendingSave:null}};
 let error='unknown_session';let status=404;let calls=0;
 const life=createLifecycle('launch',async()=>{calls++;return {ok:false,status,json:async()=>({ok:false,error})};});
 life.activate(large);life.setPending('title','Keep this');await life.inspectSession();error='temporary_failure';status=503;await life.inspectSession();
 expect(await life.discardSession()).toEqual({ok:false,needsFullReview:true});expect(calls).toBe(2);expect(life.state().pending.title).toBe('Keep this');
});

it('edits inline lookup entries without losing nested values or hidden mappings',async()=>{
  let edit:unknown;const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{edit=JSON.parse(String(options.body)).edit;return {ok:false,status:409,json:async()=>({ok:false})};});const row={sourceField:'kind',targetField:'out',transformationType:'lookup',isRequired:true,transformationConfig:{type:'lookup',lookupTable:' { "a" : "old", "nested": {"keep":[1,2]} } ',mappings:{shadow:'preserved'},defaultValue:'keep'}};const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'},technical:{mappings:[{id:'map_11111111',fieldMappings:[row],goldenCases:[]}]}}});for(const [key,value] of Object.entries({'configEdit.mapping':'map_11111111','configEdit.index':'0','configEdit.mode':'lookup','configEdit.lookup':'a=new','configEdit.rewrite':'yes'}))life.setPending(key,value);expect(await life.applySection('configEdit')).toMatchObject({ok:false,status:409});expect(edit).toMatchObject({patch:{fieldMappings:[{transformationConfig:{lookupTable:'{"a":"new","nested":{"keep":[1,2]}}',mappings:{shadow:'preserved'},defaultValue:'keep'}}]}});expect(life.state().pending['configEdit.lookup']).toBe('a=new');
});

it('keeps the exact inline lookup representation when no entries change',async()=>{
  let edit:unknown;const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{edit=JSON.parse(String(options.body)).edit;return {ok:false,status:422,json:async()=>({ok:false})};});const raw=' { "a" : "old", "array": [1, 2] } ';const row={sourceField:'kind',targetField:'out',transformationType:'lookup',isRequired:true,transformationConfig:{type:'lookup',lookupTable:raw,mappings:{shadow:'keep'},defaultValue:'keep'}};const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'},technical:{mappings:[{id:'map_11111111',fieldMappings:[row],goldenCases:[]}]}}});for(const [key,value] of Object.entries({'configEdit.mapping':'map_11111111','configEdit.index':'0','configEdit.mode':'lookup','configEdit.lookup':''}))life.setPending(key,value);await life.applySection('configEdit');expect(edit).toEqual({op:'update_record',type:'mapping',id:'map_11111111',patch:{fieldMappings:[row]}});
});
it.each([
  ['duplicate','{"a":"x","\\u0061":"y"}','a=new','yes'],
  ['nested prototype','{"a":"x","nested":{"\\u005f_proto__":"bad"}}','a=new','yes'],
  ['nested duplicate','{"a":"x","nested":{"b":1,"b":2}}','a=new','yes'],
  ['invalid JSON','{"a":"x",','a=new','yes'],
  ['nonfinite','{"a":"x","number":1e400}','a=new','yes'],
  ['negative zero','{"a":"x","number":-0}','a=new','yes'],
  ['unsafe integer','{"a":"x","nested":[9007199254740993]}','a=new','yes'],
  ['underflow','{"a":"x","nested":[1e-324]}','a=new','yes'],
  ['nested value','{"a":{"kept":true}}','a=new','yes'],
  ['unconfirmed','{"a":"x"}','a=new',''],
  ['forbidden input key','{"a":"x"}','__proto__=new','yes'],
])('refuses %s inline lookup rewrite without losing pending text',async(_label,raw,entries,confirm)=>{
  const fetcher=jest.fn();const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'},technical:{mappings:[{id:'map_11111111',fieldMappings:[{sourceField:'kind',targetField:'out',transformationType:'lookup',isRequired:true,transformationConfig:{type:'lookup',lookupTable:raw}}],goldenCases:[]}]}}});for(const [key,value] of Object.entries({'configEdit.mapping':'map_11111111','configEdit.index':'0','configEdit.mode':'lookup','configEdit.lookup':entries,'configEdit.rewrite':confirm}))life.setPending(key,value);expect((await life.applySection('configEdit')).ok).toBe(false);expect(fetcher).not.toHaveBeenCalled();expect(life.state().pending['configEdit.lookup']).toBe(entries);
});

it.each([
  ['add','/nested/items/2','text','new',{nested:{items:[1,2,'new'],keep:true}}],
  ['add','/nested/new','object','',{nested:{items:[1,2],keep:true,new:{}}}],
  ['remove','/nested/items/0','text','',{nested:{items:[2],keep:true}}],
  ['replace','/nested/keep','number','7',{nested:{items:[1,2],keep:7}}],
] as const)('applies confirmed nested golden %s without losing siblings',async(action,path,type,value,fields)=>{
  let edit:unknown;const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{edit=JSON.parse(String(options.body)).edit;return {ok:false,status:409,json:async()=>({ok:false})};});const original={name:'case',input:{fields:{nested:{items:[1,2],keep:true}},metadata:{kept:'yes'}},expected:{error:'test'}};const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'},technical:{mappings:[{id:'map_11111111',fieldMappings:[],goldenCases:[original]}]}}});for(const [key,val] of Object.entries({'goldenValue.mapping':'map_11111111','goldenValue.index':'0','goldenValue.side':'input','goldenValue.action':action,'goldenValue.key':path,'goldenValue.type':type,'goldenValue.value':value,'goldenValue.confirm':'yes'}))life.setPending(key,val);expect(await life.applySection('goldenValue')).toMatchObject({ok:false,status:409});expect(edit).toMatchObject({patch:{goldenCases:[{input:{fields,metadata:{kept:'yes'}},expected:{error:'test'}}]}});expect(life.state().pending['goldenValue.key']).toBe(path);
});

it.each([
 ['add','/nested/items/4','text','x'],['add','/nested/keep','text','x'],['add','/nested/__proto__','text','x'],['remove','/nested/items/01','text',''],['remove','/nested/missing','text',''],['replace','/nested/missing','text','x'],['replace','/nested/keep','number','9007199254740993'],['replace','/nested/keep','number','2.0000000000000001'],['replace','/nested/keep','number','1e-324'],['replace','/nested/keep','number','-0'],['add','/nested/items/2','object','unexpected'],
] as const)('refuses unsafe golden %s operation at %s',async(action,path,type,value)=>{
  const fetcher=jest.fn();const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'},technical:{mappings:[{id:'map_11111111',fieldMappings:[],goldenCases:[{name:'case',input:{fields:{nested:{items:[1,2],keep:true}},metadata:{}},expected:{error:'test'}}]}]}}});for(const [key,val] of Object.entries({'goldenValue.mapping':'map_11111111','goldenValue.index':'0','goldenValue.side':'input','goldenValue.action':action,'goldenValue.key':path,'goldenValue.type':type,'goldenValue.value':value,'goldenValue.confirm':'yes'}))life.setPending(key,val);expect((await life.applySection('goldenValue')).ok).toBe(false);expect(fetcher).not.toHaveBeenCalled();expect(life.state().pending['goldenValue.key']).toBe(path);
});
it('sends the reviewed snapshot on a nested golden replacement and retains input on a stale conflict',async()=>{
  let request:{expectedSnapshot:unknown}|undefined;const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{request=JSON.parse(String(options.body));return {ok:false,status:409,json:async()=>({ok:false,error:'session_changed'})};});const snapshot={digest:'a'.repeat(64),generation:3};const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot,document:{context:{title:'Synthetic'},technical:{mappings:[{id:'map_11111111',fieldMappings:[],goldenCases:[{name:'case',input:{fields:{nested:{value:'old'}},metadata:{keep:'yes'}},expected:{error:'test'}}]}]}}});for(const [key,val] of Object.entries({'goldenValue.mapping':'map_11111111','goldenValue.index':'0','goldenValue.side':'input','goldenValue.action':'replace','goldenValue.key':'/nested/value','goldenValue.type':'number','goldenValue.value':'7','goldenValue.confirm':'yes'}))life.setPending(key,val);expect(await life.applySection('goldenValue')).toMatchObject({ok:false,status:409});expect(request?.expectedSnapshot).toEqual(snapshot);expect(life.state().pending['goldenValue.value']).toBe('7');expect(life.state().document.technical.mappings[0].goldenCases[0].input.fields.nested.value).toBe('old');
});

it('reports a stale pending save before asking for a new download',async()=>{
  const fetcher=jest.fn(async(url:string,options:RequestInit)=>{const body=JSON.parse(String(options.body));if(url.endsWith('/edit'))return {ok:true,status:200,json:async()=>({ok:true,session:{sessionId:'a',revision:2,dirty:true},snapshot:{digest:'b'.repeat(64),generation:0},document:{context:{title:'Changed'}}})};return {ok:true,status:200,json:async()=>({ok:true,session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Old'}},file:{name:'file',bytes:'data',revision:1,digest:'a'.repeat(64),saveId:'c'.repeat(64)}})};});const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Old'}}});expect((await life.prepareSave()).ok).toBe(true);life.setPending('title','Changed');expect((await life.editContext()).ok).toBe(true);expect(await life.confirmStored()).toMatchObject({ok:false,savePending:true});expect(await life.prepareSave()).toMatchObject({ok:false,savePending:true});
});
it.each([['save_too_large','save'],['contract_validation_unavailable_too_large','mapping']])('exposes actionable size result %s without losing draft',async(code,action)=>{
  const fetcher=jest.fn(async()=>({ok:false,status:action==='save'?422:413,json:async()=>({ok:false,error:code})}));const life=createLifecycle('launch',fetcher);life.activate({session:{sessionId:'a',revision:1,dirty:true},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'Synthetic'}}});const result=action==='save'?await life.prepareSave():await life.testMappings(['map_00000001']);expect(result).toMatchObject({ok:false,tooLarge:true});expect(life.state().document.context.title).toBe('Synthetic');
});

it('tracks the parked session warning independently of the current session',async()=>{
  let now=0;const fetcher=jest.fn(async (_url:string,options:RequestInit)=>{const req=JSON.parse(String(options.body));return {ok:true,status:200,json:async()=>req.mode==='new_session'?{ok:true,session:{sessionId:'b',revision:1,dirty:true,warnInMs:1000},snapshot:{digest:'b'.repeat(64),generation:0},document:{context:{title:'B'}}}:{ok:true,session:{sessionId:'a',revision:1,dirty:true,warnInMs:5000},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}},analysisId:'c'.repeat(64),comparison:null}};});const life=createLifecycle('launch',fetcher,()=>now);life.activate({session:{sessionId:'a',revision:1,dirty:true,warnInMs:5000},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'A'}}});expect((await life.analyzeImport(new Uint8Array([123,125]))).ok).toBe(true);expect((await life.applyImport('new_session')).ok).toBe(true);now=1200;expect(life.state()).toMatchObject({warningInMs:3800,parkedWarningInMs:0});
});

it('openExample and openFile post to /api/workbench/sessions and recordAcceptance refuses missing audience without posting', async () => {
  const requests: Array<{ path: string; body: unknown }> = [];
  const fetcher = jest.fn(async (url: string, options: RequestInit) => {
    requests.push({ path: url, body: JSON.parse(String(options.body)) });
    return {
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        session: { sessionId: 'sess-example', revision: 1, dirty: false },
        snapshot: { digest: 'a'.repeat(64), generation: 0 },
        document: { context: { title: 'Northwind' } },
      }),
    };
  });
  const life = createLifecycle('launch', fetcher);
  expect(await life.openExample('northwind')).toMatchObject({ ok: true });
  expect(requests[0]).toEqual({ path: '/api/workbench/sessions', body: { example: 'northwind' } });

  const life2 = createLifecycle('launch', fetcher);
  expect(await life2.openFile(new TextEncoder().encode('{"ok":true}'))).toMatchObject({ ok: true });
  expect(requests[1]).toEqual({ path: '/api/workbench/sessions', body: { fileBase64: Buffer.from('{"ok":true}').toString('base64') } });

  const warnFetcher = jest.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      ok: true,
      session: { sessionId: 'sess-warn', revision: 1, dirty: true },
      snapshot: { digest: 'b'.repeat(64), generation: 0 },
      document: { context: { title: 'Warned' } },
      report: { findings: [], warnings: ['Imported acceptance history preserved with warning'] },
    }),
  }));
  const life3 = createLifecycle('launch', warnFetcher);
  expect(await life3.openFile(new TextEncoder().encode('{"ok":true}'))).toEqual({
    ok: true,
    warnings: ['Imported acceptance history preserved with warning'],
  });

  const callsBeforeAcceptance = fetcher.mock.calls.length;
  for (const [key, value] of Object.entries({
    'acceptance.baselineId': 'bl_00000001',
    'acceptance.actorRole': 'sponsor',
    'acceptance.actorRef': 'synthetic',
    'acceptance.sourceRef': 'meeting',
  })) {
    life.setPending(key, value);
  }
  expect(await life.recordAcceptance()).toEqual({ ok: false });
  expect(fetcher.mock.calls.length).toBe(callsBeforeAcceptance);
});

it('PR 1B lifecycle preserves section dry-run receipts across identical setPending writes and rejects incomplete section builds cleanly', async () => {
  const { createLifecycle } = require('../../../../src/blueprint/workbench/ui/lifecycle.js');
  const sentBodies: any[] = [];
  const fetcher = jest.fn(async (url: string, init?: { body?: string }) => {
    const parsed = init?.body ? JSON.parse(init.body) : {};
    if (url === '/api/workbench/sessions') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          session: { sessionId: 'b'.repeat(64), revision: 1, dirty: false },
          mutationEpoch: 0,
          snapshot: { digest: 'c'.repeat(64), generation: 0 },
          evidenceDigest: 'e'.repeat(64),
          document: { context: { title: 'Order sync' }, scope: { outcomes: [] }, technical: {}, delivery: {}, discovery: {}, history: { baselines: [], acceptances: [] }, decisions: [], capabilities: [], evidence: [], links: [], attachments: [] },
        }),
      };
    }
    if (url.endsWith('/readiness/dry-run')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          mutationEpoch: 0,
          snapshot: { digest: 'c'.repeat(64), generation: 0 },
          replacementGeneration: 0,
          evidenceDigest: 'e'.repeat(64),
          dryRunDigest: 'f'.repeat(64),
          beforeReadiness: { stages: {} },
          afterReadiness: { stages: {} },
          cleared: [],
          added: [],
          blockers: [],
          pendingSave: false,
          pendingImport: false,
        }),
      };
    }
    sentBodies.push(parsed);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        session: { sessionId: 'b'.repeat(64), revision: 2, dirty: true },
        mutationEpoch: 0,
        snapshot: { digest: '1'.repeat(64), generation: 0 },
        document: { context: { title: 'Order sync' }, scope: { outcomes: [{ id: 'out_1', statement: 'Cut latency' }] }, technical: {}, delivery: {}, discovery: {}, history: { baselines: [], acceptances: [] }, decisions: [], capabilities: [], evidence: [], links: [], attachments: [] },
      }),
    };
  });
  const life = createLifecycle('launch', fetcher);
  expect((await life.openExample('northwind')).ok).toBe(true);

  // Incomplete section build returns { ok: false } instead of throwing TypeError.
  life.setPending('deliverableRole.id', 'del_1');
  expect(await life.previewReadinessDryRun('deliverableRole')).toEqual({ ok: false, error: 'incomplete_edit' });
  expect(await life.applySection('deliverableRole')).toEqual({ ok: false });

  // Section preview receipt survives re-setting identical pending values on submit.
  life.setPending('outcome.statement', 'Cut latency');
  const dry = await life.previewReadinessDryRun('outcome');
  expect(dry.ok).toBe(true);
  life.setPending('outcome.statement', 'Cut latency');
  const applied = await life.applySection('outcome');
  expect(applied.ok).toBe(true);
  expect(sentBodies[0]).toMatchObject({
    expectedEvidenceDigest: 'e'.repeat(64),
    expectedDryRunDigest: 'f'.repeat(64),
  });
});

test('PR 1B previewReadinessDryRun works before confirm/rewrite and survives confirm submission', async () => {
  const sentBodies: any[] = [];
  const doc = {
    context: { title: 'Order sync' }, scope: {}, discovery: {}, delivery: {},
    technical: {
      mappings: [{
        id: 'map_1', status: 'active', sourceObjectId: 'obj_src', targetObjectId: 'obj_dst',
        fieldMappings: [{
          sourceField: 'src', targetField: 'dst', transformationType: 'lookup', isRequired: true,
          transformationConfig: { type: 'lookup', lookupTable: '{"A":"1","nested":{"keep":2}}' },
        }],
        goldenCases: [{ name: 'case_1', input: { fields: { src: 'A' }, metadata: {} }, expected: { fields: { dst: '1' } } }],
      }],
    },
    history: { baselines: [], acceptances: [] }, decisions: [], capabilities: [], evidence: [], links: [], attachments: [],
  };
  const fetcher = jest.fn(async (url: string, init?: { body?: string }) => {
    const parsed = init?.body ? JSON.parse(init.body) : undefined;
    if (url.endsWith('/sessions')) {
      return {
        ok: true, status: 200,
        json: async () => ({
          ok: true,
          session: { sessionId: 'b'.repeat(64), revision: 1, dirty: false },
          mutationEpoch: 0,
          snapshot: { digest: 'c'.repeat(64), generation: 0 },
          document: doc,
        }),
      };
    }
    if (url.endsWith('/readiness/dry-run')) {
      return {
        ok: true, status: 200,
        json: async () => ({
          ok: true, mutationEpoch: 0, snapshot: { digest: 'c'.repeat(64), generation: 0 },
          replacementGeneration: 0, evidenceDigest: 'e'.repeat(64), dryRunDigest: 'f'.repeat(64),
          beforeReadiness: { stages: {} }, afterReadiness: { stages: {} }, cleared: [], added: [], blockers: [],
          pendingSave: false, pendingImport: false,
        }),
      };
    }
    sentBodies.push(parsed);
    return {
      ok: true, status: 200,
      json: async () => ({
        ok: true, session: { sessionId: 'b'.repeat(64), revision: 2, dirty: true },
        mutationEpoch: 0, snapshot: { digest: 'c'.repeat(64), generation: 0 }, document: doc,
      }),
    };
  });
  const life = createLifecycle('launch', fetcher);
  expect((await life.openExample('northwind')).ok).toBe(true);

  life.setPending('goldenValue.mapping', 'map_1');
  life.setPending('goldenValue.index', '0');
  life.setPending('goldenValue.side', 'expected');
  life.setPending('goldenValue.action', 'set');
  life.setPending('goldenValue.key', 'dst');
  life.setPending('goldenValue.type', 'text');
  life.setPending('goldenValue.value', '2');
  expect((await life.previewReadinessDryRun('goldenValue')).ok).toBe(true);
  life.setPending('goldenValue.confirm', 'yes');
  expect((await life.applySection('goldenValue')).ok).toBe(true);
  expect(sentBodies[0]).toMatchObject({ expectedEvidenceDigest: 'e'.repeat(64), expectedDryRunDigest: 'f'.repeat(64) });

  life.setPending('configEdit.mapping', 'map_1');
  life.setPending('configEdit.index', '0');
  life.setPending('configEdit.mode', 'lookup');
  life.setPending('configEdit.lookup', 'A=9');
  expect((await life.previewReadinessDryRun('configEdit')).ok).toBe(true);
  life.setPending('configEdit.rewrite', 'yes');
  expect((await life.applySection('configEdit')).ok).toBe(true);
  expect(sentBodies[1]).toMatchObject({ expectedEvidenceDigest: 'e'.repeat(64), expectedDryRunDigest: 'f'.repeat(64) });

  life.setPending('configEdit.mapping', 'map_1');
  life.setPending('configEdit.index', '0');
  life.setPending('configEdit.mode', 'direct');
  expect((await life.previewReadinessDryRun('configEdit')).ok).toBe(true);
  life.setPending('configEdit.confirm', 'yes');
  expect((await life.applySection('configEdit')).ok).toBe(true);
  expect(sentBodies[2]).toMatchObject({ expectedEvidenceDigest: 'e'.repeat(64), expectedDryRunDigest: 'f'.repeat(64) });
});

test('PR 1B in-flight previewReadinessDryRun rejects stale response when evidenceDigest changes via clearEvidence', async () => {
  const sentEdits: any[] = [];
  let resolveDryRun!: (val: any) => void;
  let currentEvidenceDigest = '1'.repeat(64);
  const doc = {
    context: { title: 'Order sync' }, scope: { outcomes: [] }, discovery: {}, delivery: {},
    technical: {}, history: { baselines: [], acceptances: [] }, decisions: [], capabilities: [], evidence: [], links: [], attachments: [],
  };
  const fetcher = jest.fn(async (url: string, init?: { body?: string }) => {
    const parsed = init?.body ? JSON.parse(init.body) : undefined;
    if (url.endsWith('/sessions')) {
      return {
        ok: true, status: 200,
        json: async () => ({
          ok: true,
          session: { sessionId: 'b'.repeat(64), revision: 1, dirty: false },
          mutationEpoch: 0,
          evidenceDigest: currentEvidenceDigest,
          snapshot: { digest: 'c'.repeat(64), generation: 0 },
          releaseGuard: 'a'.repeat(64),
          releaseReview: { technicalChecks: {}, contractValidation: { ok: true, issues: [], reasons: [] } },
          document: doc,
        }),
      };
    }
    if (url.endsWith('/session/clear-evidence')) {
      currentEvidenceDigest = '2'.repeat(64);
      return {
        ok: true, status: 200,
        json: async () => ({
          ok: true,
          session: { sessionId: 'b'.repeat(64), revision: 1, dirty: false },
          mutationEpoch: 0,
          evidenceDigest: currentEvidenceDigest,
          snapshot: { digest: 'c'.repeat(64), generation: 0 },
          releaseGuard: 'd'.repeat(64),
          releaseReview: { technicalChecks: {}, contractValidation: null },
          document: doc,
        }),
      };
    }
    if (url.endsWith('/readiness/dry-run')) {
      return new Promise(resolve => { resolveDryRun = resolve; });
    }
    sentEdits.push(parsed);
    return {
      ok: true, status: 200,
      json: async () => ({
        ok: true,
        session: { sessionId: 'b'.repeat(64), revision: 2, dirty: true },
        mutationEpoch: 0,
        evidenceDigest: currentEvidenceDigest,
        snapshot: { digest: 'c'.repeat(64), generation: 0 },
        document: doc,
      }),
    };
  });
  const life = createLifecycle('launch', fetcher);
  expect((await life.openExample('northwind')).ok).toBe(true);
  life.setPending('outcome.statement', 'Resilient outcome');
  const inflight = life.previewReadinessDryRun('outcome');
  expect((await life.clearEvidence()).ok).toBe(true);
  resolveDryRun({
    ok: true, status: 200,
    json: async () => ({
      ok: true, mutationEpoch: 0, snapshot: { digest: 'c'.repeat(64), generation: 0 },
      replacementGeneration: 0, evidenceDigest: '1'.repeat(64), dryRunDigest: 'f'.repeat(64),
      beforeReadiness: { stages: {} }, afterReadiness: { stages: {} }, cleared: [], added: [], blockers: [],
    }),
  });
  expect(await inflight).toEqual({ ok: false, stale: true });
  expect((await life.applySection('outcome')).ok).toBe(true);
  expect(sentEdits[0].expectedEvidenceDigest).toBeUndefined();
  expect(sentEdits[0].expectedDryRunDigest).toBeUndefined();
});

test('PR 1B editEvidence preserves untouched statement and metadata while supporting explicit field updates and clears', async () => {
  const sentEdits: any[] = [];
  const doc = {
    context: { title: 'Order sync' }, scope: { outcomes: [] }, discovery: {}, delivery: {},
    technical: {}, history: { baselines: [], acceptances: [] }, decisions: [], capabilities: [],
    evidence: [{
      id: 'ev_1',
      statement: 'Primary\r\nstatement',
      label: 'reported',
      sourceRef: 'line1\nline2',
      observedAt: '2026-01-01',
      environment: 'prod',
      limitations: 'lim1\r\nlim2',
    }],
    links: [], attachments: [],
  };
  const fetcher = jest.fn(async (url: string, init?: { body?: string }) => {
    const parsed = init?.body ? JSON.parse(init.body) : undefined;
    if (url.endsWith('/sessions')) {
      return {
        ok: true, status: 200,
        json: async () => ({
          ok: true,
          session: { sessionId: 'b'.repeat(64), revision: 1, dirty: false },
          mutationEpoch: 0,
          snapshot: { digest: 'c'.repeat(64), generation: 0 },
          document: doc,
        }),
      };
    }
    sentEdits.push(parsed.edit);
    return {
      ok: true, status: 200,
      json: async () => ({
        ok: true,
        session: { sessionId: 'b'.repeat(64), revision: 2, dirty: true },
        mutationEpoch: 0,
        snapshot: { digest: 'c'.repeat(64), generation: 0 },
        document: doc,
      }),
    };
  });
  const life = createLifecycle('launch', fetcher);
  expect((await life.openExample('northwind')).ok).toBe(true);
  life.setPending('editEvidence.id', 'ev_1');
  life.setPending('editEvidence.label', 'inferred');
  life.setPending('editEvidence.source', '');
  expect((await life.applySection('editEvidence')).ok).toBe(true);
  expect(sentEdits[0]).toEqual({
    op: 'update_record',
    type: 'evidence',
    id: 'ev_1',
    patch: { statement: 'Primary\r\nstatement', label: 'inferred' },
    clear: ['sourceRef'],
  });
});

test('PR 1B blocks Apply while matching dry-run preview is in flight, sends digests after preview settles, and does not block after newer input', async () => {
  const sentEdits: any[] = [];
  let resolveDryRun!: (val: any) => void;
  const doc = {
    context: { title: 'Order sync' }, scope: { outcomes: [] }, discovery: {}, delivery: {},
    technical: {}, history: { baselines: [], acceptances: [] }, decisions: [], capabilities: [], evidence: [], links: [], attachments: [],
  };
  const fetcher = jest.fn(async (url: string, init?: { body?: string }) => {
    const parsed = init?.body ? JSON.parse(init.body) : undefined;
    if (url.endsWith('/sessions')) {
      return {
        ok: true, status: 200,
        json: async () => ({
          ok: true,
          session: { sessionId: 'b'.repeat(64), revision: 1, dirty: false },
          mutationEpoch: 0,
          evidenceDigest: '1'.repeat(64),
          snapshot: { digest: 'c'.repeat(64), generation: 0 },
          document: doc,
        }),
      };
    }
    if (url.endsWith('/readiness/dry-run')) {
      return new Promise(resolve => { resolveDryRun = resolve; });
    }
    sentEdits.push(parsed);
    return {
      ok: true, status: 200,
      json: async () => ({
        ok: true,
        session: { sessionId: 'b'.repeat(64), revision: 2, dirty: true },
        mutationEpoch: 0,
        evidenceDigest: '1'.repeat(64),
        snapshot: { digest: 'c'.repeat(64), generation: 0 },
        document: doc,
      }),
    };
  });
  const life = createLifecycle('launch', fetcher);
  expect((await life.openExample('northwind')).ok).toBe(true);
  life.setPending('outcome.statement', 'First outcome');

  const firstPreview = life.previewReadinessDryRun('outcome');
  expect(await life.applySection('outcome')).toEqual({ ok: false, dryRunInFlight: true });
  expect(sentEdits).toHaveLength(0);

  resolveDryRun({
    ok: true, status: 200,
    json: async () => ({
      ok: true, mutationEpoch: 0, snapshot: { digest: 'c'.repeat(64), generation: 0 },
      replacementGeneration: 0, evidenceDigest: '1'.repeat(64), dryRunDigest: 'd'.repeat(64),
      beforeReadiness: { stages: {} }, afterReadiness: { stages: {} }, cleared: [], added: [], blockers: [],
    }),
  });
  expect((await firstPreview).ok).toBe(true);
  expect((await life.applySection('outcome')).ok).toBe(true);
  expect(sentEdits[0]).toMatchObject({ expectedEvidenceDigest: '1'.repeat(64), expectedDryRunDigest: 'd'.repeat(64) });

  // Newer typing abandons the in-flight dry run so Apply is not blocked by stale preview work.
  life.setPending('outcome.statement', 'Draft two');
  const abandonedPreview = life.previewReadinessDryRun('outcome');
  life.setPending('outcome.statement', 'Draft three');
  expect((await life.applySection('outcome')).ok).toBe(true);
  resolveDryRun({
    ok: true, status: 200,
    json: async () => ({
      ok: true, mutationEpoch: 0, snapshot: { digest: 'c'.repeat(64), generation: 0 },
      replacementGeneration: 0, evidenceDigest: '1'.repeat(64), dryRunDigest: 'e'.repeat(64),
      beforeReadiness: { stages: {} }, afterReadiness: { stages: {} }, cleared: [], added: [], blockers: [],
    }),
  });
  expect(await abandonedPreview).toEqual({ ok: false, stale: true });

  // Submitting unchanged blank defaults (advancing pendingVersion while producing identical built.edit) still blocks while matching dry-run is in flight.
  life.setPending('system.vendor', 'ERP');
  const sysPreview = life.previewReadinessDryRun('system');
  life.setPending('system.role', '');
  life.setPending('system.auth', '');
  expect(await life.applySection('system')).toEqual({ ok: false, dryRunInFlight: true });
  resolveDryRun({
    ok: true, status: 200,
    json: async () => ({
      ok: true, mutationEpoch: 0, snapshot: { digest: 'c'.repeat(64), generation: 0 },
      replacementGeneration: 0, evidenceDigest: '1'.repeat(64), dryRunDigest: 'f'.repeat(64),
      beforeReadiness: { stages: {} }, afterReadiness: { stages: {} }, cleared: [], added: [], blockers: [],
    }),
  });
  expect(await sysPreview).toEqual({ ok: true, mutationEpoch: 0, snapshot: { digest: 'c'.repeat(64), generation: 0 }, replacementGeneration: 0, evidenceDigest: '1'.repeat(64), dryRunDigest: 'f'.repeat(64), beforeReadiness: { stages: {} }, afterReadiness: { stages: {} }, cleared: [], added: [], blockers: [] });
  expect((await life.applySection('system')).ok).toBe(true);
  expect(sentEdits[sentEdits.length - 1]).toMatchObject({ expectedEvidenceDigest: '1'.repeat(64), expectedDryRunDigest: 'f'.repeat(64) });

  // Concurrent Outcome + System previews keep independent target guards and sequences.
  const dryRunQueue: Array<(v: any) => void> = [];
  const multiFetcher = jest.fn(async (url: string, init?: { body?: string }) => {
    const parsed = init?.body ? JSON.parse(init.body) : undefined;
    if (url.endsWith('/sessions')) {
      return {
        ok: true, status: 200,
        json: async () => ({
          ok: true,
          session: { sessionId: 'c'.repeat(64), revision: 1, dirty: false },
          mutationEpoch: 0,
          evidenceDigest: '2'.repeat(64),
          snapshot: { digest: 'd'.repeat(64), generation: 0 },
          document: doc,
        }),
      };
    }
    if (url.endsWith('/readiness/dry-run')) {
      return new Promise(resolve => { dryRunQueue.push(resolve); });
    }
    sentEdits.push(parsed);
    return {
      ok: true, status: 200,
      json: async () => ({
        ok: true,
        session: { sessionId: 'c'.repeat(64), revision: 2, dirty: true },
        mutationEpoch: 0,
        evidenceDigest: '2'.repeat(64),
        snapshot: { digest: 'd'.repeat(64), generation: 0 },
        document: doc,
      }),
    };
  });
  const concurrentLife = createLifecycle('launch', multiFetcher);
  expect((await concurrentLife.openExample('northwind')).ok).toBe(true);
  concurrentLife.setPending('outcome.statement', 'Concurrent outcome');
  concurrentLife.setPending('system.vendor', 'Concurrent ERP');
  const outcomePreview = concurrentLife.previewReadinessDryRun('outcome');
  const concurrentSysPreview = concurrentLife.previewReadinessDryRun('system');
  // System finishes while Outcome is still in flight -> Outcome apply must still wait!
  dryRunQueue[1]({
    ok: true, status: 200,
    json: async () => ({
      ok: true, mutationEpoch: 0, snapshot: { digest: 'd'.repeat(64), generation: 0 },
      replacementGeneration: 0, evidenceDigest: '2'.repeat(64), dryRunDigest: 'a'.repeat(64),
      beforeReadiness: { stages: {} }, afterReadiness: { stages: {} }, cleared: [], added: [], blockers: [],
    }),
  });
  expect((await concurrentSysPreview).ok).toBe(true);
  expect(await concurrentLife.applySection('outcome')).toEqual({ ok: false, dryRunInFlight: true });
  dryRunQueue[0]({
    ok: true, status: 200,
    json: async () => ({
      ok: true, mutationEpoch: 0, snapshot: { digest: 'd'.repeat(64), generation: 0 },
      replacementGeneration: 0, evidenceDigest: '2'.repeat(64), dryRunDigest: '9'.repeat(64),
      beforeReadiness: { stages: {} }, afterReadiness: { stages: {} }, cleared: [], added: [], blockers: [],
    }),
  });
  expect((await outcomePreview).ok).toBe(true);
  expect((await concurrentLife.applySection('outcome')).ok).toBe(true);
  expect(sentEdits[sentEdits.length - 1]).toMatchObject({ expectedEvidenceDigest: '2'.repeat(64), expectedDryRunDigest: '9'.repeat(64) });

  // Reverse order: both start at same pendingVersion, Outcome settles while System is in flight -> Outcome Apply succeeds unblocked!
  concurrentLife.setPending('outcome.statement', 'Reverse outcome');
  concurrentLife.setPending('system.vendor', 'Reverse ERP');
  const revOutcomePreview = concurrentLife.previewReadinessDryRun('outcome');
  const revSysPreview = concurrentLife.previewReadinessDryRun('system');
  dryRunQueue[2]({
    ok: true, status: 200,
    json: async () => ({
      ok: true, mutationEpoch: 0, snapshot: { digest: 'd'.repeat(64), generation: 0 },
      replacementGeneration: 0, evidenceDigest: '2'.repeat(64), dryRunDigest: '8'.repeat(64),
      beforeReadiness: { stages: {} }, afterReadiness: { stages: {} }, cleared: [], added: [], blockers: [],
    }),
  });
  expect((await revOutcomePreview).ok).toBe(true);
  expect((await concurrentLife.applySection('outcome')).ok).toBe(true);
  expect(sentEdits[sentEdits.length - 1]).toMatchObject({ expectedEvidenceDigest: '2'.repeat(64), expectedDryRunDigest: '8'.repeat(64) });
  dryRunQueue[3]({
    ok: true, status: 200,
    json: async () => ({
      ok: true, mutationEpoch: 0, snapshot: { digest: 'd'.repeat(64), generation: 0 },
      replacementGeneration: 0, evidenceDigest: '2'.repeat(64), dryRunDigest: '7'.repeat(64),
      beforeReadiness: { stages: {} }, afterReadiness: { stages: {} }, cleared: [], added: [], blockers: [],
    }),
  });
  // Committing outcome advances dryRunEpoch via setCurrent() and invalidates the pre-commit revSysPreview.
  expect(await revSysPreview).toEqual({ ok: false, stale: true });
});

test('PR 1B keepWorking unblocks Apply despite obsolete in-flight preview, and new_session import clears original preview guards and syncs evidenceDigest', async () => {
  const { createLifecycle } = require('../../../../src/blueprint/workbench/ui/lifecycle.js');
  const doc = {
    engagementId: 'eng_keep_working_apply',
    revision: { number: 1, savedAt: '2026-01-01T00:00:00.000Z' },
    context: { title: 'Order sync', customerRef: 'C1', responsibleStaffRole: 'Lead', purpose: 'Sync' },
    scope: { requirements: [], outcomes: [], inclusions: [], exclusions: [], options: [], assumptions: [], constraints: [], dependencies: [], risks: [], unknowns: [] },
    discovery: { questions: [], responses: [], contradictions: [], followUps: [], interviewNotes: '' },
    delivery: { deliverables: [], milestones: [], acceptanceCriteria: [], changeRequests: [] },
    technical: { systems: [], objects: [], ownership: [], transports: [], mappings: [], rules: [], securityRequirements: [] },
    history: { baselines: [], acceptances: [] },
    decisions: [], capabilities: [], evidence: [], links: [], attachments: [],
  };
  let resolveDryRun!: (v: unknown) => void;
  const sentEdits: any[] = [];
  const fetcher = jest.fn(async (url: string, init?: { body?: string }) => {
    const parsed = init?.body ? JSON.parse(init.body) : undefined;
    if (url.endsWith('/sessions') || url.endsWith('/keep-working')) {
      return {
        ok: true, status: 200,
        json: async () => ({
          ok: true,
          session: { sessionId: 'c'.repeat(64), revision: 1, dirty: false },
          mutationEpoch: 0,
          releaseGuard: '1'.repeat(64),
          releaseStateFingerprint: '2'.repeat(64),
          evidenceDigest: 'e'.repeat(64),
          snapshot: { digest: 'd'.repeat(64), generation: 0 },
          document: doc,
        }),
      };
    }
    if (url.endsWith('/readiness/dry-run')) {
      return new Promise(resolve => { resolveDryRun = resolve; });
    }
    if (url.endsWith('/import/analyze')) {
      return {
        ok: true, status: 200,
        json: async () => ({
          ok: true,
          analysisId: 'a'.repeat(64),
          session: { sessionId: 'c'.repeat(64), revision: 1, dirty: false },
          mutationEpoch: 0,
          releaseGuard: '3'.repeat(64),
          releaseStateFingerprint: 'f'.repeat(64),
          evidenceDigest: 'f'.repeat(64),
          snapshot: { digest: 'd'.repeat(64), generation: 0 },
          document: doc,
        }),
      };
    }
    if (url.endsWith('/import/apply')) {
      return {
        ok: true, status: 200,
        json: async () => ({
          ok: true,
          session: { sessionId: '9'.repeat(64), revision: 1, dirty: false },
          mutationEpoch: 0,
          releaseGuard: '8'.repeat(64),
          releaseStateFingerprint: '7'.repeat(64),
          evidenceDigest: '6'.repeat(64),
          snapshot: { digest: '5'.repeat(64), generation: 0 },
          sourceEvidenceDigest: 'e'.repeat(64),
          sourceReleaseGuard: '4'.repeat(64),
          sourceReleaseStateFingerprint: '2'.repeat(64),
          document: doc,
        }),
      };
    }
    sentEdits.push(parsed);
    return {
      ok: true, status: 200,
      json: async () => ({
        ok: true,
        session: { sessionId: 'c'.repeat(64), revision: 2, dirty: true },
        mutationEpoch: 0,
        releaseGuard: '5'.repeat(64),
        releaseStateFingerprint: '2'.repeat(64),
        evidenceDigest: 'e'.repeat(64),
        snapshot: { digest: '4'.repeat(64), generation: 0 },
        document: doc,
      }),
    };
  });
  const life = createLifecycle('launch', fetcher);
  expect((await life.openExample('northwind')).ok).toBe(true);
  life.setPending('system.vendor', 'Concurrent ERP');
  const inFlight = life.previewReadinessDryRun('system');
  expect((await life.keepWorking()).ok).toBe(true);
  // Apply must not be blocked by the obsolete preview invalidated by keepWorking().
  expect((await life.applySection('system')).ok).toBe(true);
  expect(sentEdits).toHaveLength(1);
  expect(sentEdits[0].expectedDryRunDigest).toBeUndefined();
  resolveDryRun({
    ok: true, status: 200,
    json: async () => ({
      ok: true, mutationEpoch: 0, snapshot: { digest: 'd'.repeat(64), generation: 0 },
      replacementGeneration: 0, evidenceDigest: 'e'.repeat(64), dryRunDigest: 'a'.repeat(64),
      beforeReadiness: { stages: {} }, afterReadiness: { stages: {} }, cleared: [], added: [], blockers: [],
    }),
  });
  expect(await inFlight).toEqual({ ok: false, stale: true });

  // Superseded preview must NOT block Apply once the newer matching preview finishes first.
  const supersededQueue: ((v: unknown) => void)[] = [];
  const baseFetch = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (url: string, init?: { body?: string }) => {
    if (url.endsWith('/readiness/dry-run')) return new Promise(resolve => { supersededQueue.push(resolve); });
    return baseFetch(url, init);
  });
  life.setPending('system.vendor', 'Superseded ERP');
  const pOld = life.previewReadinessDryRun('system');
  const pNew = life.previewReadinessDryRun('system');
  supersededQueue[1]({
    ok: true, status: 200,
    json: async () => ({
      ok: true, mutationEpoch: 0, snapshot: { digest: '4'.repeat(64), generation: 0 },
      replacementGeneration: 0, evidenceDigest: 'e'.repeat(64), dryRunDigest: '9'.repeat(64),
      beforeReadiness: { stages: {} }, afterReadiness: { stages: {} }, cleared: [], added: [], blockers: [],
    }),
  });
  expect((await pNew).ok).toBe(true);
  expect((await life.applySection('system')).ok).toBe(true);
  expect(sentEdits[1]).toMatchObject({ expectedEvidenceDigest: 'e'.repeat(64), expectedDryRunDigest: '9'.repeat(64) });
  supersededQueue[0]({
    ok: true, status: 200,
    json: async () => ({
      ok: true, mutationEpoch: 0, snapshot: { digest: '4'.repeat(64), generation: 0 },
      replacementGeneration: 0, evidenceDigest: 'e'.repeat(64), dryRunDigest: '8'.repeat(64),
      beforeReadiness: { stages: {} }, afterReadiness: { stages: {} }, cleared: [], added: [], blockers: [],
    }),
  });
  expect(await pOld).toEqual({ ok: false, stale: true });
  fetcher.mockImplementation(baseFetch);

  // Preview on original session -> analyze import (different fingerprint) -> apply as new_session clears dryRunChecked and updates sourceReleaseGuard + sourceReleaseStateFingerprint.
  life.setPending('outcome.statement', 'Outcome');
  const preImport = life.previewReadinessDryRun('outcome');
  resolveDryRun({
    ok: true, status: 200,
    json: async () => ({
      ok: true, mutationEpoch: 0, snapshot: { digest: '4'.repeat(64), generation: 0 },
      replacementGeneration: 0, evidenceDigest: 'e'.repeat(64), dryRunDigest: 'b'.repeat(64),
      beforeReadiness: { stages: {} }, afterReadiness: { stages: {} }, cleared: [], added: [], blockers: [],
    }),
  });
  expect((await preImport).ok).toBe(true);
  expect((await life.analyzeImport(new TextEncoder().encode('{}'))).ok).toBe(true);
  expect((await life.applyImport('new_session')).ok).toBe(true);
  expect(life.state().evidenceDigest).toBe('e'.repeat(64));
  expect(life.state().releaseGuard).toBe('4'.repeat(64));
  expect(life.state().releaseStateFingerprint).toBe('2'.repeat(64));
  expect((await life.applySection('outcome')).ok).toBe(true);
  expect(sentEdits[2].expectedDryRunDigest).toBeUndefined();
  expect(sentEdits[2].expectedEvidenceDigest).toBeUndefined();
});

describe('private delivery files', () => {
  const snapshot = { digest: 'a'.repeat(64), generation: 0 };
  const state = () => ({ session: { sessionId: 'a', revision: 3, dirty: true }, snapshot, document: { context: { title: 'A' }, history: { acceptances: [] } } });
  const issueFields = { baselineId: 'bl_00000001', zipBase64: 'AAAA', preparerRef: 'p', reviewerRef: 'r', reviewDate: '2026-12-10', deliveryRef: 'mail', previewReviewed: true };
  function open(answer: Record<string, unknown>, status = 200) {
    const sent: { url: string; body: Record<string, unknown> }[] = [];
    const fetcher = jest.fn(async (url: string, options: RequestInit) => {
      if (options.method === 'GET') return { ok: true, status: 200, json: async () => ({ ok: true, ...state() }) };
      sent.push({ url, body: JSON.parse(String(options.body)) });
      return { ok: status < 400, status, json: async () => answer };
    });
    const life = createLifecycle('launch', fetcher); life.activate(state());
    return { life, sent };
  }

  it('prepares an issue for the current revision and returns only the receipt', async () => {
    const { life, sent } = open({ ok: true, issueReceipt: '{"kind":"issue"}', delivery: { state: 'zip_checked', reasons: ['response_receipt_missing'] } });
    expect(await life.prepareIssue(issueFields)).toEqual({ ok: true, issueReceipt: '{"kind":"issue"}', delivery: { state: 'zip_checked', reasons: ['response_receipt_missing'] } });
    expect(sent).toEqual([{ url: '/api/workbench/session/delivery/issue', body: { expectedRevision: 3, expectedSnapshot: snapshot, ...issueFields } }]);
    expect(life.state().document).toEqual(state().document);
  });

  it('refuses every delivery action while input is unsaved', async () => {
    const { life, sent } = open({ ok: true });
    life.setPending('title', 'Edited');
    for (const action of [() => life.prepareIssue(issueFields), () => life.checkDelivery({ issueReceipt: '{}' }), () => life.rebuildResponseReceipt({}), () => life.clientBrief({ baselineId: 'bl_00000001' })]) expect(await action()).toEqual({ ok: false, needsEdits: true });
    expect(sent).toHaveLength(0);
  });

  it('passes a refusal through without marking the session as changed', async () => {
    const { life } = open({ ok: false, error: 'same_reviewer' }, 422);
    expect(await life.prepareIssue(issueFields)).toEqual({ ok: false, status: 422, error: 'same_reviewer' });
    expect(life.state()).toMatchObject({ conflict: false, mutationUncertain: false });
  });

  it.each([{ ok: true }, { ok: true, delivery: { state: 'approved', reasons: [] } }, { ok: true, delivery: { state: 'stale' } }])('does not trust a malformed check result %#', async answer => {
    const { life } = open(answer);
    expect(await life.checkDelivery({ issueReceipt: '{}' })).toEqual({ ok: false });
  });

  const brief = { html: '<p>a</p>', text: 'a', sha256: 'b'.repeat(64), baselineRef: 'x-0123456789ab', status: 'discussion_draft' };
  it('returns a client brief with the delivery check behind it', async () => {
    const answer = { ok: true, brief, delivery: { state: 'unverified', reasons: ['issue_receipt_missing'] } };
    const { life, sent } = open(answer);
    expect(await life.clientBrief({ baselineId: 'bl_00000001' })).toEqual(answer);
    expect(sent).toEqual([{ url: '/api/workbench/session/delivery/client-brief', body: { expectedRevision: 3, expectedSnapshot: snapshot, baselineId: 'bl_00000001' } }]);
  });
  it.each([{ brief: { ...brief, status: 'accepted' } }, { brief: { ...brief, html: 1 } }, { brief: undefined }, { brief, delivery: undefined }])('does not trust a malformed client brief %#', async over => {
    const { life } = open({ ok: true, brief, delivery: { state: 'unverified', reasons: [] }, ...over });
    expect(await life.clientBrief({ baselineId: 'bl_00000001' })).toEqual({ ok: false });
  });

  const estimate = { worksheet: { rows: [], subtotal: {} }, json: '{}', html: '<p>a</p>', text: 'a' };
  it('returns an estimate, and the row a refusal is about', async () => {
    const { life, sent } = open({ ok: true, estimate });
    expect(await life.estimate({ baselineId: 'bl_00000001', rows: [] })).toEqual({ ok: true, estimate });
    expect(sent[0].url).toBe('/api/workbench/session/delivery/estimate');
    expect(await open({ ok: false, error: 'range_reversed', key: 'mapping:mapping:map_1' }, 422).life.estimate({ baselineId: 'bl_00000001' })).toEqual({ ok: false, status: 422, error: 'range_reversed', key: 'mapping:mapping:map_1' });
    expect(await open({ ok: true, estimate: { ...estimate, worksheet: {} } }).life.estimate({ baselineId: 'bl_00000001' })).toEqual({ ok: false });
  });

  const pack = { status: 'draft', blockers: ['No issued package was checked.'], needsReview: 2, baselineRef: 'x-0123456789ab', zipBase64: 'AAAA', sha256: 'b'.repeat(64), text: 'a' };
  it('returns a delivery pack with the delivery check behind it', async () => {
    const answer = { ok: true, pack, delivery: { state: 'unverified', reasons: ['issue_receipt_missing'] } };
    const { life, sent } = open(answer);
    expect(await life.workItems({ baselineId: 'bl_00000001' })).toEqual(answer);
    expect(sent[0].url).toBe('/api/workbench/session/delivery/work-items');
  });
  it.each([{ pack: { ...pack, status: 'approved' } }, { pack: { ...pack, blockers: 'none' } }, { pack: { ...pack, zipBase64: undefined } }, { delivery: undefined }])('does not trust a malformed delivery pack %#', async over => {
    const { life } = open({ ok: true, pack, delivery: { state: 'unverified', reasons: [] }, ...over });
    expect(await life.workItems({ baselineId: 'bl_00000001' })).toEqual({ ok: false });
  });
  it('returns a change report', async () => {
    const impact = { beforeRef: 'x-0123456789ab', afterRef: 'x-0123456789ac', externalScopeChanged: true, html: '<p>a</p>', text: 'a', csv: 'a' };
    const { life, sent } = open({ ok: true, impact });
    expect(await life.changeImpact({ beforeId: 'bl_00000001', baselineId: 'bl_00000002' })).toEqual({ ok: true, impact });
    expect(sent[0].url).toBe('/api/workbench/session/delivery/impact');
    const { csv: _csv, ...withoutList } = impact; const csvProblem = { code: 'cell_control_character', key: 'revised-work.csv, row 2, title' };
    const compareWith = (value: object) => open({ ok: true, impact: value }).life.changeImpact({ beforeId: 'bl_00000001', baselineId: 'bl_00000002' });
    expect(await compareWith({ ...withoutList, csvProblem })).toEqual({ ok: true, impact: { ...withoutList, csvProblem } });
    for (const bad of [withoutList, { ...withoutList, csvProblem: {} }, { ...withoutList, csvProblem: { code: 'x', key: 1 } }]) expect(await compareWith(bad)).toEqual({ ok: false });
    expect(await open({ ok: true, impact: { ...impact, csv: 1 } }).life.changeImpact({ beforeId: 'bl_00000001', baselineId: 'bl_00000002' })).toEqual({ ok: false });
  });

  it('sends delivery evidence with a response and hands back the new receipt', async () => {
    const { life, sent } = open({ ok: true, ...state(), session: { sessionId: 'a', revision: 4, dirty: true }, responseReceipt: '{"kind":"response"}' });
    for (const [key, value] of Object.entries({ 'acceptance.baselineId': 'bl_00000001', 'acceptance.audience': 'external_review', 'acceptance.actorRole': 'sponsor', 'acceptance.actorRef': 'synthetic', 'acceptance.sourceRef': 'meeting', 'acceptance.disposition': 'accepted' })) life.setPending(key, value);
    const evidence = { issueReceipt: '{"kind":"issue"}', responseDate: '2026-12-11' };
    expect(await life.recordAcceptance({ kind: 'zip', zipBase64: 'AAAA' }, evidence)).toEqual({ ok: true, responseReceipt: '{"kind":"response"}' });
    expect(sent[0].body).toMatchObject({ deliveryEvidence: evidence, packageVerification: { kind: 'zip', zipBase64: 'AAAA' } });
  });
});

describe('intake preparation', () => {
  type Row = { id: string; status: string; questionId: string; text: string };
  const snapshot = (generation: number) => ({ digest: 'a'.repeat(64), generation });
  function open(options: { failOn?: string; existing?: Row[] } = {}) {
    let revision = 3; const questions: Row[] = [...(options.existing ?? [])]; const context: Record<string, string> = { title: 'A', currentProcess: '' };
    const body = () => ({ session: { sessionId: 'a', revision, dirty: true }, snapshot: snapshot(revision), document: { context: { ...context }, discovery: { questions: questions.map(row => ({ ...row })) }, history: { acceptances: [] } } });
    const edits: Record<string, unknown>[] = [];
    const fetcher = jest.fn(async (url: string, request: RequestInit) => {
      if (request.method === 'GET') return { ok: true, status: 200, json: async () => ({ ok: true, ...body() }) };
      const sent = JSON.parse(String(request.body));
      if (url.endsWith('/intake/preview')) return { ok: true, status: 200, json: async () => ({ ok: true, preview: { newQuestions: [] }, limits: {} }) };
      edits.push(sent.edit);
      if (options.failOn && sent.edit.record?.questionId === options.failOn) return { ok: false, status: 422, json: async () => ({ ok: false, error: 'rejected' }) };
      revision++;
      if (sent.edit.op === 'set_context') Object.assign(context, sent.edit.patch);
      else questions.push({ id: `q_${revision}`, status: 'active', questionId: sent.edit.record.questionId, text: sent.edit.record.text });
      return { ok: true, status: 200, json: async () => ({ ok: true, ...body() }) };
    });
    const life = createLifecycle('launch', fetcher); life.activate(body());
    return { life, edits, fetcher };
  }
  const rows = [{ path: 'goals', question: 'Goals?' }, { path: 'systems', question: 'Systems?' }, { path: 'risks', question: 'Risks?' }];

  it('applies the chosen context and questions one at a time through the ordinary edits', async () => {
    const { life, edits } = open();
    expect(await life.applyIntake({ context: { currentProcess: 'Orders' }, questions: rows.slice(0, 2) })).toEqual({ ok: true, applied: ['currentProcess', 'goals', 'systems'], skipped: [], remaining: [] });
    expect(edits).toEqual([
      { op: 'set_context', patch: { currentProcess: 'Orders' } },
      { op: 'add_record', type: 'question', record: { questionId: 'goals', text: 'Goals?', applicability: 'undecided' } },
      { op: 'add_record', type: 'question', record: { questionId: 'systems', text: 'Systems?', applicability: 'undecided' } },
    ]);
  });

  it('stops at the first refusal and names what is applied and what is left', async () => {
    const { life, edits } = open({ failOn: 'systems' });
    expect(await life.applyIntake({ questions: rows })).toMatchObject({ ok: false, applied: ['goals'], remaining: ['systems', 'risks'] });
    expect(edits).toHaveLength(2);
  });

  it('skips a path that the live draft already has, even when it is retired', async () => {
    const { life, edits } = open({ existing: [{ id: 'q_1', status: 'retired', questionId: 'goals', text: 'Old' }] });
    expect(await life.applyIntake({ questions: rows.slice(0, 2) })).toEqual({ ok: true, applied: ['systems'], skipped: ['goals'], remaining: [] });
    expect(edits).toHaveLength(1);
  });

  it('does nothing with unsaved input, an empty choice or an unknown context field', async () => {
    const { life, edits } = open();
    for (const choice of [{ questions: [] }, { context: { title: 'B' }, questions: [] }, { questions: [{ path: 'goals', question: ' ' }] }]) expect(await life.applyIntake(choice)).toMatchObject({ ok: false, applied: [] });
    life.setPending('title', 'Edited');
    expect(await life.applyIntake({ questions: rows })).toMatchObject({ ok: false, needsEdits: true, applied: [] });
    expect(await life.previewIntake('{}')).toEqual({ ok: false, needsEdits: true });
    expect(edits).toHaveLength(0);
  });
});

describe('decision list commands', () => {
  const snapshot = { digest: 'a'.repeat(64), generation: 0 };
  const state = () => ({ session: { sessionId: 'a', revision: 3, dirty: true }, snapshot, document: { context: { title: 'A' }, history: { acceptances: [] } } });
  function open(answer: Record<string, unknown>) {
    const sent: { url: string; body: Record<string, unknown> }[] = [];
    const life = createLifecycle('launch', jest.fn(async (url: string, options: RequestInit) => {
      if (options.method === 'GET') return { ok: true, status: 200, json: async () => ({ ok: true, ...state() }) };
      sent.push({ url, body: JSON.parse(String(options.body)) }); return { ok: true, status: 200, json: async () => answer };
    }));
    life.activate(state()); return { life, sent };
  }
  it('reads the list and the draft for the current revision', async () => {
    const list = { items: [{ key: 'question:q_1' }], dates: [], stale: false };
    const one = open({ ok: true, ...list });
    expect(await one.life.decisionQueue('{}')).toEqual({ ok: true, ...list });
    expect(one.sent).toEqual([{ url: '/api/workbench/session/agenda/queue', body: { expectedRevision: 3, expectedSnapshot: snapshot, agendaJson: '{}' } }]);
    const two = open({ ok: true, draft: { internal: 'INTERNAL', recipients: [] }, agendaJson: '{}' });
    expect(await two.life.draftAgenda({ dates: [], selections: [] })).toEqual({ ok: true, draft: { internal: 'INTERNAL', recipients: [] }, agendaJson: '{}' });
  });
  it('reads the resume summary and refuses a malformed one', async () => {
    const summary = { revision: 3, pending: [], recheck: [] };
    const one = open({ ok: true, summary });
    expect(await one.life.resumeSummary()).toEqual({ ok: true, summary });
    expect(one.sent[0]).toEqual({ url: '/api/workbench/session/resume', body: { expectedRevision: 3, expectedSnapshot: snapshot } });
    expect(await open({ ok: true, summary: { revision: 2, pending: [], recheck: [] } }).life.resumeSummary()).toEqual({ ok: false });
    expect(await open({ ok: true, summary: { revision: 3 } }).life.resumeSummary()).toEqual({ ok: false });
  });
  it.each([{ ok: true }, { ok: true, items: 'x', dates: [], stale: false }])('does not trust a malformed list %#', async answer => {
    expect(await open(answer).life.decisionQueue()).toEqual({ ok: false });
    expect(await open(answer).life.draftAgenda({ dates: [], selections: [] })).toEqual({ ok: false });
  });
  it('surfaces ineligible_date and its message on both draftAgenda and prepareSave refusals', async () => {
    const refusal = { ok: false, error: 'ineligible_date', message: 'Tracking dates can only be saved for open decisions that remain when the file is reopened.' };
    const life = createLifecycle('launch', jest.fn(async (_url: string, options: RequestInit) => {
      if (options.method === 'GET') return { ok: true, status: 200, json: async () => ({ ok: true, ...state() }) };
      return { ok: false, status: 422, json: async () => refusal };
    }));
    life.activate(state());
    expect(await life.draftAgenda({ dates: [{ key: 'finding:synthetic_tests_failed:map_1', due: '2041-07-16' }], selections: [] }))
      .toEqual({ ok: false, status: 422, error: 'ineligible_date', message: refusal.message });
    expect(await life.prepareSave([{ key: 'finding:synthetic_tests_failed:map_1', due: '2041-07-16' }]))
      .toMatchObject({ ok: false, status: 422, error: 'ineligible_date', ineligibleDate: true, message: refusal.message });
  });
});

describe('R3 Item 9: undo last applied edit as a new normal forward edit', () => {
  it('undoes a context or record update through /api/workbench/session/edit, increments revision, blocks when pending edits exist, and clears undo on baseline freeze', async () => {
    let rev = 1;
    let doc: any = {
      context: { title: 'Original title', purpose: '' },
      scope: { requirements: [{ id: 'req_1', statement: 'Original requirement', status: 'active', shareable: true }] },
      history: { baselines: [], acceptances: [] },
    };
    const sent: { url: string; body: any }[] = [];
    const snap = () => ({ digest: String(rev).padStart(64, 'a'), generation: rev });
    const life = createLifecycle('launch', jest.fn(async (url: string, options: RequestInit) => {
      const body = options.body ? JSON.parse(String(options.body)) : {};
      sent.push({ url, body });
      if (url.endsWith('/edit')) {
        rev++;
        if (body.edit.op === 'set_context') doc = { ...doc, context: { ...doc.context, ...body.edit.patch } };
        if (body.edit.op === 'update_record' && body.edit.type === 'requirement') {
          doc = { ...doc, scope: { requirements: doc.scope.requirements.map((r: any) => r.id === body.edit.id ? { ...r, ...body.edit.patch } : r) } };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true, session: { sessionId: 's1', revision: rev, dirty: true }, snapshot: snap(), document: structuredClone(doc) }) };
      }
      if (url.endsWith('/baseline')) {
        rev++;
        doc = { ...doc, history: { ...doc.history, baselines: [...doc.history.baselines, { id: 'bl_1', coveredContent: structuredClone(doc) }] } };
        return { ok: true, status: 200, json: async () => ({ ok: true, session: { sessionId: 's1', revision: rev, dirty: true }, snapshot: snap(), document: structuredClone(doc) }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, session: { sessionId: 's1', revision: rev, dirty: true }, snapshot: snap(), document: structuredClone(doc) }) };
    }));
    life.activate({ session: { sessionId: 's1', revision: rev, dirty: false }, snapshot: snap(), document: structuredClone(doc) });

    expect(typeof life.undoLastEdit).toBe('function');
    expect(life.state().lastUndo).toBeNull();

    // 1) Apply a context edit -> rev 2, lastUndo available
    life.setPending('purpose', 'New synthetic purpose');
    expect(await life.editContext()).toEqual({ ok: true });
    expect(life.state().session.revision).toBe(2);
    expect(life.state().lastUndo).toBeTruthy();

    // Pending input blocks undo without losing draft
    life.setPending('title', 'Unapplied title');
    expect(await life.undoLastEdit()).toMatchObject({ ok: false, needsEdits: true });
    life.discardPending();

    // 2) Undo last applied edit -> sends a normal forward set_context edit, moves to rev 3 (never rewrites rev 2!)
    const undone = await life.undoLastEdit();
    expect(undone).toMatchObject({ ok: true, revision: 3 });
    expect(sent.at(-1)).toMatchObject({
      url: '/api/workbench/session/edit',
      body: { expectedRevision: 2, edit: { op: 'set_context', patch: { purpose: '' } } },
    });
    expect(life.state().document.context.purpose).toBe('');
    expect(life.state().session.revision).toBe(3);
    expect(life.state().lastUndo).toBeNull();

    // 3) Apply a requirement edit, then freeze a baseline -> undo is cleared so frozen history is never blurred
    life.setPending('requirement.id', 'req_1');
    life.setPending('requirement.statement', 'Updated requirement');
    expect(await life.applySection('requirement')).toEqual({ ok: true });
    expect(life.state().lastUndo).toBeTruthy();
    expect(await life.createBaseline()).toMatchObject({ ok: true });
    expect(life.state().lastUndo).toBeNull();
  });
});

describe('P2-2: shared save eligibility runs before and after showDirectoryPicker', () => {
  interface FakeElement {
    id: string;
    value: string;
    textContent: string;
    disabled: boolean;
    hidden: boolean;
    checked: boolean;
    elements: FakeElement[];
    options: FakeElement[];
    dataset: Record<string, string>;
    style: Record<string, string>;
    classList: { add: jest.Mock; remove: jest.Mock; toggle: jest.Mock; contains: () => boolean };
    listeners: Record<string, Array<(event?: unknown) => unknown>>;
    addEventListener: (type: string, listener: (event?: unknown) => unknown) => void;
    removeEventListener: () => void;
    getAttribute: (name: string) => string | null;
    hasAttribute: (name: string) => boolean;
    setAttribute: (name: string, value: string) => void;
    removeAttribute: (name: string) => void;
    toggleAttribute: (name: string, force?: boolean) => boolean;
    attrs: Record<string, string>;
    focus: jest.Mock;
    scrollIntoView: jest.Mock;
    closest: () => { querySelectorAll: () => never[]; addEventListener: () => void };
    matches: () => boolean;
    querySelector: () => null;
    querySelectorAll: () => never[];
    replaceChildren: () => void;
    append: (...items: FakeElement[]) => void;
  }

  function makeElement(id = ''): FakeElement {
    const el: FakeElement = {
      id,
      value: '',
      textContent: '',
      disabled: false,
      hidden: false,
      checked: false,
      elements: [],
      options: [],
      dataset: {},
      style: {},
      classList: { add: jest.fn(), remove: jest.fn(), toggle: jest.fn(), contains: () => false },
      listeners: {},
      attrs: {},
      addEventListener(type, listener) {
        (this.listeners[type] ??= []).push(listener);
      },
      removeEventListener() {},
      getAttribute(name) { return Object.hasOwn(this.attrs, name) ? this.attrs[name] : null; },
      hasAttribute(name) { return Object.hasOwn(this.attrs, name); },
      setAttribute(name, value) { this.attrs[name] = String(value); },
      removeAttribute(name) { delete this.attrs[name]; },
      toggleAttribute(name, force) {
        const next = force !== undefined ? Boolean(force) : !Object.hasOwn(this.attrs, name);
        if (next) this.attrs[name] = ''; else delete this.attrs[name];
        return next;
      },
      focus: jest.fn(),
      scrollIntoView: jest.fn(),
      closest() { return { querySelectorAll: () => [], addEventListener: () => {} }; },
      matches() { return false; },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      replaceChildren() { this.options = []; this.value = ''; },
      append(...items) {
        for (const item of items) {
          this.options.push(item);
          if (this.options.length === 1) this.value = item.value;
        }
      },
    };
    return el;
  }

  function mountShellWithLifecycle(
    life: ReturnType<typeof createLifecycle>,
    showDirectoryPicker: jest.Mock,
    agendaOverrides: Record<string, unknown> = {},
  ) {
    const { readFileSync } = require('node:fs') as typeof import('node:fs');
    const { join } = require('node:path') as typeof import('node:path');
    const { runInNewContext } = require('node:vm') as typeof import('node:vm');
    const viewModule = require('../../../../src/blueprint/workbench/ui/view.js') as Record<string, unknown>;
    const ordinaryAdapterModule = require('../../../../src/blueprint/workbench/ui/ordinary-adapter.js') as {
      create: (lifecycle: unknown) => unknown;
    };
    const nodes: Record<string, FakeElement> = {};
    const get = (id: string) => (nodes[id] ??= makeElement(id));
    const doc = {
      querySelector: () => ({ content: 'synthetic-launch-token' }),
      querySelectorAll: () => [],
      getElementById: get,
      createElement: () => makeElement(),
      addEventListener: jest.fn(),
      activeElement: null,
    };
    const panels = Object.fromEntries(
      ['Delivery', 'Materials', 'Intake', 'Resume', 'Agenda'].map(name => [
        `Workbench${name}`,
        {
          mount: () => ({
            sync: () => undefined,
            syncMeeting: () => undefined,
            dateSelection: () => ({ selected: [], included: 0, omitted: 0, stale: false }),
            opened: () => undefined,
            mayLeave: () => true,
            holdsBaseline: () => false,
            invalidateDates: () => undefined,
            rememberDates: () => undefined,
            confirmDates: () => null,
            ...(name === 'Agenda' ? agendaOverrides : {}),
          }),
        },
      ]),
    );
    const win = {
      fetch: () => {},
      crypto: { randomUUID: () => '00000000-0000-4000-8000-000000000001' },
      showDirectoryPicker,
      WorkbenchLifecycle: { createLifecycle: () => life },
      WorkbenchOrdinaryAdapter: ordinaryAdapterModule,
      ...panels,
      WorkbenchPackageReader: { documents: [], matches: async () => true, render: () => undefined },
      WorkbenchView: {
        ...viewModule,
        mountCompanion: () => undefined,
        mount: () => ({ render: () => undefined, clear: () => undefined, clearBankSelection: () => undefined, pendingRowEdit: () => null, focusPendingRow: () => undefined }),
      },
      addEventListener: () => {},
      setTimeout: () => 0,
      clearTimeout: () => undefined,
    };
    runInNewContext(readFileSync(join(__dirname, '../../../../src/blueprint/workbench/ui/app.js'), 'utf8'), {
      document: doc,
      window: win,
    });
    return {
      get,
      clickSaveFolder: async () => {
        const handlers = get('save-folder').listeners.click ?? [];
        for (const fn of handlers) await fn();
      },
      clickConfirmSave: async () => {
        const handlers = get('confirm-save').listeners.click ?? [];
        for (const fn of handlers) await fn();
      },
    };
  }

  function baseSessionPayload(overrides: Record<string, unknown> = {}) {
    return {
      session: { sessionId: 'a'.repeat(64), revision: 1, dirty: true, expiresInMs: 60_000, warnInMs: 30_000 },
      mutationEpoch: 0,
      snapshot: { digest: 'b'.repeat(64), generation: 0 },
      releaseGuard: 'c'.repeat(64),
      releaseStateFingerprint: 'd'.repeat(64),
      document: {
        context: { title: 'Synthetic', customerRef: 'synthetic', profile: 'business_only', purpose: '' },
        discovery: { questions: [], responses: [], followUps: [], contradictions: [] },
        scope: { requirements: [], outcomes: [], inclusions: [], exclusions: [], options: [], assumptions: [], constraints: [], dependencies: [], risks: [] },
        delivery: { deliverables: [], milestones: [], acceptanceCriteria: [], changeRequests: [] },
        technical: { systems: [], objects: [], transports: [], ownership: [], mappings: [], rules: [], securityRequirements: [] },
        history: { baselines: [], acceptances: [] },
        decisions: [],
        evidence: [],
        links: [],
      },
      readiness: null,
      releaseReview: { technicalChecks: {}, contractValidation: null, pendingImport: null, pendingSave: null },
      ...overrides,
    };
  }

  test('showDirectoryPicker receives zero calls in conflict, repair, uncertain, and invalid snapshot states', async () => {
    // 1. Conflict state
    {
      const fetcher = jest.fn(async () => ({ ok: false, status: 409, json: async () => ({ ok: false, error: 'session_changed' }) }));
      const life = createLifecycle('tok', fetcher);
      const picker = jest.fn();
      const shell = mountShellWithLifecycle(life, picker);
      life.activate(baseSessionPayload());
      await life.keepWorking();
      expect(life.state().conflict).toBe(true);
      await shell.clickSaveFolder();
      expect(picker).toHaveBeenCalledTimes(0);
      expect(shell.get('save-folder').disabled).toBe(true);
    }

    // 2. Repair state (repairing === true)
    {
      const inspected = baseSessionPayload({
        session: { sessionId: 'a'.repeat(64), revision: 2, dirty: true, expiresInMs: 60_000, warnInMs: 30_000 },
        snapshot: { digest: 'e'.repeat(64), generation: 0 },
      });
      const fetcher = jest.fn(async (url: string) => {
        if (url.endsWith('/edit')) return { ok: false, status: 409, json: async () => ({ ok: false, error: 'session_changed' }) };
        return { ok: true, status: 200, json: async () => ({ ok: true, ...inspected }) };
      });
      const life = createLifecycle('tok', fetcher);
      const picker = jest.fn();
      const shell = mountShellWithLifecycle(life, picker);
      life.activate(baseSessionPayload());
      life.setPending('title', 'Updated title');
      await life.editContext();
      expect(life.state().conflict).toBe(true);
      await life.inspectSession();
      expect(life.adoptReviewed()).toBe(true);
      expect(life.state().repairing).toBe(true);
      expect(life.saveEligibility?.(false)).toEqual({ ok: false, reason: 'repairing' });
      await shell.clickSaveFolder();
      expect(picker).toHaveBeenCalledTimes(0);
      expect(shell.get('save-folder').disabled).toBe(true);
    }

    // 3. Uncertain state (saveUncertain after failed save)
    {
      const fetcher = jest.fn(async () => ({ ok: false, status: 500, json: async () => ({ ok: false, error: 'save_failed' }) }));
      const life = createLifecycle('tok', fetcher);
      const picker = jest.fn();
      const shell = mountShellWithLifecycle(life, picker);
      life.activate(baseSessionPayload());
      await life.prepareSave();
      expect(life.state().saveUncertain).toBe(true);
      await shell.clickSaveFolder();
      expect(picker).toHaveBeenCalledTimes(0);
      expect(shell.get('save-folder').disabled).toBe(true);
    }

    // 4. Invalid snapshot state
    {
      const fetcher = jest.fn();
      const life = createLifecycle('tok', fetcher);
      const picker = jest.fn();
      const shell = mountShellWithLifecycle(life, picker);
      life.activate(baseSessionPayload({ snapshot: { digest: 'not-a-hex-digest', generation: 0 } }));
      await shell.clickSaveFolder();
      expect(picker).toHaveBeenCalledTimes(0);
      expect(shell.get('save-folder').disabled).toBe(true);
    }
  });

  test('re-checks save eligibility after showDirectoryPicker resolves before preparing download', async () => {
    let resolvePicker: (dir: unknown) => void = () => {};
    const picker = jest.fn(() => new Promise(resolve => { resolvePicker = resolve; }));
    const fetcher = jest.fn(async (url: string) => {
      if (url.endsWith('/keep-working')) return { ok: false, status: 409, json: async () => ({ ok: false, error: 'session_changed' }) };
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    });
    const life = createLifecycle('tok', fetcher);
    life.activate(baseSessionPayload());
    const shell = mountShellWithLifecycle(life, picker);

    const savePromise = shell.clickSaveFolder();
    expect(picker).toHaveBeenCalledTimes(1);

    // Trigger conflict while folder picker is open (snapshot digest & sessionEpoch stay unchanged!)
    await life.keepWorking();
    expect(life.state().conflict).toBe(true);

    resolvePicker({});
    await savePromise;

    const saveCalls = fetcher.mock.calls.filter(([url]) => String(url).endsWith('/save'));
    expect(saveCalls).toHaveLength(0);
    expect(shell.get('save-message').textContent).toMatch(/conflict/i);
  });

  test('private-save confirmation distinguishes closed dates from session-only dates without advising separate save for session-only dates (P3)', async () => {
    const payload = baseSessionPayload();
    const saveId = 'f'.repeat(64);
    const digest = 'e'.repeat(64);
    const fetcher = jest.fn(async (url: string, options?: RequestInit) => {
      const body = options?.body ? JSON.parse(String(options.body)) : {};
      if (url.endsWith('/save') && body.confirm) {
        return { ok: true, status: 200, json: async () => ({ ok: true, ...payload, session: { ...payload.session, dirty: false } }) };
      }
      if (url.endsWith('/save')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            ...payload,
            file: { name: 'synthetic.squire-workbench.private.json', bytes: '{}', revision: 1, digest, saveId },
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, ...payload }) };
    });
    const life = createLifecycle('tok', fetcher);
    life.activate(payload);

    // Mixed closed + session-only confirmation detail returned by agenda.confirmDates.
    const mixedMessage = ' Closed dates were not in the private working file, but the separate dates file keeps them (Closed question). Session-only dates cannot be kept in either the private working file or the separate dates file (Synthetic mapping check failed).';
    const shell = mountShellWithLifecycle(life, jest.fn(), {
      confirmDates: () => ({ message: mixedMessage, open: 0, closed: 1, sessionOnly: 1, stale: false }),
    });
    expect((await life.prepareSave()).ok).toBe(true);
    await shell.clickConfirmSave();
    expect(shell.get('save-message').textContent).toBe('Storage confirmed for this revision.' + mixedMessage);
    expect(shell.get('save-message').textContent).not.toMatch(/Save those dates separately or prepare another download/);

    // Session-only only: never promises separate save.
    const sessionOnlyMessage = ' Session-only dates cannot be kept in either the private working file or the separate dates file (Synthetic mapping check failed).';
    const life2 = createLifecycle('tok', fetcher);
    life2.activate(payload);
    const shell2 = mountShellWithLifecycle(life2, jest.fn(), {
      confirmDates: () => ({ message: sessionOnlyMessage, open: 0, closed: 0, sessionOnly: 1, stale: false }),
    });
    expect((await life2.prepareSave()).ok).toBe(true);
    await shell2.clickConfirmSave();
    expect(shell2.get('save-message').textContent).toBe('Storage confirmed for this revision.' + sessionOnlyMessage);
    expect(shell2.get('save-message').textContent).not.toMatch(/Save those dates separately/i);
  });
});
