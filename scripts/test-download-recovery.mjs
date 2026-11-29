import {test} from 'node:test';
import assert from 'node:assert/strict';
import {waitForMedia,recoverDownload,downloadFailure,interruptionCode,createBrowserWorkRunner} from '../extension/lib/download-recovery.js';

test('waits for hydration, retries only transient failures, and respects cancellation',async()=>{
  let probes=0,attempts=0;
  assert.equal((await waitForMedia(async()=>++probes===3?{ready:true}:null,{wait:async()=>{}})).ready,true);
  assert.equal(probes,3);
  await assert.rejects(waitForMedia(async()=>null,{attempts:2,wait:async()=>{}}),e=>e.code==='media_not_ready');
  assert.equal(await recoverDownload(async()=>{if(++attempts===1)throw downloadFailure('temporary','network');return 'ok';},{wait:async()=>{}}),'ok');
  assert.equal(attempts,2);
  for(const code of ['need_login','need_verify','disk','cancelled','unsupported','unavailable','rate_limited']){
    let calls=0;
    await assert.rejects(recoverDownload(async()=>{calls++;throw downloadFailure('stop',code);},{wait:async()=>{}}),e=>e.code===code);
    assert.equal(calls,1);
  }
  const c=new AbortController();c.abort(downloadFailure('cancelled','cancelled'));
  await assert.rejects(waitForMedia(()=>assert.fail('must not read'),{signal:c.signal}),e=>e.code==='cancelled');
  assert.equal(interruptionCode('USER_CANCELED'),'cancelled');
  assert.equal(interruptionCode('FILE_NO_SPACE'),'disk');
});

function fixture(saved){
  const records=saved?{traceflow_browser_work:saved}:{};const sent=[];let downloads=0;
  const api={storage:{local:{get:async()=>structuredClone(records),set:async v=>Object.assign(records,structuredClone(v)),remove:async key=>delete records[key]}},downloads:{search:async({id})=>[{id,state:'complete',filename:'/fixture/video.mp4'}],cancel:async()=>assert.fail('completed file must survive')},tabs:{get:async()=>null}};
  const native=async(name,data)=>{sent.push(data||{});if(data?.active)return{active:true};if(data?.done)return{};return{token:'work',url:'https://www.tiktok.com/@a/video/123',protocol:2};};
  const download=async(url,tab,options)=>{downloads++;await options.onDownload(7);return{ok:true,downloadId:7};};
  return{api,native,download,records,sent,get downloads(){return downloads;}};
}

test('worker checkpoint resumes a completed file without a duplicate download',async()=>{
  const f=fixture({token:'work',url:'https://www.tiktok.com/@a/video/123',protocol:2,ids:[7]});
  const run=createBrowserWorkRunner({...f,connected:()=>true,waitFile:async()=>{}});
  await run();assert.equal(f.downloads,0);assert.deepEqual(f.sent.at(-1),{done:'work',paths:['/fixture/video.mp4']});assert.equal(f.records.traceflow_browser_work,undefined);
});
test('new work checkpoints its browser ID before acknowledging the desktop',async()=>{
  const f=fixture();await createBrowserWorkRunner({...f,connected:()=>true,waitFile:async()=>{assert.deepEqual(f.records.traceflow_browser_work.ids,[7]);}})();
  assert.equal(f.downloads,1);assert.equal(f.records.traceflow_browser_work,undefined);
});
test('structured terminal errors are preserved across the native bridge',async()=>{
  const f=fixture();f.download=async()=>{throw downloadFailure('sign in','need_login');};
  await createBrowserWorkRunner({...f,connected:()=>true,waitFile:async()=>{}})();
  assert.equal(f.sent.at(-1).failureCode,'need_login');
});
test('lost native acknowledgement retains IDs and resumes without another download',async()=>{
  const f=fixture();const base=f.native;let unavailable=true;
  f.native=async(name,data)=>{if(data?.done&&unavailable)throw new Error('connection lost');return base(name,data);};
  await createBrowserWorkRunner({...f,connected:()=>true,waitFile:async()=>{}})();
  assert.deepEqual(f.records.traceflow_browser_work.ids,[7]);assert.equal(f.downloads,1);
  unavailable=false;
  await createBrowserWorkRunner({...f,connected:()=>true,waitFile:async()=>{}})();
  assert.equal(f.downloads,1);assert.equal(f.records.traceflow_browser_work,undefined);
});
test('older desktop protocol never receives a heartbeat it could mistake for a claim',async()=>{
  const f=fixture({token:'work',url:'https://www.tiktok.com/@a/video/123',protocol:1,ids:[7]});
  const base=f.native;f.native=async(name,data)=>{assert.ok(!data?.active);return base(name,data);};
  await createBrowserWorkRunner({...f,connected:()=>true,waitFile:async()=>{}})();
  assert.equal(f.downloads,0);
});
test('a cancelled native job preserves completed files and does not download again',async()=>{
  const f=fixture({token:'work',url:'https://www.tiktok.com/@a/video/123',protocol:2,ids:[7]});
  const base=f.native;f.native=async(name,data)=>data?.active?{active:false}:base(name,data);
  await createBrowserWorkRunner({...f,connected:()=>true,waitFile:async()=>assert.fail('cancelled')})();
  assert.equal(f.downloads,0);assert.equal(f.sent.at(-1).failureCode,'cancelled');
});
