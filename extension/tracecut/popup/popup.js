(() => {
  'use strict';

  if (!('switch' in HTMLInputElement.prototype)) {
    import('./input-switch-polyfill.js');
  }

  async function sourceTab() {
    const id = Number(new URL(location.href).searchParams.get('sourceTabId'));
    return id ? await chrome.tabs.get(id).catch(() => null) : (await chrome.tabs.query({active:true,currentWindow:true}))[0];
  }
  async function bridge(message) {
    const tab = await sourceTab();
    const response = await chrome.runtime.sendMessage({...message,tabId:tab?.id});
    if (!response?.ok) throw new Error(response?.e || '操作失败');
    return response.v;
  }
  const mediaStatus = document.getElementById('browser-media-status');
  function status(text) { mediaStatus.textContent = text; mediaStatus.classList.remove('hidden'); }
  async function transfer(message,button) {
    button.disabled = true;
    status('正在下载…');
    try {
      const result = await bridge(message);
      status(result.mode === 'native' ? '已交给本机后台处理，无需打开应用面板。' : result.complete ? '已保存；应用打开后自动同步素材库。' : '已提交浏览器下载，请查看浏览器下载列表。');
    } catch (error) { status(error.message); }
    finally { button.disabled = false; }
  }
  async function loadMedia() {
    const list = document.getElementById('browser-media');
    list.replaceChildren();
    try {
      const state = await bridge({t:'browser-state'});
      // Feeds and profiles are supported pages, but only a work ID or a share link can be downloaded.
      const pageUrl = state.page?.url || '';
      const canonical = FBIGParser.isVideoOrPostUrl(pageUrl) &&
        (FBIGParser.extractTargetId(pageUrl) || new URL(pageUrl).pathname.startsWith('/share/'));
      const items = canonical ? [{id:'work',name:state.page.title || '当前作品',url:state.page.url}] : state.items || [];
      for (const item of items) {
        const row = document.createElement('li'); row.className = 'log-row';
        const label = document.createElement('span'); label.className = 'log-meta'; label.textContent = item.name || item.site || item.kind;
        const button = document.createElement('button'); button.className = 'ghost-action'; button.textContent = item.hls || item.src === 'page' && !FBIGParser.detectPlatform(item.url) ? '后台下载' : '下载';
        button.onclick = () => transfer(item.id === 'work' ? {t:'standalone-download',url:item.url} : {t:'browser-download',itemId:item.id},button);
        row.append(label,button); list.append(row);
      }
      if (!list.children.length) { const empty = document.createElement('li'); empty.className = 'empty-hint'; empty.textContent = '播放网页媒体后刷新；七平台作品也可直接粘贴链接下载。'; list.append(empty); }
    } catch (error) { status(error.message); }
  }
  document.getElementById('media-refresh').onclick = loadMedia;
  document.getElementById('download-any-btn').onclick = event => {
    const url = FBIGParser.extractFirstUrl(document.getElementById('url-input').value);
    if (!url) { status('请先粘贴作品或媒体链接。'); return; }
    transfer({t:'standalone-download',url},event.currentTarget);
  };
  document.getElementById('desktop-tools').onclick = async () => {
    try { await bridge({t:'open',target:{page:'library'}}); } catch (error) { status(error.message); }
  };
  document.getElementById('desktop-ai').onclick = async () => {
    try { await bridge({t:'open',target:{page:'agent'}}); } catch (error) { status(error.message); }
  };
  loadMedia();
  async function loadDownloadRecords(sync = true) {
    const list = document.getElementById('download-record-list');
    try {
      const records = sync ? await bridge({t:'download-records'}) : Object.values((await chrome.storage.local.get('traceflow_downloads')).traceflow_downloads || {}).sort((a,b) => b.at-a.at);
      list.replaceChildren();
      for (const record of records.slice(0,30)) {
        const row = document.createElement('li'); row.className = 'log-row';
        const label = document.createElement('span'); label.className = 'log-meta';
        label.textContent = record.title || record.path?.split(/[\\/]/).pop() || '下载中';
        const detail = document.createElement('small');
        detail.textContent = record.state === 'interrupted' ? '下载失败' : record.state === 'erased' ? '浏览器记录已清除' : record.exists === false ? '本地文件已删除' : record.sync === 'removed' ? '已从素材库移除' : record.sync === 'imported' ? '已入素材库' : record.sync === 'file' ? '已保存文件' : record.state === 'complete' ? '等待应用入库' : '下载中';
        detail.title = record.syncError || record.error || '';
        row.append(label,detail); list.append(row);
      }
      if (!records.length) { const row = document.createElement('li'); row.className = 'empty-hint'; row.textContent = '下载完成后会在这里记录保存和入库状态。'; list.append(row); }
    } catch (error) { status(error.message); }
  }
  document.getElementById('download-record-refresh').onclick = () => loadDownloadRecords();
  chrome.storage.onChanged.addListener((changes,area) => { if (area === 'local' && changes.traceflow_downloads) renderDownloadRecordsSoon(); });
  let recordTimer;
  function renderDownloadRecordsSoon() { clearTimeout(recordTimer); recordTimer = setTimeout(loadSavedDownloadRecords,200); }
  async function loadSavedDownloadRecords() { await loadDownloadRecords(false); }
  loadDownloadRecords();

  const HISTORY_KEY = 'lookup_history';
  const COLLECTED_KEY = 'collected_items';
  const AUTO_COLLECT_KEY = 'auto_collect_enabled';

  const currentTabCaption = document.getElementById('current-tab-caption');
  const currentTabBody = document.getElementById('current-tab-body');
  const refreshTabBtn = document.getElementById('refresh-tab-btn');
  const lookupForm = document.getElementById('lookup-form');
  const urlInput = document.getElementById('url-input');
  const lookupBtn = document.getElementById('lookup-btn');
  const tabFallbackChk = document.getElementById('tab-fallback-chk');
  const lookupStatus = document.getElementById('lookup-status');
  const lookupResult = document.getElementById('lookup-result');
  const historyList = document.getElementById('history-list');
  const clearHistoryBtn = document.getElementById('clear-history-btn');

  const tabLookupBtn = document.getElementById('tab-lookup');
  const tabArchiveBtn = document.getElementById('tab-archive');
  const paneLookup = document.getElementById('pane-lookup');
  const paneArchive = document.getElementById('pane-archive');

  const collectedCountEl = document.getElementById('collected-count');
  const autoCollectChk = document.getElementById('auto-collect-chk');
  const exportCsvBtn = document.getElementById('export-csv-btn');
  const copyAllBtn = document.getElementById('copy-all-btn');
  const clearCollectedBtn = document.getElementById('clear-collected-btn');
  const collectedList = document.getElementById('collected-list');

  const tabs = [
    {name:'lookup',button:tabLookupBtn,pane:paneLookup},
    {name:'archive',button:tabArchiveBtn,pane:paneArchive},
    {name:'downloads',button:document.getElementById('tab-downloads'),pane:document.getElementById('pane-downloads')},
  ];
  function switchPane(target, moveFocus = false) {
    for (const tab of tabs) {
      const selected = tab.name === target;
      tab.button.classList.toggle('is-active',selected);
      tab.button.setAttribute('aria-selected',String(selected));
      tab.button.tabIndex = selected ? 0 : -1;
      tab.pane.classList.toggle('hidden',!selected);
      if (selected && moveFocus) tab.button.focus();
    }
    if (target === 'downloads') loadDownloadRecords();
  }
  tabs.forEach((tab,index) => {
    tab.button.addEventListener('click',() => switchPane(tab.name));
    tab.button.addEventListener('keydown',event => {
      const keys = ['ArrowRight','ArrowLeft','Home','End'];
      if (!keys.includes(event.key)) return;
      event.preventDefault();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length-1 : (index+(event.key === 'ArrowRight' ? 1 : -1)+tabs.length)%tabs.length;
      switchPane(tabs[next].name,true);
    });
  });

  function platformShortTag(platform) {
    if (platform === 'douyin') return '抖音';
    if (platform === 'kuaishou') return '快手';
    if (platform === 'xiaohongshu') return '小红书';
    if (platform === 'instagram') return 'Instagram';
    if (platform === 'tiktok') return 'TikTok';
    if (platform === 'x') return 'X';
    return 'Facebook';
  }

  function platformFilePrefix(platform) {
    if (platform === 'douyin') return 'dy';
    if (platform === 'kuaishou') return 'ks';
    if (platform === 'xiaohongshu') return 'xhs';
    if (platform === 'instagram') return 'ig';
    if (platform === 'tiktok') return 'tk';
    if (platform === 'x') return 'x';
    return 'fb';
  }

  function platformFullName(platform) {
    if (platform === 'douyin') return '抖音 (Douyin)';
    if (platform === 'kuaishou') return '快手 (Kuaishou)';
    if (platform === 'xiaohongshu') return '小红书 (Xiaohongshu)';
    if (platform === 'instagram') return 'Instagram';
    if (platform === 'tiktok') return 'TikTok';
    if (platform === 'x') return 'X (Twitter)';
    return 'Facebook';
  }

  // Saved records keep the wording from collection time, so recompute it for display.
  function currentRelative(item) {
    const date = new Date(String(item.dateTimeStr).replace(' ', 'T'));
    return Number.isNaN(date.getTime()) ? item.relative : FBIGParser.formatRelativeTime(date);
  }

  function makeCopyButton(label, value, className = 'chip-btn') {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = className;
    btn.textContent = label;
    btn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(value);
        const original = btn.textContent;
        btn.textContent = '已复制';
        setTimeout(() => {
          btn.textContent = original;
        }, 1200);
      } catch {
        btn.textContent = '复制失败';
      }
    });
    return btn;
  }

  function renderReadout(container, result, sourceTabId = null, shareUrl = result.url) {
    container.replaceChildren();

    const wrap = document.createElement('div');
    wrap.className = 'readout';

    const mainRow = document.createElement('div');
    mainRow.className = 'readout-main';

    const timeEl = document.createElement('time');
    timeEl.className = 'timecode';
    timeEl.textContent = result.dateTimeStr;
    timeEl.dateTime = result.dateTimeStr.replace(' ','T');
    timeEl.title = `解析来源：${result.source}`;

    const chip = document.createElement('span');
    chip.className = 'platform-chip';
    chip.textContent = platformShortTag(result.platform);

    mainRow.append(timeEl, chip);

    const subRow = document.createElement('div');
    subRow.className = 'readout-sub';
    const relSpan = document.createElement('span');
    relSpan.textContent = `${currentRelative(result)}发布`;
    const srcSpan = document.createElement('details');
    srcSpan.className = 'source-hint';
    const summary = document.createElement('summary'); summary.textContent = '时间依据';
    const source = document.createElement('p'); source.textContent = result.source;
    srcSpan.append(summary,source);
    subRow.append(relSpan,srcSpan);

    const actionRow = document.createElement('div');
    actionRow.className = 'readout-actions';
    actionRow.append(
      makeCopyButton('复制完整时间', result.dateTimeStr),
      makeCopyButton(`复制 ${result.ymd}`, result.ymd)
    );

    if (container === currentTabBody) {
      document.getElementById('browser-media').hidden = true;
      document.getElementById('browser-media-heading').parentElement.hidden = true;
    }
    const hasImages = Array.isArray(result.imageUrls) && result.imageUrls.length > 0;
    const canDelegateToTab = Boolean(sourceTabId);

    const localMedia = FBIGParser.usesLocalMedia(result.platform);
    if (localMedia || hasImages || result.videoUrl || canDelegateToTab) {
      const dlBtn = document.createElement('button');
      dlBtn.type = 'button';
      dlBtn.className = 'capture-btn';
      const defaultTxt = hasImages ? `下载图文（${result.imageUrls.length} 张）` : '下载当前作品';
      dlBtn.textContent = defaultTxt;
      dlBtn.addEventListener('click', async () => {
        dlBtn.disabled = true;
        dlBtn.textContent = '正在保存...';
        try {
          if (localMedia) {
            const outcome = await chrome.runtime.sendMessage({ type: 'DOWNLOAD_LOCAL_WORK', url: shareUrl, published: result.unix });
            dlBtn.textContent = outcome.ok ? defaultTxt : outcome.label;
            dlBtn.title = outcome.ok ? '' : outcome.label;
          } else if (result.platform === 'tiktok' && !hasImages && !result.url?.includes('/photo/')) {
            const response = await chrome.runtime.sendMessage({type:'DOWNLOAD_TIKTOK_WORK', url:result.url, videoUrl:result.videoUrl, sourceTabId});
            if (!response?.ok) throw new Error(response?.error || '下载失败');
            dlBtn.textContent = defaultTxt;
          } else if (canDelegateToTab) {
            const tabResp = await chrome.tabs.sendMessage(sourceTabId, { type: 'TRIGGER_TAB_DOWNLOAD' });
            dlBtn.textContent = tabResp?.label || (tabResp?.ok ? '已保存' : '下载失败');
          } else if (hasImages) {
            const total = result.imageUrls.length;
            const targetId = FBIGParser.extractTargetId(result.url || '') || Date.now();
            const plat = platformFilePrefix(result.platform);
            let okCount = 0;
            for (let i = 0; i < total; i++) {
              dlBtn.textContent = `下载 ${i + 1}/${total}`;
              const imgUrl = result.imageUrls[i];
              const idxStr = String(i + 1).padStart(2, '0');
              const ext = FBIGParser.imageUrlExtension(imgUrl);
              const resp = await chrome.runtime.sendMessage({
                type: 'DOWNLOAD_VIDEO',
                url: imgUrl,
                filename: `${plat}-${result.ymd}-${targetId}-${idxStr}` + (ext ? '.' + ext : '')
              });
              if (resp?.ok) okCount++;
              if (i + 1 < total) await new Promise((r) => setTimeout(r, 200));
            }
            dlBtn.textContent = okCount > 0 ? `已保存 ${okCount} 张` : '下载失败';
          } else if (result.videoUrl) {
            const targetId = FBIGParser.extractTargetId(result.url || '') || Date.now();
            const plat = platformFilePrefix(result.platform);
            const resp = await chrome.runtime.sendMessage({
              type: 'DOWNLOAD_VIDEO',
              url: result.videoUrl,
              filename: `${plat}-${result.ymd}-${targetId}.mp4`
            });
            dlBtn.textContent = resp?.ok ? '已开始下载' : '下载失败';
          }
        } catch (error) {
          dlBtn.textContent = error.message || '下载失败';
          dlBtn.title = dlBtn.textContent;
        }
        setTimeout(() => {
          dlBtn.textContent = defaultTxt;
          dlBtn.disabled = false;
        }, 1800);
      });
      actionRow.prepend(dlBtn);
    }

    wrap.append(mainRow, subRow, actionRow);
    container.appendChild(wrap);
  }

  async function detectCurrentTab() {
    currentTabCaption.textContent = '当前页面';
    currentTabBody.className = 'monitor-empty';
    currentTabBody.textContent = '正在读取当前标签页...';

    const tab = await sourceTab();
    if (!tab?.id || !tab.url) {
      currentTabBody.textContent = '无法读取当前标签页，请在下方粘贴链接解析。';
      return;
    }

    const platform = FBIGParser.detectPlatform(tab.url);
    if (!platform) {
      currentTabBody.textContent = '打开抖音、快手、小红书、TK、IG、FB 或 X 视频页即可自动显示时间码。';
      return;
    }

    try {
      const resp = await chrome.tabs.sendMessage(tab.id, { type: 'GET_PAGE_DATE' });
      if (resp?.ok && resp.result) {
        currentTabBody.className = '';
        renderReadout(currentTabBody, resp.result, tab.id);
        return;
      }
    } catch {
      try {
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          files: ['tracecut/shared/parser.js', 'tracecut/content/content.js']
        });
        const retry = await chrome.tabs.sendMessage(tab.id, { type: 'GET_PAGE_DATE' });
        if (retry?.ok && retry.result) {
          currentTabBody.className = '';
          renderReadout(currentTabBody, retry.result, tab.id);
          return;
        }
      } catch {
        // Ignore restricted tab injection errors
      }
    }

    currentTabBody.textContent = `当前位于 ${platformShortTag(platform)}，点开具体视频或帖子即可读取发布时间。`;
  }

  function renderLogRows(listEl, items, emptyText) {
    listEl.replaceChildren();
    const isEmpty = items.length === 0;
    listEl.classList.toggle('is-empty', isEmpty);

    if (isEmpty) {
      const li = document.createElement('li');
      li.className = 'empty-hint';
      li.textContent = emptyText;
      listEl.appendChild(li);
      return;
    }

    for (const item of items) {
      const li = document.createElement('li');
      li.className = 'log-row';

      const meta = document.createElement('div');
      meta.className = 'log-meta';

      const top = document.createElement('div');
      top.className = 'log-top';

      const plat = document.createElement('span');
      plat.className = 'log-plat';
      plat.textContent = platformShortTag(item.platform);

      const time = document.createElement('span');
      time.className = 'log-time';
      time.textContent = item.dateTimeStr;

      const rel = document.createElement('span');
      rel.className = 'log-rel';
      rel.textContent = currentRelative(item);

      top.append(plat, time, rel);

      const urlEl = document.createElement('div');
      urlEl.className = 'log-url';
      urlEl.textContent = item.url;
      urlEl.title = item.url;

      meta.append(top, urlEl);

      const copyBtn = makeCopyButton('复制', `${item.dateTimeStr}\t${item.url}`, 'row-copy-btn');

      li.append(meta, copyBtn);
      listEl.appendChild(li);
    }
  }

  async function loadHistory() {
    const data = await chrome.storage.local.get(HISTORY_KEY);
    const items = Array.isArray(data[HISTORY_KEY]) ? data[HISTORY_KEY] : [];
    clearHistoryBtn.disabled = items.length === 0;
    if (items.length) document.getElementById('history-clear-status').textContent = '';
    renderLogRows(
      historyList,
      items,
      '暂无手动解析记录'
    );
  }

  async function loadCollected() {
    const data = await chrome.storage.local.get([COLLECTED_KEY, AUTO_COLLECT_KEY]);
    autoCollectChk.checked = data[AUTO_COLLECT_KEY] !== false;

    const items = Array.isArray(data[COLLECTED_KEY]) ? data[COLLECTED_KEY] : [];
    const isEmpty = items.length === 0;
    collectedCountEl.textContent = String(items.length);
    exportCsvBtn.disabled = isEmpty;
    copyAllBtn.disabled = isEmpty;
    clearCollectedBtn.disabled = isEmpty;
    if (!isEmpty) document.getElementById('archive-clear-status').textContent = '';

    renderLogRows(
      collectedList,
      items,
      '浏览视频或图文时，精确发布日期与链接会自动归档于此'
    );
  }

  async function openProfile(raw) {
    let url = FBIGParser.extractFirstUrl(raw);
    if (!url) return false;
    const parsed = new URL(url);
    const host = parsed.hostname;
    if (['v.douyin.com','v.kuaishou.com','xhslink.com','xhslink.cn','vm.tiktok.com','vt.tiktok.com','t.co'].includes(host) ||
        (FBIGParser.detectPlatform(url) === 'facebook' && parsed.pathname.startsWith('/share/'))) {
      try {
        const response = await fetch(url, {signal: AbortSignal.timeout(6000)});
        url = response.url;
        await response.body?.cancel();
      } catch { return false; }
    }
    const key = FBIGParser.profileKey(url);
    if (!key) return false;
    if (key.startsWith('douyin/')) url = 'https://www.douyin.com/user/' + key.slice(7);
    await chrome.tabs.create({url: chrome.runtime.getURL('tracecut/profile/list.html') + '#' + encodeURIComponent(url)});
    return true;
  }

  async function handleLookup(e) {
    if (e) e.preventDefault();
    const rawUrl = urlInput.value.trim();
    if (!rawUrl) {
      lookupStatus.textContent = '请先粘贴需要解析的视频或图文链接。';
      lookupStatus.className = 'notice error';
      lookupResult.classList.add('hidden');
      return;
    }

    lookupBtn.disabled = true;
    lookupBtn.textContent = '解析中';
    lookupStatus.textContent = '正在提取原始发布时间与媒体源...';
    lookupStatus.className = 'notice';
    lookupResult.classList.add('hidden');

    try {
      if (await openProfile(rawUrl)) {
        lookupStatus.classList.add('hidden');
        return;
      }
      const resp = await chrome.runtime.sendMessage({
        type: 'LOOKUP_URL',
        url: rawUrl,
        useTabFallback: tabFallbackChk.checked
      });

      if (resp?.ok && resp.result) {
        lookupStatus.classList.add('hidden');
        lookupResult.classList.remove('hidden');
        renderReadout(lookupResult, resp.result, null, FBIGParser.extractFirstUrl(rawUrl));
        await loadHistory();
      } else {
        lookupStatus.textContent = resp?.error || '未能解析该链接，请检查链接是否有效。';
        lookupStatus.className = 'notice error';
      }
    } catch (err) {
      lookupStatus.textContent = `解析出错：${err?.message || '请刷新重试'}`;
      lookupStatus.className = 'notice error';
    } finally {
      lookupBtn.disabled = false;
      lookupBtn.textContent = '解析';
    }
  }

  function csvEscape(val) {
    const str = String(val ?? '');
    return `"${str.replace(/"/g, '""')}"`;
  }

  autoCollectChk.addEventListener('change', async () => {
    await chrome.storage.local.set({ [AUTO_COLLECT_KEY]: autoCollectChk.checked });
  });

  exportCsvBtn.addEventListener('click', async () => {
    const data = await chrome.storage.local.get(COLLECTED_KEY);
    const items = Array.isArray(data[COLLECTED_KEY]) ? data[COLLECTED_KEY] : [];
    if (items.length === 0) return;

    const header = ['平台', '发布时间', '日期', 'YYYYMMDD', '相对时间', '链接', '页面标题', '来源'];
    const rows = items.map((i) => [
      platformFullName(i.platform),
      i.dateTimeStr,
      i.dateStr,
      i.ymd,
      currentRelative(i),
      i.url,
      i.title || '',
      i.source || ''
    ]);
    const csv = '\uFEFF' + [header, ...rows].map((r) => r.map(csvEscape).join(',')).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `tracecut-archive-${new Date().toLocaleDateString('sv-SE')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  });

  copyAllBtn.addEventListener('click', async () => {
    const data = await chrome.storage.local.get(COLLECTED_KEY);
    const items = Array.isArray(data[COLLECTED_KEY]) ? data[COLLECTED_KEY] : [];
    if (items.length === 0) return;

    const lines = items.map((i) => `${platformShortTag(i.platform)}\t${i.dateTimeStr}\t${i.dateStr}\t${i.url}`);
    await navigator.clipboard.writeText(lines.join('\n'));
    const old = copyAllBtn.textContent;
    copyAllBtn.textContent = '已复制表格';
    setTimeout(() => {
      copyAllBtn.textContent = old;
    }, 1200);
  });

  clearCollectedBtn.addEventListener('click', async () => {
    const status = document.getElementById('archive-clear-status');
    try {
      const result = await chrome.runtime.sendMessage({ type: 'CLEAR_COLLECTED' });
      if (!result?.ok) throw new Error();
      status.textContent = '采集库已清空';
      await loadCollected();
    } catch {
      status.textContent = '采集库清空失败，请重试';
    }
  });

  refreshTabBtn.addEventListener('click', detectCurrentTab);
  const localDownloadBtn = document.getElementById('local-download-btn');
  urlInput.addEventListener('input', () => {
    const url = FBIGParser.extractFirstUrl(urlInput.value);
    const platform = FBIGParser.detectPlatform(url);
    localDownloadBtn.classList.toggle('hidden', Boolean(FBIGParser.profileKey(url)) || !FBIGParser.usesLocalMedia(platform));
  });
  localDownloadBtn.addEventListener('click', async () => {
    localDownloadBtn.disabled = true;
    lookupStatus.className = 'notice';
    lookupStatus.textContent = '正在解析，文件将出现在浏览器下载列表…';
    try {
      if (await openProfile(urlInput.value)) return;
      const result = await chrome.runtime.sendMessage({ type: 'DOWNLOAD_LOCAL_WORK', url: urlInput.value });
      lookupStatus.textContent = result.ok ? '' : result.label;
      lookupStatus.className = result.ok ? 'notice hidden' : 'notice error';
    } catch {
      lookupStatus.textContent = '无法联系扩展后台';
    } finally {
      localDownloadBtn.disabled = false;
    }
  });
  lookupForm.addEventListener('submit', handleLookup);
  clearHistoryBtn.addEventListener('click', async () => {
    const status = document.getElementById('history-clear-status');
    try {
      await chrome.storage.local.remove(HISTORY_KEY);
      status.textContent = '手动解析记录已清空';
      await loadHistory();
    } catch {
      status.textContent = '解析记录清空失败，请重试';
    }
  });

  function showTransferError(message) {
    const notice = document.getElementById('transfer-error');
    notice.textContent = message || '';
    notice.classList.toggle('hidden', !message);
  }
  chrome.storage.session.get('latestTransferError').then(data => showTransferError(data.latestTransferError));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && changes.latestTransferError) {
      showTransferError(changes.latestTransferError.newValue);
    }
    if (area !== 'local') return;
    if (changes[COLLECTED_KEY] || changes[AUTO_COLLECT_KEY]) {
      loadCollected();
    }
    if (changes[HISTORY_KEY]) {
      loadHistory();
    }
  });

  switchPane('lookup');
  detectCurrentTab();
  loadCollected();
  loadHistory();
})();
