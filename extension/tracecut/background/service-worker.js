import { namedDownload } from '../../lib/named-download.js';
import { mediaFilename } from '../../lib/standalone.js';
import { downloadLedger } from '../../lib/download-ledger.js';
import { downloadFailure, interruptionCode, waitForMedia, recoverDownload } from '../../lib/download-recovery.js';
import '../shared/parser.js';
import './platform-media.js';
const PlatformMedia = createTraceCutPlatformMedia(findPageGallery, findPageNote, namedDownload);

const HISTORY_KEY = 'lookup_history';
const COLLECTED_KEY = 'collected_items';
const AUTO_COLLECT_KEY = 'auto_collect_enabled';
const MAX_HISTORY = 20;
const MAX_COLLECTED = 500;

function normalizeUrl(raw) {
  return FBIGParser.extractFirstUrl(raw);
}

let historyQueue = Promise.resolve();
function saveHistory(entry) {
  const result = historyQueue.then(() => writeHistory(entry));
  historyQueue = result.catch(() => {});
  return result;
}

async function writeHistory(entry) {
  const data = await chrome.storage.local.get(HISTORY_KEY);
  const list = Array.isArray(data[HISTORY_KEY]) ? data[HISTORY_KEY] : [];
  const targetKey = FBIGParser.workKey(entry.url);
  const filtered = list.filter((item) => FBIGParser.workKey(item.url) !== targetKey);
  filtered.unshift(entry);
  await chrome.storage.local.set({ [HISTORY_KEY]: filtered.slice(0, MAX_HISTORY) });
}

let archiveQueue = Promise.resolve();
function queueArchive(operation) {
  const result = archiveQueue.then(operation);
  archiveQueue = result.catch(() => {});
  return result;
}

function saveCollected(entry) {
  return queueArchive(() => writeCollected(entry));
}

async function writeCollected(entry) {
  const data = await chrome.storage.local.get([COLLECTED_KEY, AUTO_COLLECT_KEY]);
  if (data[AUTO_COLLECT_KEY] === false) {
    return {
      saved: false,
      autoCollectEnabled: false,
      count: Array.isArray(data[COLLECTED_KEY]) ? data[COLLECTED_KEY].length : 0
    };
  }
  const list = Array.isArray(data[COLLECTED_KEY]) ? data[COLLECTED_KEY] : [];
  const link = FBIGParser.savedUrl(entry.url);
  const targetKey = FBIGParser.workKey(entry.url);
  const existingIdx = list.findIndex(
    (item) => FBIGParser.workKey(item.url) === targetKey
  );
  const record = {
    // Keep the author or share token when the same work comes back without it.
    url: ['/@', 'xsec_token='].some(part => list[existingIdx]?.url.includes(part) && !link.includes(part)) ? list[existingIdx].url : link || entry.url,
    platform: entry.platform || 'unknown',
    dateStr: entry.dateStr,
    dateTimeStr: entry.dateTimeStr,
    ymd: entry.ymd,
    relative: entry.relative,
    source: entry.source,
    title: entry.title || '',
    // Numbers the page had; what it did not have this time stays as it was.
    ...numbersIn(list[existingIdx] || {}), ...numbersIn(entry),
    collectedAt: new Date().toISOString()
  };
  // Full: what is there stays. The panel says so, and the popup can export and clear the list.
  if (existingIdx === -1 && list.length >= MAX_COLLECTED) return { saved: false, full: true, autoCollectEnabled: true, count: list.length };
  if (existingIdx !== -1) {
    list.splice(existingIdx, 1);
  }
  list.unshift(record);
  await chrome.storage.local.set({ [COLLECTED_KEY]: list });
  return { saved: true, autoCollectEnabled: true, count: list.length, at: record.collectedAt };
}

function numbersIn(entry) {
  return Object.fromEntries(['author', 'plays', 'likes', 'comments']
    .filter((key) => typeof entry[key] === 'number' || typeof entry[key] === 'string' && entry[key])
    .map((key) => [key, typeof entry[key] === 'string' ? entry[key].slice(0, 200) : entry[key]]));
}

const readCollected = async () => {
  const list = (await chrome.storage.local.get(COLLECTED_KEY))[COLLECTED_KEY];
  return Array.isArray(list) ? list : [];
};
// Only for the very record the numbers belong to: one that was deleted, or collected again since, is left alone.
async function addCollectedNumbers({ url, at, numbers }) {
  const list = await readCollected();
  const record = list.find((item) => item.collectedAt === at && item.url === url);
  if (!record || !numbers) return;
  Object.assign(record, { ...numbersIn(numbers), ...numbersIn(record) });
  await chrome.storage.local.set({ [COLLECTED_KEY]: list });
}
// Deleting compares with what the person was shown, in the same turn of the queue: anything changed since then
// is not deleted but reported, so that they can look again.
async function deleteCollected(shown) {
  const list = await readCollected();
  const index = list.findIndex((item) => JSON.stringify(item) === JSON.stringify(shown));
  if (!shown || index < 0) return { ok: false, changed: true };
  list.splice(index, 1);
  await chrome.storage.local.set({ [COLLECTED_KEY]: list });
  return { ok: true };
}
async function clearCollected(shown) {
  if (!Array.isArray(shown) || JSON.stringify(await readCollected()) !== JSON.stringify(shown)) return { ok: false, changed: true };
  await chrome.storage.local.remove(COLLECTED_KEY);
  return { ok: true };
}

function waitForTabComplete(tabId, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      reject(new Error('页面加载超时'));
    }, timeoutMs);

    function listener(updatedId, changeInfo) {
      if (updatedId === tabId && changeInfo.status === 'complete') {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    }

    chrome.tabs.onUpdated.addListener(listener);
    chrome.tabs.get(tabId).then(tab => listener(tabId, tab), () => {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(listener);
      reject(new Error('作品标签页已关闭'));
    });
  });
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function lookupViaBackgroundTab(url, profileWork) {
  let tab = null;
  try {
    tab = await chrome.tabs.create({ url, active: false });
    await waitForTabComplete(tab.id, 15000);

    // Retry briefly while SPA hydrates DOM/scripts
    for (let attempt = 0; attempt < 4; attempt++) {
      await delay(attempt === 0 ? 1200 : 1000);
      try {
        const resp = await chrome.tabs.sendMessage(tab.id, profileWork ? {type:'GET_PROFILE_WORK',url} : {type:'GET_PAGE_DATE'});
        if (resp?.ok && resp.result) {
          return { ...resp.result, finalUrl: resp.url || url, method: '后台标签页解析' };
        }
      } catch {
        // Content script might not be ready yet; try injecting once
        if (attempt === 1) {
          try {
            await chrome.scripting.executeScript({
              target: { tabId: tab.id },
              files: ['tracecut/shared/parser.js', 'tracecut/shared/ask.js', 'tracecut/content/content.js']
            });
          } catch {
            // Ignore injection errors on restricted pages
          }
        }
      }
    }
    return null;
  } finally {
    if (tab?.id) {
      try {
        await chrome.tabs.remove(tab.id);
      } catch {
        // Tab already closed
      }
    }
  }
}

// The page led to another work: its files must not be saved under the one that was chosen.
// Facebook names one work in two ways, so its numbers cannot be compared.
function otherWork(asked, reached) {
  const [from, to] = [asked, reached].map((link) => FBIGParser.extractTargetId(link || ''));
  return Boolean(from && to && String(from) !== String(to)) && FBIGParser.detectPlatform(asked) !== 'facebook';
}

async function lookupUrl(rawUrl, useTabFallback = true, profileWork = false) {
  const url = normalizeUrl(rawUrl);
  if (!url) {
    return { ok: false, error: '请输入有效的链接' };
  }

  const platform = FBIGParser.detectPlatform(url);
  if (!platform) {
    return {
      ok: false,
      error: '仅支持抖音、快手、小红书、TikTok、Instagram、Facebook 和 X 链接或口令'
    };
  }

  let finalUrl = url;
  let fallbackDateOnlyResult = null;
  // The platform asked to slow down (HTTP 429): no other address and no background tab is tried after that.
  let limited = false;

  // Fast path for X / Twitter status links via syndication JSON + Snowflake ID
  if (platform === 'x') {
    try {
      if (new URL(url).hostname.toLowerCase() === 't.co') {
        const redir = await fetch(url, { method: 'GET', redirect: 'follow' });
        if (redir.status === 429) return { ok: false, error: '平台限制了读取，请稍后再试', errorCode: 'rate_limited' };
        finalUrl = redir.url || url;
      }
      const xId = FBIGParser.extractTargetId(finalUrl);
      if (xId) {
        const base = { url: finalUrl, platform, mediaType: null, videoUrl: null, imageUrls: null };
        const unix = FBIGParser.extractTwitterSnowflakeUnix(xId);
        if (unix) {
          fallbackDateOnlyResult = { ...base, ...FBIGParser.formatDateResult(unix, 'X推文ID解析'), method: '帖子 ID 解析' };
        }
        const synResp = await fetch(
          `https://cdn.syndication.twimg.com/tweet-result?id=${encodeURIComponent(xId)}&token=x`,
          {signal: AbortSignal.timeout(6000)}
        );
        limited = synResp.status === 429;
        if (synResp.ok) {
          const text = await synResp.text();
          const post = JSON.parse(text);
          if (post.id_str === xId) {
            const timestamp = FBIGParser.parseIsoToUnix(post.created_at);
            const date = timestamp ? FBIGParser.formatDateResult(timestamp, 'X作品发布时间') : fallbackDateOnlyResult;
            const media = FBIGParser.extractMediaFromHtml(text, finalUrl);
            if (date && (media || (!post.mediaDetails?.length && !post.video && !post.photos?.length))) {
              const result = { ...base, ...date, ...media, method: '直接解析' };
              await saveHistory(result).catch(console.warn);
              return { ok: true, result };
            }
          }
        }
      }
    } catch {
      // Fall through to standard/tab lookup
    }
  }
  if (!limited) try {
    const resp = await fetch(url, {
      method: 'GET',
      credentials: 'include',
      redirect: 'follow',
      headers: {
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
      }
    });
    limited = resp.status === 429;
    const resolved = resp.url || url;
    const resolvedId = FBIGParser.extractTargetId(resolved);
    // A login or error page has no work ID, so its dates belong to something else.
    const samePost = fallbackDateOnlyResult
      ? resolvedId === FBIGParser.extractTargetId(fallbackDateOnlyResult.url)
      : Boolean(resolvedId) || !FBIGParser.extractTargetId(url);
    if (profileWork && otherWork(url, resolved)) return { ok: false, error: '作品未返回可下载的媒体' };
    if (samePost) finalUrl = resolved;
    if (resp.ok && samePost) {
      const html = await resp.text();
      const parsed = FBIGParser.extractFromHtml(html, finalUrl);
      if (parsed) {
        const localMedia = FBIGParser.usesLocalMedia(platform);
        const media = localMedia ? null : FBIGParser.extractMediaFromHtml(html, finalUrl);
        const hasMedia = Boolean(media?.videoUrl || media?.imageUrls?.length);
        const candidate = {
          ...parsed,
          url: finalUrl,
          platform,
          method: '直接抓取',
          mediaType: media?.mediaType || 'video',
          videoUrl: media?.videoUrl || null,
          imageUrls: media?.imageUrls || null
        };
        if (localMedia || hasMedia || !useTabFallback) {
          await saveHistory(candidate).catch(console.warn);
          return { ok: true, result: candidate };
        }
        // Keep date result as fallback while background tab attempts to resolve media stream
        fallbackDateOnlyResult = candidate;
      }
    }
  } catch {
    // Fallback to background tab below
  }

  if (useTabFallback && !limited) {
    let tabResult;
    try {
      tabResult = await lookupViaBackgroundTab(profileWork ? url : finalUrl, profileWork);
    } catch (error) {
      if (!fallbackDateOnlyResult) throw error;
    }
    if (tabResult && (platform !== 'x' || !fallbackDateOnlyResult ||
        FBIGParser.extractTargetId(tabResult.finalUrl) === FBIGParser.extractTargetId(finalUrl))) {
      const result = { ...tabResult, url: tabResult.finalUrl || finalUrl, platform };
      if (profileWork && otherWork(url, result.url)) return { ok: false, error: '作品未返回可下载的媒体' };
      if (result.dateTimeStr) await saveHistory(result).catch(console.warn);
      return { ok: true, result };
    }
  }

  if (fallbackDateOnlyResult) {
    await saveHistory(fallbackDateOnlyResult).catch(console.warn);
    return { ok: true, result: fallbackDateOnlyResult, ...(limited ? { errorCode: 'rate_limited' } : {}) };
  }
  if (limited) return { ok: false, error: '平台限制了读取，请稍后再试', errorCode: 'rate_limited' };

  return {
    ok: false,
    error: '未能提取到发布日期（可能需要先在浏览器登录对应账号，或该链接为私密/失效内容）'
  };
}

// A note that an open Xiaohongshu page has loaded already; the page the download started from comes first.
async function findPageNote(id, tabId) {
  const tabs = await chrome.tabs.query({ url: 'https://*.xiaohongshu.com/*' });
  tabs.sort((a, b) => Number(b.id === tabId) - Number(a.id === tabId));
  for (const tab of tabs) {
    const note = await chrome.tabs.sendMessage(tab.id, { type: 'GET_XIAOHONGSHU_NOTE', id }).catch(() => null);
    if (note?.noteId === id) return note;
  }
  return null;
}

async function findPageGallery(url, tabId) {
  const id = FBIGParser.extractTargetId(url);
  if (!id || FBIGParser.detectPlatform(url) !== 'douyin') return null;
  const tabs = await chrome.tabs.query({ url: 'https://*.douyin.com/*' });
  tabs.sort((a, b) => Number(b.id === tabId) - Number(a.id === tabId));
  for (const tab of tabs) {
    try {
      const gallery = await chrome.tabs.sendMessage(tab.id, { type: 'GET_DOUYIN_GALLERY', id });
      if (gallery?.id === id && (gallery.images?.length || gallery.video)) return gallery;
    } catch {
      // The page may have closed or may not have the content script yet.
    }
  }
  return null;
}

async function downloadLocalWork(rawUrl, tabId, published, skip = [], onStart = undefined) {
  const downloads = [];
  let url = normalizeUrl(rawUrl);
  if (!FBIGParser.usesLocalMedia(FBIGParser.detectPlatform(url))) {
    return { ok: false, label: '请输入抖音、快手或小红书作品链接' };
  }
  try {
    const work = await PlatformMedia.download(url, tabId, published, skip, downloads, onStart);
    return { ok: true, downloads, title: work.title };
  } catch (error) {
    const label = error.message || '无法读取平台媒体';
    return { ok: false, label, downloads, ...(error.status === 429 ? { errorCode: 'rate_limited' } : {}) };
  }
}

// Close the background profile tab with its list, unless the user navigated elsewhere.
chrome.tabs.onRemoved.addListener(async listId => {
  const name = 'profileSource:' + listId;
  const record = (await chrome.storage.session.get(name))[name];
  if (!record) return;
  await chrome.storage.session.remove(name);
  const tab = await chrome.tabs.get(record.id).catch(() => null);
  if (tab && FBIGParser.profileKey(tab.url) === record.key) {
    await chrome.tabs.remove(tab.id).catch(() => {});
  }
});

// Runs in the work page so the player and the download use the same browser session.
export async function prepareTikTokFile(id, preferredUrl, probeOnly = false) {
  if (location.pathname === '/404') return {error:'作品已不可用',errorCode:'unavailable'};
  if (location.pathname.startsWith('/login')) return {error:'请先在网页登录 TikTok',errorCode:'need_login'};
  if (Array.from(document.querySelectorAll('iframe[src*="captcha"],#captcha_container,[id^="captcha-verify"]')).some(el => el.getClientRects().length)) {
    return {error:'请先在网页完成 TikTok 验证',errorCode:'need_verify'};
  }
  const candidates = new Set([preferredUrl]);
  const failedUrls = [];
  const script = document.getElementById('__UNIVERSAL_DATA_FOR_REHYDRATION__');
  let item;
  try {
    item = JSON.parse(script?.textContent || '{}').__DEFAULT_SCOPE__?.['webapp.video-detail']?.itemInfo?.itemStruct;
  } catch { /* The player can still provide the source. */ }
  let title = String(item?.id) === id && typeof item.desc === 'string' ? item.desc.trim() : '';
  if (String(item?.id) === id && item.imagePost?.images?.length && !item.video?.playAddr) return {error:'这是图片作品，请使用图片下载入口',errorCode:'unsupported',title};
  if (String(item?.id) === id) {
    candidates.add(item.video?.playAddr);
    for (const bitrate of item.video?.bitrateInfo || []) {
      for (const address of bitrate.PlayAddr?.UrlList || []) candidates.add(address);
    }
    candidates.add(item.video?.downloadAddr);
  }
  const wrapper = Array.from(document.querySelectorAll('[id^="xgwrapper-"]'))
    .find(el => /^xgwrapper-\d+-(\d+)$/.exec(el.id)?.[1] === id);
  const player = wrapper?.matches('video') ? wrapper : wrapper?.querySelector('video');
  if (player) {
    const card = wrapper.closest('[data-e2e="recommend-list-item-container"],article');
    if (!title) title = card?.querySelector('[data-e2e="video-desc"],[data-e2e="browse-video-desc"]')?.textContent?.trim() || '';
    candidates.add(player.currentSrc);
    candidates.add(player.src);
    for (const source of player.querySelectorAll('source[src]')) candidates.add(source.src);
  }
  if (probeOnly) return {ready:[...candidates].some(Boolean),title,errorCode:'media_not_ready'};
  if (![...candidates].some(Boolean)) return {error:'播放器暂未提供媒体源',errorCode:'media_not_ready',title};
  let reason = '本作品未提供可下载的视频';
  let errorCode = 'media_not_ready';
  const deadline = Date.now() + 60000;
  for (const candidate of [...candidates].filter(Boolean).slice(0, 4)) {
    if (Date.now() >= deadline) break;
    if (typeof candidate !== 'string' || !URL.canParse(candidate)) continue;
    const asset = new URL(candidate);
    const samePageBlob = asset.protocol === 'blob:' && asset.origin === location.origin;
    const platformMedia = asset.protocol === 'https:' && !asset.username && !asset.password && !asset.port &&
      ['tiktok.com','tiktokcdn.com','tiktokcdn-us.com'].some(d => asset.hostname === d || asset.hostname.endsWith('.'+d));
    if (!samePageBlob && !platformMedia) continue;
    try {
      const response = await fetch(candidate,{credentials:'include',signal:AbortSignal.timeout(Math.max(1,Math.min(20000,deadline-Date.now())))});
      if (!response.ok) {
        await response.body?.cancel();
        if (candidate.startsWith('https://')) failedUrls.push(candidate);
        reason = 'TikTok 媒体请求返回 HTTP ' + response.status;
        errorCode = response.status === 401 ? 'need_login' : response.status === 403 ? 'media_forbidden' : response.status === 429 ? 'rate_limited' : 'network';
        if (['need_login','rate_limited'].includes(errorCode)) return {error:reason,errorCode,title,failedUrls};
        continue;
      }
      const blob = await response.blob();
      if (await blob.slice(4,8).text() !== 'ftyp') continue;
      const url = URL.createObjectURL(blob);
      setTimeout(() => URL.revokeObjectURL(url),120000);
      return {url,title};
    } catch (error) {
      if (candidate.startsWith('https://')) failedUrls.push(candidate);
      reason = '读取 TikTok 播放器媒体失败：' + error.message;
      errorCode = 'network';
    }
  }
  return {error:reason, errorCode, failedUrls, title};
}

function isTikTokDownloadUrl(value) {
  if (typeof value !== 'string' || !URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
    /(^|\.)(tiktok\.com|tiktokcdn\.com|tiktokcdn-us\.com)$/.test(url.hostname);
}

async function downloadTikTokWork(url, sourceTabId, videoUrl, options = {}) {
  return recoverDownload(() => downloadTikTokAttempt(url, sourceTabId, videoUrl, options), options);
}

async function downloadTikTokAttempt(url, sourceTabId, videoUrl, options) {
  const id = FBIGParser.extractTargetId(url);
  if (!id || FBIGParser.detectPlatform(url) !== 'tiktok') throw new Error('需要 TikTok 单条作品链接');
  const preferredUrl = isTikTokDownloadUrl(videoUrl) ? videoUrl : null;
  const date = FBIGParser.formatDateResult(FBIGParser.extractTikTokSnowflakeUnix(id), '视频 ID');
  const fallback = ['TikTok', date?.ymd, id].filter(Boolean).join('-');
  let title = '';
  let filename = mediaFilename('',fallback);
  const openTabs = await chrome.tabs.query({url:'https://*.tiktok.com/*'});
  const source = openTabs.find(tab => tab.id === sourceTabId && FBIGParser.extractTargetId(tab.url) === id);
  const matchingTab = openTabs.find(tab => FBIGParser.extractTargetId(tab.url) === id);
  const canonical = new URL(url);
  const hasWorkLink = canonical.protocol === 'https:' &&
    /^\/(?:@[^/]+\/)?video\/(\d+)\/?$/.exec(canonical.pathname)?.[1] === id;
  let tab = source || matchingTab;
  let createdTab;
  try {
    const tried = new Set();
    let downloadError;
    async function tryDirect(urls) {
      for (const candidate of urls) {
        if (!isTikTokDownloadUrl(candidate) || tried.has(candidate)) continue;
        tried.add(candidate);
        try {
          const downloadId = await namedDownload({url:candidate, filename, conflictAction:'uniquify'});
          await options.onDownload?.(downloadId);
          await waitBrowserFile(downloadId,options.signal);
          return {ok:true, downloadId, title};
        } catch (error) {
          if (['cancelled','disk','need_login','need_verify'].includes(error.code)) throw error;
          downloadError = error;
        }
      }
    }
    async function readPlayer(preferred, probeOnly = false) {
      options.signal?.throwIfAborted();
      const [frame] = await chrome.scripting.executeScript({
        target:{tabId:tab.id},injectImmediately:true,func:prepareTikTokFile,args:[id, preferred || null,probeOnly]
      }).catch(error => {
        // A navigating or crashed page is temporary: keep waiting, or let the retry reopen it.
        if (probeOnly) return [];
        throw downloadFailure('读取播放器脚本失败','media_not_ready',error);
      });
      if (frame?.error) throw new Error(frame.error.message || '读取播放器脚本失败');
      const result = frame?.result;
      if (result?.title) { title = result.title; filename = mediaFilename(title,fallback); }
      return result;
    }
    let media = tab ? await readPlayer(preferredUrl, true) : null;
    if (media?.ready) media = await readPlayer(preferredUrl);
    if (['need_login','need_verify','unavailable','unsupported','rate_limited'].includes(media?.errorCode)) throw downloadFailure(media.error,media.errorCode);
    if (!media?.url) {
      const direct = await tryDirect(media ? media.failedUrls || [] : [preferredUrl]);
      if (direct) return direct;
    }
    if (!media?.url && hasWorkLink) {
      createdTab = await chrome.tabs.create({url,active:false});
      tab = createdTab;
      await options.onTab?.(tab.id);
      await waitForMedia(async () => {
        const current = await chrome.tabs.get(tab.id);
        if (current.url && new URL(current.url).pathname === '/404') return {error:'作品已不可用',errorCode:'unavailable'};
        if (FBIGParser.extractTargetId(current.url) === id) {
          return readPlayer(null,true);
        }
        return null;
      }, {signal:options.signal});
      media = await readPlayer();
      if (['need_login','need_verify','unavailable','unsupported','rate_limited'].includes(media?.errorCode)) throw downloadFailure(media.error,media.errorCode);
    }
    if (!media?.url) {
      const direct = await tryDirect(media?.failedUrls || []);
      if (direct) return direct;
      throw downloadError || downloadFailure(media?.error || '播放器暂未提供媒体源，将稍后重新读取',media?.errorCode || 'media_not_ready');
    }
    // Keep the originating document alive until the browser accepts its blob.
    const downloadId = await downloadPageBlob(tab.id,media.url,filename);
    await options.onDownload?.(downloadId);
    await waitBrowserFile(downloadId,options.signal);
    return {ok:true,downloadId,title};
  } finally {
    if (createdTab) {
      const current = await chrome.tabs.get(createdTab.id).catch(() => null);
      if (current && FBIGParser.extractTargetId(current.url) === id) await chrome.tabs.remove(createdTab.id).catch(() => {});
    }
  }
}

export async function waitBrowserFile(id, signal) {
  // Five minutes without a byte, not five minutes in all: a long download goes on as long as it moves.
  let moved = Date.now();
  let bytes = -1;
  while (Date.now() - moved < 300000) {
    if (signal?.aborted) {
      await chrome.downloads.cancel(id).catch(() => {});
      throw signal.reason;
    }
    const [file] = await chrome.downloads.search({id});
    if (file?.state === 'complete') return;
    if (!file || file.state === 'interrupted') throw downloadFailure('浏览器下载失败：' + (file?.error || '记录已丢失'),interruptionCode(file?.error));
    if (file.bytesReceived > bytes) { bytes = file.bytesReceived; moved = Date.now(); }
    await delay(400);
  }
  await chrome.downloads.cancel(id).catch(() => {});
  throw downloadFailure('浏览器下载超时','network');
}

// Only a display, from the browser's own numbers; it ends with the download.
async function tellProgress(id, tabId, progressId) {
  for (let last = -1;;) {
    const [file] = await chrome.downloads.search({id}).catch(() => []);
    if (file?.state !== 'in_progress') return;
    const percent = file.totalBytes > 0 ? Math.min(99, Math.floor(file.bytesReceived / file.totalBytes * 100)) : 0;
    if (percent !== last) chrome.tabs.sendMessage(tabId, {type:'DOWNLOAD_PROGRESS', progressId, percent}).catch(() => {});
    last = percent;
    await delay(500);
  }
}

function downloadPageBlob(tabId, blobUrl, filename) {
  return new Promise((resolve,reject) => {
    function cleanup() {
      clearTimeout(timer);
      chrome.downloads.onCreated.removeListener(created);
    }
    function created(item) {
      if (item.url !== blobUrl) return;
      cleanup();
      resolve(item.id);
    }
    const timer = setTimeout(() => { cleanup(); reject(new Error('浏览器没有接受下载')); },12000);
    chrome.downloads.onCreated.addListener(created);
    chrome.scripting.executeScript({target:{tabId},injectImmediately:true,func:(url,filename) => {
      if (!url.startsWith('blob:' + location.origin + '/')) throw new Error('作品页面已切换');
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      link.click();
    },args:[blobUrl,filename]})
      .catch(error => {cleanup();reject(error);});
  });
}

// Which files a page's request led to, kept outside this worker: the browser may stop it while they come in,
// and the page then asks again (shared/ask.js).
const noteRequest = async (id, files) => { if (id) await chrome.storage.session.set({['request:' + id]: files}); };
async function requestFiles(message) {
  const key = 'request:' + message.requestId;
  const noted = message.requestId ? (await chrome.storage.session.get(key))[key] : null;
  if (noted && !noted.url) return noted;
  const url = noted?.url || message.url;
  if (!url) return null;
  const items = await chrome.downloads.search({url, orderBy:['-startTime'], limit:5});
  const item = items.find(item => item.byExtensionId === chrome.runtime.id && Date.parse(item.startTime) >= message.since - 2000);
  if (!item) return null;
  // Stopped before the file had its name: that download waits for an answer nobody will give.
  if (item.state === 'in_progress' && !item.filename) {
    await chrome.downloads.cancel(item.id).catch(() => {});
    return null;
  }
  return {downloadId:item.id};
}

// A request ID belongs to one button click in the initiating tab.
async function trackPageDownload(result, message, tabId) {
  const ids = [...(result?.downloads || []).map(file => file.id), result?.downloadId].filter(Number.isInteger);
  if (result?.ok && ids.length) await noteRequest(message.requestId || message.progressId, {downloads:result.downloads, downloadId:result.downloadId, title:result.title}).catch(console.warn);
  const noted = Promise.all(ids.map(id => downloadLedger.remember(id,{...(message.page || message.url ? {url:message.page || message.url} : {}),...(message.of > 1 ? {part:message.part,of:message.of} : {}),...(result?.ok === false ? {partial:true} : {}),...((result?.title || message.title) ? {title:result?.title || message.title} : {})}))).catch(console.warn);
  // An earlier receipt may still be waiting for the app; the progress does not wait with it.
  await Promise.race([noted, delay(500)]);

  if (!result?.ok) return result;
  if (!ids.length) return {ok:false, label:'失败'};
  let lastChange = Date.now();
  let previousState;
  let previousPercent;
  // The browser can hold a file back for its safety check after the last byte: the transfer is over then.
  const fullAt = new Map(); // by file, or one picture still coming in would undo another that is there
  const received = item => {
    if (item.state === 'complete') return true;
    if (!(item.totalBytes > 0 && item.bytesReceived >= item.totalBytes)) { fullAt.delete(item.id); return false; }
    if (!fullAt.has(item.id)) fullAt.set(item.id, Date.now());
    return Date.now() - fullAt.get(item.id) >= 1500;
  };
  // No overall limit: a long download is fine as long as bytes keep arriving.
  while (true) {
    const items = await Promise.all(ids.map(async id => (await chrome.downloads.search({id}))[0]));
    const broken = items.find(item => !item || item.state === 'interrupted');
    if (broken || items.includes(undefined)) return {ok:false, label:'失败', error:broken?.error ? '浏览器下载失败：' + broken.error : '', downloads:result.downloads};
    const state = items.map(item => item.bytesReceived + '/' + item.state).join(',');
    if (state !== previousState) {
      previousState = state;
      lastChange = Date.now();
    }
    const complete = items.filter(received).length;
    const first = items[0];
    const gallery = ids.length > 1 || Boolean(result.downloads && /\.(?:jpe?g|png|webp|gif|avif|heic|heif)$/i.test(first.filename));
    const percent = complete === ids.length ? 100 : gallery ? Math.min(99, Math.round(complete / ids.length * 100)) :
      first.totalBytes > 0 ? Math.min(99, Math.floor(first.bytesReceived / first.totalBytes * 100)) : 0;
    if (percent !== previousPercent && message.progressId && tabId != null) {
      // Only a display: a page that does not answer must not hold up the download.
      chrome.tabs.sendMessage(tabId, {type:'DOWNLOAD_PROGRESS', progressId:message.progressId, percent}).catch(() => {});
      previousPercent = percent;
    }
    if (complete === ids.length) {
      // Adding to the library can take the app a while; the file itself is saved already.
      downloadLedger.reconcile().catch(console.warn);
      return {...result, label:gallery ? `已保存 ${complete} 张` : '已保存'};
    }
    // Paused by the person in the browser: it is not stuck, and it goes on when they want.
    if (items.some(item => item.state === 'in_progress' && item.paused)) lastChange = Date.now();
    if (Date.now() - lastChange >= 60000) break;
    await delay(600);
  }
  return {ok:false, label:'下载较慢，请看浏览器下载列表', downloads:result.downloads};
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message?.type || _sender.id !== chrome.runtime.id) return false;
  const replyDownload = result => trackPageDownload(result, message, _sender.tab?.id)
    .then(sendResponse, () => sendResponse({ok:false, label:'失败'}));
  if (message?.type === 'DOWNLOAD_PAGE_BLOB' && _sender.tab && message.progressId) {
    downloadPageBlob(_sender.tab.id, message.url, message.filename)
      .then(downloadId => replyDownload({ok:true, downloadId}), () => sendResponse({ok:false}));
    return true;
  }
  if (message?.type === 'FOLLOW_DOWNLOAD') {
    requestFiles(message).then(files => !files ? sendResponse({nothing:true}) : files.started ? sendResponse({unknown:true}) : replyDownload({ok:true, ...files}), () => sendResponse({nothing:true}));
    return true;
  }
  if (message?.type === 'DOWNLOAD_TIKTOK_WORK') {
    downloadTikTokWork(message.url, _sender.tab?.id ?? message.sourceTabId, message.videoUrl, {onDownload:downloadId => noteRequest(message.requestId, {downloadId})}).then(replyDownload,error => sendResponse({ok:false,error:error.message,errorCode:error.code}));
    return true;
  }
  if (message?.type === 'DOWNLOAD_LOCAL_WORK') {
    downloadLocalWork(message.url, _sender.tab?.id, message.published, Array.isArray(message.skip) ? message.skip : [], () => noteRequest(message.requestId, {started:true})).then(replyDownload);
    return true;
  }

  if (message?.type === 'LOOKUP_URL') {
    (async () => {
      try {
        sendResponse(await lookupUrl(message.url, message.useTabFallback !== false, message.profileWork === true));
      } catch (error) {
        sendResponse({ok: false, error: error.message || '无法读取作品页面'});
      }
    })();
    return true;
  }

  if (message?.type === 'SAVE_HISTORY' && message.result) {
    (async () => {
      await saveHistory(message.result);
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (message?.type === 'CLEAR_LOOKUP_HISTORY') {
    // In the same queue as the writing, or a lookup that is being saved brings the old list back.
    const cleared = historyQueue.then(() => chrome.storage.local.remove(HISTORY_KEY));
    historyQueue = cleared.catch(() => {});
    cleared.then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false }));
    return true;
  }
  if (message?.type === 'CLEAR_COLLECTED') {
    queueArchive(() => clearCollected(message.shown)).then(sendResponse, () => sendResponse({ ok: false }));
    return true;
  }
  if (message?.type === 'DELETE_COLLECTED') {
    queueArchive(() => deleteCollected(message.shown)).then(sendResponse, () => sendResponse({ ok: false }));
    return true;
  }
  if (message?.type === 'ADD_COLLECTED_NUMBERS') {
    queueArchive(() => addCollectedNumbers(message)).then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false }));
    return true;
  }

  if (message?.type === 'RECORD_COLLECTED' && message.result) {
    saveCollected(message.result)
      .then(res => sendResponse({ ok: true, ...res }), () => sendResponse({ ok: false }));
    return true;
  }

  if (message?.type === 'DOWNLOAD_VIDEO' && message.url) {
    (async () => {
      try {
        if (!isTraceCutMediaUrl(message.url)) throw new Error('不支持的媒体地址');
        const safeName = (message.filename || `video-${Date.now()}.mp4`).replace(/[<>:"/\\|?*]+/g, '_');
        const downloadId = await namedDownload({
          url: message.url,
          filename: safeName,
          conflictAction: 'uniquify'
        });
        await replyDownload({ ok: true, downloadId });
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || '下载失败' });
      }
    })();
    return true;
  }

  return false;
});

// Edge owns the download record. Keep the latest transfer error for the popup.
chrome.downloads.onChanged.addListener(async (change) => {
  if (!['complete','interrupted'].includes(change.state?.current)) return;
  const [item] = await chrome.downloads.search({ id: change.id });
  if (!item || item.byExtensionId !== chrome.runtime.id) return;
  if (item.url.startsWith('blob:' + chrome.runtime.getURL(''))) {
    await chrome.runtime.sendMessage({target:'image-transfer',release:item.url}).catch(() => {});
  }
  if (change.state.current === 'complete' || item.error === 'USER_CANCELED') return;
  await chrome.storage.session.set({latestTransferError: '上次下载失败：' + (item.error || '下载中断')});
});


const SHORT_LINK_HOSTS = ['v.douyin.com','v.kuaishou.com','xhslink.com','xhslink.cn','vm.tiktok.com','vt.tiktok.com','t.co','fb.watch'];
// Copied share links carry no work ID until their redirect is followed.
async function resolveShareLink(raw, platform) {
  const url = new URL(raw);
  if (!SHORT_LINK_HOSTS.includes(url.hostname) && !(platform === 'tiktok' && url.pathname.startsWith('/t/')) &&
      !(platform === 'facebook' && url.pathname.startsWith('/share/'))) return raw;
  try {
    const response = await fetch(raw,{credentials:'include',signal:AbortSignal.timeout(6000)});
    await response.body?.cancel();
    return FBIGParser.extractTargetId(response.url) && FBIGParser.detectPlatform(response.url) === platform ? response.url : raw;
  } catch { return raw; }
}

// Captae's failed extractor menu can explicitly retry through the transplanted browser path.
export async function downloadTraceCutWork(rawUrl, tabId, options = {}) {
  const shared = normalizeUrl(rawUrl);
  const platform = FBIGParser.detectPlatform(shared);
  const url = platform ? await resolveShareLink(shared, platform) : shared;
  if (!platform || !(FBIGParser.extractTargetId(url) || FBIGParser.isVideoOrPostUrl(url))) throw new Error('需要单条公开作品链接');
  let result;
  if (FBIGParser.usesLocalMedia(platform)) result = await downloadLocalWork(url, tabId, undefined, [], () => noteRequest(options.requestId, {started:true}));
  else if (platform === 'tiktok' && !new URL(url).pathname.includes('/photo/')) {
    // This one answers when the file is there, so its progress is told while it comes in.
    const told = options.progressId ? {...options,onDownload:async id => { tellProgress(id,tabId,options.progressId); await options.onDownload?.(id); }} : options;
    result = await downloadTikTokWork(url, tabId, null, {...told, onDownload:async id => { await noteRequest(options.requestId, {downloadId:id}); await told.onDownload?.(id); }});
  }
  else {
    const page = tabId == null ? null : await chrome.tabs.sendMessage(tabId, {type:'GET_PROFILE_WORK',url}).catch(() => null);
    const parsed = page?.ok ? page : await lookupUrl(url, true, true);
    if (!parsed?.ok) throw Object.assign(new Error(parsed?.error || '无法读取作品媒体'),{errorCode:parsed?.errorCode});
    const work = parsed.result;
    const images = Boolean(work.imageUrls?.length);
    const media = images ? work.imageUrls : [work.videoUrl].filter(Boolean);
    if (!media.length) throw new Error('作品未返回可下载媒体');
    const files = [];
    // All of them before the first is handed over: a gallery is not left half downloaded for an address.
    if (!media.every(isTraceCutMediaUrl)) throw new Error('平台媒体地址不受支持');
    // One file can be found again by its address; of several nobody can say how far they got.
    await noteRequest(options.requestId, media.length > 1 ? {started:true} : {url:media[0]});
    for (const [index, raw] of media.entries()) {
      const ext = images ? FBIGParser.imageUrlExtension(raw) || 'jpg' : 'mp4';
      const stem = FBIGParser.safeFileStem(work.title,80) || FBIGParser.extractTargetId(url) || '作品';
      const id = await namedDownload({url:raw,filename:stem+'-'+(index+1)+'.'+ext,conflictAction:'uniquify'});
      files.push({index,id});
    }
    result = {ok:true,downloads:files};
  }
  if (!result?.ok) throw Object.assign(new Error(result?.label || result?.error || '下载失败'),{errorCode:result?.errorCode});
  const ids = [...(result.downloads || []).map(file => file.id), result.downloadId].filter(Number.isInteger);
  await Promise.all(ids.map((id,part) => downloadLedger.remember(id,{url,title:result.title || '',...(ids.length > 1 ? {part,of:ids.length} : {})})));
  const complete = await trackPageDownload(result, {url,requestId:options.requestId,progressId:options.progressId || crypto.randomUUID()}, tabId);
  if (!complete?.ok) throw new Error(complete?.error || complete?.label || '下载失败');
  return complete;
}


export function isTraceCutMediaUrl(raw) {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
      ['fbcdn.net','fbsbx.com','cdninstagram.com','twimg.com','tiktok.com','tiktokcdn.com','tiktokcdn-us.com'].some(d => url.hostname === d || url.hostname.endsWith('.'+d));
  } catch { return false; }
}
