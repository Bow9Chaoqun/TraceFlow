import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createStandaloneDownloads} from '../extension/lib/standalone.js';
await import('../extension/tracecut/shared/parser.js');
function harness(items=[]) {
  const calls=[];
  const controller=createStandaloneDownloads({getTab:async()=>({url:'https://example.com/page',items}),getTabInfo:async()=>({url:'https://example.com/page'}),browserDownload:async value=>{calls.push(['browser',value]);return 42;},workDownload:async url=>{calls.push(['work',url]);return {ok:true};},nativeDownload:async(id,url)=>{calls.push(['native',url]);return {id:1};},detectPlatform:FBIGParser.detectPlatform});
  return {controller,calls};
}
test('all seven supported work links use browser adapters with no native app call',async()=>{
  for(const url of ['https://www.douyin.com/video/7451234567890123456','https://www.kuaishou.com/short-video/fixture123','https://www.xiaohongshu.com/explore/69290b000000000001234567','https://www.tiktok.com/@lina111i/video/7712823127293709590','https://www.instagram.com/reel/DAbcdEf1234/','https://www.facebook.com/reel/123456789','https://x.com/test/status/2000000000000000000']){
    const {controller,calls}=harness();assert.equal((await controller.link(url,1)).mode,'browser');assert.deepEqual(calls.map(c=>c[0]),['work']);
  }
});
test('captured direct media downloads independently, ignoring untrusted input URLs',async()=>{
  const {controller,calls}=harness([{id:'one',url:'https://cdn.example.com/signed?id=1',src:'sniff',kind:'video'}]);
  assert.equal((await controller.item('one',1)).downloadId,42);assert.deepEqual(calls.map(c=>c[0]),['browser']);assert.equal(calls[0][1].url,'https://cdn.example.com/signed?id=1');
  await assert.rejects(controller.item('missing',1),/失效/);
});
test('only extraction and HLS merging use the on-demand native fallback',async()=>{
  const {controller,calls}=harness([{id:'hls',url:'https://cdn.example.com/video.m3u8',src:'sniff',hls:true}]);
  assert.equal((await controller.item('hls',1)).mode,'native');assert.equal((await controller.link('https://www.youtube.com/watch?v=fixture',1)).mode,'native');assert.deepEqual(calls.map(c=>c[0]),['native','native']);
});
test('plain file links never start the app and local-file URLs are rejected',async()=>{
  const {controller,calls}=harness();assert.equal((await controller.link('https://cdn.example.com/file.mp4?signature=1',1)).mode,'browser');
  await assert.rejects(controller.link('file:///etc/passwd',1),/不支持/);assert.deepEqual(calls.map(c=>c[0]),['browser']);
});
test('branding translates templates without changing interpolated file paths',async()=>{
  const {tAny,setLang}=await import('../extension/lib/i18n.js');await setLang('zh-CN');
  assert.equal(tAny('在 Captae 里打开 {path}',{path:'/Users/test/Captae/video.mp4'}),'在 TraceFlow 里打开 /Users/test/Captae/video.mp4');
});
