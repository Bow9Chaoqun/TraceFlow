import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';
const root = new URL('../extension/', import.meta.url);
const records = {}, listeners = [], downloads = [];
const event = () => ({ addListener() {}, removeListener() {} });
globalThis.chrome = {
  runtime: { id: 'captae-test', onMessage: { addListener(fn) { listeners.push(fn); } } },
  storage: { local: {
    async get(keys) { return Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(k => [k, records[k]])); },
    async set(values) { Object.assign(records, values); },
    async remove(key) { delete records[key]; },
  }, session: { async get() { return {}; }, async set() {}, async remove() {} } },
  tabs: { onRemoved: event(), async sendMessage() {} },
  downloads: { async search({id}) { return [{state:'complete',bytesReceived:24,totalBytes:24,filename:downloads[id-1]?.filename || 'fixture.mp4'}]; }, onChanged: event(), async download(item) { downloads.push(item); return downloads.length; } },
  declarativeNetRequest: { async updateSessionRules() {} },
};
const { downloadTraceCutWork, isTraceCutMediaUrl, prepareTikTokFile } = await import('../extension/tracecut/background/service-worker.js');
const parser = globalThis.FBIGParser;
function message(data) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('No message reply')), 1000);
    const handled = listeners.some(fn => fn(data, { id: chrome.runtime.id }, result => { clearTimeout(timeout); resolve(result); }) === true);
    if (!handled) { clearTimeout(timeout); reject(new Error('Unhandled message')); }
  });
}
test('TraceCut only handles its own protocol and extension sender', () => {
  for (const fn of listeners) {
    assert.equal(fn({ t: 'state' }, { id: chrome.runtime.id }, () => assert.fail('reply collision')), false);
    assert.equal(fn({ type: 'LOOKUP_URL' }, { id: 'other-extension' }, () => assert.fail('foreign sender')), false);
  }
});
test('seven platform routes, ID timestamp and malicious domain rejection', () => {
  for (const [host, platform] of [['www.douyin.com','douyin'],['www.kuaishou.com','kuaishou'],['www.xiaohongshu.com','xiaohongshu'],['www.tiktok.com','tiktok'],['www.instagram.com','instagram'],['www.facebook.com','facebook'],['x.com','x']]) {
    assert.equal(parser.detectPlatform('https://' + host + '/'), platform);
    assert.equal(parser.detectPlatform('https://' + host + '.evil.example/'), null);
  }
  assert.equal(parser.extractTikTokSnowflakeUnix('7712823127293709590'), Number(7712823127293709590n >> 32n));
  assert.equal(parser.extractFirstUrl('分享作品 https://www.tiktok.com/@lina111i/video/7712823127293709590。'), 'https://www.tiktok.com/@lina111i/video/7712823127293709590');
});
test('archive serializes concurrent writes, deduplicates, respects disabled collection', async () => {
  const entry = id => ({ url: `https://x.com/test/status/${id}`, platform: 'x', dateTimeStr: '2026-11-29 12:00:00' });
  await Promise.all([message({ type: 'RECORD_COLLECTED', result: entry('2000000000000000000') }), message({ type: 'RECORD_COLLECTED', result: entry('2000000000000000001') })]);
  assert.equal(records.collected_items.length, 2);
  await message({ type: 'RECORD_COLLECTED', result: entry('2000000000000000000') });
  assert.equal(records.collected_items.length, 2);
  records.auto_collect_enabled = false;
  assert.equal((await message({ type: 'RECORD_COLLECTED', result: entry('2000000000000000002') })).saved, false);
  assert.equal(records.collected_items.length, 2);
  await message({ type: 'CLEAR_COLLECTED' });
  assert.equal(records.collected_items, undefined);
});
test('unsupported links fail without invoking a platform request', async () => {
  assert.equal((await message({ type: 'LOOKUP_URL', url: 'https://example.com/video' })).ok, false);
  assert.equal((await message({ type: 'DOWNLOAD_LOCAL_WORK', url: 'https://example.com/video' })).ok, false);
});
test('share-page browser download checks CDN and actual media bytes', async () => {
  const media = createTraceCutPlatformMedia();
  const oldFetch = globalThis.fetch;
  const bytes = new Uint8Array([0,0,0,24,102,116,121,112,105,115,111,109,0,0,0,0,105,115,111,109,109,112,52,50]);
  globalThis.fetch = async url => ({ ok: true, url, text: async () => '<script>window.INIT_STATE = {"work":{"result":1,"photo":{"caption":"Fixture","timestamp":1795910400000,"mainMvUrls":[{"url":"https://cdn.yximgs.com/fixture.mp4"}]}}}</script>', body: new Response(bytes).body });
  try {
    await assert.rejects(media.request('https://kuaishou.com.evil.example/file', 'kuaishou'), /不支持/);
    await assert.rejects(media.request('https://name:password@kuaishou.com/file', 'kuaishou'), /不支持/);
    const result = [];
    await media.download('https://www.kuaishou.com/short-video/fixture', null, null, [], result);
    assert.equal(result.length, 1);
    const completed = await downloadTraceCutWork('https://www.kuaishou.com/short-video/fixture123', 1);
    assert.equal(completed.ok, true);
    assert.equal(completed.label, '已保存');
    assert.equal(completed.title, 'Fixture');
    assert.equal(Object.values(records.traceflow_downloads).at(-1).title, 'Fixture');
    await assert.rejects(downloadTraceCutWork('https://example.com/video', 1), /单条/);
    assert.equal(downloads.at(-1).url, 'https://cdn.yximgs.com/fixture.mp4');
    assert.match(downloads.at(-1).filename, /^Fixture_.*\.mp4$/);
    assert.throws(() => media.suffix(new TextEncoder().encode('<html>verify</html>')), /不可|没有/);
  } finally { globalThis.fetch = oldFetch; }
});
test('manifest content scripts and all workspace HTML assets exist', async () => {
  const manifest = JSON.parse(await readFile(new URL('manifest.json', root), 'utf8'));
  for (const item of manifest.content_scripts) for (const file of item.js) await access(new URL(file, root));
  for (const path of ['tracecut/popup/popup.html','tracecut/profile/list.html','tracecut/background/image-transfer.html']) {
    const url = new URL(path, root), html = await readFile(url, 'utf8');
    for (const match of html.matchAll(/(?:src|href)="([^"#]+)"/g)) await access(new URL(match[1], url));
  }
});

test('generic browser transfer only accepts supported platform media hosts', () => {
  assert.equal(isTraceCutMediaUrl('https://video.twimg.com/fixture.mp4'), true);
  for (const url of ['file:///etc/passwd','http://video.twimg.com/a','https://video.twimg.com.evil.example/a','https://user:password@video.twimg.com/a','https://127.0.0.1/a']) assert.equal(isTraceCutMediaUrl(url), false);
});

test('TikTok readiness uses the matching hydration item and stops at visible verification',async()=>{
  const oldDoc=globalThis.document,oldLocation=globalThis.location;
  let item={id:'123',desc:'Caption',video:{playAddr:'https://v16-webapp-prime.tiktok.com/video/fixture'}};
  globalThis.location={pathname:'/@a/video/123',origin:'https://www.tiktok.com'};
  globalThis.document={getElementById:()=>({textContent:JSON.stringify({__DEFAULT_SCOPE__:{'webapp.video-detail':{itemInfo:{itemStruct:item}}}})}),querySelectorAll:()=>[]};
  try{
    assert.equal((await prepareTikTokFile('123',null,true)).ready,true);
    item={...item,id:'999'};
    assert.equal((await prepareTikTokFile('123',null,true)).ready,false);
    globalThis.document.querySelectorAll=selector=>selector.includes('captcha')?[{getClientRects:()=>[{}]}]:[];
    assert.equal((await prepareTikTokFile('123',null,true)).errorCode,'need_verify');
    globalThis.location.pathname='/404';
    assert.equal((await prepareTikTokFile('123',null,true)).errorCode,'unavailable');
  } finally {globalThis.document=oldDoc;globalThis.location=oldLocation;}
});

test('Douyin video uses only matching cached work metadata and carries caption into the library receipt', async () => {
  const oldFetch=globalThis.fetch, oldQuery=chrome.tabs.query, oldSend=chrome.tabs.sendMessage;
  const id='7710621298266831333', caption='冬天也不能放弃锻炼 #生活';
  const bytes=new Uint8Array([0,0,0,24,102,116,121,112,105,115,111,109,0,0,0,0,105,115,111,109,109,112,52,50]);
  chrome.tabs.query=async()=>[{id:7}];
  chrome.tabs.sendMessage=async(tab,message)=>message.type==='GET_DOUYIN_GALLERY' ? {id:message.id,title:caption,video:'https://v95.365yg.com/fixture',published:1795910400}:undefined;
  globalThis.fetch=async url=>{
    assert.equal(new URL(url).hostname,'v95.365yg.com','matching page metadata avoids an unnecessary share-page request');
    return {ok:true,url,body:new Response(bytes).body};
  };
  try {
    const result=await downloadTraceCutWork('https://www.douyin.com/video/'+id,7);
    assert.equal(result.title,caption);
    assert.match(downloads.at(-1).filename,/^冬天也不能放弃锻炼 #生活_.*\.mp4$/);
    const receipt=records.traceflow_downloads[downloads.length];
    assert.equal(receipt.title,caption);
    assert.equal(receipt.url,'https://www.douyin.com/video/'+id);
    chrome.tabs.sendMessage=async()=>({id:'999',title:'Wrong work',video:'https://v95.365yg.com/wrong'});
    globalThis.fetch=async url=>{
      assert.notEqual(url,'https://v95.365yg.com/wrong');
      throw new Error('fixture unavailable');
    };
    const count=downloads.length;
    await assert.rejects(downloadTraceCutWork('https://www.douyin.com/video/'+id,7));
    assert.equal(downloads.length,count,'stale work metadata must never be downloaded');
  } finally { globalThis.fetch=oldFetch;chrome.tabs.query=oldQuery;chrome.tabs.sendMessage=oldSend; }
});
