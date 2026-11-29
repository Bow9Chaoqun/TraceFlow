import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createDownloadLedger} from '../extension/lib/download-ledger.js';

test('offline completion survives worker restart, then imports once and follows deletion', async () => {
  const data = {};
  const storage = {async get(key) {return structuredClone({[key]:data[key]});},async set(value) {Object.assign(data,structuredClone(value));}};
  let open = false, exists = true, calls = 0;
  const files = [{id:7,state:'complete',filename:'/Downloads/work.mp4',exists:true}];
  const deps = {storage,search:async () => files, sync:async record => {
    if (!open) throw Object.assign(new Error('offline'),{code:'APP_NOT_RUNNING'});
    calls++;
    assert.equal(record.path,'/Downloads/work.mp4');
    assert.equal(record.url,'https://www.tiktok.com/@author/video/123');
    return {id:42,missing:!exists};
  }};
  const first = createDownloadLedger(deps);
  await Promise.all([first.remember(7),first.remember(7,{url:'https://www.tiktok.com/@author/video/123',title:'作品'})]);
  let records = await first.reconcile();
  assert.equal(records[0].sync,'pending');
  assert.equal(calls,0);
  const restarted = createDownloadLedger(deps);
  open = true;
  records = await restarted.reconcile();
  assert.equal(records[0].asset,42);
  assert.equal(records[0].sync,'imported');
  exists = false; files[0].exists = false;
  records = await restarted.reconcile();
  assert.equal(records[0].exists,false);
  assert.equal(records[0].asset,42);
  files.length = 0; // Browser history removal must not erase library receipts.
  records = await restarted.reconcile();
  assert.equal(records.length,1);
  assert.equal(records[0].asset,42);
});

test('interrupted downloads and non-media exports never enter the media library', async () => {
  const data = {};
  const ledger = createDownloadLedger({
    storage:{async get(key){return {[key]:data[key]};},async set(value){Object.assign(data,value);}},
    search:async ({id}) => [{id,state:id===1?'interrupted':'complete',filename:id===1?'/Downloads/failed.mp4':'/Downloads/export.csv'}],
    sync:async () => assert.fail('must not import'),
  });
  await Promise.all([ledger.remember(1),ledger.remember(2)]);
  const records = await ledger.reconcile();
  assert.equal(records.length,2);
  assert.equal(records.find(x=>x.id===2).sync,'file');
});
