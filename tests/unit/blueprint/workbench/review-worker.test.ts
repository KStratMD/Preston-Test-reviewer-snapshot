import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createBaseline } from '../../../../src/blueprint/engagement/baselines';
import { parseEngagementFile, serializeEngagement } from '../../../../src/blueprint/engagement/persistence';
import { emptyEngagement, hex, T0 } from '../engagement/fixtures';

const workerSource=()=>fs.readFileSync(path.resolve('src/blueprint/workbench/ui/review-worker.js'),'utf8');
async function run(view:unknown) {let result:{ticket:number;text?:string;error?:boolean}|undefined;const self={postMessage:(value:typeof result)=>{result=value;},onmessage:(_event:unknown)=>undefined};vm.runInNewContext(workerSource(),{self,Blob,JSON,TextEncoder});self.onmessage({data:{ticket:7,view}});return result;}
it('serializes every large-review field as inert exact JSON',async()=>{const view={localDocument:{text:'A'.repeat(4*1024*1024)},serverDocument:{text:'B'.repeat(1024*1024)},releaseReview:{pendingImport:{document:{text:'C'.repeat(1024*1024)}},technicalChecks:{m:{issues:['synthetic']}}}};const result=await run(view);expect(result?.error).toBeUndefined();expect(JSON.parse(result!.text!)).toEqual(view);expect(result!.ticket).toBe(7);});
it('fails closed on excessive nesting',async()=>{let view:unknown={leaf:true};for(let i=0;i<70;i++)view={next:view};expect(await run(view)).toEqual({ticket:7,error:true});});
it('fails closed on oversized input',async()=>{expect(await run({text:'x'.repeat(33*1024*1024)})).toEqual({ticket:7,error:true});});
it('counts escaped and Unicode JSON exactly and accepts dense arrays above the old limit',async()=>{const view={"\"\n😀":['\u0000\ud800😀',true,false,null,-10,1.5],items:Array.from({length:150001},()=>null)};const result=await run(view);expect(result?.error).toBeUndefined();expect(JSON.parse(result!.text!)).toEqual(view);});
it('rejects unsupported or sparse values without returning a partial review',async()=>{const sparse=Array(2);sparse[1]='x';expect(await run({sparse})).toEqual({ticket:7,error:true});expect(await run({value:undefined})).toEqual({ticket:7,error:true});});
it('reviews a valid multi-baseline document without omitting any content',async()=>{
 let doc=emptyEngagement();doc.evidence=Array.from({length:700},(_,i)=>({id:'ev_'+hex(i+1),status:'active' as const,label:'reported' as const,statement:'Synthetic '+i,sourceRef:'synthetic'}));let n=1000;const deps={newId:(prefix:string)=>prefix+'_'+hex(n++),now:()=>T0};for(let i=0;i<20;i++){const result=createBaseline(doc,deps);if(!result.ok)throw Error(result.message);doc=result.document;}const bytes=serializeEngagement(doc,T0);expect(Buffer.byteLength(bytes)).toBeLessThan(5*1024*1024);expect(parseEngagementFile(bytes).ok).toBe(true);const view={localDocument:structuredClone(doc),serverDocument:structuredClone(doc)};const result=await run(view);expect(result?.error).toBeUndefined();expect(JSON.parse(result!.text!)).toEqual(view);
},30000);
