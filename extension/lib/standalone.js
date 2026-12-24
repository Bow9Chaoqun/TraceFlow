// Keep filenames inside the OS byte limit, including CJK and emoji captions.
export function mediaFilename(title, fallback, extension = 'mp4') {
  // Chromium refuses "~", invisible format characters, half an emoji and leading dots.
  const clean = String(title || '').replace(/[\p{Cf}\p{Cs}\p{Noncharacter_Code_Point}]/gu,'')
    .replace(/[<>:"/\\|?*~\p{Cc}]/gu,'_').replace(/^[\s.]+|[\s.]+$/g,'');
  let stem = '', bytes = 0;
  for (const char of clean) {
    const size = new TextEncoder().encode(char).length;
    if (bytes + size > 180) break;
    stem += char; bytes += size;
  }
  stem = stem.replace(/[\s.]+$/,'') || String(fallback);
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(stem)) stem = 'TikTok_' + stem;
  return stem + '.' + extension;
}

export function canonicalTikTokWork(raw) {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || !['tiktok.com','www.tiktok.com','m.tiktok.com'].includes(url.hostname)) return null;
    if (!/^\/(?:@[^/]+\/)?video\/\d+\/?$/.test(url.pathname)) return null;
    url.search = ''; url.hash = ''; url.pathname = url.pathname.replace(/\/$/,'');
    return url.href;
  } catch { return null; }
}

// Feed/profile pages have no work ID in their URL; only the visible player's identity is usable.
export async function resolveTikTokWork(tab, readPage) {
  const direct = canonicalTikTokWork(tab.url);
  if (direct) return {url:direct,title:tab.title};
  const page = await readPage();
  const url = canonicalTikTokWork(page?.result?.url);
  if (!page?.ok || !url || !page.activeWorkId || String(page.result.targetId) !== String(page.activeWorkId) || !url.endsWith('/'+page.activeWorkId)) return null;
  return {url,title:page.result.title || tab.title};
}

// Browser-only downloads never query the native host. Merging/extraction is an explicit fallback.
export function createStandaloneDownloads({ getTab, getTabInfo, browserDownload, workDownload, nativeDownload, detectPlatform }) {
  const supported = new Set(['douyin','kuaishou','xiaohongshu','tiktok','instagram','facebook','x']);
  function checked(raw) {
    const url = new URL(raw);
    if (!['https:','http:'].includes(url.protocol) || url.username || url.password) throw new Error('不支持的下载地址');
    return url;
  }
  async function link(raw, tabId) {
    const url = checked(raw);
    if (supported.has(detectPlatform(url.href))) {
      const result = await workDownload(url.href, tabId);
      return {mode:'browser',complete:true,...result};
    }
    if (/\.(mp4|webm|mov|m4a|mp3|ogg|wav|jpe?g|png|webp|gif|avif)$/i.test(url.pathname)) {
      return {mode:'browser',downloadId:await browserDownload({url:url.href,conflictAction:'uniquify'})};
    }
    return {mode:'native',job:await nativeDownload(tabId,url.href)};
  }
  async function item(id, tabId) {
    const [state, tab] = await Promise.all([getTab(tabId),getTabInfo(tabId)]);
    if (state.url && state.url.split('#')[0] !== tab.url.split('#')[0]) throw new Error('网页已切换，请刷新媒体列表');
    const media = state.items.find(item => item.id === id);
    if (!media) throw new Error('媒体已失效，请刷新媒体列表');
    checked(media.url);
    const page = new URL(tab.url);
    const modalId = page.searchParams.get('modal_id');
    if (detectPlatform(tab.url) === 'douyin' && /^\d{15,22}$/.test(modalId || '')) {
      return link('https://www.douyin.com/video/'+modalId,tabId);
    }
    if (supported.has(detectPlatform(tab.url)) && /\/(video|reel|reels|p|status|explore|short-video)\//.test(new URL(tab.url).pathname)) return link(tab.url,tabId);
    if (media.src === 'page') return link(media.url,tabId);
    if (media.hls) return {mode:'native',job:await nativeDownload(tabId,media.url)};
    return {mode:'browser',downloadId:await browserDownload({url:media.url,conflictAction:'uniquify'})};
  }
  return {link,item};
}
