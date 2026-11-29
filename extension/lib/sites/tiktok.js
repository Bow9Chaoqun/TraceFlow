/* TikTok：网页上的视频是哪一个，下载按钮放在哪（设计稿 work/native-buttons/design/tiktok.jpg）。
 * 编号从视频元素自己身上取：推荐流（/foryou、/following、/explore）每一格是一个 article（data-e2e=recommend-list-item-container），
 * 播放器外层的 id 是 xgwrapper-<序号>-<视频编号>；网址一直是 /foryou，不跟着换。这一格里没有作者的链接，交给下载引擎的地址写成 tiktok.com/@/video/<编号>（yt-dlp 认，作者可以空着，2026-11-28 实测）。
 * 单个视频页（/@用户名/video/<编号>）播放器外层没有 xgwrapper 编号时用网址，只认网址稳定了一小段时间、正在播（或网址换了以后最后开始播）的那一个，
 * 交出去之前除了编号还比时长（sameLength）。
 * 下载引擎读回的 id 就是视频编号。
 * 按钮：视频旁边那一列（点赞、评论、收藏、分享）里分享下面，实心图标 + 「下载」，菜单往左开。
 * 那一列不在格子里（整页只有一列，跟着正中那一格换）时，按钮对应的是正中那一格：这一格要已经在正中待了一小段时间、视频在播，
 * 不然这一次按钮先不对应视频（unsure：菜单里说认不出），免得往下滑到一半点开菜单下成上一格的。 */

const XG = /^xgwrapper-\d+-(\d{6,})$/;

/** 播放器外层 xgwrapper 上的视频编号；没有是 '' */
export function xgIdOf(v) {
  for (let e = v; e && e !== document.body; e = e.parentElement) {
    const m = (e.id || '').match(XG);
    if (m) return m[1];
  }
  return '';
}

// TraceCut 2.0.3 的浏览器会话下载思路：只取已经属于当前作品的播放器/页面数据，
// 不重新请求作品网页，不解验证码，也不把一个推荐视频的地址当成另一个作品。
export function allowedMediaUrl(value, loc = location) {
  try {
    const u = new URL(value);
    if (u.protocol === 'blob:') return u.origin !== 'null' && u.origin === loc.origin;
    return u.protocol === 'https:' && !u.username && !u.password && !u.port &&
      ['tiktok.com', 'tiktokcdn.com', 'tiktokcdn-us.com'].some(d => u.hostname === d || u.hostname.endsWith(`.${d}`));
  } catch { return false; }
}

export function browserMedia(v, own, doc = document, loc = location) {
  let page;
  try { page = new URL(loc.href); } catch { return []; }
  if (!own?.key || page.protocol !== 'https:' || !["tiktok.com", "www.tiktok.com"].includes(page.hostname)) return [];
  const id = String(own.key);
  const pageId = loc.pathname.match(/^\/@[^/]*\/video\/(\d+)/)?.[1];
  if ((own.byUrl && pageId !== id) || (!own.byUrl && xgIdOf(v) !== id)) return [];
  const urls = [];
  let item;
  try {
    item = JSON.parse(doc.getElementById('__UNIVERSAL_DATA_FOR_REHYDRATION__')?.textContent || '{}')
      .__DEFAULT_SCOPE__?.['webapp.video-detail']?.itemInfo?.itemStruct;
  } catch { /* 播放器仍可能提供地址 */ }
  // 仅由页面网址认出的播放器，还要有同编号页面数据，不能把 SPA 上一个作品的 src 下成新作品。
  if (own.byUrl && String(item?.id) !== id) return [];
  if (String(item?.id) === id) {
    urls.push(item.video?.playAddr);
    for (const b of item.video?.bitrateInfo || []) urls.push(...(b.PlayAddr?.UrlList || []));
    urls.push(item.video?.downloadAddr);
  }
  urls.push(v.currentSrc, v.src, ...[...v.querySelectorAll('source[src]')].map(s => s.src));
  return [...new Set(urls.filter(u => typeof u === 'string' && allowedMediaUrl(u, loc)))];
}

export async function fetchBrowserVideo(urls, { signal, fetcher = fetch, maxBytes = 256 * 1024 * 1024 } = {}) {
  let error = new Error('No readable TikTok player media');
  for (const url of urls) {
    signal?.throwIfAborted();
    try {
      const timeout = AbortSignal.timeout(45000);
      const response = await fetcher(url, { credentials: 'include', signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
      if (!response.ok || Number(response.headers.get('content-length')) > maxBytes) {
        await response.body?.cancel();
        throw new Error(`TikTok media HTTP ${response.status}`);
      }
      const reader = response.body?.getReader();
      if (!reader) throw new Error('Empty media response');
      const parts = [];
      let size = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > maxBytes) throw new Error('TikTok media exceeds 256 MB');
          parts.push(value);
        }
      } catch (e) { await reader.cancel().catch(() => {}); throw e; }
      const blob = new Blob(parts, { type: 'video/mp4' });
      // HTTP 200 也可能是登录页/验证页；入库前后端还会用 ffprobe 再核对视频轨道。
      if (blob.size < 12 || await blob.slice(4, 8).text() !== 'ftyp') throw new Error('Response is not an MP4 video');
      return blob;
    } catch (e) { signal?.throwIfAborted(); error = e; }
  }
  throw error;
}

/* ---- 网址稳定了没有、哪个视频最后开始播。第一次用到时才开始记 ---- */
const SETTLE = 700;
let watching = false, seen = { href: '', at: 0 }, lastPlay = null;
function noteHref(href) {
  if (href !== seen.href) seen = { href, at: performance.now() };
}
function watch(loc) {
  if (watching) return;
  watching = true;
  noteHref(loc.href);
  const t = setInterval(() => noteHref(location.href), 200);
  if (t && t.unref) t.unref(); // 只在 node 里跑测试时有（scripts/test-extension.mjs 跑完能退出）
  document.addEventListener('play', e => { if (e.target instanceof HTMLVideoElement) lastPlay = { v: e.target, at: performance.now() }; }, true);
}
/** 在播，或者是最后开始播的那个（用户自己暂停了也认）；since 以前开始播的不算 */
function playing(v, since) {
  if (!v.paused) return true;
  return !!lastPlay && lastPlay.v === v && lastPlay.at >= since - 1000;
}

export function owner(v, loc = location) {
  const pm = loc.pathname.match(/^\/@([\w.-]*)\/video\/(\d{6,})/);
  let id = xgIdOf(v), byUrl = null;
  if (!id && pm) {
    // 只有网址可用：网址稳定了、这个视频在播才认
    watch(loc);
    noteHref(loc.href);
    if (performance.now() - seen.at < SETTLE || !playing(v, seen.at)) return null;
    id = pm[2];
    byUrl = v;
  }
  if (!id) return null;
  const art = v.closest('article');
  const a = art && art.querySelector('a[href^="/@"]');
  const user = pm && pm[2] === id ? pm[1] : a ? (a.getAttribute('href').match(/^\/@([\w.-]+)/) || [])[1] || '' : '';
  return { url: `https://www.tiktok.com/@${user}/video/${id}`, key: id, n: 1, of: 1, el: art, byUrl: !!byUrl, match: (x, _thumb, dur) => x == null ? null : String(x) === id && sameLength(byUrl, dur) };
}
/** 按网址认出来的（网址和视频之间没有别的证据）：再比一次时长。网页上这个视频的时长和下载引擎读回的差太多，就不是同一个
 *  （网址还停在上一格、正中放的是广告）。两边有一边不知道时长时不比 */
function sameLength(v, d) {
  const a = v ? v.duration : NaN;
  if (!isFinite(a) || !(a > 0) || !(d > 0)) return true;
  return Math.abs(a - d) <= Math.max(1.5, 0.03 * Math.max(a, d));
}

/** 往上找到「那一列里的一项」：它的上一层有好几个看得见的孩子 */
function itemOf(el, min = 3) {
  for (let e = el; e && e.parentElement && e !== document.body; e = e.parentElement) {
    if ([...e.parentElement.children].filter(c => c.getBoundingClientRect().width > 0).length >= min) return e;
  }
  return null;
}

export function slots(doc = document) {
  const out = [];
  for (const share of doc.querySelectorAll('[data-e2e="share-icon"]')) {
    if (!share.getBoundingClientRect().width) continue;
    const item = itemOf(share);
    if (!item) continue;
    // 那一列在这一格里就是这一格的视频；不在（整页只有一列）就是窗口正中那一格的，要已经稳定（见上面）
    const own = item.closest('article');
    const mid = own ? null : nearest(doc);
    const art = own || (mid && mid.art);
    const v = art && art.querySelector('video');
    if (!v) continue;
    out.push({ bar: item.parentElement, parent: item.parentElement, after: item, videos: [v], unsure: !own && !mid.sure, ...(horizontal(item.parentElement, item) ? { style: 'row', align: 'left' } : { style: 'col', side: 'left' }), icon: 'fill', ref: item });
  }
  return out;
}
/* 正中那一格：跨在窗口中线上的那一格（没有就取离中线最近的）。sure：这一格已经在正中待了 SETTLE 毫秒、视频在播 */
let centered = { art: null, at: 0 };
function nearest(doc) {
  watch(location);
  let best = null, d = Infinity;
  for (const a of doc.querySelectorAll('article')) {
    const r = a.getBoundingClientRect();
    const dd = r.top < innerHeight / 2 && r.bottom > innerHeight / 2 ? 0 : Math.abs(r.top + r.height / 2 - innerHeight / 2);
    if (r.height && dd < d && a.querySelector('video')) { d = dd; best = a; }
  }
  if (!best) return null;
  if (best !== centered.art) centered = { art: best, at: performance.now() };
  const v = best.querySelector('video');
  return { art: best, sure: d === 0 && performance.now() - centered.at >= SETTLE && playing(v, centered.at) };
}
/** 那一排是横的还是竖的：分享那一项旁边有没有和它在同一行的兄弟（有就是横的） */
function horizontal(bar, item) {
  const r = item.getBoundingClientRect();
  return [...bar.children].some(c => {
    if (c === item || c.localName === 'captae-nb') return false;
    const q = c.getBoundingClientRect();
    return q.width > 0 && Math.abs(q.left - r.left) > r.width / 2 && Math.abs(q.top + q.height / 2 - (r.top + r.height / 2)) < r.height / 2;
  });
}
export const CSS = ``;
