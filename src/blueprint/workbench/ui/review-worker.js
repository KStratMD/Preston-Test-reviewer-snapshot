/* global self */
/* Serialize only in this worker. No fetch, storage, or logging is used. */
'use strict';
self.onmessage = event => {
  const {ticket,view}=event.data;
  try {
    // Every JSON value occupies at least one output byte. Count the exact
    // compact UTF-8 representation before allocating its complete text.
    const outputLimit=32*1024*1024;const stack=[{value:view,depth:0}];const seen=new WeakSet();const encoder=new TextEncoder();let nodes=0;let bytes=0;
    while(stack.length) {
      const {value,depth}=stack.pop();if(++nodes>outputLimit || depth>64)throw new Error('review bounds');
      if(typeof value === 'string') bytes+=encoder.encode(JSON.stringify(value)).length;
      else if(value && typeof value === 'object') {if(seen.has(value) || (Array.isArray(value) && value.length>outputLimit))throw new Error('review bounds');seen.add(value);bytes+=2;let count=0;for(const key in value){if(!Object.hasOwn(value,key))continue;if(count++)bytes++;if(!Array.isArray(value))bytes+=encoder.encode(JSON.stringify(key)).length+1;stack.push({value:value[key],depth:depth+1});if(stack.length+nodes>outputLimit || bytes>outputLimit)throw new Error('review bounds');}if(Array.isArray(value) && count!==value.length)throw new Error('review value');}
      else if(value === null)bytes+=4;
      else if(typeof value === 'boolean')bytes+=value?4:5;
      else if(typeof value === 'number' && Number.isFinite(value))bytes+=JSON.stringify(value).length;
      else throw new Error('review value');
      if(bytes>outputLimit)throw new Error('review bounds');
    }
    const text=JSON.stringify(view);if(typeof text !== 'string' || new Blob([text]).size!==bytes)throw new Error('review bounds');
    self.postMessage({ticket,text});
  } catch {self.postMessage({ticket,error:true});}
};
