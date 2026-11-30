import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createStandaloneDownloads,mediaFilename,canonicalTikTokWork,resolveTikTokWork} from '../extension/lib/standalone.js';
await import('../extension/tracecut/shared/parser.js');
function harness(items=[], page='https://example.com/page') {
  const calls=[];
  const controller=createStandaloneDownloads({getTab:async()=>({url:page,items}),getTabInfo:async()=>({url:page}),browserDownload:async value=>{calls.push(['browser',value]);return 42;},workDownload:async url=>{calls.push(['work',url]);return {ok:true};},nativeDownload:async(id,url)=>{calls.push(['native',url]);return {id:1};},detectPlatform:FBIGParser.detectPlatform});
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

test('TikTok feed and profile discovery exports a visible work, never its signed CDN', async () => {
  const url='https://www.tiktok.com/@author/video/7712823127293709590';
  for(const page of ['https://www.tiktok.com/','https://www.tiktok.com/explore','https://www.tiktok.com/@author']) {
    const result=await resolveTikTokWork({url:page,title:'TikTok'},async()=>({ok:true,activeWorkId:'7712823127293709590',result:{url:url+'/?tracking=1',targetId:'7712823127293709590'}}));
    assert.equal(result.url,url);
  }
  assert.equal(canonicalTikTokWork('https://www.tiktok.com/video/7712823127293709590'),'https://www.tiktok.com/video/7712823127293709590');
});
test('TikTok discovery rejects stale metadata and waits for a real player identity', async () => {
  const tab={url:'https://www.tiktok.com/explore'};
  assert.equal(await resolveTikTokWork(tab,async()=>null),null);
  assert.equal(await resolveTikTokWork(tab,async()=>({ok:true,activeWorkId:'222',result:{url:'https://www.tiktok.com/@a/video/111',targetId:'111'}})),null);
  for(const url of ['https://v16-webapp-prime.tiktok.com/video/tos/expired/','https://www.tiktok.com/@author','https://www.tiktok.com/explore','https://www.tiktok.com.evil.example/@a/video/123','http://www.tiktok.com/@a/video/123','https://name:password@www.tiktok.com/@a/video/123']) assert.equal(canonicalTikTokWork(url),null);
});
test('direct TikTok work discovery does not depend on feed metadata', async () => {
  const url='https://www.tiktok.com/@a/video/123';
  assert.equal((await resolveTikTokWork({url},async()=>assert.fail('should use canonical work'))).url,url);
});

test('video filenames preserve the caption and bound UTF-8 bytes safely', () => {
  assert.equal(mediaFilename('冬天也不能放弃锻炼','TikTok-123'),'冬天也不能放弃锻炼.mp4');
  assert.equal(mediaFilename('a/b:c?*','fallback'),'a_b_c__.mp4');
  assert.equal(mediaFilename('  ... ','TikTok-123'),'TikTok-123.mp4');
  assert.equal(mediaFilename('CON','fallback'),'TikTok_CON.mp4');
  const filename = mediaFilename('中文😀'.repeat(200),'fallback');
  assert.ok(new TextEncoder().encode(filename).length <= 184);
  assert.ok(!filename.includes('\ufffd'));
});

test('Douyin profile modal downloads the identified work instead of an unnamed CDN file', async () => {
  const page='https://www.douyin.com/user/self?modal_id=7710621298266831333';
  const {controller,calls}=harness([{id:'one',url:'https://v95.365yg.com/opaque',src:'sniff',kind:'video'}],page);
  await controller.item('one',1);
  assert.deepEqual(calls,[['work','https://www.douyin.com/video/7710621298266831333']]);
});
