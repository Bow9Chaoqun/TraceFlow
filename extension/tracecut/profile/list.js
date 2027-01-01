import { tr, N_, tAny, setLang, lang, browserLang } from '../../lib/i18n.js';
import { localize, failureText } from '../../lib/tracecut-text.js';

// The language TraceFlow uses, kept by background.js; the page is written in Chinese and put into it here.
await setLang((await chrome.storage.local.get('lang')).lang || browserLang());
document.documentElement.lang = lang();
for (const [selector, text] of [['#source',N_('查看作者主页')],['#fresh',N_('只选未下载')],['#more',N_('继续加载')],['#download',N_('下载所选作品')],['#stop',N_('停止')]]) document.querySelector(selector).textContent = tAny(text);
document.querySelector('nav').setAttribute('aria-label',tr('批量下载'));
document.querySelector('nav label').lastChild.data = ' ' + tr('全选');
const profile = decodeURIComponent(location.hash.slice(1));
const key = FBIGParser.profileKey(profile);
const platform = FBIGParser.detectPlatform(profile);
const PLATFORMS = {douyin:N_('抖音'),kuaishou:N_('快手'),xiaohongshu:N_('小红书'),tiktok:'TikTok',instagram:'Instagram',facebook:'Facebook',x:'X'};
const $ = id => document.getElementById(id);
const entries = new Map();
const rowOf = new WeakMap();
const activeDownloads = new Map();
let downloading = false;
let batches = 0;
let batch = null; // the works of the last click on 下载: {rows, now, stopped, ended}
let onlyFailed = false;
let anchor = null; // where a range chosen with Shift begins
let saved = new Set(); // works that were downloaded before, by the plugin's own records
let loaded = ''; // what the last reading said
let sourcePromise;

// Whose works these are. The account in the address is a name on some sites and a long number on others.
let author = ['tiktok','instagram','x'].includes(platform) && key ? '@' + key.split('/')[1] : '';
function showHeading() {
  const site = platform ? tAny(PLATFORMS[platform]) : '';
  $('heading').textContent = author ? tr('{name} 的主页作品 · {platform}',{name:author,platform:site}) : [tr('主页作品'),site].filter(Boolean).join(' · ');
  document.title = [author,site,entries.size ? tr('{n} 条作品',{n:entries.size}) : author ? '' : tr('主页作品'),'TraceFlow'].filter(Boolean).join(' · ');
}

async function sourceTab() {
  if (sourcePromise) return sourcePromise;
  sourcePromise = (async () => {
    const opener = await chrome.tabs.getCurrent();
    const saved = Number(sessionStorage.getItem('source'));
    const previous = saved && await chrome.tabs.get(saved).catch(() => null);
    if (previous && previous.openerTabId === opener.id) return previous;
    const tab = await chrome.tabs.create({url:profile, active:false, openerTabId:opener.id});
    await chrome.storage.session.set({['profileSource:' + opener.id]: {id: tab.id, key}});
    sessionStorage.setItem('source', String(tab.id));
    return tab;
  })();
  try { return await sourcePromise; } finally { sourcePromise = null; }
}

// Marks what has been downloaded already. Nothing is chosen or left out for the person: they can download again.
function markSaved(records) {
  saved = FBIGParser.doneWorks(Object.values(records || {}));
  for (const row of entries.values()) showSaved(row);
  syncSelection();
}
const isSaved = row => saved.has(FBIGParser.workName(row.item.url));
function showSaved(row) {
  if (row.pending || row.submitting || row.error || row.done) return;
  row.state.className = isSaved(row) ? 'saved' : '';
  row.state.textContent = isSaved(row) ? tr('已下载') : '';
}
chrome.storage.local.get('traceflow_downloads').then(data => markSaved(data.traceflow_downloads));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.traceflow_downloads) markSaved(changes.traceflow_downloads.newValue);
});

function syncSelection() {
  const all = [...entries.values()];
  const failures = all.filter(isFailed).length;
  if (!failures) onlyFailed = false;
  showRows();
  const available = all.filter(row => isShown(row) && isFree(row));
  const count = available.filter(row => row.box.checked).length;
  const out = all.filter(row => !isShown(row) && isFree(row) && row.box.checked).length;
  const shown = all.filter(isShown).length;
  $('tools').hidden = !all.length;
  $('shown').textContent = [shown < all.length && tr('显示 {visible} / {total} 条',{visible:shown,total:all.length}),
    out && !downloading && tr('另有 {n} 条勾选了但没显示，这次不下载',{n:out})].filter(Boolean).join(' · ');
  $('none').hidden = Boolean(shown) || !all.length;
  $('failed').hidden = !failures;
  $('failed').disabled = downloading;
  $('failed').setAttribute('aria-pressed',String(onlyFailed));
  $('failed').textContent = onlyFailed ? tr('显示全部') : tr('只选失败（{n}）',{n:failures});
  $('all').checked = count > 0 && count === available.length;
  $('all').indeterminate = count > 0 && count < available.length;
  $('all').disabled = downloading || !available.length;
  const before = [...entries.values()].filter(isSaved).length;
  $('fresh').hidden = !before;
  $('fresh').disabled = downloading || !available.some(row => !isSaved(row) || row.box.checked);
  if (loaded) $('status').textContent = before ? loaded + ' ' + tr('其中 {n} 条下载过。',{n:before}) : loaded;
  $('download').disabled = downloading || !count;
  $('download').hidden = downloading;
  $('stop').hidden = !downloading;
  $('stop').disabled = Boolean(batch?.stopped);
  $('download').textContent = count ? tr('下载所选作品（{n}）',{n:count}) : tr('下载所选作品');
}

const isFree = row => !row.done && !row.pending && !row.submitting;
const isFailed = row => Boolean(row.error) && isFree(row);
const isShown = row => !row.li.hidden;
function showRows() {
  const words = $('find').value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  for (const row of entries.values()) {
    const text = (row.link.textContent + ' ' + row.item.id + ' ' + row.date.textContent).toLowerCase();
    row.li.hidden = onlyFailed && !isFailed(row) || !words.every(word => text.includes(word));
  }
  if (anchor && !isShown(anchor)) anchor = null;
}

// Counted by work: one with ten pictures is one, and it is done when all of them are.
function showProgress() {
  if (!batch) return;
  // A work taken out of the selection before its turn no longer counts.
  const rows = batch.rows.filter(row => row.turn === batch.id || row.box.checked);
  const count = test => rows.filter(test).length;
  const busy = count(row => row.submitting || row.pending);
  const started = rows.filter(row => row.turn === batch.id);
  const failed = started.filter(row => isFailed(row)).length;
  const good = started.filter(row => row.done).length;
  const left = rows.length - started.length;
  const parts = [];
  if (!batch.ended) parts.push(tr('第 {current} / {total} 条',{current:started.length,total:rows.length}));
  else if (left || batch.stopped || batch.limited) parts.push(batch.limited ? tr('平台限制了读取，已停止') : tr('已停止'));
  else if (!busy) parts.push(tr('全部处理完了'));
  parts.push(tr('成功 {n}',{n:good}));
  if (failed) parts.push(tr('失败 {n}',{n:failed}));
  if (busy) parts.push(tr('下载中 {n}',{n:busy}));
  if (batch.ended && left) parts.push(tr('还有 {n} 条没下，仍然勾选着',{n:left}));
  if (!batch.ended) parts.push(batch.stopped ? tr('这一条完成后停止') : tr('请不要关闭这个页面'));
  $('progress').hidden = false;
  $('progress').textContent = parts.join(' · ');
}

// The number of a work carries the time it was made; nothing is asked from the platform for it.
function workDate(url) {
  const id = FBIGParser.extractTargetId(url);
  const read = {tiktok:'extractTikTokSnowflakeUnix',douyin:'extractTikTokSnowflakeUnix',instagram:'extractInstagramIdUnix',x:'extractTwitterSnowflakeUnix',xiaohongshu:'extractXhsObjectIdUnix'}[platform];
  const unix = read && id ? FBIGParser[read](id) : null;
  return unix && unix <= Date.now() / 1000 + 86400 ? FBIGParser.formatDateResult(unix,'') : null;
}
function showDate(row) {
  const date = workDate(row.item.url);
  row.date.hidden = !date;
  row.date.textContent = date?.dateStr || '';
  row.date.dateTime = date?.iso || '';
  row.date.title = date ? date.dateTimeStr + '\n' + tr('按作品编号算出，可能和实际发布时间略有出入') : '';
}

function addItem(item) {
  const existing = entries.get(item.id);
  if (existing) {
    existing.item = item;
    existing.link.href = item.url;
    if (item.title) {
      existing.link.textContent = item.title;
      existing.box.setAttribute('aria-label',tr('选择 {name}',{name:item.title}));
    }
    showDate(existing);
    return;
  }
  const li = document.createElement('li');
  const box = document.createElement('input');
  box.type = 'checkbox';
  const link = document.createElement('a');
  link.href = item.url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = item.title || tr('作品 {id}',{id:item.id});
  box.setAttribute('aria-label',tr('选择 {name}',{name:link.textContent}));
  const state = document.createElement('small');
  const date = document.createElement('time');
  const name = document.createElement('div');
  name.append(link);
  li.append(box,name,date,state);
  $('items').append(li);
  const row = {item,li,box,link,date,state,sent:new Set(),pending:0};
  entries.set(item.id,row);
  rowOf.set(li,row);
  showDate(row);
  showSaved(row);
}

async function load(scroll) {
  loaded = '';
  $('more').disabled = true;
  $('status').textContent = tr('正在读取作者主页…');
  const initial = entries.size;
  try {
    const tab = await sourceTab();
    let blocked = '';
    let shouldScroll = scroll;
    for (let attempt = 0; attempt < 14; attempt++) {
      const current = await chrome.tabs.get(tab.id);
      if (current.url && FBIGParser.profileKey(current.url) !== key && current.status === 'complete') {
        if (/\/website-login\/error/.test(current.url)) throw new Error(tr('平台安全限制，请在作者主页查看网络提示'));
        if (/\/(?:accounts\/login|login|i\/flow\/login)/.test(current.url)) throw new Error(tr('平台要求登录，请在作者主页登录后重新打开主页'));
        throw new Error(tr('主页已跳转，请在「查看作者主页」确认登录状态和作者地址'));
      }
      if (FBIGParser.profileKey(current.url) === key) {
        const target = {tabId:tab.id};
        const [frame] = await chrome.scripting.executeScript({target,func:scanProfile,args:[shouldScroll]});
        const data = frame.result;
        if (data?.needsParser) {
          await chrome.scripting.executeScript({target,files:['tracecut/shared/parser.js']});
          continue;
        }
        // tabs.get may already report the destination while the old document is still visible.
        if (FBIGParser.profileKey(data?.page) !== key) {
          await new Promise(resolve => setTimeout(resolve, 350));
          continue;
        }
        shouldScroll = false;
        for (const item of data.items) addItem(item);
        if (data.items.length && data.author) author = data.author;
        blocked = data.blocked;
        if (entries.size > initial || blocked) break;
      }
      await new Promise(resolve => setTimeout(resolve,650));
    }
    if (entries.size > initial) loaded = tr('已读取 {n} 条作品',{n:entries.size}) + (lang().startsWith('zh') || lang() === 'ja' ? '。' : '.');
    $('status').textContent = loaded ||
      tr('{reason}。可打开作者主页查看，滚动后再点「继续加载」。',{reason:localize(blocked) || tr('本次没有读到更多作品')});
  } catch (error) {
    $('status').textContent = tr('读取失败：{reason}',{reason:error.message.includes('error page') ? tr('浏览器无法打开该主页，请检查网络连接') : localize(error.message)});
  } finally {
    showHeading();
    $('more').disabled = false;
    syncSelection();
  }
}

function updateTransfer(id, state, reason) {
  const transfer = activeDownloads.get(id);
  if (!transfer || !['complete','interrupted'].includes(state)) return;
  activeDownloads.delete(id);
  const {row,index} = transfer;
  row.pending--;
  if (state === 'interrupted') {
    row.sent.delete(index);
    row.error = reason ? failureText(reason) : tr('下载没有完成，请重试。');
  }
  showTransfer(row);
}

function showTransfer(row) {
  if (row.submitting) return;
  if (row.pending) {
    row.state.className = '';
    row.state.textContent = tr('下载中');
    showProgress();
    return;
  }
  row.done = !row.error;
  row.box.disabled = row.done;
  row.box.checked = !row.done;
  row.state.className = row.error ? 'failed' : 'saved';
  row.state.textContent = row.error || tr('已下载');
  syncSelection();
  showProgress();
}

async function trackDownload(row,index,id) {
  row.sent.add(index);
  row.pending++;
  activeDownloads.set(id,{row,index});
  const [item] = await chrome.downloads.search({id});
  updateTransfer(id,item?.state || 'interrupted',item?.error);
}

chrome.downloads.onChanged.addListener(change => {
  updateTransfer(change.id,change.state?.current,change.error?.current);
});

// Asked to slow down: the rest of the selection waits for another click.
function checkLimit(result) {
  if (result?.errorCode === 'rate_limited') throw Object.assign(new Error('平台限制了读取，请稍后再试'),{errorCode:'rate_limited'});
}

async function download(row) {
  const {item} = row;
  if (FBIGParser.usesLocalMedia(platform)) {
    const result = await traceflowDownloads.ask({type:'DOWNLOAD_LOCAL_WORK',url:item.url,skip:[...row.sent]});
    if (result?.ok && !Array.isArray(result.downloads)) throw new Error(tr('请在扩展管理页重新加载溯光后再查看下载状态'));
    for (const file of result?.downloads || []) await trackDownload(row,file.index,file.id);
    checkLimit(result);
    if (!result?.ok) throw new Error(result?.error || result?.label || tr('下载失败'));
    return;
  }
  // TikTok binds video files to the page session, so use the same path as a single download.
  if (platform === 'tiktok' && !new URL(item.url).pathname.includes('/photo/')) {
    if (row.sent.has(0)) return;
    const result = await traceflowDownloads.ask({type:'DOWNLOAD_TIKTOK_WORK',url:item.url});
    checkLimit(result);
    if (!result?.ok) throw new Error(result?.error || result?.label || tr('下载失败'));
    await trackDownload(row,0,result.downloadId);
    return;
  }
  const response = await chrome.runtime.sendMessage({type:'LOOKUP_URL',url:item.url,useTabFallback:true,profileWork:true});
  checkLimit(response);
  if (!response?.ok) throw new Error(response?.error || tr('解析失败'));
  const work = response.result;
  const images = work.imageUrls?.length > 0;
  const media = images ? work.imageUrls : [work.videoUrl].filter(Boolean);
  if (!media.length) throw new Error(tr('作品未返回可下载的媒体'));
  const stem = FBIGParser.safeFileStem(item.title || work.title,80) || item.id;
  const date = (work.dateTimeStr || work.ymd || '发布时间未知').replace(/:/g,'-');
  for (const [i,url] of media.entries()) {
    if (row.sent.has(i)) continue;
    if (!/^https?:\/\//i.test(url)) throw new Error(tr('媒体地址无法交给浏览器下载'));
    const asset = new URL(url);
    const extension = images ? FBIGParser.imageUrlExtension(url) :
      asset.pathname.match(/\.(mp4|webm|mov)$/i)?.[1].toLowerCase() || 'mp4';
    const suffix = (images ? '-' + String(i + 1).padStart(2, '0') : '') + (extension ? '.' + extension : '');
    const result = await traceflowDownloads.ask({type:'DOWNLOAD_VIDEO',page:item.url,title:item.title || work.title || '',part:i,of:media.length,url,filename:stem + ' ' + date + suffix});
    checkLimit(result);
    if (!result?.ok) throw new Error(result?.error || result?.label || tr('下载失败'));
    await trackDownload(row,i,result.downloadId);
  }
}

$('all').onchange = () => {
  for (const row of entries.values()) if (isShown(row) && !row.box.disabled) row.box.checked = $('all').checked;
  syncSelection();
};
$('fresh').onclick = () => {
  for (const row of entries.values()) if (isShown(row) && !row.box.disabled) row.box.checked = !isSaved(row);
  syncSelection();
};
$('failed').onclick = () => {
  onlyFailed = !onlyFailed;
  if (onlyFailed) for (const row of entries.values()) if (isFailed(row)) row.box.checked = true;
  syncSelection();
};
$('find').placeholder = tr('搜索作品标题、编号或日期');
$('find').setAttribute('aria-label',$('find').placeholder);
$('none').textContent = tr('没有匹配的作品');
$('find').oninput = syncSelection;
// The whole line chooses the work, its title opens it; Shift goes on from the line chosen before.
$('items').onmousedown = event => { if (event.shiftKey && !event.target.closest('a')) event.preventDefault(); };
$('items').onclick = event => {
  const row = rowOf.get(event.target.closest('li'));
  if (!row || row.box.disabled || event.target.closest('a')) return;
  if (event.target !== row.box) row.box.checked = !row.box.checked;
  if (event.shiftKey && anchor && anchor !== row) {
    const rows = [...entries.values()].filter(isShown);
    const [from,to] = [rows.indexOf(anchor),rows.indexOf(row)].sort((a,b) => a - b);
    for (const other of rows.slice(from,to + 1)) if (!other.box.disabled) other.box.checked = row.box.checked;
  }
  anchor = row;
  syncSelection();
  showProgress();
};
$('stop').onclick = () => { if (batch) batch.stopped = true; syncSelection(); showProgress(); };
// Only the works that have not had their turn are lost with the page; the browser goes on with what it has.
addEventListener('beforeunload', event => { if (downloading) event.preventDefault(); });
$('more').onclick = () => load(true);
$('source').onclick = async () => {
  try { await chrome.tabs.update((await sourceTab()).id,{active:true}); }
  catch (error) { $('status').textContent = localize(error.message); }
};
$('download').onclick = async () => {
  if (downloading) return;
  const selected = [...entries.values()].filter(row => isShown(row) && row.box.checked && !row.box.disabled);
  if (!selected.length) return;
  const mine = batch = {rows:selected,id:++batches};
  downloading = true;
  onlyFailed = false;
  for (const row of selected) {
    if (mine.stopped) break;
    // Taken out of the selection while it was waiting.
    if (!row.box.checked) { mine.rows = mine.rows.filter(other => other !== row); continue; }
    row.turn = mine.id;
    row.box.disabled = true;
    row.submitting = true;
    row.error = '';
    row.state.className = '';
    row.state.textContent = tr('正在解析…');
    syncSelection();
    showProgress();
    try {
      await download(row);
      row.box.checked = false;
    } catch (error) {
      row.error = localize(error.message);
      if (error.errorCode === 'rate_limited') { mine.limited = true; break; }
    } finally {
      row.submitting = false;
      showTransfer(row);
    }
  }
  downloading = false;
  mine.ended = true;
  syncSelection();
  showProgress();
};
showHeading();
if (key) load(false);
else {
  $('status').textContent = tr('请输入有效的作者主页链接');
  $('source').disabled = $('more').disabled = $('all').disabled = true;
}
