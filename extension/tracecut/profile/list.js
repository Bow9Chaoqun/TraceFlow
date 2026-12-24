'use strict';
const profile = decodeURIComponent(location.hash.slice(1));
const key = FBIGParser.profileKey(profile);
const platform = FBIGParser.detectPlatform(profile);
const $ = id => document.getElementById(id);
const entries = new Map();
const activeDownloads = new Map();
let downloading = false;
let sourcePromise;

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

function syncSelection() {
  const available = [...entries.values()].filter(row => !row.done && !row.pending && !row.submitting);
  const count = available.filter(row => row.box.checked).length;
  $('all').checked = count > 0 && count === available.length;
  $('all').indeterminate = count > 0 && count < available.length;
  $('all').disabled = downloading || !available.length;
  $('download').disabled = downloading || !count;
  $('download').textContent = count ? '下载所选作品（' + count + '）' : '下载所选作品';
}

function addItem(item) {
  const existing = entries.get(item.id);
  if (existing) {
    existing.item = item;
    existing.link.href = item.url;
    if (item.title) existing.link.textContent = item.title;
    return;
  }
  const li = document.createElement('li');
  const box = document.createElement('input');
  box.type = 'checkbox';
  const link = document.createElement('a');
  link.href = item.url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = item.title || '作品 ' + item.id;
  box.setAttribute('aria-label','选择 ' + link.textContent);
  const state = document.createElement('small');
  li.append(box,link,state);
  $('items').append(li);
  entries.set(item.id,{item,box,link,state,sent:new Set(),pending:0});
}

async function load(scroll) {
  $('more').disabled = true;
  $('status').textContent = '正在读取作者主页…';
  const initial = entries.size;
  try {
    const tab = await sourceTab();
    let blocked = '';
    let shouldScroll = scroll;
    for (let attempt = 0; attempt < 14; attempt++) {
      const current = await chrome.tabs.get(tab.id);
      if (current.url && FBIGParser.profileKey(current.url) !== key && current.status === 'complete') {
        if (/\/website-login\/error/.test(current.url)) throw new Error('平台安全限制，请在作者主页查看网络提示');
        if (/\/(?:accounts\/login|login|i\/flow\/login)/.test(current.url)) throw new Error('平台要求登录，请在作者主页登录后重新打开主页');
        throw new Error('主页已跳转，请在「查看作者主页」确认登录状态和作者地址');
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
        blocked = data.blocked;
        if (entries.size > initial || blocked) break;
      }
      await new Promise(resolve => setTimeout(resolve,650));
    }
    $('status').textContent = entries.size > initial ? '已读取 ' + entries.size + ' 条作品' :
      (blocked || '本次没有读到更多作品') + '。可打开作者主页查看，滚动后再点「继续加载」。';
  } catch (error) {
    $('status').textContent = '读取失败：' + (error.message.includes('error page') ? 'Edge 无法打开该主页，请检查网络连接' : error.message);
  } finally {
    document.title = key.split('/')[1] + ' · ' + entries.size + ' 条作品 · 溯光';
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
    row.error = '下载中断：' + (reason || '请查看 Edge 下载列表');
  }
  showTransfer(row);
}

function showTransfer(row) {
  if (row.submitting) return;
  if (row.pending) {
    row.state.textContent = '下载中';
    return;
  }
  row.done = !row.error;
  row.box.disabled = row.done;
  row.box.checked = !row.done;
  row.state.textContent = row.error || '已下载';
  syncSelection();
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

async function download(row) {
  const {item} = row;
  if (FBIGParser.usesLocalMedia(platform)) {
    const result = await chrome.runtime.sendMessage({type:'DOWNLOAD_LOCAL_WORK',url:item.url,skip:[...row.sent]});
    if (result?.ok && !Array.isArray(result.downloads)) throw new Error('请在扩展管理页重新加载溯光后再查看下载状态');
    for (const file of result?.downloads || []) await trackDownload(row,file.index,file.id);
    if (!result?.ok) throw new Error(result?.label || '下载失败');
    return;
  }
  // TikTok binds video files to the page session, so use the same path as a single download.
  if (platform === 'tiktok' && !new URL(item.url).pathname.includes('/photo/')) {
    if (row.sent.has(0)) return;
    const result = await chrome.runtime.sendMessage({type:'DOWNLOAD_TIKTOK_WORK',url:item.url});
    if (!result?.ok) throw new Error(result?.error || result?.label || '下载失败');
    await trackDownload(row,0,result.downloadId);
    return;
  }
  const response = await chrome.runtime.sendMessage({type:'LOOKUP_URL',url:item.url,useTabFallback:true,profileWork:true});
  if (!response?.ok) throw new Error(response?.error || '解析失败');
  const work = response.result;
  const images = work.imageUrls?.length > 0;
  const media = images ? work.imageUrls : [work.videoUrl].filter(Boolean);
  if (!media.length) throw new Error('作品未返回可下载的媒体');
  const stem = FBIGParser.safeFileStem(item.title || work.title,80) || item.id;
  const date = (work.dateTimeStr || work.ymd || '发布时间未知').replace(/:/g,'-');
  for (const [i,url] of media.entries()) {
    if (row.sent.has(i)) continue;
    if (!/^https?:\/\//i.test(url)) throw new Error('媒体地址无法交给浏览器下载');
    const asset = new URL(url);
    const extension = images ? FBIGParser.imageUrlExtension(url) :
      asset.pathname.match(/\.(mp4|webm|mov)$/i)?.[1].toLowerCase() || 'mp4';
    const suffix = (images ? '-' + String(i + 1).padStart(2, '0') : '') + (extension ? '.' + extension : '');
    const result = await chrome.runtime.sendMessage({type:'DOWNLOAD_VIDEO',url,filename:stem + ' ' + date + suffix});
    if (!result?.ok) throw new Error(result?.error || '下载失败');
    await trackDownload(row,i,result.downloadId);
  }
}

$('all').onchange = () => {
  for (const row of entries.values()) if (!row.box.disabled) row.box.checked = $('all').checked;
  syncSelection();
};
$('items').onchange = syncSelection;
$('more').onclick = () => load(true);
$('source').onclick = async () => {
  try { await chrome.tabs.update((await sourceTab()).id,{active:true}); }
  catch (error) { $('status').textContent = error.message; }
};
$('download').onclick = async () => {
  const selected = [...entries.values()].filter(row => row.box.checked && !row.box.disabled);
  downloading = true;
  syncSelection();
  for (const row of selected) {
    row.box.disabled = true;
    row.submitting = true;
    row.error = '';
    row.state.textContent = '正在解析…';
    try {
      await download(row);
      row.box.checked = false;
    } catch (error) {
      row.error = error.message;
    } finally {
      row.submitting = false;
      showTransfer(row);
    }
  }
  downloading = false;
  syncSelection();
};
if (key) load(false);
else {
  $('status').textContent = '请输入有效的作者主页链接';
  $('source').disabled = $('more').disabled = $('all').disabled = true;
}
