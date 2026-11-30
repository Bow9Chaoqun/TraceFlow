import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
await import('../extension/tracecut/shared/parser.js');
const hook=await readFile(new URL('../extension/tracecut/content/network-hook.js',import.meta.url),'utf8');
test('old TraceCut readiness cannot drain TraceFlow early metadata',async()=>{
 const window=new EventTarget();
 const payload=JSON.stringify({__typename:'Video',id:'123456789',play_count:12345,creation_time:1795910400});
 window.fetch=async()=>({ok:true,headers:{get:()=> 'application/json'},clone:()=>({text:async()=>payload})});
 const xhr=function(){};xhr.prototype.open=()=>{};xhr.prototype.send=()=>{};
 const context={window,location:{hostname:'www.facebook.com'},history:{pushState(){},replaceState(){}},XMLHttpRequest:xhr,CustomEvent,setTimeout:()=>{},fetch:async()=>({ok:true,headers:{get:()=> 'application/json'},clone:()=>({text:async()=>payload})})};
 vm.runInNewContext(hook,context);
 await window.fetch();await new Promise(setImmediate);
 window.dispatchEvent(new CustomEvent('fbig-content-ready'));
 const received=[];window.addEventListener('traceflow-network-payload',e=>received.push(e.detail));
 window.dispatchEvent(new CustomEvent('traceflow-content-ready'));
 assert.deepEqual(received,[payload]);
});
test('profile publication times are keyed by Instagram shortcode without requiring video media URLs',()=>{
 const text=JSON.stringify({items:[{code:'ABCdef123',taken_at:1795910400},{shortcode:'Next12345',taken_at_timestamp:1795824000},{code:'BadDate12',taken_at:0}]});
 assert.deepEqual([...FBIGParser.instagramWorkDates(text)].sort(),[['ABCdef123',1795910400],['Next12345',1795824000]].sort());
});
test('Facebook publication date is taken from matching story, never a comment or next reel',()=>{
 const text=JSON.stringify({items:[{__typename:'Story',post_id:'11111111',creation_time:1795910400,short_form_video_context:{video:{id:'22222222',__typename:'Video',play_count:0}}},{__typename:'Comment',id:'33333333',creation_time:1795910401}]});
 const dates=[...FBIGParser.facebookWorkDates(text)];
 assert.ok(dates.some(([id,t])=>id==='22222222'&&t===1795910400));
 assert.ok(!dates.some(([id])=>id==='33333333'));
 const counts=[...FBIGParser.metaVideoPlayCounts(text,'facebook')];
 assert.equal(counts.find(([id])=>id==='22222222')[1].count,0);
});
