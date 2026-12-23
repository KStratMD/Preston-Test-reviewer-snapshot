import { sharedAdapterConformance } from './adapter-conformance';
const { createLifecycle } = require('../../../../src/blueprint/workbench/ui/lifecycle.js');
const ordinary = require('../../../../src/blueprint/workbench/ui/ordinary-adapter.js');
const fixture = require('../../../fixtures/blueprint-workbench/test-adapter.js');

test('disposal stops lifecycle-driven publications', () => {
  const life = createLifecycle('secret', jest.fn());
  const adapter = ordinary.create({lifecycle:life});
  const listener = jest.fn();
  adapter.subscribe(listener);
  life.setPending('title', 'first');
  expect(listener).toHaveBeenCalledTimes(1);
  adapter.dispose();
  life.setPending('title', 'second');
  expect(listener).toHaveBeenCalledTimes(1);
});

test('ordinary adapter publishes once for each synchronous pending change', () => {
  const life = createLifecycle('secret', jest.fn());
  const adapter = ordinary.create({lifecycle:life});
  const listener = jest.fn();
  adapter.subscribe(listener);
  adapter.setPending('title', 'draft');
  expect(listener).toHaveBeenCalledTimes(1);
  adapter.discardPending();
  expect(listener).toHaveBeenCalledTimes(2);
});

test('ordinary async commands publish one busy snapshot and one completed snapshot', async () => {
  const life = createLifecycle('secret', async () => ({ok:false,status:409,json:async () => ({ok:false})}));
  life.activate({session:{sessionId:'session',revision:1},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'old'}}});
  const adapter = ordinary.create({lifecycle:life});
  adapter.setPending('title', 'draft');
  const listener = jest.fn();
  adapter.subscribe(listener);
  await adapter.editContext();
  expect(listener).toHaveBeenCalledTimes(2);
  expect(listener.mock.calls.map(([value]) => [value.busy,value.blocked])).toEqual([[true,null],[false,'conflict']]);
});

const initialDocument = () => ({ context: { title: 'Original' }, scope: { outcomes: [] }, technical: {}, delivery: {}, decisions: [], discovery: { questions: [], interviewNotes: '' }, evidence: [{ id: 'free' }, { id: 'linked' }], capabilities: [{ id: 'cap' }], links: [{ kind: 'evidenced_by', to: { type: 'evidence', id: 'linked' } }], history: { acceptances: [] } });

function makeOrdinary(document) {
  let server = structuredClone(document); let revision = 0;
  const life = createLifecycle('secret', async (_url, options) => {
    const body = JSON.parse(options.body); const edit = body.edit;
    if (edit?.op === 'delete_record' && edit.id === 'linked') return {ok:false,status:422,json:async () => ({ok:false,error:'evidence_referenced'})};
    if (edit?.op === 'set_context') Object.assign(server.context, edit.patch);
    else if (edit?.op === 'set_interview_notes') server.discovery.interviewNotes = edit.text;
    else if (edit?.op === 'set_technical_fields') Object.assign(server.technical, edit.patch);
    else if (edit?.op === 'set_delivery_fields') Object.assign(server.delivery, edit.patch);
    else if (edit?.op === 'add_record' && edit.type === 'outcome') server.scope.outcomes.push({id:'outcome-1',status:'active',...edit.record});
    else if (edit?.op === 'add_record' && edit.type === 'decision') server.decisions.push({id:'decision-1',status:'active',...edit.record});
    else if (edit?.op === 'set_capability_intention') server.capabilities.push({id:'capability-2',status:'active',capability:edit.capability,rationale:edit.rationale});
    else if (edit?.op === 'disposition_import_findings') {server.technical.importDispositions ??= []; server.technical.importDispositions.push({attachmentId:edit.attachmentId,statement:edit.statement});}
    else if (edit?.op === 'revoke_acceptance') {const record = server.history.acceptances.find(item => item.id === edit.acceptanceId);record.revokedAt = '2026-01-01T00:00:00Z';record.revokedReason = edit.reason;}
    else if (edit?.op === 'delete_record') server.evidence = server.evidence.filter(item => item.id !== edit.id);
    else if (edit?.op === 'remove_capability_intention') server.capabilities = server.capabilities.filter(item => item.id !== edit.id);
    else if (edit?.op === 'add_record' && edit.type === 'question') server.discovery.questions.push(edit.record);
    else if (!edit && body.baselineId) server.history.acceptances.push({baselineId:body.baselineId, actorRole:body.actorRole, actorRef:body.actorRef, sourceRef:body.sourceRef, audience:body.audience, disposition:body.disposition, conditions:body.conditions});
    else if (!edit && _url.endsWith('/baseline')) { server.history.baselines ??= []; server.history.baselines.push({id:'baseline-1'}); }
    else throw new Error('Unexpected edit');
    revision++;
    return {ok:true,status:200,json:async () => ({ok:true,session:{sessionId:'session',revision},snapshot:{digest:'a'.repeat(64),generation:0},document:structuredClone(server)})};
  });
  life.activate({session:{sessionId:'session',revision},snapshot:{digest:'a'.repeat(64),generation:0},document});
  return ordinary.create({lifecycle:life});
}

describe.each(['ordinary','fixture'])('%s shared adapter', kind => {
  const make = (document = initialDocument()) => kind === 'ordinary' ? makeOrdinary(document) : fixture.createTestAdapter({document});
  it('creates a baseline only with no pending input', async () => {
    const adapter = make();
    adapter.setPending('title', 'draft');
    expect(await adapter.createBaseline()).toEqual({ok:false});
    adapter.discardPending();
    expect(await adapter.createBaseline()).toEqual({ok:true});
    expect(adapter.snapshot().document.history.baselines).toEqual([{id:'baseline-1'}]);
  });
  it('applies representative scope, delivery, intention and decision inputs', async () => {
    const adapter = make();
    for (const [section, values] of [
      ['outcome', {'outcome.statement':'Result'}],
      ['delivery', {'delivery.supportRole':'Support'}],
      ['intention', {'intention.capability':'customer_collaboration','intention.rationale':'Reason'}],
      ['decision', {'decision.statement':'Choose','decision.rationale':'Reason','decision.role':'Owner','decision.at':'2026-01-01'}],
    ]) {
      for (const [key,value] of Object.entries(values)) adapter.setPending(key,value);
      expect(await adapter.applySection(section)).toEqual({ok:true});
    }
    expect(adapter.snapshot().document.scope.outcomes[0].statement).toBe('Result');
    expect(adapter.snapshot().document.delivery.supportRole).toBe('Support');
    expect(adapter.snapshot().document.capabilities.at(-1).rationale).toBe('Reason');
    expect(adapter.snapshot().document.decisions[0].statement).toBe('Choose');
  });
  it('records import dispositions and acceptance revocations', async () => {
    const document = initialDocument();
    document.history.acceptances.push({id:'acceptance-1', disposition:'accepted', conditions:[]});
    const adapter = make(document);
    adapter.setPending('importDisposition.id','attachment-1'); adapter.setPending('importDisposition.statement','Reviewed');
    expect(await adapter.applySection('importDisposition')).toEqual({ok:true});
    adapter.setPending('revoke.acceptance','acceptance-1'); adapter.setPending('revoke.reason','Withdrawn');
    expect(await adapter.applySection('revoke')).toEqual({ok:true});
    expect(adapter.snapshot().document.technical.importDispositions[0].statement).toBe('Reviewed');
    expect(adapter.snapshot().document.history.acceptances[0].revokedReason).toBe('Withdrawn');
  });
  it('applies context and sections and publishes new snapshots', async () => {
    const adapter = make(); const listener = jest.fn(); adapter.subscribe(listener);
    adapter.setPending('title','Updated'); expect(await adapter.editContext()).toEqual({ok:true});
    expect(adapter.snapshot().document.context.title).toBe('Updated'); expect(adapter.snapshot().pending).toEqual({});
    adapter.setPending('discovery.notes','Notes'); const before = adapter.snapshot(); listener.mockClear();
    expect(await adapter.applySection('discovery')).toEqual({ok:true});
    expect(adapter.snapshot().document.discovery.interviewNotes).toBe('Notes'); expect(adapter.snapshot()).not.toEqual(before);
    expect(listener.mock.calls.some(([snapshot]) => snapshot.document.discovery.interviewNotes === 'Notes')).toBe(true);
  });
  it('removes evidence and intentions, adds a question, and records acceptance', async () => {
    const adapter = make(); const listener = jest.fn(); adapter.subscribe(listener);
    expect(await adapter.removeEvidence('free')).toEqual({ok:true}); expect(adapter.snapshot().document.evidence.map(item => item.id)).toEqual(['linked']);
    expect(listener.mock.calls.some(([snapshot]) => snapshot.document.evidence.length === 1)).toBe(true); listener.mockClear();
    expect(await adapter.removeIntention('cap')).toEqual({ok:true}); expect(adapter.snapshot().document.capabilities).toEqual([]);
    expect(listener.mock.calls.some(([snapshot]) => snapshot.document.capabilities.length === 0)).toBe(true); listener.mockClear();
    expect(await adapter.addBankQuestion({path:'bank.1',question:'Why?'})).toEqual({ok:true});
    expect(adapter.snapshot().document.discovery.questions).toContainEqual({questionId:'bank.1',text:'Why?',applicability:'undecided'});
    expect(listener.mock.calls.some(([snapshot]) => snapshot.document.discovery.questions.length === 1)).toBe(true); listener.mockClear();
    for (const [key,value] of Object.entries({'acceptance.baselineId':'base','acceptance.audience':'internal_full','acceptance.actorRole':'lead','acceptance.actorRef':'person','acceptance.sourceRef':'source'})) adapter.setPending(key,value);
    // The response has to be chosen. A missing one is not read as accepted.
    expect(await adapter.recordAcceptance()).toEqual({ok:false}); adapter.setPending('acceptance.disposition','accepted');
    listener.mockClear(); expect(await adapter.recordAcceptance()).toEqual({ok:true}); expect(adapter.snapshot().document.history.acceptances).toHaveLength(1); expect(adapter.snapshot().pending).toEqual({});
    expect(listener.mock.calls.some(([snapshot]) => snapshot.document.history.acceptances.length === 1)).toBe(true);
  });
  it('refuses invalid input, unknown targets, duplicates, and referenced evidence', async () => {
    const adapter = make();
    expect(await adapter.editContext()).toEqual({ok:false}); expect(await adapter.applySection('unknown')).toEqual({ok:false});
    expect(await adapter.removeEvidence('missing')).toEqual({ok:false}); expect(await adapter.removeIntention('missing')).toEqual({ok:false});
    expect(await adapter.removeEvidence('linked')).toEqual({ok:false,status:422,error:'evidence_referenced'});
    expect(await adapter.addBankQuestion({path:'',question:'Question'})).toEqual({ok:false});
    expect(await adapter.addBankQuestion({path:'bank.1',question:'Question'})).toEqual({ok:true});
    expect(await adapter.addBankQuestion({path:'bank.1',question:'Question'})).toEqual({ok:false,duplicate:true});
    expect(await adapter.recordAcceptance()).toEqual({ok:false});
  });
  sharedAdapterConformance(make, initialDocument);
});
test('ordinary adapter forwards refusals and disposal does not release its session', async () => {
  const transport = jest.fn(); const life = createLifecycle('secret', transport);
  life.activate({session:{sessionId:'session',revision:0},document:{discovery:{questions:[{questionId:'known'}]}}});
  const adapter = ordinary.create({lifecycle:life});
  expect(await adapter.addBankQuestion({path:'known',question:'Question'})).toEqual({ok:false,duplicate:true});
  adapter.dispose(); adapter.dispose();
  expect(life.state().session.sessionId).toBe('session');
  expect(transport).not.toHaveBeenCalled();
});

test('ordinary adapter reports conflict and keeps pending input after a rejected edit', async () => {
  const transport = jest.fn(async () => ({ok:false,status:409,json:async () => ({ok:false})}));
  const life = createLifecycle('launch-secret', transport);
  life.activate({session:{sessionId:'session-secret',revision:1},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'old'}}});
  const adapter = ordinary.create({lifecycle:life});
  adapter.setPending('title','draft');
  expect(await adapter.editContext()).toEqual({ok:false,status:409});
  expect(adapter.snapshot()).toMatchObject({blocked:'conflict',editConflict:true,editUncertain:false,pending:{title:'draft'}});
  expect(JSON.stringify(adapter.snapshot())).not.toContain('session-secret');
});

test('ordinary adapter reports an uncertain mutation and keeps pending input', async () => {
  const life = createLifecycle('secret', async () => { throw new Error('offline'); });
  life.activate({session:{sessionId:'session',revision:1},snapshot:{digest:'a'.repeat(64),generation:0},document:{context:{title:'old'}}});
  const adapter = ordinary.create({lifecycle:life});
  adapter.setPending('title','draft');
  expect(await adapter.editContext()).toEqual({ok:false});
  expect(adapter.snapshot()).toMatchObject({blocked:'uncertain',editUncertain:true,editConflict:false,pending:{title:'draft'}});
});

test('ordinary snapshot withholds render payload containing a current credential', () => {
  const life = createLifecycle('launch-secret', async () => { throw new Error('unexpected request'); });
  life.activate({session:{sessionId:'session-secret',revision:1},document:{context:{title:'launch-secret'}}});
  const snapshot = ordinary.create({lifecycle:life}).snapshot();
  expect(snapshot.document).toBeNull();
  expect(JSON.stringify(snapshot)).not.toContain('launch-secret');
});

test('ordinary snapshot withholds launch credentials in pending input before activation', () => {
  const life = createLifecycle('launch-secret', jest.fn());
  life.setPending('title', 'launch-secret');
  const snapshot = ordinary.create({lifecycle:life}).snapshot();
  expect(snapshot.pending).toEqual({});
  expect(JSON.stringify(snapshot)).not.toContain('launch-secret');
});

test('ordinary snapshot withholds credentials present in readiness and pending input', () => {
  const life = createLifecycle('launch-secret', async () => { throw new Error('unexpected request'); });
  life.activate({session:{sessionId:'session-secret',revision:1},document:{context:{title:'Safe'}},readiness:{stages:{draft:{findings:[{message:'launch-secret'}]}}}});
  life.setPending('title','session-secret');
  const snapshot = ordinary.create({lifecycle:life}).snapshot();
  expect(snapshot.document).toBeNull();
  expect(JSON.stringify(snapshot)).not.toContain('launch-secret');
  expect(JSON.stringify(snapshot)).not.toContain('session-secret');
});

test('ordinary snapshot preserves readiness and mapping results without sharing references', () => {
  const readiness = { stages: { draft: { status:'blocked', findings:[{code:'purpose_missing',message:'Purpose needed',nextAction:'Add purpose',records:[]}] } } };
  const results = { mapping: {ok:false,issues:['missing field'],goldenPassed:0,goldenTotal:1,coveredDesignDigest:'digest'} };
  const contractValidation = {ok:false,issues:['invalid'],reasons:[],coveredContractDigest:'digest'};
  const life = createLifecycle('launch-secret', async () => { throw new Error('unexpected request'); });
  life.activate({session:{sessionId:'session-secret',revision:7,dirty:true},document:{context:{title:'Safe'}},readiness,results,contractValidation});
  const snapshot = ordinary.create({lifecycle:life}).snapshot();
  expect(snapshot).toMatchObject({readiness,technicalChecks:results,contractValidation,revision:7,dirty:true});
  expect(snapshot.readiness).not.toBe(readiness);
  expect(Object.isFrozen(snapshot.readiness.stages.draft.findings[0])).toBe(true);
  expect(Object.isFrozen(snapshot.technicalChecks.mapping.issues)).toBe(true);
});
