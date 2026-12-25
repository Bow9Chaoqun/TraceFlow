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
  records.auto_collect_enabled = true;
  // Clearing works only on the list the person was shown.
  const shown = structuredClone(records.collected_items);
  assert.equal((await message({ type: 'CLEAR_COLLECTED' })).ok, false);
  await message({ type: 'RECORD_COLLECTED', result: entry('2000000000000000003') });
  assert.deepEqual(await message({ type: 'CLEAR_COLLECTED', shown }), { ok: false, changed: true });
  assert.equal(records.collected_items.length, 3);
  assert.equal((await message({ type: 'CLEAR_COLLECTED', shown: structuredClone(records.collected_items) })).ok, true);
  assert.equal(records.collected_items, undefined);
});
test('collected numbers reach only their own record, and one record can be deleted', async () => {
  const entry = (id, more) => ({ url: `https://x.com/test/status/${id}`, platform: 'x', dateTimeStr: '2026-11-29 12:00:00', ...more });
  const [a, b] = ['2000000000000000010', '2000000000000000011'];
  const first = await message({ type: 'RECORD_COLLECTED', result: entry(a, { likes: 0 }) });
  await message({ type: 'RECORD_COLLECTED', result: entry(b) });
  const of = id => records.collected_items.find(item => item.url.endsWith(id));
  await message({ type: 'ADD_COLLECTED_NUMBERS', url: of(a).url, at: first.at, numbers: { plays: 120, likes: 9, author: 'amy', other: 1 } });
  assert.deepEqual([of(a).plays, of(a).likes, of(a).author, of(a).other, of(b).plays], [120, 0, 'amy', undefined, undefined]);
  // Collected again without numbers: they stay, and a late message for the old record changes nothing.
  await new Promise(resolve => setTimeout(resolve, 5));
  await message({ type: 'RECORD_COLLECTED', result: entry(a) });
  await message({ type: 'ADD_COLLECTED_NUMBERS', url: of(a).url, at: first.at, numbers: { comments: 5 } });
  assert.deepEqual([of(a).plays, of(a).comments], [120, undefined]);
  const stale = { ...of(a), title: 'changed meanwhile' };
  assert.equal((await message({ type: 'DELETE_COLLECTED', shown: stale })).changed, true);
  assert.equal(records.collected_items.length, 2);
  assert.equal((await message({ type: 'DELETE_COLLECTED', shown: structuredClone(of(a)) })).ok, true);
  assert.deepEqual(records.collected_items.map(item => item.url.slice(-2)), ['11']);
  await message({ type: 'ADD_COLLECTED_NUMBERS', url: `https://x.com/test/status/${a}`, at: first.at, numbers: { plays: 1 } });
  assert.equal(records.collected_items.length, 1);
  // A full list keeps what it has.
  records.collected_items = Array.from({ length: 500 }, (_, index) => entry(String(2100000000000000000n + BigInt(index))));
  assert.deepEqual([(await message({ type: 'RECORD_COLLECTED', result: entry('2000000000000000099') })).full, records.collected_items.length], [true, 500]);
  delete records.collected_items;
});
test('clearing the lookup history waits for a lookup that is being saved', async () => {
  const saving = message({ type: 'SAVE_HISTORY', result: { url: 'https://x.com/a/status/2000000000000000020' } });
  assert.equal((await message({ type: 'CLEAR_LOOKUP_HISTORY' })).ok, true);
  await saving;
  assert.equal(records.lookup_history, undefined);
});
test('download records name their work and count as done only when complete', () => {
  const done = list => [...parser.doneWorks(list)];
  const ig = 'https://www.instagram.com/reel/DhTF1cXBgz/';
  assert.deepEqual(done([{ state: 'complete', url: ig }, { state: 'interrupted', url: 'https://x.com/a/status/1' }]), ['instagram/DhTF1cXBgz']);
  assert.deepEqual(done([{ state: 'complete', url: 'https://video.twimg.com/a.mp4', path: '/a/x-20261224-2003600000000000000 (1).mp4' }]), ['x/2003600000000000000']);
  assert.deepEqual(done([{ state: 'complete', url: ig, part: 0, of: 2 }, { state: 'complete', url: ig, part: 0, of: 2 }]), []);
  assert.deepEqual(done([{ state: 'complete', url: ig, part: 0, of: 2 }, { state: 'complete', url: ig, part: 1, of: 2 }]), ['instagram/DhTF1cXBgz']);
  assert.deepEqual(done([{ state: 'complete', url: ig, partial: true }, { state: 'complete', path: '/a/ig-20261224-DhTF1cXBgz-cover.jpg' }]).includes('instagram/DhTF1cXBgz'), false);
  assert.deepEqual(['(5) Instagram', 'Skincare | TikTok', 'https://a.b'].map(parser.meaningfulTitle), ['', 'Skincare', '']);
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
