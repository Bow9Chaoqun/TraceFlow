// Durable download receipts. Never launch the app just to synchronise a receipt.
export function createDownloadLedger({storage, search, sync}) {
  const key = 'traceflow_downloads';
  const MAX = 500, SHOWN = 30, RECHECK = 3600000;
  const settled = record => ['interrupted','erased'].includes(record.state) || ['imported','removed','file','missing'].includes(record.sync);
  const newest = records => Object.values(records).sort((a,b) => b.at-a.at || b.id-a.id);
  let queue = Promise.resolve();
  const serial = fn => { const next = queue.then(fn); queue = next.catch(() => {}); return next; };
  const read = async () => (await storage.get(key))[key] || {};
  function remember(id, meta = {}) {
    if (!Number.isInteger(id)) return Promise.resolve();
    return serial(async () => {
      const records = await read();
      records[id] = {...records[id], id, at: records[id]?.at || Date.now(), ...meta};
      await storage.set({[key]:records});
    });
  }
  // refresh: the panel is open, so also check the imported works it shows against the library.
  function reconcile({refresh = false} = {}) {
    return serial(async () => {
      const records = await read();
      const shown = new Set(refresh ? newest(records).slice(0,SHOWN) : []);
      for (const record of Object.values(records)) {
        const [file] = await search({id:record.id});
        const existed = record.exists;
        if (file) {
          record.state = file.state;
          record.path = file.filename || record.path;
          record.exists = file.exists !== false;
          record.error = file.error || '';
          if (!record.url && /^https?:/.test(file.referrer || '')) record.url = file.referrer;
        } else if (record.state !== 'complete' && record.state !== 'interrupted') {
          record.state = 'erased'; // The browser history was cleared before the download finished.
        }
        // The user took this work out of the library; never import it again.
        if (record.state !== 'complete' || !record.path || record.sync === 'removed') continue;
        if (!/\.(mp4|webm|mov|mkv|m4v|m4a|mp3|aac|ogg|wav|flac|jpe?g|png|webp|gif|avif|heic|heif)$/i.test(record.path)) { record.sync = 'file'; continue; }
        if (record.sync === 'imported' && record.exists === existed && !shown.has(record) && Date.now() - (record.checked || 0) < RECHECK) continue;
        try {
          const result = await sync({path:record.path,url:record.url || '',title:record.title || '',asset:record.asset || null});
          record.asset = result.id || record.asset;
          record.exists = !result.missing;
          record.sync = result.removed ? 'removed' : result.id ? 'imported' : result.missing ? 'missing' : 'pending';
          record.syncError = '';
          record.checked = Date.now();
        } catch (error) {
          // Keep the receipt, including the original path, across app/browser restarts.
          record.sync = record.asset ? 'imported' : 'pending';
          record.syncError = error.code === 'APP_NOT_RUNNING' ? '' : error.message;
        }
      }
      // Drop the oldest finished receipts; anything still downloading or waiting for the app stays.
      const list = newest(records);
      const old = new Set(list.slice(MAX).filter(settled));
      for (const record of old) delete records[record.id];
      await storage.set({[key]:records});
      return list.filter(record => !old.has(record));
    });
  }
  return {remember,reconcile};
}

// Shared by the imported platform adapters and the main service worker.
export const downloadLedger = createDownloadLedger({
  storage: {get:key => chrome.storage.local.get(key),set:values => chrome.storage.local.set(values)},
  search:query => chrome.downloads.search(query),
  sync: async payload => {
    if (!nativeSync) throw new Error('等待应用打开后入库');
    return nativeSync(payload);
  },
});
let nativeSync;
export function connectDownloadLibrary(sync) { nativeSync = sync; }
