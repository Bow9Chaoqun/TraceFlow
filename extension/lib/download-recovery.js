export function downloadFailure(message, code = 'unknown', cause) {
  return Object.assign(new Error(message, cause ? {cause} : undefined), {code});
}

export function interruptionCode(reason) {
  if (reason === 'USER_CANCELED') return 'cancelled';
  if (reason === 'SERVER_FORBIDDEN' || reason === 'SERVER_UNAUTHORIZED') return 'media_forbidden';
  if (reason?.startsWith('NETWORK_') || reason === 'SERVER_FAILED' || reason === 'CRASH') return 'network';
  if (reason?.startsWith('FILE_')) return 'disk';
  return 'unknown';
}

export async function waitForMedia(probe, {signal, wait = ms => new Promise(resolve => setTimeout(resolve, ms)), attempts = 150} = {}) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    signal?.throwIfAborted();
    const state = await probe();
    if (state?.ready || state?.url) return state;
    if (state?.errorCode && state.errorCode !== 'media_not_ready') throw downloadFailure(state.error, state.errorCode);
    if (attempt + 1 < attempts) await wait(400);
  }
  throw downloadFailure('播放器暂未提供媒体源，将稍后重新读取', 'media_not_ready');
}

export async function recoverDownload(run, {managed = false, signal, wait = ms => new Promise(resolve => setTimeout(resolve, ms))} = {}) {
  const attempts = managed ? 1 : 2;
  for (let attempt = 0; attempt < attempts; attempt++) {
    signal?.throwIfAborted();
    try { return await run(attempt); }
    catch (error) {
      if (attempt + 1 === attempts || !['media_not_ready','media_forbidden','network'].includes(error.code)) throw error;
      await wait(2000);
    }
  }
}

// The checkpoint survives service-worker restarts; completed downloads are acknowledged,
// never started a second time. Only one invocation in the current worker owns it.
export function createBrowserWorkRunner({api, native, connected, download, waitFile}) {
  const key = 'traceflow_browser_work';
  let busy = false;
  return async function processBrowserWork() {
    if (busy || !connected()) return;
    busy = true;
    let record, heartbeat, acknowledged = false, completed = false;
    const controller = new AbortController();
    const persist = () => api.storage.local.set({[key]:record});
    const check = async () => {
      if (!(record.protocol >= 2)) return;
      try {
        if (!(await native('browser-work',{active:record.token}))?.active) controller.abort(downloadFailure('下载已暂停或取消','cancelled'));
      } catch (cause) { controller.abort(downloadFailure('应用连接已中断','cancelled',cause)); }
    };
    try {
      record = (await api.storage.local.get(key))[key];
      if (!record) {
        const request = await native('browser-work');
        if (!request?.token) return;
        record = {token:request.token,url:request.url,protocol:request.protocol || 1,ids:[]};
        await persist();
      }
      await check();
      controller.signal.throwIfAborted();
      heartbeat = setInterval(check,5000);
      if (!record.ids.length) {
        const result = await download(record.url,undefined,{
          managed:true,signal:controller.signal,
          onDownload:async id => { if (!record.ids.includes(id)) record.ids.push(id); await persist(); },
          onTab:async id => { record.tabId=id; await persist(); },
        });
        for (const id of [...(result.downloads || []).map(file => file.id),result.downloadId].filter(Number.isInteger)) {
          if (!record.ids.includes(id)) record.ids.push(id);
        }
        await persist();
      }
      if (!record.ids.length) throw downloadFailure('浏览器没有返回下载记录','network');
      await Promise.all(record.ids.map(id => waitFile(id,controller.signal)));
      controller.signal.throwIfAborted();
      const files = await Promise.all(record.ids.map(async id => (await api.downloads.search({id}))[0]));
      if (files.some(file => file?.state !== 'complete' || !file.filename)) throw downloadFailure('浏览器下载未完成','network');
      completed = true;
      await native('browser-work',{done:record.token,paths:files.map(file => file.filename)});
      acknowledged = true;
    } catch (error) {
      if (controller.signal.aborted && record) {
        for (const id of record.ids) {
          const file=(await api.downloads.search({id}))[0];
          if (file?.state==='in_progress') await api.downloads.cancel(id).catch(() => {});
        }
      }
      if (record?.token && !completed) {
        try { await native('browser-work',{done:record.token,error:error.message,failureCode:error.code || 'unknown'}); acknowledged=true; }
        catch { /* Keep completed download IDs until the desktop can acknowledge them. */ }
      }
    } finally {
      clearInterval(heartbeat);
      try {
        if (record?.tabId != null) {
          const tab=await api.tabs.get(record.tabId).catch(() => null);
          if (tab && URL.canParse(tab.url) && URL.canParse(record.url) && new URL(tab.url).pathname===new URL(record.url).pathname && new URL(tab.url).hostname===new URL(record.url).hostname) await api.tabs.remove(tab.id).catch(() => {});
        }
        if (acknowledged && record && (await api.storage.local.get(key))[key]?.token===record.token) await api.storage.local.remove(key);
      } finally { busy = false; }
    }
  };
}
