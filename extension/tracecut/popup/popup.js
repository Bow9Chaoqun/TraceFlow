import { icon } from '../../lib/kit.js';
import { tr, N_, tAny, setLang, lang, browserLang } from '../../lib/i18n.js';
import { localize, ago, failureText } from '../../lib/tracecut-text.js';

// The language TraceFlow uses, kept by background.js. The page is written in Chinese and put into it here.
await setLang((await chrome.storage.local.get('lang')).lang || browserLang());
const PAGE_TEXT = [
  N_('溯光'), N_('打开素材库'), N_('素材库'), N_('打开 AI 助手'), N_('设置'), N_('自动采集'), N_('浏览作品时记下发布时间和链接'), N_('后台标签页解析'), N_('直接读取失败时，短暂打开页面再读一次'),
  N_('工作区切换'), N_('本页'), N_('采集库'), N_('下载记录'), N_('粘贴的作品'), N_('返回本页'), N_('当前页面'), N_('全部下载'), N_('重新检测这个页面'), N_('正在读取当前标签页…'), N_('本页媒体'), N_('近期解析'), N_('清空解析记录'),
  N_('搜索标题、作者或链接'), N_('平台'), N_('更多'), N_('全部'), N_('同步入库'), N_('已保存的文件会自动入库；应用没开时，下次打开再同步。'),
  N_('粘贴作品链接、分享口令或作者主页'), N_('作品链接、分享口令或作者主页'), N_('查看数据'), N_('直接下载'), N_('导出 CSV'), N_('取消'),
];
function translatePage() {
  document.documentElement.lang = lang();
  document.title = 'TraceFlow';
  document.querySelector('.brand-en').hidden = lang() !== 'zh-CN' && lang() !== 'zh-TW';
  const known = new Set(PAGE_TEXT);
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) if (known.has(node.data.trim())) node.data = tAny(node.data.trim());
  for (const el of document.querySelectorAll('[aria-label], [title], [placeholder]')) {
    for (const name of ['aria-label', 'title', 'placeholder']) if (known.has(el.getAttribute(name))) el.setAttribute(name, tAny(el.getAttribute(name)));
  }
}
translatePage();

(() => {
  for (const el of document.querySelectorAll('[data-icon]')) el.prepend(icon(el.dataset.icon, el.classList.contains('small') ? 15 : el.classList.contains('top-btn') ? 16 : 18));

  // One row shape for media, archive and download lists.
  // Which site a row is about: its short name, with a thin line in the site's own colour. The colour only helps the eye.
  const SITES = {
    instagram: ['IG', '#d6246e'], facebook: ['FB', '#0866ff'], tiktok: ['TT', '#e0234a'], douyin: [tr('抖音'), '#25e0da'],
    kuaishou: [tr('快手'), '#ff6a2b'], xiaohongshu: [tr('红书'), '#e0203b'], x: ['X', '#1d9bf0']
  };
  function listRow({ tile, site, tone, name, href, meta, title, action }) {
    const row = document.createElement('li');
    row.className = 'row';
    const mark = document.createElement('span');
    mark.className = 'row-tile';
    if (tone) mark.dataset.tone = tone;
    if (SITES[site]) {
      mark.textContent = SITES[site][0];
      mark.title = platformShortTag(site);
      mark.style.setProperty('--site', SITES[site][1]);
    } else mark.append(tile || icon('video', 16));
    const body = document.createElement('div');
    const label = document.createElement(href ? 'a' : 'span');
    label.className = 'row-name';
    label.textContent = name;
    label.title = title || name;
    if (href) Object.assign(label, { href, target: '_blank', rel: 'noopener noreferrer' });
    const line = document.createElement('div');
    line.className = 'row-meta';
    for (const text of meta.filter(Boolean)) line.append(Object.assign(document.createElement('span'), { textContent: text }));
    body.append(label, line);
    row.append(mark, body);
    const actions = document.createElement('div');
    actions.className = 'row-actions';
    actions.append(...[action].flat().filter(Boolean));
    if (actions.childElementCount) row.append(actions);
    return row;
  }
  function emptyRow(text) {
    const row = document.createElement('li');
    row.className = 'empty-hint';
    row.textContent = text;
    return row;
  }
  function iconButton(name, label) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'icon-btn';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.append(icon(name, 17));
    return button;
  }
  // Destructive buttons ask once in place instead of clearing on a stray click.
  function confirmClick(button, run) {
    const label = button.textContent;
    let timer;
    const reset = () => { clearTimeout(timer); button.textContent = label; delete button.dataset.armed; };
    button.addEventListener('click', () => {
      if (button.dataset.armed) { reset(); run(); return; }
      button.dataset.armed = '1';
      button.textContent = tr('再点一次确认清空');
      timer = setTimeout(reset, 3000);
    });
    button.addEventListener('blur', reset);
  }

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
    if (!response?.ok) throw new Error(response?.e || tr('操作失败'));
    return response.v;
  }
  const mediaStatus = document.getElementById('browser-media-status');
  function status(text) { mediaStatus.textContent = text; mediaStatus.classList.toggle('hidden', !text); if (text) mediaStatus.scrollIntoView({block:'nearest'}); }

  // A small list of commands below (or above) a button, with the arrow keys, Escape and the focus going back.
  let closeMenu = null;
  function openMenu(button, items) {
    if (closeMenu) { const same = closeMenu.button === button; closeMenu(); if (same) return; }
    const menu = document.createElement('div');
    menu.className = 'menu-list';
    menu.setAttribute('role', 'menu');
    const close = (back) => {
      menu.remove();
      closeMenu = null;
      button.setAttribute('aria-expanded', 'false');
      document.removeEventListener('pointerdown', outside, true);
      removeEventListener('resize', close);
      if (back === true) button.focus();
    };
    const outside = (event) => { if (!menu.contains(event.target) && !button.contains(event.target)) close(); };
    for (const { label, run, disabled, danger, line } of items) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = `menu-item${danger ? ' danger' : ''}${line ? ' line' : ''}`;
      item.setAttribute('role', 'menuitem');
      item.textContent = label;
      item.disabled = Boolean(disabled);
      item.addEventListener('click', () => { close(true); run(); });
      menu.append(item);
    }
    menu.addEventListener('keydown', (event) => {
      const able = [...menu.querySelectorAll('button:not(:disabled)')];
      const at = able.indexOf(document.activeElement);
      const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: able.length - 1 }[event.key];
      if (event.key === 'Tab') { close(); return; }
      if (event.key !== 'Escape' && next === undefined) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') close(true); else able[(next + able.length) % able.length]?.focus();
    });
    document.body.append(menu);
    const at = button.getBoundingClientRect();
    const below = innerHeight - at.bottom - 12;
    const up = menu.offsetHeight > below && at.top > below;
    menu.style.insetInlineStart = `${Math.max(8, Math.min(at.right - menu.offsetWidth, innerWidth - menu.offsetWidth - 8))}px`;
    menu.style.insetBlockStart = `${up ? Math.max(8, at.top - menu.offsetHeight - 4) : at.bottom + 4}px`;
    button.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', outside, true);
    addEventListener('resize', close);
    closeMenu = Object.assign(close, { button });
    menu.querySelector('button:not(:disabled)')?.focus();
  }

  // The plugin's own records of downloads: they say what has been saved and what is under way.
  let records = [];
  let doneWorks = new Set();
  const recordWatchers = new Set(); // what is drawn from the records: draws itself again when they change
  function takeRecords(stored) {
    records = Object.values(stored || {}).sort((a,b) => b.at-a.at);
    doneWorks = FBIGParser.doneWorks(records);
    for (const draw of recordWatchers) draw();
    showFailure();
  }
  const percentOf = (file) => file?.totalBytes > 0 ? Math.min(99, Math.floor(file.bytesReceived / file.totalBytes * 100)) : null;
  const visible = () => new Promise(resolve => document.hidden ? document.addEventListener('visibilitychange', () => resolve(), { once: true }) : resolve());
  // Follows one download of the browser, by its number, to its real end.
  async function follow(id, progress, wanted = () => true) {
    for (;;) {
      if (!wanted()) return;
      const [file] = await chrome.downloads.search({ id });
      if (!file) throw new Error('记录已丢失');
      if (file.state === 'complete') return;
      if (file.state === 'interrupted') throw Object.assign(new Error(failureText(file.error)), { canceled: file.error === 'USER_CANCELED' });
      progress(percentOf(file));
      await new Promise(resolve => setTimeout(resolve, 700));
      await visible();
    }
  }
  // Starts a download and resolves at its end. native: the app has taken it over, and its end is shown there.
  async function run(message, progress) {
    const result = await bridge(message);
    if (result.mode === 'native') return { native: true };
    if (!result.complete && Number.isInteger(result.downloadId)) await follow(result.downloadId, progress);
    return {};
  }

  const MEDIA = {video:['video',tr('视频')],audio:['music',tr('音频')],image:['image',tr('图片')]};
  const sizeText = bytes => !bytes ? '' : bytes >= 1048576 ? (bytes/1048576).toFixed(bytes >= 104857600 ? 0 : 1) + ' MB' : Math.max(1,Math.round(bytes/1024)) + ' KB';
  let hasReadout = false;
  let mediaCount = 0;
  // One subject at a time: the identified work, else the page's media, else a hint and what was done last.
  function arrange() {
    document.getElementById('browser-media').hidden = hasReadout || !mediaCount;
    document.getElementById('current-tab-body').hidden = !hasReadout && mediaCount > 0;
    document.getElementById('download-all-btn').hidden = hasReadout || mediaCount < 2;
    document.getElementById('recent').hidden = hasReadout || mediaCount > 0;
    if (!hasReadout) document.getElementById('current-tab-caption').textContent = mediaCount ? tr('本页媒体 {n} 个', { n: mediaCount }) : tr('当前页面');
  }

  // One line of the page's media, which tells how its own download is going.
  const mediaState = new Map(); // address -> { state: queued | running | done | app | failed, percent, reason }
  let mediaRows = [];
  function mediaRow(item) {
    const [mark,kind] = MEDIA[item.kind] || MEDIA.video;
    const native = item.hls || item.src === 'page' && !FBIGParser.detectPlatform(item.url);
    const name = item.name || item.site || kind;
    const button = iconButton('download', '');
    const about = [kind,item.dur,sizeText(item.size),native ? tr('由应用下载') : '',item.host];
    const node = listRow({tile:icon(mark,16),name,meta:about,action:button});
    const line = node.querySelector('.row-meta');
    const row = {
      url: item.url,
      get state() { return mediaState.get(item.url)?.state || ''; },
      // The list may have been read again meanwhile: whichever line shows this address now is drawn.
      set(state, extra = {}) { mediaState.set(item.url, { state, ...extra }); row.draw(); for (const other of mediaRows) if (other !== row && other.url === item.url) other.draw(); },
      draw() {
        const { state = '', percent, reason } = mediaState.get(item.url) || {};
        node.dataset.state = state;
        const words = { queued: tr('排队中'), running: percent == null ? tr('下载中') : tr('下载中 {percent}%', { percent }), done: tr('已下载'), app: tr('已交给应用'), failed: reason || tr('下载失败') }[state];
        line.replaceChildren(...[words, ...(state === 'failed' ? [] : about)].filter(Boolean).map((text, index) => Object.assign(document.createElement('span'), { textContent: text, className: words && !index ? 'state' : '' })));
        node.style.setProperty('--done', `${state === 'running' ? percent || 0 : 0}%`);
        const label = state === 'failed' ? tr('重试') : ['done','app'].includes(state) ? tr('重新下载') : native ? tr('后台下载：{name}', { name }) : tr('下载：{name}', { name });
        button.replaceChildren(icon(state === 'failed' ? 'retry' : ['done','app'].includes(state) ? 'done' : 'download', 17));
        button.title = label;
        button.setAttribute('aria-label', label);
        button.disabled = ['queued','running'].includes(state);
      },
      async start() {
        row.set('running');
        try {
          const { native: handed } = await run(item.id === 'work' ? {t:'standalone-download',url:item.url} : {t:'browser-download',itemId:item.id}, percent => row.set('running', { percent }));
          row.set(handed ? 'app' : 'done');
        } catch (error) { row.set('failed', { reason: localize(error.message) }); }
      }
    };
    button.addEventListener('click', () => row.start());
    row.node = node;
    row.draw();
    return row;
  }
  let mediaRound = 0; // only the last of several readings may write the list
  async function loadMedia() {
    const round = ++mediaRound;
    const list = document.getElementById('browser-media');
    try {
      const state = await bridge({t:'browser-state'});
      if (round !== mediaRound) return;
      // Feeds and profiles are supported pages, but only a work ID or a share link can be downloaded.
      const pageUrl = state.page?.url || '';
      const canonical = FBIGParser.isVideoOrPostUrl(pageUrl) &&
        (FBIGParser.extractTargetId(pageUrl) || new URL(pageUrl).pathname.startsWith('/share/'));
      const items = canonical ? [{id:'work',kind:'video',name:state.page.title || tr('当前作品'),url:state.page.url,host:new URL(pageUrl).hostname}] : state.items || [];
      await recordsRead;
      mediaRows = items.map(mediaRow);
      // Downloads that were started before the panel was opened.
      for (const row of mediaRows) {
        const record = !row.state && records.find(item => item.url === row.url);
        if (record?.state === 'complete' && record.exists !== false) row.set('done');
        else if (record && failedRecord(record)) row.set('failed', { reason: failureText(record.error) });
        else if (record && FBIGParser.isRunning(record)) {
          row.set('running');
          follow(record.id, percent => row.set('running', { percent })).then(() => row.set('done'), error => row.set('failed', { reason: localize(error.message) }));
        }
      }
      list.replaceChildren(...mediaRows.map(row => row.node));
      mediaCount = items.length;
    } catch (error) {
      if (round !== mediaRound) return;
      list.replaceChildren();
      mediaRows = [];
      mediaCount = 0;
      status(localize(error.message));
    }
    arrange();
  }

  // Everything on the page, one after the other: the next one starts when the one before has really ended.
  const queueStatus = document.getElementById('queue-status');
  const allBtn = document.getElementById('download-all-btn');
  let queue = null;
  allBtn.addEventListener('click', async () => {
    if (queue) { queue.stopped = true; return; }
    const seen = new Set();
    const rows = mediaRows.filter(row => !['done','app','running'].includes(row.state) && !seen.has(row.url) && seen.add(row.url));
    if (!rows.length) return;
    queue = { stopped: false };
    allBtn.textContent = tr('停止排队');
    for (const row of rows) row.set('queued');
    let finished = 0, failed = 0;
    const tell = (note) => { queueStatus.textContent = [tr('已完成 {done}/{total}', { done: finished, total: rows.length }), failed && tr('失败 {n} 条', { n: failed }), note].filter(Boolean).join(' · '); };
    tell(tr('关掉这个面板就不再继续下载剩下的'));
    for (const row of rows) {
      if (queue.stopped) { row.set(''); continue; }
      await row.start();
      if (row.state === 'failed') failed++; else finished++;
      tell(queue.stopped ? '' : tr('关掉这个面板就不再继续下载剩下的'));
    }
    tell(queue.stopped ? tr('已停止排队') : '');
    queue = null;
    allBtn.textContent = tr('全部下载');
  });

  document.getElementById('desktop-tools').onclick = async () => {
    try { await bridge({t:'open',target:{page:'library'}}); } catch (error) { showNote(localize(error.message)); }
  };
  document.getElementById('desktop-ai').onclick = async () => {
    try { await bridge({t:'open',target:{page:'agent'}}); } catch (error) { showNote(localize(error.message)); }
  };

  // The newest failed download that has not been saved since, until it is closed or tried again.
  const failure = document.getElementById('failure');
  const FAILURE_KEY = 'closed_failures';
  let closedFailures = new Set();
  let passing = ''; // a message that is not about a download, such as "the app is not open"
  const recordName = (record) => FBIGParser.meaningfulTitle(record.title) || record.path?.split(/[\\/]/).pop() || String(record.url || '').replace(/^https?:\/\/(www\.)?/, '').replace(/[?#].*$/, '') || tr('未命名下载');
  const canRetry = (record) => Boolean(FBIGParser.workName(record.url)) || /^https?:[^?#]+\.(?:mp4|webm|mov|m4a|mp3|ogg|wav|jpe?g|png|webp|gif|avif)(?:[?#]|$)/i.test(record.url || '');
  const failedRecord = (record) => record.state === 'interrupted' && record.error !== 'USER_CANCELED';
  function showNote(text) { passing = text; showFailure(); }
  function showFailure() {
    const record = passing ? null : records.find(item => failedRecord(item) && Date.now() - item.at < 86400000 && !closedFailures.has(item.id) &&
      !(FBIGParser.recordWork(item) && records.some(other => other.at > item.at && other.state === 'complete' && FBIGParser.recordWork(other) === FBIGParser.recordWork(item))));
    const shown = passing || record?.id || '';
    if (failure.dataset.shown === String(shown)) return;
    failure.dataset.shown = String(shown);
    failure.hidden = !shown;
    failure.replaceChildren();
    if (!shown) return;
    const words = document.createElement('div');
    const title = Object.assign(document.createElement('b'), { textContent: passing || tr('下载失败：{name}', { name: recordName(record) }) });
    title.title = title.textContent;
    words.append(title);
    const close = iconButton('close', tr('关闭'));
    close.addEventListener('click', async () => {
      if (passing) { passing = ''; showFailure(); return; }
      closedFailures.add(record.id);
      showFailure();
      await chrome.storage.session.set({ [FAILURE_KEY]: [...closedFailures].slice(-200) }).catch(() => {});
    });
    if (record) {
      const line = document.createElement('p');
      line.append(failureText(record.error));
      const act = (label, run) => { const button = Object.assign(document.createElement('button'), { type: 'button', className: 'text-btn', textContent: label }); button.addEventListener('click', () => run(button)); line.append(' ', button); };
      if (canRetry(record)) act(tr('重试'), button => retry(record, button));
      act(tr('查看记录'), () => { onlyFailed = true; drawRecords(); switchPane('downloads', true); });
      words.append(line);
    }
    failure.append(words, close);
  }
  const retrying = new Set();
  async function retry(record, button) {
    if (retrying.has(record.id)) return;
    retrying.add(record.id);
    const label = button.textContent;
    button.disabled = true;
    if (label) button.textContent = tr('正在重试…');
    try {
      await run({t:'standalone-download',url:record.url}, () => {});
      closedFailures.add(record.id);
      chrome.storage.session.set({ [FAILURE_KEY]: [...closedFailures].slice(-200) }).catch(() => {});
    } catch (error) { showNote(localize(error.message)); }
    retrying.delete(record.id);
    if (label) button.textContent = label;
    button.disabled = false;
    showFailure();
  }

  let onlyFailed = false;
  const showAll = document.getElementById('show-all');
  const showFailed = document.getElementById('show-failed');
  showAll.addEventListener('click', () => { onlyFailed = false; drawRecords(); });
  showFailed.addEventListener('click', () => { onlyFailed = true; drawRecords(); });
  function recordState(record) {
    return record.state === 'interrupted' ? record.error === 'USER_CANCELED' ? ['',tr('已取消')] : ['err',failureText(record.error)] : record.state === 'erased' ? ['',tr('浏览器记录已清除')] : record.exists === false ? ['warn',tr('本地文件已删除')] :
      record.sync === 'removed' ? ['',tr('已从素材库移除')] : record.sync === 'imported' ? ['ok',tr('已入素材库')] : record.state === 'complete' ? ['ok',tr('已保存')] : FBIGParser.isUnknown(record) ? ['',tr('状态未知')] : ['run',tr('下载中')];
  }
  const relative = (at) => at ? ago(new Date(at), FBIGParser.formatRelativeTime(new Date(at))) : '';
  function downloadRow(record) {
    const [tone,text] = recordState(record);
    const name = recordName(record);
    let action = null;
    const say = text => { row.querySelector('.row-meta').firstChild.textContent = text; };
    if (record.state === 'complete' && record.exists !== false && Number.isInteger(record.id)) {
      action = iconButton('folder',tr('在文件夹中显示'));
      action.addEventListener('click',async () => {
        try { await bridge({t:'download-show',id:record.id}); } catch (error) { say(localize(error.message)); }
      });
    } else if (failedRecord(record) && canRetry(record)) {
      action = iconButton('retry',tr('重试'));
      action.addEventListener('click',() => { say(tr('正在重试…')); retry(record, action).then(() => drawRecords()); });
    }
    const site = FBIGParser.recordWork(record).split('/')[0];
    const row = listRow({site,tile:icon('download',16),name,title:[name,localize(record.syncError)].filter(Boolean).join('\n'),meta:[text,relative(record.at)],action});
    if (tone) row.querySelector('.row-meta').firstChild.dataset.tone = tone;
    row.dataset.key = `d${record.id}`;
    return row;
  }
  function drawRecords() {
    const list = document.getElementById('download-record-list');
    const failed = records.filter(failedRecord);
    if (onlyFailed && !failed.length) onlyFailed = false;
    showAll.setAttribute('aria-pressed', String(!onlyFailed));
    showFailed.setAttribute('aria-pressed', String(onlyFailed));
    showFailed.textContent = tr('失败 {n}§筛选', { n: failed.length });
    showFailed.disabled = !failed.length;
    document.getElementById('sync-note').hidden = onlyFailed || !records.some(record => record.state === 'complete' && record.exists !== false && !record.sync || record.sync === 'pending');
    list.replaceChildren(...(onlyFailed ? failed : records).slice(0,30).map(downloadRow));
    if (!records.length) list.append(emptyRow(tr('下载完成后会在这里记录保存和入库状态。')));
  }
  recordWatchers.add(drawRecords);
  async function loadDownloadRecords() {
    // Asks the background to check the files and the library; what changed arrives through the storage.
    try { await bridge({t:'download-records'}); } catch (error) { showNote(localize(error.message)); }
  }
  document.getElementById('download-record-refresh').onclick = () => loadDownloadRecords();
  const recordsRead = Promise.all([chrome.storage.local.get('traceflow_downloads'), chrome.storage.session.get(FAILURE_KEY).catch(() => ({}))]).then(([stored, closed]) => {
    closedFailures = new Set(closed[FAILURE_KEY] || []);
    takeRecords(stored.traceflow_downloads);
  });
  let recordTimer;
  chrome.storage.onChanged.addListener((changes,area) => {
    if (area !== 'local' || !changes.traceflow_downloads) return;
    const stored = changes.traceflow_downloads.newValue;
    clearTimeout(recordTimer);
    recordTimer = setTimeout(() => takeRecords(stored), 150);
  });

  const HISTORY_KEY = 'lookup_history';
  const COLLECTED_KEY = 'collected_items';
  const AUTO_COLLECT_KEY = 'auto_collect_enabled';

  const currentTabCaption = document.getElementById('current-tab-caption');
  const currentTabBody = document.getElementById('current-tab-body');
  const refreshTabBtn = document.getElementById('refresh-tab-btn');
  const shell = document.querySelector('.shell');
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
  const archiveMore = document.getElementById('archive-more');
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
    closeMenu?.();
    lookupForm.hidden = target !== 'lookup';
    shell.dataset.pane = target;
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
    if (platform === 'douyin') return tr('抖音');
    if (platform === 'kuaishou') return tr('快手');
    if (platform === 'xiaohongshu') return tr('小红书');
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
    return Number.isNaN(date.getTime()) ? item.relative : ago(date, FBIGParser.formatRelativeTime(date));
  }

  async function copyText(button, value) {
    const label = button.textContent;
    const ok = await navigator.clipboard.writeText(value).then(() => true, () => false);
    button.textContent = ok ? tr('已复制') : tr('复制失败');
    setTimeout(() => { button.textContent = label; }, 1500);
  }

  const cardWatchers = new Map();
  // One card for one work, the page's own or a pasted one. Everything on it is about that work only.
  function renderReadout(container, result, sourceTabId = null, shareUrl = result.url, workTitle = result.title) {
    const el = (tag, className, text) => {
      const node = document.createElement(tag);
      node.className = className;
      if (text) node.textContent = text;
      return node;
    };
    const pasted = container === lookupResult;
    const own = String(workTitle || '').replace(/\s*[-|–_]\s*(抖音|快手|小红书|TikTok|Instagram|Facebook|X)\s*$/i, '').trim();
    const title = el('p', 'readout-title', own || (pasted ? String(shareUrl || result.url).replace(/^https?:\/\/(www\.)?/, '').replace(/[?#].*$/, '') : ''));
    title.title = own || shareUrl || '';
    const timeEl = el('time', 'timecode', result.dateTimeStr);
    // What the page's own panel shows, in the same order and the same way of writing numbers.
    const stats = result.stats || {};
    const subRow = el('p', 'readout-sub', [stats.author, platformShortTag(result.platform), tr('{time}发布', { time: currentRelative(result) })].filter(Boolean).join(' · '));
    const count = (value) => typeof value === 'number' ? FBIGParser.formatCount(value, lang()) : String(value);
    const hero = el('div', 'readout-hero');
    if (stats.plays != null) hero.append(el('b', '', count(stats.plays)), el('span', '', result.platform === 'x' ? tr('浏览§数据') : tr('播放§数据')));
    for (const [value, label] of [[stats.likes, tr('点赞')], [stats.comments, tr('评论')]]) if (value != null) hero.append(el('span', 'side', `${label} ${count(value)}`));
    timeEl.dateTime = result.dateTimeStr.replace(' ','T');
    const sourceRow = el('details', 'fold');
    sourceRow.append(el('summary', '', tr('时间依据')), el('p', '', localize(result.source)));

    const link = FBIGParser.savedUrl(result.url || shareUrl);
    const button = (className, label) => Object.assign(el('button', className, label), { type: 'button' });
    const copyRow = el('div', 'readout-copy');
    const copyTime = button('line-btn', tr('复制时间'));
    copyTime.addEventListener('click', () => copyText(copyTime, result.dateTimeStr));
    const copyMore = button('line-btn', tr('更多复制'));
    copyMore.setAttribute('aria-haspopup', 'menu');
    copyMore.setAttribute('aria-expanded', 'false');
    const cells = [result.dateTimeStr, stats.author, stats.plays, stats.likes, stats.comments, link].map(value => String(value ?? '').replace(/\s+/g, ' ').trim()).join('\t');
    copyMore.addEventListener('click', () => openMenu(copyMore, [
      [tr('复制日期（{date}）', { date: result.ymd }), result.ymd], [tr('复制链接'), link], [tr('复制文案'), stats.caption], [tr('复制一行数据'), cells]
    ].map(([label, value]) => ({ label, disabled: !value, run: () => copyText(copyMore, value) }))));
    copyRow.append(copyTime, copyMore);

    if (container === currentTabBody) {
      hasReadout = true;
      arrange();
    }
    const hasImages = Array.isArray(result.imageUrls) && result.imageUrls.length > 0;
    const canDelegateToTab = Boolean(sourceTabId);
    const localMedia = FBIGParser.usesLocalMedia(result.platform);

    // Resolves to { ok, label } of the way that suits this work; the ways themselves are the ones used before.
    async function download(tell) {
      const outcome = async (message) => { const reply = await traceflowDownloads.ask(message); return { ok: reply?.ok, label: reply?.ok || reply?.label !== '失败' ? reply?.label || reply?.error : reply.error || reply.label }; };
      if (localMedia) return outcome({ type: 'DOWNLOAD_LOCAL_WORK', url: shareUrl, published: result.unix });
      if (result.platform === 'tiktok' && !hasImages && !result.url?.includes('/photo/')) return outcome({type:'DOWNLOAD_TIKTOK_WORK', url:result.url, videoUrl:result.videoUrl, sourceTabId});
      if (canDelegateToTab) return chrome.tabs.sendMessage(sourceTabId, { type: 'TRIGGER_TAB_DOWNLOAD' });
      const targetId = FBIGParser.extractTargetId(result.url || '') || Date.now();
      const stem = `${platformFilePrefix(result.platform)}-${result.ymd}-${targetId}`;
      if (!hasImages) return outcome({ type: 'DOWNLOAD_VIDEO', page: result.url, title: own, url: result.videoUrl, filename: `${stem}.mp4` });
      const total = result.imageUrls.length;
      let last = null, okCount = 0;
      for (let i = 0; i < total; i++) {
        tell(tr('下载 {done}/{total}', { done: i + 1, total }));
        const imgUrl = result.imageUrls[i];
        const ext = FBIGParser.imageUrlExtension(imgUrl);
        last = await outcome({ type: 'DOWNLOAD_VIDEO', page: result.url, title: own, part: i, of: total, url: imgUrl, filename: `${stem}-${String(i + 1).padStart(2, '0')}` + (ext ? '.' + ext : '') });
        if (last.ok) okCount++;
        if (i + 1 < total) await new Promise((done) => setTimeout(done, 200));
      }
      return okCount === total ? { ok: true } : { ok: false, label: okCount ? tr('只保存了 {done}/{total} 张', { done: okCount, total }) : last?.label };
    }

    const deeds = el('div', 'readout-deeds');
    const problem = el('p', 'readout-problem');
    problem.setAttribute('role', 'status');
    if (localMedia || hasImages || result.videoUrl || canDelegateToTab) {
      const name = FBIGParser.workName(result.url || shareUrl, String(result.targetId || ''));
      const idle = hasImages ? tr('下载图文（{n} 张）', { n: result.imageUrls.length }) : pasted ? tr('下载此作品') : tr('下载当前作品');
      let busy = false, saved = false, words = '', watching = 0;
      const ended = new Set(); // seen to end; the plugin's record says so a moment later
      const main = button('capture-btn', idle);
      const again = button('text-btn', tr('重新下载'));
      const start = async () => {
        if (busy) return;
        busy = true;
        words = '';
        problem.textContent = '';
        draw();
        const reply = await download((text) => { words = text; draw(); }).catch(error => ({ ok: false, label: error.message }));
        busy = false;
        words = '';
        if (reply?.ok) saved = true; else problem.textContent = localize(reply?.label) || tr('下载失败，请重试');
        draw();
      };
      main.addEventListener('click', start);
      again.addEventListener('click', start);
      const running = () => name && records.find(record => FBIGParser.isRunning(record) && !ended.has(record.id) && FBIGParser.recordWork(record) === name);
      const draw = () => {
        if (!main.isConnected && deeds.isConnected) return;
        const record = running();
        const working = busy || Boolean(record) && !saved;
        const done = !working && (saved || doneWorks.has(name));
        main.disabled = working || done;
        main.classList.toggle('is-done', done);
        main.classList.toggle('is-busy', working);
        main.replaceChildren(...(done ? [icon('tick', 15)] : []), done ? tr('已下载') : working ? words || tr('准备下载…') : idle);
        again.hidden = !done;
        if (!working) main.style.removeProperty('--done');
        if (record && working && watching !== record.id) watch(record.id);
      };
      // The number of the browser's download gives the real progress.
      const watch = async (id) => {
        watching = id;
        const mine = () => watching === id && deeds.isConnected;
        const failed = await follow(id, (percent) => {
          if (!mine()) return;
          words = percent == null ? tr('下载中') : tr('下载中 {percent}%', { percent });
          main.style.setProperty('--done', `${percent || 0}%`);
          draw();
        }, mine).then(() => null, (error) => error);
        if (!mine()) return;
        ended.add(id);
        watching = 0;
        words = '';
        if (!failed) saved = true; else if (!busy && !failed.canceled) problem.textContent = localize(failed.message);
        draw();
      };
      deeds.append(main, again);
      const redraw = () => { if (deeds.isConnected) draw(); else recordWatchers.delete(redraw); };
      // One card at a time in each place: the one before stops listening.
      recordWatchers.delete(cardWatchers.get(container));
      cardWatchers.set(container, redraw);
      queueMicrotask(() => { recordWatchers.add(redraw); draw(); });
      draw();
    }

    container.replaceChildren(...(hero.childElementCount ? [hero] : []), ...(title.textContent ? [title] : []), subRow, timeEl, deeds, problem, copyRow, sourceRow);
  }

  let detectRound = 0; // the page may have moved on to another work: an older answer must not replace a newer one
  async function detectCurrentTab() {
    const round = ++detectRound;
    const old = () => round !== detectRound;
    hasReadout = false;
    currentTabBody.className = 'lead';
    currentTabBody.textContent = tr('正在读取当前标签页…');
    arrange();

    const tab = await sourceTab();
    if (old()) return;
    if (!tab?.id || !tab.url) {
      currentTabBody.textContent = tr('读不到当前标签页。可以在下面粘贴链接。');
      return;
    }

    const platform = FBIGParser.detectPlatform(tab.url);
    if (!platform) {
      currentTabBody.textContent = tr('这个页面还没有发现媒体。先播放视频再重新检测，或在下面粘贴链接。');
      return;
    }

    try {
      const resp = await chrome.tabs.sendMessage(tab.id, { type: 'GET_PAGE_DATE' });
      if (old()) return;
      if (resp?.ok && resp.result) {
        currentTabBody.className = 'card';
        currentTabCaption.textContent = tr('当前作品');
        renderReadout(currentTabBody, resp.result, tab.id, resp.result.url, tab.title);
        return;
      }
    } catch {
      if (old()) return;
      try {
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          files: ['tracecut/shared/parser.js', 'tracecut/shared/ask.js', 'tracecut/content/content.js']
        });
        if (old()) return;
        const retry = await chrome.tabs.sendMessage(tab.id, { type: 'GET_PAGE_DATE' });
        if (old()) return;
        if (retry?.ok && retry.result) {
          currentTabBody.className = 'card';
        currentTabCaption.textContent = tr('当前作品');
          renderReadout(currentTabBody, retry.result, tab.id, retry.result.url, tab.title);
          return;
        }
      } catch {
        // Ignore restricted tab injection errors
      }
    }

    if (old()) return;
    currentTabBody.textContent = tr('{platform}：点开一条作品，就能看到发布时间并下载。', { platform: platformShortTag(platform) });
  }

  const PLATFORMS = ['instagram','tiktok','facebook','x','douyin','kuaishou','xiaohongshu'];
  // The same name as in the panel on the page: the caption, else the platform and the work's number.
  function workTitle(item) {
    return FBIGParser.meaningfulTitle(item.title) ||
      [platformShortTag(item.platform), FBIGParser.extractTargetId(item.url) || item.url.replace(/^https?:\/\/(www\.)?/, '').replace(/[?#].*$/, '')].join(' ');
  }
  function renderLogRows(listEl, items, emptyText, remove) {
    listEl.replaceChildren(...items.map((item) => {
      const copy = iconButton('copy', tr('复制时间和链接'));
      copy.addEventListener('click', async () => {
        const ok = await navigator.clipboard.writeText(`${item.dateTimeStr}\t${item.url}`).then(() => true, () => false);
        copy.replaceChildren(icon(ok ? 'tick' : 'alert', 17));
        copy.title = ok ? tr('已复制') : tr('复制失败');
        setTimeout(() => { copy.replaceChildren(icon('copy', 17)); copy.title = tr('复制时间和链接'); }, 1200);
      });
      const safe = /^https?:/.test(item.url) ? item.url : '';
      const name = workTitle(item);
      const bin = remove && iconButton('trash', tr('删除'));
      bin?.addEventListener('click', () => remove(item, name));
      const row = listRow({
        site: item.platform, name, href: safe, title: `${name}\n${item.url}`,
        meta: [platformShortTag(item.platform), item.dateTimeStr, currentRelative(item)], action: [copy, bin]
      });
      row.dataset.key = `c${item.url}`;
      return row;
    }));
    if (!items.length) listEl.append(emptyRow(emptyText));
  }

  async function loadHistory() {
    const data = await chrome.storage.local.get(HISTORY_KEY);
    const items = Array.isArray(data[HISTORY_KEY]) ? data[HISTORY_KEY] : [];
    clearHistoryBtn.disabled = items.length === 0;
    if (items.length) document.getElementById('history-clear-status').textContent = '';
    renderLogRows(
      historyList,
      items,
      tr('暂无手动解析记录')
    );
  }

  async function loadCollected() {
    const data = await chrome.storage.local.get([COLLECTED_KEY, AUTO_COLLECT_KEY]);
    autoCollectChk.checked = data[AUTO_COLLECT_KEY] !== false;

    collected = Array.isArray(data[COLLECTED_KEY]) ? data[COLLECTED_KEY] : [];
    collectedCountEl.textContent = String(collected.length);
    drawCollected();
    drawRecent();
  }

  let collected = [];
  const archiveStatus = document.getElementById('archive-clear-status');
  const archiveCount = document.getElementById('archive-count');
  const search = document.getElementById('archive-search');
  const platformPick = document.getElementById('archive-platform');
  platformPick.append(new Option(tr('全部平台'), ''), ...PLATFORMS.map((platform) => new Option(platformShortTag(platform), platform)));
  // Only what is shown is filtered: exporting, copying and clearing are always about everything, and it says so.
  function drawCollected() {
    const words = search.value.trim().toLowerCase();
    const wanted = platformPick.value;
    const found = collected.filter((item) => (!wanted || item.platform === wanted) &&
      (!words || [workTitle(item), item.title, item.url, item.author].some((text) => String(text || '').toLowerCase().includes(words))));
    const filtered = Boolean(words || wanted);
    document.getElementById('archive-filter').hidden = !collected.length;
    archiveCount.textContent = filtered && collected.length ? `${found.length} / ${collected.length} · ${tr('导出和复制包含全部记录')}` : '';
    renderLogRows(collectedList, found, filtered && collected.length ? tr('没有匹配的作品') : tr('浏览作品时，发布时间和链接会自动记在这里。可以在右上角设置里关掉自动采集。'), askDelete);
    if (filtered && collected.length && !found.length) {
      const all = Object.assign(document.createElement('button'), { type: 'button', className: 'text-btn', textContent: tr('清除筛选') });
      all.addEventListener('click', () => { search.value = ''; platformPick.value = ''; drawCollected(); search.focus(); });
      collectedList.lastChild.append(document.createElement('br'), all);
    }
  }
  search.addEventListener('input', drawCollected);
  platformPick.addEventListener('change', drawCollected);

  // One dialog for both kinds of deleting. It works on what it showed: if that has changed meanwhile, nothing is deleted.
  const dialog = document.getElementById('confirm');
  let confirmRound = 0;
  function confirmDelete({ title, note, yes, items, message }) {
    archiveStatus.textContent = '';
    const round = ++confirmRound;
    document.getElementById('confirm-title').textContent = title;
    document.getElementById('confirm-note').textContent = note;
    const exportBtn = document.getElementById('confirm-export');
    exportBtn.hidden = !items;
    exportBtn.onclick = () => saveCsv(items);
    const yesBtn = document.getElementById('confirm-yes');
    yesBtn.textContent = yes;
    yesBtn.disabled = false;
    document.getElementById('confirm-cancel').onclick = () => dialog.close();
    yesBtn.onclick = async () => {
      yesBtn.disabled = true;
      const reply = await chrome.runtime.sendMessage(message).catch(() => null);
      // The person may have closed this one and opened another: that one stays.
      if (round === confirmRound && dialog.open) dialog.close();
      archiveStatus.textContent = reply?.ok ? '' : reply?.changed ? tr('记录已变化，请重新确认。') : tr('删除失败，请重试。');
      loadCollected();
    };
    dialog.showModal();
  }
  function askDelete(item, name) {
    confirmDelete({ title: tr('删除《{title}》？', { title: name.length > 60 ? name.slice(0, 60) + '…' : name }), note: '', yes: tr('删除'), message: { type: 'DELETE_COLLECTED', shown: item } });
  }
  archiveMore.setAttribute('aria-haspopup', 'menu');
  archiveMore.addEventListener('click', () => openMenu(archiveMore, [
    { label: tr('导出 CSV'), run: () => saveCsv(collected) },
    { label: tr('复制表格'), run: copyTable },
    { label: tr('清空'), run: askClear, danger: true, line: true }
  ].map(item => ({ ...item, disabled: !collected.length }))));
  function askClear() {
    const shown = collected;
    confirmDelete({ title: tr('清空全部 {n} 条采集记录？', { n: shown.length }), note: tr('清空后无法恢复，建议先导出 CSV。'), yes: tr('确认清空'), items: shown, message: { type: 'CLEAR_COLLECTED', shown } });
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
        // Asked to slow down: that is the end of it, not a reason to try the next way.
        if (response.status === 429) throw Object.assign(new Error('平台限制了读取，请稍后再试'), { limited: true });
      } catch (error) {
        if (error.limited) throw error;
        return false;
      }
    }
    const key = FBIGParser.profileKey(url);
    if (!key) return false;
    if (key.startsWith('douyin/')) url = 'https://www.douyin.com/user/' + key.slice(7);
    await chrome.tabs.create({url: chrome.runtime.getURL('tracecut/profile/list.html') + '#' + encodeURIComponent(url)});
    return true;
  }

  // What was typed, and what can be done with it. An author's profile has one thing to do.
  const downloadBtn = document.getElementById('download-any-btn');
  let typed = 0; // an answer to an older input is not shown
  let inputBusy = false; // one thing at a time, however much is typed meanwhile
  function readInput() {
    const url = FBIGParser.extractFirstUrl(urlInput.value);
    const profile = Boolean(url && FBIGParser.profileKey(url));
    lookupBtn.hidden = profile;
    lookupBtn.disabled = downloadBtn.disabled = inputBusy || !url;
    if (!inputBusy) downloadBtn.textContent = profile ? tr('打开批量下载') : tr('直接下载');
    shell.dataset.input = url ? '1' : '';
    return { url, profile };
  }
  function tell(text, bad) {
    lookupStatus.textContent = text;
    lookupStatus.classList.toggle('bad', Boolean(bad));
  }
  urlInput.addEventListener('input', () => { typed++; tell(''); readInput(); });
  // The browser does not submit a form whose button is off, so a text without a link would get no answer.
  urlInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing && lookupBtn.disabled && urlInput.value.trim() && !readInput().url) { event.preventDefault(); tell(tr('请输入有效的链接'), true); }
  });
  function showPasted(shown) {
    document.getElementById('pasted').classList.toggle('hidden', !shown);
    document.getElementById('monitor').hidden = shown;
  }
  let pageScroll = 0;
  document.getElementById('back-to-page').addEventListener('click', () => {
    showPasted(false);
    lookupResult.replaceChildren();
    document.querySelector('.workspace-body').scrollTop = pageScroll;
    refreshTabBtn.focus();
  });
  async function busyWith(button, words, run) {
    inputBusy = true;
    lookupBtn.disabled = downloadBtn.disabled = true;
    const label = button.textContent;
    button.textContent = words;
    try { return await run(); } finally {
      inputBusy = false;
      button.textContent = label;
      readInput();
    }
  }

  async function handleLookup(e) {
    e?.preventDefault();
    if (inputBusy) return;
    const raw = urlInput.value.trim();
    if (!readInput().url) { if (raw) tell(tr('请输入有效的链接'), true); return; }
    if (lookupBtn.hidden) { downloadBtn.click(); return; }
    const round = ++typed;
    tell('');
    await busyWith(lookupBtn, tr('正在读取…'), async () => {
      try {
        if (await openProfile(raw)) return;
        const resp = await chrome.runtime.sendMessage({
          type: 'LOOKUP_URL',
          url: raw,
          useTabFallback: tabFallbackChk.checked
        });
        if (round !== typed) return;
        if (!resp?.ok || !resp.result) { tell(localize(resp?.error) || tr('未能解析该链接，请检查链接是否有效。'), true); return; }
        if (!document.getElementById('monitor').hidden) pageScroll = document.querySelector('.workspace-body').scrollTop;
        renderReadout(lookupResult, resp.result, null, FBIGParser.extractFirstUrl(raw));
        showPasted(true);
        document.querySelector('.workspace-body').scrollTop = 0;
        urlInput.value = '';
        await loadHistory();
      } catch (err) {
        if (round === typed) tell(err?.message ? tr('解析出错：{reason}', { reason: localize(err.message) }) : tr('解析出错，请刷新重试'), true);
      }
    });
  }
  downloadBtn.addEventListener('click', async () => {
    const raw = urlInput.value;
    const { url } = readInput();
    if (!url || inputBusy) return;
    const round = ++typed;
    tell('');
    await busyWith(downloadBtn, tr('准备下载…'), async () => {
      try {
        if (await openProfile(raw)) return;
        const { native } = await run({t:'standalone-download',url}, percent => { if (round === typed) tell(percent == null ? tr('下载中') : tr('下载中 {percent}%', { percent })); });
        if (round !== typed) return;
        tell(native ? tr('已交给应用') : tr('已保存'));
        urlInput.value = '';
      } catch (error) { if (round === typed) tell(localize(error.message), true); }
    });
  });

  function csvEscape(val) {
    const str = String(val ?? '');
    return `"${str.replace(/"/g, '""')}"`;
  }

  autoCollectChk.addEventListener('change', async () => {
    await chrome.storage.local.set({ [AUTO_COLLECT_KEY]: autoCollectChk.checked });
  });

  function saveCsv(items) {
    if (items.length === 0) return;

    const header = [tr('平台'), tr('发布时间'), tr('日期'), 'YYYYMMDD', tr('相对时间'), tr('链接'), tr('页面标题'), tr('来源'), tr('作者'), tr('播放量'), tr('点赞数'), tr('评论数')];
    const rows = items.map((i) => [
      platformFullName(i.platform),
      i.dateTimeStr,
      i.dateStr,
      i.ymd,
      currentRelative(i),
      i.url,
      i.title || '',
      localize(i.source || ''),
      i.author ?? '', i.plays ?? '', i.likes ?? '', i.comments ?? ''
    ]);
    const csv = '\uFEFF' + [header, ...rows].map((r) => r.map(csvEscape).join(',')).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `tracecut-archive-${new Date().toLocaleDateString('sv-SE')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function copyTable() {
    const lines = collected.map((i) => `${platformShortTag(i.platform)}\t${i.dateTimeStr}\t${i.dateStr}\t${i.url}`);
    const ok = await navigator.clipboard.writeText(lines.join('\n')).then(() => true, () => false);
    archiveStatus.textContent = ok ? tr('已复制表格') : tr('复制失败');
    setTimeout(() => { if ([tr('已复制表格'), tr('复制失败')].includes(archiveStatus.textContent)) archiveStatus.textContent = ''; }, 2000);
  }

  // Nothing on this page to work with: what was collected and saved last, one click away.
  const recent = document.getElementById('recent');
  function showEverything() {
    onlyFailed = false;
    search.value = '';
    platformPick.value = '';
    drawCollected();
    drawRecords();
  }
  function drawRecent() {
    const group = (label, pane, rows) => {
      if (!rows.length) return [];
      const head = document.createElement('div');
      head.className = 'section-head';
      const all = Object.assign(document.createElement('button'), { type: 'button', className: 'text-btn', textContent: tr('查看全部') });
      all.setAttribute('aria-label', `${label}：${tr('查看全部')}`);
      all.addEventListener('click', () => { showEverything(); switchPane(pane, true); });
      head.append(Object.assign(document.createElement('h2'), { textContent: label }), all);
      const list = document.createElement('ul');
      list.className = 'rows short';
      list.append(...rows);
      return [head, list];
    };
    const jump = (row, pane, key) => {
      const open = Object.assign(document.createElement('button'), { type: 'button', className: 'row-open' });
      const name = row.querySelector('.row-name');
      open.setAttribute('aria-label', name.textContent);
      open.addEventListener('click', () => {
        showEverything();
        switchPane(pane);
        const there = [...document.querySelectorAll('.row')].filter(node => node.dataset.key === key && node.closest('.pane:not(#pane-lookup)'));
        if (there.length !== 1) return;
        there[0].scrollIntoView({ block: 'center' });
        there[0].classList.add('found');
        setTimeout(() => there[0].classList.remove('found'), 1600);
        there[0].querySelector('a, button')?.focus({ preventScroll: true });
      });
      row.append(open);
      return row;
    };
    recent.replaceChildren(
      ...group(tr('最近采集'), 'archive', collected.slice(0, 3).map(item => jump(listRow({ site: item.platform, name: workTitle(item), meta: [platformShortTag(item.platform), item.dateTimeStr] }), 'archive', `c${item.url}`))),
      ...group(tr('最近下载'), 'downloads', records.slice(0, 3).map(record => {
        const [tone, text] = recordState(record);
        const row = listRow({ site: FBIGParser.recordWork(record).split('/')[0], tile: icon('download', 16), name: recordName(record), meta: [text, relative(record.at)] });
        if (tone) row.querySelector('.row-meta').firstChild.dataset.tone = tone;
        return jump(row, 'downloads', `d${record.id}`);
      })));
  }
  recordWatchers.add(drawRecent);

  refreshTabBtn.addEventListener('click', () => { status(''); loadMedia(); detectCurrentTab(); });
  lookupForm.addEventListener('submit', handleLookup);
  confirmClick(clearHistoryBtn, async () => {
    const status = document.getElementById('history-clear-status');
    try {
      const reply = await chrome.runtime.sendMessage({ type: 'CLEAR_LOOKUP_HISTORY' });
      if (!reply?.ok) throw new Error();
      status.textContent = tr('手动解析记录已清空');
      await loadHistory();
    } catch {
      status.textContent = tr('解析记录清空失败，请重试');
    }
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes[COLLECTED_KEY] || changes[AUTO_COLLECT_KEY]) {
      loadCollected();
    }
    if (changes[HISTORY_KEY]) {
      loadHistory();
    }
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.lang && changes.lang.newValue !== lang()) location.reload();
  });
  readInput();
  switchPane(new URL(location.href).searchParams.get('tab') === 'collected' ? 'archive' : 'lookup');
  loadMedia();
  detectCurrentTab();
  loadCollected();
  loadHistory();
})();
