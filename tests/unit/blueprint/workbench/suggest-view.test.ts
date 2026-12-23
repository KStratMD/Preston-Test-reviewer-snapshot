const {mountDesignSuggestions}=require('../../../../src/blueprint/workbench/ui/view.js');
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
class Element {
  id='';value='';textContent='';disabled=false;hidden=false;checked=false;type='';htmlFor='';children:Element[]=[];listeners:Record<string,()=>unknown>={};
  constructor(public tagName='DIV'){}
  append(...children:Element[]){this.children.push(...children);}replaceChildren(...children:Element[]){this.children=children;}
  addEventListener(type:string,handler:()=>unknown){this.listeners[type]=handler;}removeEventListener(type:string){delete this.listeners[type];}
  setAttribute(){}async fire(type='click'){return this.listeners[type]?.();}
}
function fixture(configured=true){
  const names=['panel','availability','controls','preview','request','poll','cancel','fields','canonical','digest','proposals','selection-preview','diff','diagnostics','reviewer','accept','message'];
  const nodes=Object.fromEntries(names.map(name=>['design-suggest-'+name,new Element()]));nodes['design-mapping']=new Element('SELECT');nodes['design-mapping'].value='map_synthetic';
  const root={ownerDocument:{createElement:(tag:string)=>new Element(tag.toUpperCase())},querySelector:(selector:string)=>nodes[selector.slice(1)]??null};
  let state={document:{technical:{mappings:[{id:'map_synthetic'}]}},pending:{},busy:false,blocked:null,design:{activation:[1,0],snapshot:{digest:'a'.repeat(64),generation:0},catalogGeneration:1,bindingsGeneration:1},suggestions:{configured,working:false,mappingId:'map_synthetic',requestPreview:null as unknown,dispatchReady:false,attemptId:null as string|null,attemptRequestDigest:null as string|null,result:null as unknown,selectionPreview:null as unknown,acceptBlocked:false}};
  let listener=()=>undefined;const publish=(patch:Partial<typeof state>)=>{state={...state,...patch};listener();};
  const adapter={snapshot:()=>state,subscribe:(fn:()=>void)=>{listener=fn;return()=>{listener=()=>undefined;};},previewDesignSuggestions:jest.fn(async():Promise<unknown>=>({ok:false,error:'unbound'})),requestDesignSuggestions:jest.fn(),pollDesignSuggestions:jest.fn(),cancelDesignSuggestions:jest.fn(),previewDesignSuggestionSelection:jest.fn(),acceptDesignSuggestions:jest.fn(),invalidateDesignSuggestionSelection:jest.fn(),discardDesignSuggestions:jest.fn(()=>{state={...state,suggestions:{...state.suggestions,requestPreview:null,selectionPreview:null,dispatchReady:false}};listener();})};
  const requestPreview={canonicalRequest:'{"literal":"<img src=x>"}',requestDigest:'b'.repeat(64),fields:[{key:'s001',path:'sourceState',enumAvailable:true},{key:'t001',path:'targetState',enumAvailable:true}],optInKeys:[]};
  return {nodes,root,adapter,publish,state:()=>state,requestPreview};
}
const descendants=(node:Element):Element[]=>[node,...node.children.flatMap(descendants)];
test('has labeled scripted-mock review controls and no provider selector',()=>{
  const html=readFileSync(join(__dirname,'../../../../src/blueprint/workbench/ui/view.html'),'utf8');
  expect(html).toContain('id="design-suggest-panel"');expect(html).toContain('scripted mock');
  expect(html).toContain('for="design-suggest-reviewer"');expect(html).not.toMatch(/<select[^>]+id="design-suggest-provider"/);
});
test('hides inert request controls and starts no automatic work',()=>{
  const f=fixture(false),panel=mountDesignSuggestions(f.root,f.adapter);
  expect(f.nodes['design-suggest-controls'].hidden).toBe(true);expect(f.nodes['design-suggest-request'].disabled).toBe(true);
  expect(f.nodes['design-suggest-availability'].textContent).toMatch(/not configured/i);expect(f.adapter.previewDesignSuggestions).not.toHaveBeenCalled();expect(f.adapter.acceptDesignSuggestions).not.toHaveBeenCalled();panel.unmount();
});
test('renders canonical request and hostile rationales as text with no preselected proposals or automatic acceptance',()=>{
  const f=fixture();f.publish({suggestions:{...f.state().suggestions,requestPreview:f.requestPreview,attemptId:'c'.repeat(64),attemptRequestDigest:f.requestPreview.requestDigest,result:{state:'ready',batchDigest:'d'.repeat(64),suggestions:[{suggestionId:'g01',sourceFieldKey:'s001',targetFieldKey:'t001',transformationType:'direct',rationale:'<img src=x onerror=alert(1)>'}]}}});
  const panel=mountDesignSuggestions(f.root,f.adapter);
  expect(f.nodes['design-suggest-canonical'].textContent).toBe(f.requestPreview.canonicalRequest);
  expect(f.nodes['design-suggest-digest'].textContent).toBe(f.requestPreview.requestDigest);
  const proposalNodes=descendants(f.nodes['design-suggest-proposals']);expect(proposalNodes.map(node=>node.textContent).join(' ')).toContain('<img src=x onerror=alert(1)>');expect(proposalNodes.some(node=>node.tagName==='IMG')).toBe(false);
  expect(proposalNodes.filter(node=>node.type==='checkbox').every(node=>!node.checked)).toBe(true);expect(f.adapter.acceptDesignSuggestions).not.toHaveBeenCalled();panel.unmount();
});
test('keeps enum sides independent and requires another preview after opt-in changes',async()=>{
  const f=fixture();f.publish({suggestions:{...f.state().suggestions,requestPreview:f.requestPreview,dispatchReady:true}});const panel=mountDesignSuggestions(f.root,f.adapter);
  const inputs=descendants(f.nodes['design-suggest-fields']).filter(node=>node.type==='checkbox');expect(inputs).toHaveLength(2);
  inputs[0].checked=true;await inputs[0].fire('change');await f.nodes['design-suggest-preview'].fire();
  expect(f.adapter.previewDesignSuggestions).toHaveBeenCalledWith('map_synthetic',['s001']);expect(f.adapter.requestDesignSuggestions).not.toHaveBeenCalled();expect(inputs[1].checked).toBe(false);panel.unmount();
});
test('drops late view completion and removes handlers after teardown',async()=>{
  const f=fixture();let finish:(value:unknown)=>void=()=>undefined;f.adapter.previewDesignSuggestions.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
  const panel=mountDesignSuggestions(f.root,f.adapter),operation=f.nodes['design-suggest-preview'].fire();panel.unmount();const before=f.nodes['design-suggest-message'].textContent;
  finish({ok:true,...f.requestPreview});await operation;expect(f.nodes['design-suggest-message'].textContent).toBe(before);expect(f.nodes['design-suggest-preview'].listeners).toEqual({});
});
test('announces an accepted edit after its authoritative refresh changes the context',async()=>{
  const f=fixture(),panel=mountDesignSuggestions(f.root,f.adapter);f.nodes['design-suggest-reviewer'].value='Reviewer';
  f.adapter.acceptDesignSuggestions.mockImplementation(async()=>{f.publish({design:{...f.state().design,snapshot:{digest:'b'.repeat(64),generation:0}},suggestions:{...f.state().suggestions,result:{state:'accepted',revision:2}}});return {ok:true};});
  await f.nodes['design-suggest-accept'].fire();expect(f.nodes['design-suggest-message'].textContent).toMatch(/Accepted at revision 2/);panel.unmount();
});
test.each([
  [{state:'unavailable',reason:'deadline'},/unavailable.*deadline/i],
  [{state:'rejected',reason:'invalid_response'},/rejected.*invalid response/i],
  [{state:'cancelled',reason:'operator_cancelled'},/cancelled/i],
  [{state:'stale',reason:'binding_changed'},/stale/i],
  [{state:'ready',batchDigest:'d'.repeat(64),suggestions:[]},/no suggestions/i],
])('reports the terminal or empty outcome %j accurately',async(result,notice)=>{
  const f=fixture(),panel=mountDesignSuggestions(f.root,f.adapter);
  f.adapter.pollDesignSuggestions.mockImplementation(async()=>{f.publish({suggestions:{...f.state().suggestions,result}});return {ok:true};});
  await f.nodes['design-suggest-poll'].fire();expect(f.nodes['design-suggest-message'].textContent).toMatch(notice);panel.unmount();
});
test('presents before/after diagnostic actions and omitted counts without internal basis hashes',()=>{
  const f=fixture(),basisHash='a'.repeat(64);f.publish({suggestions:{...f.state().suggestions,selectionPreview:{suggestionIds:[],fieldMappings:[],diagnostics:{before:[{severity:'advisory',code:'source_field_unexercised',message:'Source field was not exercised',nextAction:'Add a synthetic example',basis:{mappingDesignDigest:basisHash}}],beforeOmitted:3,after:[],afterOmitted:0}}}});
  const panel=mountDesignSuggestions(f.root,f.adapter),output=descendants(f.nodes['design-suggest-diagnostics']).map(node=>node.textContent).join(' ');
  expect(output).toContain('Source field was not exercised');expect(output).toContain('Add a synthetic example');expect(output).toMatch(/Before.*3/s);expect(output).not.toContain(basisHash);panel.unmount();
});
