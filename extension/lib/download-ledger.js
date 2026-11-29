// Durable download receipts. Never launch the app just to synchronise a receipt.
export function createDownloadLedger({storage, search, sync}) {
  const key = 'traceflow_downloads';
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
  function reconcile() {
    return serial(async () => {
      const records = await read();
      for (const record of Object.values(records)) {
        const [file] = await search({id:record.id});
        if (file) {
          record.state = file.state;
          record.path = file.filename || record.path;
          record.exists = file.exists !== false;
          record.error = file.error || '';
          if (!record.url && /^https?:/.test(file.referrer || '')) record.url = file.referrer;
        }
        if (record.state !== 'complete' || !record.path) continue;
        if (!/\.(mp4|webm|mov|mkv|m4v|m4a|mp3|aac|ogg|wav|flac|jpe?g|png|webp|gif|avif|heic|heif)$/i.test(record.path)) { record.sync = 'file'; continue; }
        try {
          const result = await sync({path:record.path,url:record.url || '',title:record.title || '',asset:record.asset || null});
          record.asset = result.id || record.asset;
          record.exists = !result.missing;
          record.sync = result.id ? 'imported' : result.missing ? 'missing' : 'pending';
          record.syncError = '';
        } catch (error) {
          // Keep the receipt, including the original path, across app/browser restarts.
          record.sync = record.asset ? 'imported' : 'pending';
          record.syncError = error.code === 'APP_NOT_RUNNING' ? '' : error.message;
        }
      }
      await storage.set({[key]:records});
      return Object.values(records).sort((a,b) => b.at-a.at);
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
